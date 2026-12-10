import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWebServer, type WebServer, type WebStudio } from '../src/main/web';
import { temp } from './helpers';

describe('serveur web', () => {
  const renderer = temp('gm-renderer-');
  const project = temp('gm-project-');
  const uploads = path.join(temp('gm-uploads-'), 'uploads');
  const calls: unknown[][] = [];
  const studio: WebStudio = {
    projectRoot: () => project,
    libraryRoot: async () => null,
    renameChat: async (...args: unknown[]) => { calls.push(args); },
    folder: async () => { throw new Error('Aucun projet ouvert.'); },
  } as WebStudio;
  let web: WebServer;
  let base: string;

  beforeAll(async () => {
    writeFileSync(path.join(renderer, 'index.html'), '<html>interface</html>');
    mkdirSync(path.join(renderer, 'assets'));
    writeFileSync(path.join(renderer, 'assets/app.js'), 'console.log(1)');
    writeFileSync(path.join(project, 'icone.svg'), '<svg/>');
    web = createWebServer({ studio, rendererDir: renderer, uploadsDir: uploads });
    await new Promise<void>((resolve) => web.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    web.server.closeAllConnections();
    web.server.close();
  });

  const post = (method: string, body: unknown) =>
    fetch(`${base}/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('appelle les méthodes du service', async () => {
    const response = await post('renameChat', ['main', 'Titre', null]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    // null redevient undefined, pour que les paramètres par défaut s'appliquent.
    expect(calls).toEqual([['main', 'Titre', undefined]]);
  });

  it('rend les erreurs du service', async () => {
    const response = await post('folder', ['']);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Aucun projet ouvert.' });
  });

  it('refuse les méthodes inconnues', async () => {
    expect((await post('constructor', [])).status).toBe(404);
    expect((await post('status', [])).status).toBe(404);
  });

  it('diffuse les événements', async () => {
    const response = await fetch(`${base}/api/events`);
    const reader = response.body!.getReader();
    await reader.read();
    web.broadcast({ type: 'files', projectId: 'p1' });
    let text = '';
    while (!text.includes('\n\n', text.indexOf('data:'))) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain(`data: ${JSON.stringify({ type: 'files', projectId: 'p1' })}`);
    await reader.cancel();
  });

  it('sert l’interface', async () => {
    expect(await (await fetch(`${base}/`)).text()).toBe('<html>interface</html>');
    const script = await fetch(`${base}/assets/app.js`);
    expect(script.headers.get('content-type')).toContain('text/javascript');
    expect((await fetch(`${base}/assets/absent.js`)).status).toBe(404);
    expect((await fetch(`${base}/..%2f..%2f..%2fetc%2fpasswd`)).status).toBe(403);
  });

  it('sert les assets du projet', async () => {
    const response = await fetch(`${base}/asset/project/icone.svg`);
    expect(response.headers.get('content-type')).toBe('image/svg+xml');
    expect(await response.text()).toBe('<svg/>');
    expect((await fetch(`${base}/asset/library/icone.svg`)).status).toBe(404);
    expect((await fetch(`${base}/asset/project/%2e%2e%2fsecret`)).status).toBe(403);
  });

  it('reçoit les fichiers envoyés', async () => {
    const response = await fetch(`${base}/api/upload?name=${encodeURIComponent('../caisse.fbx')}`, { method: 'POST', body: 'données' });
    const { result } = await response.json() as { result: string };
    expect(path.basename(result)).toBe('caisse.fbx');
    expect(result.startsWith(uploads)).toBe(true);
    expect(readFileSync(result, 'utf8')).toBe('données');
  });
});
