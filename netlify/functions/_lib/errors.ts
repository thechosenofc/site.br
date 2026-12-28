/** Erro do banco com a operação e um código curto (SQLSTATE, PGRSTxxx ou http_NNN), próprios para log. */
export class DbError extends Error {
  constructor(readonly op: string, message: string, readonly code: string) {
    super(`supabase:${op}: ${message}`);
  }
}

// Códigos são curtos e sem espaços. O limite de tamanho deixa de fora tokens, chaves, telefones formatados e textos.
const CODE = /^(?=.*[A-Za-z])[A-Za-z0-9_]{2,20}$|^[0-9]{5}$/;
const isCode = (v: unknown): v is string => typeof v === 'string' && CODE.test(v);

/** Reduz um erro a um código seguro. NUNCA devolve a mensagem: ela pode conter valores. */
export function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null) return 'unknown';
  const e = err as { code?: unknown; name?: unknown; cause?: { code?: unknown } };
  if (isCode(e.code)) return e.code;
  if (isCode(e.cause?.code)) return e.cause.code;
  return isCode(e.name) && e.name !== 'Error' ? e.name : 'unknown';
}

/** Trecho padrão de log: code=... [op=...]. */
export const errorTag = (err: unknown): string =>
  `code=${errorCode(err)}${err instanceof DbError ? ` op=${err.op}` : ''}`;
