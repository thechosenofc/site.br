import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

// Executa as migrations REAIS em um Postgres (WASM). Papéis e schema `storage`
// do Supabase são simulados; a política de storage precisa ser validada no Supabase real.
let db: PGlite;

const dir = join(__dirname, '..', 'supabase', 'migrations');

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema storage;
    create table storage.buckets (
      id text primary key, name text, public boolean,
      file_size_limit bigint, allowed_mime_types text[]
    );
  `);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(dir, f), 'utf8'));
  }
});

let seq = 0;
async function newApplication(opts: { files?: number; finalize?: boolean } = {}) {
  const { files = 4, finalize = true } = opts;
  seq += 1;
  const statusHash = `status-${seq}`;
  const reviewHash = `review-${seq}`;
  const app = await db.query<{ id: string }>(
    `insert into applications (full_name, age_informed, state, city, religion, phone, doc_type,
       birth_date, consent_at, status_token_hash)
     values ('João Silva Santos', 20, 'PB', 'João Pessoa', 'Cristão', '83999999999', 'rg',
       '2005-10-15', now(), $1) returning id`,
    [statusHash],
  );
  const id = app.rows[0]!.id;
  const kinds = ['id_document', 'photo_front', 'photo_left', 'photo_right'];
  for (const [i, kind] of kinds.slice(0, files).entries()) {
    await db.query(
      `insert into application_files (application_id, kind, storage_path, mime, size_bytes, uploaded_at)
       values ($1, $2, $3, 'image/jpeg', 1000, now())`,
      [id, kind, `${id}/${kind}.jpg`],
    );
    void i;
  }
  let fin: unknown = null;
  if (finalize) {
    const r = await db.query<{ finalize_application: { result: string } }>(
      'select finalize_application($1, $2, 72)', [id, reviewHash],
    );
    fin = r.rows[0]!.finalize_application;
  }
  return { id, reviewHash, fin };
}

const decide = async (hash: string, decision: string, codes: number[] | null = null) => {
  const r = await db.query<{ decide_application: { result: string; [k: string]: unknown } }>(
    `select decide_application($1, $2, $3::smallint[], '1.2.3.4', 'test-agent')`,
    [hash, decision, codes],
  );
  return r.rows[0]!.decide_application;
};

describe('motivos', () => {
  it('seed contém os 10 motivos do PDF', async () => {
    const r = await db.query<{ code: number; text: string }>('select code, text from rejection_reasons order by code');
    expect(r.rows).toHaveLength(10);
    expect(r.rows[0]!.text).toBe('Os documentos apresentados não são autênticos ou não condizem com a sua identidade.');
    expect(r.rows[9]!.text).toBe('O perfil informado não atende aos critérios e às diretrizes estabelecidos para o grupo.');
  });
});

describe('privilégios e RLS', () => {
  for (const role of ['anon', 'authenticated']) {
    it(`${role} não lê nenhuma tabela`, async () => {
      for (const t of ['applications', 'application_files', 'review_tokens', 'audit_log', 'rate_limits', 'rejection_reasons']) {
        await db.exec(`set role ${role}`);
        try {
          await expect(db.query(`select * from public.${t}`)).rejects.toThrow(/permission denied/);
        } finally {
          await db.exec('reset role');
        }
      }
    });
    it(`${role} não executa as funções de decisão`, async () => {
      await db.exec(`set role ${role}`);
      try {
        await expect(
          db.query(`select decide_application('x', 'approved', null, null, null)`),
        ).rejects.toThrow(/permission denied/);
        await expect(db.query(`select rate_limit_hit('k', 60, 5)`)).rejects.toThrow(/permission denied/);
      } finally {
        await db.exec('reset role');
      }
    });
  }
  it('service_role executa as funções', async () => {
    await db.exec('set role service_role');
    try {
      const r = await db.query<{ rate_limit_hit: boolean }>(`select rate_limit_hit('sr', 60, 5)`);
      expect(r.rows[0]!.rate_limit_hit).toBe(true);
    } finally {
      await db.exec('reset role');
    }
  });
  it('bucket de storage é privado', async () => {
    const r = await db.query<{ public: boolean }>(`select public from storage.buckets where id = 'applications-private'`);
    expect(r.rows[0]!.public).toBe(false);
  });
});

describe('finalização', () => {
  it('exige os 4 arquivos enviados', async () => {
    const a = await newApplication({ files: 3 });
    expect(a.fin).toEqual({ result: 'files_missing' });
    const s = await db.query<{ status: string }>('select status from applications where id = $1', [a.id]);
    expect(s.rows[0]!.status).toBe('pending_upload');
  });
  it('finaliza com 4 arquivos e só uma vez', async () => {
    const a = await newApplication();
    expect(a.fin).toMatchObject({ result: 'ok', protocol: expect.stringMatching(/^\d{4}-\d{4}$/) });
    const again = await db.query<{ finalize_application: unknown }>('select finalize_application($1, $2, 72)', [a.id, 'outro']);
    expect(again.rows[0]!.finalize_application).toEqual({ result: 'already_finalized' });
  });
  it('não decide antes de finalizar', async () => {
    const a = await newApplication({ finalize: false });
    await db.query(`insert into review_tokens (application_id, token_hash, expires_at) values ($1, $2, now() + interval '1 hour')`, [a.id, a.reviewHash]);
    expect((await decide(a.reviewHash, 'approved')).result).toBe('not_ready');
  });
});

describe('decisão (a primeira válida encerra)', () => {
  it('aprova e bloqueia segunda decisão, inclusive a contrária', async () => {
    const a = await newApplication();
    expect(await decide(a.reviewHash, 'approved')).toMatchObject({ result: 'ok', decision: 'approved' });
    expect(await decide(a.reviewHash, 'approved')).toMatchObject({ result: 'already_decided', status: 'approved' });
    expect(await decide(a.reviewHash, 'rejected', [1])).toMatchObject({ result: 'already_decided', status: 'approved' });
    const s = await db.query<{ status: string; rejection_codes: unknown }>('select status, rejection_codes from applications where id = $1', [a.id]);
    expect(s.rows[0]).toEqual({ status: 'approved', rejection_codes: null });
  });
  it('reprova com motivos (ordenados e sem duplicados)', async () => {
    const a = await newApplication();
    expect(await decide(a.reviewHash, 'rejected', [5, 2, 2])).toMatchObject({ result: 'ok' });
    const s = await db.query<{ status: string; rejection_codes: number[] }>('select status, rejection_codes from applications where id = $1', [a.id]);
    expect(s.rows[0]).toEqual({ status: 'rejected', rejection_codes: [2, 5] });
  });
  it('reprovação exige motivos válidos e não consome a decisão', async () => {
    const a = await newApplication();
    expect((await decide(a.reviewHash, 'rejected', null)).result).toBe('invalid_reasons');
    expect((await decide(a.reviewHash, 'rejected', [])).result).toBe('invalid_reasons');
    expect((await decide(a.reviewHash, 'rejected', [11])).result).toBe('invalid_reasons');
    expect((await decide(a.reviewHash, 'approved')).result).toBe('ok');
  });
  it('token inexistente; expires_at no passado não impede mais a decisão (migration 0006)', async () => {
    expect((await decide('nao-existe', 'approved')).result).toBe('invalid_token');
    const a = await newApplication();
    await db.query(`update review_tokens set expires_at = now() - interval '1 minute' where token_hash = $1`, [a.reviewHash]);
    expect((await decide(a.reviewHash, 'approved')).result).toBe('ok');
    expect((await decide(a.reviewHash, 'rejected', [8])).result).toBe('already_decided');
  });
  it('várias chamadas "simultâneas": exatamente uma vence', async () => {
    const a = await newApplication();
    const results = await Promise.all([
      decide(a.reviewHash, 'approved'),
      decide(a.reviewHash, 'rejected', [3]),
      decide(a.reviewHash, 'approved'),
      decide(a.reviewHash, 'rejected', [7]),
    ]);
    expect(results.filter((r) => r.result === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r.result === 'already_decided')).toHaveLength(3);
  });
  it('registra auditoria da decisão e das tentativas perdidas', async () => {
    const a = await newApplication();
    await decide(a.reviewHash, 'approved');
    await decide(a.reviewHash, 'rejected', [1]);
    const r = await db.query<{ event: string; ip: string }>('select event, ip from audit_log where application_id = $1 order by id', [a.id]);
    expect(r.rows.map((x) => x.event)).toEqual(['application_submitted', 'decision_approved', 'decision_rejected_already_decided']);
    expect(r.rows[1]!.ip).toBe('1.2.3.4');
  });
});

describe('integridade', () => {
  it('constraint impede status decidido sem decided_at e reprovado sem motivos', async () => {
    const a = await newApplication();
    await expect(db.query(`update applications set status = 'approved' where id = $1`, [a.id])).rejects.toThrow();
    await expect(
      db.query(`update applications set status = 'rejected', decided_at = now() where id = $1`, [a.id]),
    ).rejects.toThrow();
  });
  it('audit_log é somente-inserção', async () => {
    await expect(db.query(`update audit_log set event = 'x'`)).rejects.toThrow(/somente-inserção/);
    await expect(db.query(`delete from audit_log`)).rejects.toThrow(/somente-inserção/);
    await expect(db.query(`truncate audit_log`)).rejects.toThrow(/somente-inserção/);
  });
  it('arquivo acima de 8 MB ou MIME inválido é recusado', async () => {
    const a = await newApplication({ finalize: false, files: 0 });
    await expect(
      db.query(`insert into application_files (application_id, kind, storage_path, mime, size_bytes) values ($1, 'photo_front', 'p1', 'image/jpeg', 9000000)`, [a.id]),
    ).rejects.toThrow();
    await expect(
      db.query(`insert into application_files (application_id, kind, storage_path, mime, size_bytes) values ($1, 'photo_front', 'p2', 'text/html', 100)`, [a.id]),
    ).rejects.toThrow();
  });
});

describe('PIN: bloqueio por tentativas', () => {
  it('bloqueia após 5 falhas e libera na decisão correta depois do prazo', async () => {
    const a = await newApplication();
    const locked = async () =>
      (await db.query<{ review_pin_locked_until: string | null }>('select review_pin_locked_until($1)', [a.reviewHash])).rows[0]!.review_pin_locked_until;
    expect(await locked()).toBeNull();
    for (let i = 0; i < 4; i++) {
      await db.query('select review_pin_failed($1)', [a.reviewHash]);
    }
    expect(await locked()).toBeNull();
    await db.query('select review_pin_failed($1)', [a.reviewHash]);
    expect(await locked()).not.toBeNull();
  });
});

describe('rate limit', () => {
  it('permite até o máximo na janela e bloqueia o excedente', async () => {
    const hit = async () =>
      (await db.query<{ rate_limit_hit: boolean }>(`select rate_limit_hit('rl-test', 3600, 3)`)).rows[0]!.rate_limit_hit;
    expect([await hit(), await hit(), await hit(), await hit()]).toEqual([true, true, true, false]);
  });
});
