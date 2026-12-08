import { query, type AgentDefinition, type HookCallback, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { saveCapture, type Capture } from '../captures';
import { Checkpoints } from '../project/checkpoints';
import { History, saveHistory } from '../project/history';
import type { Project } from '../project/registry';
import type { ToolPaths } from '../tools/locate';
import type { AssetLibrary } from '../library/library';
import { resolveInside } from '../paths';
import { claudeEnv } from './claude';
import { checkToolUse, STUDIO_PREFIX } from './guard';
import { studioServer, type Planning, type Question } from './mcp';
import { PLANNING_PROMPT, PLANNING_TOOLS, ROLES, STUDIO_TOOLS, TEAM, systemPrompt, type Role, type RoleId } from './roles';

export const DEFAULT_MODEL = 'claude-opus-5-5';
const BUILTINS = ['Read', 'Write', 'Edit', 'Glob', 'Grep'];
const READ_ONLY = ['Read', 'Glob', 'Grep'];

/** Plan en préparation : des questions attendent une réponse, ou un plan une validation. */
export interface PlanState {
  /** L'utilisateur a répondu au moins une fois : un plan peut être proposé. */
  answered: boolean;
  questions?: Question[];
  plan?: string;
  /** Branche créée pour ce plan, reprise si on le relance après un échec. */
  branch?: string;
}

export type AgentEvent =
  | { type: 'text'; role: RoleId; text: string }
  | { type: 'tool'; role: RoleId; name: string; detail: string }
  | { type: 'denied'; role: string; name: string; reason: string }
  | { type: 'questions'; role: RoleId; questions: Question[] }
  | { type: 'plan'; role: RoleId; plan: string }
  | { type: 'capture'; role: RoleId; capture: Capture }
  | { type: 'done'; ok: boolean; costUsd: number; error?: string };

export interface Request {
  project: Project;
  /** « director » prépare un plan puis délègue à l'équipe ; un autre rôle travaille seul. */
  role: RoleId;
  prompt: string;
  /** Plan validé par l'utilisateur : le chef de projet l'exécute. Sans lui, il reste en mode plan. */
  approved?: string;
  /** Chemin du CLI `claude` installé (voir locateClaude). */
  claude: string;
  tools: ToolPaths;
  library?: AssetLibrary;
  models?: Partial<Record<RoleId, string>>;
  maxBudgetUsd?: number;
  maxTurns?: number;
  abort?: AbortController;
  /** Un plan validé se développe sur sa propre branche. */
  branches?: boolean;
  /** Reçoit les échecs de l'historique git, qui n'arrêtent pas la demande. */
  onWarning?: (text: string) => void;
  onEvent: (event: AgentEvent) => void;
}

interface State {
  sessions: Partial<Record<RoleId, string>>;
  costUsd: number;
  plan?: PlanState;
}

export function readState(projectDir: string): State {
  const file = path.join(projectDir, '.gamemaker/state.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as State) : { sessions: {}, costUsd: 0 };
}

function writeState(projectDir: string, state: State): void {
  mkdirSync(path.join(projectDir, '.gamemaker'), { recursive: true });
  writeFileSync(path.join(projectDir, '.gamemaker/state.json'), JSON.stringify(state, null, 2));
}

export function discardPlan(projectDir: string): void {
  const state = readState(projectDir);
  delete state.plan;
  writeState(projectDir, state);
}

const isPlanning = (request: Request) => request.role === 'director' && request.approved === undefined;

function planningFor(request: Request): Planning {
  const dir = request.project.dir;
  const update = (change: (plan: PlanState) => string | null) => {
    const state = readState(dir);
    const plan = state.plan ?? { answered: false };
    const refusal = change(plan);
    if (!refusal) writeState(dir, { ...state, plan });
    return refusal;
  };
  return {
    ask: (questions) => update((plan) => {
      if (plan.questions) return 'Des questions attendent déjà une réponse. Termine ton tour.';
      plan.questions = questions;
      delete plan.plan;
      request.onEvent({ type: 'questions', role: 'director', questions });
      return null;
    }),
    propose: (text) => update((plan) => {
      if (!plan.answered || plan.questions) return 'Pose d’abord tes questions et attends les réponses.';
      plan.plan = text;
      request.onEvent({ type: 'plan', role: 'director', plan: text });
      return null;
    }),
  };
}

export function buildOptions(request: Request): Options {
  const { project, role: mainRole } = request;
  const role: Role = ROLES[mainRole];
  const planning = isPlanning(request);
  const team = mainRole === 'director' && !planning;

  // Un seul agent travaille à la fois : le dernier appel autorisé désigne l'auteur d'une capture.
  let author: RoleId = mainRole;

  const guard: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    // Dans un sous-agent, agent_type désigne le rôle ; sinon c'est l'agent principal.
    const actor = input.agent_id ? (input.agent_type ?? 'inconnu') : mainRole;
    const reason = checkToolUse(actor, input.tool_name, input.tool_input, project.dir, planning);
    if (!reason) {
      if (input.tool_name.startsWith(STUDIO_PREFIX)) author = actor as RoleId;
      return {};
    }
    request.onEvent({ type: 'denied', role: actor, name: input.tool_name, reason });
    return {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    };
  };

  const agents: Record<string, AgentDefinition> = Object.fromEntries(TEAM.map((member) => [member.id, {
    description: member.description,
    prompt: systemPrompt(member, project.kind),
    tools: [...BUILTINS, ...member.tools.map((name) => STUDIO_PREFIX + name)],
    model: request.models?.[member.id] ?? DEFAULT_MODEL,
  }]));

  const builtins = planning ? READ_ONLY : team ? [...BUILTINS, 'Agent'] : BUILTINS;
  const allowed: readonly string[] = planning ? [...PLANNING_TOOLS, 'library_search'] : role.tools;
  return {
    pathToClaudeCodeExecutable: request.claude,
    cwd: project.dir,
    model: request.models?.[mainRole] ?? DEFAULT_MODEL,
    systemPrompt: systemPrompt(planning ? { ...role, prompt: PLANNING_PROMPT, writes: ['rien (mode plan)'] } : role, project.kind),
    tools: builtins,
    allowedTools: [...builtins, `${STUDIO_PREFIX}*`],
    // En direct, on retire les outils que le rôle n'a pas. En équipe, ce retrait
    // toucherait aussi les sous-agents : le garde-fou filtre le chef de projet.
    disallowedTools: ['Agent(fork)', ...(team ? [] : STUDIO_TOOLS.filter((name) => !allowed.includes(name))
      .map((name) => STUDIO_PREFIX + name))],
    permissionMode: 'dontAsk',
    agents: team ? agents : undefined,
    mcpServers: {
      studio: studioServer(project.dir, request.tools, {
        library: request.library,
        planning: planning ? planningFor(request) : undefined,
        capture: (source, kind, label) => {
          const capture = saveCapture(project.dir, source, { kind, label, role: author });
          request.onEvent({ type: 'capture', role: author, capture });
        },
      }),
    },
    strictMcpConfig: true,
    // Ni réglages, ni skills, ni mémoire de l'utilisateur ou du projet.
    settingSources: [],
    skills: [],
    hooks: { PreToolUse: [{ hooks: [guard] }] },
    resume: readState(project.dir).sessions[mainRole],
    maxTurns: request.maxTurns ?? 100,
    maxBudgetUsd: request.maxBudgetUsd ?? 5,
    abortController: request.abort,
    env: {
      ...claudeEnv(),
      // Pas les connecteurs claude.ai du compte : seuls les outils du studio.
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
      CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
      CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '1',
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    },
  };
}

/** Traduit les messages du SDK en évènements pour l'interface. */
export function translator(mainRole: RoleId, onEvent: (event: AgentEvent) => void) {
  const delegations = new Map<string, RoleId>();
  return (message: SDKMessage) => {
    if (message.type !== 'assistant') return;
    const parent = message.parent_tool_use_id;
    const role = (parent ? delegations.get(parent) : undefined) ?? mainRole;
    for (const block of message.message.content) {
      if (block.type === 'text' && block.text.trim()) onEvent({ type: 'text', role, text: block.text });
      if (block.type !== 'tool_use') continue;
      const input = block.input as Record<string, unknown>;
      if (block.name === 'Agent' || block.name === 'Task') delegations.set(block.id, input.subagent_type as RoleId);
      const detail = input.file_path ?? input.subagent_type ?? input.output ?? input.id ?? input.pattern ?? input.query ?? '';
      onEvent({ type: 'tool', role, name: block.name.replace(STUDIO_PREFIX, ''), detail: String(detail) });
    }
  };
}

const execution = (plan: string, remarks: string) => `L'utilisateur a validé le plan ci-dessous. Exécute-le maintenant avec l'équipe, sans t'en écarter ; il est aussi dans docs/PLAN.md.
${remarks ? `\nPrécision de l'utilisateur : ${remarks}\n` : ''}
${plan}`;

export async function runRequest(request: Request): Promise<void> {
  const { project, role, onEvent, approved } = request;
  let prompt = request.prompt;
  /** Libellé de la demande ; absent en mode plan, qui ne modifie aucun fichier. */
  let label: string | undefined;
  if (isPlanning(request)) {
    // Un message reçu pendant que des questions attendent en est la réponse.
    const state = readState(project.dir);
    if (state.plan?.questions) {
      state.plan = { answered: true };
      writeState(project.dir, state);
    }
  } else {
    label = (approved === undefined ? prompt.split('\n')[0]!.slice(0, 80) : 'exécution du plan validé') || 'demande';
    saveHistory(project.dir, 'Modifications hors agent', request.onWarning);
    // Avant tout le reste : si la branche ne peut pas être créée, rien n'est développé.
    let branch: string | undefined;
    if (approved !== undefined && request.branches) {
      const history = new History(project.dir);
      const previous = readState(project.dir).plan?.branch;
      if (previous && history.branches().all.includes(previous)) history.switchTo(branch = previous);
      else branch = history.createBranch(approved);
      onEvent({ type: 'tool', role, name: 'git_branch', detail: branch });
    }
    new Checkpoints(project.dir).save(label);
    if (approved !== undefined) {
      writeState(project.dir, { ...readState(project.dir), plan: { answered: true, plan: approved, branch } });
      mkdirSync(path.join(project.dir, 'docs'), { recursive: true });
      writeFileSync(resolveInside(project.dir, 'docs/PLAN.md'), `${approved}\n`);
      prompt = execution(approved, prompt);
    }
  }
  const translate = translator(role, onEvent);
  let reported = false;
  try {
    for await (const message of query({ prompt, options: buildOptions(request) })) {
      translate(message);
      if (message.type !== 'result') continue;
      const state = readState(project.dir);
      state.sessions[role] = message.session_id;
      state.costUsd += message.total_cost_usd;
      const ok = message.subtype === 'success' && !message.is_error;
      // Un plan mené à bien est clos ; en cas d'échec il reste à valider pour reprendre.
      if (ok && approved !== undefined) delete state.plan;
      writeState(project.dir, state);
      reported = true;
      onEvent({
        type: 'done', ok, costUsd: message.total_cost_usd,
        error: ok ? undefined : message.subtype === 'success' ? message.result : message.subtype,
      });
    }
  } catch (error) {
    // Le SDK lève après un résultat d'erreur déjà signalé.
    if (!reported) onEvent({ type: 'done', ok: false, costUsd: 0, error: (error as Error).message });
  } finally {
    if (label) saveHistory(project.dir, label, request.onWarning);
  }
}
