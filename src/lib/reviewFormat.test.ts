import { describe, expect, it } from 'vitest';
import { applicationCode } from '../../shared/code';
import { alertedReasons, formatBytes, formatDuration, formatMime, REASON_HINTS } from './reviewFormat';

describe('formatação da revisão', () => {
  it('tamanho e formato dos arquivos', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2 MB');
    expect(formatBytes(1.25 * 1024 * 1024)).toBe('1,3 MB');
    expect(formatMime('image/jpeg')).toBe('JPG');
    expect(formatMime('application/pdf')).toBe('PDF');
  });
  it('tempo decorrido e restante', () => {
    expect(formatDuration(10_000)).toBe('menos de 1 min');
    expect(formatDuration(12 * 60_000)).toBe('12 min');
    expect(formatDuration(135 * 60_000)).toBe('2 h 15 min');
    expect(formatDuration(26 * 3_600_000)).toBe('1 d 2 h');
    expect(formatDuration(-5)).toBe('menos de 1 min');
  });
  it('código curto é derivado do id', () => {
    expect(applicationCode('a1b2c3d4-1111-4222-8333-444455556666')).toBe('A1B2-C3D4');
  });
  it('alertas só destacam motivos (nunca selecionam) e há dica para os 10', () => {
    expect(alertedReasons({ ageDiverges: false, duplicates: 0 })).toEqual({});
    expect(Object.keys(alertedReasons({ ageDiverges: true, duplicates: 2 })).sort()).toEqual(['6', '7', '9']);
    expect(Object.keys(REASON_HINTS)).toHaveLength(10);
  });
});
