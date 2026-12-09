/** AGENTS.md du jeu : règles générales et sommaire du wiki, joints à la consigne des agents. */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildOptions } from '../src/core/agent/session';
import { newProject, temp } from './helpers';

const options = (project: Awaited<ReturnType<typeof newProject>>, role: 'director' | 'developer', approved?: string) => buildOptions({
  project, role, approved, prompt: 'x', claude: 'claude', tools: { godot: 'godot', blender: 'blender' }, onEvent: () => {},
});

describe('mémoire du projet', () => {
  it('joint AGENTS.md à la consigne de chaque agent, sous-agents compris', async () => {
    const project = await newProject('2d');
    expect(options(project, 'developer').systemPrompt).not.toContain('Règles du projet');

    writeFileSync(path.join(project.dir, 'AGENTS.md'), 'Les ennemis s’appellent des gloumps.\n');
    expect(options(project, 'developer').systemPrompt).toContain('gloumps');
    expect(options(project, 'director').systemPrompt).toContain('gloumps');
    const team = options(project, 'director', 'plan').agents!;
    expect(Object.values(team).every((agent) => agent.prompt.includes('gloumps'))).toBe(true);
  });

  it('joint le sommaire du wiki, à jour des pages ajoutées', async () => {
    const project = await newProject('2d');
    writeFileSync(path.join(project.dir, 'AGENTS.md'), '# Règles\n\nPas de singletons.\n');
    const folder = path.join(project.dir, 'docs/wiki/gameplay/ennemis');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'gloumps.md'), '# Gloumps\n\nEnnemis qui rebondissent.\n\nDétail à ne pas joindre.\n');
    const prompt = options(project, 'developer').systemPrompt as string;
    expect(prompt).toContain('Pas de singletons.');
    expect(prompt).toContain('[Gloumps](docs/wiki/gameplay/ennemis/gloumps.md) : Ennemis qui rebondissent.');
    expect(prompt).not.toContain('Détail à ne pas joindre');
  });

  it('demande de n\'écrire au wiki que les décisions durables, sauf en lecture seule', async () => {
    const project = await newProject('2d');
    expect(options(project, 'developer').systemPrompt).toContain('décision ou une convention durable');
    const planning = buildOptions({
      project, role: 'director', prompt: 'x', claude: 'claude', tools: { godot: 'godot', blender: 'blender' }, onEvent: () => {},
    }).systemPrompt as string;
    expect(planning).toContain('N\'ouvre une page que si');
    expect(planning).not.toContain('convention durable');
  });

  it('tronque un fichier trop long et ignore un lien qui sort du projet', async () => {
    const project = await newProject('2d');
    const file = path.join(project.dir, 'AGENTS.md');
    writeFileSync(file, `${'a'.repeat(30_000)}FIN`);
    const prompt = options(project, 'developer').systemPrompt as string;
    expect(prompt).toContain('tronqué');
    expect(prompt).not.toContain('FIN');

    const other = await newProject('2d');
    const outside = path.join(temp(), 'secret');
    writeFileSync(outside, 'secret du dehors');
    symlinkSync(outside, path.join(other.dir, 'AGENTS.md'));
    expect(options(other, 'developer').systemPrompt).not.toContain('secret du dehors');
  });
});
