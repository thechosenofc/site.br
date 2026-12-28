import { describe, expect, it } from 'vitest';
import { generateToken, hashToken, isWellFormedToken, pinMatches } from '../netlify/functions/_lib/tokens';

describe('tokens', () => {
  it('gera tokens únicos de 43 caracteres base64url', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(isWellFormedToken(a)).toBe(true);
  });
  it('hash é determinístico, hex de 64 caracteres e diferente do token', () => {
    const t = generateToken();
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).not.toBe(t);
  });
  it('rejeita tokens malformados', () => {
    expect(isWellFormedToken('abc')).toBe(false);
    expect(isWellFormedToken('../../etc/passwd')).toBe(false);
    expect(isWellFormedToken('a'.repeat(43) + '!')).toBe(false);
  });
});

describe('PIN', () => {
  it('confere em tempo constante', () => {
    expect(pinMatches('123456', '123456')).toBe(true);
    expect(pinMatches('123457', '123456')).toBe(false);
    expect(pinMatches('', '123456')).toBe(false);
  });
  it('PIN esperado vazio nunca confere (variável não configurada)', () => {
    expect(pinMatches('', '')).toBe(false);
    expect(pinMatches('x', '')).toBe(false);
  });
});
