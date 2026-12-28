/** Remove caracteres de controle e normaliza espaços. */
export const clean = (s: string): string =>
  s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
