import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeSystem, startRouter, type Router } from '../src/core/agent/router';

interface Seen { path?: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }

/** Faux serveur qui note la dernière requête et répond en flux SSE. */
async function fake(name: string): Promise<{ server: Server; url: string; seen: Seen }> {
  const seen: Seen = { headers: {}, body: {} };
  const server = createServer((request, response) => {
    let data = '';
    request.on('data', (chunk) => { data += chunk; });
    request.on('end', () => {
      Object.assign(seen, { path: request.url, headers: request.headers, body: data ? JSON.parse(data) : {} });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`event: message_start\ndata: {"from":"${name}"}\n\n`);
      setTimeout(() => response.end('event: message_stop\ndata: {}\n\n'), 10);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

let ollama: Awaited<ReturnType<typeof fake>>;
let anthropic: Awaited<ReturnType<typeof fake>>;
let router: Router;

const call = (model: string, maxTokens = 128000) => fetch(`${router.url}/v1/messages?beta=true`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer secret', 'anthropic-version': '2023-06-01' },
  body: JSON.stringify({ model, max_tokens: maxTokens, messages: [], stream: true }),
});

beforeAll(async () => {
  ollama = await fake('ollama');
  anthropic = await fake('anthropic');
  router = await startRouter(`${ollama.url}/`, anthropic.url);
});

afterAll(async () => {
  await router.close();
  ollama.server.close();
  anthropic.server.close();
});

describe('routeur Claude / Ollama', () => {
  it('envoie un modèle local à Ollama, sans préfixe, sortie bornée et sans l’authentification Claude', async () => {
    const response = await call('ollama/qwen:27b');
    const text = await response.text();
    expect(text).toContain('"from":"ollama"');
    expect(text).toContain('message_stop');
    expect(ollama.seen.path).toBe('/v1/messages?beta=true');
    expect(ollama.seen.body).toMatchObject({ model: 'qwen:27b', max_tokens: 16384 });
    expect(ollama.seen.headers.authorization).toBe('Bearer ollama');
    expect(ollama.seen.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('envoie un modèle Claude à Anthropic avec l’authentification du CLI', async () => {
    const text = await (await call('claude-opus-5-5')).text();
    expect(text).toContain('"from":"anthropic"');
    expect(anthropic.seen.body).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 128000 });
    expect(anthropic.seen.headers.authorization).toBe('Bearer secret');
  });

  it('répond une erreur au format Anthropic quand Ollama est éteint', async () => {
    const down = await startRouter('http://127.0.0.1:1', anthropic.url);
    try {
      const response = await fetch(`${down.url}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'ollama/x' }) });
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ type: 'error', error: { message: expect.stringMatching(/Ollama ne répond pas/) } });
    } finally {
      await down.close();
    }
  });

  it('fond le system en un seul message pour Ollama', async () => {
    await fetch(`${router.url}/v1/messages`, {
      method: 'POST',
      body: JSON.stringify({
        model: 'ollama/qwen:27b',
        system: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }],
        messages: [{ role: 'user', content: 'x' }, { role: 'system', content: 'C' }],
      }),
    }).then((response) => response.text());
    expect(ollama.seen.body).toMatchObject({ system: 'A\n\nB\n\nC', messages: [{ role: 'user', content: 'x' }] });
  });

  it('laisse intact un corps sans system', () => {
    const body: Record<string, unknown> = { messages: [{ role: 'user', content: 'x' }] };
    normalizeSystem(body);
    expect(body).toEqual({ messages: [{ role: 'user', content: 'x' }] });
  });
});
