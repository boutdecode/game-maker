import { useEffect, useRef, useState } from 'react';
import { buildRequest, checkPlan, emptyPlan, KINDS, kindOfElement, MAX_ELEMENTS, planFiles, PLANS_DIR, planSlug, type Builder, type LevelPlan, type PlanElement, type PlanView } from '../../../core/levelPlan';
import type { GameKind } from '../../../shared/api';
import { exportPng } from './exportPng';
import { center, moveElement } from './geometry';
import { newId, PlanCanvas } from './PlanCanvas';

interface Props {
  game: GameKind;
  paths: string[];
  /** Un agent travaille dans le projet. */
  locked: boolean;
  /** Envoie la demande de construction à l'agent choisi. */
  onBuild: (builder: Builder, request: string) => Promise<void>;
  /** Plan modifié et non enregistré : le mode ne se quitte pas sans confirmation. */
  onDirty: (dirty: boolean) => void;
  onError: (error: unknown) => void;
}

const MAX_HISTORY = 100;
const PLAN_FILE = new RegExp(`^${PLANS_DIR}/([^/]+)\\.plan\\.json$`);

interface History {
  plan: LevelPlan | null;
  past: LevelPlan[];
  future: LevelPlan[];
  /** Champ en cours de saisie : ses frappes ne font qu'une étape d'annulation. */
  key?: string;
}

const NONE: History = { plan: null, past: [], future: [] };

/** Saisie libre (vider, « 0. »…) ; seule une valeur valide est appliquée. */
function NumberField({ label, value, min, onChange }: { label: string; value: number; min: number; onChange: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label>{label}
      <input type="number" min={min} step="any" value={text ?? value} onBlur={() => setText(null)} onChange={(e) => {
        setText(e.target.value);
        const next = e.target.valueAsNumber;
        if (Number.isFinite(next) && next >= min && next <= 100_000) onChange(next);
      }} />
    </label>
  );
}

/** Espace plein écran des plans de niveaux : liste et palette, dessin, propriétés. */
export function PlanStudio({ game, paths, locked, onBuild, onDirty, onError }: Props) {
  const [history, setHistory] = useState<History>(NONE);
  const [saved, setSaved] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [toolType, setToolType] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [view, setView] = useState<PlanView>('top');
  const [busy, setBusy] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const { plan } = history;
  const dirty = plan !== null && JSON.stringify(plan) !== saved;
  const slugs = paths.flatMap((file) => PLAN_FILE.exec(file)?.[1] ?? []).sort();
  const slug = plan ? planSlug(plan.name) : null;
  const tool = (plan && KINDS[plan.view].find((item) => item.type === toolType)) || null;
  const element = plan?.elements.find((item) => item.id === selected);

  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const change = (next: LevelPlan, key?: string) => setHistory((current) => ({
    plan: next,
    past: key && key === current.key ? current.past : [...current.past, current.plan!].slice(-MAX_HISTORY),
    future: [],
    key,
  }));
  const undo = () => setHistory((current) => (current.past.length
    ? { plan: current.past.at(-1)!, past: current.past.slice(0, -1), future: [current.plan!, ...current.future] } : current));
  const redo = () => setHistory((current) => (current.future.length
    ? { plan: current.future[0]!, past: [...current.past, current.plan!], future: current.future.slice(1) } : current));
  const patch = (next: Partial<PlanElement>, key: string) => {
    if (plan && element) change({ ...plan, elements: plan.elements.map((item) => (item.id === element.id ? { ...item, ...next } : item)) }, `${element.id}.${key}`);
  };
  const remove = () => {
    if (!plan || !element) return;
    change({ ...plan, elements: plan.elements.filter((item) => item.id !== element.id) });
    setSelected(null);
  };
  const duplicate = () => {
    if (!plan || !element || plan.elements.length >= MAX_ELEMENTS) return;
    const copy = { ...moveElement(element, [plan.step, plan.step]), id: newId(), label: '' };
    change({ ...plan, elements: [...plan.elements, copy] });
    setSelected(copy.id);
  };

  const discard = () => !dirty || window.confirm('Abandonner les modifications du plan ?');
  const show = (next: LevelPlan, clean: boolean) => {
    setHistory({ plan: next, past: [], future: [] });
    setSaved(clean ? JSON.stringify(next) : '');
    setSelected(null);
    setToolType(null);
  };

  const open = async (target: string) => {
    if (target === slug || !discard()) return;
    try {
      const read = checkPlan(JSON.parse(await window.gm.readFile(planFiles(target).json)), false);
      // Le nom commande les fichiers : un fichier renommé à la main reste lui-même.
      show(planSlug(read.name) === target ? read : { ...read, name: target }, true);
    } catch (error) {
      onError(error);
    }
  };

  const create = (event: React.FormEvent) => {
    event.preventDefault();
    const next = planSlug(name);
    if (!next) { onError(new Error('Donnez un nom au plan.')); return; }
    if (slugs.includes(next)) { onError(new Error(`Le plan « ${next} » existe déjà.`)); return; }
    if (!discard()) return;
    show(emptyPlan(name, game, view), false);
    setName('');
  };

  const erase = async () => {
    if (!slug || !window.confirm(`Supprimer le plan « ${plan!.name} » ? La scène construite est conservée.`)) return;
    try {
      const files = Object.values(planFiles(slug)).filter((file) => paths.includes(file));
      if (files.length) await window.gm.deletePaths(files);
      setHistory(NONE);
      setSelected(null);
    } catch (error) {
      onError(error);
    }
  };

  const save = async (): Promise<boolean> => {
    if (!plan || !svg.current) return false;
    setBusy(true);
    try {
      const checked = checkPlan(plan);
      await window.gm.saveLevelPlan(checked, await exportPng(svg.current, checked));
      setSaved(JSON.stringify(plan));
      return true;
    } catch (error) {
      onError(error);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const build = async (builder: Builder) => {
    if (!plan || !(await save())) return;
    try {
      await onBuild(builder, buildRequest(plan, builder));
    } catch (error) {
      onError(error);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (command && key === 's') { event.preventDefault(); void save(); return; }
      if ((event.target as HTMLElement).closest('input, textarea, select')) return;
      if (command && key === 'z') { event.preventDefault(); (event.shiftKey ? redo : undo)(); }
      else if (command && key === 'y') { event.preventDefault(); redo(); }
      else if (command && key === 'd') { event.preventDefault(); duplicate(); }
      else if (event.key === 'Delete') remove();
      else if (event.key === 'Escape') { setToolType(null); setSelected(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const number = (label: string, value: number, apply: (value: number) => void, min = 0) => (
    <NumberField key={`${element?.id ?? slug}.${label}`} label={label} value={value} min={min} onChange={apply} />
  );

  const resize = (axis: 0 | 1, value: number) => {
    if (!element) return;
    const [first, second] = element.points;
    const points = [[...first!], [...second!]] as PlanElement['points'];
    points[1]![axis] = points[0]![axis] + value;
    patch({ points }, `size${axis}`);
  };

  return (
    <div className="plan-studio">
      <div className="plan-list">
        <form className="plan-new" onSubmit={create}>
          <input aria-label="Nom du nouveau plan" placeholder="Nom du plan (carrefour…)" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <select aria-label="Vue du nouveau plan" value={view} onChange={(e) => setView(e.target.value as PlanView)}>
            <option value="top">Vue de dessus</option>
            <option value="side">Vue de côté</option>
          </select>
          <button type="submit">Nouveau plan</button>
        </form>
        <ul>
          {slugs.map((item) => (
            <li key={item}><button className={item === slug ? 'selected' : ''} onClick={() => void open(item)}>{item}{item === slug && dirty ? ' •' : ''}</button></li>
          ))}
          {slug && !slugs.includes(slug) && <li><button className="selected">{slug}{dirty ? ' •' : ''}</button></li>}
        </ul>
        {plan && (
          <>
            <h3>Dessiner</h3>
            <div className="plan-palette">
              <button className={tool ? '' : 'selected'} aria-pressed={!tool} onClick={() => setToolType(null)}>↖ Sélection</button>
              {KINDS[plan.view].map((item) => (
                <button key={item.type} className={tool?.type === item.type ? 'selected' : ''} aria-pressed={tool?.type === item.type}
                  onClick={() => { setToolType(item.type); setSelected(null); }}>
                  <span className="swatch" style={{ background: item.color }} /> {item.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <section className="plan-stage">
        {!plan && <p className="muted pad">Créez un plan, ou ouvrez-en un. Dessinez routes, maisons et objets : un agent construit ensuite le niveau d’après le plan.</p>}
        {plan && (
          <>
            <div className="bar">
              <code>{planFiles(slug!).json}</code>
              <span className="row">
                <button disabled={!history.past.length} title="Ctrl+Z" onClick={undo}>↶</button>
                <button disabled={!history.future.length} title="Ctrl+Y" onClick={redo}>↷</button>
                <button disabled={busy || !dirty} title="Ctrl+S" onClick={() => void save()}>{busy ? 'Enregistrement…' : 'Enregistrer'}</button>
              </span>
            </div>
            <PlanCanvas plan={plan} svg={svg} tool={tool} selected={selected} onSelect={setSelected} onChange={change} />
          </>
        )}
      </section>
      <aside className="plan-side">
        {!plan && <p className="muted pad">Les propriétés du plan et de ses éléments s’affichent ici.</p>}
        {plan && element && (
          <div className="plan-form">
            <h3>{kindOfElement(element, plan.view).label}</h3>
            <label>Nom
              <input value={element.label} maxLength={60} placeholder="Maison de Léa, boulangerie…" onChange={(e) => patch({ label: e.target.value }, 'label')} />
            </label>
            <label>Note pour l’agent
              <textarea rows={4} value={element.note} maxLength={500} onChange={(e) => patch({ note: e.target.value }, 'note')} />
            </label>
            {element.shape === 'rect' && (
              <>
                {number(`Largeur (${plan.unit})`, Math.round(Math.abs(element.points[1]![0] - element.points[0]![0]) * 100) / 100, (v) => resize(0, v))}
                {number(`Hauteur (${plan.unit})`, Math.round(Math.abs(element.points[1]![1] - element.points[0]![1]) * 100) / 100, (v) => resize(1, v))}
              </>
            )}
            {element.shape === 'line' && number(`Largeur (${plan.unit})`, element.width ?? plan.step, (v) => { if (v > 0) patch({ width: v }, 'width'); })}
            {(element.shape === 'rect' || element.shape === 'point') && number('Orientation (°)', element.rotation ?? 0, (v) => patch({ rotation: v % 360 }, 'rotation'))}
            <p className="muted">Centre : {center(element.points).map((v) => Math.round(v * 100) / 100).join(' ; ')}</p>
            <div className="row">
              <button title="Ctrl+D" onClick={duplicate}>Dupliquer</button>
              <button title="Suppr" onClick={remove}>Supprimer</button>
            </div>
          </div>
        )}
        {plan && !element && (
          <div className="plan-form">
            <h3>Plan « {plan.name} »</h3>
            <p className="muted">Vue de {plan.view === 'top' ? 'dessus' : 'côté'}, en {plan.unit === 'm' ? 'mètres' : 'pixels'}.</p>
            {number(`Largeur (${plan.unit})`, plan.width, (v) => { if (v >= 1) change({ ...plan, width: v }, 'width'); })}
            {number(`Hauteur (${plan.unit})`, plan.height, (v) => { if (v >= 1) change({ ...plan, height: v }, 'height'); })}
            {number(`Pas de la grille (${plan.unit})`, plan.step, (v) => { if (v > 0) change({ ...plan, step: v }, 'step'); })}
            <label>Consignes générales
              <textarea rows={6} value={plan.notes} maxLength={4000} placeholder="Ambiance, époque, ce qui doit se passer ici…" onChange={(e) => change({ ...plan, notes: e.target.value }, 'notes')} />
            </label>
          </div>
        )}
        {plan && (
          <div className="plan-form plan-build">
            <h3>Construire le niveau</h3>
            <button className="primary" disabled={busy || !plan.elements.length} onClick={() => void build('level')}
              title="Direct et économe : assets existants, formes simples pour le reste">Avec le level designer</button>
            <button disabled={busy || !plan.elements.length} onClick={() => void build('director')}
              title="Propose un plan à valider, puis fait créer les assets manquants ; consomme davantage">Avec le chef de projet</button>
            {slugs.includes(slug!) && <button className="link" disabled={locked} onClick={() => void erase()}>Supprimer ce plan</button>}
          </div>
        )}
      </aside>
    </div>
  );
}
