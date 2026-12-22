import { describe, expect, it } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { Watchdog } from '../src/core/agent/watchdog';

const assistant = (blocks: object[]) => ({ type: 'assistant', message: { content: blocks } }) as unknown as SDKMessage;
const user = (blocks: object[]) => ({ type: 'user', message: { content: blocks } }) as unknown as SDKMessage;

describe('délai d’inactivité', () => {
  const setup = () => {
    let time = 0;
    let idle = 0;
    const watchdog = new Watchdog(1000, () => idle++, () => time);
    return { watchdog, advance: (ms: number) => { time += ms; watchdog.check(); }, fired: () => idle };
  };

  it('interrompt quand le modèle n’envoie plus rien', () => {
    const { watchdog, advance, fired } = setup();
    advance(900);
    watchdog.record(assistant([{ type: 'text', text: '…' }]));
    advance(900);
    expect(fired()).toBe(0);
    advance(200);
    expect(fired()).toBe(1);
    expect(watchdog.stalled).toBe(true);
    advance(5000);
    expect(fired()).toBe(1);
  });

  it('ne compte pas le temps d’un outil, mais compte celui d’une délégation', () => {
    const { watchdog, advance, fired } = setup();
    watchdog.record(assistant([{ type: 'tool_use', id: 't1', name: 'mcp__studio__godot_play' }]));
    advance(60_000);
    expect(fired()).toBe(0);
    watchdog.record(user([{ type: 'tool_result', tool_use_id: 't1' }]));
    watchdog.record(assistant([{ type: 'tool_use', id: 'a1', name: 'Agent' }]));
    advance(1500);
    expect(fired()).toBe(1);
    watchdog.stop();
  });

  it('ne compte pas le temps d’un contrôle de l’application', async () => {
    const { watchdog, advance, fired } = setup();
    await watchdog.busy(async () => advance(10_000));
    expect(fired()).toBe(0);
    advance(500);
    expect(fired()).toBe(0);
    watchdog.stop();
  });
});
