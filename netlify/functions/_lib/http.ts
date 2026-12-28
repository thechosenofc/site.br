import { createHash } from 'node:crypto';
import type { Env } from './env';

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
} as const;

export function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...extra } });
}

/** Erro controlado: vira resposta HTTP sem vazar detalhes internos. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export const MAX_BODY_BYTES = 32 * 1024;

export async function readJson(req: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const type = req.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'unsupported_media_type');

  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > maxBytes) throw new HttpError(413, 'payload_too_large');

  const text = await req.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new HttpError(413, 'payload_too_large');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

export function clientIp(req: Request, ctxIp?: string): string | null {
  return (
    ctxIp ??
    req.headers.get('x-nf-client-connection-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    null
  );
}

/** Chave de rate limit: o IP nunca é gravado em claro nessa tabela. */
export const ipKey = (ip: string | null): string =>
  createHash('sha256').update(ip ?? 'unknown').digest('hex').slice(0, 32);

/**
 * Defesa em profundidade contra CSRF: exige JSON (formulários cross-site não conseguem enviar)
 * e, quando o navegador informa Origin, ele precisa ser o do próprio site.
 */
export function assertAllowedOrigin(req: Request, env: Env, extraOrigins: Array<string | undefined> = []): void {
  const origin = req.headers.get('origin');
  if (!origin) return; // clientes não-navegador (ex.: script de smoke test)
  const allowed = new Set(
    [env.SITE_URL, ...extraOrigins].flatMap((u) => {
      try { return u ? [new URL(u).origin] : []; } catch { return []; }
    }),
  );
  if (!allowed.has(origin)) throw new HttpError(403, 'forbidden_origin');
}
