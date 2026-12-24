/**
 * Plans de niveaux dessinés par l'utilisateur, dans docs/niveaux/ : le .plan.json de l'éditeur, le .md que lisent
 * les agents (en repère Godot) et le .png du dessin. Sans import Node : l'interface le charge aussi.
 */
import type { GameKind } from './project/registry';

export const PLANS_DIR = 'docs/niveaux';
export const MAX_ELEMENTS = 500;
const MAX_POINTS = 200;
const MAX_SIZE = 100_000;

export type PlanView = 'top' | 'side';
export type PlanUnit = 'm' | 'px';
export type PlanShape = 'rect' | 'line' | 'polygon' | 'point';
export type Point = [number, number];

export interface PlanElement {
  id: string;
  /** Clé de la palette (`KINDS`). */
  type: string;
  shape: PlanShape;
  /** En unités du plan, origine en haut à gauche : deux coins pour un rectangle, un point pour un objet. */
  points: Point[];
  /** Largeur d'une ligne (route, mur…). */
  width?: number;
  /** Degrés, sens horaire à l'écran, autour du centre (rectangles et objets). */
  rotation?: number;
  label: string;
  note: string;
}

export interface LevelPlan {
  name: string;
  view: PlanView;
  unit: PlanUnit;
  width: number;
  height: number;
  /** Pas de la grille et de l'aimantation. */
  step: number;
  notes: string;
  elements: PlanElement[];
}

export interface ElementKind {
  type: string;
  label: string;
  shape: PlanShape;
  color: string;
  /** Largeur par défaut d'une ligne, en mètres (×32 en pixels). */
  width?: number;
  /** L'orientation compte : une façade ou un regard, vers le bas à 0°. */
  front?: boolean;
}

const kind = (type: string, label: string, shape: PlanShape, color: string, extra: Partial<ElementKind> = {}): ElementKind => ({ type, label, shape, color, ...extra });

const SPAWN = kind('spawn', 'Départ', 'point', '#4ade80', { front: true });
const GOAL = kind('goal', 'Arrivée', 'point', '#facc15');
const ENEMY = kind('enemy', 'Ennemi', 'point', '#f87171', { front: true });
const PROP = kind('prop', 'Objet', 'point', '#c084fc', { front: true });
const ZONE = kind('zone', 'Zone', 'rect', '#38bdf8');

export const KINDS: Record<PlanView, ElementKind[]> = {
  top: [
    kind('road', 'Route', 'line', '#6b7280', { width: 6 }),
    kind('path', 'Chemin', 'line', '#b08968', { width: 2 }),
    kind('wall', 'Mur', 'line', '#d1d5db', { width: 0.5 }),
    kind('house', 'Maison', 'rect', '#f59e0b', { front: true }),
    kind('shop', 'Magasin', 'rect', '#ec4899', { front: true }),
    kind('building', 'Bâtiment', 'rect', '#94a3b8', { front: true }),
    kind('grass', 'Herbe', 'polygon', '#3f9b56'),
    kind('water', 'Eau', 'polygon', '#3b82f6'),
    kind('tree', 'Arbre', 'point', '#16a34a'),
    PROP, SPAWN, GOAL, ENEMY, ZONE,
  ],
  side: [
    kind('ground', 'Sol', 'rect', '#a16207'),
    kind('platform', 'Plateforme', 'rect', '#94a3b8'),
    kind('slope', 'Pente', 'polygon', '#b08968'),
    kind('wall', 'Mur', 'line', '#d1d5db', { width: 0.5 }),
    kind('hazard', 'Danger', 'rect', '#ef4444'),
    kind('ladder', 'Échelle', 'line', '#d97706', { width: 1 }),
    SPAWN, GOAL, ENEMY, PROP, ZONE,
  ],
};

/** La sorte d'un élément, y compris d'une autre vue (plan dont la vue a changé). */
export function kindOfElement(element: Pick<PlanElement, 'type'>, view: PlanView): ElementKind {
  const other = view === 'top' ? 'side' : 'top';
  return KINDS[view].find((item) => item.type === element.type) ?? KINDS[other].find((item) => item.type === element.type) ?? PROP;
}

/** Nom de fichier d'un plan ; vide si le nom n'a ni lettre ni chiffre. */
export const planSlug = (name: string) =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');

export const planFiles = (slug: string) => ({
  json: `${PLANS_DIR}/${slug}.plan.json`,
  md: `${PLANS_DIR}/${slug}.md`,
  png: `${PLANS_DIR}/${slug}.png`,
});

export function emptyPlan(name: string, game: GameKind, view: PlanView): LevelPlan {
  const size = game === '3d' ? { unit: 'm' as const, width: 60, height: view === 'top' ? 60 : 30, step: 1 } : { unit: 'px' as const, width: 1920, height: 1080, step: 32 };
  return { name: name.trim(), view, ...size, notes: '', elements: [] };
}

const round = (value: number) => Math.round(value * 100) / 100 || 0;

/** Plan vérifié ; en lecture (`strict` faux) l'invalide est écarté, à l'enregistrement il est refusé. */
export function checkPlan(value: unknown, strict = true): LevelPlan {
  const input = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof LevelPlan, unknown>>;
  const fail = (message: string) => { if (strict) throw new Error(message); };
  const text = (item: unknown, max: number) => (typeof item === 'string' ? item.slice(0, max) : '');
  const size = (item: unknown, fallback: number, label: string) => {
    if (typeof item === 'number' && item > 0 && item <= MAX_SIZE) return round(item) || fallback;
    fail(`${label} invalide.`);
    return fallback;
  };
  const name = text(input.name, 60).trim();
  if (!planSlug(name)) fail('Nom de plan invalide.');
  const unit: PlanUnit = input.unit === 'px' ? 'px' : 'm';
  const list = Array.isArray(input.elements) ? input.elements : [];
  if (list.length > MAX_ELEMENTS) fail(`${MAX_ELEMENTS} éléments au plus.`);
  const ids = new Set<string>();
  const elements = list.slice(0, MAX_ELEMENTS).flatMap((raw, index): PlanElement[] => {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof PlanElement, unknown>>;
    const shape = (['rect', 'line', 'polygon', 'point'] as const).find((candidate) => candidate === item.shape);
    const points = (Array.isArray(item.points) ? item.points : []).filter((point): point is Point =>
      Array.isArray(point) && point.length === 2 && point.every((n) => typeof n === 'number' && Math.abs(n) <= MAX_SIZE));
    const count = points.length;
    const complete = shape === 'point' ? count === 1 : shape === 'rect' ? count === 2 : count >= (shape === 'line' ? 2 : 3) && count <= MAX_POINTS;
    if (!shape || !complete) {
      fail(`Élément ${index + 1} invalide.`);
      return [];
    }
    let id = text(item.id, 20) || `e${index}`;
    while (ids.has(id)) id += '_';
    ids.add(id);
    const element: PlanElement = {
      id, type: text(item.type, 20), shape,
      points: points.map(([x, y]) => [round(x), round(y)]),
      label: text(item.label, 60), note: text(item.note, 500),
    };
    if (typeof item.width === 'number' && item.width > 0 && item.width <= MAX_SIZE) element.width = round(item.width);
    if (typeof item.rotation === 'number' && Number.isFinite(item.rotation)) {
      const rotation = round(((item.rotation % 360) + 360) % 360);
      if (rotation) element.rotation = rotation;
    }
    return [element];
  });
  return {
    name,
    view: input.view === 'side' ? 'side' : 'top',
    unit,
    width: size(input.width, unit === 'm' ? 60 : 1920, 'Largeur'),
    height: size(input.height, unit === 'm' ? 60 : 1080, 'Hauteur'),
    step: size(input.step, unit === 'm' ? 1 : 32, 'Pas'),
    notes: text(input.notes, 4000),
    elements,
  };
}

/** Un point du plan dans le repère Godot du niveau : [x, y] en 2D, [X, Y, Z] en 3D. */
export function toGodot(plan: LevelPlan, game: GameKind, [x, y]: Point): number[] {
  if (game === '2d') return [round(x), round(y)];
  return plan.view === 'top' ? [round(x - plan.width / 2), 0, round(y - plan.height / 2)] : [round(x), round(plan.height - y), 0];
}

/** Direction, en repère Godot, de la façade d'un élément orienté. */
function facing(plan: LevelPlan, game: GameKind, rotation: number): number[] {
  const angle = (rotation * Math.PI) / 180;
  const [x, y] = [round(-Math.sin(angle)), round(Math.cos(angle))];
  if (game === '2d') return [x, y];
  return plan.view === 'top' ? [x, 0, y] : [x, round(-y), 0];
}

/** Nom de chaque élément : son libellé, sinon sa sorte numérotée. */
export function elementNames(plan: LevelPlan): Map<string, string> {
  const counts = new Map<string, number>();
  const used = new Set<string>();
  return new Map(plan.elements.map((element) => {
    const { label } = kindOfElement(element, plan.view);
    const count = (counts.get(label) ?? 0) + 1;
    counts.set(label, count);
    const base = element.label.trim() || `${label} ${count}`;
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base} ${n}`;
    used.add(name);
    return [element.id, name];
  }));
}

const vector = (values: number[]) => `(${values.join(', ')})`;
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Le plan tel que les agents le lisent. */
export function planBrief(plan: LevelPlan, game: GameKind): string {
  const { unit } = plan;
  const top = plan.view === 'top';
  const frame = game === '2d'
    ? 'Godot 2D : positions (x, y) en pixels, origine en haut à gauche, y vers le bas.'
    : top
      ? 'Godot 3D, vue de dessus : positions (X, Y, Z) en mètres, origine au centre du plan au sol ; le haut du dessin est vers −Z, la droite vers +X.'
      : 'Godot 3D, vue de côté : positions (X, Y, Z) en mètres, origine en bas à gauche du plan ; Y vers le haut, Z = 0.';
  const axes = game === '2d' ? 'largeur × hauteur' : top ? 'X × Z' : 'X × Y';
  const names = elementNames(plan);
  const position = (point: Point) => vector(toGodot(plan, game, point));

  const elements = plan.elements.map((element, index) => {
    const found = kindOfElement(element, plan.view);
    const [first, second] = element.points as [Point, Point | undefined];
    let geometry: string;
    if (element.shape === 'rect') {
      const center: Point = [(first[0] + second![0]) / 2, (first[1] + second![1]) / 2];
      geometry = `rectangle : centre ${position(center)} ; taille ${round(Math.abs(second![0] - first[0]))} × ${round(Math.abs(second![1] - first[1]))} ${unit} (${axes})`;
    } else if (element.shape === 'point') {
      geometry = `position ${position(first)}`;
    } else {
      const points = element.points.map(position).join(' → ');
      geometry = element.shape === 'line' ? `ligne de largeur ${element.width ?? plan.step} ${unit} : ${points}` : `polygone : ${points}`;
    }
    const rotated = element.rotation ?? 0;
    if (found.front) geometry += ` ; façade vers ${vector(facing(plan, game, rotated))}`;
    if (rotated) geometry += ` ; tourné de ${rotated}° dans le sens horaire sur le dessin`;
    const note = oneLine(element.note);
    return `${index + 1}. **${oneLine(names.get(element.id)!)}** (${found.label.toLowerCase()}) — ${geometry}${note ? `\n   Note : ${note}` : ''}`;
  });

  return [
    `# Plan « ${oneLine(plan.name)} »`,
    `Vue de ${top ? 'dessus' : 'côté'}, ${plan.width} × ${plan.height} ${unit}. ${frame}`,
    `Dessin : ${planFiles(planSlug(plan.name)).png} (ses graduations sont en unités du plan, origine en haut à gauche ; les positions ci-dessous sont déjà converties).`,
    ...(plan.notes.trim() ? [`## Consignes\n\n${plan.notes.trim()}`] : []),
    `## Éléments\n\n${elements.join('\n') || 'Aucun élément.'}`,
  ].join('\n\n') + '\n';
}

/** Qui construit le niveau : le level designer directement, ou le chef de projet et son équipe. */
export type Builder = 'level' | 'director';

/** Demande envoyée à l'agent pour construire un plan enregistré. */
export function buildRequest(plan: LevelPlan, builder: Builder): string {
  const slug = planSlug(plan.name);
  const files = planFiles(slug);
  return [
    `Construis le niveau « ${oneLine(plan.name)} » en suivant le plan que j'ai dessiné.`,
    `Lis le plan en entier : ${files.md}, et regarde le dessin : @${files.png}`,
    `Scène attendue : scenes/levels/${slug}.tscn. Si elle existe déjà, mets-la à jour d'après le plan sans perdre ce qui n'y figure pas (scripts, réglages).`,
    'Respecte les positions, les dimensions, les orientations et les notes du plan ; nomme les nœuds d’après les noms des éléments. Réutilise les assets du projet et de la bibliothèque ; à défaut, des formes simples aux bonnes dimensions.',
    'Termine en comparant une capture du niveau au dessin, et signale les écarts.',
    ...(builder === 'director'
      ? ['Fais créer les assets qui manquent avant la construction du niveau. Les rôles ne voient pas cette conversation : donne-leur les chemins du plan et du dessin.']
      : []),
  ].join('\n\n');
}
