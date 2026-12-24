/**
 * Fait tourner le vrai Agent SDK contre un faux serveur Messages local : le « modèle »
 * est scénarisé, mais la délégation, le garde-fou et les outils MCP sont réels.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeEnv, locateClaude } from '../src/core/agent/claude';
import type { AgentEvent } from '../src/core/agent/session';
import { RUNS_DIR, type RunUsage } from '../src/core/agent/usage';
import { listCaptures } from '../src/core/captures';
import { findXvfb } from '../src/core/tools/godot';
import { locateTools } from '../src/core/tools/locate';
import { Checkpoints } from '../src/core/project/checkpoints';
import { History } from '../src/core/project/history';
import { FakeModel, type Block } from './fake-model';
import { newProject } from './helpers';

const fake = new FakeModel();

beforeAll(async () => {
  Object.assign(process.env, await fake.start());
});

afterAll(() => {
  fake.stop();
  delete process.env.ANTHROPIC_BASE_URL;
});

describe('CLI claude', () => {
  it('ne transmet pas la session Claude Code en cours', () => {
    const env = claudeEnv({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CONFIG_DIR: '/c', PATH: '/bin' });
    expect(env).toEqual({ CLAUDE_CONFIG_DIR: '/c', PATH: '/bin' });
  });
});

describe('captures', () => {
  it.skipIf(!findXvfb())('garde chaque capture du jeu demandée par un agent, avec son auteur', async () => {
    const { runRequest } = await import('../src/core/agent/session');
    const project = await newProject('3d');
    const turns: Block[] = [
      { type: 'tool_use', name: 'mcp__studio__godot_screenshot', input: { frames: 10 } },
      { type: 'tool_use', name: 'mcp__studio__godot_screenshot', input: { frames: 20 } },
    ];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'vu' }];
    const events: AgentEvent[] = [];
    await runRequest({
      project, role: 'developer', prompt: 'Regarde le jeu', claude: locateClaude(), tools: locateTools(),
      onEvent: (event) => events.push(event),
    });
    const captures = listCaptures(project.dir);
    expect(captures.map((c) => c.label), JSON.stringify(events)).toEqual(['Jeu après 20 images', 'Jeu après 10 images']);
    expect(captures.every((c) => c.role === 'developer' && existsSync(path.join(project.dir, c.file)))).toBe(true);
    expect(events.filter((e) => e.type === 'capture')).toHaveLength(2);
  });

  it.skipIf(!findXvfb())('garde les captures d’un scénario et d’une session, et ferme la session oubliée', async () => {
    const { runRequest } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const turns: Block[] = [
      { type: 'tool_use', name: 'mcp__studio__godot_play', input: { steps: [{ wait: 2 }, { shot: 'départ' }, { shot: 'arrivée' }] } },
      { type: 'tool_use', name: 'mcp__studio__godot_session_start', input: {} },
      { type: 'tool_use', name: 'mcp__studio__godot_session_do', input: { steps: [{ get: '.:name' }, { shot: 'en session' }] } },
    ];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'vu' }];
    const events: AgentEvent[] = [];
    await runRequest({
      project, role: 'tester', prompt: 'Joue le jeu', claude: locateClaude(), tools: locateTools(),
      onEvent: (event) => events.push(event),
    });
    const captures = listCaptures(project.dir);
    expect(captures.map((c) => c.label), JSON.stringify(events)).toEqual(['en session', 'arrivée', 'départ']);
    expect(captures.every((c) => c.role === 'tester' && c.kind === 'game')).toBe(true);
    const sessions = execFileSync('ps', ['-eo', 'args']).toString().split('\n')
      .filter((line) => line.includes('play.gd') && line.includes(project.dir));
    expect(sessions).toEqual([]);
  });
});

describe('traduction des messages du SDK', () => {
  it('donne l’entrée de chaque outil et son résultat, au rôle qui l’a utilisé', async () => {
    const { translator } = await import('../src/core/agent/session');
    const events: AgentEvent[] = [];
    const translate = translator('director', (event) => events.push(event));
    const send = (message: unknown) => translate(message as Parameters<typeof translate>[0]);
    send({ type: 'assistant', parent_tool_use_id: null, message: { content: [
      { type: 'tool_use', id: 'd1', name: 'Agent', input: { subagent_type: 'artist', prompt: 'Dessine le ciel' } },
    ] } });
    send({ type: 'assistant', parent_tool_use_id: 'd1', message: { content: [
      { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'ls' } },
    ] } });
    send({ type: 'user', parent_tool_use_id: 'd1', message: { content: [
      { type: 'tool_result', tool_use_id: 'b1', content: [{ type: 'text', text: 'x'.repeat(5000) }], is_error: true },
      { type: 'tool_result', tool_use_id: 'inconnu', content: 'rien' },
    ] } });
    expect(events[0]).toMatchObject({ type: 'tool', role: 'director', name: 'Agent', id: 'd1' });
    expect((events[0] as { input: string }).input).toContain('Dessine le ciel');
    expect(events[1]).toMatchObject({ type: 'tool', role: 'artist', name: 'Bash', id: 'b1' });
    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({ type: 'result', role: 'artist', id: 'b1', error: true });
    expect((events[2] as { output: string }).output).toMatch(/^x{4000}\n… \(tronqué\)$/);
  });
});

describe('raisonnement en direct', () => {
  it('relaie les deltas de raisonnement, au rôle du sous-agent, et ignore le reste', async () => {
    const { translator } = await import('../src/core/agent/session');
    const events: AgentEvent[] = [];
    const translate = translator('director', (event) => events.push(event));
    const send = (message: unknown) => translate(message as Parameters<typeof translate>[0]);
    const delta = (parent: string | null, delta: object) => ({ type: 'stream_event', parent_tool_use_id: parent, event: { type: 'content_block_delta', index: 0, delta } });
    send({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'd1', name: 'Agent', input: { subagent_type: 'artist' } }] } });
    send(delta(null, { type: 'thinking_delta', thinking: 'Je regarde' }));
    send(delta('d1', { type: 'thinking_delta', thinking: ' le ciel' }));
    send(delta(null, { type: 'text_delta', text: 'bonjour' }));
    send(delta(null, { type: 'thinking_delta', thinking: '' }));
    send({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_stop' } });
    expect(events.slice(1)).toEqual([
      { type: 'thinking', role: 'director', text: 'Je regarde' },
      { type: 'thinking', role: 'artist', text: ' le ciel' },
    ]);
  });
});

describe('équipe d’agents', () => {
  it('pose des questions, propose un plan, et ne fait rien avant la validation', async () => {
    const { runRequest, readState } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const write = (file: string): Block => (
      { type: 'tool_use', name: 'Write', input: { file_path: path.join(project.dir, file), content: 'extends Node\n' } }
    );
    const call = (name: string, input: unknown): Block => ({ type: 'tool_use', name, input });
    const say = (text: string): Block => ({ type: 'text', text });
    const delegate = call('Agent', { description: 'code', prompt: 'Écris hello.gd', subagent_type: 'developer' });
    const events: AgentEvent[] = [];
    const run = async (turns: Record<string, Block[]>, prompt: string, approved?: string, branches?: boolean) => {
      fake.script = (actor) => [turns[actor]?.shift() ?? say('fin')];
      events.length = 0;
      await runRequest({
        project, role: 'director', prompt, approved, branches, claude: locateClaude(), tools: locateTools(),
        onEvent: (event) => events.push(event),
      });
      expect(events.at(-1), JSON.stringify(events, null, 2)).toMatchObject({ type: 'done', ok: true });
    };
    const hello = path.join(project.dir, 'scripts/hello.gd');

    // 1. Le modèle tente d'agir, puis de proposer avant les réponses : tout est refusé.
    await run({
      director: [
        write('docs/TASKS.md'),
        delegate,
        call('mcp__studio__ask_questions', { questions: [{ question: 'Quel style ?', options: ['Pixel', 'Plat'] }] }),
        call('mcp__studio__propose_plan', { plan: 'Plan avant les réponses' }),
      ],
    }, 'Fais un jeu');
    expect(fake.offered.get('director')).toEqual(expect.arrayContaining(['Read', 'mcp__studio__ask_questions']));
    for (const name of ['Write', 'Edit', 'Agent', 'mcp__studio__godot_run']) {
      expect(fake.offered.get('director')).not.toContain(name);
    }
    expect(readState(project.dir).plan).toEqual({ answered: false, role: 'director', questions: [{ question: 'Quel style ?', options: ['Pixel', 'Plat'] }] });
    expect(events.filter((e) => e.type === 'plan')).toEqual([]);

    // 2. Les réponses débloquent la proposition.
    await run({ director: [call('mcp__studio__propose_plan', { plan: '1. developer : hello.gd' })] }, 'Pixel');
    expect(readState(project.dir).plan).toEqual({ answered: true, role: 'director', plan: '1. developer : hello.gd' });
    expect(events).toContainEqual({ type: 'plan', role: 'director', plan: '1. developer : hello.gd' });
    expect(existsSync(hello)).toBe(false);
    expect(readFileSync(path.join(project.dir, 'docs/TASKS.md'), 'utf8')).toBe('# Tâches\n');
    expect(new Checkpoints(project.dir).list()).toEqual([]);

    // 3. Plan validé (retouché par l'utilisateur) : l'équipe travaille, avec ses droits.
    await run({
      director: [delegate],
      developer: [write('assets/external/interdit.txt'), write('scripts/hello.gd'), call('mcp__studio__godot_check', {})],
    }, '', '1. developer : hello.gd, sans musique', true);
    expect(new History(project.dir).branches().current).toBe('plan/1-developer-hello-gd-sans-musique');
    expect(existsSync(hello)).toBe(true);
    expect(existsSync(path.join(project.dir, 'assets/external/interdit.txt'))).toBe(false);
    expect(readFileSync(path.join(project.dir, 'docs/PLAN.md'), 'utf8')).toContain('sans musique');
    expect(events).toContainEqual(expect.objectContaining({ type: 'denied', role: 'developer', name: 'Write' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', role: 'developer', name: 'godot_check' }));
    expect(fake.toolResults.join('\n')).toContain('CHECK DONE 0');

    expect(fake.offered.get('director')).toContain('Agent');
    expect(fake.offered.get('director')).not.toContain('Bash');
    expect(fake.offered.get('developer')).toEqual(expect.arrayContaining(['Write', 'mcp__studio__godot_check']));
    for (const name of ['Agent', 'Bash', 'mcp__studio__blender_build', 'mcp__studio__propose_plan']) {
      expect(fake.offered.get('developer')).not.toContain(name);
    }
    expect(new Checkpoints(project.dir).list()[0]?.label).toBe('exécution du plan validé');
    expect(new History(project.dir).log()[0]?.commit?.subject).toBe('feat: developer : hello.gd, sans musique');
    expect(readState(project.dir).plan).toBeUndefined();
    expect(readState(project.dir).sessions.director).toBeTruthy();

    // 4. Demande claire : le plan peut venir sans questions.
    await run({ director: [call('mcp__studio__propose_plan', { plan: '1. developer : score.gd' })] }, 'Ajoute un compteur de score en haut à gauche');
    expect(readState(project.dir).plan).toMatchObject({ role: 'director', plan: '1. developer : score.gd' });
    expect(events).toContainEqual({ type: 'plan', role: 'director', plan: '1. developer : score.gd' });
  });

  it('interrompt une demande quand le modèle ne répond plus', async () => {
    const { runRequest } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    fake.script = () => 'hang';
    const events: AgentEvent[] = [];
    const started = Date.now();
    await runRequest({
      project, role: 'developer', prompt: 'Écris hello.gd', idleTimeoutMs: 2000, claude: locateClaude(), tools: locateTools(),
      onEvent: (event) => events.push(event),
    });
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(events.at(-1)).toMatchObject({ type: 'done', ok: false, error: expect.stringMatching(/Le modèle ne répond plus/) });
  }, 90_000);

  it('en cascade, refuse un plan proposé avant les questions', async () => {
    const { runRequest, readState } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const turns: Block[] = [{ type: 'tool_use', name: 'mcp__studio__propose_plan', input: { plan: 'Plan sans questions' } }];
    fake.script = (actor) => [(actor === 'director' && turns.shift()) || { type: 'text', text: 'fin' }];
    const events: AgentEvent[] = [];
    await runRequest({
      project, role: 'director', prompt: 'Fais un jeu', workflow: 'cascade', claude: locateClaude(), tools: locateTools(),
      onEvent: (event) => events.push(event),
    });
    expect(events.filter((e) => e.type === 'plan')).toEqual([]);
    expect(readState(project.dir).plan?.plan).toBeUndefined();
    expect(fake.toolResults.join('\n')).toContain('Pose d’abord tes questions');
  });

  it('fait travailler en même temps les rôles lancés dans le même message', async () => {
    const { runRequest } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const write = (file: string): Block => (
      { type: 'tool_use', name: 'Write', input: { file_path: path.join(project.dir, file), content: '# source\n' } }
    );
    const delegate = (role: string): Block => (
      { type: 'tool_use', name: 'Agent', input: { description: role, prompt: 'Au travail', subagent_type: role } }
    );
    const turns: Record<string, Block[][]> = {
      director: [[delegate('artist'), delegate('sound')]],
      artist: [[write('assets/source/ciel.py')], [write('assets/source/sol.py')]],
      sound: [[write('assets/source/audio/saut.py')]],
    };
    const calls: string[] = [];
    fake.script = (actor, step) => {
      calls.push(`${actor}:${step}`);
      return turns[actor]?.shift() ?? [{ type: 'text', text: 'fin' }];
    };
    const events: AgentEvent[] = [];
    await runRequest({
      project, role: 'director', prompt: 'Fais les assets', approved: 'artist et sound', claude: locateClaude(), tools: locateTools(),
      onEvent: (event) => events.push(event),
    });
    expect(events.at(-1), JSON.stringify(events, null, 2)).toMatchObject({ type: 'done', ok: true });
    for (const file of ['assets/source/ciel.py', 'assets/source/sol.py', 'assets/source/audio/saut.py']) {
      expect(existsSync(path.join(project.dir, file))).toBe(true);
    }
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', role: 'artist', name: 'Write', detail: path.join(project.dir, 'assets/source/sol.py') }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', role: 'sound', name: 'Write', detail: path.join(project.dir, 'assets/source/audio/saut.py') }));
    // En série, le son ne démarrerait qu'après le dernier tour du graphiste.
    expect(calls.indexOf('sound:0'), calls.join(' ')).toBeLessThan(calls.indexOf('artist:2'));
    // Le bilan de la demande ventile la consommation par rôle.
    const runs = readdirSync(path.join(project.dir, RUNS_DIR));
    expect(runs).toHaveLength(1);
    const run = JSON.parse(readFileSync(path.join(project.dir, RUNS_DIR, runs[0]!), 'utf8')) as RunUsage;
    expect(Object.keys(run.agents).sort()).toEqual(['artist', 'director', 'sound']);
    expect(run.agents.artist!.tools).toEqual({ Write: 2 });
    expect(run.agents.director!.tools).toEqual({ Agent: 2 });
    const done = events.at(-1) as Extract<AgentEvent, { type: 'done' }>;
    expect(done.top?.map((consumer) => consumer.role).sort()).toEqual(['artist', 'director', 'sound']);
    // L'application a vérifié le projet après chaque délégation, puis à la fin.
    const checks = events.filter((event): event is Extract<AgentEvent, { type: 'health' }> => event.type === 'health');
    expect(checks.map((check) => check.role).sort()).toEqual(['artist', 'sound']);
    expect(checks.every((check) => check.ok && check.line === '✅ godot_check')).toBe(true);
    expect(done.health).toBe('✅ godot_check');
    expect(execFileSync('git', ['log', '-1', '--format=%B'], { cwd: project.dir }).toString()).toContain('État : ✅ godot_check');
  });

  it('délègue tout de suite quand le chef de projet est en mode Edit', async () => {
    const { buildOptions } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const options = buildOptions({
      project, role: 'director', prompt: 'Fais un jeu', mode: 'edit', claude: locateClaude(), tools: locateTools(), onEvent: () => {},
    });
    expect(options.tools).toContain('Agent');
    expect(options.tools).toContain('Write');
    expect(Object.keys(options.agents ?? {})).toContain('developer');
    expect(options.systemPrompt).not.toContain('MODE PLAN');
  });

  it('coupe le contrôle de l’application et les vérifications des agents à la demande', async () => {
    const { buildOptions } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const base = { project, role: 'director', prompt: '', mode: 'edit' as const, claude: locateClaude(), tools: locateTools(), onEvent: () => {} };
    const checked = buildOptions(base);
    expect(checked.systemPrompt).not.toContain('Vérification désactivée');
    expect(checked.hooks?.PostToolUse).toBeDefined();
    const options = buildOptions({ ...base, health: false });
    expect(options.systemPrompt).toContain('Vérification désactivée');
    expect(options.agents?.developer?.prompt).toContain('Vérification désactivée');
    expect(options.hooks?.PostToolUse).toBeUndefined();
  });

  it('présente les agents personnalisés au chef de projet et les sert avec leur modèle', async () => {
    const { buildOptions, routing } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const narrator = {
      id: 'narrateur', title: 'Narrateur', description: 'Écrit l’histoire et les dialogues.', prompt: 'Écris dans docs/story/.',
      tools: ['library_search' as const], owns: ['docs/story/'],
    };
    const base = {
      project, role: 'director', prompt: '', approved: 'plan', agents: [narrator], claude: locateClaude(), tools: locateTools(), onEvent: () => {},
      models: { narrateur: 'ollama/qwen3:8b' }, efforts: { narrateur: 'high' as const }, router: 'http://127.0.0.1:1',
    };
    const options = buildOptions(base);
    expect(options.agents?.narrateur).toMatchObject({
      description: 'Écrit l’histoire et les dialogues.', model: 'ollama/qwen3:8b', effort: 'high',
      tools: expect.arrayContaining(['mcp__studio__library_search']),
    });
    expect(options.agents?.narrateur?.prompt).toContain('Tu es Narrateur. Écris dans docs/story/.');
    expect(options.agents?.artist?.prompt).toContain('docs/story/ (Narrateur)');
    expect(options.systemPrompt).toContain('- narrateur (Narrateur) : Écrit l’histoire et les dialogues.');
    expect(routing(base)).toBe('mixed');
    // En mode plan, le chef de projet peut lui attribuer des tâches.
    const planning = buildOptions({ ...base, approved: undefined, mode: 'plan' });
    expect(planning.systemPrompt).toMatch(/tester, narrateur\)/);
    // Seul, il travaille avec ses outils et sans équipe.
    const alone = buildOptions({ ...base, role: 'narrateur', approved: undefined });
    expect(alone.model).toBe('qwen3:8b');
    expect(alone.agents).toBeUndefined();
    expect(alone.disallowedTools).toContain('mcp__studio__godot_run');
    expect(alone.disallowedTools).not.toContain('mcp__studio__library_search');
  });

  it('dit au chef de projet de lancer un rôle à la fois quand le parallèle est coupé', async () => {
    const { buildOptions } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const options = (parallel?: boolean) => buildOptions({
      project, role: 'director', prompt: '', approved: 'plan', parallel, claude: locateClaude(), tools: locateTools(), onEvent: () => {},
    });
    expect(options().env?.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBe('3');
    expect(options().systemPrompt).toContain('en même temps');
    expect(options(false).env?.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBe('1');
    expect(options(false).systemPrompt).toContain('un seul rôle à la fois');
  });

  it('commite avec le titre et le résumé donnés par l’agent', async () => {
    const { runRequest } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const turns: Block[] = [
      { type: 'tool_use', name: 'Write', input: { file_path: path.join(project.dir, 'scripts/saut.gd'), content: 'extends Node\n' } },
      { type: 'tool_use', name: 'mcp__studio__commit_summary', input: { title: 'feat: double saut du joueur', body: '- ajoute scripts/saut.gd' } },
      { type: 'text', text: 'Fait.' },
    ];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
    const events: AgentEvent[] = [];
    const run = (prompt: string) => runRequest({
      project, role: 'developer', prompt, claude: locateClaude(), tools: locateTools(), onEvent: (event) => events.push(event),
    });
    const last = () => {
      const history = new History(project.dir);
      return history.show(history.log()[0]!.commit!.hash).message;
    };

    await run('Ajoute un truc pour sauter');
    expect(last()).toBe('feat: double saut du joueur\n\n- ajoute scripts/saut.gd\n\nÉtat : ✅ godot_check');
    expect(events).not.toContainEqual(expect.objectContaining({ type: 'tool', name: 'commit_summary' }));

    // Sans résumé : la demande donne le titre, le compte rendu le contenu.
    turns.push(
      { type: 'tool_use', name: 'Write', input: { file_path: path.join(project.dir, 'scripts/course.gd'), content: 'extends Node\n' } },
      { type: 'text', text: 'Le joueur court.' },
    );
    await run('Ajoute la course');
    expect(last()).toBe('feat: ajoute la course\n\nLe joueur court.\n\nÉtat : ✅ godot_check');

    // Ménage : la suppression passe par l'outil, le garde et le commit de la demande.
    turns.push(
      { type: 'tool_use', name: 'mcp__studio__file_delete', input: { paths: ['scripts/course.gd', '.gamemaker/state.json'] } },
      { type: 'tool_use', name: 'mcp__studio__file_delete', input: { paths: ['scripts/course.gd'] } },
      { type: 'tool_use', name: 'mcp__studio__commit_summary', input: { title: 'chore: retire la course', body: '' } },
      { type: 'text', text: 'Supprimé.' },
    );
    await run('Retire la course');
    expect(existsSync(path.join(project.dir, 'scripts/course.gd'))).toBe(false);
    expect(existsSync(path.join(project.dir, '.gamemaker/state.json'))).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ type: 'denied', name: 'mcp__studio__file_delete' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', name: 'file_delete', detail: 'scripts/course.gd' }));
    const history = new History(project.dir);
    expect(history.show(history.log()[0]!.commit!.hash).files).toContainEqual({ status: 'D', path: 'scripts/course.gd' });
  });

  it('parle à un rôle seul et reprend sa conversation', async () => {
    const { runRequest, readState } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const seen: number[] = [];
    fake.script = (_actor, step) => {
      seen.push(step);
      return [{ type: 'text', text: 'Bien reçu.' }];
    };
    const ask = () => runRequest({
      project, role: 'developer', prompt: 'Bonjour', claude: locateClaude(), tools: locateTools(), onEvent: () => {},
    });
    await ask();
    const first = readState(project.dir).sessions.developer;
    await ask();
    expect(first).toBeTruthy();
    expect(seen).toEqual([0, 1]);
    expect(fake.offered.get('developer')).not.toContain('Agent');
    expect(fake.offered.get('developer')).not.toContain('mcp__studio__blender_build');
  });

  it('parle à Claude en direct, avec les outils du CLI, et commite ce qu’il écrit', async () => {
    const { runRequest, readState } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const turns: Block[] = [];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'Fait.' }];
    const ask = async (prompt: string) => {
      const events: AgentEvent[] = [];
      await runRequest({
        project, role: 'assistant', prompt, claude: locateClaude(), tools: locateTools(), onEvent: (event) => events.push(event),
      });
      expect(events.at(-1), JSON.stringify(events, null, 2)).toMatchObject({ type: 'done', ok: true });
    };
    await ask('Que fait ce projet ?');
    const first = readState(project.dir).sessions.assistant;
    expect(first).toBeTruthy();
    const offered = fake.offered.get('assistant');
    expect(offered).toEqual(expect.arrayContaining(['Bash', 'WebFetch', 'Write', 'mcp__studio__godot_run', 'mcp__studio__commit_summary']));
    for (const name of ['Agent', 'mcp__studio__ask_questions', 'mcp__studio__propose_plan']) expect(offered).not.toContain(name);

    turns.push(
      { type: 'tool_use', name: 'Write', input: { file_path: path.join(project.dir, 'docs/GDD.md'), content: '# GDD\n' } },
      { type: 'tool_use', name: 'mcp__studio__commit_summary', input: { title: 'docs: écrit le GDD', body: '' } },
    );
    await ask('Écris le GDD');
    expect(readFileSync(path.join(project.dir, 'docs/GDD.md'), 'utf8')).toBe('# GDD\n');
    expect(new History(project.dir).log()[0]?.commit?.subject).toBe('docs: écrit le GDD');
  });

  it('en mode Plan, Claude direct pose ses questions, propose un plan puis le réalise lui-même', async () => {
    const { runRequest, readState } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const turns: Block[] = [];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'Fait.' }];
    const events: AgentEvent[] = [];
    const ask = async (prompt: string, approved?: string) => {
      events.length = 0;
      await runRequest({
        project, role: 'assistant', mode: 'plan', prompt, approved, claude: locateClaude(), tools: locateTools(), onEvent: (event) => events.push(event),
      });
      expect(events.at(-1), JSON.stringify(events, null, 2)).toMatchObject({ type: 'done', ok: true });
    };
    const gdd = path.join(project.dir, 'docs/NOTES.md');

    turns.push(
      { type: 'tool_use', name: 'Write', input: { file_path: gdd, content: '# GDD\n' } },
      { type: 'tool_use', name: 'mcp__studio__ask_questions', input: { questions: [{ question: 'Quel genre ?', options: ['Plateforme', 'Puzzle'] }] } },
    );
    await ask('Écris le GDD');
    const offered = fake.offered.get('assistant');
    expect(offered).toEqual(expect.arrayContaining(['Read', 'mcp__studio__ask_questions', 'mcp__studio__propose_plan']));
    for (const name of ['Write', 'Bash', 'Agent', 'mcp__studio__godot_run']) expect(offered).not.toContain(name);
    expect(existsSync(gdd)).toBe(false);
    expect(events).toContainEqual({ type: 'questions', role: 'assistant', questions: [{ question: 'Quel genre ?', options: ['Plateforme', 'Puzzle'] }] });
    expect(readState(project.dir).plan?.role).toBe('assistant');

    turns.push({ type: 'tool_use', name: 'mcp__studio__propose_plan', input: { plan: '1. écrire docs/NOTES.md' } });
    await ask('Plateforme');
    expect(events).toContainEqual({ type: 'plan', role: 'assistant', plan: '1. écrire docs/NOTES.md' });

    turns.push({ type: 'tool_use', name: 'Write', input: { file_path: gdd, content: '# GDD\n' } });
    await ask('', '1. écrire docs/NOTES.md');
    expect(existsSync(gdd)).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ type: 'result', role: 'assistant', output: expect.stringContaining('NOTES.md') }));
    expect(events.filter((event) => event.type === 'denied')).toEqual([]);
    expect(readState(project.dir).plan).toBeUndefined();
  });

  it('repart de zéro après une nouvelle conversation et donne la taille du contexte', async () => {
    const { forgetSession, runRequest, readState } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const seen: number[] = [];
    const done: AgentEvent[] = [];
    fake.script = (_actor, step) => {
      seen.push(step);
      return [{ type: 'text', text: 'Bien reçu.' }];
    };
    const ask = () => runRequest({
      project, role: 'developer', prompt: 'Bonjour', claude: locateClaude(), tools: locateTools(),
      onEvent: (event) => event.type === 'done' && done.push(event),
    });
    await ask();
    expect(forgetSession(project.dir, undefined, 'developer')).toBe(true);
    expect(readState(project.dir).sessions.developer).toBeUndefined();
    expect(forgetSession(project.dir, undefined, 'developer')).toBe(false);
    await ask();
    expect(seen).toEqual([0, 0]);
    expect(done.at(-1)).toMatchObject({ type: 'done', ok: true, context: expect.any(Number) });
  });

  it('règle l’effort par rôle, le remplace pour une demande et compacte les longues conversations', async () => {
    const { buildOptions, COMPACT_WINDOW } = await import('../src/core/agent/session');
    const project = await newProject('2d');
    const base = {
      project, role: 'director' as const, prompt: 'x', approved: 'plan', claude: locateClaude(), tools: locateTools(), onEvent: () => {},
      efforts: { director: 'high' as const, artist: 'low' as const },
    };
    const options = buildOptions(base);
    expect(options.effort).toBe('high');
    expect(options.agents?.artist?.effort).toBe('low');
    expect(options.settings).toMatchObject({ autoCompactWindow: COMPACT_WINDOW });
    expect(buildOptions({ ...base, compactWindow: 50_000 }).settings).toMatchObject({ autoCompactWindow: 50_000 });
    const forced = buildOptions({ ...base, effort: 'max' });
    expect(forced.effort).toBe('max');
    expect(forced.agents?.artist?.effort).toBe('max');
  });
});
