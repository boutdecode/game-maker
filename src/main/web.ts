import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { resolveInside } from '../core/paths';
import { parseInput, type StreamInput } from '../core/tools/stream';
import { STUDIO_METHODS, type StudioApi, type StudioEvent } from '../shared/api';
import { assetFile, typeOf } from './assets';
import type { Studio } from './studio';

/** Le service tel que le serveur web s'en sert. */
export type WebStudio = Pick<Studio, 'projectRoot' | 'libraryRoot'> & Partial<StudioApi> & {
  /** La partie diffusée en cours (voir src/core/tools/stream.ts). */
  gameStream?(): { video(response: ServerResponse): void; send(events: StreamInput[]): void } | null;
};

export interface WebOptions {
  studio: WebStudio;
  /** Interface compilée (out/renderer). */
  rendererDir: string;
  /** Dossier où sont déposés les fichiers envoyés par le navigateur. */
  uploadsDir: string;
}

export interface WebServer {
  server: Server;
  /** Transmet un événement du service à tous les navigateurs connectés. */
  broadcast(event: StudioEvent): void;
}

const STATIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ttf': 'font/ttf', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
};

/** Taille maximale d'un appel (les fichiers envoyés passent par /api/upload). */
const MAX_BODY = 32 * 1024 * 1024;
/** Taille maximale d'un envoi d'entrées du jeu. */
const MAX_INPUT = 64 * 1024;
const MAX_EVENTS = 256;

async function readJson(request: IncomingMessage, max = MAX_BODY): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new Error('Requête trop volumineuse.');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : [];
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body ?? null));
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createWebServer({ studio, rendererDir, uploadsDir }: WebOptions): WebServer {
  const clients = new Set<ServerResponse>();

  const sendFile = (response: ServerResponse, file: string, type: string) => {
    response.writeHead(200, { 'content-type': type, 'content-length': statSync(file).size, 'cache-control': 'no-store' });
    createReadStream(file).pipe(response);
  };

  const call = async (method: string, request: IncomingMessage, response: ServerResponse) => {
    if (!Object.hasOwn(STUDIO_METHODS, method) || typeof studio[method as keyof StudioApi] !== 'function') {
      return json(response, 404, { error: `Méthode inconnue : ${method}` });
    }
    let args: unknown;
    try {
      args = await readJson(request);
      if (!Array.isArray(args)) throw new Error('Arguments invalides.');
    } catch (error) {
      return json(response, 400, { error: message(error) });
    }
    // JSON n'a pas d'undefined : sans cela, les paramètres par défaut ne s'appliqueraient pas.
    const values = args.map((value: unknown) => (value === null ? undefined : value));
    try {
      const run = studio[method as keyof StudioApi] as (...args: unknown[]) => unknown;
      json(response, 200, { result: await run.apply(studio, values) });
    } catch (error) {
      json(response, 500, { error: message(error) });
    }
  };

  const upload = async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    const name = path.basename(url.searchParams.get('name') ?? '');
    if (!name || name === '.' || name === '..') return json(response, 400, { error: 'Nom de fichier manquant.' });
    const dir = path.join(uploadsDir, randomUUID());
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    await pipeline(request, createWriteStream(file));
    json(response, 200, { result: file });
  };

  const events = (response: ServerResponse) => {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    response.write('retry: 1000\n\n');
    clients.add(response);
    // Garde la connexion ouverte à travers les proxys ; le navigateur s'en sert pour repérer une connexion morte.
    const ping = setInterval(() => response.write('event: ping\ndata: 1\n\n'), 15_000);
    response.on('close', () => {
      clearInterval(ping);
      clients.delete(response);
    });
  };

  const play = async (request: IncomingMessage, response: ServerResponse, pathname: string) => {
    const stream = studio.gameStream?.();
    if (!stream) return json(response, 404, { error: 'Aucune partie diffusée.' });
    if (pathname === '/stream/video') {
      if (request.method !== 'GET') return json(response, 405, null);
      return stream.video(response);
    }
    if (request.method !== 'POST') return json(response, 405, null);
    let body: unknown;
    try {
      body = await readJson(request, MAX_INPUT);
    } catch (error) {
      return json(response, 400, { error: message(error) });
    }
    const events = (Array.isArray(body) ? body : [body]).map(parseInput);
    if (events.length > MAX_EVENTS || events.some((event) => !event)) return json(response, 400, { error: 'Entrée invalide.' });
    stream.send(events as StreamInput[]);
    json(response, 200, { result: null });
  };

  const asset = async (response: ServerResponse, pathname: string) => {
    const [, , host = '', ...rest] = pathname.split('/');
    try {
      const file = await assetFile(studio, host, `/${rest.join('/')}`);
      if (!file) return json(response, 404, null);
      sendFile(response, file, typeOf(file));
    } catch {
      json(response, 403, null);
    }
  };

  const serveStatic = (response: ServerResponse, pathname: string) => {
    let file: string;
    try {
      file = resolveInside(rendererDir, `.${decodeURIComponent(pathname)}`);
    } catch {
      return json(response, 403, null);
    }
    if (!existsSync(file) || !statSync(file).isFile()) {
      if (path.extname(file)) return json(response, 404, null);
      file = path.join(rendererDir, 'index.html');
    }
    sendFile(response, file, STATIC_TYPES[path.extname(file).toLowerCase()] ?? typeOf(file));
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const { pathname } = url;
    const handle = async () => {
      if (request.method === 'POST' && pathname === '/api/upload') return upload(request, response, url);
      if (pathname === '/stream/video' || pathname === '/stream/input') return play(request, response, pathname);
      if (request.method === 'POST' && pathname.startsWith('/api/')) return call(pathname.slice('/api/'.length), request, response);
      if (request.method !== 'GET' && request.method !== 'HEAD') return json(response, 405, null);
      if (pathname === '/api/events') return events(response);
      if (pathname.startsWith('/asset/')) return asset(response, pathname);
      return serveStatic(response, pathname);
    };
    handle().catch((error: unknown) => {
      if (!response.headersSent) json(response, 500, { error: message(error) });
      else response.destroy();
    });
  });

  return {
    server,
    broadcast(event) {
      const data = `data: ${JSON.stringify(event)}\n\n`;
      for (const client of clients) client.write(data);
    },
  };
}
