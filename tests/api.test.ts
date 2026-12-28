import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../netlify/functions/_lib/env';
import { createHandlers } from '../netlify/functions/_lib/handlers';
import { hashToken } from '../netlify/functions/_lib/tokens';
import { UF_LIST } from '../shared/constants';
import { isValidBrazilPhone } from '../shared/phone';
import { createApplicationSchema } from '../shared/schema';
import { HTML, JPEG, PNG, TEST_ENV, makeDeps, newDatabase, pgliteDb, post, validBody } from './helpers/fakes';

let pg: PGlite;
beforeAll(async () => { pg = await newDatabase(); });
afterEach(() => vi.restoreAllMocks());

const count = async (sql: string, params: unknown[] = []) =>
  Number((await pg.query<{ n: string }>(`select count(*)::text as n ${sql}`, params)).rows[0]!.n);

/** Cria uma candidatura pela API e devolve tudo que o navegador receberia. */
async function createApp(overrides = {}, ip = '10.0.0.1') {
  const { deps, storage, events } = makeDeps(pg, overrides);
  const h = createHandlers(() => deps);
  const res = await h.create(post('/api/applications', validBody()), { ip });
  const body = (await res.json()) as { applicationId: string; statusToken: string; uploads: Array<{ kind: string; signedUrl: string }> };
  return { h, deps, storage, events, res, body };
}

const upload = (storage: { put: (p: string, b: Uint8Array) => void }, id: string, which: Record<string, Uint8Array>) => {
  const ext: Record<string, string> = { id_document: 'jpg', photo_front: 'jpg', photo_left: 'png', photo_right: 'png' };
  for (const [kind, bytes] of Object.entries(which)) storage.put(`${id}/${kind}.${ext[kind]}`, bytes);
};
const validFiles = { id_document: JPEG, photo_front: JPEG, photo_left: PNG, photo_right: PNG };

describe('variáveis de ambiente', () => {
  it('falha listando só os NOMES inválidos, nunca os valores', () => {
    let msg = '';
    try { loadEnv({ SUPABASE_URL: 'não-é-url', SUPABASE_SERVICE_ROLE_KEY: 'curta', SITE_URL: 'https://ok.com' }); } catch (e) { msg = String(e); }
    expect(msg).toContain('SUPABASE_URL');
    expect(msg).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(msg).not.toContain('não-é-url');
    expect(msg).not.toContain('curta');
  });
});

describe('POST /api/applications', () => {
  it('cria a candidatura e devolve 4 URLs assinadas, sem expor segredos', async () => {
    const { res, body, storage, deps } = await createApp();
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body.statusToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.uploads.map((u) => u.kind).sort()).toEqual(['id_document', 'photo_front', 'photo_left', 'photo_right']);
    expect(storage.issued).toHaveLength(4);
    expect(storage.issued.every((p) => p.startsWith(`${body.applicationId}/`))).toBe(true);
    expect(JSON.stringify(body)).not.toContain(deps.env.SUPABASE_SERVICE_ROLE_KEY);

    const app = await pg.query<{ status: string; status_token_hash: string; phone: string; full_name: string }>(
      'select status, status_token_hash, phone, full_name from applications where id = $1', [body.applicationId]);
    expect(app.rows[0]).toMatchObject({ status: 'pending_upload', phone: '83999999999', full_name: 'João Silva Santos' });
    expect(app.rows[0]!.status_token_hash).toBe(hashToken(body.statusToken));
    expect(app.rows[0]!.status_token_hash).not.toBe(body.statusToken);
    expect(await count('from application_files where application_id = $1 and uploaded_at is null', [body.applicationId])).toBe(4);
    expect(await count('from review_tokens where application_id = $1', [body.applicationId])).toBe(0);
  });

  it('registra auditoria com IP', async () => {
    const { body } = await createApp({}, '203.0.113.9');
    const r = await pg.query<{ event: string; ip: string | null }>('select event, ip from audit_log where application_id = $1 order by id', [body.applicationId]);
    expect(r.rows.map((x) => x.event)).toEqual(['application_created', 'upload_urls_issued']);
    expect(r.rows[1]!.ip).toBe('203.0.113.9');
  });

  it('rejeita payload inválido informando só os campos (sem ecoar valores) e sem gravar nada', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    const before = await count('from applications');
    const bad = { ...validBody(), fullName: 'X', phoneConfirm: '83900000000', secretoNoCampo: 'SEGREDO-DO-USUARIO' };
    const res = await h.create(post('/api/applications', bad));
    const json = (await res.json()) as { error: string; fields: string[] };
    expect(res.status).toBe(400);
    expect(json.error).toBe('invalid_request');
    expect(json.fields).toEqual(expect.arrayContaining(['fullName', 'phoneConfirm']));
    expect(JSON.stringify(json)).not.toContain('SEGREDO-DO-USUARIO');
    expect(await count('from applications')).toBe(before);
  });

  it('rejeita campo-isca, JSON inválido, content-type errado, corpo grande, método e origem', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    expect((await h.create(post('/api/applications', { ...validBody(), website: 'spam' }))).status).toBe(400);
    expect((await h.create(post('/api/applications', '{quebrado'))).status).toBe(400);
    expect((await h.create(post('/api/applications', validBody(), { 'content-type': 'text/plain' }))).status).toBe(415);
    expect((await h.create(post('/api/applications', { ...validBody(), lixo: 'x'.repeat(40_000) }))).status).toBe(413);
    expect((await h.create(new Request('https://x.test/api/applications', { method: 'GET' }))).status).toBe(405);
    expect((await h.create(post('/api/applications', validBody(), { origin: 'https://site-malicioso.com' }))).status).toBe(403);
    expect((await h.create(post('/api/applications', validBody(), { origin: TEST_ENV.SITE_URL }))).status).toBe(201);
  });

  it('rate limit por IP (429 + Retry-After) sem bloquear outros IPs', async () => {
    const { deps } = makeDeps(pg, { RATE_LIMIT_CREATE_PER_HOUR: 2 });
    const h = createHandlers(() => deps);
    const hit = (ip: string) => h.create(post('/api/applications', validBody()), { ip });
    expect((await hit('198.51.100.1')).status).toBe(201);
    expect((await hit('198.51.100.1')).status).toBe(201);
    const blocked = await hit('198.51.100.1');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('3600');
    expect((await hit('198.51.100.2')).status).toBe(201);
  });

  it('rate limit global', async () => {
    const { deps } = makeDeps(pg, { RATE_LIMIT_CREATE_PER_HOUR: 1000, RATE_LIMIT_GLOBAL_CREATE_PER_HOUR: 1 });
    await pg.exec(`delete from rate_limits`);
    const h = createHandlers(() => deps);
    expect((await h.create(post('/api/applications', validBody()), { ip: '192.0.2.1' })).status).toBe(201);
    expect((await h.create(post('/api/applications', validBody()), { ip: '192.0.2.2' })).status).toBe(429);
  });

  it('erro interno vira 500 genérico, sem detalhes e sem dados pessoais no log', async () => {
    const { deps } = makeDeps(pg);
    deps.db.createApplication = async () => { throw new Error('conexão recusada'); };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await createHandlers(() => deps).create(post('/api/applications', validBody()));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain('conexão recusada');
    expect(logged).not.toContain('João Silva Santos');
    expect(logged).not.toContain('83999999999');
  });
});

describe('POST /api/applications/finalize', () => {
  const fin = (h: ReturnType<typeof createHandlers>, applicationId: string, statusToken: string, ip = '10.0.0.1') =>
    h.finalize(post('/api/applications/finalize', { applicationId, statusToken }), { ip });

  it('NÃO encaminha candidatura incompleta (3 de 4 arquivos)', async () => {
    const { h, storage, events, body } = await createApp();
    upload(storage, body.applicationId, { id_document: JPEG, photo_front: JPEG, photo_left: PNG });
    const res = await fin(h, body.applicationId, body.statusToken);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'files_missing', missing: ['photo_right'] });
    const app = await pg.query<{ status: string }>('select status from applications where id = $1', [body.applicationId]);
    expect(app.rows[0]!.status).toBe('pending_upload');
    expect(await count('from review_tokens where application_id = $1', [body.applicationId])).toBe(0);
    expect(events).toHaveLength(0);
  });

  it('NÃO encaminha sem nenhum arquivo enviado', async () => {
    const { h, events, body } = await createApp();
    const res = await fin(h, body.applicationId, body.statusToken);
    expect(res.status).toBe(409);
    expect(events).toHaveLength(0);
  });

  it('token errado e id inexistente recebem a MESMA resposta 404', async () => {
    const { h, body } = await createApp();
    const wrongToken = await fin(h, body.applicationId, 'A'.repeat(43));
    const unknownId = await fin(h, '00000000-0000-4000-8000-000000000000', body.statusToken);
    expect(wrongToken.status).toBe(404);
    expect(unknownId.status).toBe(404);
    expect(await wrongToken.json()).toEqual(await unknownId.json());
    expect((await h.finalize(post('/api/applications/finalize', { applicationId: 'xx', statusToken: 'yy' }))).status).toBe(400);
  });

  it('recusa arquivo cujo CONTEÚDO não bate com o tipo declarado, remove-o e permite reenviar', async () => {
    const { h, storage, events, body } = await createApp();
    upload(storage, body.applicationId, { ...validFiles, photo_front: HTML });
    const res = await fin(h, body.applicationId, body.statusToken);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'file_invalid', invalid: ['photo_front'] });
    expect(storage.objects.has(`${body.applicationId}/photo_front.jpg`)).toBe(false);
    expect(events).toHaveLength(0);

    upload(storage, body.applicationId, { photo_front: JPEG }); // reenvio
    expect((await fin(h, body.applicationId, body.statusToken)).status).toBe(200);
  });

  it('recusa arquivo vazio e acima de 8 MB', async () => {
    const a = await createApp();
    upload(a.storage, a.body.applicationId, { ...validFiles, photo_left: new Uint8Array(0) });
    expect(await (await fin(a.h, a.body.applicationId, a.body.statusToken)).json()).toMatchObject({ invalid: ['photo_left'] });

    const b = await createApp();
    const big = new Uint8Array(8 * 1024 * 1024 + 1); big.set(JPEG);
    upload(b.storage, b.body.applicationId, { ...validFiles, id_document: big });
    expect(await (await fin(b.h, b.body.applicationId, b.body.statusToken)).json()).toMatchObject({ invalid: ['id_document'] });
  });

  it('com os 4 arquivos válidos: abre a análise e dispara o gancho da Etapa 4 uma vez', async () => {
    const { h, storage, events, body } = await createApp();
    upload(storage, body.applicationId, validFiles);
    const res = await fin(h, body.applicationId, body.statusToken);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'pending_review' });

    const app = await pg.query<{ status: string; submitted_at: string | null }>('select status, submitted_at from applications where id = $1', [body.applicationId]);
    expect(app.rows[0]!.status).toBe('pending_review');
    expect(app.rows[0]!.submitted_at).not.toBeNull();
    expect(await count('from application_files where application_id = $1 and uploaded_at is not null', [body.applicationId])).toBe(4);

    expect(events).toHaveLength(1);
    expect(events[0]!.applicationId).toBe(body.applicationId);
    expect(events[0]!.reviewToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const tok = await pg.query<{ token_hash: string; expires_at: string }>('select token_hash, expires_at from review_tokens where application_id = $1', [body.applicationId]);
    expect(tok.rows).toHaveLength(1);
    expect(tok.rows[0]!.token_hash).toBe(hashToken(events[0]!.reviewToken)); // só o hash fica no banco
    expect(tok.rows[0]!.token_hash).not.toBe(events[0]!.reviewToken);
  });

  it('é idempotente: repetir não cria novo token nem notifica de novo', async () => {
    const { h, storage, events, body } = await createApp();
    upload(storage, body.applicationId, validFiles);
    await fin(h, body.applicationId, body.statusToken);
    const again = await fin(h, body.applicationId, body.statusToken);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ status: 'pending_review', alreadySubmitted: true });
    expect(events).toHaveLength(1);
    expect(await count('from review_tokens where application_id = $1', [body.applicationId])).toBe(1);
  });

  it('finalizações simultâneas: só uma abre a análise', async () => {
    const { h, storage, events, body } = await createApp();
    upload(storage, body.applicationId, validFiles);
    const results = await Promise.all([1, 2, 3].map(() => fin(h, body.applicationId, body.statusToken)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(events).toHaveLength(1);
    expect(await count('from review_tokens where application_id = $1', [body.applicationId])).toBe(1);
  });

  it('rate limit do finalize', async () => {
    const { h, body } = await createApp({ RATE_LIMIT_FINALIZE_PER_HOUR: 2 });
    const ip = '198.51.100.77';
    expect((await fin(h, body.applicationId, body.statusToken, ip)).status).toBe(409);
    expect((await fin(h, body.applicationId, body.statusToken, ip)).status).toBe(409);
    expect((await fin(h, body.applicationId, body.statusToken, ip)).status).toBe(429);
  });
});

describe('banco: funções da Etapa 3 (isolamento)', () => {
  it('anon/authenticated não executam create_application nem confirm_file_upload', async () => {
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`set role ${role}`);
      try {
        await expect(pg.query(`select create_application('{}'::jsonb, 'h', '[]'::jsonb)`)).rejects.toThrow(/permission denied/);
        await expect(pg.query(`select confirm_file_upload('00000000-0000-4000-8000-000000000000', 'photo_front', 1)`)).rejects.toThrow(/permission denied/);
      } finally { await pg.exec('reset role'); }
    }
  });

  it('create_application é tudo-ou-nada: dados inválidos não deixam resíduo', async () => {
    const before = await count('from applications');
    const data = { fullName: 'João Silva', ageInformed: 20, state: 'PB', city: 'JP', religion: 'Cristão', phone: '83999999999', docType: 'rg', birthDate: '2005-10-15', ministries: [] };
    const files = [
      { kind: 'id_document', mime: 'image/jpeg', size: 10 }, { kind: 'photo_front', mime: 'image/jpeg', size: 10 },
      { kind: 'photo_left', mime: 'image/png', size: 10 }, { kind: 'photo_right', mime: 'text/html', size: 10 }, // tipo proibido
    ];
    await expect(pg.query('select create_application($1::jsonb, $2, $3::jsonb)', [JSON.stringify(data), 'h-x', JSON.stringify(files)])).rejects.toThrow();
    expect(await count('from applications')).toBe(before);
    // tipos repetidos (2x photo_front) também falham
    const dup = [files[0], files[1], files[1], files[2]];
    await expect(pg.query('select create_application($1::jsonb, $2, $3::jsonb)', [JSON.stringify(data), 'h-y', JSON.stringify(dup)])).rejects.toThrow();
    expect(await count('from applications')).toBe(before);
  });

  it('confirm_file_upload só vale em pending_upload', async () => {
    const { h, storage, body } = await createApp();
    upload(storage, body.applicationId, validFiles);
    await h.finalize(post('/api/applications/finalize', { applicationId: body.applicationId, statusToken: body.statusToken }));
    const r = await pg.query<{ v: boolean }>(`select confirm_file_upload($1, 'photo_front', 5) as v`, [body.applicationId]);
    expect(r.rows[0]!.v).toBe(false);
  });
});

describe('consistência formulário → schema → RPC → banco (opção A: só Brasil)', () => {
  const rowOf = async (id: string) =>
    (await pg.query<{ church: string | null; favorite_verse: string | null; favorite_praise: string | null; ministries: string[]; state: string; phone: string }>(
      'select church, favorite_verse, favorite_praise, ministries, state, phone from applications where id = $1', [id])).rows[0]!;

  it('igreja, versículo e louvor vazios, em branco ou ausentes viram NULL (etapa 6 é voluntária)', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    const body = { ...validBody(), church: '   ', favoriteVerse: '', ministries: [] } as Record<string, unknown>;
    delete body['favoritePraise'];
    const res = await h.create(post('/api/applications', body), { ip: '10.9.0.1' });
    expect(res.status).toBe(201);
    const row = await rowOf(((await res.json()) as { applicationId: string }).applicationId);
    expect(row).toMatchObject({ church: null, favorite_verse: null, favorite_praise: null, ministries: [] });
  });

  it('valores preenchidos são gravados sem alteração de conteúdo (espaços normalizados)', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    const res = await h.create(post('/api/applications', {
      ...validBody(), church: '  Comunidade   Batista ', favoriteVerse: '1 João 2:14', favoritePraise: 'Raridade',
      ministries: ['Louvor', 'Mídia'],
    }), { ip: '10.9.0.2' });
    const row = await rowOf(((await res.json()) as { applicationId: string }).applicationId);
    expect(row).toMatchObject({ church: 'Comunidade Batista', favorite_verse: '1 João 2:14', favorite_praise: 'Raridade', ministries: ['Louvor', 'Mídia'] });
  });

  it('"Ainda não participo de nenhum" é gravado como ministério', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    const res = await h.create(post('/api/applications', { ...validBody(), ministries: ['Ainda não participo de nenhum'] }), { ip: '10.9.0.3' });
    expect(res.status).toBe(201);
    const row = await rowOf(((await res.json()) as { applicationId: string }).applicationId);
    expect(row.ministries).toEqual(['Ainda não participo de nenhum']);
  });

  it('as 27 UFs são aceitas pelo schema e pelo banco', async () => {
    const db = pgliteDb(pg);
    expect(UF_LIST).toHaveLength(27);
    for (const [i, state] of UF_LIST.entries()) {
      const parsed = createApplicationSchema.parse({ ...validBody(), state });
      const created = await db.createApplication(parsed, `uf-status-${i}`);
      expect((await rowOf(created.id)).state).toBe(state);
    }
  });

  it('estado "Nenhum", vazio ou inventado é recusado pela API e pelo banco', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    for (const state of ['Nenhum', '', 'XX', 'pb', null]) {
      const res = await h.create(post('/api/applications', { ...validBody(), state }), { ip: '10.9.0.4' });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { fields: string[] }).fields).toContain('state');
    }
    // mesmo ignorando o schema, o banco exige duas letras maiúsculas e não aceita NULL
    const base = JSON.stringify({ fullName: 'João Silva', ageInformed: 20, city: 'JP', religion: 'Cristão', phone: '83999999999', docType: 'rg', birthDate: '2005-10-15', ministries: [] });
    const files = JSON.stringify(validBody().files);
    for (const state of ['Nenhum', 'pb', 'XXX']) {
      await expect(pg.query('select create_application(($1::jsonb || jsonb_build_object($2::text, $3::text)), $4, $5::jsonb)', [base, 'state', state, `bad-${state}`, files])).rejects.toThrow();
    }
    await expect(pg.query('select create_application($1::jsonb, $2, $3::jsonb)', [base, 'bad-null', files])).rejects.toThrow();
  });

  it('telefone: só número brasileiro é aceito pela API e pelo banco', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    const res = await h.create(post('/api/applications', { ...validBody(), phone: '+1 202 555 0143', phoneConfirm: '+1 202 555 0143' }), { ip: '10.9.0.5' });
    expect(res.status).toBe(400);
  });

  it('a restrição de telefone do banco tem paridade com a validação da aplicação', async () => {
    const { body } = await createApp({}, '10.9.0.6');
    const samples = [
      '83999999999', '8333334444', '11987654321', '1133334444', '21999990000', '99988887777',
      '12025550143', '10999999999', '83899999999', '8366664444', '0399999999', '839999999', '839999999999',
      '8319999999', '83abc999999', '', '5583999999999',
    ];
    for (const n of samples) {
      const accepted = await pg.query('update applications set phone = $1 where id = $2', [n, body.applicationId]).then(() => true, () => false);
      expect({ n, db: accepted }).toEqual({ n, db: isValidBrazilPhone(n) });
    }
  });
});
describe('anti-robô', () => {
  it('honeypot preenchido: 400 sem citar o nome do campo-isca', async () => {
    const { deps } = makeDeps(pg);
    const res = await createHandlers(() => deps).create(post('/api/applications', { ...validBody(), website: 'spam' }), { ip: '10.7.0.1' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toContain('website');
  });

  it('com Turnstile configurado: sem token ou token recusado = 400; token válido = 201', async () => {
    const verify = vi.fn(async (t: string | undefined) => t === 'ok');
    const { deps } = makeDeps(pg, { TURNSTILE_SECRET_KEY: 'segredo-turnstile' });
    const h = createHandlers(() => ({ ...deps, verifyHuman: verify }));
    const semToken = await h.create(post('/api/applications', validBody()), { ip: '10.7.0.2' });
    expect(semToken.status).toBe(400);
    expect(((await semToken.json()) as { error: string }).error).toBe('bot_check_failed');
    expect((await h.create(post('/api/applications', { ...validBody(), turnstileToken: 'ruim' }), { ip: '10.7.0.2' })).status).toBe(400);
    expect((await h.create(post('/api/applications', { ...validBody(), turnstileToken: 'ok' }), { ip: '10.7.0.2' })).status).toBe(201);
  });

  it('sem TURNSTILE_SECRET_KEY a verificação fica desligada (fluxo atual intacto)', async () => {
    const verify = vi.fn(async () => false);
    const { deps } = makeDeps(pg);
    const res = await createHandlers(() => ({ ...deps, verifyHuman: verify })).create(post('/api/applications', validBody()), { ip: '10.7.0.3' });
    expect(res.status).toBe(201);
    expect(verify).not.toHaveBeenCalled();
  });

  it('verificador: falha fechada quando a Cloudflare não responde ou recusa', async () => {
    const { createTurnstileVerifier } = await import('../netlify/functions/_lib/turnstile');
    const env = { ...TEST_ENV, TURNSTILE_SECRET_KEY: 'segredo-turnstile' };
    const ok = createTurnstileVerifier(env, (async () => new Response(JSON.stringify({ success: true }))) as typeof fetch);
    const no = createTurnstileVerifier(env, (async () => new Response(JSON.stringify({ success: false }))) as typeof fetch);
    const down = createTurnstileVerifier(env, (async () => { throw new Error('rede'); }) as typeof fetch);
    expect(await ok('t', '1.1.1.1')).toBe(true);
    expect(await no('t', null)).toBe(false);
    expect(await down('t', null)).toBe(false);
    expect(await ok(undefined, null)).toBe(false);
  });
});
