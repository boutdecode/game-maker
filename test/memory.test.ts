/** AGENTS.md du jeu : la mémoire du projet, jointe à la consigne des agents. */
import { symlinkSync, writeFileSync } from 'node:fs';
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
    expect(options(project, 'developer').systemPrompt).not.toContain('AGENTS.md');

    writeFileSync(path.join(project.dir, 'AGENTS.md'), 'Les ennemis s’appellent des gloumps.\n');
    expect(options(project, 'developer').systemPrompt).toContain('gloumps');
    expect(options(project, 'director').systemPrompt).toContain('gloumps');
    const team = options(project, 'director', 'plan').agents!;
    expect(Object.values(team).every((agent) => agent.prompt.includes('gloumps'))).toBe(true);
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
