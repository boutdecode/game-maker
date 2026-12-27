/**
 * Scénarios d'acceptation : le critère de « terminé » d'une règle du jeu, écrit avant le code.
 * Un fichier JSON par scénario dans tests/acceptance/, joué par play.gd ; ses étapes `expect` le font réussir ou échouer.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from './paths';
import type { Godot, Step } from './tools/godot';
import { parseSteps } from './tools/steps';

export const ACCEPTANCE_DIR = 'tests/acceptance';

export interface ScenarioResult {
  /** Chemin relatif au projet. */
  file: string;
  description: string;
  ok: boolean;
  /** Étapes en échec et erreurs du jeu ; vide si le scénario passe. */
  failures: string[];
}

export interface AcceptanceReport {
  total: number;
  passed: number;
  results: ScenarioResult[];
}

/** Scénarios du projet, triés. */
export function listScenarios(projectDir: string): string[] {
  const found: string[] = [];
  const walk = (relative: string) => {
    const dir = path.join(projectDir, relative);
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && entry.name.endsWith('.json')) found.push(child);
    }
  };
  walk(ACCEPTANCE_DIR);
  return found;
}

interface Scenario {
  description: string;
  scene?: string;
  steps: Step[];
}

/** Lit et valide un scénario ; rend la raison de son refus. */
function readScenario(projectDir: string, file: string): Scenario | string {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolveInside(projectDir, file), 'utf8'));
  } catch (error) {
    return `fichier illisible : ${(error as Error).message}`;
  }
  const data = (raw ?? {}) as { description?: unknown; scene?: unknown; steps?: unknown };
  if (typeof data !== 'object' || Array.isArray(data)) return 'attendu : { "description", "scene"?, "steps" }';
  if (data.scene !== undefined && typeof data.scene !== 'string') return '« scene » doit être un chemin de scène';
  const parsed = parseSteps(data.steps);
  if ('error' in parsed) return parsed.error;
  // Un scénario d'acceptation vérifie par des expect : les captures ne servent qu'à l'œil et demandent un écran.
  const steps = parsed.steps.filter((step) => !('shot' in step));
  if (!steps.some((step) => 'expect' in step)) return 'aucune étape expect : le scénario ne vérifierait rien';
  return { description: typeof data.description === 'string' ? data.description : '', scene: data.scene as string | undefined, steps };
}

/** Joue les scénarios (tous, ou ceux de `only`) un par un ; `onScenario` est prévenu avant chacun. */
export async function runAcceptance(
  godot: Godot, projectDir: string, only?: readonly string[], onScenario?: (number: number, total: number, file: string) => void,
): Promise<AcceptanceReport> {
  const files = listScenarios(projectDir).filter((file) => !only?.length || only.some((wanted) => file === wanted || file === `${ACCEPTANCE_DIR}/${wanted}` || path.basename(file, '.json') === wanted));
  const results: ScenarioResult[] = [];
  for (const [index, file] of files.entries()) {
    onScenario?.(index + 1, files.length, file);
    const scenario = readScenario(projectDir, file);
    if (typeof scenario === 'string') {
      results.push({ file, description: '', ok: false, failures: [`Scénario invalide : ${scenario}`] });
      continue;
    }
    try {
      const played = await godot.play(scenario.steps, scenario.scene);
      results.push({ file, description: scenario.description, ok: played.ok, failures: played.errors });
    } catch (error) {
      results.push({ file, description: scenario.description, ok: false, failures: [(error as Error).message] });
    }
  }
  return { total: results.length, passed: results.filter((result) => result.ok).length, results };
}

const MAX_FAILURES = 5;

/** Compte rendu en texte, court : seuls les échecs sont détaillés. */
export function formatAcceptance(report: AcceptanceReport): string {
  if (!report.total) return `Aucun scénario d'acceptation dans ${ACCEPTANCE_DIR}/.`;
  const lines = [`Scénarios d'acceptation : ${report.passed}/${report.total} passent.`];
  for (const result of report.results) {
    const name = `${result.file}${result.description ? ` (${result.description})` : ''}`;
    if (result.ok) {
      lines.push(`✓ ${name}`);
      continue;
    }
    lines.push(`✗ ${name}`);
    for (const failure of result.failures.slice(0, MAX_FAILURES)) lines.push(`    ${failure}`);
    if (result.failures.length > MAX_FAILURES) lines.push(`    … et ${result.failures.length - MAX_FAILURES} de plus`);
  }
  return lines.join('\n');
}
