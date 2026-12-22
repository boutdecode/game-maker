/**
 * Banc d'évaluation : npm run eval -- [--only id,id] [--variant nom] [--budget usd] [--model id] [--workflow milestones|cascade] [--idle minutes]
 * Chaque fiche de eval/briefs/ va de la création du projet au jeu, sans personne au clavier ;
 * le bilan est écrit dans eval/results/<date>-<variante>.json. Consomme du budget Claude, comme l'application.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { claudeAuth, locateClaude } from '../src/core/agent/claude';
import { roleTitle, ROLES, WORKFLOWS, type Workflow } from '../src/core/agent/roles';
import { evaluateBrief, loadBriefs, summarize, type EvalResult } from '../src/core/eval';
import { appRoot } from '../src/core/paths';
import { locateTools } from '../src/core/tools/locate';

const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    variant: { type: 'string', default: 'reference' },
    budget: { type: 'string', default: '5' },
    model: { type: 'string' },
    workflow: { type: 'string', default: 'milestones' },
    idle: { type: 'string', default: '10' },
    briefs: { type: 'string', default: path.join(appRoot, 'eval/briefs') },
  },
});

async function main(): Promise<void> {
  const claude = locateClaude();
  const auth = await claudeAuth(claude);
  if (!auth.loggedIn) throw new Error('Claude Code n’est pas connecté : lancez « claude auth login ».');
  const budget = Number(values.budget);
  if (!(budget > 0)) throw new Error('Budget invalide.');
  const idle = Number(values.idle);
  if (!(idle >= 0)) throw new Error('Délai d’inactivité invalide.');
  const workflow = values.workflow as Workflow;
  if (!WORKFLOWS.some(([id]) => id === workflow)) throw new Error(`Méthode inconnue : ${workflow} (milestones ou cascade).`);
  const only = values.only?.split(',').map((id) => id.trim()).filter(Boolean);
  const briefs = loadBriefs(values.briefs!).filter((brief) => !only?.length || only.includes(brief.id));
  if (!briefs.length) throw new Error('Aucune fiche à évaluer.');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const variant = values.variant!.replace(/[^\w-]/g, '_');
  const workDir = path.join(appRoot, 'eval/work', `${stamp}-${variant}`);
  const models = values.model ? Object.fromEntries(Object.keys(ROLES).map((id) => [id, values.model!])) : undefined;

  const results: EvalResult[] = [];
  for (const brief of briefs) {
    console.log(`\n=== ${brief.id} (${brief.kind}) ===`);
    const result = await evaluateBrief(brief, {
      workDir,
      base: { claude, tools: locateTools(), models, maxBudgetUsd: budget, workflow, idleTimeoutMs: idle * 60_000 },
      onEvent: (_id, event) => {
        if (event.type === 'tool' && !['ask_questions', 'propose_plan'].includes(event.name)) console.log(`  ${roleTitle(event.role)} → ${event.name} ${event.detail}`);
        else if (event.type === 'health') console.log(`  contrôle après ${roleTitle(event.role)} : ${event.line}`);
        else if (event.type === 'done') console.log(`  ${event.ok ? 'terminé' : `échec : ${event.error}`} (${event.costUsd.toFixed(2)} $)`);
      },
    });
    results.push(result);
    console.log(`→ ${result.playable ? 'jouable' : 'non jouable'}${result.error ? ` (${result.error})` : ''} · ${result.costUsd.toFixed(2)} $ · ${result.dir}`);
  }

  const summary = summarize(variant, results);
  const out = path.join(appRoot, 'eval/results', `${stamp}-${variant}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n${summary.playable}/${summary.briefs} jouables · scénarios ${summary.scenarios.passed}/${summary.scenarios.total} · ${summary.costUsd.toFixed(2)} $ · ${out}`);
  console.log('Regardez les captures de chaque projet et notez-le de 1 à 5 dans le champ « score » du bilan.');
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
