/** Fiche d'un nouveau jeu : demande de AGENTS.md, avec le vrai CLI contre le faux modèle. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Studio } from '../src/main/studio';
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

describe('nouveau jeu', () => {
  it('fait rédiger le AGENTS.md à partir de la fiche, dans son onglet', async () => {
    const studio = new Studio(temp('gm-data-'), () => {});
    const project = await studio.createProject('Essai', '3d', path.join(temp(), 'jeu'));
    await studio.openProject(project.id);
    await expect(studio.describeGame({ genre: 'FPS', style: ' ', description: 'x' })).rejects.toThrow(/graphisme/);
    expect((await studio.refresh()).chats).toHaveLength(1);

    const turns: Block[] = [{ type: 'tool_use', name: 'Write', input: { file_path: 'AGENTS.md', content: '# Essai\n' } }];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
    const chat = await studio.describeGame({ genre: 'FPS', style: 'PSX', description: 'Des couloirs.' });
    await studio.idle();

    const tab = (await studio.refresh()).chats.find((other) => other.id === chat)!;
    expect(tab.title).toBe('📝 AGENTS.md');
    expect(tab.items.developer![0]).toMatchObject({ type: 'user', text: expect.stringMatching(/FPS[\s\S]*PSX[\s\S]*Des couloirs\./) });
    expect(tab.items.developer!.at(-1)).toMatchObject({ type: 'done', ok: true });
    expect(readFileSync(path.join(project.dir, 'AGENTS.md'), 'utf8')).toBe('# Essai\n');
    await studio.dispose();
  });
});
