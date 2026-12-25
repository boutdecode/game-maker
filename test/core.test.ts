import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkToolUse, MAX_READ_BYTES, withoutModel } from '../src/core/agent/guard';
import { agentId, agentsProblem, roster, type CustomAgent } from '../src/core/agent/roles';
import { deleteFiles, deletePaths, movePath } from '../src/core/tools/files';
import { importTargets } from '../src/core/tools/godot';
import { findTexture } from '../src/core/library/dependencies';
import { AssetLibrary } from '../src/core/library/library';
import { Checkpoints } from '../src/core/project/checkpoints';
import { conventional, History } from '../src/core/project/history';
import { ProjectRegistry } from '../src/core/project/registry';
import { newProject, temp } from './helpers';

const put = (root: string, file: string, content: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
};
const read = (root: string, file: string) => readFileSync(path.join(root, file), 'utf8');

describe('registre de projets', () => {
  it('crée, liste et retire sans supprimer les fichiers', async () => {
    const registry = new ProjectRegistry(temp());
    const a = await registry.create('Un', '2d', path.join(temp(), 'un'));
    await registry.create('Deux', '3d', path.join(temp(), 'deux'));
    expect(registry.list()).toHaveLength(2);
    expect(read(a.dir, 'project.godot')).toContain('config/name="Un"');
    registry.remove(a.id);
    expect(registry.list().map((p) => p.name)).toEqual(['Deux']);
    expect(existsSync(a.dir)).toBe(true);
  });

  it('refuse un dossier non vide et importe un projet existant', async () => {
    const registry = new ProjectRegistry(temp());
    const dir = temp();
    put(dir, 'project.godot', 'config/name="Ancien"\n');
    await expect(registry.create('X', '2d', dir)).rejects.toThrow(/pas vide/);
    expect((await registry.import(dir, '2d')).name).toBe('Ancien');
  });
});

describe('points de sauvegarde', () => {
  it('annule les ajouts, modifications et suppressions', async () => {
    const { dir } = await newProject();
    put(dir, 'data/a.json', '1');
    const checkpoints = new Checkpoints(dir);
    await checkpoints.save('étape 1');
    put(dir, 'data/a.json', '2');
    put(dir, 'data/nouveau.json', 'x');
    execFileSync('rm', [path.join(dir, 'docs/GDD.md')]);
    expect(await checkpoints.undo()).toBe('étape 1');
    expect(read(dir, 'data/a.json')).toBe('1');
    expect(existsSync(path.join(dir, 'data/nouveau.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'docs/GDD.md'))).toBe(true);
    expect(await checkpoints.undo()).toBeNull();
  });

  it('garde son index d’une sauvegarde à l’autre et se remet d’un verrou abandonné', async () => {
    const { dir } = await newProject();
    const checkpoints = new Checkpoints(dir);
    const index = path.join(dir, '.gamemaker/checkpoints.git/gamemaker-index');
    put(dir, 'data/a.json', '1');
    await checkpoints.save('un');
    expect(existsSync(index)).toBe(true);
    writeFileSync(`${index}.lock`, '');
    put(dir, 'data/a.json', '2');
    await checkpoints.save('deux');
    put(dir, 'data/a.json', '3');
    expect(await checkpoints.undo()).toBe('deux');
    expect(read(dir, 'data/a.json')).toBe('2');
    expect(await checkpoints.undo()).toBe('un');
    expect(read(dir, 'data/a.json')).toBe('1');
  });

  it('laisse la main pendant la sauvegarde', async () => {
    const { dir } = await newProject();
    let ticked = false;
    setImmediate(() => { ticked = true; });
    await new Checkpoints(dir).save('étape');
    expect(ticked).toBe(true);
  });

  it('ne touche pas à un dépôt git existant', async () => {
    const { dir } = await newProject();
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'à moi', '--allow-empty');
    const head = git('rev-parse', 'HEAD');
    const checkpoints = new Checkpoints(dir);
    await checkpoints.save('étape');
    put(dir, 'scripts/main.gd', 'changé');
    await checkpoints.undo();
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('status', '--porcelain')).toBe('');
  });
});

describe('historique git', () => {
  const run = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const subjects = (dir: string) => new History(dir).log().flatMap((line) => line.commit?.subject ?? []);

  it('initialise le dépôt à la création et commite les seuls changements', async () => {
    const { dir } = await newProject();
    const history = new History(dir);
    expect(subjects(dir)).toEqual(['chore: création du projet']);
    expect(await history.commit('rien')).toBe(false);
    put(dir, 'data/a b.json', '1\n');
    put(dir, '.gamemaker/secret', 'x');
    expect(await history.commit('ajout')).toBe(true);
    const detail = history.show(history.log()[0]!.commit!.hash);
    expect(detail.message).toBe('ajout');
    expect(detail.files).toEqual([{ status: 'A', path: 'data/a b.json' }]);
    expect(detail.patch).toContain('+1');
    expect(() => history.show('HEAD')).toThrow(/inconnu/);
  });

  it('commite sur la branche d’un dépôt existant, sans ses hooks ni pendant un merge', async () => {
    const dir = temp();
    put(dir, 'project.godot', 'config/name="Ancien"\n');
    run(dir, 'init', '-q');
    run(dir, 'checkout', '-qb', 'travail');
    run(dir, 'add', '-A');
    run(dir, 'commit', '-qm', 'à moi');
    put(dir, '.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    execFileSync('chmod', ['+x', path.join(dir, '.git/hooks/pre-commit')]);
    new ProjectRegistry(temp()).import(dir, '2d');
    expect(subjects(dir)).toEqual(['à moi']);
    expect(await new History(dir).commit('auto')).toBe(true);
    expect(run(dir, 'branch', '--show-current')).toBe('travail');
    expect(run(dir, 'status', '--porcelain')).toBe('');
    put(dir, '.git/MERGE_HEAD', `${run(dir, 'rev-parse', 'HEAD')}\n`);
    put(dir, 'data/b.json', '2');
    expect(await new History(dir).commit('pendant le merge')).toBe(false);
  });

  it('crée des branches de plan et garde les annulations sur la leur', async () => {
    const { dir } = await newProject();
    const history = new History(dir);
    const checkpoints = new Checkpoints(dir);
    await checkpoints.save('sur main');
    expect(await history.createBranch('# Plan\n\n## Écran d’accueil')).toBe('plan/ecran-d-accueil');
    expect(checkpoints.list()).toEqual([]);
    await checkpoints.save('sur la branche');
    expect(checkpoints.list().map((c) => c.label)).toEqual(['sur la branche']);
    history.switchTo('main');
    expect(checkpoints.list().map((c) => c.label)).toEqual(['sur main']);
    expect(await history.createBranch('Écran d’accueil')).toBe('plan/ecran-d-accueil-2');
    expect(history.branches().all).toEqual(['main', 'plan/ecran-d-accueil', 'plan/ecran-d-accueil-2']);
    expect(() => history.switchTo('--detach')).toThrow(/inconnue/);
  });

  it('se limite au dossier du projet dans un dépôt parent qui le suit', async () => {
    const root = temp();
    put(root, 'jeu/project.godot', 'config/name="Sous-dossier"\n');
    run(root, 'init', '-q');
    run(root, 'add', '-A');
    run(root, 'commit', '-qm', 'à moi');
    put(root, 'ailleurs.txt', 'x');
    put(root, 'jeu/data.json', '1');
    const dir = path.join(root, 'jeu');
    expect(await new History(dir).commit('auto')).toBe(true);
    expect(existsSync(path.join(dir, '.git'))).toBe(false);
    expect(run(root, 'status', '--porcelain')).toBe('?? ailleurs.txt');
  });
});

const shared = await newProject();

describe('garde-fou', () => {
  const { dir } = shared;
  const write = (role: string, file: string) => checkToolUse(role, 'Write', { file_path: file }, dir);

  it('limite chaque rôle à ses dossiers', () => {
    expect(write('developer', 'scripts/player.gd')).toBeNull();
    expect(write('developer', path.join(dir, 'project.godot'))).toBeNull();
    expect(write('developer', 'assets/models/a.gltf')).toBeNull();
    expect(write('developer', 'docs/GDD.md')).toBeNull();
    expect(write('developer', 'nouveau/dossier/x.txt')).toBeNull();
    for (const file of ['.git/config', '.gamemaker/state.json', 'assets/external/a.fbx', 'assets/library/a.png']) {
      expect(write('developer', file), file).toMatch(/protégés/);
    }
    expect(write('director', 'docs/TASKS.md')).toBeNull();
  });

  it('laisse écrire partout hors des zones réservées aux autres rôles', () => {
    for (const file of ['scripts/audio_bus.gd', 'scenes/main.tscn', 'default_bus_layout.tres']) {
      expect(write('sound', file), file).toBeNull();
      expect(write('artist', file), file).toBeNull();
    }
    expect(write('director', 'docs/NOTES.md')).toBeNull();
    expect(write('sound', 'docs/ASSETS.md')).toBeNull();
    expect(write('artist', 'docs/ASSETS.md')).toBeNull();
    expect(write('level', 'data/levels/1.json')).toBeNull();
    expect(write('designer', 'data/balance.json')).toBeNull();
    expect(write('sound', 'assets/source/audio/a.py')).toBeNull();
  });

  it('réserve certaines zones à leur rôle et le dit', () => {
    expect(write('sound', 'docs/GDD.md')).toMatch(/réservé à : Game designer/);
    expect(write('sound', 'assets/models/a.gltf')).toMatch(/Graphiste/);
    expect(write('artist', 'assets/source/audio/a.py')).toMatch(/Sound designer/);
    expect(write('designer', 'data/levels/1.json')).toMatch(/Level designer/);
    expect(write('director', 'docs/BUGS.md')).toMatch(/Testeur/);
    expect(write('tester', 'docs/TASKS.md')).toMatch(/Chef de projet/);
    expect(write('sound', 'project.godot')).toMatch(/Développeur/);
  });

  it('réserve les plans de niveaux à l’utilisateur', () => {
    for (const role of ['level', 'developer', 'director', 'artist']) {
      expect(write(role, 'docs/niveaux/carrefour.plan.json'), role).toMatch(/lecture seule/);
    }
    expect(write('assistant', 'docs/niveaux/carrefour.md')).toBeNull();
    expect(checkToolUse('level', 'Read', { file_path: 'docs/niveaux/carrefour.md' }, dir)).toBeNull();
  });

  it('applique aux agents personnalisés leurs outils et leurs zones', () => {
    const narrator: CustomAgent = {
      id: 'narrateur', title: 'Narrateur', description: 'Écrit l’histoire.', prompt: 'Écris l’histoire.',
      tools: ['library_search'], owns: ['docs/story/'],
    };
    const team = roster([narrator]);
    const check = (role: string, tool: string, input: unknown = {}) => checkToolUse(role, tool, input, dir, false, team);
    expect(check('narrateur', 'Write', { file_path: 'docs/story/acte1.md' })).toBeNull();
    expect(check('narrateur', 'Write', { file_path: 'scripts/x.gd' })).toBeNull();
    expect(check('narrateur', 'Write', { file_path: 'docs/GDD.md' })).toMatch(/Game designer/);
    expect(check('developer', 'Write', { file_path: 'docs/story/acte1.md' })).toBeNull();
    expect(check('artist', 'Write', { file_path: 'docs/story/acte1.md' })).toMatch(/réservé à : Narrateur/);
    expect(check('narrateur', 'mcp__studio__library_search')).toBeNull();
    expect(check('narrateur', 'mcp__studio__godot_run')).toMatch(/n'a pas l'outil/);
    expect(check('narrateur', 'Agent', { subagent_type: 'developer' })).toMatch(/chef de projet/);
    expect(check('director', 'Agent', { subagent_type: 'narrateur' })).toBeNull();
    // Sans l'agent dans l'équipe, il n'existe pas.
    expect(checkToolUse('director', 'Agent', { subagent_type: 'narrateur' }, dir)).toMatch(/Rôle inconnu/);
    expect(checkToolUse('narrateur', 'Read', { file_path: 'docs/GDD.md' }, dir)).toMatch(/Rôle inconnu/);
  });

  it('valide les agents personnalisés', () => {
    const agent = (patch: Partial<CustomAgent> = {}): CustomAgent => ({
      id: 'narrateur', title: 'Narrateur', description: 'Écrit l’histoire.', prompt: 'Écris.', tools: [], owns: [], ...patch,
    });
    expect(agentsProblem([agent()])).toBeNull();
    expect(agentsProblem([agent({ id: 'developer' })])).toMatch(/rôle du studio/);
    expect(agentsProblem([agent(), agent()])).toMatch(/Deux agents/);
    expect(agentsProblem([agent({ id: 'Pas Bon' })])).toMatch(/Identifiant/);
    expect(agentsProblem([agent({ description: ' ' })])).toMatch(/obligatoires/);
    expect(agentsProblem([agent({ tools: ['rm_rf' as never] })])).toMatch(/outil inconnu/);
    for (const zone of ['../x/', '/etc/', 'assets/library/', '.git/', 'a//b', './docs/']) {
      expect(agentsProblem([agent({ owns: [zone] })]), zone).toMatch(/Zone/);
    }
    expect(agentId('Écrivain de dialogues')).toBe('ecrivain-de-dialogues');
    expect(agentId('3D')).toBe('agent-3d');
    // Un identifiant qui prendrait la place d'un rôle du studio est ignoré.
    expect(roster([agent({ id: 'developer', title: 'Faux' })]).roles.developer!.title).toBe('Développeur');
  });

  it('refuse les évasions de chemin', () => {
    const outside = temp();
    symlinkSync(outside, path.join(dir, 'scripts/evasion'));
    symlinkSync(path.join(outside, 'absent'), path.join(dir, 'scripts/casse'));
    for (const file of ['scripts/../../x', '/etc/passwd', 'scripts/evasion/x.gd', 'scripts/casse', '.git/hooks/pre-commit']) {
      expect(write('developer', file), file).not.toBeNull();
    }
    expect(checkToolUse('developer', 'Read', { file_path: '/etc/passwd' }, dir)).not.toBeNull();
    expect(checkToolUse('developer', 'Glob', { pattern: '../**' }, dir)).not.toBeNull();
  });

  it('réserve les scénarios d’acceptation au designer et au testeur : le développeur ne réécrit pas le contrat', () => {
    expect(write('developer', 'tests/acceptance/saut.json')).toMatch(/réservé à : Game designer, Testeur/);
    expect(write('designer', 'tests/acceptance/saut.json')).toBeNull();
    expect(write('tester', 'tests/acceptance/saut.json')).toBeNull();
    expect(write('assistant', 'tests/acceptance/saut.json')).toBeNull();
    expect(write('developer', 'tests/unitaire.gd')).toBeNull();
    expect(write('designer', 'tests/unitaire.gd')).toMatch(/Testeur/);
  });

  it('borne la lecture : dossiers générés, binaires et gros fichiers sans limit', () => {
    const readIt = (file: string, extra: Record<string, unknown> = {}) => checkToolUse('developer', 'Read', { file_path: file, ...extra }, dir);
    for (const file of ['.godot/imported/a.ctex', 'build/linux/jeu.x86_64', '.gamemaker/state.json']) {
      expect(readIt(file), file).toMatch(/dossier généré ou interne/);
    }
    for (const file of ['.godot/gamemaker/shots/play-shot-1.png', '.gamemaker/logs/partie.log', '.gamemaker/attachments/ref.png']) {
      expect(readIt(file), file).toBeNull();
    }
    expect(readIt('assets/models/caisse.glb')).toMatch(/binaire.*blender_inspect/);
    expect(checkToolUse('developer', 'Grep', { pattern: 'x', path: '.godot' }, dir)).toMatch(/dossier généré/);
    expect(checkToolUse('developer', 'Grep', { pattern: 'x' }, dir)).toBeNull();

    put(dir, 'assets/models/gros.gltf', `{"buffers":"${'a'.repeat(MAX_READ_BYTES)}"}`);
    expect(readIt('assets/models/gros.gltf')).toMatch(/par morceaux.*blender_inspect/s);
    expect(readIt('assets/models/gros.gltf', { offset: 1, limit: 50 })).toBeNull();
    put(dir, 'scripts/petit.gd', 'extends Node\n');
    expect(readIt('scripts/petit.gd')).toBeNull();
  });

  it('en mode plan, ne permet que la lecture, les questions et le plan', () => {
    const plan = (role: string, tool: string, input = {}) => checkToolUse(role, tool, input, dir, true);
    expect(plan('director', 'Read', { file_path: 'docs/GDD.md' })).toBeNull();
    expect(plan('director', 'mcp__studio__ask_questions')).toBeNull();
    expect(plan('director', 'mcp__studio__library_search')).toBeNull();
    expect(plan('director', 'Write', { file_path: 'docs/TASKS.md' })).not.toBeNull();
    expect(plan('director', 'Agent', { subagent_type: 'developer' })).not.toBeNull();
    expect(plan('developer', 'Read', { file_path: 'docs/GDD.md' })).not.toBeNull();
    expect(plan('assistant', 'mcp__studio__ask_questions')).toBeNull();
    expect(plan('assistant', 'Read', { file_path: 'docs/GDD.md' })).toBeNull();
    for (const tool of ['Write', 'Bash', 'WebFetch']) expect(plan('assistant', tool, { file_path: 'docs/GDD.md' })).not.toBeNull();
    expect(checkToolUse('director', 'mcp__studio__propose_plan', {}, dir)).not.toBeNull();
  });

  it('laisse le chat direct utiliser le CLI et écrire hors des dossiers protégés', () => {
    expect(checkToolUse('assistant', 'Bash', { command: 'ls' }, dir)).toBeNull();
    expect(checkToolUse('assistant', 'WebFetch', { url: 'https://example.com' }, dir)).toBeNull();
    expect(checkToolUse('assistant', 'mcp__studio__godot_run', {}, dir)).toBeNull();
    expect(write('assistant', 'docs/GDD.md')).toBeNull();
    expect(write('assistant', 'project.godot')).toBeNull();
    expect(write('assistant', '.gamemaker/state.json')).toMatch(/protégés/);
    expect(checkToolUse('assistant', 'NotebookEdit', { notebook_path: '.git/x.ipynb' }, dir)).toMatch(/protégés/);
    expect(checkToolUse('assistant', 'mcp__studio__ask_questions', {}, dir)).not.toBeNull();
    expect(checkToolUse('assistant', 'Agent', { subagent_type: 'developer' }, dir)).not.toBeNull();
    expect(checkToolUse('director', 'Agent', { subagent_type: 'assistant' }, dir)).toMatch(/Rôle inconnu/);
    expect(checkToolUse('developer', 'Bash', { command: 'ls' }, dir)).not.toBeNull();
  });

  it('laisse le développeur importer depuis la bibliothèque', () => {
    expect(checkToolUse('developer', 'mcp__studio__library_import', {}, dir)).toBeNull();
  });

  it('laisse les rôles qui produisent ou placent des assets forcer un réimport Godot', () => {
    for (const role of ['developer', 'artist', 'level', 'sound']) {
      expect(checkToolUse(role, 'mcp__studio__godot_reimport', {}, dir)).toBeNull();
    }
    expect(checkToolUse('tester', 'mcp__studio__godot_reimport', {}, dir)).not.toBeNull();
    expect(checkToolUse('designer', 'mcp__studio__godot_reimport', {}, dir)).not.toBeNull();
  });

  it('donne à chaque rôle les outils pour jouer, déboguer et inspecter ce qui le concerne', () => {
    const can = (role: string, tool: string) => checkToolUse(role, `mcp__studio__${tool}`, {}, dir) === null;
    for (const role of ['developer', 'level', 'tester']) {
      for (const tool of ['godot_play', 'godot_session_start', 'godot_session_do', 'godot_session_stop', 'blender_inspect']) {
        expect(can(role, tool), `${role} ${tool}`).toBe(true);
      }
    }
    expect(can('level', 'godot_run')).toBe(true);
    expect(can('tester', 'godot_test')).toBe(true);
    expect(can('artist', 'blender_edit')).toBe(true);
    expect(can('artist', 'godot_play')).toBe(true);
    expect(can('artist', 'godot_session_start')).toBe(false);
    expect(can('designer', 'godot_play')).toBe(false);
    expect(can('sound', 'blender_edit')).toBe(false);
    expect(can('tester', 'blender_edit')).toBe(false);
    expect(write('tester', 'tests/saut.gd')).toBeNull();
    expect(write('artist', 'tests/saut.gd')).toMatch(/Testeur/);
  });

  it('laisse supprimer ce que le rôle peut écrire, et rien d’autre', () => {
    const remove = (role: string, paths: unknown) => checkToolUse(role, 'mcp__studio__file_delete', { paths }, dir);
    expect(remove('artist', ['assets/sprites/debug/a.png', 'docs/_rangee.tmp', 'arms_inspect.py'])).toBeNull();
    expect(remove('tester', ['scripts/sonde.gd'])).toBeNull();
    expect(remove('developer', ['docs/GDD.md'])).toBeNull();
    for (const file of ['.gamemaker/state.json', 'assets/external/a.fbx', '.git/config', 'assets/library/../external/a.fbx']) {
      expect(remove('developer', [file]), file).toMatch(/protégés/);
    }
    for (const role of ['developer', 'artist', 'sound']) expect(remove(role, ['assets/library/a.png']), role).toBeNull();
    expect(remove('tester', ['assets/library/a.png'])).toMatch(/protégés/);
    expect(remove('developer', ['assets/library'])).toMatch(/protégés/);
    expect(remove('developer', ['project.godot'])).toMatch(/project.godot/);
    expect(remove('sound', ['assets/a.png', 'docs/GDD.md'])).toMatch(/Game designer/);
    expect(remove('developer', ['../x'])).not.toBeNull();
    expect(remove('developer', [])).not.toBeNull();
    expect(remove('developer', undefined)).not.toBeNull();
  });

  it('réserve les outils d’image au graphiste', () => {
    for (const tool of ['mcp__studio__image_build', 'mcp__studio__svg_preview']) {
      expect(checkToolUse('artist', tool, {}, dir)).toBeNull();
      expect(checkToolUse('developer', tool, {}, dir)).not.toBeNull();
    }
    expect(checkToolUse('artist', 'Write', { file_path: 'assets/textures/bruit.png' }, dir)).toBeNull();
  });

  it('refuse par défaut', () => {
    expect(checkToolUse('developer', 'Bash', { command: 'ls' }, dir)).not.toBeNull();
    expect(checkToolUse('developer', 'mcp__studio__blender_build', {}, dir)).not.toBeNull();
    expect(checkToolUse('developer', 'Agent', { subagent_type: 'artist' }, dir)).not.toBeNull();
    expect(checkToolUse('director', 'Agent', { subagent_type: 'fork' }, dir)).not.toBeNull();
    expect(checkToolUse('director', 'Agent', { subagent_type: 'artist' }, dir)).toBeNull();
    expect(checkToolUse('general-purpose', 'Read', { file_path: 'x' }, dir)).not.toBeNull();
  });
});

describe('réimport Godot', () => {
  it('lit les fichiers du cache nommés par un .import', () => {
    const texture = [
      '[remap]', 'importer="texture"', 'type="CompressedTexture2D"',
      'path="res://.godot/imported/caisse.png-0123abcd.ctex"', '',
      '[deps]', 'source_file="res://assets/caisse.png"',
      'dest_files=["res://.godot/imported/caisse.png-0123abcd.ctex"]',
    ].join('\n');
    expect(importTargets(texture)).toEqual(['.godot/imported/caisse.png-0123abcd.ctex']);

    const etc = 'path.s3tc="res://.godot/imported/a.png-1.s3tc.ctex"\npath.etc2="res://.godot/imported/a.png-1.etc2.ctex"\n';
    expect(importTargets(etc)).toEqual(['.godot/imported/a.png-1.s3tc.ctex', '.godot/imported/a.png-1.etc2.ctex']);
  });

  it('refuse une cible hors du cache d’import', () => {
    expect(() => importTargets('dest_files=["res://project.godot"]')).toThrow();
    expect(() => importTargets('dest_files=["res://.godot/imported/../../x"]')).toThrow();
  });
});

describe('bibliothèque', () => {
  function library() {
    const root = temp('gm-lib-');
    put(root, 'ennemis/slime/slime.gltf', JSON.stringify({ buffers: [{ uri: 'slime.bin' }], images: [{ uri: 'tex/peau.png' }] }));
    put(root, 'ennemis/slime/slime.bin', 'bin');
    put(root, 'ennemis/slime/tex/peau.png', 'png');
    put(root, 'fx/feu.tscn', '[ext_resource type="Shader" path="res://fx/feu.gdshader" id="1"]\n');
    put(root, 'fx/feu.gdshader', 'shader_type spatial;');
    return new AssetLibrary(root, temp());
  }

  it('lit un seul niveau à la fois', () => {
    const lib = library();
    put(lib.root, '.cache/x.png', 'x');
    expect(lib.folder()).toEqual({ dirs: ['ennemis', 'fx'], assets: [] });
    expect(lib.folder('ennemis/slime').dirs).toEqual(['tex']);
    expect(lib.folder('ennemis/slime').assets.map((a) => a.id)).toEqual(['ennemis/slime/slime.gltf']);
    expect(lib.folder('fx').assets.map((a) => a.id)).toEqual(['fx/feu.gdshader', 'fx/feu.tscn']);
    expect(() => lib.folder('../')).toThrow();
  });

  it('cherche par dossier et par étiquette ajoutée', () => {
    const lib = library();
    lib.annotate('fx/feu.tscn', { tags: ['explosion'], license: 'CC0' });
    expect(lib.search('ennemis', 'model').map((a) => a.id)).toEqual(['ennemis/slime/slime.gltf']);
    expect(lib.search('explosion')[0]?.license).toBe('CC0');
  });

  it('copie avec les dépendances, sans lien entre projets', async () => {
    const lib = library();
    const [a, b] = [await newProject(), await newProject()];
    for (const project of [a, b]) lib.addToProject('ennemis/slime/slime.gltf', project.dir);
    expect(existsSync(path.join(a.dir, 'assets/library/ennemis/slime/tex/peau.png'))).toBe(true);
    put(a.dir, 'assets/library/ennemis/slime/slime.bin', 'adapté');
    lib.addToProject('ennemis/slime/slime.gltf', a.dir);
    expect(read(a.dir, 'assets/library/ennemis/slime/slime.bin')).toBe('adapté');
    expect(read(b.dir, 'assets/library/ennemis/slime/slime.bin')).toBe('bin');
    expect(read(lib.root, 'ennemis/slime/slime.bin')).toBe('bin');
    put(lib.root, 'ennemis/slime/slime.bin', 'nouvelle version');
    expect(lib.outdated(b.dir)).toEqual(['ennemis/slime/slime.bin']);
    deleteFiles(b.dir, ['assets/library/ennemis/slime/slime.bin']);
    expect(lib.outdated(b.dir)).toEqual([]);
  });

  it('réécrit les chemins res:// des scènes d’effets', async () => {
    const lib = library();
    const { dir } = await newProject();
    lib.addToProject('fx/feu.tscn', dir);
    expect(read(dir, 'assets/library/fx/feu.tscn')).toContain('res://assets/library/fx/feu.gdshader');
    expect(existsSync(path.join(dir, 'assets/library/fx/feu.gdshader'))).toBe(true);
  });

  it('retrouve la texture d’un modèle par son nom, sans sortir de la racine', () => {
    const root = temp('gm-tex-');
    put(root, 'pnj/Textures/combinaison/Corps.png', 'png');
    put(root, 'textures/commune.png', 'png');
    const outside = temp('gm-hors-');
    put(outside, 'secret.png', 'png');
    symlinkSync(outside, path.join(root, 'pnj/lien'));
    const dir = path.join(root, 'pnj');
    const corps = path.join(dir, 'Textures/combinaison/Corps.png');
    expect(findTexture(dir, 'Corps.png', root)).toBe(corps);
    expect(findTexture(dir, 'corps.PNG', root)).toBe(corps);
    expect(findTexture(dir, 'commune.png', root)).toBe(path.join(root, 'textures/commune.png'));
    expect(findTexture(dir, 'absente.png', root)).toBeNull();
    expect(findTexture(dir, 'secret.png', root)).toBeNull();
  });

  it('refuse de sortir de la bibliothèque', async () => {
    const { dir } = await newProject();
    expect(() => library().addToProject('../secret', dir)).toThrow(/hors/);
  });
});

describe('messages de commit', () => {
  it('met une demande au format Conventional Commits', () => {
    expect(conventional('Ajoute un double saut.')).toBe('feat: ajoute un double saut');
    expect(conventional('Corrige la caméra')).toBe('fix: corrige la caméra');
    expect(conventional('HUD de vie')).toBe('feat: HUD de vie');
    expect(conventional('refactor(player): sépare le saut')).toBe('refactor(player): sépare le saut');
  });
});

describe('suppression de fichiers', () => {
  it('supprime les fichiers, leurs compagnons et les dossiers laissés vides', async () => {
    const { dir } = await newProject();
    put(dir, 'assets/sprites/debug/a.png', 'x');
    put(dir, 'assets/sprites/debug/a.png.import', 'x');
    put(dir, 'assets/sprites/debug/b.png', 'x');
    put(dir, 'assets/sprites/garde.png', 'x');
    put(dir, 'docs/_rangee.tmp', 'x');
    put(dir, 'assets/models/m.gltf', '{}');
    put(dir, 'assets/models/m.bin', 'x');
    mkdirSync(path.join(dir, 'vide'));

    const result = deleteFiles(dir, [
      'assets/sprites/debug/a.png', 'assets/sprites/debug/b.png', 'docs/_rangee.tmp', 'assets/models/m.gltf',
      'absent.txt', 'vide', '../dehors', '.',
    ]);
    expect(result.deleted).toEqual([
      'assets/sprites/debug/a.png', 'assets/sprites/debug/a.png.import', 'assets/sprites/debug/b.png',
      'docs/_rangee.tmp', 'assets/models/m.gltf', 'assets/models/m.bin',
    ]);
    expect(result.errors).toHaveLength(4);
    expect(existsSync(path.join(dir, 'assets/sprites/debug'))).toBe(false);
    expect(existsSync(path.join(dir, 'assets/sprites/garde.png'))).toBe(true);
    expect(existsSync(path.join(dir, 'docs'))).toBe(true);
    expect(existsSync(path.join(dir, 'vide'))).toBe(true);
  });

  it('déplace un fichier avec ses compagnons et corrige les références', async () => {
    const { dir } = await newProject();
    put(dir, 'assets/a.png', 'x');
    put(dir, 'assets/a.png.import', 'source_file="res://assets/a.png"');
    put(dir, 'assets/a.png.uid', 'uid://x');
    put(dir, 'assets/m.gltf', '{"uri":"m.bin"}');
    put(dir, 'assets/m.bin', 'x');
    put(dir, 'scenes/main.tscn', '[ext_resource path="res://assets/a.png"]\n[ext_resource path="res://assets/a.png.bak"]');

    const move = movePath(dir, 'assets/a.png', 'sprites/b.png');
    expect(move.moved).toEqual(['sprites/b.png', 'sprites/b.png.import', 'sprites/b.png.uid']);
    expect(move.sources).toEqual(['sprites/b.png']);
    expect(move.updated.sort()).toEqual(['scenes/main.tscn', 'sprites/b.png.import']);
    expect(readFileSync(path.join(dir, 'scenes/main.tscn'), 'utf8')).toBe('[ext_resource path="res://sprites/b.png"]\n[ext_resource path="res://assets/a.png.bak"]');
    expect(existsSync(path.join(dir, 'assets/a.png.import'))).toBe(false);

    // Le .bin garde son nom : le glTF le désigne ainsi.
    movePath(dir, 'assets/m.gltf', 'models/n.gltf');
    expect(existsSync(path.join(dir, 'models/m.bin'))).toBe(true);
    expect(existsSync(path.join(dir, 'assets/m.gltf'))).toBe(false);
  });

  it('déplace un dossier et refuse les cas dangereux', async () => {
    const { dir } = await newProject();
    put(dir, 'a/x.png', 'x');
    put(dir, 'a/x.png.import', 'x');
    put(dir, 'a/sub/y.gd', 'x');
    put(dir, 's.tscn', 'load("res://a/x.png") load("res://a/sub/y.gd") load("res://ab/z")');
    put(dir, 'autre.txt', 'x');
    put(dir, 'assets/library/l.png', 'x');

    const move = movePath(dir, 'a', 'b/c');
    expect(move.sources.sort()).toEqual(['b/c/sub/y.gd', 'b/c/x.png']);
    expect(readFileSync(path.join(dir, 's.tscn'), 'utf8')).toBe('load("res://b/c/x.png") load("res://b/c/sub/y.gd") load("res://ab/z")');
    expect(() => movePath(dir, 'b', 'b/c/d')).toThrow(/lui-même/);
    expect(() => movePath(dir, 'autre.txt', 's.tscn')).toThrow(/existe/i);
    expect(() => movePath(dir, 'autre.txt', '../dehors')).toThrow();
    expect(() => movePath(dir, 'assets/library/l.png', 'l.png')).toThrow(/protégé/);
    expect(() => movePath(dir, 'autre.txt', 'assets/library/x.txt')).toThrow(/protégé/);
  });

  it('supprime un dossier avec son contenu, sans toucher aux dossiers protégés', async () => {
    const { dir } = await newProject();
    put(dir, 'tmp/a.png', 'x');
    put(dir, 'tmp/a.png.import', 'x');
    put(dir, 'tmp/vide/.keep', 'x');
    mkdirSync(path.join(dir, 'rien'));
    put(dir, 'assets/library/l.png', 'x');

    const result = deletePaths(dir, ['tmp', 'rien', 'assets/library', '.']);
    expect(result.deleted).toEqual(['tmp/a.png', 'tmp/a.png.import', 'tmp/vide/.keep']);
    expect(result.errors).toHaveLength(2);
    expect(existsSync(path.join(dir, 'tmp'))).toBe(false);
    expect(existsSync(path.join(dir, 'rien'))).toBe(false);
    expect(existsSync(path.join(dir, 'assets/library/l.png'))).toBe(true);
  });

  it('garde un dossier protégé même vidé', async () => {
    const { dir } = await newProject();
    put(dir, 'assets/library/fx/a.png', 'x');
    deleteFiles(dir, ['assets/library/fx/a.png']);
    expect(existsSync(path.join(dir, 'assets/library/fx'))).toBe(false);
    expect(existsSync(path.join(dir, 'assets/library'))).toBe(true);
  });
});

describe('modèle d’une délégation', () => {
  it('retire model des appels Agent et Task, et rien d’autre', () => {
    const call = { description: 'code', subagent_type: 'developer', model: 'sonnet' };
    expect(withoutModel('Agent', call)).toEqual({ description: 'code', subagent_type: 'developer' });
    expect(withoutModel('Task', call)).not.toHaveProperty('model');
    expect(withoutModel('Write', { model: 'x' })).toEqual({ model: 'x' });
    const plain = { subagent_type: 'developer' };
    expect(withoutModel('Agent', plain)).toBe(plain);
  });
});
