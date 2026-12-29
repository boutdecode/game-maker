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
  /** Le jeu a capturé la souris : le pointeur du navigateur se verrouille au prochain clic. */
  captured: boolean;
  onStop: () => void;
}

/** La partie diffusée par le serveur (mode web) : son image, et le clavier et la souris qui lui reviennent. */
export function GameView({ captured, onStop }: Props) {
  const screen = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [source, setSource] = useState(() => `/stream/video?t=${Date.now()}`);
  const queue = useRef<Input[]>([]);
  const frame = useRef(0);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    screen.current?.focus();
    const change = () => setLocked(document.pointerLockElement === screen.current);
    document.addEventListener('pointerlockchange', change);
    return () => {
      cancelAnimationFrame(frame.current);
      document.removeEventListener('pointerlockchange', change);
      if (document.pointerLockElement === screen.current) document.exitPointerLock();
    };
  }, []);

  // Le jeu relâche la souris (menu, pause) : le navigateur rend son pointeur.
  useEffect(() => {
    if (!captured && document.pointerLockElement === screen.current) document.exitPointerLock();
  }, [captured]);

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
    // Un mouvement par image : la dernière position, et la somme des déplacements.
    const last = queue.current.at(-1);
    if (event.t === 'move' && last?.t === 'move') {
      queue.current[queue.current.length - 1] = { ...event, dx: (last.dx as number) + (event.dx as number), dy: (last.dy as number) + (event.dy as number) };
    } else queue.current.push(event);
    if (!frame.current) frame.current = requestAnimationFrame(flush);
  };

  /** Échelle de l'image affichée par rapport à l'écran du jeu. */
  const scaleOf = (box: DOMRect) => Math.min(box.width / WIDTH, box.height / HEIGHT);

  /** Position dans l'écran du jeu, compte tenu des bandes noires ; null en dehors. */
  const at = (event: { clientX: number; clientY: number }) => {
    const box = image.current?.getBoundingClientRect();
    if (!box) return null;
    const scale = scaleOf(box);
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

  /** La même touche que dans le jeu : c'est lui qui affiche le formulaire. */
  const report = () => {
    for (const pressed of [true, false]) push({ t: 'key', key: 'F8', code: 'F8', text: '', pressed });
    screen.current?.focus();
  };

  const move = (event: React.MouseEvent) => {
    const box = image.current?.getBoundingClientRect();
    // Pointeur verrouillé : sa position ne bouge plus, seul le déplacement compte.
    const where = locked ? { x: WIDTH / 2, y: HEIGHT / 2 } : at(event);
    if (!box || !where) return;
    const scale = scaleOf(box);
    push({ t: 'move', ...where, dx: event.movementX / scale, dy: event.movementY / scale });
  };

  const button = (pressed: boolean) => (event: React.MouseEvent) => {
    const where = locked ? { x: WIDTH / 2, y: HEIGHT / 2 } : at(event);
    const index = BUTTONS[event.button];
    if (!where || !index) return;
    event.preventDefault();
    if (pressed) screen.current?.focus();
    // Un clic est le geste que le navigateur exige pour verrouiller le pointeur.
    if (pressed && captured && !locked) void Promise.resolve(screen.current?.requestPointerLock()).catch(() => {});
    push({ t: 'button', button: index, pressed, ...where });
  };

  return (
    <div className="game-view">
      <div className="bar">
        <strong>Jeu</strong>
        <span className="muted">{captured && !locked ? 'Le jeu capture la souris : cliquez dans l’image (Échap pour la libérer)' : 'Cliquez dans l’image pour lui donner le clavier'}</span>
        <span className="spacer" />
        <button title="Capture le jeu et ouvre le formulaire dans la partie" onClick={report}>🐛 Signaler (F8)</button>
        <button title="Relancer l’image si elle est figée" onClick={() => setSource(`/stream/video?t=${Date.now()}`)}>↻</button>
        <button title="Plein écran" onClick={() => void screen.current?.requestFullscreen().then(() => screen.current?.focus())}>⛶</button>
        <button onClick={onStop}>■ Arrêter</button>
      </div>
      <div ref={screen} className="game-screen" tabIndex={0}
        onKeyDown={key(true)} onKeyUp={key(false)}
        onMouseMove={move}
        onMouseDown={button(true)} onMouseUp={button(false)}
        onWheel={(event) => { const where = locked ? { x: WIDTH / 2, y: HEIGHT / 2 } : at(event); if (where && event.deltaY) push({ t: 'wheel', dy: event.deltaY, ...where }); }}
        onContextMenu={(event) => event.preventDefault()}>
        <img ref={image} src={source} alt="Image du jeu" draggable={false} />
      </div>
    </div>
  );
}
