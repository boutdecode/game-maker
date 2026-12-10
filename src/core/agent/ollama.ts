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

/** Un modèle réglable : Claude, ou Ollama avec un nom. */
export const isKnownModel = (model: string): boolean => model.startsWith('claude-') || (isOllamaModel(model) && ollamaName(model).trim() !== '');

/**
 * Plafond de sortie par réponse. Sans lui, le CLI accorde 128k tokens à un modèle qu'il
 * ne connaît pas : un modèle local parti en boucle tourne des heures avant d'échouer.
 * 16k suffisent à un tour d'agent, gros fichier écrit compris.
 */
export const OLLAMA_MAX_OUTPUT_TOKENS = 16384;

interface Tags {
  models?: { name: string; capabilities?: string[] }[];
}

/** Modèles installés capables d'appeler des outils : les agents ne travaillent qu'avec eux. */
export async function listOllamaModels(url = DEFAULT_OLLAMA_URL, timeoutMs = 5000): Promise<string[]> {
  let response: Response;
  try {
    response = await fetch(new URL('/api/tags', url), { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new Error(`Ollama ne répond pas sur ${url}. Lancez « ollama serve ».`);
  }
  if (!response.ok) throw new Error(`Ollama a répondu ${response.status} sur ${url}.`);
  const tags = (await response.json()) as Tags;
  return (tags.models ?? [])
    // Une ancienne version d'Ollama ne déclare pas les capacités : on garde le modèle.
    .filter((model) => !model.capabilities || model.capabilities.includes('tools'))
    .map((model) => model.name)
    .sort();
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
