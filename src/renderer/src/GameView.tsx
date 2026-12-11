import { useEffect, useRef, useState } from 'react';

/** Taille de l'écran virtuel du jeu (src/core/tools/stream.ts). */
const WIDTH = 1280;
const HEIGHT = 720;

type Input = Record<string, unknown> & { t: string };

/** Noms Godot (OS.find_keycode_from_string) des touches nommées de KeyboardEvent.key. */
const NAMED: Record<string, string> = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', ' ': 'Space', Control: 'Ctrl',
  ',': 'Comma', '.': 'Period', '-': 'Minus', '/': 'Slash', ';': 'Semicolon', "'": 'Apostrophe', '[': 'BracketLeft',
  ']': 'BracketRight', '\\': 'Backslash', '=': 'Equal', '`': 'QuoteLeft', '+': 'Plus', '*': 'Asterisk',
};

/** Noms Godot des touches physiques de KeyboardEvent.code. */
const PHYSICAL: Record<string, string> = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', ShiftLeft: 'Shift', ShiftRight: 'Shift',
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt', MetaLeft: 'Meta', MetaRight: 'Meta',
  Quote: 'Apostrophe', Backquote: 'QuoteLeft', NumpadEnter: 'Kp Enter', NumpadAdd: 'Kp Add', NumpadSubtract: 'Kp Subtract',
  NumpadMultiply: 'Kp Multiply', NumpadDivide: 'Kp Divide', NumpadDecimal: 'Kp Period',
};

function physicalName(code: string): string | null {
  const match = /^(?:Key([A-Z])|Digit(\d)|Numpad(\d))$/.exec(code);
  if (match) return match[1] ?? match[2] ?? `Kp ${match[3]}`;
  return PHYSICAL[code] ?? (/^[A-Za-z0-9]{1,20}$/.test(code) ? code : null);
}

function logicalName(key: string, code: string): string | null {
  if (NAMED[key]) return NAMED[key];
  if (/^[a-z0-9]$/i.test(key)) return key.toUpperCase();
  if (/^[A-Za-z0-9]{2,20}$/.test(key)) return key;
  // Caractère sans nom Godot (é, ç…) : la touche physique fait foi.
  return physicalName(code);
}

/** Boutons de MouseEvent.button vers MouseButton de Godot. */
const BUTTONS = [1, 3, 2, 8, 9];

interface Props {
  onStop: () => void;
}

/** La partie diffusée par le serveur (mode web) : son image, et le clavier et la souris qui lui reviennent. */
export function GameView({ onStop }: Props) {
  const screen = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [source, setSource] = useState(() => `/stream/video?t=${Date.now()}`);
  const queue = useRef<Input[]>([]);
  const frame = useRef(0);

  useEffect(() => {
    screen.current?.focus();
    return () => cancelAnimationFrame(frame.current);
  }, []);

  const flush = () => {
    frame.current = 0;
    const events = queue.current;
    queue.current = [];
    if (!events.length) return;
    void fetch('/stream/input', {
      method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(events),
    }).catch(() => {});
  };

  const push = (event: Input) => {
    // Seul le dernier mouvement d'une image compte.
    const last = queue.current.at(-1);
    if (event.t === 'move' && last?.t === 'move') queue.current[queue.current.length - 1] = event;
    else queue.current.push(event);
    if (!frame.current) frame.current = requestAnimationFrame(flush);
  };

  /** Position dans l'écran du jeu, compte tenu des bandes noires ; null en dehors. */
  const at = (event: { clientX: number; clientY: number }) => {
    const box = image.current?.getBoundingClientRect();
    if (!box) return null;
    const scale = Math.min(box.width / WIDTH, box.height / HEIGHT);
    const x = (event.clientX - box.left - (box.width - WIDTH * scale) / 2) / scale;
    const y = (event.clientY - box.top - (box.height - HEIGHT * scale) / 2) / scale;
    return x >= 0 && y >= 0 && x <= WIDTH && y <= HEIGHT ? { x, y } : null;
  };

  const key = (pressed: boolean) => (event: React.KeyboardEvent) => {
    event.preventDefault();
    if (event.repeat) return;
    const name = logicalName(event.key, event.code);
    if (!name) return;
    push({ t: 'key', key: name, code: physicalName(event.code) ?? name, text: [...event.key].length === 1 ? event.key : '', pressed });
  };

  const button = (pressed: boolean) => (event: React.MouseEvent) => {
    const where = at(event);
    const index = BUTTONS[event.button];
    if (!where || !index) return;
    event.preventDefault();
    if (pressed) screen.current?.focus();
    push({ t: 'button', button: index, pressed, ...where });
  };

  return (
    <div className="game-view">
      <div className="bar">
        <strong>Jeu</strong>
        <span className="muted">Cliquez dans l’image pour lui donner le clavier</span>
        <span className="spacer" />
        <button title="Relancer l’image si elle est figée" onClick={() => setSource(`/stream/video?t=${Date.now()}`)}>↻</button>
        <button title="Plein écran" onClick={() => void screen.current?.requestFullscreen().then(() => screen.current?.focus())}>⛶</button>
        <button onClick={onStop}>■ Arrêter</button>
      </div>
      <div ref={screen} className="game-screen" tabIndex={0}
        onKeyDown={key(true)} onKeyUp={key(false)}
        onMouseMove={(event) => { const where = at(event); if (where) push({ t: 'move', ...where }); }}
        onMouseDown={button(true)} onMouseUp={button(false)}
        onWheel={(event) => { const where = at(event); if (where && event.deltaY) push({ t: 'wheel', dy: event.deltaY, ...where }); }}
        onContextMenu={(event) => event.preventDefault()}>
        <img ref={image} src={source} alt="Image du jeu" draggable={false} />
      </div>
    </div>
  );
}
