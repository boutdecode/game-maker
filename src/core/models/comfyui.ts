/**
 * Client du serveur ComfyUI (local ou distant, avec GPU) : état, nœuds et modèles installés,
 * exécution d'un workflow au format API et récupération de ses fichiers.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export const DEFAULT_COMFYUI_URL = 'http://127.0.0.1:8188';

/** Dossiers de models/ que l'écran Modèles liste. */
export const COMFY_FOLDERS = ['checkpoints', 'diffusion_models', 'vae', 'text_encoders', 'clip', 'loras'] as const;

export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }>;

type InputSpec = [unknown, { default?: unknown }?];
export interface NodeInfo {
  input?: { required?: Record<string, InputSpec>; optional?: Record<string, InputSpec>; hidden?: Record<string, unknown> };
}
export type ObjectInfo = Record<string, NodeInfo>;

export interface OutputFile {
  filename: string;
  subfolder: string;
  type: string;
}

export function isHttpUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

const unreachable = (url: string) => new Error(`ComfyUI ne répond pas sur ${url}. Lancez-le (python main.py --listen) ou corrigez son adresse.`);

async function call(url: string, route: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(new URL(route, url), { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (init.signal?.aborted) throw new Error('Génération interrompue.', { cause: error });
    if ((error as Error).name === 'TimeoutError') throw new Error(`ComfyUI ne répond pas à temps (${url}${route}).`, { cause: error });
    throw unreachable(url);
  }
  return response;
}

async function json<T>(url: string, route: string, timeoutMs?: number): Promise<T> {
  const response = await call(url, route, {}, timeoutMs);
  if (!response.ok) throw new Error(`ComfyUI a répondu ${response.status} sur ${route}.`);
  return (await response.json()) as T;
}

/** Carte graphique annoncée par ComfyUI, ou une erreur s'il ne répond pas. */
export async function comfyStatus(url: string): Promise<{ devices: string[] }> {
  const stats = await json<{ devices?: { name?: string; type?: string; vram_total?: number }[] }>(url, '/system_stats', 5000);
  return {
    devices: (stats.devices ?? []).map((device) => `${device.name ?? device.type ?? 'appareil'}${device.vram_total ? ` (${Math.round(device.vram_total / 2 ** 30)} Go)` : ''}`),
  };
}

export const objectInfo = (url: string): Promise<ObjectInfo> => json<ObjectInfo>(url, '/object_info', 30_000);

/** Fichiers d'un dossier de models/ ; un dossier que ComfyUI ne connaît pas est vide. */
export async function comfyModels(url: string, folder: string): Promise<string[]> {
  const response = await call(url, `/models/${encodeURIComponent(folder)}`, {}, 10_000);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`ComfyUI a répondu ${response.status} sur /models/${folder}.`);
  return ((await response.json()) as string[]).sort();
}

/**
 * Remplace les marqueurs « {{nom}} » du modèle de workflow. Une valeur qui occupe toute la
 * chaîne garde son type (un nombre reste un nombre) ; un marqueur inconnu est une erreur.
 */
export function fillWorkflow(template: Workflow, values: Record<string, string | number>): Workflow {
  const fill = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const whole = /^\{\{(\w+)\}\}$/.exec(value);
      if (whole) {
        if (!(whole[1]! in values)) throw new Error(`Marqueur inconnu dans le workflow : {{${whole[1]}}}`);
        return values[whole[1]!];
      }
      return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
        if (!(name in values)) throw new Error(`Marqueur inconnu dans le workflow : {{${name}}}`);
        return String(values[name]);
      });
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, fill(inner)]));
    return value;
  };
  return fill(template) as Workflow;
}

/** Valeur par défaut d'une entrée : celle déclarée, ou le premier choix d'une liste. */
function defaultOf(spec: InputSpec): unknown {
  const [type, options] = spec;
  if (options && 'default' in options) return options.default;
  if (Array.isArray(type) && type.length > 0) return type[0];
  return undefined;
}

/**
 * Accorde le workflow aux nœuds installés : les entrées réglables absentes prennent leur valeur
 * par défaut, celles que le nœud ne connaît pas sont retirées. Rend aussi les nœuds manquants.
 */
export function adaptWorkflow(workflow: Workflow, info: ObjectInfo): { workflow: Workflow; missing: string[] } {
  const missing = new Set<string>();
  const adapted: Workflow = {};
  for (const [id, node] of Object.entries(workflow)) {
    const spec = info[node.class_type];
    if (!spec) {
      missing.add(node.class_type);
      adapted[id] = node;
      continue;
    }
    const required = spec.input?.required ?? {};
    const optional = spec.input?.optional ?? {};
    const inputs: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(node.inputs)) {
      if (name in required || name in optional) inputs[name] = value;
    }
    for (const [name, input] of Object.entries(required)) {
      if (name in inputs) continue;
      const fallback = defaultOf(input);
      if (fallback !== undefined) inputs[name] = fallback;
    }
    adapted[id] = { ...node, inputs };
  }
  return { workflow: adapted, missing: [...missing] };
}

/** Nœuds requis par un workflow et absents du serveur. */
export const missingNodes = (classes: string[], info: ObjectInfo): string[] => classes.filter((name) => !info[name]);

/** Envoie une image dans input/ de ComfyUI ; rend le nom à donner à LoadImage. */
export async function uploadImage(url: string, data: Buffer, name: string): Promise<string> {
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(data)]), name);
  form.append('subfolder', 'gamemaker');
  form.append('overwrite', 'true');
  const response = await call(url, '/upload/image', { method: 'POST', body: form }, 60_000);
  if (!response.ok) throw new Error(`ComfyUI refuse l’image (${response.status}).`);
  const saved = (await response.json()) as { name: string; subfolder?: string };
  return saved.subfolder ? `${saved.subfolder}/${saved.name}` : saved.name;
}

interface PromptError {
  error?: { message?: string; details?: string };
  node_errors?: Record<string, { class_type?: string; errors?: { message?: string; details?: string }[] }>;
}

function describeError(body: PromptError): string {
  const nodes = Object.values(body.node_errors ?? {}).flatMap((node) =>
    (node.errors ?? []).map((error) => `${node.class_type ?? 'nœud'} : ${error.message ?? ''}${error.details ? ` (${error.details})` : ''}`));
  return [body.error?.message, ...nodes].filter(Boolean).join('\n') || 'workflow refusé';
}

type History = Record<string, {
  outputs?: Record<string, Record<string, unknown>>;
  status?: { status_str?: string; completed?: boolean; messages?: [string, { exception_message?: string; node_type?: string }][] };
}>;

/** Exécute le workflow et rend ses sorties, nœud par nœud. */
export async function runWorkflow(
  url: string, workflow: Workflow, options: { signal?: AbortSignal; timeoutMs?: number; pollMs?: number } = {},
): Promise<Record<string, Record<string, unknown>>> {
  const response = await call(url, '/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: randomUUID() }),
    signal: options.signal,
  }, 30_000);
  const body = (await response.json().catch(() => ({}))) as PromptError & { prompt_id?: string };
  if (!response.ok || !body.prompt_id) throw new Error(`ComfyUI refuse le workflow :\n${describeError(body)}`);
  const id = body.prompt_id;
  const deadline = Date.now() + (options.timeoutMs ?? 15 * 60_000);
  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      await call(url, '/interrupt', { method: 'POST' }).catch(() => undefined);
      throw new Error('Génération interrompue.');
    }
    const history = await json<History>(url, `/history/${id}`);
    const entry = history[id];
    if (entry?.status?.status_str === 'error') {
      const failure = entry.status.messages?.find(([kind]) => kind === 'execution_error')?.[1];
      throw new Error(`ComfyUI a échoué${failure ? ` (${failure.node_type}) : ${failure.exception_message}` : '.'}`);
    }
    if (entry?.status?.completed || (entry?.outputs && entry.status?.status_str === 'success')) return entry.outputs ?? {};
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1000));
  }
  await call(url, '/interrupt', { method: 'POST' }).catch(() => undefined);
  throw new Error('ComfyUI n’a pas terminé à temps.');
}

/**
 * Fichiers produits, dans toutes les sorties : objets { filename, subfolder, type } (images,
 * maillages) ou chemins renvoyés en texte par certains nœuds 3D (glb_path…).
 */
export function outputFiles(outputs: Record<string, Record<string, unknown>>): OutputFile[] {
  const found: OutputFile[] = [];
  const visit = (value: unknown) => {
    if (typeof value === 'string') {
      if (!/\.(glb|gltf|obj|ply|png|jpe?g|webp)$/i.test(value)) return;
      // Un chemin absolu sous output/ se relit par /view, relatif à ce dossier.
      const normalized = value.split(path.sep).join('/');
      const inside = normalized.includes('/output/') ? normalized.slice(normalized.lastIndexOf('/output/') + 8) : normalized;
      found.push({ filename: path.posix.basename(inside), subfolder: path.posix.dirname(inside) === '.' ? '' : path.posix.dirname(inside), type: 'output' });
      return;
    }
    if (Array.isArray(value)) return value.forEach(visit);
    if (value && typeof value === 'object') {
      const file = value as Partial<OutputFile>;
      if (typeof file.filename === 'string') {
        found.push({ filename: file.filename, subfolder: file.subfolder ?? '', type: file.type ?? 'output' });
        return;
      }
      Object.values(value).forEach(visit);
    }
  };
  Object.values(outputs).forEach(visit);
  // Les aperçus temporaires ne sont pas des résultats.
  return found.filter((file) => file.type !== 'temp');
}

export async function fetchOutput(url: string, file: OutputFile, signal?: AbortSignal): Promise<Buffer> {
  const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type });
  const response = await call(url, `/view?${query}`, { signal }, 120_000);
  if (!response.ok) throw new Error(`ComfyUI ne rend pas ${file.filename} (${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}
