import type { Env } from './env';

/** Resultado: true = humano. `token` ausente ou inválido = false. */
export type VerifyHumanFn = (token: string | undefined, ip: string | null) => Promise<boolean>;

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Verificação do Cloudflare Turnstile (gratuito). Só é chamada quando TURNSTILE_SECRET_KEY existe.
 * Falha FECHADA: se a Cloudflare não responder, o envio é recusado (o candidato tenta de novo).
 */
export function createTurnstileVerifier(env: Env, fetchFn: typeof fetch = fetch): VerifyHumanFn {
  return async (token, ip) => {
    if (!env.TURNSTILE_SECRET_KEY || !token || token.length > 2048) return false;
    try {
      const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token });
      if (ip) body.set('remoteip', ip);
      const res = await fetchFn(SITEVERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(5000) });
      if (!res.ok) return false;
      return ((await res.json()) as { success?: boolean }).success === true;
    } catch {
      return false;
    }
  };
}
