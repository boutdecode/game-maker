/** Lecture et écriture d'images dans le navigateur, pour les éditeurs du studio. */
import { assetUrl } from '../util';
import type { Pixels } from './pixels';

/** Par fetch : une image tirée d'un protocole personnalisé ne se relirait pas sur un canvas. */
export async function loadPixels(file: string, version: number | string = Date.now()): Promise<Pixels> {
  const response = await fetch(`${assetUrl('project', file)}?v=${version}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Lecture de ${file} impossible.`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return { width, height, data: new Uint8ClampedArray(data) };
}

export function toCanvas(image: Pixels, target: HTMLCanvasElement = document.createElement('canvas')): HTMLCanvasElement {
  target.width = image.width;
  target.height = image.height;
  target.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  return target;
}

/** PNG en base64, pour writeAsset. */
export const encodePng = (image: Pixels) => toCanvas(image).toDataURL('image/png').split(',')[1]!;
