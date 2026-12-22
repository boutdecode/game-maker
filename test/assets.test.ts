import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assetContent, assetVersions, restoreVersion, stageVersion } from '../src/core/assets/versions';
import { History } from '../src/core/project/history';
import { Studio } from '../src/main/studio';
import { temp } from './helpers';

async function repository() {
  const dir = temp();
  writeFileSync(path.join(dir, 'README.md'), 'jeu');
  const history = new History(dir);
  await history.ensure();
  const write = (file: string, data: Buffer | string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), data);
  };
  return { dir, history, write };
}

describe('versions d’un asset', () => {
  it('liste les commits du fichier, renommages compris, et rend leur contenu binaire', async () => {
    const { dir, history, write } = await repository();
    const first = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x01]);
    write('assets/sprites/heros.png', first);
    await history.commit('feat: héros');
    write('assets/sprites/heros.png', Buffer.from([0x89, 0x50, 0x02]));
    await history.commit('feat: héros retouché');
    await history.commit('chore: autre chose');
    const { renameSync } = await import('node:fs');
    mkdirSync(path.join(dir, 'assets/sprites/perso'), { recursive: true });
    renameSync(path.join(dir, 'assets/sprites/heros.png'), path.join(dir, 'assets/sprites/perso/heros.png'));
    await history.commit('chore: rangement');

    const versions = assetVersions(dir, 'assets/sprites/perso/heros.png');
    expect(versions.map((line) => line.subject)).toEqual(['chore: rangement', 'feat: héros retouché', 'feat: héros']);
    expect(versions[0]!.date).toBeGreaterThan(0);
    const oldest = versions[2]!.hash;
    expect(assetContent(dir, 'assets/sprites/perso/heros.png', oldest)).toEqual(first);

    const staged = stageVersion(dir, 'assets/sprites/perso/heros.png', oldest);
    expect(staged).toBe(`.godot/gamemaker/versions/${oldest}/heros.png`);
    expect(readFileSync(path.join(dir, staged))).toEqual(first);

    restoreVersion(dir, 'assets/sprites/perso/heros.png', oldest);
    expect(readFileSync(path.join(dir, 'assets/sprites/perso/heros.png'))).toEqual(first);
  });

  it('refuse une version mal formée et un fichier absent', async () => {
    const { dir, history, write } = await repository();
    write('assets/a.png', 'a');
    await history.commit('feat: a');
    const [line] = assetVersions(dir, 'assets/a.png');
    expect(() => assetContent(dir, 'assets/a.png', '--output=/tmp/x')).toThrow(/inconnue/);
    expect(() => assetContent(dir, 'assets/b.png', line!.hash)).toThrow(/n’existe pas/);
    expect(assetVersions(dir, 'assets/jamais.png')).toEqual([]);
  });
});

describe('studio d’assets', () => {
  async function setup() {
    const studio = new Studio(temp(), () => {});
    const project = await studio.createProject('Jeu', '2d', temp());
    await studio.openProject(project.id);
    return { studio, project };
  }

  it('restaure une version et la commite', async () => {
    const { studio, project } = await setup();
    const file = 'assets/sprites/caisse.png';
    mkdirSync(path.join(project.dir, 'assets/sprites'), { recursive: true });
    writeFileSync(path.join(project.dir, file), 'v1');
    await studio.writeFile(file, 'v1');
    await studio.writeFile(file, 'v2');
    const [current, previous] = await studio.assetVersions(file);
    expect(current).toBeDefined();
    await studio.restoreAssetVersion(file, previous!.hash);
    expect(readFileSync(path.join(project.dir, file), 'utf8')).toBe('v1');
    const [latest] = await studio.assetVersions(file);
    expect(latest!.subject).toMatch(/restaure caisse\.png/);
    await studio.dispose();
  });

  it('ne sort pas de assets/', async () => {
    const { studio } = await setup();
    await expect(studio.assetVersions('project.godot')).rejects.toThrow(/assets/);
    await expect(studio.assetVersions('assets/../project.godot')).rejects.toThrow(/assets/);
    await expect(studio.assetChat('.gamemaker/x')).rejects.toThrow(/assets/);
    await studio.dispose();
  });

  it('garde un onglet de chat par asset', async () => {
    const { studio, project } = await setup();
    const chat = await studio.assetChat('assets/sprites/heros.png');
    expect(await studio.assetChat('assets/sprites/heros.png')).toBe(chat);
    expect(await studio.assetChat('assets/sprites/autre.png')).not.toBe(chat);
    expect(readFileSync(path.join(project.dir, '.gamemaker/chats', chat, 'title'), 'utf8')).toBe('🎨 heros.png');
    await studio.closeChat(chat);
    const fresh = await studio.assetChat('assets/sprites/heros.png');
    expect(fresh).not.toBe(chat);
    expect(existsSync(path.join(project.dir, '.gamemaker/chats', fresh))).toBe(true);
    await studio.dispose();
  });
});
