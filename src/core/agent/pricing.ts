/**
 * Estimation du coût d'un appel à partir de son `usage`, pour l'afficher pendant
 * le travail : le SDK ne donne le coût réel qu'à la fin de la demande.
 */

export interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

interface Price {
  /** $ par million de tokens. */
  input: number;
  output: number;
  cacheRead: number;
}

/** Tarifs API par modèle (préfixe de l'identifiant), du plus précis au plus général. */
const PRICES: [string, Price][] = [
  ['claude-fable-5-2', { input: 8, output: 40, cacheRead: 0.2 }],
  ['claude-fable', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-opus-5-6', { input: 4, output: 20, cacheRead: 0.2 }],
  ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.2 }],
  ['claude-opus', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-sonnet-5-6', { input: 2, output: 10, cacheRead: 0.1 }],
  ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.1 }],
  ['claude-sonnet-5', { input: 2, output: 10, cacheRead: 0.2 }],
  ['claude-sonnet', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-haiku-5-5', { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  ['claude-haiku', { input: 1, output: 5, cacheRead: 0.1 }],
];

/** Écrire dans le cache coûte 1,25 fois l'entrée. */
const CACHE_WRITE = 1.25;

const FREE: Price = { input: 0, output: 0, cacheRead: 0 };

/** Un modèle Claude inconnu est compté comme Sonnet ; un modèle local (Ollama) ne coûte rien. */
const priceOf = (model: string): Price =>
  PRICES.find(([prefix]) => model.startsWith(prefix))?.[1]
  ?? (model.startsWith('claude-') ? PRICES.find(([prefix]) => prefix === 'claude-sonnet-5-6')![1] : FREE);

/** Tokens d'un appel : entrée (cache compris) et sortie. */
export const tokensOf = (usage: Usage): number =>
  (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0);

export function estimateCost(model: string, usage: Usage): number {
  const price = priceOf(model);
  return ((usage.input_tokens ?? 0) * price.input
    + (usage.cache_creation_input_tokens ?? 0) * price.input * CACHE_WRITE
    + (usage.cache_read_input_tokens ?? 0) * price.cacheRead
    + (usage.output_tokens ?? 0) * price.output) / 1_000_000;
}
