/** Jeu lancé en débug : logs conservés, puis analysés avec le vrai CLI contre le faux modèle. */
import { chmodSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { debugPrompt, LOGS_DIR, openLog } from '../src/core/debug';
import { Studio } from '../src/main/studio';
import type { StudioEvent } from '../src/shared/api';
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

/** Studio dont le « Godot » est un script shell. */
async function open(script: string) {
  const events: StudioEvent[] = [];
  const studio = new Studio(temp('gm-data-'), (event) => events.push(event));
  const project = await studio.createProject('Essai', '2d', path.join(temp(), 'jeu'));
  await studio.openProject(project.id);
  const godot = path.join(temp(), 'godot');
  writeFileSync(godot, `#!/bin/sh\n${script}\n`);
  chmodSync(godot, 0o755);
  await studio.saveSettings({ ...(await studio.getSettings()), godot });
  const stopped = () => expect.poll(() => events.some((e) => e.type === 'log' && e.text.startsWith('Jeu arrêté'))).toBe(true);
  const tabs = async () => (await studio.refresh()).chats.slice(1);
  return { studio, project, events, stopped, tabs };
}

describe('logs de débug', () => {
  it('ne joint à la demande que l’essentiel d’une longue sortie', () => {
    const output = ['ERROR: boum', '   at: _ready (res://main.gd:3)', 'WARNING: bof', ...Array.from({ length: 5000 }, (_, i) => `ligne ${i}`)].join('\n');
    const prompt = debugPrompt(output, 'x.log', 'fermé avec le code 0');
    expect(prompt).toContain('ERROR: boum (at: _ready (res://main.gd:3))');
    expect(prompt).toContain('WARNING: bof');
    expect(prompt).toContain('ligne 4999');
    expect(prompt).not.toContain('ligne 4000');
  });

  it('ne garde que les cinq derniers', async () => {
    const { dir } = await newProject('2d');
    for (let i = 0; i < 7; i++) {
      openLog(dir);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(readdirSync(path.join(dir, LOGS_DIR))).toHaveLength(5);
  });
});

describe('jouer en débug', () => {
  it('analyse les logs dans un nouvel onglet à la fermeture du jeu', async () => {
    const { studio, project, events, tabs } = await open('echo "lancé avec $@"\necho "ERROR: boum" >&2\nexit 3');
    await studio.play(true);
    await expect.poll(() => events.find((e) => e.type === 'open-chat')).toBeDefined();
    await studio.idle();
    const [tab] = await tabs();
    expect(events.find((e) => e.type === 'open-chat')).toMatchObject({ chat: tab!.id, role: 'developer' });
    expect(tab!.title).toMatch(/^🐞 Débug \d\d:\d\d$/);
    const [file] = readdirSync(path.join(project.dir, LOGS_DIR));
    expect(readFileSync(path.join(project.dir, LOGS_DIR, file!), 'utf8')).toContain('lancé avec --verbose --path');
    expect(tab!.items.developer![0]).toMatchObject({ type: 'user', text: expect.stringMatching(/fermé avec le code 3[\s\S]*ERROR: boum/) });
    expect(tab!.items.developer!.at(-1)).toMatchObject({ type: 'done', ok: true });
    await studio.dispose();
  });

  it('analyse aussi un jeu arrêté depuis le studio', async () => {
    const { studio, events, tabs } = await open('exec sleep 30');
    await studio.play(true);
    await studio.stopGame();
    await expect.poll(() => events.some((e) => e.type === 'open-chat')).toBe(true);
    await studio.idle();
    expect((await tabs())[0]!.items.developer![0]).toMatchObject({ text: expect.stringContaining('arrêté depuis le studio') });
    await studio.dispose();
  });

  it('n’analyse ni une partie normale ni un jeu dont on quitte le projet', async () => {
    const normal = await open('echo ok');
    await normal.studio.play();
    await normal.stopped();
    expect(await normal.tabs()).toEqual([]);
    await normal.studio.dispose();

    const left = await open('exec sleep 30');
    const other = await left.studio.createProject('Autre', '2d', path.join(temp(), 'autre'));
    await left.studio.play(true);
    await left.studio.openProject(other.id);
    await left.stopped();
    await left.studio.openProject(left.project.id);
    expect(await left.tabs()).toEqual([]);
    expect(left.events.some((e) => e.type === 'open-chat')).toBe(false);
    await left.studio.dispose();
  });
});
