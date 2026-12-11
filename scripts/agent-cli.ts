import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import path from 'node:path';
import { claudeAuth, locateClaude } from '../src/core/agent/claude';
import { discardPlan, planOwner, readState, runRequest, type AgentEvent, type PlanState } from '../src/core/agent/session';
import { MODES, plans, ROLES, roleTitle, type Mode, type RoleId } from '../src/core/agent/roles';
import { AssetLibrary } from '../src/core/library/library';
import { importExternal } from '../src/core/library/external';
import { Checkpoints } from '../src/core/project/checkpoints';
import { saveHistory } from '../src/core/project/history';
import { ProjectRegistry, type GameKind } from '../src/core/project/registry';
import { locateTools } from '../src/core/tools/locate';

const USAGE = `Usage : npm run agent -- <commande>
  list
  new <nom> <2d|3d> [dossier]
  import <dossier> <2d|3d>
  ask <projet> "<demande>" [--role director|assistant|designer|developer|artist|level|sound|tester]
                           [--mode plan|edit] [--library <dossier>] [--budget <usd>] [--model <id>]
        En mode plan (par défaut pour le chef de projet), l'agent pose ses questions puis propose un plan à valider.
  approve <projet>              valider le plan en attente et le faire exécuter
  discard <projet>              abandonner le plan en attente
  asset <projet> <fichier>      importer un asset externe
  undo <projet>
  play <projet>`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    role: { type: 'string', default: 'director' },
    library: { type: 'string', default: process.env.GAME_MAKER_LIBRARY },
    budget: { type: 'string', default: '5' },
    model: { type: 'string' },
    mode: { type: 'string' },
  },
});
const [command, first, second, third] = positionals;
const registry = new ProjectRegistry();

function project(key: string | undefined) {
  const found = key ? registry.find(key) : undefined;
  if (!found) throw new Error(`Projet introuvable : ${key}`);
  return found;
}

function kind(value: string | undefined): GameKind {
  if (value !== '2d' && value !== '3d') throw new Error('Indiquez 2d ou 3d.');
  return value;
}

/** Questions puis validation du plan, au clavier. */
async function converse(dir: string, run: (prompt: string, approved?: string) => Promise<void>): Promise<void> {
  const input = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    for (;;) {
      const pending: PlanState | undefined = readState(dir).plan;
      if (pending?.questions) {
        const answers: string[] = [];
        for (const [index, { question, options }] of pending.questions.entries()) {
          console.log(`\n${index + 1}. ${question}`);
          options.forEach((option, i) => console.log(`   ${i + 1}) ${option}`));
          if (!input) continue;
          const answer = (await input.question('   Réponse (numéro ou texte libre) : ')).trim();
          answers.push(`${question}\n→ ${options[Number(answer) - 1] ?? (answer || 'à toi de choisir')}`);
        }
        if (!input) return console.log('\nRépondez avec : npm run agent -- ask <projet> "vos réponses"');
        await run(answers.join('\n\n'));
      } else if (pending?.plan) {
        console.log(`\n===== Plan proposé =====\n${pending.plan}\n========================`);
        if (!input) return console.log('\nValidez avec « approve <projet> », ou demandez des changements avec « ask ».');
        const choice = (await input.question('\n[v]alider, [a]bandonner, [p]lus tard, ou écrivez vos modifications : ')).trim();
        if (choice === 'v') return await run('', pending.plan);
        if (choice === 'a') return discardPlan(dir);
        if (choice === 'p' || !choice) return;
        await run(choice);
      } else {
        return;
      }
      if (process.exitCode) return;
    }
  } finally {
    input?.close();
  }
}

async function main(): Promise<void> {
  if (command === 'list') {
    for (const p of registry.list()) console.log(`${p.name}\t${p.kind}\t${p.dir}`);
  } else if (command === 'new' && first) {
    const created = await registry.create(first, kind(second), path.resolve(third ?? first));
    console.log(`Projet créé : ${created.dir}`);
  } else if (command === 'import' && first) {
    console.log(`Projet ajouté : ${(await registry.import(path.resolve(first), kind(second))).name}`);
  } else if (command === 'asset' && second) {
    const result = importExternal(second, project(first).dir);
    console.log(`Importé : ${result.path}`);
    if (result.missing.length) console.log(`Manquant : ${result.missing.join(', ')}`);
  } else if (command === 'undo') {
    const label = new Checkpoints(project(first).dir).undo();
    console.log(label ? `Annulé : ${label}` : 'Rien à annuler.');
    if (label) saveHistory(project(first).dir, `Annulation : ${label}`);
  } else if (command === 'play') {
    const { spawn } = await import('node:child_process');
    spawn(locateTools().godot, ['--path', project(first).dir], { stdio: 'inherit' });
  } else if (command === 'discard') {
    discardPlan(project(first).dir);
    console.log('Plan abandonné.');
  } else if ((command === 'ask' && second) || (command === 'approve' && first)) {
    const claude = locateClaude();
    const auth = await claudeAuth(claude);
    if (!auth.loggedIn) throw new Error('Claude Code n’est pas connecté : lancez « claude auth login ».');
    const subscription = auth.authMethod === 'claude.ai';
    const pending = readState(project(first).dir).plan;
    const role: RoleId = command === 'approve' ? (pending ? planOwner(pending) : 'director') : (values.role as RoleId);
    if (!(role in ROLES)) throw new Error(`Rôle inconnu : ${role}`);
    const mode = values.mode as Mode | undefined;
    if (mode !== undefined && !MODES.some(([id]) => id === mode)) throw new Error(`Mode inconnu : ${mode}`);
    const budget = Number(values.budget);
    if (!(budget > 0)) throw new Error('Budget invalide.');
    const target = project(first);
    registry.touch(target.id);
    const models = values.model
      ? Object.fromEntries(Object.keys(ROLES).map((id) => [id, values.model!]))
      : undefined;
    console.log(`Claude : ${auth.authMethod}${auth.subscriptionType ? ` (${auth.subscriptionType})` : ''}`);
    const request = {
      project: target,
      role,
      mode,
      claude,
      tools: locateTools(),
      library: values.library ? new AssetLibrary(values.library) : undefined,
      models,
      maxBudgetUsd: budget,
      onEvent: (event: AgentEvent) => {
        if (event.type === 'text') console.log(`\n[${roleTitle(event.role)}] ${event.text}`);
        else if (event.type === 'capture') console.log(`  capture : ${path.join(target.dir, event.capture.file)}`);
        else if (event.type === 'tool') {
          if (!['ask_questions', 'propose_plan'].includes(event.name)) console.log(`  ${roleTitle(event.role)} → ${event.name} ${event.detail}`);
        } else if (event.type === 'denied') console.log(`  refusé (${event.role}, ${event.name}) : ${event.reason}`);
        else if (event.type === 'done') {
          console.log(`\n${event.ok ? 'Terminé' : `Échec : ${event.error}`} (${event.costUsd.toFixed(2)} $${subscription ? ' en équivalent API, décompté de votre abonnement' : ''})`);
          if (!event.ok) process.exitCode = 1;
        }
      },
    };
    if (command === 'approve') {
      const plan = readState(target.dir).plan?.plan;
      if (!plan) throw new Error('Aucun plan en attente.');
      await runRequest({ ...request, prompt: '', approved: plan });
    } else {
      await runRequest({ ...request, prompt: second! });
      if (plans(role, mode)) await converse(target.dir, (prompt, approved) => runRequest({ ...request, mode: 'plan', prompt, approved }));
    }
  } else {
    console.log(USAGE);
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
