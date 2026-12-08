import { useCallback, useEffect, useState } from 'react';

type Side = 'left' | 'right' | 'bottom';

const LIMITS = {
  left: { min: 180, max: 600, initial: 260 },
  right: { min: 280, max: 900, initial: 380 },
  bottom: { min: 60, max: 800, initial: 170 },
};
const LABELS = { left: 'Largeur de la colonne de gauche', right: 'Largeur de la colonne de droite', bottom: 'Hauteur de la console' };
/** Largeur toujours laissée à la colonne centrale. */
const CENTER = 320;
/** Hauteur toujours laissée à l'en-tête et à la zone centrale. */
const ABOVE = 300;
const KEY = 'gm.columns';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

function saved(): Record<Side, number> {
  const initial = { left: LIMITS.left.initial, right: LIMITS.right.initial, bottom: LIMITS.bottom.initial };
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Record<Side, number>>;
    return {
      left: Number(stored.left) || initial.left,
      right: Number(stored.right) || initial.right,
      bottom: Number(stored.bottom) || initial.bottom,
    };
  } catch {
    return initial;
  }
}

/** Largeurs des colonnes latérales et hauteur de la console, mémorisées d'une session à l'autre. */
export function usePanels() {
  const [wanted, setWanted] = useState(saved);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [windowHeight, setWindowHeight] = useState(window.innerHeight);

  useEffect(() => {
    const resize = () => {
      setWindowWidth(window.innerWidth);
      setWindowHeight(window.innerHeight);
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(wanted)), [wanted]);

  const left = clamp(wanted.left, LIMITS.left.min, Math.min(LIMITS.left.max, windowWidth - CENTER - LIMITS.right.min));
  const right = clamp(wanted.right, LIMITS.right.min, Math.min(LIMITS.right.max, windowWidth - CENTER - left));
  const bottom = clamp(wanted.bottom, LIMITS.bottom.min, Math.min(LIMITS.bottom.max, windowHeight - ABOVE));

  const set = useCallback((side: Side, size: number) => {
    setWanted((current) => ({ ...current, [side]: clamp(size, LIMITS[side].min, LIMITS[side].max) }));
  }, []);
  const reset = useCallback((side: Side) => set(side, LIMITS[side].initial), [set]);

  return { left, right, bottom, set, reset };
}

interface Props {
  side: Side;
  size: number;
  onResize: (side: Side, size: number) => void;
  onReset: (side: Side) => void;
}

/** Poignée à glisser (ou flèches du clavier) ; double-clic pour revenir à la taille d'origine. */
export function Resizer({ side, size, onResize, onReset }: Props) {
  const vertical = side === 'bottom';
  // Le panneau de gauche grandit vers la droite ; les deux autres vers l'origine.
  const direction = side === 'left' ? 1 : -1;

  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const position = (e: { clientX: number; clientY: number }) => (vertical ? e.clientY : e.clientX);
    const start = position(event);
    handle.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => onResize(side, size + direction * (position(e) - start));
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', stop);
  };

  const key = (event: React.KeyboardEvent) => {
    const [back, forward] = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    if (event.key !== back && event.key !== forward) return;
    event.preventDefault();
    onResize(side, size + direction * (event.key === forward ? 20 : -20));
  };

  return (
    <div className={`resizer ${side}`} role="separator" aria-orientation={vertical ? 'horizontal' : 'vertical'} tabIndex={0}
      aria-label={LABELS[side]} aria-valuenow={size} aria-valuemin={LIMITS[side].min} aria-valuemax={LIMITS[side].max}
      onPointerDown={drag} onKeyDown={key} onDoubleClick={() => onReset(side)} />
  );
}
