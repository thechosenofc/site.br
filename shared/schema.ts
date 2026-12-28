import { z } from 'zod';
import { calculateAge, isValidIsoDate, todayInBrazil } from './age';
import {
  DOC_MIMES, DOC_TYPES, FILE_KINDS, MAX_AGE, MAX_FILE_BYTES, MIN_AGE, MINISTRIES,
  PHOTO_MIMES, UF_LIST,
} from './constants';
import { isValidBrazilPhone, normalizePhone } from './phone';
import { clean } from './text';

const text = (min: number, max: number) =>
  z.string().transform(clean).pipe(z.string().min(min).max(max));
const optionalText = (max: number) =>
  z.string().max(max * 2).transform(clean).pipe(z.string().max(max)).optional();

export const fileDescriptorSchema = z.object({
  kind: z.enum(FILE_KINDS),
  mime: z.enum(['image/jpeg', 'image/png', 'application/pdf']),
  size: z.number().int().positive().max(MAX_FILE_BYTES),
});

export const createApplicationSchema = z
  .object({
    fullName: text(3, 120).refine((n) => n.includes(' '), 'Informe nome e sobrenome'),
    ageInformed: z.number().int().min(MIN_AGE).max(MAX_AGE),
    state: z.enum(UF_LIST),
    city: text(2, 80),
    religion: text(2, 60),
    phone: z.string().max(30).transform(normalizePhone),
    phoneConfirm: z.string().max(30).transform(normalizePhone),
    docType: z.enum(DOC_TYPES),
    birthDate: z.string().refine(isValidIsoDate, 'Data de nascimento inválida'),
    church: optionalText(200),
    favoriteVerse: optionalText(300),
    favoritePraise: optionalText(200),
    ministries: z.array(z.enum(MINISTRIES)).max(MINISTRIES.length).default([]),
    consent: z.literal(true),
    files: z.array(fileDescriptorSchema).length(FILE_KINDS.length),
    // Campo-isca anti-robô: humanos nunca o preenchem.
    website: z.string().max(0).optional(),
    // Token do Cloudflare Turnstile (só exigido pelo servidor quando TURNSTILE_SECRET_KEY está configurada).
    turnstileToken: z.string().max(2048).optional(),
  })
  .superRefine((v, ctx) => {
    if (!isValidBrazilPhone(v.phone)) {
      ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Número de telefone inválido' });
    }
    if (v.phone !== v.phoneConfirm) {
      ctx.addIssue({ code: 'custom', path: ['phoneConfirm'], message: 'Os números não conferem' });
    }

    const age = calculateAge(v.birthDate, todayInBrazil());
    if (age === null || age < MIN_AGE || age > MAX_AGE) {
      ctx.addIssue({ code: 'custom', path: ['birthDate'], message: 'Data de nascimento inválida' });
    }

    const kinds = new Set(v.files.map((f) => f.kind));
    if (kinds.size !== FILE_KINDS.length) {
      ctx.addIssue({ code: 'custom', path: ['files'], message: 'Envie documento e as 3 fotografias' });
    }
    for (const [i, f] of v.files.entries()) {
      const allowed: readonly string[] = f.kind === 'id_document' && v.docType !== 'camera' ? DOC_MIMES : PHOTO_MIMES;
      if (!allowed.includes(f.mime)) {
        ctx.addIssue({ code: 'custom', path: ['files', i, 'mime'], message: 'Formato de arquivo não aceito' });
      }
    }
  });

export type CreateApplicationInput = z.input<typeof createApplicationSchema>;
export type CreateApplicationData = z.output<typeof createApplicationSchema>;

export const decideSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reasonCodes: z.array(z.number().int().min(1).max(10)).max(10).default([]),
  pin: z.string().min(1).max(64),
});
