import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { agentVariantsRequest, comfyReadiness, keepVariant, listVariants, nextVariant, prepareVariants, recordVariant, variantsDir } from '../src/core/assets/variants';
import { DEFAULT_PIPELINE } from '../src/core/models/pipeline';
import { checkTransform, isIdentity, transformScript } from '../src/core/assets/transform';
import { checkStyle, styledPrompt, styleNote } from '../src/core/assets/style';
import { layoutSheet, spriteFramesTres } from '../src/core/assets/sheet';
import { agentSetRequest } from '../src/core/assets/naming';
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

describe('variantes', () => {
  it('range les variantes à part, ignorées par Godot, et garde la choisie', async () => {
    const { dir, write } = await repository();
    expect(variantsDir('assets/sprites/Gros Héros.png')).toBe('assets/source/variants/gros_heros');
    expect(variantsDir('assets/audio/saut.wav')).toBe('assets/source/audio/variants/saut');
    const target = 'assets/sprites/heros.png';
    write(target, 'ancien');
    prepareVariants(dir, target);
    expect(existsSync(path.join(dir, 'assets/source/variants/.gdignore'))).toBe(true);
    for (const content of ['un', 'deux']) {
      const file = nextVariant(dir, target, 'png');
      write(file, content);
      recordVariant(dir, { file, seed: content.length, prompt: 'hero' });
    }
    write(`${variantsDir(target)}/v10.png`, 'dix');
    expect(listVariants(dir, target)).toEqual([
      { file: 'assets/source/variants/heros/v1.png', seed: 2, prompt: 'hero' },
      { file: 'assets/source/variants/heros/v2.png', seed: 4, prompt: 'hero' },
      { file: 'assets/source/variants/heros/v10.png' },
    ]);
    expect(() => keepVariant(dir, target, 'assets/sprites/autre.png')).toThrow(/inconnue/);
    expect(() => keepVariant(dir, target, 'assets/source/variants/heros/../../../../project.godot')).toThrow(/inconnue/);
    keepVariant(dir, target, 'assets/source/variants/heros/v2.png');
    expect(readFileSync(path.join(dir, target), 'utf8')).toBe('deux');
    expect(listVariants(dir, target)).toEqual([]);
  });

  it('garde une variante .gltf avec son .bin et ses textures, renommés', async () => {
    const { dir, write } = await repository();
    const target = 'assets/models/caisse.gltf';
    const variant = `${prepareVariants(dir, target)}/v1.gltf`;
    write(variant, JSON.stringify({ buffers: [{ uri: 'v1.bin' }], images: [{ uri: 'v1_textures/bois%20clair.png' }, { uri: 'data:image/png;base64,AA' }] }));
    write(`${variantsDir(target)}/v1.bin`, 'octets');
    write(`${variantsDir(target)}/v1_textures/bois clair.png`, 'image');
    keepVariant(dir, target, variant);
    const gltf = JSON.parse(readFileSync(path.join(dir, target), 'utf8'));
    expect(gltf.buffers[0].uri).toBe('caisse.bin');
    expect(gltf.images.map((image: { uri: string }) => image.uri)).toEqual(['caisse_textures/bois%20clair.png', 'data:image/png;base64,AA']);
    expect(readFileSync(path.join(dir, 'assets/models/caisse.bin'), 'utf8')).toBe('octets');
    expect(readFileSync(path.join(dir, 'assets/models/caisse_textures/bois clair.png'), 'utf8')).toBe('image');
  });

  it('dit pourquoi ComfyUI ne peut pas servir', () => {
    const ready = { id: 'flux-schnell', label: 'FLUX', installed: true, missingNodes: [] as string[] };
    const sf3d = { id: 'sf3d', label: 'SF3D', installed: true, missingNodes: [] as string[] };
    const enabled = { ...DEFAULT_PIPELINE, enabled: true };
    const overview = (catalog = [ready, sf3d], error?: string) => ({ comfyui: { error }, catalog });
    expect(comfyReadiness(DEFAULT_PIPELINE, overview(), false)).toMatchObject({ available: false, fix: 'workflow', reason: expect.stringMatching(/désactivé/) });
    expect(comfyReadiness(enabled, overview([], 'connexion refusée'), false)).toMatchObject({ available: false, reason: expect.stringMatching(/injoignable : connexion refusée/) });
    expect(comfyReadiness(enabled, overview([{ ...ready, installed: false }, sf3d]), false)).toMatchObject({ available: false, fix: 'models' });
    // Un checkpoint choisi à la main remplace les poids du catalogue.
    expect(comfyReadiness({ ...enabled, checkpoint: 'mon.safetensors' }, overview([{ ...ready, installed: false }, sf3d]), false).available).toBe(true);
    expect(comfyReadiness(enabled, overview([ready, { ...sf3d, missingNodes: ['StableFast3DLoader'] }]), false).available).toBe(true);
    expect(comfyReadiness(enabled, overview([ready, { ...sf3d, missingNodes: ['StableFast3DLoader'] }]), true)).toMatchObject({ available: false, reason: expect.stringMatching(/StableFast3DLoader/) });
    expect(comfyReadiness(enabled, overview(), true)).toEqual({ available: true, reason: null, fix: null });
  });

  it('écrit la demande de variantes à l’agent', () => {
    const request = agentVariantsRequest('assets/audio/saut.wav', 3, 'plus aigu', 'wav');
    expect(request).toContain('assets/source/audio/variants/saut/ : v1.wav, v2.wav, v3.wav');
    expect(request).toContain('Ne modifie pas assets/audio/saut.wav');
    expect(request).toContain('plus aigu');
  });
});

describe('variantes dans le service', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

  async function comfy() {
    const seeds: number[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      request.on('end', () => {
        const url = new URL(request.url!, 'http://comfy');
        const send = (value: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
        if (url.pathname === '/system_stats') return send({ devices: [] });
        if (url.pathname === '/object_info') {
          return send({
            ...Object.fromEntries(['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'VAEDecode', 'SaveImage'].map((name) => [name, { input: {} }])),
            KSampler: { input: { required: Object.fromEntries(['model', 'positive', 'negative', 'latent_image', 'seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'denoise'].map((name) => [name, ['*']])) } },
          });
        }
        if (url.pathname.startsWith('/models/')) return send(url.pathname.endsWith('checkpoints') ? ['flux1-schnell-fp8.safetensors'] : []);
        if (url.pathname === '/prompt') {
          seeds.push(Number(/"seed":\s*(\d+)/.exec(body)?.[1]));
          return send({ prompt_id: 'p1' });
        }
        if (url.pathname === '/history/p1') {
          return send({ p1: { outputs: { 7: { images: [{ filename: 'i.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success', completed: true } } });
        }
        if (url.pathname === '/view') return void response.end(png);
        response.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, seeds, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }

  async function setup(url: string | null) {
    const events: import('../src/shared/api').StudioEvent[] = [];
    const studio = new Studio(temp(), (event) => events.push(event));
    if (url) await studio.saveSettings({ ...(await studio.getSettings()), pipeline: { ...DEFAULT_PIPELINE, enabled: true }, comfyui: { url } });
    const project = await studio.createProject('Jeu', '2d', temp());
    await studio.openProject(project.id);
    return { studio, project, events };
  }

  it('passe par l’agent quand le workflow est désactivé ou ComfyUI injoignable', async () => {
    const off = await setup(null);
    expect(await off.studio.variantsReadiness('assets/sprites/a.png')).toMatchObject({ available: false, reason: expect.stringMatching(/désactivé/) });
    await expect(off.studio.generateVariants('assets/sprites/a.png', 'a hero', 2, 512)).resolves.toMatchObject({ variants: [], error: expect.stringMatching(/désactivé/) });
    await off.studio.dispose();
    const down = await setup('http://127.0.0.1:1');
    expect(await down.studio.variantsReadiness('assets/sprites/a.png')).toMatchObject({ available: false, fix: 'workflow', reason: expect.stringMatching(/injoignable/) });
    await down.studio.dispose();
  });

  it('génère des variantes par ComfyUI, garde la choisie et la commite', async () => {
    const fake = await comfy();
    try {
      const { studio, project, events } = await setup(fake.url);
      const target = 'assets/sprites/heros.png';
      expect(await studio.variantsReadiness(target)).toMatchObject({ available: true });
      const { variants, error } = await studio.generateVariants(target, 'a small hero', 3, 500, 42);
      expect(error).toBeNull();
      expect(variants.map((variant) => variant.file)).toEqual([1, 2, 3].map((index) => `assets/source/variants/heros/v${index}.png`));
      expect(fake.seeds[0]).toBe(42);
      expect(await studio.listVariants(target)).toEqual(variants);
      expect(events.filter((event) => event.type === 'variants').map((event) => event.type === 'variants' && event.done)).toEqual([0, 1, 2, 3]);

      await studio.keepVariant(target, variants[1]!.file);
      expect(readFileSync(path.join(project.dir, target))).toEqual(png);
      expect(await studio.listVariants(target)).toEqual([]);
      const [latest] = await studio.assetVersions(target);
      expect(latest!.subject).toMatch(/garde une variante de heros\.png/);
      // Les essais ne passent pas par l'historique.
      expect(execFileSync('git', ['ls-files', 'assets/source'], { cwd: project.dir, encoding: 'utf8' })).toBe('');
      await studio.dispose();
    } finally {
      fake.server.close();
    }
  });
});

describe('retouches à la main', () => {
  async function setup() {
    const studio = new Studio(temp(), () => {});
    const project = await studio.createProject('Jeu', '2d', temp());
    await studio.openProject(project.id);
    return { studio, project };
  }
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  it('enregistre un PNG ou un WAV valide sous assets/ et le commite', async () => {
    const { studio, project } = await setup();
    await studio.writeAsset('assets/sprites/point.png', png);
    expect(readFileSync(path.join(project.dir, 'assets/sprites/point.png'))).toEqual(Buffer.from(png, 'base64'));
    expect((await studio.assetVersions('assets/sprites/point.png'))[0]!.subject).toMatch(/retouche point\.png/);
    await expect(studio.writeAsset('assets/sprites/faux.png', Buffer.from('pas une image').toString('base64'))).rejects.toThrow(/PNG valide/);
    await expect(studio.writeAsset('assets/audio/son.wav', png)).rejects.toThrow(/WAV valide/);
    await expect(studio.writeAsset('assets/scripts/x.gd', png)).rejects.toThrow(/PNG et les WAV/);
    await expect(studio.writeAsset('project.png', png)).rejects.toThrow(/assets/);
    await studio.dispose();
  });

  it('refuse de transformer autre chose qu’un .gltf ou un .glb', async () => {
    const { studio } = await setup();
    await expect(studio.transformModel('assets/models/a.fbx', { scale: 2, rotation: [0, 0, 0], originToBase: false })).rejects.toThrow(/gltf et .glb/);
    await expect(studio.transformModel('assets/models/a.glb', { scale: -1, rotation: [0, 0, 0], originToBase: false })).rejects.toThrow(/Échelle/);
    // Rien à faire : Blender n'est pas lancé.
    await expect(studio.transformModel('assets/models/a.glb', { scale: 1, rotation: [360, 0, 0], originToBase: false })).resolves.toBeUndefined();
    await studio.dispose();
  });

  it('écrit le script de transformation', () => {
    expect(isIdentity(checkTransform({}))).toBe(true);
    expect(() => checkTransform({ rotation: [1, 2] })).toThrow(/trois angles/);
    expect(() => checkTransform({ triangles: 3 })).toThrow(/trop bas/);
    const script = transformScript({ scale: 2, rotation: [90, 0, 0], originToBase: true, triangles: 500 });
    expect(script).toContain('Matrix.Scale(2, 4)');
    expect(script).toContain(`Matrix.Rotation(${Math.PI / 2}, 4, "X")`);
    expect(script).toContain('budget = 500');
    expect(script).toContain('if True:');
  });
});

describe('style et planches', () => {
  it('vérifie le style, le rappelle aux agents et l’ajoute aux prompts', () => {
    expect(() => checkStyle({ palette: ['rouge'] })).toThrow(/Couleur invalide/);
    expect(() => checkStyle({ references: ['../secret.png'] })).toThrow(/hors de assets/);
    expect(() => checkStyle({ spriteSize: 1 })).toThrow(/Taille/);
    // Un fichier abîmé se lit quand même.
    expect(checkStyle({ palette: ['#FF0000', 'rouge', '#ff0000'], spriteSize: 1, references: ['/etc/passwd'] }, false)).toEqual({ palette: ['#ff0000'], prompt: '', references: [] });
    const style = checkStyle({ palette: ['#112233'], prompt: 'pixel art', references: ['assets/source/references/a.png'], spriteSize: 32 });
    expect(styledPrompt(' a sword ', style)).toBe('a sword, pixel art');
    expect(styleNote(style)).toBe('Respecte le style du projet (assets/source/style.json) : palette #112233 ; sprites de 32 px ; « pixel art » ; références assets/source/references/a.png (regarde-les).');
    expect(styleNote(checkStyle({}))).toBe('');
  });

  it('dispose une planche et écrit son SpriteFrames', () => {
    const layout = layoutSheet(5, { width: 16, height: 24 }, 3, 2);
    expect(layout).toMatchObject({ columns: 3, rows: 2, width: 52, height: 50 });
    const tres = spriteFramesTres('assets/sprites/marche.png', layout, 5, { animation: 'marche', fps: 12 });
    expect(tres).toMatch(/^\[gd_resource type="SpriteFrames" load_steps=7 format=3\]/);
    expect(tres).toContain('path="res://assets/sprites/marche.png"');
    expect(tres).toContain('region = Rect2(18, 26, 16, 24)');
    expect(tres).toContain('"name": &"marche"');
    expect(tres).toContain('"speed": 12.0');
    expect(tres.match(/SubResource\("AtlasTexture_\d"\)/g)).toHaveLength(5);
    expect(() => layoutSheet(0, { width: 1, height: 1 }, 1)).toThrow(/Aucune/);
  });

  it('demande un jeu d’assets en une fois', () => {
    const request = agentSetRequest([{ name: 'Épée', target: 'assets/sprites/epee.png' }, { name: 'Bouclier', target: 'assets/sprites/bouclier.png' }], 2, 'png', 'objets');
    expect(request).toContain('- Épée : variantes dans assets/source/variants/epee/ (v1.png, v2.png) ; l\'asset retenu sera assets/sprites/epee.png.');
    expect(request).toContain('Description commune : objets');
  });

  it('enregistre le style du projet et le commite', async () => {
    const studio = new Studio(temp(), () => {});
    const project = await studio.createProject('Jeu', '2d', temp());
    await studio.openProject(project.id);
    expect(await studio.getStyle()).toEqual({ palette: [], prompt: '', references: [] });
    const saved = await studio.saveStyle({ palette: ['#ABCDEF'], prompt: 'cel shading', references: [] });
    expect(saved.palette).toEqual(['#abcdef']);
    expect(await studio.getStyle()).toEqual(saved);
    expect(JSON.parse(readFileSync(path.join(project.dir, 'assets/source/style.json'), 'utf8')).prompt).toBe('cel shading');
    expect(execFileSync('git', ['log', '-1', '--format=%s'], { cwd: project.dir, encoding: 'utf8' })).toMatch(/style des assets/);
    await expect(studio.saveStyle({ palette: ['bleu'], prompt: '', references: [] })).rejects.toThrow(/Couleur/);
    await studio.dispose();
  });
});
