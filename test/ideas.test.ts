/** Boîte à idées : stockage, cycle de vie, et challenge avec le vrai CLI contre le faux modèle. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listIdeas, saveIdea, tasksOf } from '../src/core/ideas';
import { History } from '../src/core/project/history';
import { Studio } from '../src/main/studio';
import { FakeModel, type Block } from './fake-model';
import { newProject, temp } from './helpers';

const fake = new FakeModel();

beforeAll(async () => {
  Object.assign(process.env, await fake.start());
});

afterAll(() => {
  fake.stop();
  delete process.env.ANTHROPIC_BASE_URL;
});

async function open() {
  const studio = new Studio(temp('gm-data-'), () => {});
  const project = await studio.createProject('Essai', '2d', path.join(temp(), 'jeu'));
  await studio.openProject(project.id);
  const tasks = () => readFileSync(path.join(project.dir, 'docs/TASKS.md'), 'utf8');
  const idea = async () => (await studio.ideas())[0]!;
  return { studio, project, tasks, idea };
}

const PLAN = `Recommandation : retenir.

## Tâches
- developer : double saut
  - détail ignoré
2. sound : bruit du saut

## Laissé de côté
- le planeur`;

describe('stockage', () => {
  it('garde les idées d’une lecture à l’autre et refuse un titre vide', async () => {
    const { dir } = await newProject('2d');
    const first = saveIdea(dir, { title: '  Double   saut ', description: ' En l’air. ' });
    saveIdea(dir, { title: 'Planeur', description: '' });
    saveIdea(dir, { id: first.id, title: 'Triple saut', description: '' });
    expect(listIdeas(dir).map((idea) => [idea.title, idea.status])).toEqual([['Triple saut', 'new'], ['Planeur', 'new']]);
    expect(() => saveIdea(dir, { title: ' ', description: '' })).toThrow(/titre/);
  });

  it('tire les tâches de la section « Tâches » du plan', () => {
    expect(tasksOf(PLAN, 'Saut')).toEqual(['- [ ] developer : double saut', '- [ ] sound : bruit du saut']);
    expect(tasksOf('Un plan sans section', 'Saut')).toEqual(['- [ ] Saut']);
  });
});

describe('cycle de vie', () => {
  it('inscrit une idée retenue dans les tâches, une seule fois', async () => {
    const { studio, project, tasks, idea } = await open();
    const { id } = await studio.saveIdea({ title: 'Double saut', description: 'En l’air.' });
    await expect(studio.taskIdea(id, false)).rejects.toThrow(/Retenez/);

    await studio.setIdeaStatus(id, 'retained', PLAN);
    await studio.taskIdea(id, false);
    await studio.taskIdea(id, false);
    expect((await idea()).status).toBe('tasked');
    expect(tasks().match(/## Double saut/g)).toHaveLength(1);
    expect(tasks()).toContain('- [ ] sound : bruit du saut');
    const [detail] = readdirSync(path.join(project.dir, 'docs/idees'));
    expect(readFileSync(path.join(project.dir, 'docs/idees', detail!), 'utf8')).toContain('le planeur');
    expect(new History(project.dir).log()[0]?.commit?.subject).toBe('docs: tâches de l’idée « Double saut »');

    // Remise dans les retenues puis réinscrite : pas de doublon.
    await studio.setIdeaStatus(id, 'retained');
    await studio.taskIdea(id, false);
    expect(tasks().match(/## Double saut/g)).toHaveLength(1);
    await studio.dispose();
  });
});

describe('challenge', () => {
  it('critique l’idée sans rien modifier, puis la réalise à la demande', async () => {
    const { studio, project, tasks, idea } = await open();
    const { id } = await studio.saveIdea({ title: 'Double saut', description: 'En l’air.' });
    const call = (name: string, input: unknown): Block => ({ type: 'tool_use', name, input });
    const script = (turns: Block[]) => {
      fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
    };

    script([call('mcp__studio__ask_questions', { questions: [{ question: 'Pour qui ?', options: [] }] })]);
    const chat = await studio.challengeIdea(id);
    await studio.idle();
    expect(await idea()).toMatchObject({ status: 'challenging', chat });
    const tab = (await studio.refresh()).chats.find((other) => other.id === chat)!;
    expect(tab.title).toBe('💡 Double saut');
    expect(tab.pending?.questions).toHaveLength(1);

    script([call('mcp__studio__propose_plan', { plan: PLAN })]);
    await studio.send(chat, 'director', 'Pour les débutants');
    await studio.idle();
    expect((await idea()).plan).toBe(PLAN);
    expect(tasks()).toBe('# Tâches\n');
    expect(existsSync(path.join(project.dir, 'docs/PLAN.md'))).toBe(false);
    await expect(studio.approvePlan(chat, PLAN)).rejects.toThrow(/Retenez/);

    await studio.setIdeaStatus(id, 'retained');
    expect((await studio.refresh()).chats.find((other) => other.id === chat)!.pending).toBeNull();

    script([]);
    expect(await studio.taskIdea(id, true)).toBe(chat);
    await studio.idle();
    expect((await idea()).status).toBe('tasked');
    expect(tasks()).toContain('- [ ] developer : double saut');
    expect(readFileSync(path.join(project.dir, 'docs/PLAN.md'), 'utf8')).toContain('Recommandation');
    expect((await studio.refresh()).chats.find((other) => other.id === chat)!.items.director!.at(-1)).toMatchObject({ type: 'done', ok: true });
    await studio.dispose();
  });

  it('délie l’idée quand son onglet est fermé', async () => {
    const { studio, idea } = await open();
    const { id } = await studio.saveIdea({ title: 'Planeur', description: '' });
    fake.script = () => [{ type: 'text', text: 'Avis.' }];
    const chat = await studio.challengeIdea(id);
    await studio.idle();
    await studio.closeChat(chat);
    expect(await idea()).toMatchObject({ status: 'new' });
    expect((await idea()).chat).toBeUndefined();
    await studio.dispose();
  });
});
