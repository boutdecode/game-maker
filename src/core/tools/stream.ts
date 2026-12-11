/** Partie diffusée au navigateur (mode web) : Godot dans un écran virtuel, son image par ffmpeg, ses entrées par TCP. */
import { spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { appRoot } from '../paths';

export const STREAM_WIDTH = 1280;
export const STREAM_HEIGHT = 720;
const FRAMERATE = 30;
const MAX_VIEWERS = 4;
const DISPLAY_TIMEOUT_MS = 10_000;
const BOUNDARY = 'gmframe';

/** Une entrée du navigateur, telle que `stream.gd` la rejoue. */
export type StreamInput =
  | { t: 'key'; key: string; code: string; text: string; pressed: boolean }
  /** `dx`, `dy` : déplacement relatif, seul utile quand le jeu a capturé la souris. */
  | { t: 'move'; x: number; y: number; dx: number; dy: number }
  | { t: 'button'; button: number; pressed: boolean; x: number; y: number }
  | { t: 'wheel'; dy: number; x: number; y: number };

const NAME = /^[A-Za-z0-9 _+-]{1,32}$/;
const coordinate = (value: unknown, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
const inside = (event: Record<string, unknown>) => coordinate(event.x, STREAM_WIDTH) && coordinate(event.y, STREAM_HEIGHT);
/** Déplacement relatif borné à la taille de l'écran ; 0 s'il est absent ou invalide. */
const delta = (value: unknown, max: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(-max, Math.min(max, Math.round(value * 100) / 100)) : 0;

/** L'entrée validée, ou null si elle est mal formée. */
export function parseInput(value: unknown): StreamInput | null {
  if (!value || typeof value !== 'object') return null;
  const event = value as Record<string, unknown>;
  switch (event.t) {
    case 'key':
      if (typeof event.key !== 'string' || !NAME.test(event.key) || typeof event.pressed !== 'boolean') return null;
      return {
        t: 'key', key: event.key, pressed: event.pressed,
        code: typeof event.code === 'string' && NAME.test(event.code) ? event.code : event.key,
        text: typeof event.text === 'string' && [...event.text].length === 1 ? event.text : '',
      };
    case 'move':
      if (!inside(event)) return null;
      return { t: 'move', x: Math.round(event.x as number), y: Math.round(event.y as number), dx: delta(event.dx, STREAM_WIDTH), dy: delta(event.dy, STREAM_HEIGHT) };
    case 'button':
      if (!inside(event) || typeof event.pressed !== 'boolean' || !Number.isInteger(event.button)) return null;
      if ((event.button as number) < 1 || (event.button as number) > 9) return null;
      return { t: 'button', button: event.button as number, pressed: event.pressed, x: Math.round(event.x as number), y: Math.round(event.y as number) };
    case 'wheel':
      if (!inside(event) || typeof event.dy !== 'number' || !Number.isFinite(event.dy) || event.dy === 0) return null;
      return { t: 'wheel', dy: Math.sign(event.dy), x: Math.round(event.x as number), y: Math.round(event.y as number) };
    default:
      return null;
  }
}

/** Chemin d'un programme : la variable d'environnement donnée, sinon le PATH. */
export function findProgram(name: string, variable: string): string | null {
  const forced = process.env[variable];
  if (forced) return existsSync(forced) ? forced : null;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, name);
    if (dir && existsSync(candidate)) return candidate;
  }
  return null;
}

/** Numéro d'écran qu'Xvfb écrit sur son descripteur 3 une fois prêt. */
function displayNumber(xvfb: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let text = '';
    const fail = (message: string) => {
      clearTimeout(timer);
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail('Xvfb ne répond pas.'), DISPLAY_TIMEOUT_MS);
    (xvfb.stdio[3] as Readable).on('data', (chunk: Buffer) => {
      text += chunk.toString();
      const line = text.match(/^(\d+)\n/);
      if (!line) return;
      clearTimeout(timer);
      resolve(Number(line[1]));
    });
    xvfb.on('error', (error) => fail(`Xvfb impossible à lancer : ${error.message}`));
    xvfb.on('exit', (code) => fail(`Xvfb s’est arrêté (code ${code}).`));
  });
}

export class GameStream {
  private input: Socket | null = null;
  private readonly viewers = new Set<ChildProcess>();
  private closed = false;
  /** Le jeu a capturé la souris (MOUSE_MODE_CAPTURED) : le navigateur doit verrouiller son pointeur. */
  captured = false;
  /** Appelé quand `captured` change. */
  onCapture?: () => void;

  private constructor(
    /** Le jeu : sa sortie et sa fin sont celles de la partie. */
    readonly process: ChildProcessByStdio<null, Readable, Readable>,
    private readonly display: number,
    private readonly ffmpeg: string,
    private readonly xvfb: ChildProcess,
    private readonly server: Server,
    token: string,
  ) {
    server.on('connection', (socket) => this.accept(socket, token));
    process.on('exit', () => this.close());
    process.on('error', () => this.close());
  }

  /** Lance l'écran virtuel puis le jeu ; lève une erreur claire s'il manque Xvfb ou ffmpeg. */
  static async start(godot: string, projectDir: string, debug: boolean): Promise<GameStream> {
    const xvfbPath = findProgram('Xvfb', 'GAME_MAKER_XVFB');
    const ffmpeg = findProgram('ffmpeg', 'GAME_MAKER_FFMPEG');
    const missing = [!xvfbPath && 'xvfb', !ffmpeg && 'ffmpeg'].filter(Boolean);
    if (missing.length) throw new Error(`Jouer depuis le navigateur demande ${missing.join(' et ')} (sudo apt install ${missing.join(' ')}).`);

    const xvfb = spawn(xvfbPath!, ['-displayfd', '3', '-screen', '0', `${STREAM_WIDTH}x${STREAM_HEIGHT}x24`, '-nolisten', 'tcp'], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    let display: number;
    try {
      display = await displayNumber(xvfb);
    } catch (error) {
      xvfb.kill();
      throw error;
    }

    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
    } catch (error) {
      xvfb.kill();
      throw error;
    }
    const token = randomBytes(16).toString('hex');
    const { port } = server.address() as AddressInfo;
    const env: NodeJS.ProcessEnv = { ...process.env, DISPLAY: `:${display}` };
    delete env.WAYLAND_DISPLAY;
    const game = spawn(godot, [
      ...(debug ? ['--verbose'] : []), '--display-driver', 'x11', '--rendering-driver', 'opengl3',
      '--resolution', `${STREAM_WIDTH}x${STREAM_HEIGHT}`, '--position', '0,0', '--audio-driver', 'Dummy',
      '--path', projectDir, '--script', path.join(appRoot, 'src/core/tools/godot/stream.gd'), '--', String(port), token,
    ], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    return new GameStream(game, display, ffmpeg!, xvfb, server, token);
  }

  /** N'accepte que le jeu, qui s'annonce avec le jeton. */
  private accept(socket: Socket, token: string): void {
    let text = '';
    const timer = setTimeout(() => socket.destroy(), 5_000);
    const onData = (chunk: Buffer) => {
      text += chunk.toString();
      const end = text.indexOf('\n');
      if (end < 0) {
        if (text.length > 100) socket.destroy();
        return;
      }
      clearTimeout(timer);
      socket.off('data', onData);
      if (text.slice(0, end) !== token || this.input || this.closed) return void socket.destroy();
      this.input = socket;
      socket.on('error', () => {});
      socket.on('close', () => { if (this.input === socket) this.input = null; });
      this.listen(socket, text.slice(end + 1));
    };
    socket.on('data', onData);
    socket.on('error', () => {});
  }

  /** Lit les nouvelles du jeu, une ligne JSON chacune : pour l'instant, la capture de la souris. */
  private listen(socket: Socket, rest: string): void {
    let text = rest;
    const read = () => {
      let end = text.indexOf('\n');
      while (end >= 0) {
        const line = text.slice(0, end);
        text = text.slice(end + 1);
        this.receive(line);
        end = text.indexOf('\n');
      }
      // Le jeu n'envoie que de courtes lignes : un reste trop long est du bruit.
      if (text.length > 4096) text = '';
    };
    socket.on('data', (chunk: Buffer) => {
      text += chunk.toString();
      read();
    });
    read();
  }

  private receive(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const { t, captured } = (message ?? {}) as Record<string, unknown>;
    if (t !== 'mouse' || typeof captured !== 'boolean' || captured === this.captured) return;
    this.captured = captured;
    this.onCapture?.();
  }

  /** Transmet des entrées au jeu ; perdues s'il n'est pas encore connecté. */
  send(events: StreamInput[]): void {
    if (!this.input || !events.length) return;
    this.input.write(events.map((event) => `${JSON.stringify(event)}\n`).join(''));
  }

  /** Diffuse l'écran en MJPEG à un spectateur, jusqu'à ce qu'il parte ou que la partie finisse. */
  video(response: ServerResponse): void {
    if (this.closed || this.viewers.size >= MAX_VIEWERS) {
      response.writeHead(this.closed ? 404 : 429, { 'cache-control': 'no-store' });
      response.end();
      return;
    }
    const viewer = spawn(this.ffmpeg, [
      '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '1', '-framerate', String(FRAMERATE),
      '-video_size', `${STREAM_WIDTH}x${STREAM_HEIGHT}`, '-i', `:${this.display}`,
      '-pix_fmt', 'yuvj420p', '-q:v', '5', '-f', 'mpjpeg', '-boundary_tag', BOUNDARY, 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.viewers.add(viewer);
    response.writeHead(200, {
      'content-type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'cache-control': 'no-store', connection: 'close',
    });
    viewer.stdout.pipe(response);
    const stop = () => {
      this.viewers.delete(viewer);
      viewer.kill();
    };
    response.on('close', stop);
    viewer.on('error', () => response.destroy());
    viewer.on('exit', () => {
      this.viewers.delete(viewer);
      response.end();
    });
  }

  /** Ferme tout ce que la partie a ouvert ; le jeu lui-même est arrêté par le studio. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const viewer of this.viewers) viewer.kill();
    this.viewers.clear();
    this.input?.destroy();
    this.server.close();
    this.xvfb.kill();
  }
}
