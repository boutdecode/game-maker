/**
 * Quota de l'abonnement claude.ai, tel que le CLI le rapporte (commande `/usage`).
 * L'API du SDK est expérimentale : tout passe par cette seule fonction.
 */
import { query, type SDKControlGetUsageResponse } from '@anthropic-ai/claude-agent-sdk';
import { claudeEnv } from './claude';

export interface QuotaWindow {
  id: string;
  label: string;
  /** Part utilisée de la fenêtre, de 0 à 100. */
  percent: number;
  /** Heure de réinitialisation, en ISO 8601. */
  resetsAt: string | null;
}

export interface Quota {
  /** Faux hors abonnement claude.ai (clé API, Console, cloud) : aucune limite de forfait. */
  available: boolean;
  plan: string | null;
  windows: QuotaWindow[];
}

const LABELS: Record<string, string> = {
  five_hour: 'Session (5 heures)',
  seven_day: 'Semaine (tous modèles)',
  seven_day_opus: 'Semaine (Opus)',
  seven_day_sonnet: 'Semaine (Sonnet)',
  extra_usage: 'Usage supplémentaire',
};

export function toQuota(usage: Pick<SDKControlGetUsageResponse, 'subscription_type' | 'rate_limits_available' | 'rate_limits'>): Quota {
  const limits = (usage.rate_limits ?? {}) as Record<string, { utilization?: number | null; resets_at?: string | null } | null | undefined>;
  const windows = Object.entries(LABELS).flatMap(([id, label]) => {
    const window = limits[id];
    if (!window || typeof window.utilization !== 'number') return [];
    return [{ id, label, percent: Math.min(100, Math.max(0, window.utilization)), resetsAt: window.resets_at ?? null }];
  });
  return { available: usage.rate_limits_available && usage.rate_limits !== null, plan: usage.subscription_type, windows };
}

export async function readQuota(binary: string, timeoutMs = 20_000): Promise<Quota> {
  let release!: () => void;
  const closed = new Promise<void>((resolve) => { release = resolve; });
  // Aucun message n'est jamais envoyé : le CLI démarre, mais ne sollicite pas le modèle.
  const idle: AsyncIterable<never> = { [Symbol.asyncIterator]: () => ({ next: () => closed.then(() => ({ done: true as const, value: undefined })) }) };
  const session = query({ prompt: idle, options: { pathToClaudeCodeExecutable: binary, env: claudeEnv() } });
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Le quota n’a pas répondu à temps.')), timeoutMs);
    });
    const usage = await Promise.race([session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), timeout]);
    return toQuota(usage);
  } finally {
    clearTimeout(timer);
    release();
    session.close();
  }
}
