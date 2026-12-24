import type { LevelPlan } from '../../../core/levelPlan';
import { frame } from './PlanDrawing';

const SIDE = 1600;

/** Le dessin entier, sans les outils d'édition ni le zoom, en PNG base64. */
export async function exportPng(svg: SVGSVGElement, plan: LevelPlan): Promise<string> {
  const box = frame(plan);
  const scale = SIDE / Math.max(box.width, box.height);
  const [width, height] = [Math.max(1, Math.round(box.width * scale)), Math.max(1, Math.round(box.height * scale))];
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.querySelector('[data-ui]')?.remove();
  copy.removeAttribute('style');
  copy.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png').split(',')[1]!;
}
