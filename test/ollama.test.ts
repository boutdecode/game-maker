import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locateClaude } from '../src/core/agent/claude';
import { deleteOllamaModel, isOllamaUrl, listOllamaModels, ollamaEnv, ollamaInventory, pullOllamaModel } from '../src/core/agent/ollama';
import { estimateCost } from '../src/core/agent/pricing';
import { buildOptions, routing } from '../src/core/agent/session';
import { locateTools } from '../src/core/tools/locate';
import { newProject } from './helpers';

let server: Server;
let url: string;
let pulled: unknown;
let deleted: string | undefined;

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/api/pull' || request.url === '/api/delete') {
      let body = '';
      request.on('data', (chunk: Buffer) => { body += chunk; });
      request.on('end', () => {
        const parsed = JSON.parse(body) as { model: string; stream?: boolean };
        if (request.url === '/api/delete') {
          deleted = parsed.model;
          return void response.end();
        }
        pulled = parsed;
        if (parsed.model === 'absent') {
          response.writeHead(200);
          return void response.end(`${JSON.stringify({ status: 'pulling manifest' })}\n${JSON.stringify({ error: 'modèle introuvable' })}\n`);
        }
        // Lignes coupées au hasard : le client doit les recoller.
        const lines = [{ status: 'pulling manifest' }, { status: 'pulling a1', total: 10, completed: 5 }, { status: 'pulling a1', total: 10, completed: 10 }, { status: 'success' }]
          .map((line) => JSON.stringify(line)).join('\n');
        response.write(lines.slice(0, 30));
        setTimeout(() => response.end(lines.slice(30)), 20);
      });
      return;
    }
    if (request.url !== '/api/tags') return void response.writeHead(404).end();
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      models: [
        { name: 'qwen:27b', size: 1024, capabilities: ['completion', 'tools'], details: { family: 'qwen3', parameter_size: '27B', quantization_level: 'Q4_K_M' } },
        { name: 'embed', capabilities: ['embedding'] },
        { name: 'ancien' },
      ],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => server.close());

describe('Ollama', () => {
  it('ne liste que les modèles qui savent appeler des outils', async () => {
    expect(await listOllamaModels(url)).toEqual(['ancien', 'qwen:27b']);
  });

  it('dit quand Ollama ne répond pas', async () => {
    await expect(listOllamaModels('http://127.0.0.1:1', 1000)).rejects.toThrow(/ne répond pas/);
  });

  it('reconnaît une adresse http', () => {
    expect(isOllamaUrl('http://localhost:11434')).toBe(true);
    expect(isOllamaUrl('localhost:11434')).toBe(false);
    expect(isOllamaUrl('file:///tmp')).toBe(false);
  });

  it('branche le CLI sur Ollama quand tous les rôles y sont, tâches de fond comprises', async () => {
    const project = await newProject('2d');
    const base = { project, role: 'assistant' as const, prompt: '', claude: locateClaude(), tools: locateTools(), onEvent: () => {} };
    const request = { ...base, models: { assistant: 'ollama/qwen:27b' }, ollama: { url: `${url}/` } };
    expect(routing(request)).toBe('ollama');
    const options = buildOptions(request);
    expect(options.model).toBe('qwen:27b');
    expect(options.maxBudgetUsd).toBeUndefined();
    expect(options.env).toMatchObject({ ...ollamaEnv(url, 'qwen:27b'), ANTHROPIC_BASE_URL: url, ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen:27b' });
    expect(options.env?.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('16384');
    expect(routing(base)).toBe('claude');
    expect(buildOptions(base).env?.ANTHROPIC_AUTH_TOKEN).toBe(process.env.ANTHROPIC_AUTH_TOKEN);
    expect(buildOptions(base).env?.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe(process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS);
  });

  it('passe par le routeur quand l’équipe mêle Claude et Ollama', async () => {
    const project = await newProject('2d');
    const request = {
      project, role: 'director' as const, mode: 'edit' as const, prompt: '', claude: locateClaude(), tools: locateTools(), onEvent: () => {},
      models: { director: 'claude-opus-5-5', developer: 'ollama/qwen:27b' }, router: 'http://127.0.0.1:9',
    };
    expect(routing(request)).toBe('mixed');
    const options = buildOptions(request);
    expect(options.model).toBe('claude-opus-5-5');
    expect(options.agents?.developer?.model).toBe('ollama/qwen:27b');
    expect(options.env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9');
    expect(options.env?.ANTHROPIC_AUTH_TOKEN).toBe(process.env.ANTHROPIC_AUTH_TOKEN);
    expect(options.maxBudgetUsd).toBeUndefined();
    // Seul, un rôle direct ne dépend que de son propre modèle.
    expect(routing({ ...request, role: 'developer' as const })).toBe('ollama');
  });

  it('détaille les modèles installés, appel d’outils compris', async () => {
    const inventory = await ollamaInventory(url);
    expect(inventory.map((model) => [model.name, model.tools])).toEqual([['ancien', true], ['embed', false], ['qwen:27b', true]]);
    expect(inventory.find((model) => model.name === 'qwen:27b')).toMatchObject({ size: 1024, detail: 'qwen3 · 27B · Q4_K_M' });
  });

  it('télécharge un modèle en suivant l’avancement, et le supprime', async () => {
    const steps: (number | null)[] = [];
    await pullOllamaModel(url, 'hf.co/org/depot:Q4_K_M', (fraction) => steps.push(fraction));
    expect(pulled).toEqual({ model: 'hf.co/org/depot:Q4_K_M', stream: true });
    expect(steps).toEqual([null, 0.5, 1, null]);
    await expect(pullOllamaModel(url, 'absent', () => {})).rejects.toThrow(/introuvable/);
    await deleteOllamaModel(url, 'qwen:27b');
    expect(deleted).toBe('qwen:27b');
  });

  it('ne compte rien pour un modèle local', () => {
    const usage = { input_tokens: 1000, output_tokens: 1000 };
    expect(estimateCost('qwen:27b', usage)).toBe(0);
    expect(estimateCost('claude-inconnu', usage)).toBeGreaterThan(0);
  });
});
