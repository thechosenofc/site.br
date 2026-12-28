import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandlers } from '../netlify/functions/_lib/handlers';
import { hashToken } from '../netlify/functions/_lib/tokens';
import { JPEG, PNG, makeDeps, newDatabase, post, validBody } from './helpers/fakes';

const PIN = 'pin-admin-123';
const GROUP = 'https://chat.whatsapp.com/CONVITE_DE_TESTE';
let pg: PGlite;
beforeAll(async () => { pg = await newDatabase(); }, 90_000);
afterAll(async () => { await pg.close(); });

let seq = 0;
/** Cria uma candidatura já em análise e devolve o necessário para revisar e consultar. */
async function submitted(overrides: Record<string, unknown> = {}) {
  const { deps, storage, events } = makeDeps(pg, { ADMIN_PIN: PIN, WHATSAPP_GROUP_URL: GROUP, ...overrides });
  const h = createHandlers(() => deps);
  const ip = `10.1.${Math.floor(++seq / 250)}.${seq % 250}`;
  const created = await (await h.create(post('/api/applications', validBody()), { ip })).json() as {
    applicationId: string; statusToken: string; uploads: Array<{ kind: string }>;
  };
  for (const p of storage.issued.filter((x) => x.startsWith(created.applicationId))) {
    storage.put(p, p.endsWith('.png') ? PNG : JPEG);
  }
  const fin = await h.finalize(post('/api/applications/finalize', { applicationId: created.applicationId, statusToken: created.statusToken }), { ip });
  expect(fin.status).toBe(200);
  return { h, deps, storage, id: created.applicationId, statusToken: created.statusToken, reviewToken: events.at(-1)!.reviewToken };
}

const open = (h: ReturnType<typeof createHandlers>, token: string, pin: string, ip = '10.2.2.2') =>
  h.reviewOpen(post('/api/review/open', { token, pin }), { ip });
const decide = (h: ReturnType<typeof createHandlers>, token: string, pin: string, decision: string, codes: number[] = [], ip = '10.2.2.2') =>
  h.reviewDecide(post('/api/review/decide', { token, pin, decision, codes }), { ip });
const status = (h: ReturnType<typeof createHandlers>, applicationId: string, statusToken: string, ip = '10.3.3.3') =>
  h.status(post('/api/applications/status', { applicationId, statusToken }), { ip });

describe('revisão do administrador: abrir (link + PIN)', () => {
  it('com link e PIN corretos devolve os dados e 4 URLs temporárias, sem URL pública', async () => {
    const s = await submitted();
    const res = await open(s.h, s.reviewToken, PIN);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json() as { status: string; application: { fullName: string; phone: string }; files: Array<{ kind: string; url: string }>; reasons: unknown[] };
    expect(body.status).toBe('pending_review');
    expect(body.application.fullName).toBe('João Silva Santos');
    expect(body.files.map((f) => f.kind).sort()).toEqual(['id_document', 'photo_front', 'photo_left', 'photo_right']);
    expect(body.files.every((f) => f.url.includes('/object/sign/') && f.url.includes('exp=300'))).toBe(true);
    expect(body.reasons).toHaveLength(10);
    expect((body as unknown as { phoneInfo: unknown }).phoneInfo).toEqual({ type: 'mobile', ddd: '83', international: '+55 83 99999 9999' });
    const audit = await pg.query('select 1 from audit_log where application_id = $1 and event = $2', [s.id, 'review_opened']);
    expect(audit.rows).toHaveLength(1);
  });

  it('PIN errado: 401 sem dados; sem PIN configurado: 503', async () => {
    const s = await submitted();
    const res = await open(s.h, s.reviewToken, 'errado-000');
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain('João');
    const off = await submitted({ ADMIN_PIN: undefined });
    expect((await open(off.h, off.reviewToken, PIN)).status).toBe(503);
  });

  it('link inexistente: 404; malformado: 400, sem revelar nada', async () => {
    const s = await submitted();
    expect((await open(s.h, 'A'.repeat(43), PIN)).status).toBe(404);
    expect((await open(s.h, 'curto', PIN)).status).toBe(400); // malformado: recusado já na validação
  });

  it('5 PINs errados bloqueiam o link por 15 min, mesmo com o PIN certo depois', async () => {
    const s = await submitted({ RATE_LIMIT_REVIEW_PER_HOUR: 1000 });
    for (let i = 0; i < 4; i++) expect((await open(s.h, s.reviewToken, 'errado-000')).status).toBe(401);
    const fifth = await open(s.h, s.reviewToken, 'errado-000');
    expect(fifth.status).toBe(401);
    expect((await fifth.json() as { lockedUntil?: string }).lockedUntil).toBeTruthy();
    const locked = await open(s.h, s.reviewToken, PIN);
    expect(locked.status).toBe(429);
    expect((await locked.json() as { error: string }).error).toBe('pin_locked');
  });

  it('o link não expira com o tempo (mesmo com expires_at antigo no banco), mas continua exigindo o PIN', async () => {
    const s = await submitted();
    await pg.query('update review_tokens set expires_at = now() - interval \'400 days\' where token_hash = $1', [hashToken(s.reviewToken)]);
    expect((await open(s.h, s.reviewToken, PIN)).status).toBe(200);
    expect((await open(s.h, s.reviewToken, 'errado-000')).status).toBe(401);
  });

  it('o link novo é gravado com prazo praticamente infinito (~100 anos)', async () => {
    const s = await submitted();
    const r = await pg.query<{ years: number }>('select (extract(epoch from expires_at - now()) / 31536000)::int as years from review_tokens where token_hash = $1', [hashToken(s.reviewToken)]);
    expect(r.rows[0]!.years).toBeGreaterThanOrEqual(99);
  });

  it('rate limit por IP', async () => {
    const s = await submitted({ RATE_LIMIT_REVIEW_PER_HOUR: 2 });
    expect((await open(s.h, s.reviewToken, PIN, '10.9.9.9')).status).toBe(200);
    expect((await open(s.h, s.reviewToken, PIN, '10.9.9.9')).status).toBe(200);
    expect((await open(s.h, s.reviewToken, PIN, '10.9.9.9')).status).toBe(429);
  });
});

describe('revisão: informação do telefone', () => {
  it('telefone fixo é identificado como fixo e a candidatura NÃO é bloqueada', async () => {
    const { deps, storage, events } = makeDeps(pg, { ADMIN_PIN: PIN });
    const h = createHandlers(() => deps);
    const created = await (await h.create(post('/api/applications', { ...validBody(), phone: '(83) 3222-1234', phoneConfirm: '8332221234' }), { ip: '10.7.7.7' })).json() as { applicationId: string; statusToken: string };
    for (const p of storage.issued.filter((x) => x.startsWith(created.applicationId))) storage.put(p, p.endsWith('.png') ? PNG : JPEG);
    const fin = await h.finalize(post('/api/applications/finalize', { applicationId: created.applicationId, statusToken: created.statusToken }), { ip: '10.7.7.7' });
    expect(fin.status).toBe(200);
    const body = await (await open(h, events.at(-1)!.reviewToken, PIN)).json() as { phoneInfo: unknown };
    expect(body.phoneInfo).toEqual({ type: 'fixed', ddd: '83', international: '+55 83 3222 1234' });
  });

  it('número gravado que a biblioteca não reconhece (legado) aparece como "unknown", sem erro nem bloqueio', async () => {
    const s = await submitted();
    // Passa na regra do banco (DDD 20 + celular), mas não existe no plano de numeração: simula dado legado.
    await pg.query("update applications set phone = '20999999999' where id = $1", [s.id]);
    const res = await open(s.h, s.reviewToken, PIN);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { phoneInfo: unknown }).phoneInfo).toEqual({ type: 'unknown', ddd: '20', international: null });
  });
});

describe('revisão do administrador: decidir', () => {
  it('aprova; a segunda decisão não altera a primeira', async () => {
    const s = await submitted();
    const ok = await decide(s.h, s.reviewToken, PIN, 'approved');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: 'approved' });
    const again = await decide(s.h, s.reviewToken, PIN, 'rejected', [1]);
    expect(await again.json()).toEqual({ status: 'approved', alreadyDecided: true });
    const row = await pg.query<{ status: string; rejection_codes: unknown }>('select status, rejection_codes from applications where id = $1', [s.id]);
    expect(row.rows[0]).toEqual({ status: 'approved', rejection_codes: null });
    // abrir depois de decidida não mostra mais dados pessoais nem arquivos
    const reopened = await (await open(s.h, s.reviewToken, PIN)).json() as Record<string, unknown>;
    expect(reopened['status']).toBe('approved');
    expect(reopened['application']).toBeUndefined();
    expect(reopened['files']).toBeUndefined();
  });

  it('recusa com motivos (códigos normalizados) e exige ao menos um motivo válido', async () => {
    const s = await submitted();
    expect((await decide(s.h, s.reviewToken, PIN, 'rejected', [])).status).toBe(400);
    expect((await decide(s.h, s.reviewToken, PIN, 'rejected', [11])).status).toBe(400);
    expect((await decide(s.h, s.reviewToken, PIN, 'talvez')).status).toBe(400);
    expect((await decide(s.h, s.reviewToken, PIN, 'rejected', [8, 2, 8])).status).toBe(200);
    const row = await pg.query<{ status: string; rejection_codes: number[] }>('select status, rejection_codes from applications where id = $1', [s.id]);
    expect(row.rows[0]).toEqual({ status: 'rejected', rejection_codes: [2, 8] });
  });

  it('PIN errado não decide nada', async () => {
    const s = await submitted();
    expect((await decide(s.h, s.reviewToken, 'errado-000', 'approved')).status).toBe(401);
    const row = await pg.query<{ status: string }>('select status from applications where id = $1', [s.id]);
    expect(row.rows[0]!.status).toBe('pending_review');
  });

  it('link antigo (expires_at no passado) ainda decide; depois de decidido não decide mais', async () => {
    const s = await submitted();
    await pg.query('update review_tokens set expires_at = now() - interval \'1 hour\' where token_hash = $1', [hashToken(s.reviewToken)]);
    expect((await decide(s.h, s.reviewToken, PIN, 'approved')).status).toBe(200);
    const again = await decide(s.h, s.reviewToken, PIN, 'rejected', [8]);
    expect(((await again.json()) as { status: string; alreadyDecided?: boolean })).toEqual({ status: 'approved', alreadyDecided: true });
    const reopen = await (await open(s.h, s.reviewToken, PIN)).json() as Record<string, unknown>;
    expect(reopen['status']).toBe('approved');
    expect(reopen).not.toHaveProperty('application'); // decidida: o link não mostra mais dados pessoais
  });

  it('grava na auditoria a decisão (sem PIN nem dados pessoais)', async () => {
    const s = await submitted();
    await decide(s.h, s.reviewToken, 'x'.repeat(10), 'approved');
    await decide(s.h, s.reviewToken, PIN, 'approved');
    const r = await pg.query<{ event: string; meta: unknown }>('select event, meta from audit_log where application_id = $1 order by id', [s.id]);
    const events = r.rows.map((x) => x.event);
    expect(events).toContain('review_pin_failed');
    expect(events).toContain('decision_approved');
    expect(JSON.stringify(r.rows)).not.toContain(PIN);
    expect(JSON.stringify(r.rows)).not.toContain('João');
  });
});

describe('POST /api/applications/status (candidato)', () => {
  it('em análise: só informa "pending_review", sem link do grupo', async () => {
    const s = await submitted();
    const body = await (await status(s.h, s.id, s.statusToken)).json();
    expect(body).toEqual({ status: 'pending_review' });
  });

  it('aprovado: devolve o link do grupo', async () => {
    const s = await submitted();
    await decide(s.h, s.reviewToken, PIN, 'approved');
    expect(await (await status(s.h, s.id, s.statusToken)).json()).toEqual({ status: 'approved', groupUrl: GROUP });
  });

  it('aprovado sem WHATSAPP_GROUP_URL configurado: groupUrl nulo', async () => {
    const s = await submitted({ WHATSAPP_GROUP_URL: undefined });
    await decide(s.h, s.reviewToken, PIN, 'approved');
    expect(await (await status(s.h, s.id, s.statusToken)).json()).toEqual({ status: 'approved', groupUrl: null });
  });

  it('recusado: devolve só os motivos escolhidos, com o texto original', async () => {
    const s = await submitted();
    await decide(s.h, s.reviewToken, PIN, 'rejected', [2, 8]);
    const body = await (await status(s.h, s.id, s.statusToken)).json() as { status: string; reasons: Array<{ code: number; text: string }> };
    expect(body.status).toBe('rejected');
    expect(body.reasons.map((r) => r.code)).toEqual([2, 8]);
    expect(body.reasons[0]!.text).toBe('A foto enviada não apresenta a nitidez ou a qualidade necessária.');
    expect(JSON.stringify(body)).not.toContain(GROUP);
  });

  it('id inexistente e token errado dão a mesma resposta 404', async () => {
    const s = await submitted();
    const wrong = await status(s.h, s.id, 'B'.repeat(43));
    const missing = await status(s.h, '00000000-0000-4000-8000-000000000000', s.statusToken);
    expect(wrong.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await wrong.json()).toEqual(await missing.json());
  });

  it('rate limit por IP', async () => {
    const s = await submitted({ RATE_LIMIT_STATUS_PER_HOUR: 1 });
    expect((await status(s.h, s.id, s.statusToken, '10.8.8.8')).status).toBe(200);
    expect((await status(s.h, s.id, s.statusToken, '10.8.8.8')).status).toBe(429);
  });
});

describe('telefone repetido: só sinaliza, nunca rejeita', () => {
  it('a revisão informa quantas OUTRAS solicitações usam o mesmo telefone, sem dados delas', async () => {
    const a = await submitted();
    const b = await submitted();
    const res = await open(b.h, b.reviewToken, PIN);
    const body = await res.json() as { phoneDuplicates: { total: number }; application: { fullName: string } };
    expect(res.status).toBe(200);
    expect(body.phoneDuplicates.total).toBeGreaterThanOrEqual(1);
    // a decisão sobre a primeira continua livre: nada foi bloqueado
    expect((await decide(a.h, a.reviewToken, PIN, 'approved')).status).toBe(200);
    const again = await (await open(b.h, b.reviewToken, PIN)).json() as { phoneDuplicates: Record<string, number> };
    expect(again.phoneDuplicates['approved']).toBeGreaterThanOrEqual(1);
    expect(Object.keys(again.phoneDuplicates).sort()).toEqual(['approved', 'pending', 'previous', 'rejected', 'total']);
    // histórico: só datas e situação (sem motivos de recusa, nome ou id de terceiros)
    const prev = (again.phoneDuplicates as unknown as { previous: Array<Record<string, unknown>> }).previous;
    expect(prev.length).toBeGreaterThanOrEqual(1);
    for (const x of prev) expect(Object.keys(x).sort()).toEqual(['decidedAt', 'status', 'submittedAt']);
    expect(JSON.stringify(again)).not.toContain(a.id);
  });

  it('o mesmo telefone pode se inscrever de novo (não há rejeição automática)', async () => {
    const { deps } = makeDeps(pg);
    const h = createHandlers(() => deps);
    const res = await h.create(post('/api/applications', validBody()), { ip: '10.9.9.9' });
    expect(res.status).toBe(201);
  });
});

describe('revisão: código, arquivos e renovação das URLs', () => {
  it('devolve código curto e formato/tamanho dos arquivos, sem caminhos internos nem IP', async () => {
    const s = await submitted();
    const body = await (await open(s.h, s.reviewToken, PIN)).json() as {
      code: string; files: Array<{ kind: string; mime: string; size: number; url: string }>;
    };
    expect(body.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(body.code.replace('-', '')).toBe(s.id.replace(/-/g, '').slice(0, 8).toUpperCase());
    expect(body).not.toHaveProperty('expiresAt');
    expect(body.files.every((f) => f.size > 0 && ['image/jpeg', 'image/png'].includes(f.mime))).toBe(true);
    // a única referência ao armazenamento é a URL assinada temporária de cada arquivo
    const raw = JSON.stringify({ ...body, files: body.files.map(({ url: _u, ...f }) => f) });
    expect(raw).not.toContain('applications-private');
    expect(raw).not.toContain('storage_path');
    expect(body.files.every((f) => f.url.includes('token=') && f.url.includes('/object/sign/'))).toBe(true);
    expect(raw).not.toContain('10.2.2.2');
  });

  it('renovar as URLs exige link + PIN corretos e é auditado à parte', async () => {
    const s = await submitted();
    const bad = await s.h.reviewOpen(post('/api/review/open', { token: s.reviewToken, pin: 'errado-000', refresh: true }), { ip: '10.2.2.3' });
    expect(bad.status).toBe(401);
    const ok = await s.h.reviewOpen(post('/api/review/open', { token: s.reviewToken, pin: PIN, refresh: true }), { ip: '10.2.2.3' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { files: unknown[] }).files).toHaveLength(4);
    const audit = await pg.query('select 1 from audit_log where application_id = $1 and event = $2', [s.id, 'review_files_refreshed']);
    expect(audit.rows).toHaveLength(1);
  });
});
