import { calculateAge, isValidIsoDate, todayInBrazil } from '../../shared/age';
import { MAX_AGE, MIN_AGE, UF_LIST } from '../../shared/constants';
import { isValidBrazilPhone, normalizePhone } from '../../shared/phone';
import { clean } from '../../shared/text';
import type { FormData } from './state';

export type Errors = Partial<Record<string, string>>;

export const LIMITS = { church: 200, favoriteVerse: 300, favoritePraise: 200 } as const;

export function validateStep1(d: FormData): Errors {
  const e: Errors = {};
  const name = clean(d.fullName);
  if (name.length < 3 || !name.includes(' ')) e.fullName = 'Informe seu nome completo (nome e sobrenome).';
  else if (name.length > 120) e.fullName = 'O nome pode ter no máximo 120 caracteres.';

  const age = /^\d{1,3}$/.test(d.ageInformed.trim()) ? Number(d.ageInformed.trim()) : NaN;
  if (!Number.isInteger(age) || age < MIN_AGE || age > MAX_AGE) e.ageInformed = 'Informe uma idade válida.';

  if (!(UF_LIST as readonly string[]).includes(d.state)) e.state = 'Selecione o estado.';

  const city = clean(d.city);
  if (city.length < 2) e.city = 'Informe sua cidade.';
  else if (city.length > 80) e.city = 'A cidade pode ter no máximo 80 caracteres.';

  const religion = clean(d.religion);
  if (religion.length < 2) e.religion = 'Informe sua religião.';
  else if (religion.length > 60) e.religion = 'A religião pode ter no máximo 60 caracteres.';
  return e;
}

export type PhoneAnalysis = {
  format: 'waiting' | 'valid' | 'invalid';
  confirmed: 'waiting' | 'yes' | 'no';
};

export function analyzePhone(d: Pick<FormData, 'phone' | 'phoneConfirm'>): PhoneAnalysis {
  const phone = normalizePhone(d.phone);
  const confirm = normalizePhone(d.phoneConfirm);
  const format = phone === '' ? 'waiting' : isValidBrazilPhone(phone) ? 'valid' : 'invalid';
  const confirmed =
    format !== 'valid' || confirm === '' ? 'waiting' : phone === confirm ? 'yes' : 'no';
  return { format, confirmed };
}

export function validateStep2(d: FormData): Errors {
  const e: Errors = {};
  const a = analyzePhone(d);
  if (a.format !== 'valid') e.phone = 'Informe um número de telefone válido, com DDD.';
  if (normalizePhone(d.phoneConfirm) === '') e.phoneConfirm = 'Confirme o número de telefone.';
  else if (a.format === 'valid' && a.confirmed !== 'yes') e.phoneConfirm = 'Os números não conferem.';
  return e;
}

export function validateStep3(d: FormData): Errors {
  const e: Errors = {};
  if (!d.docType) e.docType = 'Escolha o tipo de documento.';
  if (!d.doc) e.doc = 'Envie uma imagem do seu documento.';
  return e;
}

export function validateStep4(d: FormData): Errors {
  const e: Errors = {};
  if (!d.photoFront) e.photoFront = 'Adicione a fotografia frontal.';
  if (!d.photoLeft) e.photoLeft = 'Adicione a fotografia do perfil esquerdo.';
  if (!d.photoRight) e.photoRight = 'Adicione a fotografia do perfil direito.';
  return e;
}

export function birthIso(d: Pick<FormData, 'birthDay' | 'birthMonth' | 'birthYear'>): string | null {
  if (!/^\d{1,2}$/.test(d.birthDay) || !/^\d{1,2}$/.test(d.birthMonth) || !/^\d{4}$/.test(d.birthYear)) return null;
  const iso = `${d.birthYear}-${d.birthMonth.padStart(2, '0')}-${d.birthDay.padStart(2, '0')}`;
  return isValidIsoDate(iso) ? iso : null;
}

/** Idade calculada para exibição na etapa 5; null enquanto a data estiver incompleta/inválida. */
export function computedAge(d: Pick<FormData, 'birthDay' | 'birthMonth' | 'birthYear'>): number | null {
  const iso = birthIso(d);
  if (!iso) return null;
  const age = calculateAge(iso, todayInBrazil());
  return age !== null && age >= 0 ? age : null;
}

export function validateStep5(d: FormData): Errors {
  const e: Errors = {};
  const iso = birthIso(d);
  if (!iso) {
    e.birthDate = 'Informe uma data de nascimento válida (dia, mês e ano).';
    return e;
  }
  const age = calculateAge(iso, todayInBrazil());
  if (age === null || age < MIN_AGE || age > MAX_AGE) e.birthDate = 'Informe uma data de nascimento válida.';
  return e;
}

export function validateStep6(d: FormData): Errors {
  const e: Errors = {};
  if (clean(d.church).length > LIMITS.church) e.church = `Máximo de ${LIMITS.church} caracteres.`;
  if (clean(d.favoriteVerse).length > LIMITS.favoriteVerse) e.favoriteVerse = `Máximo de ${LIMITS.favoriteVerse} caracteres.`;
  if (clean(d.favoritePraise).length > LIMITS.favoritePraise) e.favoritePraise = `Máximo de ${LIMITS.favoritePraise} caracteres.`;
  return e;
}

export function validateStep7(d: FormData): Errors {
  const e: Errors = {};
  if (!d.consent) e.consent = 'Marque a declaração para enviar sua solicitação.';
  return e;
}

export const STEP_VALIDATORS: Record<number, (d: FormData) => Errors> = {
  1: validateStep1,
  2: validateStep2,
  3: validateStep3,
  4: validateStep4,
  5: validateStep5,
  6: validateStep6,
  7: validateStep7,
};
