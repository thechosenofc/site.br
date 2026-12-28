import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatProtocol } from '../shared/code';
import { createHandlers } from '../netlify/functions/_lib/handlers';
import { JPEG, PNG, makeDeps, newDatabase, post, validBody } from './helpers/fakes';

let pg: PGlite;
beforeAll(async () => { pg = await newDatabase(); });

let n = 0;
/** Cria uma candidatura com 4 arquivos confirmados e devolve o id (sem finalizar). */
async function draft() {
  n += 1;
  const r = await pg.query<{ id: string }>(
    `insert into applications (full_name, age_informed, state, city, religion, phone, doc_type, birth_date, consent_at, status_token_hash)
     values ('Fulano de Tal', 20, 'PB', 'João Pessoa', 'Cristão', '83999999999', 'rg', '2005-10-15', now(), $1) returning id`, [`st-${n}`]);
  const id = r.rows[0]!.id;
  for (const k of ['id_document', 'photo_front', 'photo_left', 'photo_right']) {
    await pg.query(`insert into application_files (application_id, kind, storage_path, mime, size_bytes, uploaded_at) values ($1,$2,$3,'image/jpeg',10,now())`, [id, k, `${id}/${k}.jpg`]);
  }
  return id;
}
const finalize = async (id: string) => {
  n += 1;
  const r = await pg.query<{ v: { result: string; protocol?: string } }>('select finalize_application($1, $2, 72) as v', [id, `rv-${n}`]);
  return r.rows[0]!.v;
};
const next = async (at: string) => (await pg.query<{ v: { number: number; year: number; protocol: string } }>('select next_protocol($1::timestamptz) as v', [at])).rows[0]!.v;

describe('protocolo sequencial', () => {
  it('formata 0001-2026 e cresce além de 4 dígitos', () => {
    expect(formatProtocol(1, 2026)).toBe('0001-2026');
    expect(formatProtocol(12345, 2027)).toBe('12345-2027');
    expect(formatProtocol(null, 2026)).toBeNull();
  });

  it('candidaturas finalizadas recebem 0001, 0002, 0003 em sequência', async () => {
    const year = new Date().getFullYear();
    const got = [];
    for (let i = 0; i < 3; i++) got.push((await finalize(await draft())).protocol);
    expect(got).toEqual([`0001-${year}`, `0002-${year}`, `0003-${year}`]);
  });

  it('finalizar de novo não consome nem troca o protocolo', async () => {
    const id = await draft();
    const first = await finalize(id);
    const again = await finalize(id);
    expect(again).toEqual({ result: 'already_finalized' });
    const after = await finalize(await draft());
    expect(Number(after.protocol!.split('-')[0])).toBe(Number(first.protocol!.split('-')[0]) + 1);
  });

  it('falha (arquivos faltando) não gasta número e rascunhos abandonados não geram lacuna', async () => {
    const incomplete = (await pg.query<{ id: string }>(
      `insert into applications (full_name, age_informed, state, city, religion, phone, doc_type, birth_date, consent_at, status_token_hash)
       values ('Sem Arquivos', 20, 'PB', 'João Pessoa', 'Cristão', '83999999998', 'rg', '2005-10-15', now(), 'st-incompleto') returning id`)).rows[0]!.id;
    const before = (await pg.query<{ last_number: number }>('select last_number from protocol_counter')).rows[0]!.last_number;
    expect((await finalize(incomplete)).result).toBe('files_missing');
    const mid = (await pg.query<{ last_number: number }>('select last_number from protocol_counter')).rows[0]!.last_number;
    expect(mid).toBe(before);
    const ok = await finalize(await draft());
    expect(Number(ok.protocol!.split('-')[0])).toBe(before + 1);
  });

  it('mudança de ano: o número continua e só o sufixo muda (nunca reinicia)', async () => {
    const last = (await pg.query<{ last_number: number }>('select last_number from protocol_counter')).rows[0]!.last_number;
    const pad = (x: number) => String(x).padStart(4, '0');
    expect((await next('2026-12-31T20:00:00-03:00')).protocol).toBe(`${pad(last + 1)}-2026`);
    // 2027-01-01 00:30 em Brasília (= 03:30 UTC) já é 2027; 2026-12-31 23:30 em Brasília (= 02:30 UTC de 2027) ainda é 2026.
    expect((await next('2027-01-01T03:30:00Z')).protocol).toBe(`${pad(last + 2)}-2027`);
    expect((await next('2027-01-01T02:30:00Z')).protocol).toBe(`${pad(last + 3)}-2026`);
    expect((await next('2027-06-10T12:00:00Z')).protocol).toBe(`${pad(last + 4)}-2027`);
    expect((await next('2028-02-01T12:00:00Z')).protocol).toBe(`${pad(last + 5)}-2028`);
  });

  it('não trunca acima de 9999: mínimo de 4 dígitos, número completo preservado', async () => {
    const db = await newDatabase();
    const seq = async () => (await db.query<{ v: { protocol: string } }>("select next_protocol('2026-05-01T12:00:00Z') as v")).rows[0]!.v.protocol;
    await db.exec('update protocol_counter set last_number = 9998');
    expect(await seq()).toBe('9999-2026');
    expect(await seq()).toBe('10000-2026');
    expect(await seq()).toBe('10001-2026');
    await db.exec('update protocol_counter set last_number = 123455');
    expect(await seq()).toBe('123456-2026');
  });

  it('exemplo do enunciado: 0001/0002/0003 em 2026, depois 0004/0005/0006 em 2027', async () => {
    const db = await newDatabase();
    const seq = async (at: string) => (await db.query<{ v: { protocol: string } }>('select next_protocol($1::timestamptz) as v', [at])).rows[0]!.v.protocol;
    const out = [];
    for (const at of ['2026-03-01T12:00:00Z', '2026-07-01T12:00:00Z', '2026-12-30T12:00:00Z', '2027-02-01T12:00:00Z', '2027-02-02T12:00:00Z', '2027-02-03T12:00:00Z']) out.push(await seq(at));
    expect(out).toEqual(['0001-2026', '0002-2026', '0003-2026', '0004-2027', '0005-2027', '0006-2027']);
  });

  it('candidaturas simultâneas: sem duplicidade e sem lacunas', async () => {
    const ids = await Promise.all(Array.from({ length: 25 }, () => draft()));
    const res = await Promise.all(ids.map((id) => finalize(id)));
    const nums = res.map((r) => Number(r.protocol!.split('-')[0]));
    expect(new Set(nums).size).toBe(25);
    const sorted = [...nums].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]).toBe(sorted[i - 1]! + 1);
    const dup = await pg.query('select protocol_number from applications where protocol_number is not null group by 1 having count(*) > 1');
    expect(dup.rows).toHaveLength(0);
  });

  it('UNIQUE impede número repetido mesmo por escrita direta', async () => {
    await expect(pg.query(`update applications set protocol_number = 1, protocol_year = 2026 where protocol_number = 2`)).rejects.toThrow();
  });

  it('o contador é de linha única e papéis públicos não executam next_protocol', async () => {
    await expect(pg.query('insert into protocol_counter (id, last_number) values (false, 0)')).rejects.toThrow();
    const r = await pg.query<{ a: boolean; s: boolean }>(
      `select has_function_privilege('anon','public.next_protocol(timestamptz)','execute') a,
              has_function_privilege('service_role','public.next_protocol(timestamptz)','execute') s`);
    expect(r.rows[0]).toEqual({ a: false, s: true });
  });
});

describe('migration 0007 sobre dados antigos', () => {
  it('numera retroativamente só as enviadas, na ordem de envio, sem tocar decisões', async () => {
    const db = new PGlite();
    await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`);
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(__dirname, '..', 'supabase', 'migrations');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files.filter((x) => !x.startsWith('0007'))) await db.exec(readFileSync(join(dir, f), 'utf8'));

    const ins = (name: string, status: string, sub: string | null, dec: string | null, codes: string, h: string) => db.query(
      `insert into applications (full_name, age_informed, state, city, religion, phone, doc_type, birth_date, consent_at, status_token_hash, status, submitted_at, decided_at, rejection_codes)
       values ($1, 20, 'PB', 'João Pessoa', 'Cristão', '83999999999', 'rg', '2005-10-15', now(), $2, $3, $4, $5, ${codes})`, [name, h, status, sub, dec]);
    await ins('Segunda', 'rejected', '2026-02-01T12:00:00Z', '2026-02-02T12:00:00Z', "'{2,5}'", 'h2');
    await ins('Primeira', 'approved', '2026-01-10T12:00:00Z', '2026-01-11T12:00:00Z', 'null', 'h1');
    await ins('Rascunho', 'pending_upload', null, null, 'null', 'h3');
    await ins('Terceira', 'pending_review', '2026-03-01T12:00:00Z', null, 'null', 'h4');

    const before = (await db.query('select id, status, decided_at, rejection_codes from applications order by id')).rows;
    await db.exec(readFileSync(join(dir, files.find((f) => f.startsWith('0007'))!), 'utf8'));
    const rows = (await db.query<{ full_name: string; protocol_number: number | null; protocol_year: number | null }>(
      'select full_name, protocol_number, protocol_year from applications order by protocol_number nulls last')).rows;
    expect(rows).toEqual([
      { full_name: 'Primeira', protocol_number: 1, protocol_year: 2026 },
      { full_name: 'Segunda', protocol_number: 2, protocol_year: 2026 },
      { full_name: 'Terceira', protocol_number: 3, protocol_year: 2026 },
      { full_name: 'Rascunho', protocol_number: null, protocol_year: null },
    ]);
    expect((await db.query('select id, status, decided_at, rejection_codes from applications order by id')).rows).toEqual(before);
    expect((await db.query<{ last_number: number }>('select last_number from protocol_counter')).rows[0]!.last_number).toBe(3);
  });
});

describe('protocolo na API e na notificação (ponta a ponta)', () => {
  it('cada finalização notifica com protocolo próprio; a revisão exibe o protocolo', async () => {
    const db = await newDatabase();
    const { deps, storage, events } = makeDeps(db, { ADMIN_PIN: 'pin-secreto-123' } as never);
    const h = createHandlers(() => deps);
    const created: Array<{ applicationId: string; statusToken: string }> = [];
    for (let i = 0; i < 3; i++) {
      const res = await h.create(post('/api/applications', { ...validBody(), phone: `8399999000${i}`, phoneConfirm: `8399999000${i}` }), { ip: `10.9.0.${i}` });
      expect(res.status).toBe(201);
      const body = await res.json() as { applicationId: string; statusToken: string };
      created.push(body);
      for (const [k, bytes] of [['id_document', JPEG], ['photo_front', JPEG], ['photo_left', PNG], ['photo_right', PNG]] as const) {
        storage.put(`${body.applicationId}/${k}.${bytes === JPEG ? 'jpg' : 'png'}`, bytes);
      }
    }
    const fins = await Promise.all(created.map((c, i) => h.finalize(post('/api/applications/finalize', c), { ip: `10.9.1.${i}` })));
    expect(fins.map((r) => r.status)).toEqual([200, 200, 200]);
    const year = new Date().getFullYear();
    expect(events.map((e) => e.protocol).sort()).toEqual([`0001-${year}`, `0002-${year}`, `0003-${year}`]);
    expect(new Set(events.map((e) => e.applicationId)).size).toBe(3);

    const ev = events.find((e) => e.protocol === `0002-${year}`)!;
    const open = await h.reviewOpen(post('/api/review/open', { token: ev.reviewToken, pin: 'pin-secreto-123' }), { ip: '10.9.2.1' });
    const view = await open.json() as { protocol: string };
    expect(view.protocol).toBe(`0002-${year}`);
  });
});
