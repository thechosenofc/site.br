/** Datas sempre como string ISO `YYYY-MM-DD` para evitar problemas de fuso horário. */

export function isValidIsoDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Idade completa em `todayIso`. Retorna null se alguma data for inválida. */
export function calculateAge(birthIso: string, todayIso: string): number | null {
  if (!isValidIsoDate(birthIso) || !isValidIsoDate(todayIso)) return null;
  const [by, bm, bd] = birthIso.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = todayIso.split('-').map(Number) as [number, number, number];
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age -= 1;
  return age;
}

/** Data de hoje no fuso de Brasília, em ISO. */
export function todayInBrazil(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Compara a idade informada na etapa 1 com a calculada pela data de nascimento (etapa 5).
 * Divergência NUNCA reprova automaticamente: só é destacada ao administrador.
 */
export function ageDivergence(
  informedAge: number,
  birthIso: string,
  todayIso: string,
): { calculatedAge: number; diverges: boolean } | null {
  const calculatedAge = calculateAge(birthIso, todayIso);
  if (calculatedAge === null) return null;
  return { calculatedAge, diverges: calculatedAge !== informedAge };
}

export function formatBirthDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
