/**
 * Banc d'évaluation : une fiche de jeu de référence va de la création du projet au jeu, sans personne au clavier
 * (réponses aux questions et validation du plan automatiques), puis l'application mesure ce qui en sort.
 * C'est ce qui permet de dire si un changement de consigne, de modèle ou de méthode produit de meilleurs jeux.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { listCaptures } from './captures';
import { briefPrompt, type Brief } from './brief';
import { projectHealth, type Health } from './agent/health';
import { readState, runRequest, type AgentEvent, type Request } from './agent/session';
import { agentTokens, RUNS_DIR, type RunUsage } from './agent/usage';
import { ProjectRegistry, type GameKind } from './project/registry';

export interface EvalBrief extends Brief {
  id: string;
  kind: GameKind;
  /** La demande faite au chef de projet une fois la fiche écrite. */
  request: string;
  /** Réponse donnée à toutes les questions du chef de projet ; à défaut, il choisit lui-même. */
  answers?: string;
}

export interface EvalResult {
  id: string;
  dir: string;
  ok: boolean;
  /** Ce qui a interrompu le déroulé, s'il ne va pas au bout. */
  error?: string;
  health?: Health;
  /** godot_check sans erreur et tous les scénarios au vert (s'il y en a). */
  playable: boolean;
  costUsd: number;
  tokens: number;
  durationMs: number;
  /** Demandes faites (fiche, questions, plan, exécution). */
  requests: number;
  denied: number;
  captures: number;
  /** Plus grand contexte relu par chaque rôle, sur toutes les demandes. */
  maxContext: Record<string, number>;
  /** Note humaine de 1 à 5, à remplir en regardant les captures. */
  score: number | null;
}

export interface EvalOptions {
  /** Dossier où créer les projets (un sous-dossier par fiche). */
  workDir: string;
  /** Champs communs à toutes les demandes : CLI, outils, modèles, budget… */
  base: Omit<Request, 'project' | 'role' | 'prompt' | 'onEvent'>;
  onEvent?: (brief: string, event: AgentEvent) => void;
  /** Tours de questions et de remarques avant d'abandonner la planification. */
  maxPlanningRounds?: number;
}

const DEFAULT_ANSWER = 'Choisis toi-même, au plus simple pour un prototype jouable.';

/** Fiches de référence d'un dossier (un JSON par fiche), triées. */
export function loadBriefs(dir: string): EvalBrief[] {
  return readdirSync(dir).filter((file) => file.endsWith('.json')).sort().map((file) => {
    const brief = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as EvalBrief;
    const missing = (['id', 'kind', 'genre', 'style', 'description', 'request'] as const).filter((key) => typeof brief[key] !== 'string' || !brief[key].trim());
    if (missing.length || (brief.kind !== '2d' && brief.kind !== '3d')) throw new Error(`${file} : fiche invalide (${missing.join(', ') || 'kind'}).`);
    return brief;
  });
}

/** Tokens et contexte maximal par rôle, d'après les bilans écrits par chaque demande. */
function usageOf(dir: string): { tokens: number; maxContext: Record<string, number> } {
  const runsDir = path.join(dir, RUNS_DIR);
  const maxContext: Record<string, number> = {};
  let tokens = 0;
  if (!existsSync(runsDir)) return { tokens, maxContext };
  for (const file of readdirSync(runsDir).filter((name) => name.endsWith('.json'))) {
    const run = JSON.parse(readFileSync(path.join(runsDir, file), 'utf8')) as RunUsage;
    for (const [role, agent] of Object.entries(run.agents)) {
      tokens += agentTokens(agent);
      maxContext[role] = Math.max(maxContext[role] ?? 0, agent.maxContext);
    }
  }
  return { tokens, maxContext };
}

/** Déroule une fiche : création, AGENTS.md et wiki, plan du chef de projet, exécution, puis mesures. */
export async function evaluateBrief(brief: EvalBrief, options: EvalOptions): Promise<EvalResult> {
  const started = Date.now();
  const registry = new ProjectRegistry(path.join(options.workDir, '.registry'));
  const project = await registry.create(brief.id, brief.kind, path.join(options.workDir, brief.id));
  let costUsd = 0;
  let requests = 0;
  let denied = 0;
  let error: string | undefined;

  const ask = async (role: Request['role'], prompt: string, extra: Partial<Request> = {}): Promise<boolean> => {
    requests++;
    let ok = false;
    await runRequest({
      ...options.base, project, role, prompt, ...extra,
      onEvent: (event) => {
        if (event.type === 'done') {
          costUsd += event.costUsd;
          ok = event.ok;
          if (!event.ok) error = event.error;
        }
        if (event.type === 'denied') denied++;
        options.onEvent?.(brief.id, event);
      },
    });
    return ok;
  };

  try {
    if (!await ask('developer', briefPrompt(brief))) throw new Error(`Fiche : ${error ?? 'échec'}`);
    let ready = await ask('director', brief.request, { mode: 'plan' });
    for (let round = 0; ready && round < (options.maxPlanningRounds ?? 3); round++) {
      const pending = readState(project.dir).plan;
      if (pending?.plan && !pending.questions) break;
      if (!pending?.questions) throw new Error('Le chef de projet n’a proposé ni questions ni plan.');
      ready = await ask('director', brief.answers ?? DEFAULT_ANSWER, { mode: 'plan' });
    }
    const plan = readState(project.dir).plan?.plan;
    if (!ready) throw new Error(`Planification : ${error ?? 'échec'}`);
    if (!plan) throw new Error('Aucun plan proposé après les questions.');
    if (!await ask('director', '', { approved: plan })) throw new Error(`Exécution : ${error ?? 'échec'}`);
    error = undefined;
  } catch (failure) {
    error = (failure as Error).message;
  }

  const health = await projectHealth(options.base.tools.godot, project.dir).catch(() => undefined);
  const usage = usageOf(project.dir);
  return {
    id: brief.id,
    dir: project.dir,
    ok: error === undefined,
    ...(error ? { error } : {}),
    health,
    playable: Boolean(health?.ok && (!health.acceptance || health.acceptance.passed === health.acceptance.total)),
    costUsd,
    tokens: usage.tokens,
    durationMs: Date.now() - started,
    requests,
    denied,
    captures: listCaptures(project.dir).length,
    maxContext: usage.maxContext,
    score: null,
  };
}

export interface EvalSummary {
  variant: string;
  date: string;
  briefs: number;
  completed: number;
  playable: number;
  /** Scénarios au vert sur l'ensemble des fiches. */
  scenarios: { passed: number; total: number };
  costUsd: number;
  tokens: number;
  results: EvalResult[];
}

export function summarize(variant: string, results: EvalResult[]): EvalSummary {
  const sum = (pick: (result: EvalResult) => number) => results.reduce((total, result) => total + pick(result), 0);
  return {
    variant,
    date: new Date().toISOString(),
    briefs: results.length,
    completed: results.filter((result) => result.ok).length,
    playable: results.filter((result) => result.playable).length,
    scenarios: { passed: sum((result) => result.health?.acceptance?.passed ?? 0), total: sum((result) => result.health?.acceptance?.total ?? 0) },
    costUsd: sum((result) => result.costUsd),
    tokens: sum((result) => result.tokens),
    results,
  };
}
