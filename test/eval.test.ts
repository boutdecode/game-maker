/** Le banc d'évaluation, déroulé sur le faux modèle : vrais CLI claude, Godot et contrôles. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locateClaude } from '../src/core/agent/claude';
import { evaluateBrief, loadBriefs, summarize, type EvalBrief } from '../src/core/eval';
import { appRoot } from '../src/core/paths';
import { locateTools } from '../src/core/tools/locate';
import { FakeModel, type Block } from './fake-model';
import { temp } from './helpers';

const fake = new FakeModel();
beforeAll(async () => {
  Object.assign(process.env, await fake.start());
});
afterAll(() => {
  fake.stop();
  delete process.env.ANTHROPIC_BASE_URL;
});

const brief: EvalBrief = {
  id: 'essai', kind: '2d', genre: 'Arcade', style: 'Formes simples', description: 'Un carré qui avance.',
  request: 'Fais avancer le carré.',
};

describe('banc d’évaluation', () => {
  it('fournit des fiches de référence valides', () => {
    const briefs = loadBriefs(path.join(appRoot, 'eval/briefs'));
    expect(briefs.length).toBeGreaterThanOrEqual(5);
    expect(new Set(briefs.map((item) => item.kind))).toEqual(new Set(['2d', '3d']));
  });

  it('déroule une fiche sans personne : questions, plan validé, exécution, puis mesures', async () => {
    const workDir = temp();
    const call = (name: string, input: unknown): Block => ({ type: 'tool_use', name, input });
    const scenario = JSON.stringify({ description: 'Le carré avance', steps: [{ wait: 5 }, { expect: '.:position:x', op: '>', value: 0 }] });
    const turns: Record<string, Block[]> = {
      developer: [
        call('Write', { file_path: path.join(workDir, 'essai/AGENTS.md'), content: '# Règles\n' }),
        { type: 'text', text: 'Fiche écrite.' },
        call('Write', { file_path: path.join(workDir, 'essai/scripts/main.gd'), content: 'extends Node2D\nfunc _process(_d: float) -> void:\n\tposition.x += 1\n' }),
        { type: 'text', text: 'Le carré avance.' },
      ],
      director: [
        call('mcp__studio__ask_questions', { questions: [{ question: 'Vitesse ?', options: ['Lente', 'Rapide'] }] }),
        { type: 'text', text: 'J’attends les réponses.' },
        call('mcp__studio__propose_plan', { plan: '1. developer : faire avancer le carré' }),
        { type: 'text', text: 'Plan proposé.' },
        call('Agent', { description: 'code', prompt: 'Fais avancer le carré', subagent_type: 'developer' }),
        { type: 'text', text: 'Terminé.' },
      ],
    };
    // Le scénario d'acceptation existe avant le code, comme l'écrirait le designer.
    fake.script = (actor) => {
      if (actor === 'director' && turns.director!.length === 2 && !existsSync(path.join(workDir, 'essai/tests/acceptance/avance.json'))) {
        mkdirSync(path.join(workDir, 'essai/tests/acceptance'), { recursive: true });
        writeFileSync(path.join(workDir, 'essai/tests/acceptance/avance.json'), scenario);
      }
      return [turns[actor]?.shift() ?? { type: 'text', text: 'fin' }];
    };

    const result = await evaluateBrief(brief, { workDir, base: { claude: locateClaude(), tools: locateTools() } });
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ id: 'essai', ok: true, playable: true, requests: 4, score: null });
    expect(result.health?.acceptance).toEqual({ passed: 1, total: 1, failing: [] });
    expect(result.tokens).toBeGreaterThan(0);
    expect(Object.keys(result.maxContext)).toEqual(expect.arrayContaining(['director', 'developer']));
    expect(readFileSync(path.join(workDir, 'essai/scripts/main.gd'), 'utf8')).toContain('position.x += 1');
    // Le registre de l'utilisateur n'est pas touché : les projets d'éval ont le leur.
    expect(existsSync(path.join(workDir, '.registry/projects.json'))).toBe(true);

    const summary = summarize('essai', [result, { ...result, id: 'autre', ok: false, playable: false, error: 'x' }]);
    expect(summary).toMatchObject({ briefs: 2, completed: 1, playable: 1, scenarios: { passed: 2, total: 2 } });
  }, 300_000);
});
