import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { importExternal } from '../src/core/library/external';
import { sandboxed } from '../src/core/sandbox';
import { Blender, formatStats } from '../src/core/tools/blender';
import { transformScript } from '../src/core/assets/transform';
import { layoutSheet, spriteFramesTres } from '../src/core/assets/sheet';
import { findXvfb, Godot, importTargets } from '../src/core/tools/godot';
import { locateTools } from '../src/core/tools/locate';
import { MAX_IMAGE_SIDE, pngSide } from '../src/core/agent/mcp';
import { formatAcceptance, runAcceptance } from '../src/core/acceptance';
import { projectHealth } from '../src/core/agent/health';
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

/** PNG RGBA opaque de la taille voulue. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, 200)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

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

  it('réduit une image trop grande pour le modèle, sans toucher à l’original', async () => {
    const { dir } = await newProject('2d');
    const godot = new Godot(tools.godot, dir);
    put(dir, 'assets/sprites/large.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="teal"/></svg>');
    expect((await godot.svg('assets/sprites/large.svg', '.godot/gamemaker/large.png', 1280)).ok).toBe(true);
    expect(pngSide(path.join(dir, '.godot/gamemaker/large.png'))).toBe(1280);
    const shrunk = await godot.shrink([['.godot/gamemaker/large.png', '.godot/gamemaker/small/large.png']], MAX_IMAGE_SIDE);
    expect(shrunk.errors, shrunk.log).toEqual([]);
    const small = readFileSync(path.join(dir, '.godot/gamemaker/small/large.png'));
    expect([small.readUInt32BE(16), small.readUInt32BE(20)]).toEqual([768, 432]);
    expect(pngSide(path.join(dir, '.godot/gamemaker/large.png'))).toBe(1280);
    expect(pngSide(path.join(dir, 'assets/sprites/large.svg'))).toBeUndefined();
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

describe('Godot : scénarios, tests et sessions', () => {
  /** Projet 2D avec un autoload, une action « saut » et un joueur qui avance d'un pixel par image. */
  async function playable() {
    const { dir } = await newProject('2d');
    put(dir, 'scripts/partie.gd', 'extends Node\nvar score := 7\n');
    put(dir, 'scripts/main.gd', [
      'extends Node2D',
      'var sauts := 0',
      'var touches := 0',
      'func _process(_delta: float) -> void:',
      '\tposition.x += 1',
      '\tif Input.is_action_just_pressed("saut"): sauts += 1',
      'func _unhandled_input(event: InputEvent) -> void:',
      '\tif event is InputEventKey and event.pressed and event.keycode == KEY_SPACE: touches += 1',
      'func bonus(n: int) -> int:',
      '\treturn n + Partie.score',
    ].join('\n'));
    const settings = path.join(dir, 'project.godot');
    writeFileSync(settings, `${readFileSync(settings, 'utf8')}\n[autoload]\n\nPartie="*res://scripts/partie.gd"\n\n[input]\n\nsaut={"deadzone": 0.5, "events": []}\n`);
    return { dir, godot: new Godot(tools.godot, dir) };
  }

  it('vérifie un résultat attendu avec expect', async () => {
    const { godot } = await playable();
    const report = await godot.play([
      { wait: 10 },
      { expect: '.:position:x', op: '>', value: 5 },
      { expect: '.:sauts', value: 0 },
      { expect: '/root/Partie:score', op: '~=', value: 7.0000001 },
      { expect: '.:position', op: '~=', value: 'Vector2(10, 0.0000001)' },
      { expect: 'Camera2D:position', op: '!=', value: 'Vector2(0, 0)' },
    ]);
    expect(report.errors, report.steps.join('\n')).toEqual([]);
    expect(report.steps.slice(1).every((line) => line.startsWith('✓'))).toBe(true);

    const failed = await godot.play([{ expect: '.:sauts', op: '>=', value: 1 }, { expect: '.:position', op: '>', value: 1 }, { expect: 'Absent:x', value: 1 }]);
    expect(failed.ok).toBe(false);
    expect(failed.steps[0]).toMatch(/^✗ attendu \.:sauts >= 1, obtenu 0/);
    expect(failed.steps[1]).toMatch(/^✗ .*compare des nombres/);
    expect(failed.steps[2]).toMatch(/^✗ nœud introuvable/);
  });

  it('joue les scénarios d’acceptation et dit lesquels passent', async () => {
    const { dir, godot } = await playable();
    put(dir, 'tests/acceptance/avance.json', JSON.stringify({ description: 'Le joueur avance', steps: [{ wait: 5 }, { expect: '.:position:x', op: '>', value: 0 }] }));
    put(dir, 'tests/acceptance/saut.json', JSON.stringify({ description: 'Saut compté', steps: [{ press: 'saut' }, { shot: 'ignorée' }, { expect: '.:sauts', value: 2 }] }));
    put(dir, 'tests/acceptance/rien.json', JSON.stringify({ steps: [{ wait: 1 }] }));
    put(dir, 'tests/acceptance/casse.json', '{');
    const report = await runAcceptance(godot, dir);
    expect(report.results.map((result) => [result.file, result.ok])).toEqual([
      ['tests/acceptance/avance.json', true],
      ['tests/acceptance/casse.json', false],
      ['tests/acceptance/rien.json', false],
      ['tests/acceptance/saut.json', false],
    ]);
    const text = formatAcceptance(report);
    expect(text).toContain('1/4 passent');
    expect(text).toMatch(/✗ tests\/acceptance\/saut\.json \(Saut compté\)\n\s+ÉTAPE ✗ attendu \.:sauts == 2, obtenu 1/);
    expect(text).toMatch(/rien\.json\n\s+Scénario invalide : aucune étape expect/);
    expect((await runAcceptance(godot, dir, ['avance'])).total).toBe(1);

    // Après une délégation : godot_check seul. En fin de demande : les scénarios aussi, avec leur progression.
    expect((await projectHealth(tools.godot, dir, { acceptance: false })).acceptance).toBeUndefined();
    const steps: string[] = [];
    const health = await projectHealth(tools.godot, dir, { onProgress: (step) => steps.push(step) });
    expect(health.acceptance).toMatchObject({ passed: 1, total: 4 });
    expect(steps).toEqual(['en attente de Godot', 'godot_check', 'scénario 1/4 (avance)', 'scénario 2/4 (casse)', 'scénario 3/4 (rien)', 'scénario 4/4 (saut)']);
  });

  it('joue un scénario image par image : entrées, propriétés, appels, arbre et captures', async () => {
    const { dir, godot } = await playable();
    const report = await godot.play([
      { get: '.:position:x' },
      { wait: 10 },
      { get: '.:position:x' },
      { press: 'saut' },
      { release: 'saut' },
      { key: 'Space' },
      { get: ':sauts' },
      { get: ':touches' },
      { set: '.:position', value: 'Vector2(100, 50)' },
      { call: '.:bonus', args: [1] },
      { get: '/root/Partie:score' },
      { tree: '.', depth: 1 },
      ...(findXvfb() ? [{ shot: 'départ' }, { shot: 'encore' }] : []),
    ]);
    expect(report.errors, report.log).toEqual([]);
    expect(report.steps.slice(0, 3)).toEqual(['.:position:x = 0.0', 'attendu 10 image(s)', '.:position:x = 10.0']);
    expect(report.steps).toContain(':sauts = 1');
    expect(report.steps).toContain(':touches = 1');
    expect(report.steps).toContain('.:position ← Vector2(100, 50)');
    expect(report.steps, JSON.stringify(report.steps)).toContain('.:bonus(1) → 8');
    expect(report.steps).toContain('/root/Partie:score = 7');
    expect(report.steps.find((line) => line.startsWith('Main (Node2D)'))).toContain('Camera2D (Camera2D)');
    if (findXvfb()) {
      expect(report.shots.map((shot) => shot.label)).toEqual(['départ', 'encore']);
      for (const shot of report.shots) expect(readFileSync(path.join(dir, shot.file)).subarray(1, 4).toString()).toBe('PNG');
    }
  });

  it('signale une étape ratée et une scène introuvable', async () => {
    const { godot } = await playable();
    const report = await godot.play([{ press: 'voler' }, { get: 'Absent:x' }]);
    expect(report.ok).toBe(false);
    expect(report.steps[0]).toMatch(/^✗ action inconnue : voler \(actions : saut\)/);
    expect(report.errors).toContain('ÉTAPE ✗ nœud introuvable : Absent');
    await expect(godot.play([{ wait: 1 }], 'scenes/absente.tscn')).rejects.toThrow(/Scène introuvable/);
  });

  it('garde une scène ouverte entre deux commandes, puis la ferme', async () => {
    const { godot } = await playable();
    const { session, report } = await godot.startSession('scenes/main.tscn');
    expect(report.ok, report.log).toBe(true);
    expect((await session!.send([{ wait: 5 }, { get: '.:position:x' }])).steps).toEqual(['attendu 5 image(s)', '.:position:x = 5.0']);
    expect((await session!.send([{ set: '.:position:x', value: 0 }, { wait: 2 }, { get: '.:position:x' }])).steps[2]).toBe('.:position:x = 2.0');
    await session!.stop();
    expect(session!.alive).toBe(false);
    expect((await session!.send([{ wait: 1 }])).ok).toBe(false);
  });

  it('charge la planche et l’animation SpriteFrames du studio', async () => {
    const { dir, godot } = await playable();
    // Planche de 3 images de 16×16 sur une rangée, marge de 2 px.
    const layout = layoutSheet(3, { width: 16, height: 16 }, 3, 2);
    mkdirSync(path.join(dir, 'assets/sprites'), { recursive: true });
    writeFileSync(path.join(dir, 'assets/sprites/marche.png'), png(layout.width, layout.height));
    put(dir, 'assets/sprites/marche.tres', spriteFramesTres('assets/sprites/marche.png', layout, 3, { animation: 'marche', fps: 10 }));
    put(dir, 'tests/planche.gd', [
      'extends SceneTree',
      'func _initialize() -> void:',
      '\tvar frames: SpriteFrames = load("res://assets/sprites/marche.tres")',
      '\tif frames == null or frames.get_frame_count("marche") != 3: print("TEST FAILED: images")',
      '\telif frames.get_animation_speed("marche") != 10.0: print("TEST FAILED: cadence")',
      '\telif (frames.get_frame_texture("marche", 2) as AtlasTexture).region != Rect2(36, 0, 16, 16): print("TEST FAILED: région")',
      '\tquit()',
      '',
    ].join('\n'));
    expect((await godot.check()).errors).toEqual([]);
    const report = await godot.test('tests/planche.gd');
    expect(report.errors, report.log).toEqual([]);
  });

  it('lance un test GDScript et remonte ses échecs', async () => {
    const { dir, godot } = await playable();
    put(dir, 'tests/ok.gd', 'extends SceneTree\nfunc _initialize() -> void:\n\tprint("rien à redire")\n\tquit()\n');
    put(dir, 'tests/rate.gd', 'extends SceneTree\nfunc _initialize() -> void:\n\tprint("TEST FAILED: le saut ne monte pas")\n\tquit(1)\n');
    expect((await godot.test('tests/ok.gd')).errors).toEqual([]);
    const failed = await godot.test('tests/rate.gd');
    expect(failed.ok).toBe(false);
    expect(failed.errors).toContain('TEST FAILED: le saut ne monte pas');
  });

  it('exécute une scène précise', async () => {
    const { dir, godot } = await playable();
    put(dir, 'scenes/niveau.tscn', '[gd_scene format=3]\n\n[node name="Niveau" type="Node2D"]\n');
    expect((await godot.runFrames(10, 'scenes/niveau.tscn')).errors).toEqual([]);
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

  it('met à l’échelle, tourne, pose sur sa base et décime un modèle du studio', async () => {
    const { dir } = await newProject();
    put(dir, 'assets/source/boule.py', 'import bpy\nbpy.ops.mesh.primitive_uv_sphere_add(radius=1, location=(3, 0, 5))\nbpy.ops.mesh.primitive_cube_add(size=2, location=(3, 0, 2))\n');
    const blender = new Blender(tools.blender, dir);
    expect((await blender.build('assets/source/boule.py', 'assets/models/boule.glb')).errors).toEqual([]);
    const before = (await blender.inspect('assets/models/boule.glb')).stats!;
    const transform = async (script: string) => {
      put(dir, '.godot/gamemaker/transform.py', script);
      const edited = await blender.edit('assets/models/boule.glb', '.godot/gamemaker/transform.py', 'assets/models/boule.glb');
      expect(edited.errors, edited.log).toEqual([]);
      return (await blender.inspect('assets/models/boule.glb')).stats!;
    };
    const moved = await transform(transformScript({ scale: 0.5, rotation: [0, 0, 90], originToBase: true }));
    expect(moved.triangles).toBe(before.triangles);
    expect(moved.size[2]).toBeCloseTo(before.size[2] * 0.5, 2);
    expect(moved.min[2]).toBeCloseTo(0, 2);
    expect(moved.min[0] + moved.max[0]).toBeCloseTo(0, 2);
    const decimated = await transform(transformScript({ scale: 1, rotation: [0, 0, 0], originToBase: false, triangles: 200 }));
    expect(decimated.triangles).toBeLessThanOrEqual(220);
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

  it('donne les statistiques d’un modèle, le rend sous plusieurs vues et le retouche', async () => {
    const { dir } = await newProject();
    const blender = new Blender(tools.blender, dir);
    put(dir, 'assets/source/socle.py', 'import bpy\nbpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, 1))\nbpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=(0, 0, 2.5))\n');
    expect((await blender.build('assets/source/socle.py', 'assets/models/socle.gltf')).errors).toEqual([]);

    const inspected = await blender.inspect('assets/models/socle.gltf');
    expect(inspected.errors, inspected.log).toEqual([]);
    expect(inspected.stats!.size).toEqual([2, 2, 3]);
    expect(inspected.stats!.objects.map((o) => o.name).sort()).toEqual(['Cube', 'Sphere']);
    const cube = inspected.stats!.objects.find((o) => o.name === 'Cube')!;
    expect(cube.triangles).toBe(12);
    expect(formatStats(inspected.stats!)).toContain('Taille (X, Y, Z ; Z vers le haut) : (2, 2, 3)');

    const sheet = await blender.preview('assets/models/socle.gltf', '.godot/gamemaker/preview.png', ['front', 'left', 'top']);
    expect(sheet.errors, sheet.log).toEqual([]);
    expect(sheet.stats!.triangles).toBe(inspected.stats!.triangles);
    const png = readFileSync(path.join(dir, '.godot/gamemaker/preview.png'));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([3 * 384, 384]);
    expect((await blender.preview('assets/models/socle.gltf', '.godot/gamemaker/x.png', ['dessous' as never])).ok).toBe(false);

    put(dir, 'assets/source/sans_boule.py', 'import bpy\nfor o in list(bpy.data.objects):\n    if o.name.startswith("Sphere"):\n        bpy.data.objects.remove(o)\n');
    const edited = await blender.edit('assets/models/socle.gltf', 'assets/source/sans_boule.py', 'assets/models/socle_seul.gltf');
    expect(edited.errors, edited.log).toEqual([]);
    expect((await blender.inspect('assets/models/socle_seul.gltf')).stats!.objects.map((o) => o.name)).toEqual(['Cube']);
    expect((await blender.inspect('assets/models/socle.gltf')).stats!.objects).toHaveLength(2);
    expect((await new Godot(tools.godot, dir).check()).errors).toEqual([]);
  });

  it('ramène un modèle dense au style PSX : triangles, texture réduite, couleurs aux sommets, GLB', async () => {
    const { dir } = await newProject();
    const blender = new Blender(tools.blender, dir);
    put(dir, 'assets/source/boule.py', `import bpy
bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32)
image = bpy.data.images.new("peau", 256, 256)
image.pixels = [0.0, 1.0, 0.0, 1.0] * 65536
image.pack()
material = bpy.data.materials.new("m")
material.use_nodes = True
node = material.node_tree.nodes.new("ShaderNodeTexImage")
node.image = image
material.node_tree.links.new(node.outputs["Color"], material.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
bpy.context.object.data.materials.append(material)
`);
    expect((await blender.build('assets/source/boule.py', 'assets/source/models/boule.gltf')).errors).toEqual([]);
    const processed = await blender.psx('assets/source/models/boule.gltf', 'assets/models/boule.glb', { triangles: 300, textureSize: 32, vertexColors: true, uv: true });
    expect(processed.errors, processed.log).toEqual([]);

    const glb = readFileSync(path.join(dir, 'assets/models/boule.glb'));
    expect(glb.toString('latin1', 0, 4)).toBe('glTF');
    const jsonLength = glb.readUInt32LE(12);
    const gltf = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength));
    const bin = 20 + jsonLength + 8;
    const view = gltf.bufferViews[gltf.images[0].bufferView];
    const png = glb.subarray(bin + (view.byteOffset ?? 0));
    expect(Math.max(png.readUInt32BE(16), png.readUInt32BE(20))).toBeLessThanOrEqual(32);
    expect(gltf.samplers?.[0]?.magFilter).toBe(9728);
    expect(gltf.meshes[0].primitives[0].attributes).toHaveProperty('COLOR_0');
    const stats = (await blender.inspect('assets/models/boule.glb')).stats!;
    expect(stats.triangles).toBeLessThanOrEqual(330);
    expect(stats.triangles).toBeGreaterThan(100);
  });

  it('convertit un maillage OBJ sans matériau en GLB coloré aux sommets', async () => {
    const { dir } = await newProject();
    put(dir, 'assets/source/models/tri.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 1 2 4\nf 1 3 4\nf 2 3 4\n');
    const blender = new Blender(tools.blender, dir);
    const converted = await blender.convert('assets/source/models/tri.obj', 'assets/source/models/tri.glb');
    expect(converted.errors, converted.log).toEqual([]);
    const processed = await blender.psx('assets/source/models/tri.glb', 'assets/models/tri.gltf', { triangles: 1000, textureSize: 64, vertexColors: true, uv: true });
    expect(processed.errors, processed.log).toEqual([]);
    expect((await blender.inspect('assets/models/tri.gltf')).stats!.triangles).toBe(4);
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
