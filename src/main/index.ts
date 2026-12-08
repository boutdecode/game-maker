import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { findTexture } from '../core/library/dependencies';
import { dataDir, resolveInside } from '../core/paths';
import { STUDIO_METHODS, type StudioApi } from '../shared/api';
import { Studio } from './studio';

const here = path.dirname(fileURLToPath(import.meta.url));

// gm-asset://project/<chemin> et gm-asset://library/<chemin> : aperçus des assets.
protocol.registerSchemesAsPrivileged([
  { scheme: 'gm-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary',
};

let window: BrowserWindow | null = null;
const studio = new Studio(dataDir, (event) => {
  if (window && !window.isDestroyed()) window.webContents.send('studio:event', event);
});

function createWindow(): void {
  window = new BrowserWindow({
    width: 1500,
    height: 920,
    backgroundColor: '#16181d',
    title: 'Game Maker',
    icon: path.join(here, '../../resources/icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // L'interface ne navigue jamais ailleurs.
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const dev = process.env.ELECTRON_RENDERER_URL;
  if (dev) void window.loadURL(dev);
  else void window.loadFile(path.join(here, '../renderer/index.html'));
}

function ipc(channel: string, run: (...args: never[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== window?.webContents) throw new Error('Appel refusé.');
    return run(...(args as never[]));
  });
}

void app.whenReady().then(() => {
  protocol.handle('gm-asset', async (request) => {
    try {
      const url = new URL(request.url);
      const root = url.host === 'project' ? studio.projectRoot() : url.host === 'library' ? await studio.libraryRoot() : null;
      if (!root) return new Response(null, { status: 404 });
      let file: string | null = resolveInside(root, `.${decodeURIComponent(url.pathname)}`);
      if (!existsSync(file) || !statSync(file).isFile()) {
        // Un modèle venu d'ailleurs désigne souvent sa texture au mauvais endroit : on la cherche par son nom.
        const image = /\.(png|jpe?g|webp|bmp)$/i.test(file);
        file = image ? findTexture(path.dirname(file), path.basename(file), realpathSync(root)) : null;
      }
      if (!file) return new Response(null, { status: 404 });
      const response = await net.fetch(pathToFileURL(file).href);
      return new Response(response.body, {
        headers: {
          'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        },
      });
    } catch {
      return new Response(null, { status: 403 });
    }
  });

  for (const method of Object.keys(STUDIO_METHODS) as (keyof StudioApi)[]) {
    ipc(`studio:${method}`, (studio[method] as (...args: never[]) => unknown).bind(studio));
  }
  ipc('dialog:directory', async () => {
    const result = await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  ipc('dialog:assets', async () => {
    const result = await dialog.showOpenDialog(window!, {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Assets', extensions: ['fbx', 'gltf', 'glb', 'obj', 'blend', 'png', 'jpg', 'jpeg', 'webp', 'svg', 'wav', 'ogg', 'mp3'] },
        { name: 'Tous les fichiers', extensions: ['*'] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  const openFolder = async (dir: string) => {
    const failure = await shell.openPath(dir);
    if (failure) throw new Error(failure);
  };
  ipc('shell:captures', () => openFolder(studio.capturesDir()));
  ipc('shell:project', () => openFolder(studio.projectRoot()!));

  createWindow();
});

let quitting = false;
let disposed = false;
app.on('before-quit', (event) => {
  if (disposed) return;
  // Un second « quitter » ne doit pas couper la dernière sauvegarde.
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  void studio.dispose().finally(() => {
    disposed = true;
    app.quit();
  });
});
app.on('window-all-closed', () => app.quit());
