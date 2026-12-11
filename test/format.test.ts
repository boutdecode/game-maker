import { describe, expect, it } from 'vitest';
import { formatDuration, formatTokens } from '../src/renderer/src/util';

describe('affichage de la consommation', () => {
  it('adapte l’unité des tokens', () => {
    expect(formatTokens(850)).toBe('850');
    expect(formatTokens(4_234)).toBe('4.2 k');
    expect(formatTokens(45_400)).toBe('45 k');
    expect(formatTokens(999_700)).toBe('1.0 M');
    expect(formatTokens(2_300_000)).toBe('2.3 M');
  });

  it('écrit les durées en secondes, minutes ou heures', () => {
    expect(formatDuration(45_900)).toBe('45 s');
    expect(formatDuration(185_000)).toBe('3 min 05 s');
    expect(formatDuration(3_720_000)).toBe('1 h 02 min');
  });
});
