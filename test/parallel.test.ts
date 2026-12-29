/** Onglets en parallèle : coordination, git, et le vrai CLI claude contre le faux modèle. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locateClaude } from '../src/core/agent/claude';
import { Coordinator } from '../src/core/agent/coordinator';
import { readState, runRequest, threadOf, type AgentEvent } from '../src/core/agent/session';
import { locateTools } from '../src/core/tools/locate';
import { Checkpoints } from '../src/core/project/checkpoints';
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

const job = (chat: string, extra = {}) => ({ chat, name: chat, writes: true, ...extra });
const write = (dir: string, file: string, content: string): Block => (
  { type: 'tool_use', name: 'Write', input: { file_path: path.join(dir, file), content } }
);
const subjects = (dir: string) => new History(dir).log().flatMap((line) => line.commit?.subject ?? []);

describe('coordination', () => {
  it('réserve un fichier à un seul onglet jusqu’à la fin de sa demande', () => {
    const coordinator = new Coordinator();
    const a = coordinator.join(job('a'));
    const b = coordinator.join(job('b'));
    expect(() => coordinator.join(job('a'))).toThrow(/déjà/);
    expect(a.claim('scripts/x.gd')).toBeNull();
    expect(a.claim('scripts/x.gd')).toBeNull();
    expect(b.claim('scripts/x.gd')).toMatch(/réservé par l’onglet « a »/);
    expect(a.claim('docs/TASKS.md')).toBeNull();
    expect(b.claim('docs/TASKS.md')).toBeNull();
    a.release();
    expect(b.claim('scripts/x.gd')).toBeNull();
  });

  it('isole le plan sur branche et n’exécute qu’un plan à la fois', () => {
    const coordinator = new Coordinator();
    const plan = coordinator.join(job('a', { plan: true }));
    expect(() => coordinator.join(job('b', { plan: true }))).toThrow(/déjà en cours/);
    expect(() => coordinator.join(job('b', { plan: true, exclusive: true }))).toThrow(/s’exécute seul/);
    plan.release();
    const branch = coordinator.join(job('a', { plan: true, exclusive: true }));
    expect(() => coordinator.join(job('b'))).toThrow(/sa branche/);
    // La planification ne modifie rien : elle reste permise.
    coordinator.join(job('c', { writes: false })).release();
    branch.release();
    coordinator.join(job('b')).release();
  });

  it('ne commite que les chemins donnés', async () => {
    const { dir } = await newProject('2d');
    const history = new History(dir);
    await history.ensure('départ');
    writeFileSync(path.join(dir, 'a.txt'), 'a');
    writeFileSync(path.join(dir, 'b.txt'), 'b');
    expect(await history.commit('rien', ['absent.txt'])).toBe(false);
    expect(await history.commit('rien', [])).toBe(false);
    expect(await history.commit('a seul', ['a.txt', 'a.txt.import'])).toBe(true);
    expect(history.show(history.log()[0]!.commit!.hash).files.map((f) => f.path)).toEqual(['a.txt']);
  });
});

describe('deux onglets', () => {
  it('refuse le fichier réservé, commite à part et partage le point de sauvegarde', async () => {
    const project = await newProject('2d');
    await new History(project.dir).ensure('départ');
    const coordinator = new Coordinator();

    // Un autre onglet est au milieu de son travail.
    const other = coordinator.join(job('c1'));
    await new Checkpoints(project.dir).save(other.start('autre tâche').label);
    expect(other.claim('scripts/pris.gd')).toBeNull();
    writeFileSync(path.join(project.dir, 'scripts/pris.gd'), '# en cours\n');

    const turns = [write(project.dir, 'scripts/pris.gd', '# volé\n'), write(project.dir, 'scripts/libre.gd', 'extends Node\n')];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
    const events: AgentEvent[] = [];
    const ticket = coordinator.join(job('c2'));
    await runRequest({
      project, chat: 'c2', ticket, role: 'developer', prompt: 'Ma tâche', claude: locateClaude(), tools: locateTools(),
      onEvent: (event) => events.push(event),
    });

    expect(events).toContainEqual(expect.objectContaining({ type: 'denied', reason: expect.stringContaining('réservé') }));
    expect(readFileSync(path.join(project.dir, 'scripts/pris.gd'), 'utf8')).toBe('# en cours\n');
    expect(subjects(project.dir)).toEqual(['feat: ma tâche', 'chore: création du projet']);
    const history = new History(project.dir);
    // Le .uid vient du contrôle de fin de demande (godot_check), qui importe le nouveau script.
    expect(history.show(history.log()[0]!.commit!.hash).files.map((f) => f.path)).toEqual(['scripts/libre.gd', 'scripts/libre.gd.uid']);
    expect(new Checkpoints(project.dir).list().map((c) => c.label)).toEqual(['autre tâche + Ma tâche']);
    expect(threadOf(readState(project.dir), 'c2').sessions.developer).toBeTruthy();
    expect(readState(project.dir).sessions.developer).toBeUndefined();
  });

  it('ordonne les sauvegardes de demandes envoyées ensemble, puis en refait une pour la suivante', async () => {
    const project = await newProject('2d');
    const coordinator = new Coordinator();
    const ask = async (chat: string, prompt: string) => {
      const ticket = coordinator.join(job(chat));
      fake.script = () => [{ type: 'text', text: 'Fait.' }];
      try {
        await runRequest({ project, chat, ticket, role: 'developer', prompt, claude: locateClaude(), tools: locateTools(), onEvent: () => {} });
      } finally {
        ticket.release();
      }
    };
    const labels = () => new Checkpoints(project.dir).list().map((c) => c.label);
    await Promise.all([ask('main', 'première'), ask('c1', 'deuxième')]);
    expect(labels()).toEqual(['première + deuxième']);
    await ask('main', 'troisième');
    expect(labels()).toEqual(['troisième', 'première + deuxième']);
  });

  it('écrit à côté de docs/PLAN.md le plan exécuté pendant un autre', async () => {
    const project = await newProject('2d');
    const coordinator = new Coordinator();
    fake.script = () => [{ type: 'text', text: 'Fait.' }];
    const execute = async (chat: string, approved: string) => {
      const ticket = coordinator.join(job(chat));
      try {
        await runRequest({ project, chat, ticket, role: 'assistant', prompt: '', approved, claude: locateClaude(), tools: locateTools(), onEvent: () => {} });
      } finally {
        ticket.release();
      }
    };
    await Promise.all([execute('main', '# Premier'), execute('c1', '# Second')]);
    const plans = ['docs/PLAN.md', 'docs/PLAN-main.md', 'docs/PLAN-c1.md']
      .filter((file) => existsSync(path.join(project.dir, file)))
      .map((file) => readFileSync(path.join(project.dir, file), 'utf8').trim());
    expect(plans.sort()).toEqual(['# Premier', '# Second']);
  });

  it('n’écrase pas un document partagé modifié depuis sa lecture', async () => {
    const project = await newProject('2d');
    const assets = path.join(project.dir, 'docs/ASSETS.md');
    writeFileSync(assets, '# Assets\n');
    let step = 0;
    fake.script = () => {
      step++;
      if (step === 1) return [{ type: 'tool_use', name: 'Read', input: { file_path: assets } }];
      if (step === 2) {
        writeFileSync(assets, '# Assets\n- ajout d’un autre onglet\n');
        return [write(project.dir, 'docs/ASSETS.md', '# Assets\n- le mien\n')];
      }
      return [{ type: 'text', text: 'fin' }];
    };
    await runRequest({
      project, role: 'artist', prompt: 'Note', claude: locateClaude(), tools: locateTools(), onEvent: () => {},
    });
    expect(readFileSync(assets, 'utf8')).toContain('ajout d’un autre onglet');
  });

  it('travaillent en même temps depuis l’application, chacun avec son fil', async () => {
    fake.script = (actor) => [{ type: 'text', text: `Réponse ${actor}.` }];
    const studio = new Studio(temp(), () => {});
    const project = await studio.createProject('Parallèle', '2d', temp());
    await studio.openProject(project.id);
    const second = await studio.newChat();
    await Promise.all([studio.send('main', 'developer', 'Un'), studio.send(second, 'developer', 'Deux\nsuite')]);
    expect((await studio.activity()).runs.map((run) => run.chat).sort()).toEqual([second, 'main'].sort());
    await expect(studio.send(second, 'developer', 'Encore')).rejects.toThrow(/déjà/);
    await expect(studio.closeChat(second)).rejects.toThrow(/Arrêtez/);
    await expect(studio.switchBranch('main')).rejects.toThrow(/Arrêtez/);
    await studio.idle();

    const { chats } = await studio.refresh();
    expect(chats.map((chat) => chat.title)).toEqual(['Principal', 'Deux']);
    expect(chats[1]!.items.developer).toContainEqual({ type: 'user', text: 'Deux\nsuite' });
    expect(chats[1]!.items.developer?.at(-1)).toMatchObject({ type: 'done', ok: true });
    const state = readState(project.dir);
    expect(threadOf(state, second).sessions.developer).not.toBe(state.sessions.developer);

    await expect(studio.send(second, 'developer', 'x', 'énorme' as never)).rejects.toThrow(/Effort inconnu/);
    await studio.newSession(second, 'developer');
    expect(threadOf(readState(project.dir), second).sessions.developer).toBeUndefined();
    expect(readState(project.dir).sessions.developer).toBe(state.sessions.developer);
    expect((await studio.refresh()).chats[1]!.items.developer?.at(-1)).toMatchObject({ type: 'note' });

    await studio.renameChat(second, '  Les ennemis  ');
    await studio.renameChat('main', 'Base');
    await expect(studio.renameChat(second, ' ')).rejects.toThrow(/vide/);
    expect((await studio.refresh()).chats.map((chat) => chat.title)).toEqual(['Base', 'Les ennemis']);

    await expect(studio.closeChat('main')).rejects.toThrow(/principal/);
    await expect(studio.send('../ailleurs', 'developer', 'x')).rejects.toThrow(/inconnu/);
    await studio.closeChat(second);
    expect((await studio.refresh()).chats.map((chat) => chat.id)).toEqual(['main']);
    expect(existsSync(path.join(project.dir, '.gamemaker/chats', second))).toBe(false);
    await expect(studio.send(second, 'developer', 'x')).rejects.toThrow(/inconnu/);
    await studio.dispose();
  });
});
