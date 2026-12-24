/** Géométrie de l'éditeur de plans : fonctions pures, en unités du plan. */
import type { PlanElement, Point } from '../../../core/levelPlan';

export const snap = (value: number, step: number) => (step > 0 ? Math.round(value / step) * step : value);
export const snapPoint = ([x, y]: Point, step: number): Point => [snap(x, step), snap(y, step)];

export function rotate([x, y]: Point, [cx, cy]: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
}

/** Centre de la boîte englobante. */
export function center(points: Point[]): Point {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/** Déplace l'élément ; avec un pas, son premier point tombe sur la grille. */
export function moveElement(element: PlanElement, [dx, dy]: Point, step = 0): PlanElement {
  const [x, y] = element.points[0]!;
  const offset: Point = [snap(x + dx, step) - x, snap(y + dy, step) - y];
  return { ...element, points: element.points.map(([px, py]) => [px + offset[0], py + offset[1]]) };
}

/** Poignées : les quatre coins d'un rectangle (tournés), sinon les sommets. */
export function handles(element: PlanElement): Point[] {
  if (element.shape !== 'rect') return element.points;
  const [[x1, y1], [x2, y2]] = element.points as [Point, Point];
  const middle = center(element.points);
  return ([[x1, y1], [x2, y1], [x2, y2], [x1, y2]] as Point[]).map((corner) => rotate(corner, middle, element.rotation ?? 0));
}

/** Tire la poignée `index` jusqu'à `target` ; d'un rectangle, le coin opposé ne bouge pas. */
export function dragHandle(element: PlanElement, index: number, target: Point): PlanElement {
  if (element.shape !== 'rect') return { ...element, points: element.points.map((point, i) => (i === index ? target : point)) };
  const rotation = element.rotation ?? 0;
  const fixed = handles(element)[(index + 2) % 4]!;
  const middle: Point = [(fixed[0] + target[0]) / 2, (fixed[1] + target[1]) / 2];
  const a = rotate(fixed, middle, -rotation);
  const b = rotate(target, middle, -rotation);
  return {
    ...element,
    points: [[Math.min(a[0], b[0]), Math.min(a[1], b[1])], [Math.max(a[0], b[0]), Math.max(a[1], b[1])]],
  };
}
