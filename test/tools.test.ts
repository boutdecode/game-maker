import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importExternal } from '../src/core/library/external';
import { sandboxed } from '../src/core/sandbox';
import { Blender } from '../src/core/tools/blender';
import { Godot } from '../src/core/tools/godot';
import { locateTools } from '../src/core/tools/locate';
import { TEXTURED_CUBE, texturedFbx } from './fixtures';
import { newProject } from './helpers';

const tools = locateTools();
const put = (root: string, file: string, content: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
};

describe('bac à sable', () => {
  const { dir } = newProject();
  const sh = (command: string) => sandboxed('/usr/bin/sh', ['-c', command], { projectDir: dir, readOnly: [] });

  it('n’a ni réseau ni accès au HOME', async () => {
    const network = await sh('cat /proc/net/route | wc -l; ls /home 2>&1');
    expect(network.output.split('\n')[0]).toBe('1');
    expect(network.output).toContain('No such file');
  });

  it('protège .git, les originaux et tout ce qui est hors du projet', async () => {
    mkdirSync(path.join(dir, '.git'), { recursive: true });
    expect((await sh('touch .git/x')).code).not.toBe(0);
    expect((await sh('touch assets/external/x')).code).not.toBe(0);
    expect((await sh('touch /usr/x')).code).not.toBe(0);
    expect((await sh('touch scripts/ok')).code).toBe(0);
  });
});

describe('Godot', () => {
  it.each(['2d', '3d'] as const)('le gabarit %s se lance sans erreur', async (kind) => {
    const godot = new Godot(tools.godot, newProject(kind).dir);
    expect((await godot.check()).errors).toEqual([]);
    expect((await godot.runFrames(60)).errors).toEqual([]);
  });

  it('remonte un script invalide avec son emplacement', async () => {
    const { dir } = newProject();
    put(dir, 'scripts/bad.gd', 'extends Node\nfunc _ready():\n\tvar x = \n');
    const report = await new Godot(tools.godot, dir).check();
    expect(report.ok).toBe(false);
    expect(report.errors.join('\n')).toContain('bad.gd:3');
  });
});

describe('Blender', () => {
  it('exporte un glTF texturé que Godot importe', async () => {
    const { dir } = newProject();
    put(dir, 'assets/source/cube.py', TEXTURED_CUBE);
    const built = await new Blender(tools.blender, dir).build('assets/source/cube.py', 'assets/models/cube.gltf');
    expect(built.errors, built.log).toEqual([]);
    const gltf = JSON.parse(readFileSync(path.join(dir, 'assets/models/cube.gltf'), 'utf8'));
    expect(gltf.images[0].uri).toContain('cube_textures/');
    const godot = new Godot(tools.godot, dir);
    expect((await godot.check()).errors).toEqual([]);
    expect(existsSync(path.join(dir, 'assets/models/cube.gltf.import'))).toBe(true);
  });

  it('ne laisse pas de dossier de textures vide', async () => {
    const { dir } = newProject();
    put(dir, 'assets/source/uni.py', 'import bpy\nbpy.ops.mesh.primitive_cube_add()\n');
    const built = await new Blender(tools.blender, dir).build('assets/source/uni.py', 'assets/models/uni.gltf');
    expect(built.errors, built.log).toEqual([]);
    expect(existsSync(path.join(dir, 'assets/models/uni.gltf'))).toBe(true);
    expect(existsSync(path.join(dir, 'assets/models/uni_textures'))).toBe(false);
  });

  it('rend un sprite, un aperçu et un son', async () => {
    const { dir } = newProject('2d');
    const blender = new Blender(tools.blender, dir);
    put(dir, 'assets/source/cube.py', TEXTURED_CUBE);
    const sprite = await blender.build('assets/source/cube.py', 'assets/sprites/cube.png', 64);
    expect(sprite.errors, sprite.log).toEqual([]);
    put(dir, 'assets/source/audio/bip.py', [
      'import numpy as np, wave',
      't = np.arange(4410) / 44100',
      'with wave.open(OUTPUT, "wb") as f:',
      '    f.setnchannels(1); f.setsampwidth(2); f.setframerate(44100)',
      '    f.writeframes((np.sin(2 * np.pi * 440 * t) * 12000).astype("<i2").tobytes())',
    ].join('\n'));
    const sound = await blender.audio('assets/source/audio/bip.py', 'assets/audio/bip.wav');
    expect(sound.errors, sound.log).toEqual([]);
  });

  it('signale un script qui échoue', async () => {
    const { dir } = newProject();
    put(dir, 'assets/source/x.py', 'raise RuntimeError("raté")');
    const report = await new Blender(tools.blender, dir).build('assets/source/x.py', 'assets/models/x.gltf');
    expect(report.ok).toBe(false);
    expect(report.log).toContain('raté');
  });

  it('importe un FBX texturé externe : aperçu et scène Godot', async () => {
    const fbx = await texturedFbx();

    const { dir } = newProject();
    const imported = importExternal(fbx, dir);
    expect(imported.missing).toEqual([]);
    expect(existsSync(path.join(dir, 'assets/external/caisse/textures/peau.png'))).toBe(true);

    const preview = await new Blender(tools.blender, dir).preview(imported.path, '.godot/gamemaker/preview.png');
    expect(preview.errors, preview.log).toEqual([]);

    put(dir, 'scenes/caisse.tscn', [
      '[gd_scene load_steps=2 format=3]',
      `[ext_resource type="PackedScene" path="res://${imported.path}" id="1"]`,
      '[node name="Root" type="Node3D"]',
      '[node name="Caisse" parent="." instance=ExtResource("1")]',
    ].join('\n'));
    expect((await new Godot(tools.godot, dir).check()).errors).toEqual([]);
  });
});
