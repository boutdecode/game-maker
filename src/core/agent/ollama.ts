/**
 * Ollama local : il parle l'API Messages d'Anthropic, le CLI `claude` s'y branche
 * par ANTHROPIC_BASE_URL. Chaque rôle choisit son modèle : un nom préfixé par
 * `ollama/` désigne un modèle local. Quand une demande mêle Claude et Ollama,
 * le routeur (router.ts) aiguille chaque appel.
 */

export const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

export const OLLAMA_PREFIX = 'ollama/';

export const isOllamaModel = (model: string): boolean => model.startsWith(OLLAMA_PREFIX);

/** Nom du modèle chez Ollama, sans le préfixe. */
export const ollamaName = (model: string): string => (isOllamaModel(model) ? model.slice(OLLAMA_PREFIX.length) : model);

/**
 * Plafond de sortie par réponse. Sans lui, le CLI accorde 128k tokens à un modèle qu'il
 * ne connaît pas : un modèle local parti en boucle tourne des heures avant d'échouer.
 * 16k suffisent à un tour d'agent, gros fichier écrit compris.
 */
export const OLLAMA_MAX_OUTPUT_TOKENS = 16384;

interface Tags {
  models?: { name: string; size?: number; capabilities?: string[]; details?: { family?: string; parameter_size?: string; quantization_level?: string } }[];
}

/** Un modèle installé dans Ollama. */
export interface OllamaModel {
  name: string;
  /** Octets sur le disque. */
  size: number;
  /** Sait appeler des outils : les agents ne travaillent qu'avec ces modèles. */
  tools: boolean;
  /** Sait lire des images ; sans cela, une capture renvoyée à l'agent fait échouer la requête. */
  vision: boolean;
  /** Famille, taille et quantisation, quand Ollama les donne : « qwen3 · 30.5B · Q4_K_M ». */
  detail: string;
}

const unreachable = (url: string) => new Error(`Ollama ne répond pas sur ${url}. Lancez « ollama serve ».`);

async function call(url: string, route: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  let response: Response;
  try {
    response = await fetch(new URL(route, url), { ...rest, signal: rest.signal ?? (timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined) });
  } catch (error) {
    if ((error as Error).name === 'AbortError' && rest.signal?.aborted) throw new Error('Téléchargement annulé.', { cause: error });
    throw unreachable(url);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let detail = text;
    try {
      detail = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      // Réponse brute.
    }
    throw new Error(`Ollama a répondu ${response.status} sur ${url}${detail ? ` : ${detail.slice(0, 300)}` : '.'}`);
  }
  return response;
}

/** Tous les modèles installés, appel d'outils ou non. */
export async function ollamaInventory(url = DEFAULT_OLLAMA_URL, timeoutMs = 5000): Promise<OllamaModel[]> {
  const tags = (await (await call(url, '/api/tags', { timeoutMs })).json()) as Tags;
  return (tags.models ?? []).map((model) => ({
    name: model.name,
    size: model.size ?? 0,
    // Une ancienne version d'Ollama ne déclare pas les capacités : on garde le modèle.
    tools: !model.capabilities || model.capabilities.includes('tools'),
    // Capacités inconnues (ancien Ollama) : on suppose que non, le plus sûr.
    vision: model.capabilities?.includes('vision') ?? false,
    detail: [model.details?.family, model.details?.parameter_size, model.details?.quantization_level].filter(Boolean).join(' · '),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Modèles installés capables d'appeler des outils : les agents ne travaillent qu'avec eux. */
export async function listOllamaModels(url = DEFAULT_OLLAMA_URL, timeoutMs = 5000): Promise<string[]> {
  return (await ollamaInventory(url, timeoutMs)).filter((model) => model.tools).map((model) => model.name);
}

/** Avancement d'un téléchargement, de 0 à 1 quand la taille est connue. */
export type Progress = (fraction: number | null, status: string) => void;

/**
 * Télécharge un modèle : un nom de la bibliothèque Ollama (`qwen3:8b`) ou un dépôt
 * Hugging Face (`hf.co/org/depot:Q4_K_M`). Ollama répond en NDJSON, une ligne par étape.
 */
export async function pullOllamaModel(url: string, name: string, onProgress: Progress, signal?: AbortSignal): Promise<void> {
  const response = await call(url, '/api/pull', { method: 'POST', body: JSON.stringify({ model: name, stream: true }), signal });
  if (!response.body) throw new Error('Ollama n’a rien renvoyé.');
  const decoder = new TextDecoder();
  let buffer = '';
  let success = false;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as { status?: string; total?: number; completed?: number; error?: string };
    if (event.error) throw new Error(`Ollama : ${event.error}`);
    if (event.status === 'success') success = true;
    onProgress(event.total ? (event.completed ?? 0) / event.total : null, event.status ?? '');
  };
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(handle);
    }
  } catch (error) {
    if (signal?.aborted) throw new Error('Téléchargement annulé.', { cause: error });
    throw error;
  }
  handle(buffer);
  if (!success) throw new Error(`Téléchargement de ${name} interrompu.`);
}

export async function deleteOllamaModel(url: string, name: string): Promise<void> {
  await call(url, '/api/delete', { method: 'DELETE', body: JSON.stringify({ model: name }), timeoutMs: 30_000 });
}

export function isOllamaUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** Variables qui branchent le CLI sur Ollama ; `model` sert aussi à ses tâches de fond. */
export function ollamaEnv(url: string, model: string): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: url.replace(/\/+$/, ''),
    ANTHROPIC_AUTH_TOKEN: 'ollama',
    ANTHROPIC_API_KEY: '',
    // Sans alias, le CLI demanderait Haiku, Sonnet ou Opus à Ollama, qui ne les a pas.
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(OLLAMA_MAX_OUTPUT_TOKENS),
  };
}
