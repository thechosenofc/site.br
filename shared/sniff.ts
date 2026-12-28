export type SniffedMime = 'image/jpeg' | 'image/png' | 'application/pdf';

/** Identifica o tipo REAL pelo conteúdo (assinatura), ignorando extensão e Content-Type informados. */
export function sniffMime(head: Uint8Array): SniffedMime | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (
    head.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b)
  ) {
    return 'image/png';
  }
  if (head.length >= 5 && [0x25, 0x50, 0x44, 0x46, 0x2d].every((b, i) => head[i] === b)) return 'application/pdf';
  return null;
}
