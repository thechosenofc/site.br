import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandlers } from '../netlify/functions/_lib/handlers';
import { recoverPendingNotifications, REVIEW_LINK_TTL_HOURS } from '../netlify/functions/_lib/delivery';
import { loadEnv } from '../netlify/functions/_lib/env';
import { DbError, errorTag } from '../netlify/functions/_lib/errors';
import { createSupabaseDeps } from '../netlify/functions/_lib/supabase';
import { createNotifier, type NotifyResult, type SubmittedEvent } from '../netlify/functions/_lib/notify';
import { generateToken, hashToken } from '../netlify/functions/_lib/tokens';
import type { Deps } from '../netlify/functions/_lib/types';
import { JPEG, PNG, TEST_ENV, makeDeps, newDatabase, pgliteDb, post, validBody } from './helpers/fakes';

const PIN = 'pin-secreto-123';
let seq = 0;

afterEach(() => vi.restoreAllMocks());

async function setup(env: Record<string, unknown> = {}) {
  const pg = await newDatabase();
  const made = makeDeps(pg, { ADMIN_PIN: PIN, NOTIFY_RECOVERY_GRACE_SECONDS: 0, NOTIFY_RETRY_AFTER_SECONDS: 0, ...env } as never);
  const h = createHandlers(() => made.deps);
  return { pg, h, ...made };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

/** Cria a candidatura e envia os 4 arquivos (sem finalizar). */
async function draft(c: Ctx) {
  seq += 1;
  const phone = `83999900${String(seq % 1000).padStart(3, '0')}`;
  const res = await c.h.create(post('/api/applications', { ...validBody(), phone, phoneConfirm: phone }), { ip: `10.8.${Math.floor(seq / 250)}.${seq % 250}` });
  expect(res.status).toBe(201);
  const body = await res.json() as { applicationId: string; statusToken: string };
  for (const [k, bytes] of [['id_document', JPEG], ['photo_front', JPEG], ['photo_left', PNG], ['photo_right', PNG]] as const) {
    c.storage.put(`${body.applicationId}/${k}.${bytes === JPEG ? 'jpg' : 'png'}`, bytes);
  }
  return body;
}
const finalizeViaApi = (c: Ctx, a: { applicationId: string; statusToken: string }) =>
  c.h.finalize(post('/api/applications/finalize', a), { ip: '10.9.9.9' });

/** Simula "o banco finalizou, mas a resposta se perdeu": finaliza direto no banco, sem passar pelo notificador. */
async function finalizeLosingResponse(c: Ctx, a: { applicationId: string }) {
  for (const [k, size] of [['id_document', 10], ['photo_front', 10], ['photo_left', 10], ['photo_right', 10]] as const) {
    await c.deps.db.confirmFileUpload(a.applicationId, k, size);
  }
  const token = generateToken();
  const out = await c.deps.db.finalize(a.applicationId, hashToken(token), REVIEW_LINK_TTL_HOURS);
  expect(out.result).toBe('ok');
  return token;
}

const notif = async (pg: PGlite, id: string) =>
  (await pg.query<{ status: string; attempts: number; last_error: string | null; provider_message_id: string | null }>(
    'select status, attempts, last_error, provider_message_id from admin_notifications where application_id = $1', [id])).rows[0];
const tokenCount = async (pg: PGlite, id: string) =>
  Number((await pg.query<{ n: string }>('select count(*) n from review_tokens where application_id = $1', [id])).rows[0]!.n);

const recoverClaim = (c: Ctx, id: string, extra: object = {}) =>
  c.deps.db.claimNotification(id, { leaseSeconds: 60, recover: true, tokenHash: hashToken(generateToken()), ttlHours: 24, ...extra });

describe('A1: notificações registradas, reivindicadas e recuperáveis', () => {
  it('envio imediato: registra "sent", preenche notified_at e não cria token extra', async () => {
    const c = await setup();
    const a = await draft(c);
    expect((await finalizeViaApi(c, a)).status).toBe(200);
    expect(c.events).toHaveLength(1);
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'sent', attempts: 1, last_error: null });
    expect((await c.pg.query<{ n: Date | null }>('select notified_at n from applications where id = $1', [a.applicationId])).rows[0]!.n).not.toBeNull();
    expect(await tokenCount(c.pg, a.applicationId)).toBe(1);
    expect(c.events[0]!.protocol).toMatch(/^\d{4,}-\d{4}$/);
  });

  it('falha do envio fica registrada; o retry do candidato recupera com token NOVO e preserva o antigo', async () => {
    const c = await setup();
    const sent: SubmittedEvent[] = [];
    c.deps.notify = async (e): Promise<NotifyResult> => { sent.push(e); return sent.length === 1 ? { ok: false, error: 'http_5xx' } : { ok: true, id: 'msg_abc' }; };
    const a = await draft(c);
    expect((await finalizeViaApi(c, a)).status).toBe(200); // o candidato não vê a falha
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'failed', attempts: 1, last_error: 'http_5xx' });

    const retry = await finalizeViaApi(c, a);
    expect(await retry.json()).toEqual({ status: 'pending_review', alreadySubmitted: true }); // resposta inalterada
    expect(sent).toHaveLength(2);
    expect(sent[1]!.reviewToken).not.toBe(sent[0]!.reviewToken);
    expect(sent[1]!.attempt).toBe(2);
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'sent', attempts: 2, last_error: null, provider_message_id: 'msg_abc' });

    // Os DOIS links continuam válidos (o antigo não é revogado).
    expect(await tokenCount(c.pg, a.applicationId)).toBe(2);
    for (const t of sent.map((e) => e.reviewToken)) {
      expect((await c.h.reviewOpen(post('/api/review/open', { token: t, pin: PIN }), { ip: '10.7.7.7' })).status).toBe(200);
    }
    // Já enviado: novas tentativas do candidato não duplicam.
    await finalizeViaApi(c, a);
    expect(sent).toHaveLength(2);
  });

  it('resposta perdida: finalizada no banco sem e-mail; o retry notifica UMA vez', async () => {
    const c = await setup();
    const a = await draft(c);
    await finalizeLosingResponse(c, a);
    expect(c.events).toHaveLength(0);
    expect(await notif(c.pg, a.applicationId)).toBeUndefined(); // candidatura invisível, sem registro

    const r1 = await finalizeViaApi(c, a);
    expect(r1.status).toBe(200);
    expect(c.events).toHaveLength(1);
    expect(c.events[0]!.protocol).toMatch(/^\d{4,}-\d{4}$/);
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'sent', attempts: 1 });
    await finalizeViaApi(c, a);
    await finalizeViaApi(c, a);
    expect(c.events).toHaveLength(1);
    // O e-mail recuperado abre a revisão.
    const open = await c.h.reviewOpen(post('/api/review/open', { token: c.events[0]!.reviewToken, pin: PIN }), { ip: '10.7.7.8' });
    expect(open.status).toBe(200);
  });

  it('reivindicações simultâneas: só uma recebe o lease', async () => {
    const c = await setup();
    const a = await draft(c);
    await finalizeLosingResponse(c, a);
    const out = await Promise.all(Array.from({ length: 8 }, () => recoverClaim(c, a.applicationId)));
    expect(out.filter((o) => o.claimed)).toHaveLength(1);
    expect(out.filter((o) => !o.claimed).every((o) => !o.claimed && o.reason === 'not_eligible')).toBe(true);
    expect(await tokenCount(c.pg, a.applicationId)).toBe(2); // só quem reivindicou criou token (o da finalização + 1)
  });

  it('lease expirado volta à fila; sucesso de tentativa antiga é definitivo; falha antiga é ignorada', async () => {
    const c = await setup();
    const a = await draft(c);
    await finalizeLosingResponse(c, a);
    const first = await recoverClaim(c, a.applicationId);
    expect(first).toMatchObject({ claimed: true, attempt: 1 });
    expect(await recoverClaim(c, a.applicationId)).toMatchObject({ claimed: false, reason: 'not_eligible' });

    await c.pg.query(`update admin_notifications set lease_until = now() - interval '1 second' where application_id = $1`, [a.applicationId]);
    expect(await recoverClaim(c, a.applicationId)).toMatchObject({ claimed: true, attempt: 2 });
    // Falha da tentativa 1 (velha) não derruba a tentativa 2 em andamento.
    expect(await c.deps.db.completeNotification(a.applicationId, 1, { ok: false, error: 'timeout' })).toBe(false);
    expect((await notif(c.pg, a.applicationId))!.status).toBe('sending');
    // Sucesso da tentativa 1 (o e-mail saiu de fato) é definitivo.
    expect(await c.deps.db.completeNotification(a.applicationId, 1, { ok: true, providerId: 'm1' })).toBe(true);
    expect((await notif(c.pg, a.applicationId))!.status).toBe('sent');
    expect(await recoverClaim(c, a.applicationId)).toMatchObject({ claimed: false, reason: 'not_eligible' });
  });

  it('candidatura já decidida não é notificada nem listada', async () => {
    const c = await setup();
    c.deps.notify = async () => ({ ok: false, error: 'http_5xx' });
    const a = await draft(c);
    await finalizeViaApi(c, a);
    const hash = (await c.pg.query<{ token_hash: string }>('select token_hash from review_tokens where application_id = $1', [a.applicationId])).rows[0]!.token_hash;
    await c.pg.query(`select decide_application($1, 'approved', null, null, null)`, [hash]);
    expect(await recoverClaim(c, a.applicationId)).toMatchObject({ claimed: false, reason: 'not_pending' });
    expect(await c.deps.db.listUnnotified({ olderThanSeconds: 0, retryAfterSeconds: 0, maxAttempts: 10, limit: 10 })).toEqual([]);
  });

  it('corte recover_since: a recuperação automática não alcança candidaturas anteriores ao corte', async () => {
    const c = await setup();
    const a = await draft(c);
    await finalizeLosingResponse(c, a);
    await c.pg.query(`update admin_notification_settings set recover_since = now() + interval '1 day'`);
    expect(await recoverClaim(c, a.applicationId)).toMatchObject({ claimed: false, reason: 'before_cutoff' });
    expect(await c.deps.db.listUnnotified({ olderThanSeconds: 0, retryAfterSeconds: 0, maxAttempts: 10, limit: 10 })).toEqual([]);
    const r = await finalizeViaApi(c, a); // o retry também respeita o corte
    expect(r.status).toBe(200);
    expect(c.events).toHaveLength(0);
    // O envio logo após finalizar (modo "first") nunca depende do corte.
    expect(await c.deps.db.claimNotification(a.applicationId, { leaseSeconds: 60 })).toMatchObject({ claimed: true });
    // Decisão humana explícita: recuar o corte inclui a candidatura.
    await c.pg.query('delete from admin_notifications');
    await c.pg.query(`update admin_notification_settings set recover_since = 'epoch'`);
    expect(await c.deps.db.listUnnotified({ olderThanSeconds: 0, retryAfterSeconds: 0, maxAttempts: 10, limit: 10 })).toEqual([a.applicationId]);
  });

  it('janela de tolerância, espera entre tentativas e limite de tentativas', async () => {
    const c = await setup();
    const a = await draft(c);
    await finalizeLosingResponse(c, a);
    const list = (o: Partial<{ olderThanSeconds: number; retryAfterSeconds: number; maxAttempts: number }>) =>
      c.deps.db.listUnnotified({ olderThanSeconds: 0, retryAfterSeconds: 0, maxAttempts: 10, limit: 10, ...o });
    expect(await list({ olderThanSeconds: 3600 })).toEqual([]); // recém-finalizada: ainda dentro da tolerância
    expect(await list({})).toEqual([a.applicationId]);

    for (let i = 1; i <= 2; i++) {
      const cl = await recoverClaim(c, a.applicationId, { maxAttempts: 2 });
      expect(cl).toMatchObject({ claimed: true, attempt: i });
      await c.deps.db.completeNotification(a.applicationId, i, { ok: false, error: 'network' });
    }
    expect(await list({ retryAfterSeconds: 3600 })).toEqual([]); // falhou agora: espera antes de tentar de novo
    expect(await list({ maxAttempts: 2 })).toEqual([]); // limite atingido: fica registrada como 'failed'
    expect(await recoverClaim(c, a.applicationId, { maxAttempts: 2 })).toMatchObject({ claimed: false, reason: 'not_eligible' });
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'failed', attempts: 2, last_error: 'network' });
  });

  it('configuração ausente fica registrada (not_configured) e é recuperada depois de corrigida', async () => {
    const c = await setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }));
    c.deps.notify = createNotifier(TEST_ENV, fetchFn as unknown as typeof fetch); // sem RESEND_API_KEY/ADMIN_MAILBOX
    const a = await draft(c);
    expect((await finalizeViaApi(c, a)).status).toBe(200);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'failed', last_error: 'not_configured' });

    c.deps.notify = createNotifier(loadEnv({
      SUPABASE_URL: 'https://fake-project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-SEGREDO-0123456789',
      SITE_URL: 'https://the-chosen.example.netlify.app', RESEND_API_KEY: 're_CHAVE_TESTE', ADMIN_MAILBOX: 'adm@exemplo.com',
    }), fetchFn as unknown as typeof fetch);
    const out = await recoverPendingNotifications(c.deps);
    expect(out).toMatchObject({ enabled: true, found: 1, sent: 1, failed: 0 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(`application-notification/${a.applicationId}/2`);
    expect(JSON.parse(String(init.body)).subject).toMatch(/^The Chosen \| Nova candidatura #\d{4,}-\d{4}$/);
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'sent', attempts: 2, provider_message_id: 'msg_1' });
  });

  it('falha ABERTA: se o registro estiver indisponível, o e-mail ainda sai como antes', async () => {
    const c = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    c.deps.db = { ...c.deps.db, claimNotification: async () => { throw new Error('function claim_admin_notification does not exist'); } };
    const a = await draft(c);
    expect((await finalizeViaApi(c, a)).status).toBe(200);
    expect(c.events).toHaveLength(1);
    expect(await notif(c.pg, a.applicationId)).toBeUndefined();
  });

  it('exceção do notificador não derruba a finalização e fica registrada', async () => {
    const c = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    c.deps.notify = async () => { throw new Error('boom com dado sensível 83999999999'); };
    const a = await draft(c);
    expect((await finalizeViaApi(c, a)).status).toBe(200);
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ status: 'failed', last_error: 'exception' });
  });

  it('rotina agendada: respeita lote, corte e a chave NOTIFY_RECOVERY_ENABLED', async () => {
    const c = await setup({ NOTIFY_RECOVERY_BATCH: 2 });
    const apps = [];
    for (let i = 0; i < 3; i++) { const a = await draft(c); await finalizeLosingResponse(c, a); apps.push(a); }
    expect(await recoverPendingNotifications({ ...c.deps, env: { ...c.deps.env, NOTIFY_RECOVERY_ENABLED: false } })).toMatchObject({ enabled: false, found: 0 });
    expect(c.events).toHaveLength(0);
    expect(await recoverPendingNotifications(c.deps)).toMatchObject({ found: 2, sent: 2 });
    expect(await recoverPendingNotifications(c.deps)).toMatchObject({ found: 1, sent: 1 });
    expect(await recoverPendingNotifications(c.deps)).toMatchObject({ found: 0 });
    expect(c.events).toHaveLength(3);
    expect(new Set(c.events.map((e) => e.applicationId)).size).toBe(3);
  });

  it('nenhum token em claro no banco nem nos logs', async () => {
    const c = await setup();
    const logs: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logs.push(a.join(' ')); });
    const sent: SubmittedEvent[] = [];
    c.deps.notify = async (e): Promise<NotifyResult> => { sent.push(e); return sent.length === 1 ? { ok: false, error: 'timeout' } : { ok: true }; };
    const a = await draft(c);
    await finalizeViaApi(c, a);
    await finalizeViaApi(c, a);
    expect(sent).toHaveLength(2);
    const dump = JSON.stringify((await Promise.all(['admin_notifications', 'review_tokens', 'audit_log', 'applications']
      .map((t) => c.pg.query(`select row_to_json(t) r from ${t} t`)))).map((r) => r.rows));
    for (const e of sent) {
      expect(dump).not.toContain(e.reviewToken);
      expect(logs.join('\n')).not.toContain(e.reviewToken);
    }
    expect(dump).toContain('notification_failed');
    expect(dump).toContain('notification_sent');
  });
});

const failOnce = (c: Ctx, id: string, attempt: number) => c.deps.db.completeNotification(id, attempt, { ok: false, error: 'http_503' });
const requeue = async (pg: PGlite, id: string) =>
  (await pg.query<{ v: { requeued: boolean; reason?: string } }>('select ops.requeue_admin_notification($1) as v', [id])).rows[0]!.v;
const expireLease = (pg: PGlite, id: string) =>
  pg.query(`update admin_notifications set lease_until = now() - interval '1 second' where application_id = $1`, [id]);
const listAll = (c: Ctx, o: object = {}) =>
  c.deps.db.listUnnotified({ olderThanSeconds: 0, retryAfterSeconds: 0, maxAttempts: 10, limit: 10, ...o });
async function lost(c: Ctx) { const a = await draft(c); await finalizeLosingResponse(c, a); return a.applicationId; }

describe('A1: fila, limite de tentativas e recuperação manual', () => {
  it('notificações antigas que falham ou esgotaram não bloqueiam as mais novas', async () => {
    const c = await setup();
    const old = [await lost(c), await lost(c), await lost(c)];
    for (const id of old) { await recoverClaim(c, id); await failOnce(c, id, 1); }
    const fresh = await lost(c);
    expect((await listAll(c, { limit: 3 }))[0]).toBe(fresh); // sem tentativas: passa na frente
    for (const id of old) { await recoverClaim(c, id, { maxAttempts: 2 }); await failOnce(c, id, 2); }
    expect(await listAll(c, { limit: 3, maxAttempts: 2 })).toEqual([fresh]); // esgotadas saem da fila
  });

  it('lease expirado com as tentativas esgotadas vira failed (pela listagem e pelo claim)', async () => {
    const c = await setup();
    for (const via of ['list', 'claim'] as const) {
      const id = await lost(c);
      await recoverClaim(c, id, { maxAttempts: 1 });
      await listAll(c, { maxAttempts: 1 });
      expect((await notif(c.pg, id))!.status).toBe('sending'); // lease ainda válido: não mexe
      await expireLease(c.pg, id);
      if (via === 'list') expect(await listAll(c, { maxAttempts: 1 })).not.toContain(id);
      else expect(await recoverClaim(c, id, { maxAttempts: 1 })).toMatchObject({ claimed: false, reason: 'not_eligible' });
      expect(await notif(c.pg, id)).toMatchObject({ status: 'failed', attempts: 1, last_error: 'lease_expired' });
      const audit = await c.pg.query(`select 1 from audit_log where application_id = $1 and event = 'notification_failed'`, [id]);
      expect(audit.rows).toHaveLength(1);
    }
  });

  it('o retry do candidato respeita o intervalo mínimo entre tentativas', async () => {
    const c = await setup({ NOTIFY_RETRY_AFTER_SECONDS: 300 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let sends = 0;
    c.deps.notify = async () => { sends += 1; return { ok: false, error: 'http_503' }; };
    const a = await draft(c);
    await finalizeViaApi(c, a);
    for (let i = 0; i < 5; i++) expect((await finalizeViaApi(c, a)).status).toBe(200);
    expect(sends).toBe(1);
    expect(await notif(c.pg, a.applicationId)).toMatchObject({ attempts: 1 });
    expect(await tokenCount(c.pg, a.applicationId)).toBe(1); // recusado não cria token
    await c.pg.query(`update admin_notifications set updated_at = now() - interval '301 seconds'`);
    await finalizeViaApi(c, a);
    expect(sends).toBe(2);
  });

  it('recuperação manual: nova cota, numeração contínua e envio pela rotina', async () => {
    const c = await setup({ NOTIFY_MAX_ATTEMPTS: 2, NOTIFY_RETRY_AFTER_SECONDS: 3600 });
    const id = await lost(c);
    for (const n of [1, 2]) { await recoverClaim(c, id, { maxAttempts: 2 }); await failOnce(c, id, n); }
    expect(await recoverPendingNotifications(c.deps)).toMatchObject({ found: 0 });

    expect(await requeue(c.pg, id)).toEqual({ requeued: true });
    expect(await notif(c.pg, id)).toMatchObject({ status: 'queued', attempts: 2 });
    expect(await recoverPendingNotifications(c.deps)).toMatchObject({ found: 1, sent: 1 }); // não espera o intervalo
    expect(c.events.at(-1)!.attempt).toBe(3); // chave de idempotência nova
    expect(await notif(c.pg, id)).toMatchObject({ status: 'sent', attempts: 3 });
    expect(await requeue(c.pg, id)).toEqual({ requeued: false, reason: 'already_sent' });
    const audit = await c.pg.query(`select 1 from audit_log where event = 'notification_requeued'`);
    expect(audit.rows).toHaveLength(1);
  });

  it('recuperação manual alcança uma candidatura anterior ao corte, mesmo que o primeiro envio falhe', async () => {
    const c = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await lost(c);
    const other = await lost(c);
    await c.pg.query(`update admin_notification_settings set recover_since = now() + interval '1 day'`);
    expect(await requeue(c.pg, id)).toEqual({ requeued: true });
    expect(await listAll(c, { olderThanSeconds: 3600 })).toEqual([id]); // só a escolhida
    c.deps.notify = async () => ({ ok: false, error: 'http_503' });
    expect(await recoverPendingNotifications(c.deps)).toMatchObject({ found: 1, failed: 1 });
    expect(await listAll(c)).toEqual([id]); // continua sendo tentada
    expect(await recoverClaim(c, other)).toMatchObject({ claimed: false, reason: 'before_cutoff' });
  });

  it('recuperação manual recusa envio em andamento, candidatura decidida ou inexistente', async () => {
    const c = await setup();
    const id = await lost(c);
    await recoverClaim(c, id);
    expect(await requeue(c.pg, id)).toEqual({ requeued: false, reason: 'in_progress' });
    await expireLease(c.pg, id);
    expect(await requeue(c.pg, id)).toEqual({ requeued: true });
    await c.pg.query(`update applications set status = 'approved', decided_at = now() where id = $1`, [id]);
    expect(await requeue(c.pg, id)).toEqual({ requeued: false, reason: 'not_pending' });
    expect(await requeue(c.pg, '00000000-0000-4000-8000-000000000000')).toEqual({ requeued: false, reason: 'not_found' });
  });

  it('a rotina não inicia novos envios depois de 15 s', async () => {
    const c = await setup();
    await lost(c); await lost(c); await lost(c);
    let clock = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    c.deps.notify = async () => { clock += 9_000; };
    expect(await recoverPendingNotifications(c.deps)).toMatchObject({ found: 3, sent: 2 });
  });
});

describe('logs: códigos úteis, sem segredos', () => {
  const secret = 'S'.repeat(43);

  it('errorTag devolve código e operação, nunca a mensagem', () => {
    expect(errorTag(new DbError('claim_admin_notification', `valor ${secret} 83999999999`, 'PGRST202')))
      .toBe('code=PGRST202 op=claim_admin_notification');
    expect(errorTag(new TypeError(secret, { cause: { code: 'ENOTFOUND' } }))).toBe('code=ENOTFOUND');
    for (const e of [new Error(secret), { code: secret }, { code: '83999999999' }, { name: 'a@b.com' }, secret]) {
      expect(errorTag(e)).toBe('code=unknown');
    }
  });

  it('o adaptador do Supabase preserva o código do banco, e falhas de rede viram "network"', async () => {
    const run = async (f: () => Promise<Response>) => {
      const db = createSupabaseDeps(TEST_ENV, [], f as typeof fetch).db;
      return db.claimNotification('11111111-1111-4111-8111-111111111111', { leaseSeconds: 60 }).then(() => 'ok', errorTag);
    };
    expect(await run(async () => new Response(JSON.stringify({ code: 'PGRST202', message: 'x' }), { status: 404 })))
      .toBe('code=PGRST202 op=claim_admin_notification');
    expect(await run(async () => { throw new TypeError('fetch failed'); })).toMatch(/op=claim_admin_notification$/);
  });

  it('banco antigo (sem a 0008): o e-mail sai, o retry responde 200 e o log traz o código', async () => {
    const c = await setup();
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a) => { logs.push(a.join(' ')); });
    const missing = async (): Promise<never> => { throw new DbError('claim_admin_notification', `x ${secret}`, 'PGRST202'); };
    c.deps.db = { ...c.deps.db, claimNotification: missing };
    const a = await draft(c);
    expect((await finalizeViaApi(c, a)).status).toBe(200);
    expect((await finalizeViaApi(c, a)).status).toBe(200);
    expect(c.events).toHaveLength(1);
    expect(logs.join('\n')).toContain('code=PGRST202 op=claim_admin_notification');
    expect(logs.join('\n')).not.toContain(secret);
  });
});

describe('migration 0008', () => {
  it('sobre candidaturas existentes: não cria registros, não altera dados e a recuperação não as alcança', async () => {
    const pg = new PGlite();
    await pg.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`);
    const dir = join(__dirname, '..', 'supabase', 'migrations');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files.filter((x) => !x.startsWith('0008'))) await pg.exec(readFileSync(join(dir, f), 'utf8'));

    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await pg.query<{ id: string }>(
        `insert into applications (full_name, age_informed, state, city, religion, phone, doc_type, birth_date, consent_at, status_token_hash)
         values ('Fulano de Tal', 20, 'PB', 'João Pessoa', 'Cristão', '8399990000${i}', 'rg', '2005-10-15', now(), $1) returning id`, [`legacy-${i}`]);
      const id = r.rows[0]!.id; ids.push(id);
      for (const k of ['id_document', 'photo_front', 'photo_left', 'photo_right']) {
        await pg.query(`insert into application_files (application_id, kind, storage_path, mime, size_bytes, uploaded_at) values ($1,$2,$3,'image/jpeg',10,now())`, [id, k, `${id}/${k}.jpg`]);
      }
      await pg.query('select finalize_application($1, $2, 72)', [id, `legacy-review-${i}`]);
    }
    const snapshot = async () => (await pg.query('select id, status, protocol_number, protocol_year, notified_at, decided_at, rejection_codes from applications order by id')).rows;
    const before = await snapshot();
    await pg.exec(readFileSync(join(dir, files.find((x) => x.startsWith('0008'))!), 'utf8'));

    expect(await snapshot()).toEqual(before); // nada mudou nas candidaturas existentes
    expect((await pg.query('select count(*)::int n from admin_notifications')).rows[0]).toEqual({ n: 0 }); // NÃO marcou como notificadas
    const db = pgliteDb(pg);
    expect(await db.listUnnotified({ olderThanSeconds: 0, retryAfterSeconds: 0, maxAttempts: 10, limit: 10 })).toEqual([]);
    expect(await db.claimNotification(ids[0]!, { leaseSeconds: 60, recover: true, tokenHash: 'h', ttlHours: 1 })).toMatchObject({ claimed: false, reason: 'before_cutoff' });
    expect((await pg.query('select count(*)::int n from review_tokens')).rows[0]).toEqual({ n: 3 }); // nenhum token novo
  });

  it('RLS ligado e sem acesso para anon/authenticated nas duas tabelas novas', async () => {
    const pg = await newDatabase();
    for (const t of ['admin_notifications', 'admin_notification_settings']) {
      const r = await pg.query<{ rls: boolean; a: boolean; u: boolean; s: boolean }>(
        `select c.relrowsecurity rls, has_table_privilege('anon', c.oid, 'select') a, has_table_privilege('authenticated', c.oid, 'select') u,
                has_table_privilege('service_role', c.oid, 'select') s
           from pg_class c where c.oid = 'public.${t}'::regclass`);
      expect({ t, ...r.rows[0] }).toEqual({ t, rls: true, a: false, u: false, s: true });
    }
    expect((await pg.query(`select 1 from pg_policies where schemaname = 'public' and tablename like 'admin_notification%'`)).rows).toHaveLength(0);
    expect((await pg.query('select count(*)::int n from admin_notification_settings')).rows[0]).toEqual({ n: 1 });
    await expect(pg.query('insert into admin_notification_settings (id, recover_since) values (false, now())')).rejects.toThrow();
  });
});

describe('notificador (códigos de erro)', () => {
  const env = loadEnv({
    SUPABASE_URL: 'https://fake-project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-SEGREDO-0123456789',
    SITE_URL: 'https://x.app', RESEND_API_KEY: 're_k', ADMIN_MAILBOX: 'adm@exemplo.com',
  });
  const ev = { applicationId: '11111111-1111-4111-8111-111111111111', reviewToken: 'T'.repeat(43), protocol: '0001-2026' };

  it('mapeia status HTTP, timeout e rede para códigos (nunca texto livre)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const mk = (f: unknown) => createNotifier(env, f as typeof fetch);
    expect(await mk(async () => new Response('{}', { status: 403 }))(ev)).toEqual({ ok: false, error: 'http_403' });
    expect(await mk(async () => new Response('{}', { status: 503 }))(ev)).toEqual({ ok: false, error: 'http_503' });
    expect(await mk(async () => { throw new DOMException('t', 'TimeoutError'); })(ev)).toEqual({ ok: false, error: 'timeout' });
    expect(await mk(async () => { throw new TypeError('falhou re_k'); })(ev)).toEqual({ ok: false, error: 'network' });
    expect(await mk(async () => new Response('{"id":"msg_9"}', { status: 200 }))({ ...ev, attempt: 3 })).toEqual({ ok: true, id: 'msg_9' });
  });
});

// Garante que o helper de ambiente usado acima continua válido.
void (null as unknown as Deps);
