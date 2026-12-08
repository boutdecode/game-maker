import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkToolUse } from '../src/core/agent/guard';
import { exec } from '../src/core/exec';
import { installTemplates, outputFile, parsePresets, templatesDir, templatesVersion } from '../src/core/tools/export';
import { Studio } from '../src/main/studio';
import type { StudioEvent } from '../src/shared/api';
import { temp } from './helpers';

const PRESETS = `[preset.0]

name="Mon Jeu"
platform="Linux"

[preset.0.options]

ssh_remote_deploy/run_script="Start \\"x\\"
[preset.9]
name=\\"piège\\"
fin"

[preset.1]
name="Mon Jeu"
platform="Web"
`;

beforeEach(() => vi.stubEnv('XDG_DATA_HOME', temp()));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup(exportScript: string) {
  const events: StudioEvent[] = [];
  const studio = new Studio(temp(), (event) => events.push(event));
  const project = await studio.createProject('Essai', '2d', temp());
  await studio.openProject(project.id);
  const godot = path.join(temp(), 'godot');
  writeFileSync(godot, `#!/bin/sh\nif [ "$1" = --version ]; then echo 4.7.2.stable.official.abc; exit; fi\n${exportScript}\n`);
  chmodSync(godot, 0o755);
  await studio.saveSettings({ ...(await studio.getSettings()), godot });
  writeFileSync(path.join(project.dir, 'export_presets.cfg'), '[preset.0]\nname="Mon Jeu"\nplatform="Linux"\n');
  return { studio, project, events };
}

describe('presets d’export', () => {
  it('lit les presets sans se laisser tromper par les chaînes multilignes', () => {
    expect(parsePresets(PRESETS)).toEqual([{ name: 'Mon Jeu', platform: 'Linux' }, { name: 'Mon Jeu', platform: 'Web' }]);
  });

  it('nomme la sortie et le dossier des modèles', () => {
    expect(outputFile({ name: 'Éloïse !', platform: 'Windows Desktop' })).toBe('build/eloise/eloise.exe');
    expect(outputFile({ name: 'Page', platform: 'Web' })).toBe('build/page/index.html');
    expect(templatesVersion('4.7.2.stable.official.ed1daf0bf\n')).toBe('4.7.2.stable');
  });

  it('laisse le développeur écrire les presets', () => {
    const dir = temp();
    expect(checkToolUse('developer', 'Write', { file_path: 'export_presets.cfg' }, dir)).toBeNull();
    expect(checkToolUse('artist', 'Write', { file_path: 'export_presets.cfg' }, dir)).not.toBeNull();
  });
});

describe('build', () => {
  it('exporte dans build/, hors de l’historique', async () => {
    // Le dernier argument est le fichier à produire.
    const { studio, project } = await setup('for out; do :; done; echo binaire > "$out"');
    await expect(studio.build('Mon Jeu', false)).resolves.toEqual({ ok: true, message: 'Build terminé : build/mon-jeu/mon-jeu.x86_64' });
    expect(existsSync(path.join(project.dir, 'build/mon-jeu/.gdignore'))).toBe(true);
    expect((await studio.buildInfo()).presets).toEqual([{ name: 'Mon Jeu', platform: 'Linux', duplicate: false, built: true }]);
    await studio.autosave();
    const tracked = await exec('git', ['ls-files'], { cwd: project.dir });
    expect(tracked.output).toContain('export_presets.cfg');
    expect(tracked.output).not.toContain('build/');
    await studio.dispose();
  });

  it('rapporte les erreurs, même quand Godot sort avec le code 0', async () => {
    const { studio } = await setup('printf "\\033[91mERROR: modèle introuvable\\033[0m\\n"');
    const result = await studio.build('Mon Jeu', true);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('modèle introuvable');
    await expect(studio.build('Absent', false)).rejects.toThrow(/introuvable/);
    await studio.dispose();
  });

  it('interrompt un export en cours', async () => {
    const { studio } = await setup('echo début; sleep 30');
    const running = studio.build('Mon Jeu', false);
    await expect.poll(async () => (await studio.activity()).building).toBe(true);
    await studio.stopBuild();
    await expect(running).resolves.toEqual({ ok: false, message: 'Build interrompu.' });
    expect((await studio.activity()).building).toBe(false);
    await studio.dispose();
  });
});

describe('modèles d’exportation', () => {
  async function release(sum?: string) {
    const source = temp();
    mkdirSync(path.join(source, 'templates'));
    writeFileSync(path.join(source, 'templates/macos.zip'), 'modèle');
    // Une archive zip, comme le .tpz officiel.
    await exec('python3', ['-m', 'zipfile', '-c', 'a.tpz', 'templates/'], { cwd: source });
    const archive = (await import('node:fs')).readFileSync(path.join(source, 'a.tpz'));
    const digest = sum ?? createHash('sha512').update(archive).digest('hex');
    vi.stubGlobal('fetch', async (url: string) => new Response(
      url.endsWith('SHA512-SUMS.txt') ? `${digest}  Godot_v4.7.2-stable_export_templates.tpz\n` : new Uint8Array(archive),
    ));
  }

  it('installe l’archive vérifiée', async () => {
    await release();
    await installTemplates('4.7.2.stable');
    expect(readdirSync(templatesDir('4.7.2.stable'))).toEqual(['macos.zip']);
    expect(readdirSync(path.dirname(templatesDir('4.7.2.stable')))).toEqual(['4.7.2.stable']);
  });

  it('n’installe rien si la somme de contrôle est fausse', async () => {
    await release('0'.repeat(128));
    await expect(installTemplates('4.7.2.stable')).rejects.toThrow(/Somme/);
    expect(readdirSync(path.dirname(templatesDir('4.7.2.stable')))).toEqual([]);
  });
});
