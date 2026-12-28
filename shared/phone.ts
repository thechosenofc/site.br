import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/** Telefone brasileiro (+55). Armazenado como dígitos: DDD + número (10 ou 11 dígitos). */

export function normalizePhone(input: string): string {
  let digits = input.replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  return digits;
}

export type PhoneType = 'mobile' | 'fixed' | 'unknown';

export interface PhoneInfo {
  type: PhoneType;
  /** DDD (2 dígitos), ou null se o número não for interpretável. */
  ddd: string | null;
  /** Formato internacional da biblioteca, ex.: +55 83 99999 9999; null se inválido. */
  international: string | null;
}

/**
 * Validação pelos padrões oficiais do plano de numeração brasileiro (libphonenumber-js, metadados "max"):
 * DDD existente, tamanho correto (10 ou 11 dígitos) e, para celular, o nono dígito.
 * É mais estrita que a regra do banco (migration 0001), que continua como segunda barreira.
 */
export function isValidBrazilPhone(digits: string): boolean {
  if (!/^[0-9]{10,11}$/.test(digits)) return false;
  return parsePhoneNumberFromString(digits, 'BR')?.isValid() === true;
}

/** Descreve o número já gravado (só informação: nunca reprova nem bloqueia ninguém). */
export function describePhone(digits: string): PhoneInfo {
  const parsed = /^[0-9]{10,11}$/.test(digits) ? parsePhoneNumberFromString(digits, 'BR') : undefined;
  if (!parsed || !parsed.isValid()) {
    return { type: 'unknown', ddd: /^[0-9]{10,11}$/.test(digits) ? digits.slice(0, 2) : null, international: null };
  }
  const t = parsed.getType();
  return {
    type: t === 'MOBILE' ? 'mobile' : t === 'FIXED_LINE' ? 'fixed' : 'unknown',
    ddd: digits.slice(0, 2),
    international: parsed.formatInternational(),
  };
}

export function formatPhone(digits: string): string {
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return digits;
}
