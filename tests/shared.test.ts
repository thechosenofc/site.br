import { describe, expect, it } from 'vitest';
import { calculateAge, isValidIsoDate } from '../shared/age';
import { REJECTION_REASONS } from '../shared/constants';
import { describePhone, isValidBrazilPhone, normalizePhone } from '../shared/phone';
import { createApplicationSchema } from '../shared/schema';

const files = [
  { kind: 'id_document', mime: 'image/jpeg', size: 1000 },
  { kind: 'photo_front', mime: 'image/jpeg', size: 1000 },
  { kind: 'photo_left', mime: 'image/png', size: 1000 },
  { kind: 'photo_right', mime: 'image/png', size: 1000 },
];
const valid = {
  fullName: '  João   Silva Santos ',
  ageInformed: 20,
  state: 'PB',
  city: 'João Pessoa',
  religion: 'Cristão',
  phone: '(83) 99999-9999',
  phoneConfirm: '83999999999',
  docType: 'rg',
  birthDate: '2005-10-15',
  ministries: ['Louvor', 'Mídia'],
  consent: true,
  files,
};

describe('telefone brasileiro (libphonenumber-js)', () => {
  it('recusa DDD inexistente e números fora do plano de numeração', () => {
    for (const n of ['2099999999', '20999999999', '83399999999', '8399999999', '83888888888', '0000000000', '123', '', '5583999999999', '+5583999999999']) {
      expect(isValidBrazilPhone(n), n).toBe(false);
    }
  });

  it('aceita celulares e fixos reais de vários DDDs', () => {
    for (const n of ['83999999999', '11966666666', '21987654321', '8332221234', '1132221234', '6732221234', '4733334444']) {
      expect(isValidBrazilPhone(n), n).toBe(true);
    }
  });

  it('identifica celular, fixo e tipo desconhecido, com DDD e formato internacional', () => {
    expect(describePhone('83999999999')).toEqual({ type: 'mobile', ddd: '83', international: '+55 83 99999 9999' });
    expect(describePhone('8332221234')).toEqual({ type: 'fixed', ddd: '83', international: '+55 83 3222 1234' });
    expect(describePhone('2099999999')).toEqual({ type: 'unknown', ddd: '20', international: null });
    expect(describePhone('abc')).toEqual({ type: 'unknown', ddd: null, international: null });
  });

  it('tudo que a biblioteca aceita também passa na regra do banco (a migration continua sendo a 2ª barreira)', () => {
    const sql = /^(1[1-9]|[2-9][0-9])(9[0-9]{8}|[2-5][0-9]{7})$/; // mesma regex de supabase/migrations/0001_schema.sql
    let accepted = 0;
    for (let ddd = 11; ddd <= 99; ddd++) {
      for (const rest of ['999999999', '987654321', '900000000', '22221234', '33334444', '42221234', '52221234', '62221234', '82221234']) {
        const n = String(ddd) + rest;
        if (isValidBrazilPhone(n)) { accepted++; expect(sql.test(n), n).toBe(true); }
      }
    }
    expect(accepted).toBeGreaterThan(100);
  });

  it('o schema da API recusa DDD inexistente (mesma validação no servidor)', () => {
    const r = createApplicationSchema.safeParse({ ...valid, phone: '(20) 99999-9999', phoneConfirm: '20999999999' });
    expect(r.success).toBe(false);
  });
});

describe('idade', () => {
  it('calcula idade completa', () => {
    expect(calculateAge('2005-10-15', '2026-10-14')).toBe(20);
    expect(calculateAge('2005-10-15', '2026-10-15')).toBe(21);
    expect(calculateAge('2000-02-29', '2026-02-28')).toBe(25);
  });
  it('rejeita datas inexistentes', () => {
    expect(isValidIsoDate('2005-02-30')).toBe(false);
    expect(isValidIsoDate('2005-13-01')).toBe(false);
    expect(isValidIsoDate('15/10/2005')).toBe(false);
    expect(calculateAge('xx', '2026-01-01')).toBeNull();
  });
});

describe('telefone', () => {
  it('normaliza e valida', () => {
    expect(normalizePhone('+55 (83) 99999-9999')).toBe('83999999999');
    expect(isValidBrazilPhone('83999999999')).toBe(true);
    expect(isValidBrazilPhone('8333334444')).toBe(true);
    expect(isValidBrazilPhone('83899999999')).toBe(false); // 11 dígitos sem 9
    expect(isValidBrazilPhone('0399999999')).toBe(false);
    expect(isValidBrazilPhone('123')).toBe(false);
  });
});

describe('motivos de reprovação', () => {
  it('são exatamente os 10 do PDF, numerados de 1 a 10', () => {
    expect(REJECTION_REASONS.map((r) => r.code)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(REJECTION_REASONS[3]?.text).toBe('Sua idade não atende à faixa etária exigida para ingressar no grupo.');
  });
});

describe('createApplicationSchema', () => {
  it('aceita payload válido e normaliza', () => {
    const r = createApplicationSchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.fullName).toBe('João Silva Santos');
      expect(r.data.phone).toBe('83999999999');
    }
  });
  it('exige consentimento', () => {
    expect(createApplicationSchema.safeParse({ ...valid, consent: false }).success).toBe(false);
  });
  it('rejeita telefones divergentes', () => {
    expect(createApplicationSchema.safeParse({ ...valid, phoneConfirm: '83988888888' }).success).toBe(false);
  });
  it('rejeita campo-isca preenchido', () => {
    expect(createApplicationSchema.safeParse({ ...valid, website: 'http://spam' }).success).toBe(false);
  });
  it('rejeita data de nascimento futura ou inválida', () => {
    expect(createApplicationSchema.safeParse({ ...valid, birthDate: '2999-01-01' }).success).toBe(false);
    expect(createApplicationSchema.safeParse({ ...valid, birthDate: '2005-02-31' }).success).toBe(false);
  });
  it('exige os 4 arquivos, sem repetição', () => {
    expect(createApplicationSchema.safeParse({ ...valid, files: files.slice(0, 3) }).success).toBe(false);
    const dup = [...files.slice(0, 3), files[0]];
    expect(createApplicationSchema.safeParse({ ...valid, files: dup }).success).toBe(false);
  });
  it('fotos não aceitam PDF; documento aceita, exceto se tirado pela câmera', () => {
    const pdfPhoto = files.map((f) => (f.kind === 'photo_front' ? { ...f, mime: 'application/pdf' } : f));
    expect(createApplicationSchema.safeParse({ ...valid, files: pdfPhoto }).success).toBe(false);
    const pdfDoc = files.map((f) => (f.kind === 'id_document' ? { ...f, mime: 'application/pdf' } : f));
    expect(createApplicationSchema.safeParse({ ...valid, files: pdfDoc }).success).toBe(true);
    expect(createApplicationSchema.safeParse({ ...valid, docType: 'camera', files: pdfDoc }).success).toBe(false);
  });
  it('rejeita arquivo acima de 8 MB', () => {
    const big = files.map((f) => (f.kind === 'id_document' ? { ...f, size: 9 * 1024 * 1024 } : f));
    expect(createApplicationSchema.safeParse({ ...valid, files: big }).success).toBe(false);
  });
  it('rejeita ministério fora da lista', () => {
    expect(createApplicationSchema.safeParse({ ...valid, ministries: ['Hacker'] }).success).toBe(false);
  });
});
