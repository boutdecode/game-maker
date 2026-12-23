/** Opérations de l'éditeur de sons, sur des canaux en flottants (testées hors navigateur). */

export interface Sound {
  sampleRate: number;
  /** Un tableau par canal, valeurs entre -1 et 1. */
  channels: Float32Array[];
}

/** Bornes d'une sélection, en échantillons [début, fin[. */
export type Span = [number, number];

export const length = (sound: Sound) => sound.channels[0]?.length ?? 0;

const clampSpan = (sound: Sound, [start, end]: Span): Span => {
  const total = length(sound);
  const a = Math.max(0, Math.min(total, Math.round(Math.min(start, end))));
  const b = Math.max(0, Math.min(total, Math.round(Math.max(start, end))));
  return [a, b];
};

/** Garde seulement la sélection. */
export function trim(sound: Sound, span: Span): Sound {
  const [start, end] = clampSpan(sound, span);
  return { sampleRate: sound.sampleRate, channels: sound.channels.map((channel) => channel.slice(start, end)) };
}

/** Retire la sélection. */
export function cut(sound: Sound, span: Span): Sound {
  const [start, end] = clampSpan(sound, span);
  return {
    sampleRate: sound.sampleRate,
    channels: sound.channels.map((channel) => {
      const result = new Float32Array(channel.length - (end - start));
      result.set(channel.subarray(0, start));
      result.set(channel.subarray(end), start);
      return result;
    }),
  };
}

/** Fondu linéaire sur la sélection : d'entrée (0 → 1) ou de sortie (1 → 0). */
export function fade(sound: Sound, span: Span, direction: 'in' | 'out'): Sound {
  const [start, end] = clampSpan(sound, span);
  const size = Math.max(1, end - start);
  return {
    sampleRate: sound.sampleRate,
    channels: sound.channels.map((channel) => {
      const result = channel.slice();
      for (let index = start; index < end; index += 1) {
        const progress = (index - start) / size;
        result[index] = channel[index]! * (direction === 'in' ? progress : 1 - progress);
      }
      return result;
    }),
  };
}

/** Gain en décibels sur la sélection, écrêté à [-1, 1]. */
export function gain(sound: Sound, span: Span, decibels: number): Sound {
  const [start, end] = clampSpan(sound, span);
  const factor = 10 ** (decibels / 20);
  return {
    sampleRate: sound.sampleRate,
    channels: sound.channels.map((channel) => {
      const result = channel.slice();
      for (let index = start; index < end; index += 1) result[index] = Math.max(-1, Math.min(1, channel[index]! * factor));
      return result;
    }),
  };
}

export function peak(sound: Sound, span: Span = [0, length(sound)]): number {
  const [start, end] = clampSpan(sound, span);
  let max = 0;
  for (const channel of sound.channels) for (let index = start; index < end; index += 1) max = Math.max(max, Math.abs(channel[index]!));
  return max;
}

/** Amène le pic de la sélection à `target` (0,98 par défaut, soit environ -0,2 dB). */
export function normalize(sound: Sound, span: Span, target = 0.98): Sound {
  const max = peak(sound, span);
  if (max === 0) return sound;
  return gain(sound, span, 20 * Math.log10(target / max));
}

/** WAV PCM 16 bits, entrelacé. */
export function encodeWav(sound: Sound): Uint8Array {
  const frames = length(sound);
  const count = sound.channels.length;
  const dataSize = frames * count * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => { for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index)); };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, sound.sampleRate, true);
  view.setUint32(28, sound.sampleRate * count * 2, true);
  view.setUint16(32, count * 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (const channel of sound.channels) {
      const value = Math.max(-1, Math.min(1, channel[frame]!));
      view.setInt16(offset, value < 0 ? Math.round(value * 0x8000) : Math.round(value * 0x7fff), true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

/** Min et max de chaque colonne de la forme d'onde (premier canal). */
export function waveform(sound: Sound, columns: number): [number, number][] {
  const channel = sound.channels[0];
  if (!channel || !columns) return [];
  const step = channel.length / columns;
  return Array.from({ length: columns }, (_, column) => {
    let min = 0;
    let max = 0;
    const end = Math.min(channel.length, Math.floor((column + 1) * step));
    for (let index = Math.floor(column * step); index < end; index += 1) {
      min = Math.min(min, channel[index]!);
      max = Math.max(max, channel[index]!);
    }
    return [min, max];
  });
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/** Fréquence d'un WAV, lue dans son en-tête « fmt » ; null pour un autre format. */
export function wavRate(bytes: ArrayBuffer): number | null {
  const view = new DataView(bytes);
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(bytes, offset, 4));
  if (bytes.byteLength < 28 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  for (let offset = 12; offset + 8 <= bytes.byteLength; offset += 8 + view.getUint32(offset + 4, true) + (view.getUint32(offset + 4, true) % 2)) {
    if (tag(offset) === 'fmt ' && offset + 16 <= bytes.byteLength) return view.getUint32(offset + 12, true);
  }
  return null;
}
