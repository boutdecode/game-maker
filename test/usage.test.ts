import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNS_DIR, saveRun, UsageLog } from '../src/core/agent/usage';
import { temp } from './helpers';

const assistant = (id: string, content: unknown[], usage: object, parent: string | null = null) =>
  ({ type: 'assistant', parent_tool_use_id: parent, message: { id, content, usage } }) as unknown as SDKMessage;
const user = (content: unknown[], parent: string | null = null) =>
  ({ type: 'user', parent_tool_use_id: parent, message: { role: 'user', content } }) as unknown as SDKMessage;

describe('bilan de consommation', () => {
  it('ventile tokens, contexte, images et outils par agent, sous-agents compris', () => {
    const log = new UsageLog('director');
    const delegate = assistant('m1', [{ type: 'tool_use', id: 'd1', name: 'Agent', input: { subagent_type: 'developer' } }],
      { input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 50 });
    log.record(delegate);
    // Le SDK répète l'usage du même message sur chacun de ses blocs : compté une fois.
    log.record(delegate);
    log.record(assistant('m2', [{ type: 'tool_use', id: 't1', name: 'mcp__studio__godot_play', input: {} }],
      { input_tokens: 20000, cache_creation_input_tokens: 1000, output_tokens: 300 }, 'd1'));
    log.record(user([{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'OK' }, { type: 'image' }, { type: 'image' }] }], 'd1'));
    log.record(user([{ type: 'tool_result', tool_use_id: 'd1', content: 'rapport du développeur' }]));
    log.denied('developer');

    expect(log.agents.director).toMatchObject({ calls: 1, cacheRead: 9000, maxContext: 9100, tools: { Agent: 1 }, resultChars: 22 });
    expect(log.agents.developer).toMatchObject({ calls: 1, input: 20000, cacheWrite: 1000, output: 300, maxContext: 21000, images: 2, tools: { godot_play: 1 }, denied: 1 });
    expect(log.top().map((consumer) => consumer.role)).toEqual(['developer', 'director']);
  });

  it('garde les 50 derniers bilans', () => {
    const dir = temp();
    for (let i = 0; i < 52; i++) {
      saveRun(dir, { chat: 'main', role: 'director', label: `demande ${i}`, startedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), durationMs: 1, ok: true, costUsd: 0, tokens: 0, agents: {} });
    }
    const files = readdirSync(path.join(dir, RUNS_DIR)).sort();
    expect(files).toHaveLength(50);
    expect(JSON.parse(readFileSync(path.join(dir, RUNS_DIR, files.at(-1)!), 'utf8')).label).toBe('demande 51');
  });
});
