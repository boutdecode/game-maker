/**
 * Consommation d'une demande, agent par agent : ce qui la fait grossir (contexte relu, images,
 * résultats d'outils) et pas seulement son total. Écrite dans `.gamemaker/runs/` à la fin de chaque demande.
 */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tokensOf, type Usage } from './pricing';
import type { RoleId } from './roles';

export const RUNS_DIR = '.gamemaker/runs';
const KEPT_RUNS = 50;

export interface AgentUsage {
  /** Appels au modèle. */
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Plus grande conversation relue en un appel : consigne, outils et historique. */
  maxContext: number;
  /** Images reçues dans les résultats d'outils. */
  images: number;
  /** Caractères de texte reçus dans les résultats d'outils. */
  resultChars: number;
  /** Appels de chaque outil. */
  tools: Record<string, number>;
  denied: number;
}

export interface RunUsage {
  chat: string;
  role: RoleId;
  label: string;
  startedAt: string;
  durationMs: number;
  ok: boolean;
  costUsd: number;
  tokens: number;
  agents: Record<string, AgentUsage>;
}

/** Plus gros consommateur d'une demande, à montrer à la fin. */
export interface Consumer {
  role: RoleId;
  tokens: number;
  maxContext: number;
  images: number;
}

const empty = (): AgentUsage => ({ calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, maxContext: 0, images: 0, resultChars: 0, tools: {}, denied: 0 });

export const agentTokens = (agent: AgentUsage): number => agent.input + agent.cacheRead + agent.cacheWrite + agent.output;

export class UsageLog {
  readonly agents: Record<string, AgentUsage> = {};
  /** Délégation (outil Agent) → rôle, pour attribuer les messages des sous-agents. */
  private readonly delegations = new Map<string, RoleId>();
  /** Messages et appels d'outils déjà comptés : le SDK répète un message sur chacun de ses blocs. */
  private readonly counted = new Set<string>();

  constructor(private readonly mainRole: RoleId) {}

  private of(role: RoleId): AgentUsage {
    return (this.agents[role] ??= empty());
  }

  private roleOf(parent: string | null | undefined): RoleId {
    return (parent ? this.delegations.get(parent) : undefined) ?? this.mainRole;
  }

  denied(role: RoleId): void {
    this.of(role).denied++;
  }

  record(message: SDKMessage): void {
    if (message.type !== 'assistant' && message.type !== 'user') return;
    const role = this.roleOf(message.parent_tool_use_id);
    const agent = this.of(role);
    const content = message.message.content;
    if (message.type === 'assistant') {
      const { id, usage } = message.message as { id: string; usage?: Usage };
      if (usage && !this.counted.has(id)) {
        this.counted.add(id);
        agent.calls++;
        agent.input += usage.input_tokens ?? 0;
        agent.cacheRead += usage.cache_read_input_tokens ?? 0;
        agent.cacheWrite += usage.cache_creation_input_tokens ?? 0;
        agent.output += usage.output_tokens ?? 0;
        agent.maxContext = Math.max(agent.maxContext, tokensOf({ ...usage, output_tokens: 0 }));
      }
    }
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (message.type === 'assistant' && block.type === 'tool_use') {
        if (this.counted.has(block.id)) continue;
        this.counted.add(block.id);
        const name = block.name.replace(/^mcp__studio__/, '');
        agent.tools[name] = (agent.tools[name] ?? 0) + 1;
        const input = block.input as { subagent_type?: unknown };
        if ((block.name === 'Agent' || block.name === 'Task') && typeof input.subagent_type === 'string') {
          this.delegations.set(block.id, input.subagent_type);
        }
      } else if (message.type === 'user' && block.type === 'tool_result') {
        const parts = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : Array.isArray(block.content) ? block.content : [];
        for (const part of parts as { type?: string; text?: string }[]) {
          if (part.type === 'image') agent.images++;
          else if (part.type === 'text') agent.resultChars += part.text?.length ?? 0;
        }
      }
    }
  }

  /** Les agents qui ont le plus consommé, du plus gros au plus petit. */
  top(count = 3): Consumer[] {
    return Object.entries(this.agents)
      .map(([role, agent]) => ({ role, tokens: agentTokens(agent), maxContext: agent.maxContext, images: agent.images }))
      .filter((consumer) => consumer.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, count);
  }
}

/** Écrit le bilan de la demande ; seuls les `KEPT_RUNS` plus récents restent. Rend son chemin relatif. */
export function saveRun(projectDir: string, run: RunUsage): string {
  const dir = path.join(projectDir, RUNS_DIR);
  mkdirSync(dir, { recursive: true });
  const name = `${run.startedAt.replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}.json`;
  writeFileSync(path.join(dir, name), `${JSON.stringify(run, null, 2)}\n`);
  const old = readdirSync(dir).filter((file) => file.endsWith('.json')).sort();
  for (const file of old.slice(0, Math.max(0, old.length - KEPT_RUNS))) rmSync(path.join(dir, file), { force: true });
  return `${RUNS_DIR}/${name}`;
}
