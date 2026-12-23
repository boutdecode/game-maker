/** Opérations de l'éditeur de pixels, sur des images RGBA en mémoire (testées hors navigateur). */

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, 4 octets par pixel, ligne après ligne. */
  data: Uint8ClampedArray;
}

export type Rgba = [number, number, number, number];

export interface Rect { x: number; y: number; width: number; height: number }

export const blank = (width: number, height: number): Pixels => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });

export const clone = (image: Pixels): Pixels => ({ width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) });

export const inside = (image: Pixels, x: number, y: number) => x >= 0 && y >= 0 && x < image.width && y < image.height;

export function getPixel(image: Pixels, x: number, y: number): Rgba {
  const index = (y * image.width + x) * 4;
  return [image.data[index]!, image.data[index + 1]!, image.data[index + 2]!, image.data[index + 3]!];
}

export function setPixel(image: Pixels, x: number, y: number, color: Rgba): void {
  if (!inside(image, x, y)) return;
  image.data.set(color, (y * image.width + x) * 4);
}

const same = (a: Rgba, b: Rgba) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

/** Trait de pinceau d'un point à l'autre (Bresenham), pour ne pas laisser de trous au tracé rapide. */
export function line(image: Pixels, from: [number, number], to: [number, number], color: Rgba): void {
  let [x0, y0] = from;
  const [x1, y1] = to;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  for (;;) {
    setPixel(image, x0, y0, color);
    if (x0 === x1 && y0 === y1) return;
    const double = 2 * error;
    if (double >= dy) { error += dy; x0 += sx; }
    if (double <= dx) { error += dx; y0 += sy; }
  }
}

/** Remplit la zone de même couleur (4-voisins), bornée par la sélection s'il y en a une. */
export function floodFill(image: Pixels, x: number, y: number, color: Rgba, bounds?: Rect): void {
  if (!inside(image, x, y) || (bounds && !inRect(bounds, x, y))) return;
  const target = getPixel(image, x, y);
  if (same(target, color)) return;
  const stack: [number, number][] = [[x, y]];
  while (stack.length) {
    const [px, py] = stack.pop()!;
    if (!inside(image, px, py) || (bounds && !inRect(bounds, px, py)) || !same(getPixel(image, px, py), target)) continue;
    setPixel(image, px, py, color);
    stack.push([px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]);
  }
}

export const inRect = (rect: Rect, x: number, y: number) => x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;

/** Rectangle normalisé entre deux coins inclus, rogné à l'image. */
export function rectBetween(image: Pixels, a: [number, number], b: [number, number]): Rect {
  const x = Math.max(0, Math.min(a[0], b[0]));
  const y = Math.max(0, Math.min(a[1], b[1]));
  const right = Math.min(image.width - 1, Math.max(a[0], b[0]));
  const bottom = Math.min(image.height - 1, Math.max(a[1], b[1]));
  return { x, y, width: right - x + 1, height: bottom - y + 1 };
}

export function fillRect(image: Pixels, rect: Rect, color: Rgba): void {
  for (let y = rect.y; y < rect.y + rect.height; y += 1) for (let x = rect.x; x < rect.x + rect.width; x += 1) setPixel(image, x, y, color);
}

export function crop(image: Pixels, rect: Rect): Pixels {
  const result = blank(rect.width, rect.height);
  for (let y = 0; y < rect.height; y += 1) for (let x = 0; x < rect.width; x += 1) setPixel(result, x, y, getPixel(image, rect.x + x, rect.y + y));
  return result;
}

export function flip(image: Pixels, axis: 'horizontal' | 'vertical'): Pixels {
  const result = blank(image.width, image.height);
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const [sx, sy] = axis === 'horizontal' ? [image.width - 1 - x, y] : [x, image.height - 1 - y];
      setPixel(result, x, y, getPixel(image, sx, sy));
    }
  }
  return result;
}

/** Quart de tour dans le sens des aiguilles d'une montre. */
export function rotate90(image: Pixels): Pixels {
  const result = blank(image.height, image.width);
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) setPixel(result, image.height - 1 - y, x, getPixel(image, x, y));
  return result;
}

/** Redimensionne au plus proche voisin : les pixels restent nets. */
export function resizeNearest(image: Pixels, width: number, height: number): Pixels {
  const result = blank(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      setPixel(result, x, y, getPixel(image, Math.floor((x * image.width) / width), Math.floor((y * image.height) / height)));
    }
  }
  return result;
}

export const toHex = ([r, g, b]: Rgba | [number, number, number]) => `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')}`;

export function fromHex(hex: string, alpha = 255): Rgba {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw new Error(`Couleur invalide : ${hex}`);
  const value = parseInt(match[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, alpha];
}

/** Couleurs opaques de l'image, des plus fréquentes aux plus rares. */
export function palette(image: Pixels, limit = 32): string[] {
  const counts = new Map<string, number>();
  for (let index = 0; index < image.data.length; index += 4) {
    if (image.data[index + 3]! < 128) continue;
    const hex = toHex([image.data[index]!, image.data[index + 1]!, image.data[index + 2]!]);
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([hex]) => hex);
}

/** Ramène chaque pixel opaque à la couleur la plus proche de la palette ; la transparence est gardée. */
export function quantize(image: Pixels, colors: string[]): Pixels {
  if (!colors.length) return clone(image);
  const swatches = colors.map((hex) => fromHex(hex));
  const result = clone(image);
  const cache = new Map<number, Rgba>();
  for (let index = 0; index < result.data.length; index += 4) {
    if (result.data[index + 3] === 0) continue;
    const key = (result.data[index]! << 16) | (result.data[index + 1]! << 8) | result.data[index + 2]!;
    let best = cache.get(key);
    if (!best) {
      let distance = Infinity;
      for (const swatch of swatches) {
        const d = (swatch[0] - result.data[index]!) ** 2 + (swatch[1] - result.data[index + 1]!) ** 2 + (swatch[2] - result.data[index + 2]!) ** 2;
        if (d < distance) { distance = d; best = swatch; }
      }
      cache.set(key, best!);
    }
    result.data.set(best!.slice(0, 3), index);
  }
  return result;
}
