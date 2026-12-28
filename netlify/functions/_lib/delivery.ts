import { errorTag } from './errors';
import { createNotifier, type NotifyResult } from './notify';
import { generateToken, hashToken } from './tokens';
import type { Deps } from './types';

/**
 * O link de revisão NÃO expira com o tempo (ver 0006). O banco ainda exige um prazo ao criar o link,
 * então gravamos um tão distante (~100 anos) que, na prática, nunca é atingido.
 */
export const REVIEW_LINK_TTL_HOURS = 24 * 365 * 100;

export type DeliveryOutcome = { status: 'sent' | 'failed' | 'skipped'; reason?: string };

type Request =
  /** Logo após finalizar: o token já foi criado pela finalização e só existe em memória. */
  | { mode: 'first'; applicationId: string; reviewToken: string; protocol: string | null }
  /** Recuperação: cria um token NOVO (só o hash é gravado) e envia por ele. Os tokens antigos continuam válidos. */
  | { mode: 'recover'; applicationId: string };

const warn = (what: string, applicationId: string, err: unknown) =>
  // Só código, operação e id interno: nunca mensagens (podem trazer valores), chaves, links ou dados pessoais.
  console.error(`[notify] ${what}: ${errorTag(err)} application=${applicationId}`);

/** A rotina agendada não inicia novos envios depois disto: envio (até 10 s) + banco precisam caber nos 30 s do Netlify. */
const SEND_WINDOW_MS = 15_000;

/**
 * Fluxo reivindicar -> enviar -> concluir. NUNCA lança: falhas ficam registradas no banco (status 'failed')
 * para a recuperação, e a resposta ao candidato não depende disto.
 *
 * Entrega "ao menos uma vez": se o Resend aceitar o e-mail e a confirmação se perder, o lease expira e a
 * recuperação reenvia (com um token novo). O protocolo no assunto torna a duplicata reconhecível.
 */
export async function deliverNotification(d: Deps, req: Request): Promise<DeliveryOutcome> {
  const notify = d.notify ?? createNotifier(d.env);
  const { applicationId } = req;
  let attempt: number | null = null;
  let protocol = req.mode === 'first' ? req.protocol : null;
  let reviewToken = req.mode === 'first' ? req.reviewToken : '';

  try {
    if (req.mode === 'recover') {
      if (!d.env.NOTIFY_RECOVERY_ENABLED) return { status: 'skipped', reason: 'disabled' };
      reviewToken = generateToken();
      const c = await d.db.claimNotification(applicationId, {
        leaseSeconds: d.env.NOTIFY_LEASE_SECONDS,
        tokenHash: hashToken(reviewToken),
        ttlHours: REVIEW_LINK_TTL_HOURS,
        recover: true,
        maxAttempts: d.env.NOTIFY_MAX_ATTEMPTS,
        retryAfterSeconds: d.env.NOTIFY_RETRY_AFTER_SECONDS,
      });
      if (!c.claimed) return { status: 'skipped', reason: c.reason };
      attempt = c.attempt;
      protocol = c.protocol;
    } else {
      try {
        const c = await d.db.claimNotification(applicationId, { leaseSeconds: d.env.NOTIFY_LEASE_SECONDS });
        if (!c.claimed) return { status: 'skipped', reason: c.reason };
        attempt = c.attempt;
        protocol = c.protocol ?? protocol;
      } catch (err) {
        // Falha ABERTA: sem o registro (ex.: migration ainda não aplicada) o e-mail sai como antes. Perder a
        // notificação seria pior do que enviá-la sem registro.
        warn('reivindicação indisponível; enviando sem registro', applicationId, err);
      }
    }
  } catch (err) {
    warn('falha ao reivindicar a notificação', applicationId, err);
    return { status: 'skipped', reason: 'claim_error' };
  }

  let result: NotifyResult;
  try {
    // Notificadores simples (testes) podem devolver void: tratado como enviado.
    result = (await notify({ applicationId, reviewToken, protocol, ...(attempt ? { attempt } : {}) })) ?? { ok: true };
  } catch (err) {
    warn('exceção ao enviar', applicationId, err);
    result = { ok: false, error: 'exception' };
  }

  if (!result.ok) console.error(`[notify] envio não confirmado: code=${result.error} application=${applicationId} attempt=${attempt ?? '-'}`);

  if (attempt !== null) {
    try {
      await d.db.completeNotification(applicationId, attempt, result.ok ? { ok: true, providerId: result.id ?? null } : { ok: false, error: result.error });
    } catch (err) {
      // O e-mail pode ter saído; sem o registro o lease expira e a recuperação decide (ao menos uma vez).
      warn('falha ao registrar o resultado do envio', applicationId, err);
    }
  }
  return result.ok ? { status: 'sent' } : { status: 'failed', reason: result.error };
}

/** Rotina agendada: tenta notificar as candidaturas pendentes (poucas por execução, para caber no tempo limite). */
export async function recoverPendingNotifications(d: Deps): Promise<{ enabled: boolean; found: number; sent: number; failed: number; skipped: number }> {
  const out = { enabled: d.env.NOTIFY_RECOVERY_ENABLED, found: 0, sent: 0, failed: 0, skipped: 0 };
  if (!out.enabled) return out;
  const ids = await d.db.listUnnotified({
    olderThanSeconds: d.env.NOTIFY_RECOVERY_GRACE_SECONDS,
    retryAfterSeconds: d.env.NOTIFY_RETRY_AFTER_SECONDS,
    maxAttempts: d.env.NOTIFY_MAX_ATTEMPTS,
    limit: d.env.NOTIFY_RECOVERY_BATCH,
  });
  out.found = ids.length;
  const startedAt = performance.now();
  for (const id of ids) {
    // O que sobrar fica para a próxima execução (nada foi reivindicado).
    if (performance.now() - startedAt >= SEND_WINDOW_MS) break;
    const r = await deliverNotification(d, { mode: 'recover', applicationId: id });
    out[r.status] += 1;
  }
  return out;
}
