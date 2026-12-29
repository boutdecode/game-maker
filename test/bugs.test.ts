/** Bugs : stockage, signalement depuis une vraie partie, correction avec le vrai CLI contre le faux modèle. */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addBug, listBugs, openBugTitled, updateBug } from '../src/core/bugs';
import { locateTools } from '../src/core/tools/locate';
import { findProgram, GameLink, GameStream, parseReport, type BugReport, type StreamInput } from '../src/core/tools/stream';
import { Studio } from '../src/main/studio';
import { FakeModel } from './fake-model';
import { newProject, temp } from './helpers';

const fake = new FakeModel();

beforeAll(async () => {
  Object.assign(process.env, await fake.start());
});

afterAll(() => {
  fake.stop();
  delete process.env.ANTHROPIC_BASE_URL;
});

const png = (dir: string, file = 'shot.png') => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return file;
};

describe('stockage', () => {
  it('range la capture avec le bug et refuse un titre vide ou une capture hors du projet', async () => {
    const { dir } = await newProject('2d');
    const bug = addBug(dir, { title: '  Saut   bloqué ', description: ' Au mur. ', source: 'player', screenshot: png(dir) });
    expect(bug).toMatchObject({ title: 'Saut bloqué', description: 'Au mur.', status: 'new', screenshot: `.gamemaker/bugs/${bug.id}.png` });
    expect(existsSync(path.join(dir, bug.screenshot!))).toBe(true);
    expect(() => addBug(dir, { title: ' ', description: '', source: 'player' })).toThrow(/titre/);
    expect(() => addBug(dir, { title: 'x', description: '', source: 'tester', screenshot: '../ailleurs.png' })).toThrow();
    expect(listBugs(dir)).toHaveLength(1);
  });

  it('ne recrée pas un bug encore ouvert du même titre', async () => {
    const { dir } = await newProject('2d');
    const bug = addBug(dir, { title: 'Saut bloqué', description: '', source: 'tester' });
    expect(openBugTitled(dir, 'saut bloqué')?.id).toBe(bug.id);
    updateBug(dir, bug.id, { status: 'resolved' });
    expect(openBugTitled(dir, 'Saut bloqué')).toBeUndefined();
  });

  it('écarte un signalement mal formé et un nom de capture suspect', () => {
    expect(parseReport({ t: 'bug', title: 1 })).toBeNull();
    expect(parseReport({ t: 'bug', title: 'a', description: '', shot: '../x.png', meta: { a: 1, b: {} } }))
      .toEqual({ title: 'a', description: '', shot: null, meta: { a: 1 } });
  });
});

describe('correction', () => {
  it('confie le bug au développeur puis le met à vérifier', async () => {
    const studio = new Studio(temp('gm-data-'), () => {});
    const project = await studio.createProject('Essai', '2d', path.join(temp(), 'jeu'));
    await studio.openProject(project.id);
    const { id } = addBug(project.dir, { title: 'Saut bloqué', description: 'Au mur.', source: 'player' });

    fake.script = () => [{ type: 'text', text: 'Corrigé.' }];
    const chat = await studio.fixBug(id);
    await studio.idle();
    expect((await studio.bugs())[0]).toMatchObject({ status: 'review', chat });

    await studio.setBugStatus(id, 'resolved');
    await studio.closeChat(chat);
    expect((await studio.bugs())[0]).toMatchObject({ status: 'resolved' });
    expect((await studio.bugs())[0]!.chat).toBeUndefined();
    await studio.dispose();
  });
});

describe('import', () => {
  it('fait reporter docs/BUGS.md au tableau par le testeur, et refuse un fichier sans bug', async () => {
    const studio = new Studio(temp('gm-data-'), () => {});
    const project = await studio.createProject('Essai', '2d', path.join(temp(), 'jeu'));
    await studio.openProject(project.id);
    await expect(studio.importBugs()).rejects.toThrow(/aucun bug/);

    writeFileSync(path.join(project.dir, 'docs/BUGS.md'), '# Bugs\n\n- Saut bloqué au mur.\n');
    let calls = 0;
    fake.script = () => (calls++ === 0
      ? [{ type: 'tool_use', name: 'mcp__studio__bug_report', input: { title: 'Saut bloqué', description: 'Au mur.' } }]
      : [{ type: 'text', text: 'Un bug reporté.' }]);
    await studio.importBugs();
    await studio.idle();
    expect(await studio.bugs()).toMatchObject([{ title: 'Saut bloqué', status: 'new', source: 'tester' }]);
    await studio.dispose();
  });
});

const display = findProgram('Xvfb', 'GAME_MAKER_XVFB') && findProgram('ffmpeg', 'GAME_MAKER_FFMPEG');

describe.skipIf(!display)('signalement en jeu', () => {
  it('F8, saisie et Ctrl+Entrée dans une vraie partie envoient le bug et sa capture', async () => {
    const { dir } = await newProject('2d');
    const link = await GameLink.open();
    const reports: BugReport[] = [];
    link.onBug = (report) => void reports.push(report);
    const { godot } = await locateTools({});
    const stream = await GameStream.start(godot, dir, false, link);
    let output = '';
    stream.process.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    stream.process.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const press = (key: string, text = '', pressed?: boolean) => {
      for (const down of pressed === undefined ? [true, false] : [pressed]) {
        stream.send([{ t: 'key', key, code: key, text, pressed: down } satisfies StreamInput]);
      }
    };
    const wait = () => new Promise((resolve) => setTimeout(resolve, 500));
    try {
      // La partie met un instant à se connecter : F8 est répété tant que rien n'arrive.
      await expect.poll(async () => {
        press('F8');
        await wait();
        press('A', 'a');
        press('Ctrl', '', true);
        press('Enter');
        press('Ctrl', '', false);
        await wait();
        return reports.length;
      }, { timeout: 60_000, message: output }).toBeGreaterThan(0);
      expect(output).not.toMatch(/SCRIPT ERROR|Parse Error/);
      expect(reports[0]!.title).toContain('a');
      expect(reports[0]!.meta).toHaveProperty('scène');
      const shot = path.join(dir, '.gamemaker/bugs', reports[0]!.shot!);
      expect(statSync(shot).size).toBeGreaterThan(100);
      expect(readFileSync(shot).subarray(1, 4).toString()).toBe('PNG');
    } finally {
      stream.process.kill();
      stream.close();
    }
  });
});
