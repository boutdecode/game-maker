import { STUDIO_METHODS, type Bridge, type StudioApi, type StudioEvent } from '../../shared/api';

/** Appel d'une méthode du service par le serveur web (src/main/web.ts). */
async function call(method: string, args: unknown[], body?: BodyInit, query = ''): Promise<unknown> {
  const response = await fetch(`/api/${method}${query}`, {
    method: 'POST',
    headers: { 'content-type': body ? 'application/octet-stream' : 'application/json' },
    body: body ?? JSON.stringify(args),
  });
  const reply = await response.json().catch(() => null) as { result?: unknown; error?: string } | null;
  if (!response.ok || !reply) throw new Error(reply?.error ?? `Le serveur a répondu ${response.status}.`);
  return reply.result;
}

/** Envoie les fichiers au serveur et rend leurs chemins de son côté. */
const upload = (files: File[]) =>
  Promise.all(files.map((file) => call('upload', [], file, `?name=${encodeURIComponent(file.name)}`) as Promise<string>));

/** Fait choisir des fichiers au navigateur ; rien si l'utilisateur annule. */
function chooseFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.fbx,.gltf,.glb,.obj,.blend,.png,.jpg,.jpeg,.webp,.svg,.wav,.ogg,.mp3';
    input.addEventListener('change', () => resolve([...input.files ?? []]));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

const unavailable = () => Promise.reject(new Error('Indisponible depuis un navigateur : le dossier est sur la machine qui fait tourner Game Maker.'));

/** Le pont de l'interface quand elle est servie par le mode web plutôt que par Electron. */
export function webBridge(): Bridge {
  const listeners = new Set<(event: StudioEvent) => void>();
  let source: EventSource | null = null;

  const studio = Object.fromEntries(
    Object.keys(STUDIO_METHODS).map((method) => [method, (...args: unknown[]) => call(method, args)]),
  ) as unknown as StudioApi;

  const extras: Omit<Bridge, keyof StudioApi> = {
    web: true,
    onEvent(listener) {
      listeners.add(listener);
      if (!source) {
        // EventSource se reconnecte seul si le serveur redémarre.
        source = new EventSource('/api/events');
        source.onmessage = (message) => {
          const event = JSON.parse(message.data as string) as StudioEvent;
          for (const each of listeners) each(event);
        };
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          source?.close();
          source = null;
        }
      };
    },
    // Un navigateur ne voit pas les dossiers de la machine qui fait tourner le service.
    pickDirectory: async () => window.prompt('Chemin du dossier sur la machine qui fait tourner Game Maker :')?.trim() || null,
    pickAssets: async () => upload(await chooseFiles()),
    filesForDrop: upload,
    openCapturesFolder: unavailable,
    openProjectFolder: unavailable,
  };
  return { ...studio, ...extras };
}
