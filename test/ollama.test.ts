import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locateClaude } from '../src/core/agent/claude';
import { isKnownModel, isOllamaUrl, listOllamaModels, ollamaEnv } from '../src/core/agent/ollama';
import { estimateCost } from '../src/core/agent/pricing';
import { buildOptions, routing } from '../src/core/agent/session';
import { locateTools } from '../src/core/tools/locate';
import { newProject } from './helpers';

let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url !== '/api/tags') return void response.writeHead(404).end();
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      models: [
        { name: 'qwen:27b', capabilities: ['completion', 'tools'] },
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

  it('reconnaît les noms de modèles', () => {
    expect(isKnownModel('claude-opus-5-5')).toBe(true);
    expect(isKnownModel('ollama/qwen:27b')).toBe(true);
    expect(isKnownModel('ollama/')).toBe(false);
    expect(isKnownModel('qwen:27b')).toBe(false);
  });

  it('ne compte rien pour un modèle local', () => {
    const usage = { input_tokens: 1000, output_tokens: 1000 };
    expect(estimateCost('qwen:27b', usage)).toBe(0);
    expect(estimateCost('claude-inconnu', usage)).toBeGreaterThan(0);
  });
});
