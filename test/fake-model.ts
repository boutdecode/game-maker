/**
 * Faux serveur Messages local : le « modèle » est scénarisé, mais le CLI claude,
 * la délégation, le garde-fou et les outils MCP sont réels.
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

export type Block = { type: 'text'; text: string } | { type: 'tool_use'; name: string; input: unknown };

interface Body {
  system?: unknown;
  messages: { role: string; content: unknown }[];
  tools?: { name: string }[];
}

function sse(blocks: Block[]): string {
  const id = () => Math.random().toString(36).slice(2);
  const events: [string, object][] = [['message_start', {
    message: {
      id: `msg_${id()}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5',
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
    },
  }]];
  blocks.forEach((block, index) => {
    const text = block.type === 'text';
    events.push(['content_block_start', {
      index,
      content_block: text ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${id()}`, name: block.name, input: {} },
    }]);
    events.push(['content_block_delta', {
      index,
      delta: text ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
    }]);
    events.push(['content_block_stop', { index }]);
  });
  const stop = blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
  events.push(['message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } }]);
  events.push(['message_stop', {}]);
  return events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join('');
}

export class FakeModel {
  /** 'hang' : le flux s'ouvre puis ne dit plus rien, comme une API bloquée. */
  script: (actor: string, step: number) => Block[] | 'hang' = () => [{ type: 'text', text: 'ok' }];
  readonly offered = new Map<string, string[]>();
  readonly toolResults: string[] = [];
  /** Messages reçus à chaque appel, en JSON. */
  readonly requests: string[] = [];
  private server?: Server;

  /** Retourne les variables d'environnement qui isolent `claude` du vrai compte. */
  async start(): Promise<Record<string, string>> {
    this.server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => (raw += chunk));
      request.on('end', () => {
        if (!request.url?.startsWith('/v1/messages') || request.url.includes('count_tokens')) {
          response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10}');
          return;
        }
        const blocks = this.reply(JSON.parse(raw) as Body);
        if (blocks === 'hang') {
          response.writeHead(200, { 'content-type': 'text/event-stream' }).write(sse([]).split('\n\n')[0] + '\n\n');
          return;
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse(blocks));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    return {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`,
      ANTHROPIC_API_KEY: 'sk-ant-test',
      CLAUDE_CONFIG_DIR: mkdtempSync(path.join(tmpdir(), 'gm-claude-')),
    };
  }

  stop(): void {
    this.server?.closeAllConnections();
    this.server?.close();
  }

  private reply(body: Body): Block[] | 'hang' {
    const system = JSON.stringify(body.system ?? '');
    const actor = system.includes('Tu diriges un petit studio') ? 'director'
      : system.includes('sans rôle ni équipe') ? 'assistant'
      : system.includes('Tu es développeur') ? 'developer'
        : system.includes('Tu es graphiste') ? 'artist'
          : system.includes('Tu es sound designer') ? 'sound'
            : system.includes('Tu es testeur') ? 'tester' : 'other';
    this.offered.set(actor, (body.tools ?? []).map((t) => t.name));
    this.requests.push(JSON.stringify(body.messages));
    for (const message of body.messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as { type: string }[]) {
        if (block.type === 'tool_result') this.toolResults.push(JSON.stringify(block));
      }
    }
    if (actor === 'other') return [{ type: 'text', text: 'ok' }];
    return this.script(actor, body.messages.filter((m) => m.role === 'assistant').length);
  }
}
