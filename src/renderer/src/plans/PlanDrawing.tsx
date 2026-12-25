/** Le dessin d'un plan en SVG. Attributs en ligne : le même dessin est exporté en PNG, sans feuille de style. */
import { elementNames, kindOfElement, type LevelPlan, type PlanElement, type Point } from '../../../core/levelPlan';
import { center } from './geometry';

/** Taille du texte, en unités du plan : indépendante du zoom pour que l'export soit identique. */
export const fontSize = (plan: LevelPlan) => Math.max(plan.width, plan.height) / 70;

/** Cadre du dessin complet, graduations comprises. */
export function frame(plan: LevelPlan) {
  const margin = fontSize(plan) * 3.5;
  return { x: -margin, y: -margin, width: plan.width + 2 * margin, height: plan.height + 2 * margin };
}

const points = (list: Point[]) => list.map((point) => point.join(',')).join(' ');

export function Element({ plan, element }: { plan: LevelPlan; element: PlanElement }) {
  const found = kindOfElement(element, plan.view);
  const size = fontSize(plan);
  const middle = center(element.points);
  const [first, second] = element.points as [Point, Point | undefined];
  const turn = element.rotation ? `rotate(${element.rotation} ${middle[0]} ${middle[1]})` : undefined;
  const front = (from: number, to: number) => (
    <line x1={middle[0]} y1={from} x2={middle[0]} y2={to} stroke="#ffffff" strokeWidth={size / 5} />
  );
  let shape;
  if (element.shape === 'rect') {
    const [width, height] = [Math.abs(second![0] - first[0]), Math.abs(second![1] - first[1])];
    const bottom = middle[1] + height / 2;
    shape = (
      <g transform={turn}>
        <rect x={middle[0] - width / 2} y={middle[1] - height / 2} width={width} height={height} fill={found.color}
          fillOpacity={element.type === 'zone' ? 0.15 : 0.55} stroke={found.color} strokeWidth={size / 6}
          strokeDasharray={element.type === 'zone' ? `${size / 2} ${size / 3}` : undefined} />
        {found.front && front(bottom - Math.min(size, height / 3), bottom)}
      </g>
    );
  } else if (element.shape === 'point') {
    const radius = size * 0.7;
    shape = (
      <g transform={turn}>
        <circle cx={first[0]} cy={first[1]} r={radius} fill={found.color} stroke="#16181d" strokeWidth={size / 6} />
        {found.front && front(first[1] + radius * 0.4, first[1] + radius * 1.5)}
      </g>
    );
  } else if (element.shape === 'polygon') {
    shape = <polygon points={points(element.points)} fill={found.color} fillOpacity={0.45} stroke={found.color} strokeWidth={size / 6} />;
  } else {
    const width = element.width ?? plan.step;
    shape = (
      <g fill="none" strokeLinejoin="round">
        <polyline points={points(element.points)} stroke={found.color} strokeOpacity={0.8} strokeWidth={width} />
        <polyline points={points(element.points)} stroke="#16181d" strokeWidth={size / 8} strokeDasharray={`${size / 2} ${size / 3}`} />
      </g>
    );
  }
  return <g data-element={element.id}>{shape}</g>;
}

/** Libellés dessinés par-dessus toutes les formes, pour qu'aucune ne les cache. */
function Label({ plan, element, name }: { plan: LevelPlan; element: PlanElement; name: string }) {
  const size = fontSize(plan);
  const [first, second] = element.points as [Point, Point | undefined];
  // Au quart du premier segment d'une ligne : son milieu est souvent un croisement.
  const at: Point = element.shape === 'line' ? [first[0] + (second![0] - first[0]) / 4, first[1] + (second![1] - first[1]) / 4]
    : element.shape === 'point' ? [first[0], first[1] - size * 1.4] : center(element.points);
  return (
    <text data-element={element.id} x={at[0]} y={at[1]} fontSize={size} textAnchor="middle" dominantBaseline="middle" fill="#ffffff"
      stroke="#16181d" strokeWidth={size / 4} paintOrder="stroke">{name}</text>
  );
}

/** Les surfaces sous les lignes, les bâtiments puis les objets par-dessus. */
const LAYERS: PlanElement['shape'][] = ['polygon', 'line', 'rect', 'point'];

/** Fond, grille graduée, éléments, échelle et orientation. */
export function PlanDrawing({ plan }: { plan: LevelPlan }) {
  const size = fontSize(plan);
  const names = elementNames(plan);
  const box = frame(plan);
  // Une ligne sur dix est graduée ; au-delà de 200 lignes la grille est éclaircie.
  const every = plan.step * Math.max(1, Math.ceil(Math.max(plan.width, plan.height) / plan.step / 200));
  const ticks = (length: number) => Array.from({ length: Math.floor(length / every) + 1 }, (_, i) => i * every);
  const labelled = Math.max(1, Math.ceil((size * 4) / every));
  const scale = every * labelled;
  return (
    <g fontFamily="system-ui, sans-serif">
      <rect x={box.x} y={box.y} width={box.width} height={box.height} fill="#16181d" />
      <rect x={0} y={0} width={plan.width} height={plan.height} fill="#1e2128" />
      <g stroke="#2d313b" strokeWidth={size / 12}>
        {ticks(plan.width).map((x, i) => <line key={`x${x}`} x1={x} y1={0} x2={x} y2={plan.height} stroke={i % labelled ? undefined : '#454b59'} />)}
        {ticks(plan.height).map((y, i) => <line key={`y${y}`} x1={0} y1={y} x2={plan.width} y2={y} stroke={i % labelled ? undefined : '#454b59'} />)}
      </g>
      <g fill="#8b93a3" fontSize={size * 0.8}>
        {ticks(plan.width).map((x, i) => (i % labelled ? null : <text key={x} x={x} y={-size / 2} textAnchor="middle">{Math.round(x * 100) / 100}</text>))}
        {ticks(plan.height).map((y, i) => (i % labelled ? null : <text key={y} x={-size / 2} y={y} textAnchor="end" dominantBaseline="middle">{Math.round(y * 100) / 100}</text>))}
      </g>
      {LAYERS.flatMap((shape) => plan.elements.filter((element) => element.shape === shape))
        .map((element) => <Element key={element.id} plan={plan} element={element} />)}
      {plan.elements.map((element) => <Label key={element.id} plan={plan} element={element} name={names.get(element.id)!} />)}
      <g stroke="#e4e6eb" strokeWidth={size / 8}>
        <line x1={0} y1={plan.height + size} x2={scale} y2={plan.height + size} />
      </g>
      <text x={0} y={plan.height + size * 2.3} fontSize={size} fill="#e4e6eb">
        {Math.round(scale * 100) / 100} {plan.unit} · vue de {plan.view === 'top' ? 'dessus, haut = nord' : 'côté'}
      </text>
    </g>
  );
}
