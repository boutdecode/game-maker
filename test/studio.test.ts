import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { emptyPlan } from '../src/core/levelPlan';
import { DEFAULT_PIPELINE } from '../src/core/models/pipeline';
import { History } from '../src/core/project/history';
import { Studio } from '../src/main/studio';
import type { StudioEvent } from '../src/shared/api';
import { temp } from './helpers';

async function setup() {
  const events: StudioEvent[] = [];
  const studio = new Studio(temp(), (event) => events.push(event));
  const project = await studio.createProject('Éloïse & les cristaux', '2d', temp());
  await studio.openProject(project.id);
  return { studio, project, events };
}

const logs = (events: StudioEvent[]) => events.flatMap((e) => (e.type === 'log' ? [e.text] : [])).join('\n');

describe('service de l’application', () => {
  it('nomme le dossier à partir du nom du jeu', async () => {
    const { project } = await setup();
    expect(path.basename(project.dir)).toBe('eloise-les-cristaux');
  });

  it('enregistre les images jointes à une demande dans .gamemaker/attachments', async () => {
    const { studio, project } = await setup();
    const data = Buffer.from('fausse image').toString('base64');
    const [first, second] = await Promise.all([studio.attachImage('Capture d’écran.PNG', data), studio.attachImage('Capture d’écran.PNG', data)]);
    expect(first).toMatch(/^\.gamemaker\/attachments\/.+-capture-d-cran\.png$/);
    expect(second).not.toBe(first);
    expect(readFileSync(path.join(project.dir, first!), 'utf8')).toBe('fausse image');
    await expect(studio.attachImage('script.sh', data)).rejects.toThrow(/Format/);
    await expect(studio.attachImage('vide.png', '')).rejects.toThrow(/vide/);
    await expect(studio.attachImage('grosse.png', Buffer.alloc(11 * 1024 * 1024).toString('base64'))).rejects.toThrow(/trop grosse/);
    await studio.dispose();
  });

  it('fait déclarer sûr un dossier d’un autre utilisateur, puis crée son historique', async () => {
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1');
    vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(temp(), 'gitconfig'));
    try {
      const studio = new Studio(temp(), () => {});
      const project = await studio.createProject('Jeu', '2d', temp());
      expect(await studio.untrustedRepository(project.id)).toBe(project.dir);
      await studio.trustRepository(project.id);
      expect(await studio.untrustedRepository(project.id)).toBeNull();
      await studio.openProject(project.id);
      expect((await studio.branches()).current).toBe('main');
      expect((await studio.history()).filter((line) => line.commit)).toHaveLength(1);
      await studio.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('enregistre et commite un plan de niveau avec son dessin', async () => {
    const { studio, project } = await setup();
    const png = Buffer.from('\x89PNG fictif', 'latin1').toString('base64');
    const plan = { ...emptyPlan('Carrefour', '2d', 'top'), elements: [{ id: 'a', type: 'tree', shape: 'point' as const, points: [[32, 64] as [number, number]], label: '', note: '' }] };
    await expect(studio.saveLevelPlan(plan, Buffer.from('texte').toString('base64'))).rejects.toThrow(/PNG/);
    expect(await studio.saveLevelPlan(plan, png)).toBe('docs/niveaux/carrefour.plan.json');
    expect(JSON.parse(await studio.readFile('docs/niveaux/carrefour.plan.json'))).toEqual(plan);
    expect(await studio.readFile('docs/niveaux/carrefour.md')).toContain('position (32, 64)');
    expect(existsSync(path.join(project.dir, 'docs/niveaux/carrefour.png'))).toBe(true);
    expect(existsSync(path.join(project.dir, 'docs/niveaux/.gdignore'))).toBe(true);
    expect((await studio.history()).some((line) => line.commit?.subject.includes('plan Carrefour'))).toBe(true);
    await studio.dispose();
  });

  it('liste les fichiers visibles et protège les dossiers internes', async () => {
    const { studio } = await setup();
    const names = (await studio.folder('')).nodes.map((node) => node.name);
    expect(names).toContain('project.godot');
    expect(names.some((name) => name.startsWith('.'))).toBe(false);
    const all = (await studio.folder('', true)).nodes.map((node) => node.name);
    expect(all).toContain('.gamemaker');
    expect(all).not.toContain('.git');
    await expect(studio.writeFile('.gamemaker/state.json', '{}')).rejects.toThrow(/protégé/);
    await expect(studio.writeFile('../ailleurs', 'x')).rejects.toThrow(/hors/);
    await expect(studio.readFile('/etc/passwd')).rejects.toThrow(/hors/);
  });

  it('lit l’arbre niveau par niveau, avec une limite par dossier', async () => {
    const { studio, project } = await setup();
    mkdirSync(path.join(project.dir, 'gros/sous'), { recursive: true });
    for (let i = 0; i < 250; i++) writeFileSync(path.join(project.dir, `gros/f${i}.txt`), '');
    writeFileSync(path.join(project.dir, 'gros/sous/fond.txt'), '');
    const first = await studio.folder('gros');
    expect(first.nodes).toHaveLength(200);
    expect(first.nodes[0]).toEqual({ path: 'gros/sous', name: 'sous', dir: true });
    expect(first.rest).toBe(51);
    expect((await studio.folder('gros', false, 400)).rest).toBe(0);
    expect(await studio.paths()).toEqual(expect.arrayContaining(['gros/', 'gros/sous/', 'gros/sous/fond.txt']));
    await expect(studio.folder('..')).rejects.toThrow(/hors/);
  });

  it('lance le jeu, relaie sa sortie et signale l’arrêt', async () => {
    const { studio, events } = await setup();
    const godot = path.join(temp(), 'godot');
    writeFileSync(godot, '#!/bin/sh\necho "lancé avec $@"\n');
    chmodSync(godot, 0o755);
    await studio.saveSettings({ ...(await studio.getSettings()), godot });
    await studio.play();
    await expect.poll(() => logs(events)).toContain('Jeu arrêté.');
    expect(logs(events)).toContain('lancé avec --path');
    expect((await studio.activity()).playing).toBe(false);
  });

  it('commite les sauvegardes de l’éditeur et les changements faits ailleurs', async () => {
    const { studio, project, events } = await setup();
    await studio.writeFile('data.json', '1');
    writeFileSync(path.join(project.dir, 'externe.txt'), 'x');
    await studio.autosave();
    const subjects = (await studio.history()).flatMap((line) => line.commit?.subject ?? []);
    expect(subjects).toEqual(['chore: sauvegarde automatique', 'chore: édition de data.json', 'chore: création du projet']);
    expect(events).toContainEqual({ type: 'files', projectId: project.id });
    await studio.dispose();
  });

  it('change de branche en laissant le travail sur celle qu’on quitte', async () => {
    const { studio, project } = await setup();
    await new History(project.dir).createBranch('essai');
    await studio.writeFile('a.txt', '1');
    writeFileSync(path.join(project.dir, 'b.txt'), '2');
    await studio.switchBranch('main');
    expect(existsSync(path.join(project.dir, 'a.txt'))).toBe(false);
    expect(existsSync(path.join(project.dir, 'b.txt'))).toBe(false);
    await studio.switchBranch('plan/essai');
    expect(existsSync(path.join(project.dir, 'b.txt'))).toBe(true);
    await studio.dispose();
  });

  it('fusionne une branche dans main, et renonce en cas de conflit', async () => {
    const { studio, project } = await setup();
    const history = new History(project.dir);
    await history.createBranch('essai');
    writeFileSync(path.join(project.dir, 'a.txt'), 'branche');
    await studio.mergeBranch();
    expect(history.branches().current).toBe('main');
    expect((await studio.history())[0]?.commit?.subject).toBe('chore: fusion de plan/essai');
    await expect(studio.mergeBranch()).rejects.toThrow(/Placez-vous/);

    await studio.switchBranch('plan/essai');
    await studio.writeFile('a.txt', 'ici');
    await studio.switchBranch('main');
    await studio.writeFile('a.txt', 'là');
    await studio.switchBranch('plan/essai');
    await expect(studio.mergeBranch()).rejects.toThrow(/Conflit.*a\.txt/);
    expect(history.branches().current).toBe('plan/essai');
    expect(await studio.readFile('a.txt')).toBe('ici');
    await studio.dispose();
  });

  it('refuse les réglages invalides', async () => {
    const { studio } = await setup();
    const settings = await studio.getSettings();
    await expect(studio.saveSettings({ ...settings, budgetUsd: 0 })).rejects.toThrow(/budget/);
    await expect(studio.saveSettings({ ...settings, libraryDir: '/nulle/part' })).rejects.toThrow(/introuvable/);
    await expect(studio.saveSettings({ ...settings, compactWindow: 5_000 })).rejects.toThrow(/compaction/);
    await expect(studio.saveSettings({ ...settings, ollama: { url: 'localhost:11434' } })).rejects.toThrow(/Ollama/);
  });

  it('refuse un modèle inconnu', async () => {
    const { studio } = await setup();
    const settings = await studio.getSettings();
    await expect(studio.saveSettings({ ...settings, models: { developer: { provider: 'ollama', model: '' } } })).rejects.toThrow(/Modèle inconnu/);
    await expect(studio.saveSettings({ ...settings, model: { provider: 'anthropic', model: 'gpt' } })).rejects.toThrow(/Modèle inconnu/);
    await expect(studio.saveSettings({ ...settings, model: { provider: 'huggingface', model: 'pas un dépôt' } })).rejects.toThrow(/Modèle inconnu/);
    await studio.saveSettings({ ...settings, models: { developer: { provider: 'ollama', model: 'qwen:27b' }, tester: { provider: 'huggingface', model: 'org/depot-GGUF:Q4_K_M' } } });
    expect((await studio.getSettings()).models.tester).toEqual({ provider: 'huggingface', model: 'org/depot-GGUF:Q4_K_M' });
  });

  it('enregistre les agents personnalisés et oublie le modèle d’un agent supprimé', async () => {
    const { studio, events } = await setup();
    const settings = await studio.getSettings();
    const narrator = { id: 'narrateur', title: 'Narrateur', description: 'Écrit l’histoire.', prompt: 'Écris.', tools: [], owns: ['docs/story/'] };
    await expect(studio.saveSettings({ ...settings, agents: [{ ...narrator, id: 'tester' }] })).rejects.toThrow(/rôle du studio/);
    await expect(studio.saveSettings({ ...settings, agents: [{ ...narrator, owns: ['.gamemaker/'] }] })).rejects.toThrow(/protégé/);
    await expect(studio.newSession('main', 'narrateur')).rejects.toThrow(/Rôle inconnu/);

    const model = { provider: 'ollama' as const, model: 'qwen3:8b' };
    await studio.saveSettings({ ...settings, agents: [narrator], models: { narrateur: model }, efforts: { ...settings.efforts, tester: 'low', narrateur: 'low' } });
    expect(events).toContainEqual({ type: 'settings' });
    const saved = await studio.getSettings();
    expect(saved.agents).toEqual([narrator]);
    expect(saved.models.narrateur).toEqual(model);
    await studio.newSession('main', 'narrateur');

    await studio.saveSettings({ ...saved, agents: [] });
    const after = await studio.getSettings();
    expect(after.models.narrateur).toBeUndefined();
    expect(after.efforts.narrateur).toBeUndefined();
    expect(after.efforts.tester).toBe('low');
    await studio.dispose();
  });

  it('reprend les réglages de l’ancien interrupteur Ollama', async () => {
    const dir = temp();
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
      model: 'claude-opus-5-5', models: { director: 'claude-haiku-5-5' }, provider: 'ollama',
      ollama: { url: 'http://pc:11434', model: 'qwen:27b', models: { developer: 'coder:7b' } },
    }));
    const settings = await new Studio(dir, () => {}).getSettings();
    expect(settings).toMatchObject({ model: { provider: 'ollama', model: 'qwen:27b' }, models: { developer: { provider: 'ollama', model: 'coder:7b' } }, ollama: { url: 'http://pc:11434' } });
    expect(settings).not.toHaveProperty('provider');
  });

  it('reprend les modèles enregistrés en chaînes', async () => {
    const dir = temp();
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
      model: 'claude-opus-5-5', models: { developer: 'ollama/qwen:27b', tester: 'ollama/hf.co/org/depot:Q8_0' },
    }));
    const settings = await new Studio(dir, () => {}).getSettings();
    expect(settings.model).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect(settings.models).toEqual({
      developer: { provider: 'ollama', model: 'qwen:27b' },
      tester: { provider: 'huggingface', model: 'org/depot:Q8_0' },
    });
  });

  it('donne au projet ses propres modèles et efforts, à la place des réglages globaux', async () => {
    const { studio, project, events } = await setup();
    const settings = await studio.getSettings();
    expect(await studio.getProjectModels()).toBeNull();

    const ollama = { provider: 'ollama' as const, model: 'qwen:27b' };
    await expect(studio.saveProjectModels({ model: { provider: 'anthropic', model: 'gpt' }, models: {}, effort: 'high', efforts: {} })).rejects.toThrow(/Modèle inconnu/);
    await expect(studio.saveProjectModels({ model: ollama, models: {}, effort: 'énorme' as never, efforts: {} })).rejects.toThrow(/effort/);
    await studio.saveProjectModels({ model: ollama, models: { fantome: ollama }, effort: 'low', efforts: { tester: 'high' } });
    expect(events).toContainEqual({ type: 'settings' });
    expect(existsSync(path.join(project.dir, '.gamemaker/settings.json'))).toBe(true);
    // Un agent inconnu n'est pas gardé ; les réglages globaux ne bougent pas.
    expect(await studio.getProjectModels()).toEqual({ model: ollama, models: {}, effort: 'low', efforts: { tester: 'high' } });
    expect(await studio.getSettings()).toEqual(settings);
    // Tous les rôles du projet sont sur Ollama : le forfait n'est pas lu.
    expect((await studio.quota()).available).toBe(false);

    await studio.saveProjectModels(null);
    expect(existsSync(path.join(project.dir, '.gamemaker/settings.json'))).toBe(false);
    expect(await studio.getProjectModels()).toBeNull();
    await studio.dispose();
  });

  it('oublie dans le projet le modèle d’un agent supprimé', async () => {
    const { studio } = await setup();
    const settings = await studio.getSettings();
    const narrator = { id: 'narrateur', title: 'Narrateur', description: 'Écrit l’histoire.', prompt: 'Écris.', tools: [], owns: ['docs/story/'] };
    await studio.saveSettings({ ...settings, agents: [narrator] });
    const model = { provider: 'ollama' as const, model: 'qwen3:8b' };
    await studio.saveProjectModels({ model: settings.model, models: { narrateur: model }, effort: settings.effort, efforts: { narrateur: 'low' } });
    expect((await studio.getProjectModels())?.models.narrateur).toEqual(model);
    await studio.saveSettings({ ...(await studio.getSettings()), agents: [] });
    expect(await studio.getProjectModels()).toMatchObject({ models: {}, efforts: {} });
    await studio.dispose();
  });

  it('ne lit pas le forfait quand tous les rôles sont sur Ollama', async () => {
    const { studio } = await setup();
    await studio.saveSettings({ ...(await studio.getSettings()), model: { provider: 'ollama', model: 'qwen:27b' }, models: {} });
    expect((await studio.quota()).available).toBe(false);
  });

  it('vérifie les réglages du workflow graphique', async () => {
    const { studio } = await setup();
    const settings = await studio.getSettings();
    const pipeline = { ...DEFAULT_PIPELINE, enabled: true };
    await expect(studio.saveSettings({ ...settings, comfyui: { url: 'pc:8188' } })).rejects.toThrow(/ComfyUI/);
    await expect(studio.saveSettings({ ...settings, pipeline: { ...pipeline, psx: { ...pipeline.psx, triangles: 10 } } })).rejects.toThrow(/triangles/);
    await expect(studio.saveSettings({ ...settings, pipeline: { ...pipeline, psx: { ...pipeline.psx, textureSize: 100 } } })).rejects.toThrow(/texture/);
    await expect(studio.saveSettings({ ...settings, pipeline: { ...pipeline, workflows: { imageTo3d: '/nulle/part.json' } } })).rejects.toThrow(/introuvable/);
    await studio.saveSettings({ ...settings, pipeline, comfyui: { url: 'http://pc:8188' } });
    expect((await studio.getSettings()).pipeline?.enabled).toBe(true);
  });

  it('copie une image de référence sans écraser la précédente', async () => {
    const { studio, project } = await setup();
    const image = path.join(temp(), 'Mon Héros.png');
    writeFileSync(image, 'png');
    expect(await studio.importReference(image)).toBe('assets/source/references/mon-heros.png');
    expect(await studio.importReference(image)).toBe('assets/source/references/mon-heros_2.png');
    expect(existsSync(path.join(project.dir, 'assets/source/references/mon-heros_2.png'))).toBe(true);
    await expect(studio.importReference(path.join(temp(), 'notes.txt'))).rejects.toThrow(/référence/);
  });

  it('retire un projet sans supprimer ses fichiers', async () => {
    const { studio, project } = await setup();
    await studio.removeProject(project.id);
    expect(await studio.listProjects()).toEqual([]);
    expect(existsSync(path.join(project.dir, 'project.godot'))).toBe(true);
  });
});
