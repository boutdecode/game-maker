import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { isOllamaModel, ollamaName, OLLAMA_MAX_OUTPUT_TOKENS } from './ollama';

/**
 * Routeur local pour une demande qui mêle Claude et Ollama : le CLI, et ses
 * sous-agents avec lui, n'ont qu'une ANTHROPIC_BASE_URL. Chaque appel part
 * vers Ollama si son modèle est préfixé `ollama/`, sinon vers Anthropic avec
 * l'authentification du CLI, transmise telle quelle.
 */
export interface Router {
  url: string;
  close: () => Promise<void>;
}

const ANTHROPIC_URL = 'https://api.anthropic.com';

/** En-têtes propres à la connexion, que le relais ne recopie pas. */
const HOP = ['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive'];

function strip(headers: IncomingHttpHeaders, drop: string[]): Record<string, string | string[]> {
  return Object.fromEntries(Object.entries(headers).filter(
    (entry): entry is [string, string | string[]] => entry[1] !== undefined && !drop.includes(entry[0]),
  ));
}

/**
 * Les gabarits de certains modèles (Qwen…) n'acceptent qu'un seul message
 * `system`, en tête. Le CLI envoie `system` en blocs, et Ollama en ferait
 * plusieurs messages : tout est fondu en une chaîne, et un `system` égaré
 * dans `messages` la rejoint.
 */
export function normalizeSystem(body: Record<string, unknown>): void {
  const text = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (!Array.isArray(value)) return '';
    return value.map((block) => (typeof block === 'string' ? block : (block as { text?: unknown })?.text)).filter((part): part is string => typeof part === 'string' && part !== '').join('\n\n');
  };
  const parts = [text(body.system)];
  if (Array.isArray(body.messages)) {
    const rest: unknown[] = [];
    for (const message of body.messages as { role?: unknown; content?: unknown }[]) {
      if (message?.role === 'system') parts.push(text(message.content));
      else rest.push(message);
    }
    body.messages = rest;
  }
  const system = parts.filter((part) => part !== '').join('\n\n');
  if (system) body.system = system;
  else delete body.system;
}

function fail(response: ServerResponse, message: string): void {
  if (response.headersSent) return void response.destroy();
  response.writeHead(502, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }));
}

function relay(target: URL, incoming: IncomingMessage, headers: Record<string, string | string[]>, body: Buffer, response: ServerResponse, unreachable: string): void {
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstream = send(target, { method: incoming.method, headers: { ...headers, 'content-length': String(body.length) } }, (answer) => {
    response.writeHead(answer.statusCode ?? 502, strip(answer.headers, HOP.filter((name) => name !== 'transfer-encoding')));
    answer.pipe(response);
  });
  upstream.on('error', () => fail(response, unreachable));
  // Le CLI interrompu : inutile de laisser le modèle finir sa réponse.
  response.on('close', () => upstream.destroy());
  upstream.end(body);
}

/** Joint le chemin demandé à celui de l'adresse de base (une passerelle peut en avoir un). */
function join(base: string, path: string): URL {
  const url = new URL(base);
  const [pathname, search] = path.split(/\?(.*)/s, 2);
  url.pathname = url.pathname.replace(/\/+$/, '') + pathname;
  url.search = search ? `?${search}` : '';
  return url;
}

/** `allLocal` : tout va à Ollama, sans préfixe de modèle (aucun rôle ne relève de Claude). */
export async function startRouter(ollamaUrl: string, anthropicUrl = process.env.ANTHROPIC_BASE_URL || ANTHROPIC_URL, allLocal = false): Promise<Router> {
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      let body = Buffer.concat(chunks);
      let model: unknown;
      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
        model = parsed.model;
      } catch {
        // Pas de JSON (HEAD, GET) : rien à aiguiller, cap sur Anthropic.
      }
      if (parsed && typeof model === 'string' && (allLocal || isOllamaModel(model))) {
        parsed.model = ollamaName(model);
        // Sans plafond, le CLI accorde 128k tokens à un modèle qu'il ne connaît pas.
        if (typeof parsed.max_tokens === 'number') parsed.max_tokens = Math.min(parsed.max_tokens, OLLAMA_MAX_OUTPUT_TOKENS);
        normalizeSystem(parsed);
        body = Buffer.from(JSON.stringify(parsed));
        // L'authentification Claude ne part jamais chez Ollama.
        const headers = { ...strip(incoming.headers, [...HOP, 'authorization', 'x-api-key']), authorization: 'Bearer ollama' };
        relay(join(ollamaUrl, incoming.url ?? '/'), incoming, headers, body, response, `Ollama ne répond pas sur ${ollamaUrl}. Lancez « ollama serve ».`);
        return;
      }
      relay(join(anthropicUrl, incoming.url ?? '/'), incoming, strip(incoming.headers, HOP), body, response, `Anthropic injoignable (${anthropicUrl}).`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
