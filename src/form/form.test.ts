import { describe, expect, it } from 'vitest';
import { ageDivergence } from '../../shared/age';
import { createApplicationSchema } from '../../shared/schema';
import { UF_LIST } from '../../shared/constants';
import { sniffMime } from '../../shared/sniff';
import { checkFile } from './files';
import { toCreateInput } from './payload';
import { maskPhone } from './phoneMask';
import { profileLines } from './summary';
import { INITIAL_DATA, type FormData } from './state';
import {
  analyzePhone, birthIso, computedAge, validateStep1, validateStep2, validateStep3, validateStep4,
  validateStep5, validateStep6, validateStep7,
} from './validation';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const PDF = new TextEncoder().encode('%PDF-1.7\n');
const file = (bytes: Uint8Array, name = 'f.bin', type = '') => new File([bytes as BlobPart], name, { type });

const slot = (bytes: Uint8Array, mime: 'image/jpeg' | 'image/png' | 'application/pdf') => ({
  file: file(bytes), mime,
});

const complete = (): FormData => ({
  ...INITIAL_DATA,
  fullName: 'João Silva Santos', ageInformed: '20', state: 'PB', city: 'João Pessoa', religion: 'Cristão',
  phone: '(83) 99999-9999', phoneConfirm: '(83) 99999-9999',
  doc: slot(JPEG, 'image/jpeg'),
  photoFront: slot(JPEG, 'image/jpeg'), photoLeft: slot(PNG, 'image/png'), photoRight: slot(JPEG, 'image/jpeg'),
  birthDay: '15', birthMonth: '10', birthYear: '2005',
  ministries: ['Louvor', 'Mídia'], consent: true,
});

describe('etapa 1', () => {
  it('aceita dados válidos', () => expect(validateStep1(complete())).toEqual({}));
  it('exige nome e sobrenome', () => {
    expect(validateStep1({ ...complete(), fullName: 'João' }).fullName).toBeTruthy();
    expect(validateStep1({ ...complete(), fullName: '   ' }).fullName).toBeTruthy();
  });
  it('valida idade, estado, cidade e religião', () => {
    const e = validateStep1({ ...complete(), ageInformed: '2', state: '', city: 'A', religion: '' });
    expect(Object.keys(e).sort()).toEqual(['ageInformed', 'city', 'religion', 'state']);
    expect(validateStep1({ ...complete(), ageInformed: '121' }).ageInformed).toBeTruthy();
    expect(validateStep1({ ...complete(), ageInformed: 'abc' }).ageInformed).toBeTruthy();
  });
});

describe('etapa 2 (telefone)', () => {
  it('máscara', () => {
    expect(maskPhone('83999999999')).toBe('(83) 99999-9999');
    expect(maskPhone('8333334444')).toBe('(83) 3333-4444');
    expect(maskPhone('(83) 9')).toBe('(83) 9');
    expect(maskPhone('8')).toBe('8');
    expect(maskPhone('839999999999999')).toBe('(83) 99999-9999');
  });
  it('aceita número válido e confirmado', () => expect(validateStep2(complete())).toEqual({}));
  it('rejeita formato inválido', () => {
    expect(validateStep2({ ...complete(), phone: '(83) 89999-9999' }).phone).toBeTruthy();
    expect(validateStep2({ ...complete(), phone: '123' }).phone).toBeTruthy();
  });
  it('exige confirmação e igualdade', () => {
    expect(validateStep2({ ...complete(), phoneConfirm: '' }).phoneConfirm).toBeTruthy();
    expect(validateStep2({ ...complete(), phoneConfirm: '(83) 98888-8888' }).phoneConfirm).toBe('Os números não conferem.');
  });
  it('análise do telefone reflete o estado', () => {
    expect(analyzePhone({ phone: '', phoneConfirm: '' })).toEqual({ format: 'waiting', confirmed: 'waiting' });
    expect(analyzePhone({ phone: '(83) 99999-9999', phoneConfirm: '' }).format).toBe('valid');
    expect(analyzePhone({ phone: '(83) 99999-9999', phoneConfirm: '(83) 99999-9998' }).confirmed).toBe('no');
    expect(analyzePhone({ phone: '(83) 99999-9999', phoneConfirm: '(83) 99999-9999' }).confirmed).toBe('yes');
  });
});

describe('etapas 3 e 4 (arquivos)', () => {
  it('exigem documento e as 3 fotos', () => {
    expect(validateStep3(complete())).toEqual({});
    expect(validateStep3({ ...complete(), doc: null }).doc).toBeTruthy();
    expect(validateStep4(complete())).toEqual({});
    expect(Object.keys(validateStep4({ ...complete(), photoLeft: null, photoRight: null })).sort())
      .toEqual(['photoLeft', 'photoRight']);
  });
  it('detecta o tipo real pelo conteúdo', () => {
    expect(sniffMime(JPEG)).toBe('image/jpeg');
    expect(sniffMime(PNG)).toBe('image/png');
    expect(sniffMime(PDF)).toBe('application/pdf');
    expect(sniffMime(new TextEncoder().encode('<html><script>'))).toBeNull();
  });
  it('checkFile aceita JPG/PNG e PDF só quando permitido', async () => {
    expect((await checkFile(file(JPEG), true)).ok).toBe(true);
    expect((await checkFile(file(PNG), false)).ok).toBe(true);
    expect((await checkFile(file(PDF), true)).ok).toBe(true);
    expect((await checkFile(file(PDF), false)).ok).toBe(false);
  });
  it('checkFile ignora extensão/Content-Type falsos', async () => {
    const fake = await checkFile(file(new TextEncoder().encode('<script>alert(1)</script>'), 'x.jpg', 'image/jpeg'), true);
    expect(fake.ok).toBe(false);
  });
  it('checkFile recusa vazio e acima de 8 MB', async () => {
    expect((await checkFile(file(new Uint8Array(0)), true)).ok).toBe(false);
    const big = new Uint8Array(8 * 1024 * 1024 + 1);
    big.set(JPEG);
    const r = await checkFile(file(big), true);
    expect(r.ok).toBe(false);
  });
});

describe('etapa 5 (nascimento)', () => {
  it('compõe a data e calcula a idade', () => {
    expect(birthIso(complete())).toBe('2005-10-15');
    expect(computedAge({ birthDay: '15', birthMonth: '10', birthYear: '2005' })).toBeGreaterThanOrEqual(21);
    expect(computedAge({ birthDay: '', birthMonth: '10', birthYear: '2005' })).toBeNull();
  });
  it('rejeita datas inválidas, futuras ou incompletas', () => {
    expect(validateStep5(complete())).toEqual({});
    expect(validateStep5({ ...complete(), birthDay: '31', birthMonth: '02' }).birthDate).toBeTruthy();
    expect(validateStep5({ ...complete(), birthYear: '2999' }).birthDate).toBeTruthy();
    expect(validateStep5({ ...complete(), birthYear: '05' }).birthDate).toBeTruthy();
    expect(validateStep5({ ...complete(), birthDay: '' }).birthDate).toBeTruthy();
  });
  it('divergência com a idade informada é apenas sinalizada', () => {
    expect(ageDivergence(20, '2005-10-15', '2026-10-14')).toEqual({ calculatedAge: 20, diverges: false });
    expect(ageDivergence(18, '2005-10-15', '2026-10-14')).toEqual({ calculatedAge: 20, diverges: true });
    expect(ageDivergence(18, 'lixo', '2026-10-14')).toBeNull();
  });
});

describe('etapas 6 e 7', () => {
  it('etapa 6 é voluntária, com limites de tamanho', () => {
    expect(validateStep6({ ...INITIAL_DATA })).toEqual({});
    expect(validateStep6({ ...INITIAL_DATA, church: 'x'.repeat(201) }).church).toBeTruthy();
  });
  it('etapa 7 exige a declaração', () => {
    expect(validateStep7({ ...complete(), consent: false }).consent).toBeTruthy();
    expect(validateStep7(complete())).toEqual({});
  });
});

describe('payload final', () => {
  it('formulário completo gera payload aceito pelo schema do servidor', () => {
    const r = createApplicationSchema.safeParse(toCreateInput(complete()));
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.phone).toBe('83999999999');
      expect(r.data.files).toHaveLength(4);
      expect(r.data.birthDate).toBe('2005-10-15');
    }
  });
  it('campo-isca preenchido é recusado', () => {
    expect(createApplicationSchema.safeParse(toCreateInput({ ...complete(), website: 'spam.com' })).success).toBe(false);
  });
});

describe('Brasil apenas: país fixo e 27 UFs obrigatórias (opção A)', () => {
  it('há exatamente as 27 UFs e nenhuma opção "Nenhum"', () => {
    expect(UF_LIST).toHaveLength(27);
    expect(new Set(UF_LIST).size).toBe(27);
    expect(UF_LIST).toContain('DF');
    expect((UF_LIST as readonly string[]).every((u) => /^[A-Z]{2}$/.test(u))).toBe(true);
  });
  it('estado é obrigatório e só aceita UF válida (nunca "Nenhum", vazio ou código inventado)', () => {
    for (const state of ['', 'Nenhum', 'NENHUM', 'XX', 'EX', 'pb']) {
      expect(validateStep1({ ...complete(), state }).state).toBeTruthy();
      expect(createApplicationSchema.safeParse({ ...toCreateInput(complete()), state }).success).toBe(false);
    }
    expect(createApplicationSchema.safeParse(toCreateInput(complete())).success).toBe(true);
  });
  it('telefone só aceita números brasileiros (DDD + 8/9 dígitos)', () => {
    expect(validateStep2({ ...complete(), phone: '+1 202 555 0143', phoneConfirm: '+1 202 555 0143' }).phone).toBeTruthy();
  });
});

describe('etapa 6 é voluntária (PDF, página 7)', () => {
  it('todos os campos vazios passam na validação e no schema do servidor', () => {
    const d = { ...complete(), church: '', favoriteVerse: '', favoritePraise: '', ministries: [] };
    expect(validateStep6(d)).toEqual({});
    expect(createApplicationSchema.safeParse(toCreateInput(d)).success).toBe(true);
  });
  it('"Ainda não participo de nenhum" é aceito', () => {
    const d = { ...complete(), ministries: ['Ainda não participo de nenhum'] };
    expect(createApplicationSchema.safeParse(toCreateInput(d)).success).toBe(true);
  });
  it('resumo da etapa 7 omite o que não foi respondido, sem texto adicional', () => {
    expect(profileLines({ church: '', favoriteVerse: '  ', favoritePraise: '', ministries: [] })).toEqual([]);
    expect(profileLines({ church: 'Comunidade Batista', favoriteVerse: '', favoritePraise: 'Raridade', ministries: ['Louvor', 'Mídia'] }))
      .toEqual([['Igreja', 'Comunidade Batista'], ['Louvor', 'Raridade'], ['Ministério', 'Louvor, Mídia']]);
    const all = JSON.stringify(profileLines({ church: '', favoriteVerse: '', favoritePraise: '', ministries: [] }));
    expect(all).not.toContain('Não informado');
  });
});