import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { importExternal } from '../src/core/library/external';
import { sandboxed } from '../src/core/sandbox';
import { Blender } from '../src/core/tools/blender';
import { Godot, importTargets } from '../src/core/tools/godot';
import { locateTools } from '../src/core/tools/locate';
import { TEXTURED_CUBE, texturedFbx } from './fixtures';
import { newProject } from './helpers';

const tools = locateTools();
const put = (root: string, file: string, content: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
};

const sandbox = await newProject();

describe('bac à sable', () => {
  const { dir } = sandbox;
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
    const godot = new Godot(tools.godot, (await newProject(kind)).dir);
    expect((await godot.check()).errors).toEqual([]);
    expect((await godot.runFrames(60)).errors).toEqual([]);
  });

  it('rend un SVG et signale un SVG illisible', async () => {
    const { dir } = await newProject('2d');
    const godot = new Godot(tools.godot, dir);
    put(dir, 'assets/sprites/rond.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><circle cx="16" cy="16" r="14" fill="gold"/></svg>');
    const rendered = await godot.svg('assets/sprites/rond.svg', '.godot/gamemaker/image.png', 256);
    expect(rendered.errors, rendered.log).toEqual([]);
    const png = readFileSync(path.join(dir, '.godot/gamemaker/image.png'));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([256, 128]);
    put(dir, 'assets/sprites/casse.svg', 'pas du SVG');
    expect((await godot.svg('assets/sprites/casse.svg', '.godot/gamemaker/casse.png')).ok).toBe(false);
  });

  it('force le réimport d’un asset au cache corrompu, que l’import seul ne répare pas', async () => {
    const { dir } = await newProject('2d');
    const godot = new Godot(tools.godot, dir);
    put(dir, 'assets/sprites/carre.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="teal"/></svg>');
    expect((await godot.import()).errors).toEqual([]);
    const [cache] = importTargets(readFileSync(path.join(dir, 'assets/sprites/carre.svg.import'), 'utf8'));
    const header = () => readFileSync(path.join(dir, cache!)).subarray(0, 4).toString();

    writeFileSync(path.join(dir, cache!), 'cassé');
    await godot.import();
    expect(header()).not.toBe('GST2');

    const report = await godot.reimport(['assets/sprites/carre.svg']);
    expect(report.errors, report.log).toEqual([]);
    expect(report.log).toContain('Réimport forcé : assets/sprites/carre.svg');
    expect(header()).toBe('GST2');

    expect((await godot.reimport(['assets/sprites/absent.svg'])).ok).toBe(false);
  });

  it('remonte un script invalide avec son emplacement', async () => {
    const { dir } = await newProject();
    put(dir, 'scripts/bad.gd', 'extends Node\nfunc _ready():\n\tvar x = \n');
    const report = await new Godot(tools.godot, dir).check();
    expect(report.ok).toBe(false);
    expect(report.errors.join('\n')).toContain('bad.gd:3');
  });
});

describe('Blender', () => {
  it('exporte un glTF texturé que Godot importe', async () => {
    const { dir } = await newProject();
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
    const { dir } = await newProject();
    put(dir, 'assets/source/uni.py', 'import bpy\nbpy.ops.mesh.primitive_cube_add()\n');
    const built = await new Blender(tools.blender, dir).build('assets/source/uni.py', 'assets/models/uni.gltf');
    expect(built.errors, built.log).toEqual([]);
    expect(existsSync(path.join(dir, 'assets/models/uni.gltf'))).toBe(true);
    expect(existsSync(path.join(dir, 'assets/models/uni_textures'))).toBe(false);
  });

  it('rend un sprite, un aperçu et un son', async () => {
    const { dir } = await newProject('2d');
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

  it('calcule une image aux valeurs exactes, avec son aperçu', async () => {
    const { dir } = await newProject('2d');
    const blender = new Blender(tools.blender, dir);
    put(dir, 'assets/source/images/degrade.py', 'import numpy as np\nsave(np.tile(np.arange(64, dtype=np.uint8), (32, 1)))\n');
    const built = await blender.image('assets/source/images/degrade.py', 'assets/textures/degrade.png', '.godot/gamemaker/image.png', true);
    expect(built.errors, built.log).toEqual([]);
    const png = readFileSync(path.join(dir, 'assets/textures/degrade.png'));
    expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([64, 32, 0]);
    const lines = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    expect([...lines.subarray(0, 5)]).toEqual([0, 0, 1, 2, 3]);
    // Répété 2×2 (128×64) puis agrandi pour rester lisible.
    const preview = readFileSync(path.join(dir, '.godot/gamemaker/image.png'));
    expect([preview.readUInt32BE(16), preview.readUInt32BE(20)]).toEqual([256, 128]);

    put(dir, 'assets/source/images/rien.py', 'x = 1\n');
    const nothing = await blender.image('assets/source/images/rien.py', 'assets/textures/rien.png', '.godot/gamemaker/image.png');
    expect(nothing.ok).toBe(false);
    expect(nothing.log).toContain('save(pixels)');
  });

  it('signale un script qui échoue', async () => {
    const { dir } = await newProject();
    put(dir, 'assets/source/x.py', 'raise RuntimeError("raté")');
    const report = await new Blender(tools.blender, dir).build('assets/source/x.py', 'assets/models/x.gltf');
    expect(report.ok).toBe(false);
    expect(report.log).toContain('raté');
  });

  it('importe un FBX texturé externe : aperçu et scène Godot', async () => {
    const fbx = await texturedFbx();

    const { dir } = await newProject();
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
