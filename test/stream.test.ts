import { describe, expect, it } from 'vitest';
import { parseInput } from '../src/core/tools/stream';

describe('entrées de la partie diffusée', () => {
  it('accepte les entrées valides', () => {
    expect(parseInput({ t: 'key', key: 'A', code: 'Q', text: 'a', pressed: true })).toEqual({ t: 'key', key: 'A', code: 'Q', text: 'a', pressed: true });
    expect(parseInput({ t: 'key', key: 'Kp 1', pressed: false })).toEqual({ t: 'key', key: 'Kp 1', code: 'Kp 1', text: '', pressed: false });
    expect(parseInput({ t: 'button', button: 2, pressed: true, x: 0, y: 720 })).toEqual({ t: 'button', button: 2, pressed: true, x: 0, y: 720 });
    expect(parseInput({ t: 'wheel', dy: -120, x: 1.6, y: 2 })).toEqual({ t: 'wheel', dy: -1, x: 2, y: 2 });
    expect(parseInput({ t: 'move', x: 10, y: 20, dx: -3.456, dy: 1e9 })).toEqual({ t: 'move', x: 10, y: 20, dx: -3.46, dy: 720 });
    expect(parseInput({ t: 'move', x: 10, y: 20, dx: 'a' })).toEqual({ t: 'move', x: 10, y: 20, dx: 0, dy: 0 });
  });

  it('refuse les entrées mal formées', () => {
    for (const value of [
      null, 'key', { t: 'eval' }, { t: 'key', key: '', pressed: true }, { t: 'key', key: 'A' },
      { t: 'key', key: 'A"\n', pressed: true }, { t: 'move', x: -1, y: 0 }, { t: 'move', x: 0, y: Number.NaN },
      { t: 'button', button: 0, pressed: true, x: 0, y: 0 }, { t: 'button', button: 1.5, pressed: true, x: 0, y: 0 },
      { t: 'wheel', dy: 0, x: 0, y: 0 },
    ]) expect(parseInput(value)).toBeNull();
  });

  it('ne garde que les champs connus et un seul caractère de texte', () => {
    expect(parseInput({ t: 'key', key: 'A', code: '<script>', text: 'ab', pressed: true, extra: 1 }))
      .toEqual({ t: 'key', key: 'A', code: 'A', text: '', pressed: true });
  });
});
