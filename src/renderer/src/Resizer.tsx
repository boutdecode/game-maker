import { useCallback, useEffect, useState } from 'react';

type Side = 'left' | 'right';

const LIMITS = { left: { min: 180, max: 600, initial: 260 }, right: { min: 280, max: 900, initial: 380 } };
/** Largeur toujours laissée à la colonne centrale. */
const CENTER = 320;
const KEY = 'gm.columns';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

function saved(): Record<Side, number> {
  const initial = { left: LIMITS.left.initial, right: LIMITS.right.initial };
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Record<Side, number>>;
    return { left: Number(stored.left) || initial.left, right: Number(stored.right) || initial.right };
  } catch {
    return initial;
  }
}

/** Largeurs des deux colonnes latérales, mémorisées d'une session à l'autre. */
export function useColumns() {
  const [wanted, setWanted] = useState(saved);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);

  useEffect(() => {
    const resize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(wanted)), [wanted]);

  const left = clamp(wanted.left, LIMITS.left.min, Math.min(LIMITS.left.max, windowWidth - CENTER - LIMITS.right.min));
  const right = clamp(wanted.right, LIMITS.right.min, Math.min(LIMITS.right.max, windowWidth - CENTER - left));

  const set = useCallback((side: Side, width: number) => {
    setWanted((current) => ({ ...current, [side]: clamp(width, LIMITS[side].min, LIMITS[side].max) }));
  }, []);
  const reset = useCallback((side: Side) => set(side, LIMITS[side].initial), [set]);

  return { left, right, set, reset };
}

interface Props {
  side: Side;
  width: number;
  onResize: (side: Side, width: number) => void;
  onReset: (side: Side) => void;
}

/** Poignée à glisser (ou flèches du clavier) ; double-clic pour revenir à la taille d'origine. */
export function Resizer({ side, width, onResize, onReset }: Props) {
  const direction = side === 'left' ? 1 : -1;

  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const start = event.clientX;
    handle.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => onResize(side, width + direction * (e.clientX - start));
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', stop);
  };

  const key = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    onResize(side, width + direction * (event.key === 'ArrowRight' ? 20 : -20));
  };

  return (
    <div className={`resizer ${side}`} role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={side === 'left' ? 'Largeur de la colonne de gauche' : 'Largeur de la colonne de droite'}
      aria-valuenow={width} aria-valuemin={LIMITS[side].min} aria-valuemax={LIMITS[side].max}
      onPointerDown={drag} onKeyDown={key} onDoubleClick={() => onReset(side)} />
  );
}
