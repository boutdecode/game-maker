import { useEffect, useRef, useState, type RefObject } from 'react';
import { kindOfElement, MAX_ELEMENTS, type ElementKind, type LevelPlan, type PlanElement, type Point } from '../../../core/levelPlan';
import { dragHandle, handles, moveElement, snapPoint } from './geometry';
import { Element, fontSize, frame, PlanDrawing } from './PlanDrawing';

interface Props {
  plan: LevelPlan;
  svg: RefObject<SVGSVGElement | null>;
  /** Sorte à dessiner ; null : sélectionner et déplacer. */
  tool: ElementKind | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Modification terminée, à inscrire dans l'historique. */
  onChange: (plan: LevelPlan) => void;
}

type Gesture =
  | { type: 'pan'; client: Point; box: Box }
  | { type: 'move'; from: Point; element: PlanElement }
  | { type: 'handle'; index: number; element: PlanElement }
  | { type: 'rect'; from: Point };

type Box = ReturnType<typeof frame>;

export const newId = () => `e${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** Surface de dessin : zoom à la molette, déplacement en tirant le fond. */
export function PlanCanvas({ plan, svg, tool, selected, onSelect, onChange }: Props) {
  const [box, setBox] = useState(() => frame(plan));
  /** Élément en cours de tracé ou de déplacement, affiché sans toucher à l'historique. */
  const [preview, setPreview] = useState<PlanElement | null>(null);
  /** Sommets posés d'une ligne ou d'un polygone, et position du pointeur. */
  const [draft, setDraft] = useState<Point[]>([]);
  const [pointer, setPointer] = useState<Point | null>(null);
  const gesture = useRef<Gesture | null>(null);

  useEffect(() => setBox(frame(plan)), [plan.name, plan.width, plan.height]);
  useEffect(() => { setDraft([]); setPreview(null); gesture.current = null; }, [tool, plan.name]);

  const locate = (event: { clientX: number; clientY: number }): Point => {
    const matrix = svg.current!.getScreenCTM()!.inverse();
    const at = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return [at.x, at.y];
  };
  const snapped = (event: React.PointerEvent | React.MouseEvent): Point => {
    const at = locate(event);
    return event.altKey ? [Math.round(at[0] * 100) / 100, Math.round(at[1] * 100) / 100] : snapPoint(at, plan.step);
  };

  const create = (found: ElementKind, points: Point[]) => {
    if (plan.elements.length >= MAX_ELEMENTS) return;
    const element: PlanElement = { id: newId(), type: found.type, shape: found.shape, points, label: '', note: '' };
    if (found.width) element.width = found.width * (plan.unit === 'px' ? 32 : 1);
    onChange({ ...plan, elements: [...plan.elements, element] });
    onSelect(element.id);
  };

  const finish = () => {
    if (!tool || (tool.shape !== 'line' && tool.shape !== 'polygon')) return;
    // Un double-clic pose deux fois le dernier point.
    const points = draft.filter((point, i) => i === 0 || point[0] !== draft[i - 1]![0] || point[1] !== draft[i - 1]![1]);
    if (points.length >= (tool.shape === 'line' ? 2 : 3)) create(tool, points);
    setDraft([]);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!draft.length || (event.target as HTMLElement).closest('input, textarea, select')) return;
      if (event.key === 'Enter') { event.preventDefault(); finish(); }
      if (event.key === 'Escape') setDraft([]);
      if (event.key === 'Backspace') { event.preventDefault(); setDraft((current) => current.slice(0, -1)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const down = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    const target = event.target as Element;
    const handle = target.getAttribute('data-handle');
    const id = target.closest('[data-element]')?.getAttribute('data-element');
    const element = plan.elements.find((item) => item.id === (handle === null ? id : selected));
    if (event.button === 1 || (!tool && handle === null && !element)) {
      if (event.button === 0) onSelect(null);
      gesture.current = { type: 'pan', client: [event.clientX, event.clientY], box };
    } else if (!tool && handle !== null && element) {
      gesture.current = { type: 'handle', index: Number(handle), element };
    } else if (!tool && element) {
      onSelect(element.id);
      gesture.current = { type: 'move', from: locate(event), element };
    } else if (tool?.shape === 'rect') {
      gesture.current = { type: 'rect', from: snapped(event) };
    } else if (tool?.shape === 'point') {
      create(tool, [snapped(event)]);
      return;
    } else {
      setDraft((current) => [...current, snapped(event)].slice(0, 200));
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const move = (event: React.PointerEvent<SVGSVGElement>) => {
    const current = gesture.current;
    if (!current) {
      if (draft.length) setPointer(snapped(event));
      return;
    }
    if (current.type === 'pan') {
      const scale = svg.current!.getScreenCTM()!.a;
      setBox({ ...current.box, x: current.box.x - (event.clientX - current.client[0]) / scale, y: current.box.y - (event.clientY - current.client[1]) / scale });
    } else if (current.type === 'move') {
      const at = locate(event);
      setPreview(moveElement(current.element, [at[0] - current.from[0], at[1] - current.from[1]], event.altKey ? 0 : plan.step));
    } else if (current.type === 'handle') {
      setPreview(dragHandle(current.element, current.index, snapped(event)));
    } else if (tool) {
      const [x1, y1] = current.from;
      const [x2, y2] = snapped(event);
      setPreview({ id: 'draft', type: tool.type, shape: 'rect', points: [[Math.min(x1, x2), Math.min(y1, y2)], [Math.max(x1, x2), Math.max(y1, y2)]], label: '', note: '' });
    }
  };

  const up = () => {
    const current = gesture.current;
    gesture.current = null;
    setPreview(null);
    if (!current || !preview || current.type === 'pan') return;
    const [first, second] = preview.points;
    const flat = preview.shape === 'rect' && (first![0] === second![0] || first![1] === second![1]);
    if (flat) return;
    if (current.type === 'rect') {
      if (tool) create(tool, preview.points);
    } else if (JSON.stringify(preview) !== JSON.stringify(current.element)) {
      onChange({ ...plan, elements: plan.elements.map((element) => (element.id === preview.id ? preview : element)) });
    }
  };

  const zoom = (event: React.WheelEvent) => {
    const [x, y] = locate(event);
    const full = frame(plan).width;
    const factor = Math.min(Math.max(event.deltaY > 0 ? 1.15 : 1 / 1.15, full / 40 / box.width), (full * 3) / box.width);
    setBox({ x: x - (x - box.x) * factor, y: y - (y - box.y) * factor, width: box.width * factor, height: box.height * factor });
  };

  const shown = preview && preview.id !== 'draft'
    ? { ...plan, elements: plan.elements.map((element) => (element.id === preview.id ? preview : element)) }
    : plan;
  const active = tool ? undefined : shown.elements.find((element) => element.id === selected);
  const size = fontSize(plan) * Math.min(1, box.width / frame(plan).width);
  const line = draft.length && pointer ? [...draft, pointer] : draft;

  return (
    <div className="plan-canvas">
      <svg ref={svg} viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} style={{ cursor: tool ? 'crosshair' : 'default' }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={finish} onWheel={zoom}>
        <PlanDrawing plan={shown} />
        {/* Tout ce qui sert à éditer est retiré de l'export. */}
        <g data-ui="">
          {preview?.id === 'draft' && <Element plan={plan} element={preview} />}
          {line.length > 0 && tool && (
            <polyline points={line.map((point) => point.join(',')).join(' ')} fill="none" stroke={kindOfElement(tool, plan.view).color}
              strokeWidth={size / 3} pointerEvents="none" />
          )}
          {draft.map((point, i) => <circle key={i} cx={point[0]} cy={point[1]} r={size / 3} fill="#ffffff" />)}
          {active && handles(active).map((point, i) => (
            <circle key={i} data-handle={i} cx={point[0]} cy={point[1]} r={size / 2} fill="#5b8cff" stroke="#ffffff" strokeWidth={size / 8} style={{ cursor: 'grab' }} />
          ))}
        </g>
      </svg>
      <p className="muted">
        {tool && (tool.shape === 'line' || tool.shape === 'polygon') ? 'Cliquez chaque point ; Entrée ou double-clic termine, Échap abandonne.'
          : tool?.shape === 'rect' ? 'Glissez pour tracer le rectangle.' : tool ? 'Cliquez pour poser.' : 'Tirez un élément ou ses poignées ; le fond déplace la vue, la molette zoome.'}
        {' '}Alt : sans aimantation.
      </p>
    </div>
  );
}
