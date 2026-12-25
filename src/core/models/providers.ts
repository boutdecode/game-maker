/**
 * Fournisseurs des modèles de langage des agents. Chaque rôle a son fournisseur et son modèle :
 * - anthropic : Claude, par le CLI `claude` et son authentification ;
 * - ollama : un modèle installé dans Ollama ;
 * - huggingface : un dépôt GGUF de Hugging Face (`org/depot:QUANT`), qu'Ollama télécharge et sert
 *   sous le nom `hf.co/org/depot:QUANT`.
 *
 * Vers le CLI et le routeur, un modèle local garde le préfixe `ollama/` (voir ollama.ts).
 */
import { OLLAMA_PREFIX } from '../agent/ollama';

export const PROVIDERS = [
  ['anthropic', 'Anthropic (Claude)'],
  ['ollama', 'Ollama (local)'],
  ['huggingface', 'Hugging Face (via Ollama)'],
] as const;

export type Provider = (typeof PROVIDERS)[number][0];

export interface ModelRef {
  provider: Provider;
  model: string;
}

export const DEFAULT_MODEL_REF: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6' };

export const CLAUDE_MODELS = [
  ['claude-sonnet-5-6', 'Sonnet 5.6'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-opus-5-6', 'Opus 5.6 (consomme beaucoup plus)'],
  ['claude-opus-5-5', 'Opus 5.5 (consomme beaucoup plus)'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
] as const;

/** Nom d'un modèle Hugging Face chez Ollama. */
export const HF_HOST = 'hf.co/';

/** Dépôt GGUF, avec ou sans quantisation : `org/depot` ou `org/depot:Q4_K_M`. */
const HF_REPO = /^[\w.-]+\/[\w.-]+(:[\w.-]+)?$/;

/** Nom à donner à Ollama : le dépôt Hugging Face passe par `hf.co/`. */
export function ollamaTag(ref: ModelRef): string {
  return ref.provider === 'huggingface' ? HF_HOST + ref.model : ref.model;
}

/** Servis par Ollama, sur la machine ou le réseau : ne coûtent rien. */
export const isLocal = (ref: ModelRef): boolean => ref.provider !== 'anthropic';

/** Nom transmis au CLI et au routeur : `claude-…`, ou `ollama/<nom chez Ollama>`. */
export function servedName(ref: ModelRef): string {
  return isLocal(ref) ? OLLAMA_PREFIX + ollamaTag(ref) : ref.model;
}

export function isValidRef(ref: unknown): ref is ModelRef {
  if (typeof ref !== 'object' || ref === null) return false;
  const { provider, model } = ref as Partial<ModelRef>;
  if (typeof model !== 'string' || !model.trim()) return false;
  if (provider === 'anthropic') return model.startsWith('claude-');
  if (provider === 'ollama') return !model.startsWith(HF_HOST) && !/\s/.test(model);
  if (provider === 'huggingface') return HF_REPO.test(model);
  return false;
}

export function refLabel(ref: ModelRef): string {
  if (ref.provider === 'anthropic') return CLAUDE_MODELS.find(([id]) => id === ref.model)?.[1].replace(/ \(.*\)$/, '') ?? ref.model;
  return ref.model;
}

/** Retrouve le fournisseur d'un modèle Ollama installé : `hf.co/…` vient de Hugging Face. */
export function refOfOllamaTag(tag: string): ModelRef {
  return tag.startsWith(HF_HOST) ? { provider: 'huggingface', model: tag.slice(HF_HOST.length) } : { provider: 'ollama', model: tag };
}

/** Ancien format, une chaîne : `claude-…` ou `ollama/<nom>`. */
export function migrateModel(model: unknown): ModelRef | undefined {
  if (isValidRef(model)) return model;
  if (typeof model !== 'string' || !model) return undefined;
  if (model.startsWith(OLLAMA_PREFIX)) return refOfOllamaTag(model.slice(OLLAMA_PREFIX.length));
  return { provider: 'anthropic', model };
}

export const sameRef = (a: ModelRef | undefined, b: ModelRef | undefined): boolean =>
  a?.provider === b?.provider && a?.model === b?.model;
