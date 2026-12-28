/**
 * Código curto para o administrador citar uma candidatura ("A1B2-C3D4").
 * Derivado do id (uuid v4 aleatório): não precisa de coluna nova e não revela nada além do próprio id.
 */
export function applicationCode(id: string): string {
  const h = id.replace(/-/g, '').slice(0, 8).toUpperCase();
  return `${h.slice(0, 4)}-${h.slice(4)}`;
}

/**
 * Protocolo sequencial "0001-2026": número global e contínuo (nunca reinicia) + ano do recebimento.
 * Mesmo formato que o banco gera em next_protocol(). Acima de 9999 o número simplesmente ganha dígitos.
 */
export function formatProtocol(number: number | null | undefined, year: number | null | undefined): string | null {
  if (!number || !year) return null;
  return `${String(number).padStart(4, '0')}-${year}`;
}
