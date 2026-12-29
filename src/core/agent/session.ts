import { query, type AgentDefinition, type HookCallback, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { saveCapture, type Capture } from '../captures';
import { Checkpoints } from '../project/checkpoints';
import { locked } from '../project/git';
import { conventional, History, saveHistory } from '../project/history';
import type { Project } from '../project/registry';
import { companions } from '../tools/files';
import type { ToolPaths } from '../tools/locate';
import type { AssetLibrary } from '../library/library';
import { resolveInside } from '../paths';
import { syncAgents } from '../wiki';
import { claudeEnv } from './claude';
import { DEFAULT_OLLAMA_URL, isOllamaModel, ollamaEnv, ollamaName } from './ollama';
import { startRouter, type Router } from './router';
import type { PipelineConfig } from '../models/pipeline';
import type { Ticket } from './coordinator';
import { checkToolUse, relative, withoutModel, STUDIO_PREFIX, SUMMARY_TOOL } from './guard';
import { studioServer, type Planning, type Question, type Summary } from './mcp';
import { estimateCost, tokensOf, type Usage } from './pricing';
import { IDLE_TIMEOUT_MS, idleMessage, Watchdog } from './watchdog';
import { saveRun, UsageLog, type Consumer } from './usage';
import { healthLine, healthReport, isHealthy, projectHealth } from './health';
import { COMPACT_WINDOW, DIRECT, directorPrompt, directPlanningPrompt, directPrompt, ideaPrompt, specsPrompt, NO_CHECK_PROMPT, NO_MODEL_PROMPT, PARALLEL_PROMPT, planningPrompt, PLANNERS, SERIAL_PROMPT, PLANNING_TOOLS, roster, STUDIO_TOOLS, SUMMARY_PROMPT, teamPrompt, plans, systemPrompt, withPipeline, type CustomAgent, type Effort, type Mode, type Role, type RoleId, type Workflow } from './roles';

export const DEFAULT_MODEL = 'claude-sonnet-5-6';
export { COMPACT_WINDOW };
const BUILTINS = ['Read', 'Write', 'Edit', 'Glob', 'Grep'];
const READ_ONLY = ['Read', 'Glob', 'Grep'];
/** Outils du CLI offerts au chat direct, en plus de ceux du studio. */
const DIRECT_BUILTINS = [...BUILTINS, 'NotebookEdit', 'Bash', 'WebFetch', 'WebSearch', 'TodoWrite'];

/** Plan en préparation : des questions attendent une réponse, ou un plan une validation. */
export interface PlanState {
  /** L'utilisateur a répondu au moins une fois : un plan peut être proposé. */
  answered: boolean;
  questions?: Question[];
  plan?: string;
  /** Branche créée pour ce plan, reprise si on le relance après un échec. */
  branch?: string;
  /** Rôle qui prépare et réalise le plan ; absent : le chef de projet. */
  role?: RoleId;
}

/** Rôle à qui appartient le plan de l'onglet. */
export const planOwner = (plan: PlanState): RoleId => plan.role ?? 'director';

/** Le plan attend l'utilisateur : réponses aux questions ou validation. */
export const isPending = (plan: PlanState | undefined): plan is PlanState => Boolean(plan?.questions || plan?.plan);

export type AgentEvent =
  | { type: 'text'; role: RoleId; text: string }
  /** `input` : entrée complète de l'outil, à déplier dans l'interface ; `at` : moment de l'appel (ISO), absent des anciens historiques. */
  | { type: 'tool'; role: RoleId; name: string; detail: string; id?: string; input?: string; at?: string }
  /** Ce que l'outil `id` a renvoyé. */
  | { type: 'result'; role: RoleId; id: string; output: string; error?: boolean }
  | { type: 'denied'; role: string; name: string; reason: string }
  | { type: 'questions'; role: RoleId; questions: Question[] }
  | { type: 'plan'; role: RoleId; plan: string }
  | { type: 'capture'; role: RoleId; capture: Capture }
  /** `context` : tokens relus par le dernier appel de l'agent principal, soit la taille de sa conversation. */
  /** `durationMs` : durée de la demande ; `tokens` : tokens consommés, sous-agents compris. */
  /** `top` : les agents qui ont le plus consommé (voir usage.ts) ; `health` : l'état du projet vérifié à la fin. */
  | { type: 'done'; ok: boolean; costUsd: number; error?: string; context?: number; durationMs?: number; tokens?: number; top?: Consumer[]; health?: string }
  /** Contrôle fait par l'application après la délégation à `role`. */
  | { type: 'health'; role: RoleId; line: string; ok: boolean }
  /** Étape du contrôle en cours par l'application ; null : terminé. Non enregistré. */
  | { type: 'checking'; step: string | null }
  /** Consommation de la demande en cours, sous-agents compris : `costUsd` est une estimation (voir pricing.ts). Non enregistré. */
  | { type: 'usage'; tokens: number; costUsd: number }
  /** Suite du raisonnement de l'agent, au fil de l'eau. Non enregistré. */
  | { type: 'thinking'; role: RoleId; text: string };

/** L'utilisateur seul passe de l'une à l'autre. */
export type SpecsPhase = 'ask' | 'write';

export interface Request {
  project: Project;
  /** Onglet de la conversation ; « main » par défaut. */
  chat?: string;
  /** Présent quand d'autres demandes peuvent travailler en même temps. */
  ticket?: Ticket;
  /** « director » prépare un plan puis délègue à l'équipe ; un autre rôle travaille seul. */
  role: RoleId;
  prompt: string;
  /** Plan validé par l'utilisateur : l'agent principal l'exécute. */
  approved?: string;
  /** Pour le chef de projet et le chat direct : préparer un plan ou agir tout de suite (voir `DEFAULT_MODES`). */
  mode?: Mode;
  /** L'onglet est celui d'une idée : en mode plan, le chef de projet la critique. */
  challenge?: boolean;
  /** Co-écriture des spécifications d'un jeu sans projet : poser des questions, ou rédiger une fois que l'utilisateur a dit stop. */
  specs?: SpecsPhase;
  /** Chemin du CLI `claude` installé (voir locateClaude). */
  claude: string;
  tools: ToolPaths;
  library?: AssetLibrary;
  /** Agents ajoutés par l'utilisateur : ils rejoignent l'équipe et peuvent travailler seuls. */
  agents?: CustomAgent[];
  /** Modèle de chaque rôle ; préfixé `ollama/`, il est servi par Ollama (voir ollama.ts). */
  models?: Partial<Record<RoleId, string>>;
  /** Adresse d'Ollama, pour les rôles sur un modèle local (absent : DEFAULT_OLLAMA_URL). */
  ollama?: { url: string };
  /** Routeur d'une demande qui mêle Claude et Ollama (posé par runRequest, voir router.ts). */
  router?: string;
  /** Posé par runRequest : le délai d'inactivité de la demande. */
  watchdog?: Watchdog;
  efforts?: Partial<Record<RoleId, Effort>>;
  /** Workflow graphique activé (ComfyUI) : le Graphiste et le chat direct en reçoivent les outils. */
  pipeline?: PipelineConfig;
  /** Les modèles de la demande lisent les images ; faux : les outils ne renvoient que du texte. */
  vision?: boolean;
  /** Effort choisi pour cette demande seulement : il remplace celui de chaque rôle. */
  effort?: Effort;
  maxBudgetUsd?: number;
  maxTurns?: number;
  abort?: AbortController;
  /** Un plan validé se développe sur sa propre branche. */
  branches?: boolean;
  /** Le chef de projet peut lancer plusieurs rôles en même temps (par défaut : oui). */
  parallel?: boolean;
  /** Le chef de projet peut choisir le modèle d'un rôle qu'il délègue (par défaut : non). */
  directorModel?: boolean;
  /** Tokens au-delà desquels la conversation est résumée (par défaut : COMPACT_WINDOW). */
  compactWindow?: number;
  /**
   * Le chef de projet et Claude (direct) reprennent leur conversation d'une demande à l'autre (par défaut : non,
   * chaque fonctionnalité part d'un contexte neuf ; voir `resumes`).
   */
  keepConversation?: boolean;
  /** Interrompt la demande quand le modèle n'envoie plus rien pendant ce temps, hors outils (par défaut : IDLE_TIMEOUT_MS ; 0 : jamais). */
  idleTimeoutMs?: number;
  /** Méthode du chef de projet et du mode plan (par défaut : jalons jouables). */
  workflow?: Workflow;
  /** Posé par runRequest : la session à reprendre, ou rien pour un contexte neuf. */
  resume?: string;
  /**
   * L'application vérifie le projet (par défaut : oui) : godot_check après chaque délégation, puis godot_check et
   * les scénarios d'acceptation à la fin d'une demande qui écrit. Faux : les agents ne vérifient pas non plus leur travail.
   */
  health?: boolean;
  /** Reçoit les échecs de l'historique git, qui n'arrêtent pas la demande. */
  onWarning?: (text: string) => void;
  onEvent: (event: AgentEvent) => void;
}

export const MAIN_CHAT = 'main';

/** Ce qu'un onglet garde d'une demande à l'autre. */
export interface Thread {
  sessions: Partial<Record<RoleId, string>>;
  plan?: PlanState;
}

/** L'onglet principal est à la racine ; les autres dans `chats`. */
interface State extends Thread {
  costUsd: number;
  chats?: Record<string, Thread>;
}

export function readState(projectDir: string): State {
  const file = path.join(projectDir, '.gamemaker/state.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as State) : { sessions: {}, costUsd: 0 };
}

function writeState(projectDir: string, state: State): void {
  mkdirSync(path.join(projectDir, '.gamemaker'), { recursive: true });
  writeFileSync(path.join(projectDir, '.gamemaker/state.json'), JSON.stringify(state, null, 2));
}

export function threadOf(state: State, chat = MAIN_CHAT): Thread {
  if (chat === MAIN_CHAT) return state;
  state.chats ??= {};
  return (state.chats[chat] ??= { sessions: {} });
}

/** Relit, modifie et réécrit sans rendre la main : les demandes parallèles ne s'écrasent pas. */
function updateThread(projectDir: string, chat: string | undefined, change: (thread: Thread, state: State) => void): void {
  const state = readState(projectDir);
  change(threadOf(state, chat), state);
  writeState(projectDir, state);
}

export function discardPlan(projectDir: string, chat?: string): void {
  updateThread(projectDir, chat, (thread) => { delete thread.plan; });
}

export function forgetThread(projectDir: string, chat: string): void {
  const state = readState(projectDir);
  delete state.chats?.[chat];
  writeState(projectDir, state);
}

/** Le rôle repart d'une conversation vide dans cet onglet ; rend false s'il n'en avait pas. */
export function forgetSession(projectDir: string, chat: string | undefined, role: RoleId): boolean {
  let had = false;
  updateThread(projectDir, chat, (thread) => {
    had = thread.sessions[role] !== undefined;
    delete thread.sessions[role];
  });
  return had;
}

const isPlanning = (request: Request) => plans(request.role, request.mode, request.approved);

/**
 * La demande reprend-elle la conversation du rôle dans l'onglet ? Un plan validé s'exécute dans un contexte neuf
 * (il se suffit à lui-même) ; pour le chef de projet et Claude (direct), une nouvelle demande aussi, sauf si elle
 * répond aux questions ou commente le plan en attente. Les autres rôles gardent leur conversation.
 */
export function resumes(request: Pick<Request, 'role' | 'approved' | 'keepConversation'>, thread: Thread): boolean {
  if (request.approved !== undefined) return false;
  if (!PLANNERS.includes(request.role) || request.keepConversation) return true;
  return isPending(thread.plan) && planOwner(thread.plan) === request.role;
}

function planningFor(request: Request): Planning {
  const dir = request.project.dir;
  const update = (change: (plan: PlanState) => string | null) => {
    const state = readState(dir);
    const thread = threadOf(state, request.chat);
    const plan = thread.plan ?? { answered: false };
    const refusal = change(plan);
    plan.role = request.role;
    if (!refusal) {
      thread.plan = plan;
      writeState(dir, state);
    }
    return refusal;
  };
  return {
    ask: (questions) => update((plan) => {
      if (request.specs === 'write') return 'L’utilisateur a dit stop : plus de questions. Appelle propose_plan avec les spécifications complètes.';
      if (plan.questions) return 'Des questions attendent déjà une réponse. Termine ton tour.';
      plan.questions = questions;
      delete plan.plan;
      request.onEvent({ type: 'questions', role: request.role, questions });
      return null;
    }),
    propose: (text) => update((plan) => {
      if (request.specs === 'ask') return 'L’utilisateur n’a pas dit stop : pose la série de questions suivante avec ask_questions.';
      // Avec les jalons, les questions sont facultatives : seules celles qui attendent une réponse bloquent le plan.
      if (plan.questions) return 'Des questions attendent une réponse : termine ton tour.';
      if (request.workflow === 'cascade' && !request.specs && !plan.answered) return 'Pose d’abord tes questions et attends les réponses.';
      plan.plan = text;
      request.onEvent({ type: 'plan', role: request.role, plan: text });
      return null;
    }),
  };
}

/** Réserve le fichier qu'un outil va écrire ; rend la raison d'un refus. */
function reserve({ ticket, project }: Request, tool: string, input: unknown): string | null {
  const args = (input ?? {}) as Record<string, unknown>;
  const targets = tool === 'Write' || tool === 'Edit' ? [args.file_path]
    : tool === 'NotebookEdit' ? [args.notebook_path]
    : ['blender_build', 'blender_edit', 'image_build', 'audio_build'].some((name) => tool === STUDIO_PREFIX + name) ? [args.output]
      : tool === `${STUDIO_PREFIX}file_delete` && Array.isArray(args.paths) ? args.paths
        : [];
  if (!ticket) return null;
  try {
    for (const target of targets) {
      if (typeof target !== 'string') continue;
      const refusal = ticket.claim(relative(project.dir, target));
      if (refusal) return refusal;
    }
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/** Fichiers à commiter pour ce qu'une demande a écrit, avec ceux que Godot et Blender y ajoutent. */

const MAX_BODY = 4000;

/** Titre et corps du commit ; sans titre de l'agent, `fallback` en tient lieu. */
function commitMessage(fallback: string, summary: Partial<Summary>, health?: string): string {
  const title = summary.title?.trim().split('\n')[0] || fallback;
  const body = summary.body?.trim().slice(0, MAX_BODY);
  return [conventional(title.slice(0, 80)), body, health && `État : ${health}`].filter(Boolean).join('\n\n');
}

/** Première ligne du plan qui dit quelque chose du travail, sans sa mise en forme. */
const planTitle = (plan: string) => plan.split('\n')
  .map((line) => line.replace(/^[\s#>*-]*(\d+\.\s*)?/, '').replace(/[*`_]{2,}|`/g, '').trim())
  .find((line) => line && !/^plan\s*:?$/i.test(line));

function commitRequest({ project, ticket, onWarning }: Request, message: string): Promise<void> {
  return locked(project.dir, async () => {
    // Le sommaire du wiki suit les pages que la demande a créées ou retirées.
    syncAgents(project.dir);
    const written = ticket?.written();
    if (!written?.overlapped) await saveHistory(project.dir, message, onWarning);
    else {
      await saveHistory(project.dir, message, onWarning, companions(written.files));
      // La dernière ramasse ce qu'aucune n'a réservé.
      if (!written.others) await saveHistory(project.dir, 'chore: tâches parallèles', onWarning);
    }
    // Avant de rendre le verrou : la demande suivante ne doit plus compter celle-ci.
    ticket?.release();
  });
}

/** Sauvegarde l'état du projet avant qu'une demande n'y touche ; rend la branche du plan, s'il en a une. */
function prepare(request: Request, label: string): Promise<string | undefined> {
  const { project, role, onEvent, approved } = request;
  return locked(project.dir, async () => {
    const group = request.ticket?.start(label) ?? { first: true, label };
    // Avec une autre demande en cours, ce qui n'est pas commité est son travail.
    if (group.first) await saveHistory(project.dir, 'chore: modifications hors agent', request.onWarning);
    // Avant tout le reste : si la branche ne peut pas être créée, rien n'est développé.
    let branch: string | undefined;
    if (approved !== undefined && request.branches) {
      const history = new History(project.dir);
      const previous = threadOf(readState(project.dir), request.chat).plan?.branch;
      if (previous && history.branches().all.includes(previous)) history.switchTo(branch = previous);
      else branch = await history.createBranch(approved);
      onEvent({ type: 'tool', role, name: 'git_branch', detail: branch, at: new Date().toISOString() });
    }
    const checkpoints = new Checkpoints(project.dir);
    if (group.first) await checkpoints.save(label);
    else checkpoints.relabel(group.label);
    return branch;
  });
}

/** AGENTS.md du jeu (règles générales et sommaire du wiki), s'il existe ; un lien qui sort du projet est ignoré. */
function projectMemory(dir: string): string {
  try {
    return readFileSync(resolveInside(dir, 'AGENTS.md'), 'utf8');
  } catch {
    return '';
  }
}

const effortOf = (request: Request, role: RoleId): Effort | undefined => request.effort ?? request.efforts?.[role];

const modelOf = (request: Request, role: RoleId): string => request.models?.[role] ?? DEFAULT_MODEL;

/** Le chef de projet hors plan mène l'équipe : ses sous-agents tournent dans son processus. */
const isTeam = (request: Request): boolean => request.role === 'director' && !isPlanning(request);

/**
 * Qui sert les modèles d'une demande : tout Claude, tout Ollama (le CLI parle
 * directement à Ollama), ou un mélange qui passe par le routeur.
 */
export function routing(request: Request): 'claude' | 'ollama' | 'mixed' {
  const roles = isTeam(request) ? [request.role, ...roster(request.agents).team.map((member) => member.id)] : [request.role];
  const local = roles.filter((role) => isOllamaModel(modelOf(request, role))).length;
  return local === 0 ? 'claude' : local === roles.length ? 'ollama' : 'mixed';
}

/** Variables qui branchent le CLI sur le fournisseur de la demande. */
function providerEnv(request: Request, route: ReturnType<typeof routing>, model: string): Record<string, string> {
  // Le routeur, quand il est là, fond le `system` en un message que les gabarits stricts acceptent.
  if (route === 'ollama') return ollamaEnv(request.router ?? request.ollama?.url ?? DEFAULT_OLLAMA_URL, model);
  if (route === 'claude') return {};
  if (!request.router) throw new Error('Routeur absent pour une demande qui mêle Claude et Ollama.');
  // L'authentification du CLI reste la sienne : le routeur ne la transmet qu'à Anthropic.
  return { ANTHROPIC_BASE_URL: request.router };
}

/** Contrôle par l'application, dont les étapes sont signalées au fil de l'eau. */
async function watchedHealth(request: Request, acceptance: boolean) {
  try {
    return await projectHealth(request.tools.godot, request.project.dir, {
      acceptance, onProgress: (step) => request.onEvent({ type: 'checking', step }),
    });
  } catch {
    return undefined;
  } finally {
    request.onEvent({ type: 'checking', step: null });
  }
}

/** `dispose` reçoit le nettoyage à faire à la fin de la demande (session Godot restée ouverte). */
export function buildOptions(request: Request, summarize?: (summary: Summary) => void, dispose?: (cleanup: () => Promise<void>) => void): Options {
  const { project, role: mainRole } = request;
  const generative = request.pipeline?.enabled === true;
  const team = roster(request.agents);
  const known = team.roles[mainRole];
  if (!known) throw new Error(`Rôle inconnu : ${mainRole}`);
  const role: Role = withPipeline(known, generative);
  const planning = isPlanning(request);
  const leads = isTeam(request);
  const route = routing(request);
  // Tout Ollama : le CLI parle à Ollama, qui attend ses propres noms. Mélange : le préfixe aiguille le routeur.
  const modelFor = (id: RoleId) => (route === 'ollama' ? ollamaName(modelOf(request, id)) : modelOf(request, id));
  const direct = mainRole === DIRECT;

  // Plusieurs rôles peuvent travailler en même temps : l'auteur d'une capture est le dernier
  // rôle autorisé à appeler l'outil qui l'a produite.
  const authors = new Map<string, RoleId>();

  const guard: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    // Dans un sous-agent, agent_type désigne le rôle ; sinon c'est l'agent principal.
    const actor = input.agent_id ? (input.agent_type ?? 'inconnu') : mainRole;
    const reason = checkToolUse(actor, input.tool_name, input.tool_input, project.dir, planning, team)
      ?? reserve(request, input.tool_name, input.tool_input);
    if (!reason) {
      if (input.tool_name.startsWith(STUDIO_PREFIX)) authors.set(input.tool_name.slice(STUDIO_PREFIX.length), actor as RoleId);
      // Le modèle d'un rôle est un réglage de l'utilisateur : le chef de projet ne le change pas, sauf autorisation.
      const updatedInput = withoutModel(input.tool_name, input.tool_input);
      if (!request.directorModel && updatedInput !== input.tool_input) {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput } };
      }
      return {};
    }
    request.onEvent({ type: 'denied', role: actor, name: input.tool_name, reason });
    return {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    };
  };

  /** Après une délégation, le chef de projet reçoit l'état réel du projet avec le rapport du rôle. */
  const checkAfterDelegation: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse' || (input.tool_name !== 'Agent' && input.tool_name !== 'Task')) return {};
    const delegated = String((input.tool_input as { subagent_type?: unknown })?.subagent_type ?? 'inconnu');
    const check = () => watchedHealth(request, false);
    const health = await (request.watchdog ? request.watchdog.busy(check) : check());
    if (!health) return {};
    request.onEvent({ type: 'health', role: delegated, line: healthLine(health), ok: isHealthy(health) });
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: healthReport(health) } };
  };

  const unchecked = request.health === false && !planning ? `\n${NO_CHECK_PROMPT}` : '';

  syncAgents(project.dir);
  const memory = projectMemory(project.dir);
  const agents: Record<string, AgentDefinition> = Object.fromEntries(team.team.map((teammate) => withPipeline(teammate, generative)).map((member) => [member.id, {
    description: member.description,
    prompt: systemPrompt(member, project.kind, memory, false, team) + unchecked,
    tools: [...BUILTINS, ...member.tools.map((name) => STUDIO_PREFIX + name)],
    model: modelFor(member.id),
    effort: effortOf(request, member.id),
  }]));

  const builtins = planning ? READ_ONLY : leads ? [...BUILTINS, 'Agent'] : direct ? DIRECT_BUILTINS : BUILTINS;
  const allowed: readonly string[] = planning ? [...PLANNING_TOOLS, 'library_search'] : role.tools;
  const appended = planning ? `${directPrompt(project.kind, memory)}\n${directPlanningPrompt(request.workflow)}` : `${directPrompt(project.kind, memory)}\n${SUMMARY_PROMPT}`;
  const parallel = request.parallel ?? true;
  const members = teamPrompt(team.custom);
  const director = leads ? { ...role, prompt: [role.id === 'director' ? directorPrompt(request.workflow) : role.prompt, parallel ? PARALLEL_PROMPT : SERIAL_PROMPT, request.directorModel ? '' : NO_MODEL_PROMPT, members].filter(Boolean).join('\n') } : role;
  const planner = { ...role, prompt: (request.specs ? [specsPrompt()] : [request.challenge ? ideaPrompt(team.team) : planningPrompt(team.team, request.workflow), members]).filter(Boolean).join('\n') };
  const prompt = direct ? '' : systemPrompt(planning ? planner : director, project.kind, memory, planning, team);
  const model = modelFor(mainRole);
  return {
    pathToClaudeCodeExecutable: request.claude,
    cwd: project.dir,
    model,
    effort: effortOf(request, mainRole),
    // Le raisonnement résumé, diffusé au fil de l'eau pour la modale « Voir tâche en cours ».
    thinking: { type: 'adaptive', display: 'summarized' },
    includePartialMessages: true,
    // Sans réglages chargés (settingSources vide), seule cette surcouche s'applique.
    settings: { autoCompactWindow: request.compactWindow ?? COMPACT_WINDOW },
    // Le chat direct garde la consigne du CLI, complétée par le projet.
    systemPrompt: direct ? { type: 'preset', preset: 'claude_code', append: appended + unchecked }
      : planning ? prompt : `${prompt}\n${SUMMARY_PROMPT}${unchecked}`,
    tools: builtins,
    allowedTools: [...builtins, `${STUDIO_PREFIX}*`],
    // En direct, on retire les outils que le rôle n'a pas. En équipe, ce retrait
    // toucherait aussi les sous-agents : le garde-fou filtre le chef de projet.
    disallowedTools: ['Agent(fork)', ...(leads ? [] : STUDIO_TOOLS.filter((name) => !allowed.includes(name))
      .map((name) => STUDIO_PREFIX + name))],
    permissionMode: 'dontAsk',
    agents: leads ? agents : undefined,
    mcpServers: {
      studio: studioServer(project.dir, request.tools, {
        library: request.library,
        planning: planning ? planningFor(request) : undefined,
        summarize: planning ? undefined : summarize,
        capture: (source, kind, label, tool) => {
          const author = authors.get(tool) ?? mainRole;
          const capture = saveCapture(project.dir, source, { kind, label, role: author });
          request.onEvent({ type: 'capture', role: author, capture });
        },
        onDispose: dispose,
        pipeline: generative ? request.pipeline : undefined,
        images: request.vision !== false,
        signal: request.abort?.signal,
      }),
    },
    strictMcpConfig: true,
    // Ni réglages, ni skills, ni mémoire de l'utilisateur ou du projet.
    settingSources: [],
    skills: [],
    hooks: {
      PreToolUse: [{ hooks: [guard] }],
      ...(leads && request.health !== false ? { PostToolUse: [{ matcher: 'Agent|Task', hooks: [checkAfterDelegation], timeout: 900 }] } : {}),
    },
    resume: request.resume,
    maxTurns: request.maxTurns ?? 100,
    // Le CLI compte un modèle local au tarif par défaut : dès qu'Ollama intervient, runRequest tient le budget.
    maxBudgetUsd: route === 'claude' ? request.maxBudgetUsd ?? 5 : undefined,
    abortController: request.abort,
    env: {
      ...claudeEnv(),
      // Pas les connecteurs claude.ai du compte : seuls les outils du studio.
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
      CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: parallel ? '3' : '1',
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      ...providerEnv(request, route, model),
    },
  };
}

/** Au-delà, l'entrée ou le résultat d'un outil est tronqué dans l'historique. */
const CLIP = 4000;

export function clip(text: string, max = CLIP): string {
  return text.length > max ? `${text.slice(0, max)}\n… (tronqué)` : text;
}

/** Texte d'un bloc `tool_result` : une chaîne ou des blocs, dont on ne garde que le texte. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part: { type?: string; text?: string }) => (part.type === 'text' ? part.text ?? '' : `[${part.type}]`)).join('\n');
}

/** Traduit les messages du SDK en évènements pour l'interface. */
export function translator(mainRole: RoleId, onEvent: (event: AgentEvent) => void) {
  const delegations = new Map<string, RoleId>();
  /** Outils montrés, dont on attend le résultat. */
  const shown = new Set<string>();
  return (message: SDKMessage) => {
    if (message.type === 'stream_event') {
      const { event } = message;
      if (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta' && event.delta.thinking) {
        const parent = message.parent_tool_use_id;
        onEvent({ type: 'thinking', role: (parent ? delegations.get(parent) : undefined) ?? mainRole, text: event.delta.thinking });
      }
      return;
    }
    if (message.type !== 'assistant' && message.type !== 'user') return;
    const parent = message.parent_tool_use_id;
    const role = (parent ? delegations.get(parent) : undefined) ?? mainRole;
    const content = message.message.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block.type === 'tool_result') {
        if (!shown.delete(block.tool_use_id)) continue;
        onEvent({ type: 'result', role, id: block.tool_use_id, output: clip(resultText(block.content)), ...(block.is_error ? { error: true } : {}) });
        continue;
      }
      if (message.type !== 'assistant') continue;
      if (block.type === 'text' && block.text.trim()) onEvent({ type: 'text', role, text: block.text });
      // Le résumé du commit n'est pas une action à montrer.
      if (block.type !== 'tool_use' || block.name === STUDIO_PREFIX + SUMMARY_TOOL) continue;
      const input = block.input as Record<string, unknown>;
      if (block.name === 'Agent' || block.name === 'Task') delegations.set(block.id, input.subagent_type as RoleId);
      const detail = input.file_path ?? (Array.isArray(input.paths) ? input.paths.join(', ') : undefined) ?? input.subagent_type ?? input.output ?? input.id ?? input.pattern ?? input.query ?? '';
      shown.add(block.id);
      onEvent({ type: 'tool', role, name: block.name.replace(STUDIO_PREFIX, ''), detail: String(detail), id: block.id, input: clip(JSON.stringify(input, null, 2)), at: new Date().toISOString() });
    }
  };
}

/** Tokens qu'un appel a relus : la consigne et toute la conversation. */
function contextSize(usage: Usage | undefined): number | undefined {
  if (!usage) return undefined;
  const total = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  return total || undefined;
}

const execution = (plan: string, remarks: string, role: RoleId, file: string) => `L'utilisateur a validé le plan ci-dessous. ${role === DIRECT ? 'Réalise-le maintenant toi-même' : 'Exécute-le maintenant avec l\'équipe'}, sans t'en écarter ; il est aussi dans ${file}${file === 'docs/PLAN.md' ? '' : ' (docs/PLAN.md est celui d\'une autre demande en cours : ignore-le, et cite ce fichier à qui tu délègues)'}.
${remarks ? `\nPrécision de l'utilisateur : ${remarks}\n` : ''}
${plan}`;

export async function runRequest(request: Request): Promise<void> {
  const { project, role, approved } = request;
  const usage = new UsageLog(role);
  const onEvent = (event: AgentEvent) => {
    if (event.type === 'denied') usage.denied(event.role);
    request.onEvent(event);
  };
  let prompt = request.prompt;
  // Avant que la demande ne touche au plan en attente : c'est lui qui dit si l'on reprend la conversation.
  const thread = threadOf(readState(project.dir), request.chat);
  const resume = resumes(request, thread) ? thread.sessions[role] : undefined;
  /** Libellé de la demande ; absent en mode plan, qui ne modifie aucun fichier. */
  let label: string | undefined;
  if (isPlanning(request)) {
    // Un message reçu pendant que des questions attendent en est la réponse.
    if (threadOf(readState(project.dir), request.chat).plan?.questions) {
      updateThread(project.dir, request.chat, (thread) => { thread.plan = { answered: true, role }; });
    }
  } else {
    label = (approved === undefined ? prompt.split('\n')[0]!.slice(0, 80) : 'exécution du plan validé') || 'demande';
    const branch = await prepare(request, label);
    if (approved !== undefined) {
      updateThread(project.dir, request.chat, (thread) => { thread.plan = { answered: true, plan: approved, branch, role }; });
      mkdirSync(path.join(project.dir, 'docs'), { recursive: true });
      // Un autre plan en cours d'exécution tient docs/PLAN.md : celui-ci s'écrit à côté.
      const file = request.ticket?.claim('docs/PLAN.md') ? `docs/PLAN-${request.chat ?? MAIN_CHAT}.md` : 'docs/PLAN.md';
      writeFileSync(resolveInside(project.dir, file), `${approved}\n`);
      request.ticket?.claim(file);
      prompt = execution(approved, prompt, role, file);
    }
  }
  const translate = translator(role, onEvent);
  const started = Date.now();
  /** État du projet à la fin d'une demande qui écrit. */
  let health: string | undefined;
  /** Issue de la demande, pour son bilan de consommation. */
  let outcome = { ok: false, costUsd: 0 };
  let reported = false;
  let summary: Summary | undefined;
  /** Compte rendu final, à défaut de résumé. */
  let report: string | undefined;
  let context: number | undefined;
  /** Appels déjà comptés : le SDK répète l'usage d'un message sur chacun de ses blocs. */
  const counted = new Set<string>();
  let tokens = 0;
  let estimate = 0;
  const route = routing(request);
  const abort = request.abort ?? new AbortController();
  /** Budget tenu ici dès qu'Ollama intervient : le CLI compterait le modèle local au tarif Claude. */
  const budget = route === 'claude' ? undefined : request.maxBudgetUsd;
  let overBudget = false;
  let router: Router | undefined;
  const cleanups: (() => Promise<void>)[] = [];
  const idleMs = request.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const watchdog = idleMs > 0 ? new Watchdog(idleMs, () => abort.abort()) : undefined;
  const failure = (fallback: string) => overBudget ? `Budget dépassé (estimation : ${estimate.toFixed(2)} $ sur ${budget} $).`
    : watchdog?.stalled ? idleMessage(idleMs) : fallback;
  try {
    // L'utilisateur a pu interrompre pendant la sauvegarde.
    if (abort.signal.aborted) throw new Error('Demande interrompue.');
    if (route !== 'claude') router = await startRouter(request.ollama?.url ?? DEFAULT_OLLAMA_URL, undefined, route === 'ollama');
    const options = buildOptions({ ...request, onEvent, abort, router: router?.url, resume, watchdog }, (value) => { summary = value; }, (cleanup) => cleanups.push(cleanup));
    for await (const message of query({ prompt, options })) {
      watchdog?.record(message);
      translate(message);
      usage.record(message);
      if (message.type === 'assistant') {
        const { id, model, usage } = message.message;
        if (!message.parent_tool_use_id) context = contextSize(usage) ?? context;
        if (usage && !counted.has(id)) {
          counted.add(id);
          tokens += tokensOf(usage);
          estimate += estimateCost(model, usage);
          onEvent({ type: 'usage', tokens, costUsd: estimate });
          if (budget !== undefined && estimate > budget && !overBudget) {
            overBudget = true;
            abort.abort();
          }
        }
      }
      if (message.type !== 'result') continue;
      // Le modèle a fini : le contrôle de fin de demande n'est pas de l'inactivité.
      watchdog?.stop();
      const ok = message.subtype === 'success' && !message.is_error;
      // Le CLI facture un modèle qu'il ne connaît pas au tarif par défaut : un modèle local ne coûte rien.
      const costUsd = route === 'claude' ? message.total_cost_usd : estimate;
      if (message.subtype === 'success' && ok) report = message.result;
      updateThread(project.dir, request.chat, (thread, state) => {
        thread.sessions[role] = message.session_id;
        state.costUsd += costUsd;
        // Un plan mené à bien est clos ; en cas d'échec il reste à valider pour reprendre.
        if (ok && approved !== undefined) delete thread.plan;
      });
      // L'état réel du projet, vérifié ici et non par un agent : affiché et gardé dans le commit.
      if (label && request.health !== false && !abort.signal.aborted) {
        const checked = await watchedHealth(request, true);
        if (checked) health = healthLine(checked);
      }
      reported = true;
      outcome = { ok, costUsd };
      onEvent({
        type: 'done', ok, costUsd, context, durationMs: Date.now() - started, tokens, top: usage.top(), health,
        error: ok ? undefined : failure(message.subtype === 'success' ? message.result : message.subtype),
      });
    }
  } catch (error) {
    // Le SDK lève après un résultat d'erreur déjà signalé.
    if (!reported) {
      const error_ = failure((error as Error).message);
      // Avec Ollama, le coût est notre estimation : les appels Claude déjà faits sont dus, même interrompus.
      const costUsd = route === 'claude' ? 0 : estimate;
      if (costUsd > 0) updateThread(project.dir, request.chat, (_thread, state) => { state.costUsd += costUsd; });
      outcome = { ok: false, costUsd };
      onEvent({ type: 'done', ok: false, costUsd, error: error_, durationMs: Date.now() - started, tokens, top: usage.top() });
    }
  } finally {
    watchdog?.stop();
    try {
      saveRun(project.dir, {
        chat: request.chat ?? MAIN_CHAT, role, label: label ?? 'plan', startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started, ...outcome, tokens, agents: usage.agents,
      });
    } catch (error) {
      request.onWarning?.(`Bilan de consommation non écrit : ${(error as Error).message}`);
    }
    await Promise.allSettled(cleanups.map((cleanup) => cleanup()));
    await router?.close();
    if (label) {
      const fallback = (approved === undefined ? undefined : planTitle(approved)) ?? label;
      await commitRequest(request, commitMessage(fallback, summary ?? { body: report }, health));
    }
  }
}
