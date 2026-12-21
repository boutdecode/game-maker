/**
 * État du projet vérifié par l'application, pas par un agent : après chaque délégation, le chef de projet
 * lit ce que donnent vraiment godot_check et les scénarios d'acceptation, quoi qu'ait dit le rôle.
 */
import { listScenarios, runAcceptance } from '../acceptance';
import { Godot } from '../tools/godot';
import { inTurn } from './mcp';

export interface Health {
  /** godot_check sans erreur. */
  ok: boolean;
  errors: string[];
  /** Absent : aucun scénario d'acceptation. */
  acceptance?: { passed: number; total: number; failing: string[] };
}

const MAX_ERRORS = 10;

export async function projectHealth(godotBinary: string, projectDir: string): Promise<Health> {
  const godot = new Godot(godotBinary, projectDir);
  return inTurn(async () => {
    const checked = await godot.check();
    if (!listScenarios(projectDir).length) return { ok: checked.ok, errors: checked.errors };
    const report = await runAcceptance(godot, projectDir);
    return {
      ok: checked.ok,
      errors: checked.errors,
      acceptance: { passed: report.passed, total: report.total, failing: report.results.filter((result) => !result.ok).map((result) => result.file) },
    };
  });
}

export const isHealthy = (health: Health): boolean => health.ok && (!health.acceptance || health.acceptance.passed === health.acceptance.total);

/** Une ligne, pour le chat et le commit. */
export function healthLine(health: Health): string {
  const check = health.ok ? '✅ godot_check' : `❌ godot_check (${health.errors.length} erreur${health.errors.length > 1 ? 's' : ''})`;
  const scenarios = health.acceptance ? ` · ${health.acceptance.passed === health.acceptance.total ? '✅' : '❌'} scénarios ${health.acceptance.passed}/${health.acceptance.total}` : '';
  return check + scenarios;
}

/** Ce qu'apprend le chef de projet après une délégation. */
export function healthReport(health: Health): string {
  const lines = [`Contrôle de l'application après cette délégation : ${healthLine(health)}.`];
  if (health.errors.length) {
    lines.push('Erreurs de godot_check :', ...health.errors.slice(0, MAX_ERRORS).map((error) => `- ${error}`));
    if (health.errors.length > MAX_ERRORS) lines.push(`- … et ${health.errors.length - MAX_ERRORS} de plus`);
  }
  if (health.acceptance?.failing.length) lines.push(`Scénarios en échec : ${health.acceptance.failing.join(', ')}.`);
  if (!isHealthy(health)) {
    lines.push('Ne considère pas cette tâche comme terminée : renvoie ces échecs au rôle concerné, ou signale-les dans ton compte rendu.');
  }
  return lines.join('\n');
}
