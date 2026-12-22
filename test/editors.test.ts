import { describe, expect, it } from 'vitest';
import { cut, encodeWav, wavRate, fade, gain, normalize, peak, trim, waveform, type Sound } from '../src/renderer/src/studio/audio';
import { blank, crop, flip, floodFill, fromHex, getPixel, line, palette, quantize, rectBetween, resizeNearest, rotate90, setPixel, toHex, type Pixels } from '../src/renderer/src/studio/pixels';

const RED = fromHex('#ff0000');
const BLUE = fromHex('#0000ff');

/** Image de test lisible : une lettre par pixel (. transparent, r rouge, b bleu). */
function picture(rows: string[]): Pixels {
  const image = blank(rows[0]!.length, rows.length);
  rows.forEach((row, y) => [...row].forEach((cell, x) => { if (cell !== '.') setPixel(image, x, y, cell === 'r' ? RED : BLUE); }));
  return image;
}

const draw = (image: Pixels) => Array.from({ length: image.height }, (_, y) => Array.from({ length: image.width }, (_, x) => {
  const [r, , b, a] = getPixel(image, x, y);
  return a === 0 ? '.' : r === 255 ? 'r' : b === 255 ? 'b' : '?';
}).join(''));

describe('éditeur de pixels', () => {
  it('trace un trait continu et remplit une zone fermée sans déborder', () => {
    const image = blank(5, 3);
    line(image, [0, 0], [4, 2], RED);
    expect(draw(image)).toEqual(['r....', '.rr..', '...rr']);
    const shape = picture(['bbbbb', 'b...b', 'bbbbb']);
    floodFill(shape, 2, 1, RED);
    expect(draw(shape)).toEqual(['bbbbb', 'brrrb', 'bbbbb']);
    const bounded = picture(['.....', '.....']);
    floodFill(bounded, 0, 0, RED, rectBetween(bounded, [1, 0], [2, 1]));
    expect(draw(bounded)).toEqual(['.....', '.....']);
    floodFill(bounded, 1, 0, RED, rectBetween(bounded, [1, 0], [2, 1]));
    expect(draw(bounded)).toEqual(['.rr..', '.rr..']);
  });

  it('retourne, tourne, rogne et redimensionne', () => {
    const image = picture(['rb.', '...']);
    expect(draw(flip(image, 'horizontal'))).toEqual(['.br', '...']);
    expect(draw(flip(image, 'vertical'))).toEqual(['...', 'rb.']);
    expect(draw(rotate90(image))).toEqual(['.r', '.b', '..']);
    expect(draw(crop(image, rectBetween(image, [0, 0], [1, 0])))).toEqual(['rb']);
    expect(draw(resizeNearest(image, 6, 2))).toEqual(['rrbb..', '......']);
    expect(rectBetween(image, [5, 5], [1, -2])).toEqual({ x: 1, y: 0, width: 2, height: 2 });
  });

  it('extrait la palette et y ramène les couleurs', () => {
    const image = picture(['rrb', 'r..']);
    expect(palette(image)).toEqual(['#ff0000', '#0000ff']);
    setPixel(image, 1, 1, [200, 30, 30, 255]);
    const result = quantize(image, ['#ff0000', '#0000ff']);
    expect(toHex(getPixel(result, 1, 1))).toBe('#ff0000');
    expect(getPixel(result, 2, 1)[3]).toBe(0);
    expect(() => fromHex('rouge')).toThrow(/invalide/);
  });
});

describe('éditeur de sons', () => {
  const sound = (...values: number[]): Sound => ({ sampleRate: 8000, channels: [Float32Array.from(values), Float32Array.from(values.map((v) => -v))] });
  const first = (value: Sound) => [...value.channels[0]!].map((v) => Math.round(v * 100) / 100);

  it('rogne, supprime et fond une sélection', () => {
    const base = sound(0.1, 0.2, 0.3, 0.4, 0.5);
    expect(first(trim(base, [1, 3]))).toEqual([0.2, 0.3]);
    expect(first(cut(base, [3, 1]))).toEqual([0.1, 0.4, 0.5]);
    expect(first(fade(sound(1, 1, 1, 1), [0, 4], 'in'))).toEqual([0, 0.25, 0.5, 0.75]);
    expect(first(fade(sound(1, 1, 1, 1), [2, 4], 'out'))).toEqual([1, 1, 1, 0.5]);
    expect(trim(base, [-5, 99]).channels[1]!.length).toBe(5);
  });

  it('applique un gain écrêté et normalise au pic voulu', () => {
    expect(first(gain(sound(0.5, 0.9), [0, 2], 6))).toEqual([1, 1]);
    const normalized = normalize(sound(0.1, -0.25), [0, 2]);
    expect(peak(normalized)).toBeCloseTo(0.98, 5);
    expect(normalize(sound(0, 0), [0, 2]).channels[0]![0]).toBe(0);
    expect(waveform(sound(0.5, -0.5, 1, 0), 2)).toEqual([[-0.5, 0.5], [0, 1]]);
  });

  it('encode un WAV 16 bits entrelacé', () => {
    const bytes = encodeWav(sound(1, -1));
    const view = new DataView(bytes.buffer);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(bytes.subarray(8, 12))).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint32(40, true)).toBe(8);
    expect([0, 1, 2, 3].map((index) => view.getInt16(44 + index * 2, true))).toEqual([32767, -32768, -32768, 32767]);
    expect(wavRate(bytes.buffer as ArrayBuffer)).toBe(8000);
    expect(wavRate(new TextEncoder().encode('OggS et la suite du fichier…').buffer as ArrayBuffer)).toBeNull();
  });
});
