/** Co-écriture des spécifications avant la création du projet, avec le vrai CLI contre le faux modèle. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { History } from '../src/core/project/history';
import { Studio } from '../src/main/studio';
import type { StudioEvent } from '../src/shared/api';
import { FakeModel, type Block } from './fake-model';
import { temp } from './helpers';

const fake = new FakeModel();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const BRIEF = { genre: '', style: '', description: 'Un jardin hanté.' };

beforeAll(async () => {
  Object.assign(process.env, await fake.start());
});

afterAll(() => {
  fake.stop();
  delete process.env.ANTHROPIC_BASE_URL;
});

const call = (name: string, input: unknown): Block => ({ type: 'tool_use', name: `mcp__studio__${name}`, input });
const ask = (question: string) => call('ask_questions', { questions: [{ question, options: ['A', 'B'] }] });
const propose = (plan: string) => call('propose_plan', { plan });

function open() {
  const data = temp('gm-data-');
  const events: StudioEvent[] = [];
  const studio = new Studio(data, (event) => events.push(event));
  const state = async () => (await studio.specs())!;
  /** Joue un tour : les appels scénarisés, puis une fin de tour. */
  const turn = async (blocks: Block[], action: () => Promise<unknown>) => {
    const turns = [...blocks];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
    await action();
    await studio.idle();
    return state();
  };
  return { studio, events, state, turn, draft: path.join(data, 'brouillon') };
}

describe('co-écriture des spécifications', () => {
  it('questionne jusqu’au stop, rédige, corrige, puis reprend les questions', async () => {
    const { studio, turn } = open();
    await studio.prepareSpecs('Jardin', '2d', BRIEF);
    let state = await turn([ask('Quel genre ?')], () => studio.startSpecs());
    expect(state.items[0]).toMatchObject({ type: 'user', text: expect.stringMatching(/Un jardin hanté\.[\s\S]*Type de jeu : à me demander[\s\S]*Graphisme : à me demander/) });
    expect(state.pending?.questions?.[0]?.question).toBe('Quel genre ?');

    for (const question of ['Quel style ?', 'Quelle caméra ?']) {
      state = await turn([ask(question)], () => studio.replySpecs('A', 'ask'));
      expect(state.pending?.questions?.[0]?.question).toBe(question);
    }

    // Tant que l'utilisateur n'a pas dit stop, l'agent ne peut pas conclure.
    fake.toolResults.length = 0;
    state = await turn([propose('# Trop tôt'), ask('Encore ?')], () => studio.replySpecs('B', 'ask'));
    expect(fake.toolResults.join()).toContain('pas dit stop');
    expect(state.pending).toMatchObject({ questions: [{ question: 'Encore ?' }] });
    expect(state.pending?.plan).toBeUndefined();

    // Après le stop, plus de questions.
    fake.toolResults.length = 0;
    state = await turn([ask('Une dernière ?'), propose('# Jardin v1')], () => studio.replySpecs('Encore ?\n→ A\n\nStop.', 'write'));
    expect(fake.toolResults.join()).toContain('plus de questions');
    expect(state).toMatchObject({ phase: 'write', pending: { plan: '# Jardin v1' } });
    expect(state.pending?.questions).toBeUndefined();

    state = await turn([propose('# Jardin v2')], () => studio.replySpecs('Plus court', 'write'));
    expect(state.pending?.plan).toBe('# Jardin v2');
    state = await turn([ask('Quel boss ?')], () => studio.replySpecs('Continuons', 'ask'));
    expect(state.pending?.questions?.[0]?.question).toBe('Quel boss ?');
    expect(state.pending?.plan).toBeUndefined();
    expect(await studio.listProjects()).toEqual([]);
    await studio.dispose();
  });

  it('refuse une fiche sans description ou sans nom valide, et reprend les champs remplis', async () => {
    const { studio, turn, draft } = open();
    await expect(studio.prepareSpecs('Jardin', '2d', { ...BRIEF, description: ' ' })).rejects.toThrow(/Décrivez/);
    await expect(studio.prepareSpecs('Jar"din', '2d', BRIEF)).rejects.toThrow(/Nom/);
    expect(existsSync(draft)).toBe(false);
    await studio.prepareSpecs('Jardin', '3d', { ...BRIEF, genre: 'Puzzle', style: 'PSX' });
    await expect(studio.replySpecs('A', 'ask')).rejects.toThrow(/commencé/);
    await expect(studio.prepareSpecs('Autre', '3d', BRIEF)).rejects.toThrow(/déjà en cours/);
    const state = await turn([ask('?')], () => studio.startSpecs());
    expect(state.items[0]).toMatchObject({ text: expect.stringMatching(/3D[\s\S]*Puzzle[\s\S]*PSX/) });

    await studio.closeSpecs();
    expect(await studio.specs()).toBeNull();
    expect(existsSync(draft)).toBe(false);
    expect(await studio.listProjects()).toEqual([]);
    await studio.dispose();
  });

  it('reprend après une interruption sans perdre la description', async () => {
    const { studio, state, turn } = open();
    await studio.prepareSpecs('Jardin', '2d', BRIEF);
    fake.script = () => 'hang';
    await studio.startSpecs();
    await expect(studio.replySpecs('A', 'ask')).rejects.toThrow(/travaille/);
    await studio.stopSpecs();
    expect((await state()).items.at(-1)).toMatchObject({ type: 'done', ok: false });
    expect((await state()).startedAt).toBeUndefined();

    fake.requests.length = 0;
    const next = await turn([ask('Quel genre ?')], () => studio.replySpecs('Reprends', 'ask'));
    expect(fake.requests.join()).toContain('Un jardin hanté.');
    expect(next.pending?.questions).toHaveLength(1);
    // Une fois l'agent au courant, rien n'est répété.
    expect(next.items.filter((item) => item.type === 'user')).toHaveLength(2);
    await studio.dispose();
  });

  it('crée le projet avec les spécifications et les images de référence', async () => {
    const { studio, events, turn, draft } = open();
    const parent = temp();
    // Un autre projet ouvert n'est pas touché.
    const other = await studio.createProject('Autre', '2d', parent);
    await studio.openProject(other.id);

    await studio.prepareSpecs('Jardin', '2d', BRIEF);
    await expect(studio.addSpecsImage('notes.txt', PNG.toString('base64'))).rejects.toThrow(/\.png/);
    await expect(studio.addSpecsImage('gros.png', Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64'))).rejects.toThrow(/10 Mio/);
    const first = await studio.addSpecsImage('Mon Décor.png', PNG.toString('base64'));
    expect(first).toBe('assets/source/references/mon-decor.png');
    const removed = await studio.addSpecsImage('Mon Décor.png', PNG.toString('base64'));
    expect(removed).not.toBe(first);
    await studio.removeSpecsImage(removed);
    expect(await studio.specsImage(first)).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    await expect(studio.specsImage('../settings.json')).rejects.toThrow(/inconnue/);

    fake.requests.length = 0;
    await turn([{ type: 'tool_use', name: 'Read', input: { file_path: first } }, ask('Cette palette ?')], () => studio.startSpecs());
    expect(fake.requests.join()).toContain(first);
    expect(fake.toolResults.at(-1)).not.toContain('is_error\\":true');
    await expect(studio.removeSpecsImage(first)).rejects.toThrow(/déjà vu/);

    const second = await studio.addSpecsImage('boss.webp', PNG.toString('base64'));
    fake.requests.length = 0;
    await turn([propose('# Jardin')], () => studio.replySpecs('Stop', 'write'));
    expect(fake.requests.join()).toContain(second);

    const specs = `# Jardin\n\nMa version, avec ${first}.`;
    await expect(studio.createFromSpecs(parent, ' ')).rejects.toThrow(/vides/);
    // Un échec garde la discussion.
    await studio.createProject('Jardin', '2d', parent);
    await expect(studio.createFromSpecs(parent, specs)).rejects.toThrow(/pas vide/);
    expect((await studio.specs())?.pending?.plan).toBe('# Jardin');

    const project = await studio.createFromSpecs(temp(), specs);
    expect(readFileSync(path.join(project.dir, 'docs/GDD.md'), 'utf8')).toBe(`${specs}\n`);
    for (const image of [first, second]) expect(readFileSync(path.join(project.dir, image))).toEqual(PNG);
    expect(existsSync(path.join(project.dir, removed))).toBe(false);
    const [head] = new History(project.dir).log();
    expect(head?.commit?.subject).toBe('docs: spécifications du jeu');
    expect(existsSync(draft)).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'specs', state: null });
    expect((await studio.refresh()).project.id).toBe(other.id);

    // La suite passe par la demande habituelle au Développeur, sans champ vide.
    await studio.openProject(project.id);
    fake.script = () => [{ type: 'text', text: 'fin' }];
    const chat = await studio.describeGame({ ...BRIEF, specs });
    await studio.idle();
    const sent = (await studio.refresh()).chats.find((tab) => tab.id === chat)!.items.developer![0];
    expect(sent).toMatchObject({ type: 'user', text: expect.stringContaining('docs/GDD.md') });
    expect(sent).not.toMatchObject({ text: expect.stringContaining('Type de jeu :') });
    expect(readFileSync(path.join(project.dir, 'docs/GDD.md'), 'utf8')).toBe(`${specs}\n`);
    await studio.dispose();
  });
});
