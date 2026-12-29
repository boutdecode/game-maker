/** Pilote l'application compilée, sans fenêtre visible et avec un modèle simulé. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FakeModel, type Block } from './fake-model';
import { texturedFbx } from './fixtures';
import { temp } from './helpers';
import { encodeWav } from '../src/renderer/src/studio/audio';

const fake = new FakeModel();
const parent = temp('gm-games-');
const sources = temp('gm-sources-');
const library = temp('gm-lib-');
const shots = process.env.GAME_MAKER_SHOTS ?? temp('gm-shots-');
const problems: string[] = [];
let app: ElectronApplication;
let page: Page;

/** Un triangle glTF autonome. */
function triangle(): string {
  const bytes = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  writeFileSync(path.join(sources, 'triangle.bin'), bytes);
  return JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], metallicFactor: 0 } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: bytes.length }],
    buffers: [{ byteLength: bytes.length, uri: 'triangle.bin' }],
  });
}

/** Le même avec deux animations : « Repos » reste en place, « Fuite » le sort du champ. */
function animatedTriangle(): string {
  const gltf = JSON.parse(triangle());
  const data = Buffer.from(new Float32Array([0, 1, 0, 0, 0, 0, 0, 0, 100, 0, 0, 100, 0, 0]).buffer);
  gltf.buffers.push({ byteLength: data.length, uri: `data:application/octet-stream;base64,${data.toString('base64')}` });
  gltf.bufferViews.push({ buffer: 1, byteLength: 8 }, { buffer: 1, byteOffset: 8, byteLength: 24 }, { buffer: 1, byteOffset: 32, byteLength: 24 });
  gltf.accessors.push(
    { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
    { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' },
    { bufferView: 3, componentType: 5126, count: 2, type: 'VEC3' },
  );
  gltf.animations = [['Repos', 2], ['Fuite', 3]].map(([name, output]) => ({
    name, samplers: [{ input: 1, output }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
  }));
  return JSON.stringify(gltf);
}

/** Le même attaché à un squelette de deux os. */
function riggedTriangle(): string {
  const gltf = JSON.parse(triangle());
  const joints = Buffer.from(new Uint8Array(12));
  const weights = Buffer.from(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]).buffer);
  const data = Buffer.concat([joints, weights]);
  gltf.buffers.push({ byteLength: data.length, uri: `data:application/octet-stream;base64,${data.toString('base64')}` });
  gltf.bufferViews.push({ buffer: 1, byteLength: 12 }, { buffer: 1, byteOffset: 12, byteLength: 48 });
  gltf.accessors.push(
    { bufferView: 1, componentType: 5121, count: 3, type: 'VEC4' },
    { bufferView: 2, componentType: 5126, count: 3, type: 'VEC4' },
  );
  Object.assign(gltf.meshes[0].primitives[0].attributes, { JOINTS_0: 1, WEIGHTS_0: 2 });
  gltf.scenes = [{ nodes: [0, 1] }];
  gltf.nodes = [{ mesh: 0, skin: 0 }, { name: 'Racine', children: [2] }, { name: 'Bout', translation: [0, 1, 0] }];
  gltf.skins = [{ joints: [1, 2], skeleton: 1 }];
  return JSON.stringify(gltf);
}

/** Nombre de pixels franchement rouges à l'écran dans la zone d'aperçu 3D. */
async function redPixels(): Promise<number> {
  const png = (await page.locator('.model').screenshot()).toString('base64');
  return app.evaluate(({ nativeImage }, data) => {
    const bitmap = nativeImage.createFromDataURL(`data:image/png;base64,${data}`).toBitmap(); // BGRA
    let count = 0;
    for (let i = 0; i < bitmap.length; i += 4) if (bitmap[i + 2]! > 90 && bitmap[i + 2]! > 2 * bitmap[i + 1]! && bitmap[i + 2]! > 2 * bitmap[i]!) count++;
    return count;
  }, png);
}

const answer = (paths: string[]) =>
  app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
  }, paths);

const click = (name: string | RegExp) => page.getByRole('button', { name }).first().click();
/** Le bouton « Fermer » d'un dialogue ou du suivi, pas ceux des onglets (« Fermer <titre> »). */
const close = () => page.getByRole('button', { name: 'Fermer', exact: true }).first().click();
/** Ouvre les Réglages sur l'onglet donné. */
const openSettings = async (tab: string) => {
  await click('Réglages');
  await page.getByRole('tab', { name: tab }).click();
};
const saveSettings = async () => {
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await page.locator('.dialog.settings').waitFor({ state: 'detached' });
};
const see = (text: string | RegExp) => page.getByText(text).first().waitFor({ timeout: 90_000 });
/** Capture pour relecture : sans écran, elle échoue parfois, et ce n'est pas ce qu'on teste. */
const shot = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`), timeout: 10_000 })
  .catch((error: Error) => console.warn(`Capture « ${name} » manquée : ${error.message.split('\n')[0]}`));

async function create(name: string, kind: '2d' | '3d') {
  await answer([parent]);
  await page.getByLabel('Nom du jeu').fill(name);
  await page.getByLabel('Dimension').selectOption(kind);
  await page.getByLabel('Type de jeu').fill('Plateforme');
  await page.getByLabel('Graphisme').fill('PSX');
  await page.getByLabel('Description').fill('Un essai.');
  await click('Créer dans…');
  await see('← Projets');
  // La fiche est confiée au développeur, dans son onglet affiché d'emblée.
  await see(/Rédige le AGENTS\.md et le wiki du jeu/);
  await see(/Graphisme : PSX/);
  await click('Fermer 📝 AGENTS.md');
  await page.getByRole('button', { name: /^📝 AGENTS\.md/ }).waitFor({ state: 'detached' });
}

beforeAll(async () => {
  writeFileSync(path.join(sources, 'triangle.gltf'), triangle());
  writeFileSync(path.join(sources, 'anime.gltf'), animatedTriangle());
  writeFileSync(path.join(sources, 'rig.gltf'), riggedTriangle());
  mkdirSync(path.join(library, 'icones'));
  writeFileSync(path.join(library, 'icones/etoile.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="gold"/></svg>');
  const env = { ...(process.env as Record<string, string>), ...(await fake.start()), GAME_MAKER_DATA: temp('gm-app-') };
  app = await _electron.launch({
    // Profil jetable : le test ne doit pas toucher à celui de l'utilisateur.
    args: ['.', `--user-data-dir=${temp('gm-profile-')}`, '--ozone-platform=headless', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    env,
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1500, height: 900 });
  // La confirmation native ne peut pas s'ouvrir sans écran : le test répond « oui ».
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => { window.confirm = () => true; });
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
});

afterEach(async (context) => {
  if (context.task.result?.state !== 'fail') return;
  // Le texte d'abord : la capture elle-même peut échouer.
  console.log((await page.locator('body').innerText()).slice(-3000), problems);
  await shot('echec');
});

afterAll(async () => {
  await app?.close();
  fake.stop();
});

const PLAN = '## Plan\n\n| Rôle | Tâche |\n|---|---|\n| developer | écrire hello.gd |';

describe('application', () => {
  it('co-écrit les spécifications d’un jeu avant de créer son projet', async () => {
    const turns: Block[][] = [
      [{ type: 'tool_use', name: 'mcp__studio__ask_questions', input: { questions: [{ question: 'Quel genre ?', options: ['Puzzle', 'Horreur'] }, { question: 'Quelle palette ?', options: ['Froide', 'Chaude'] }] } }],
      [{ type: 'text', text: 'À vous.' }],
      [{ type: 'text', text: 'Décidé : un puzzle.' }, { type: 'tool_use', name: 'mcp__studio__ask_questions', input: { questions: [{ question: 'Quelle caméra ?', options: ['De côté', 'De dessus'] }] } }],
      [{ type: 'text', text: 'À vous.' }],
      [{ type: 'tool_use', name: 'mcp__studio__propose_plan', input: { plan: '# Jardin\n\nUn puzzle vu de côté.' } }],
      [{ type: 'text', text: 'Voilà.' }],
    ];
    fake.script = (actor) => (actor === 'director' && turns.shift()) || [{ type: 'text', text: 'fin' }];
    const start = page.getByRole('button', { name: 'Co-écrire les spécifications…' });
    await page.getByLabel('Nom du jeu').fill('Jardin');
    expect(await start.isDisabled()).toBe(true);
    await page.getByLabel('Description').fill('Un jardin hanté.');
    await start.click();
    const dialog = page.getByRole('dialog', { name: 'Co-écriture des spécifications' });
    const image = path.join(sources, 'décor.png');
    writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    await dialog.locator('input[type=file]').setInputFiles(image);
    await dialog.getByAltText('decor.png').waitFor();
    await shot('0-specs-depart');

    await dialog.getByRole('button', { name: 'Commencer' }).click();
    await dialog.getByLabel('Puzzle').check();
    await shot('0-specs-questions');
    // La discussion se retrouve après un rechargement de la page.
    await page.reload();
    await page.evaluate(() => { window.confirm = () => true; });
    await dialog.getByLabel('Puzzle').check();
    await dialog.getByRole('button', { name: 'Répondre et continuer' }).click();
    await dialog.getByLabel('De côté').check();
    await dialog.getByRole('button', { name: 'Stop : rédiger les spécifications' }).click();
    await dialog.getByText('Un puzzle vu de côté.').waitFor();
    await shot('0-specs-proposition');

    await dialog.getByRole('button', { name: 'Modifier le texte' }).click();
    await dialog.getByLabel('Plan proposé').fill('# Jardin\n\nMa version.');
    await answer([parent]);
    await dialog.getByRole('button', { name: 'Créer avec ma version dans…' }).click();
    await see('← Projets');
    await see(/à partir de ses spécifications/);
    expect(readFileSync(path.join(parent, 'jardin/docs/GDD.md'), 'utf8')).toBe('# Jardin\n\nMa version.\n');
    expect(existsSync(path.join(parent, 'jardin/assets/source/references/decor.png'))).toBe(true);
    await click('← Projets');
  });

  it('crée un projet et enregistre un fichier modifié', async () => {
    await create('Cristaux', '3d');
    await click('▸ scenes');
    await click('▸ scripts');
    await click('main.gd');
    await page.locator('.view-lines').getByText('_ready').waitFor();
    await page.locator('.view-lines').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('# écrit à la main');
    await click('Enregistrer');
    await expect.poll(() => readFileSync(path.join(parent, 'cristaux/scripts/main.gd'), 'utf8')).toContain('# écrit à la main');
    await shot('1-editeur');
  });

  it('questionne, propose un plan à modifier, puis l’exécute et permet d’annuler', async () => {
    const hello = path.join(parent, 'cristaux/scripts/hello.gd');
    const turns: Record<string, Block[]> = {
      director: [
        { type: 'tool_use', name: 'mcp__studio__ask_questions', input: { questions: [{ question: 'Quelle langue ?', options: ['Français', 'Anglais'] }] } },
        { type: 'text', text: 'J’attends vos réponses.' },
        { type: 'tool_use', name: 'mcp__studio__propose_plan', input: { plan: PLAN } },
        { type: 'text', text: 'Voici le plan.' },
        { type: 'tool_use', name: 'Agent', input: { description: 'code', prompt: 'Écris hello.gd', subagent_type: 'developer' } },
        { type: 'text', text: 'Le script hello est prêt.' },
      ],
      developer: [
        { type: 'tool_use', name: 'Write', input: { file_path: hello, content: 'extends Node\n' } },
        { type: 'text', text: 'hello.gd écrit.' },
      ],
    };
    fake.script = (actor) => [turns[actor]?.shift() ?? { type: 'text', text: 'fin' }];

    await page.getByLabel('Votre demande').fill('Ajoute un script hello');
    await click('Envoyer');
    await page.getByRole('radio', { name: 'Français' }).check();
    await shot('2a-questions');
    await click('Envoyer les réponses');

    // Le plan s'affiche mis en forme : le tableau Markdown est un vrai tableau.
    const card = page.locator('.card-plan');
    await card.getByRole('table').waitFor({ timeout: 60_000 });
    expect(await card.getByRole('columnheader').allInnerTexts()).toEqual(['Rôle', 'Tâche']);
    expect(await card.getByRole('cell').allInnerTexts()).toEqual(['developer', 'écrire hello.gd']);
    await shot('2b-plan');
    expect(existsSync(hello)).toBe(false);
    await click('Modifier le texte');
    expect(await page.getByLabel('Plan proposé').inputValue()).toBe(PLAN);
    await page.getByLabel('Plan proposé').fill(`${PLAN}\n\nEn français.`);
    // La fenêtre elle-même ne doit jamais défiler : seuls ses panneaux le font.
    expect(await page.evaluate(() => {
      const root = document.documentElement;
      return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight];
    })).toEqual([0, 0]);
    await click('Valider ma version et lancer');

    await see('Le script hello est prêt.');
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'hello.gd' }).waitFor();
    expect(readFileSync(path.join(parent, 'cristaux/docs/PLAN.md'), 'utf8')).toContain('En français.');
    await page.locator('.card-plan').waitFor({ state: 'detached' });
    await shot('2-equipe');
    await click('Git');
    await click('Annuler la dernière demande');
    await expect.poll(() => existsSync(hello)).toBe(false);
    await click('Fichiers');
  });

  it('redimensionne la console, mémorise les dossiers et ouvre le dossier du projet', async () => {
    const height = () => page.locator('.workspace > footer').evaluate((el) => el.getBoundingClientRect().height);
    const handle = page.getByRole('separator', { name: 'Hauteur de la console' });
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + box.height / 2 - 100, { steps: 5 });
    await page.mouse.up();
    expect(await height()).toBe(270);
    await handle.press('ArrowUp');
    expect(await height()).toBe(290);

    await click('▾ scripts');
    await click('▸ assets');
    await click('← Projets');
    await click(/Cristaux/);
    await see('← Projets');
    expect(await height()).toBe(290);
    // L'inverse remet l'arbre et la console comme les tests suivants les attendent.
    await click('▸ scripts');
    await click('▾ assets');
    await handle.dblclick();
    expect(await height()).toBe(170);

    await app.evaluate(({ shell }) => {
      shell.openPath = async (dir) => { (globalThis as { openedDir?: string }).openedDir = dir; return ''; };
    });
    await page.getByRole('button', { name: 'Ouvrir ▾' }).click();
    await page.getByRole('menuitem', { name: 'Le dossier du projet' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as { openedDir?: string }).openedDir)).toBe(path.join(parent, 'cristaux'));
  });

  it('affiche les fichiers masqués à la demande', async () => {
    const hidden = page.getByRole('button', { name: '▸ .gamemaker' });
    const box = page.getByLabel('Afficher les fichiers masqués');
    expect(await hidden.count()).toBe(0);
    await box.check();
    await hidden.waitFor();
    await box.uncheck();
    await hidden.waitFor({ state: 'detached' });
  });

  it('redimensionne les colonnes latérales et s’en souvient', async () => {
    const width = (selector: string) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().width);
    const drag = async (name: string, dx: number) => {
      const box = (await page.getByRole('separator', { name }).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 100);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + dx, box.y + 100, { steps: 5 });
      await page.mouse.up();
    };
    await drag('Largeur de la colonne de gauche', 100);
    await drag('Largeur de la colonne de droite', -200);
    expect(await width('.workspace > aside')).toBe(360);
    expect(await width('.workspace > .chat')).toBe(580);
    await shot('2c-colonnes');

    // Bornes, clavier, et retour à la taille d'origine.
    await drag('Largeur de la colonne de gauche', -900);
    expect(await width('.workspace > aside')).toBe(180);
    await page.getByRole('separator', { name: 'Largeur de la colonne de gauche' }).press('ArrowRight');
    expect(await width('.workspace > aside')).toBe(200);
    await page.getByRole('separator', { name: 'Largeur de la colonne de gauche' }).dblclick();
    expect(await width('.workspace > aside')).toBe(260);

    await click('← Projets');
    await click(/Cristaux/);
    await see('← Projets');
    expect(await width('.workspace > .chat')).toBe(580);
  });

  it('montre l’aperçu d’une scène avec l’arbre de ses nœuds', async () => {
    await click('main.tscn');
    await page.locator('.view-lines').getByText('gd_scene').waitFor();
    expect(await page.locator('.scene').count()).toBe(0);
    await page.getByRole('button', { name: 'Ouvrir la scène dans Godot' }).waitFor();
    await click('Aperçu');
    await page.locator('.scene canvas').waitFor();
    await page.locator('.scene .model p').waitFor({ state: 'detached', timeout: 30_000 });
    const nodes = page.getByRole('list', { name: 'Nœuds de la scène' });
    for (const text of ['Main', 'Node3D', 'Camera3D', 'DirectionalLight3D', 'MeshInstance3D']) await nodes.getByText(text).first().waitFor();
    await shot('1b-apercu-scene');
    await click('Éditeur');
    await page.locator('.view-lines').getByText('gd_scene').waitFor();
    await click('main.gd');
    await page.locator('.view-lines').getByText('_ready').waitFor();
  });

  it('vérifie le projet avec Godot', async () => {
    await click('Vérifier');
    await see('Vérification : aucune erreur.');
  });

  it('importe un modèle et l’affiche en 3D', async () => {
    await answer([path.join(sources, 'triangle.gltf')]);
    await click('Importer des assets…');
    await page.locator('.model canvas').waitFor();
    await page.locator('.model p').waitFor({ state: 'detached', timeout: 30_000 });
    await expect.poll(redPixels, { timeout: 15_000 }).toBeGreaterThan(1000);
    await shot('3-modele');
    expect(await page.getByLabel('Animation').count()).toBe(0);
    expect(await page.getByLabel('Squelette').count()).toBe(0);
  });

  it('laisse choisir l’animation d’un modèle', async () => {
    await answer([path.join(sources, 'anime.gltf')]);
    await click('Importer des assets…');
    const choice = page.getByLabel('Animation');
    await choice.waitFor({ timeout: 30_000 });
    expect(await choice.locator('option').allTextContents()).toEqual(['Pas d’animation', 'Repos', 'Fuite']);
    await expect.poll(() => choice.inputValue()).toBe('0');
    await expect.poll(redPixels, { timeout: 15_000 }).toBeGreaterThan(1000);
    await choice.selectOption('1');
    await expect.poll(redPixels, { timeout: 15_000 }).toBeLessThan(100);
    // Sans animation, le modèle revient à sa pose d'origine.
    await choice.selectOption('-1');
    await expect.poll(redPixels, { timeout: 15_000 }).toBeGreaterThan(1000);
    await choice.selectOption('0');
    await expect.poll(redPixels, { timeout: 15_000 }).toBeGreaterThan(1000);
    await shot('3a-animation');
  });

  it('affiche le squelette d’un modèle riggé, à la demande', async () => {
    await answer([path.join(sources, 'rig.gltf')]);
    await click('Importer des assets…');
    const bones = page.getByLabel('Squelette');
    await bones.waitFor({ timeout: 30_000 });
    expect(await bones.isChecked()).toBe(true);
    await expect.poll(redPixels, { timeout: 15_000 }).toBeGreaterThan(1000);
    await shot('3c-squelette');
    await bones.uncheck();
    expect(await bones.isChecked()).toBe(false);
  });

  it('affiche un FBX externe avec sa texture', async () => {
    await answer([await texturedFbx()]);
    await click('Importer des assets…');
    await see(/caisse\.fbx/);
    await page.locator('.model p').waitFor({ state: 'detached', timeout: 30_000 });
    await expect.poll(redPixels, { timeout: 15_000 }).toBeGreaterThan(1000);
    await shot('3b-fbx');
  });

  it('retrouve la texture d’un FBX qui n’en donne que le nom, sinon le signale', async () => {
    await answer([await texturedFbx('tonneau', 'STRIP')]);
    await click('Importer des assets…');
    await see(/tonneau\.fbx/);
    await page.locator('.model p').waitFor({ state: 'detached', timeout: 30_000 });
    await expect.poll(redPixels, { timeout: 15_000 }).toBeGreaterThan(1000);
    // Le même sans sa texture : l'absence est dite, et l'erreur réseau attendue est écartée.
    const alone = await texturedFbx('bidon', 'STRIP');
    rmSync(path.join(path.dirname(alone), 'textures'), { recursive: true });
    const before = problems.length;
    await answer([alone]);
    await click('Importer des assets…');
    await see('Texture introuvable : peau.png');
    problems.splice(before);
  });

  it('montre les captures faites par les agents', async () => {
    const turns: Block[] = [
      { type: 'tool_use', name: 'mcp__studio__blender_preview', input: { model: 'assets/external/caisse/caisse.fbx' } },
      { type: 'text', text: 'Le modèle est correct.' },
    ];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
    // Ferme l'aperçu 3D : redessiné sans GPU pendant le rendu Blender, il fige les captures du test.
    await click('main.gd');
    await page.getByLabel('Parler à').selectOption('artist');
    await page.getByLabel('Votre demande').fill('Vérifie la caisse');
    await click('Envoyer');
    // La miniature apparaît dans le chat pendant le travail, puis dans l'onglet.
    const thumbnail = page.locator('.chat .thumbnail img');
    await thumbnail.waitFor({ timeout: 60_000 });
    await expect.poll(() => thumbnail.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(512);
    await see('Le modèle est correct.');
    await click('Captures');
    await page.locator('.captures .thumbnail').click();
    await expect.poll(() => page.locator('.media.capture img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(512);
    await shot('3c-captures');
    // Les onglets tiennent sur une ligne à la largeur d'origine.
    expect(await page.locator('.tabs button').evaluateAll((tabs) => new Set(tabs.map((t) => t.getBoundingClientRect().top)).size)).toBe(1);
    await click('Git');
    await page.locator('.history .commit', { hasText: 'Création du projet' }).click();
    await page.locator('.commit-view .added').first().waitFor();
    await shot('3e-git');
    await expect.poll(() => page.getByLabel('Branche').inputValue()).toBe('main');
    await click('Fichiers');
    await page.getByLabel('Parler à').selectOption('director');
  });

  it('demande à un agent de modifier l’asset affiché', async () => {
    fake.script = () => [{ type: 'text', text: 'Poignée ajoutée.' }];
    await click('▸ assets');
    await click('▸ external');
    await click('▸ caisse');
    await click('caisse.fbx');
    const agent = page.getByLabel('Agent', { exact: true });
    expect(await agent.inputValue()).toBe('artist');
    await page.getByLabel('Demande sur ce fichier').fill('Ajoute une poignée');
    await shot('3d-demande');
    await click('Demander');
    await see('Poignée ajoutée.');
    expect(await page.getByLabel('Parler à').inputValue()).toBe('artist');
    expect(await page.locator('.chat .msg.user').last().innerText()).toMatch(/Ajoute une poignée\s+Fichier concerné : assets\/external\/caisse\/caisse\.fbx/);
    expect(await page.getByLabel('Demande sur ce fichier').inputValue()).toBe('');
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await page.getByLabel('Parler à').selectOption('director');
  });

  it('fait créer un nouvel asset par l’agent qui convient', async () => {
    fake.script = () => [{ type: 'text', text: 'Étincelle prête.' }];
    await click('Nouvel asset…');
    await page.getByLabel('Type d’asset').selectOption('particle');
    await page.getByLabel('Nom de l’asset').fill('Étincelle dorée');
    await page.getByLabel('Dossier', { exact: true }).fill('scripts');
    await see('Le dossier doit être assets/textures');
    await page.getByLabel('Dossier', { exact: true }).fill('assets/textures/fx');
    await page.getByLabel('Description').fill('Un halo jaune');
    await shot('3g-nouvel-asset');
    await click('Créer');
    await see('Étincelle prête.');
    expect(await page.getByLabel('Parler à').inputValue()).toBe('artist');
    expect(await page.locator('.chat .msg.user').last().innerText()).toMatch(/assets\/textures\/fx\/etincelle_doree\.png\s+Un halo jaune/);
    expect(await page.locator('.dialog').count()).toBe(0);
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await page.getByLabel('Parler à').selectOption('director');
  });

  it('choisit le fournisseur et le modèle d’un agent dans l’onglet Modèles des Réglages', async () => {
    // La barre du projet reste sur une ligne : les écrans de modèles sont des onglets des Réglages.
    const header = page.locator('.workspace > header');
    expect(await header.getByRole('button', { name: /^(Modèles|Workflow graphique)$/ }).count()).toBe(0);
    expect(await header.locator('button').evaluateAll((buttons) => new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top))).size)).toBe(1);
    await openSettings('Modèles');
    await see('PyTorch / ComfyUI');
    await see('Qwen pour Claude Code');
    await page.getByLabel('Fournisseur : Testeur').selectOption('anthropic');
    await page.getByLabel('Modèle : Testeur').selectOption('claude-haiku-5-5');
    await shot('5a-modeles');
    await saveSettings();
    await openSettings('Modèles');
    await expect.poll(() => page.getByLabel('Modèle : Testeur').inputValue()).toBe('claude-haiku-5-5');
    await page.getByRole('button', { name: 'Télécharger', exact: true }).click();
    await see('Génération multimodale (ComfyUI)');
    await click('Annuler');
  });

  it('ajoute un agent personnalisé, à qui l’on peut parler', async () => {
    await openSettings('Agents');
    await click('+ Nouvel agent');
    const agent = page.locator('.custom-agent').last();
    await agent.getByLabel('Titre', { exact: true }).fill('Narrateur');
    expect(await agent.getByLabel(/^Identifiant/).inputValue()).toBe('narrateur');
    await agent.getByLabel(/^Description/).fill('Écrit l’histoire et les dialogues.');
    await agent.getByLabel('Rôle et consignes').fill('Écris l’histoire dans docs/story/.');
    await agent.getByRole('checkbox', { name: 'library_search' }).check();
    await agent.getByLabel(/^Zones réservées/).fill('docs/story/');
    await agent.getByLabel('Fournisseur : Narrateur').selectOption('anthropic');
    await shot('5b-agent-personnalise');
    await saveSettings();
    await expect.poll(() => page.getByLabel('Parler à').locator('option[value="narrateur"]').count()).toBe(1);
    await openSettings('Modèles');
    await page.getByLabel('Modèle : Narrateur').waitFor();
    await click('Annuler');
  });

  it('génère un modèle 3D par le workflow graphique et suit ses étapes', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const comfy = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        const url = new URL(request.url!, 'http://comfy');
        const send = (value: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
        if (url.pathname === '/system_stats') return send({ devices: [{ name: 'GPU simulé', vram_total: 8 * 2 ** 30 }] });
        if (url.pathname === '/object_info') {
          return send(Object.fromEntries(['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'].map((name) => [name, { input: {} }])));
        }
        if (url.pathname.startsWith('/models/')) return send(url.pathname.endsWith('checkpoints') ? ['flux1-schnell-fp8.safetensors'] : []);
        if (url.pathname === '/prompt') return send({ prompt_id: 'p1' });
        if (url.pathname === '/history/p1') {
          return send({ p1: { outputs: { 7: { images: [{ filename: 'i.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success', completed: true } } });
        }
        if (url.pathname === '/view') return void response.end(png);
        response.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => comfy.listen(0, '127.0.0.1', resolve));
    try {
      await openSettings('Workflow graphique');
      await see('Désactivé : le Graphiste crée les modèles 3D avec Blender uniquement');
      await page.getByRole('switch').check();
      await page.getByLabel('Adresse du serveur ComfyUI').fill(`http://127.0.0.1:${(comfy.address() as AddressInfo).port}`);
      await click('Enregistrer et vérifier');
      await see('GPU simulé');
      await shot('5b-workflow-graphique');
      await saveSettings();

      const turns: Block[] = [
        { type: 'tool_use', name: 'mcp__studio__text_to_image', input: { prompt: 'a green slime', output: 'assets/source/images/slime.png' } },
        { type: 'text', text: 'Image du slime prête.' },
      ];
      fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
      await click('Nouvel asset…');
      await page.getByLabel('Type d’asset').selectOption('model');
      await expect.poll(() => page.getByLabel('Générative (workflow graphique)').isChecked()).toBe(true);
      await page.getByLabel('Nom de l’asset').fill('Slime');
      await page.getByLabel('Prompt textuel').fill('Un slime vert translucide');
      await see('Image-to-3D');
      await see('Graphiste créera assets/models/slime.glb');
      await shot('5c-nouvel-asset-generatif');
      await click('Créer');
      await see('Génération en cours');
      await see('Image du slime prête.');
      await expect.poll(() => page.locator('.generation .step.done').allInnerTexts()).toEqual(expect.arrayContaining([expect.stringContaining('Text-to-Image')]));
      expect(fake.offered.get('artist')).toEqual(expect.arrayContaining(['mcp__studio__text_to_image']));
      expect(readFileSync(path.join(parent, 'cristaux/assets/source/images/slime.png'))).toEqual(png);
      expect(await page.locator('.chat .msg.user').last().innerText()).toMatch(/psx_process vers assets\/models\/slime\.glb/);
      await page.getByText(/travaille…/).waitFor({ state: 'detached' });
      await close();

      // Désactivé, le dialogue revient au script Blender seul.
      await openSettings('Workflow graphique');
      await page.getByRole('switch').uncheck();
      await saveSettings();
      await click('Nouvel asset…');
      await page.getByLabel('Type d’asset').selectOption('model');
      expect(await page.getByLabel('Générative (workflow graphique)').count()).toBe(0);
      await close();
      await page.getByLabel('Parler à').selectOption('director');
    } finally {
      comfy.close();
    }
  });

  it('challenge une idée, la retient et l’inscrit dans les tâches', async () => {
    const turns: Block[] = [
      { type: 'tool_use', name: 'mcp__studio__ask_questions', input: { questions: [{ question: 'Pour quel joueur ?', options: ['Débutant', 'Expert'] }] } },
      { type: 'text', text: 'Bonne idée, mais coûteuse.' },
      { type: 'tool_use', name: 'mcp__studio__propose_plan', input: { plan: 'Retenir.\n\n## Tâches\n- developer : double saut' } },
      { type: 'text', text: 'Voici le plan.' },
    ];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];
    const column = (name: string) => page.getByRole('region', { name, exact: true });

    await click('Boîte à idées');
    await click('Créer nouvelle idée');
    await page.getByLabel('Titre de l’idée').fill('Double saut');
    await page.getByLabel('Description de l’idée').fill('Sauter une seconde fois en l’air');
    await shot('3i-nouvelle-idee');
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await column('Nouvelles').getByText('Double saut', { exact: true }).waitFor();
    await shot('3i-idees');
    await page.getByRole('button', { name: 'Challenger', exact: true }).click();

    await see('Bonne idée, mais coûteuse.');
    await page.getByRole('radio', { name: 'Débutant' }).check();
    await click('Envoyer les réponses');
    await page.getByRole('button', { name: 'Retenir l’idée' }).waitFor({ timeout: 60_000 });
    await shot('3j-idee-plan');
    expect(await page.getByRole('button', { name: 'Valider et lancer' }).count()).toBe(0);
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await click('Retenir l’idée');

    await click('Boîte à idées');
    await column('Retenues').getByText('Double saut', { exact: true }).waitFor();
    await shot('3k-idee-retenue');
    await click('Ajouter aux tâches');
    await column('En tâches').getByText('Double saut', { exact: true }).waitFor();
    expect(readFileSync(path.join(parent, 'cristaux/docs/TASKS.md'), 'utf8')).toContain('- [ ] developer : double saut');
    await page.getByRole('button', { name: 'Fermer', exact: true }).click();
    expect(await page.locator('.dialog').count()).toBe(0);
    await page.getByRole('button', { name: 'Principal', exact: true }).click();
  });

  it('suit un bug du signalement à sa résolution', async () => {
    // La saisie en jeu est couverte par bugs.test.ts : ici, le bug est déjà signalé.
    writeFileSync(path.join(parent, 'cristaux/.gamemaker/bugs.json'), JSON.stringify([{
      id: 'b1', title: 'Saut bloqué', description: 'Au mur.', status: 'new', source: 'player',
      meta: { mode: 'bureau' }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }]));
    await page.evaluate(() => (window as unknown as { gm: { saveBug(draft: object): Promise<unknown> } }).gm
      .saveBug({ id: 'b1', title: 'Saut bloqué', description: 'Au mur.' }));
    fake.script = () => [{ type: 'text', text: 'Saut corrigé.' }];
    const column = (name: string) => page.getByRole('region', { name, exact: true });

    await click(/^Bugs/);
    await column('Nouveaux').getByText('Saut bloqué', { exact: true }).waitFor();
    await shot('3l-bugs');
    await click('Corriger');
    await see('Saut corrigé.');
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await click(/^Bugs/);
    await column('À vérifier').getByText('Saut bloqué', { exact: true }).waitFor();
    await click('Résolu');
    await column('Résolus').getByText('Saut bloqué', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Fermer', exact: true }).click();
    await page.getByRole('button', { name: 'Principal', exact: true }).click();
  });

  it('fait créer par le développeur un preset d’export manquant', async () => {
    fake.script = () => [{ type: 'text', text: 'Preset créé.' }];
    await click('Build');
    await see('Aucun preset pour Linux');
    await page.getByLabel('Plateforme').selectOption('Web');
    await page.getByLabel('Précisions pour le preset').fill('Nom : Cristaux Web');
    await shot('3h-build');
    await click('Créer le preset avec l’agent');
    await see('Preset créé.');
    expect(await page.getByLabel('Parler à').inputValue()).toBe('developer');
    expect(await page.locator('.chat .msg.user').last().innerText()).toMatch(/platform="Web"[\s\S]*Cristaux Web/);
    expect(await page.locator('.dialog').count()).toBe(0);
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await page.getByLabel('Parler à').selectOption('director');
  });

  it('enregistre puis confie à un agent le fichier de l’éditeur', async () => {
    fake.script = () => [{ type: 'text', text: 'Fonction commentée.' }];
    await click('main.gd');
    expect(await page.getByLabel('Agent', { exact: true }).inputValue()).toBe('developer');
    await page.locator('.view-lines').getByText('_ready').waitFor();
    await page.locator('.view-lines').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n# pas encore enregistré');
    await page.getByLabel('Demande sur ce fichier').fill('Commente _ready');
    await shot('3f-editeur-demande');
    await click('Demander');
    await see('Fonction commentée.');
    expect(readFileSync(path.join(parent, 'cristaux/scripts/main.gd'), 'utf8')).toContain('# pas encore enregistré');
    expect(await page.locator('.chat .msg.user').last().innerText()).toMatch(/Fichier concerné : scripts\/main\.gd/);
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    // Referme l'éditeur : son bouton « Enregistrer » gênerait la suite.
    await click('caisse.fbx');
    await page.getByLabel('Parler à').selectOption('director');
  });

  it('complète les références « @ » du chat', async () => {
    const field = page.getByLabel('Votre demande');
    const list = page.getByRole('listbox');
    await field.pressSequentially('Regarde @cais');
    await list.waitFor();
    await shot('3e-mentions');
    await field.press('Escape');
    await list.waitFor({ state: 'detached' });
    await field.pressSequentially('se.fb');
    await field.press('Enter');
    expect(await field.inputValue()).toBe('Regarde @assets/external/caisse/caisse.fbx ');
    await list.waitFor({ state: 'detached' });
    await field.pressSequentially('et @main.g');
    await page.getByRole('option', { name: 'scripts/main.gd' }).click();
    expect(await field.inputValue()).toBe('Regarde @assets/external/caisse/caisse.fbx et @scripts/main.gd ');
    await field.fill('');
  });

  it('puise dans la bibliothèque partagée', async () => {
    await click('Réglages');
    await page.getByLabel('Bibliothèque d’assets partagée').fill(library);
    await click('Enregistrer');
    await click('Bibliothèque');
    await click('▸ icones');
    await click('etoile.svg');
    await expect.poll(() => page.locator('.media img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(64);
    const width = () => page.locator('.media img').evaluate((img) => img.clientWidth);
    const fitted = await width();
    await page.getByLabel('Zoom').fill('800');
    await expect.poll(width).toBe(fitted * 8);
    // Plus grande que la fenêtre, l'image défile depuis son bord gauche.
    expect(await page.locator('.media').evaluate((media) => {
      media.scrollLeft = 0;
      return media.querySelector('img')!.getBoundingClientRect().left >= media.getBoundingClientRect().left;
    })).toBe(true);
    await page.getByLabel('Zoom').fill('100');
    await expect.poll(width).toBe(fitted);
    await click('Ajouter');
    await expect.poll(() => existsSync(path.join(parent, 'cristaux/assets/library/icones/etoile.svg'))).toBe(true);
    await shot('4-bibliotheque');
  });

  it('mène une seconde conversation dans son onglet', async () => {
    fake.script = () => [{ type: 'text', text: 'Réponse du second onglet.' }];
    await click('+ Nouveau chat');
    await see(/Décrivez ce que vous voulez/);
    await page.getByLabel('Parler à').selectOption('developer');
    await page.getByLabel('Votre demande').fill('Seconde tâche');
    await click('Envoyer');
    await see('Réponse du second onglet.');
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await shot('4b-onglets');
    const tabs = page.getByRole('navigation', { name: 'Conversations' });
    await tabs.getByRole('button', { name: 'Principal' }).click();
    await page.getByText('Réponse du second onglet.').waitFor({ state: 'detached' });
    await tabs.getByRole('button', { name: 'Seconde tâche', exact: true }).click();
    await see('Réponse du second onglet.');
    await tabs.getByRole('button', { name: 'Seconde tâche', exact: true }).dblclick();
    await page.getByLabel('Nom de l’onglet').fill('Ennemis');
    await page.getByLabel('Nom de l’onglet').press('Enter');
    await tabs.getByRole('button', { name: 'Ennemis', exact: true }).dblclick();
    await page.getByLabel('Nom de l’onglet').fill('abandonné');
    await page.getByLabel('Nom de l’onglet').press('Escape');
    await click('Fermer Ennemis');
    await tabs.getByRole('button', { name: 'Ennemis', exact: true }).waitFor({ state: 'detached' });
  });

  it('retouche un asset dans le studio, compare et restaure sa version', async () => {
    const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="${color}"/></svg>`;
    const file = path.join(parent, 'cristaux/assets/sprites/gemme.svg');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, svg('red'));
    await page.evaluate((content) => window.gm.writeFile('assets/sprites/gemme.svg', content), svg('red'));
    const turns: Block[] = [{ type: 'tool_use', name: 'Write', input: { file_path: file, content: svg('blue') } }, { type: 'text', text: 'Gemme en bleu.' }];
    fake.script = () => [turns.shift() ?? { type: 'text', text: 'fin' }];

    await click('🎨 Studio');
    await page.getByRole('button', { name: 'gemme.svg' }).click();
    await page.getByLabel('Retouche demandée').fill('En bleu');
    await click('Demander');
    await expect.poll(() => readFileSync(file, 'utf8'), { timeout: 90_000 }).toContain('blue');
    await page.getByRole('navigation', { name: 'Conversations' }).getByRole('button', { name: '🎨 gemme.svg' }).waitFor();
    expect(await page.getByLabel('Parler à').inputValue()).toBe('artist');
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });

    const older = page.locator('.versions li').nth(1).locator('.version');
    await older.waitFor();
    await older.click();
    await page.locator('.asset-compare .asset-view').nth(1).waitFor();
    await shot('5-studio');
    await click('Restaurer');
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('red');
    await expect.poll(() => page.locator('.versions li').count()).toBe(3);

    // Un SVG ne passe pas par ComfyUI : les variantes sont demandées au Graphiste.
    const variants = path.join(parent, 'cristaux/assets/source/variants/gemme');
    const proposals: Block[] = [
      { type: 'tool_use', name: 'Write', input: { file_path: path.join(variants, 'v1.svg'), content: svg('green') } },
      { type: 'tool_use', name: 'Write', input: { file_path: path.join(variants, 'v2.svg'), content: svg('gold') } },
      { type: 'text', text: 'Deux variantes.' },
    ];
    fake.script = () => [proposals.shift() ?? { type: 'text', text: 'fin' }];
    await click('Variantes');
    await page.getByLabel('Description des variantes').fill('Autres couleurs');
    await page.getByLabel('Nombre').selectOption('2');
    await click('Variantes par Graphiste');
    await see('Deux variantes.');
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await expect.poll(() => page.locator('.variant-grid li').count()).toBe(2);
    await shot('5b-variantes');
    await page.locator('.variant-grid li').nth(1).getByRole('button', { name: 'Garder' }).click();
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('gold');
    await expect.poll(() => existsSync(variants)).toBe(false);

    // Retouche à la main : un point au crayon, puis Enregistrer.
    const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await page.evaluate((data) => window.gm.writeAsset('assets/sprites/pion.png', data), dot);
    await page.getByRole('button', { name: 'pion.png' }).click();
    await click('Éditer');
    await page.getByLabel('Couleur', { exact: true }).fill('#ff00ff');
    await page.getByLabel('Image à éditer').click();
    await shot('5c-editeur-pixels');
    await click('Enregistrer');
    const pion = path.join(parent, 'cristaux/assets/sprites/pion.png');
    await expect.poll(() => readFileSync(pion).toString('base64')).not.toBe(dot);
    expect(readFileSync(pion).subarray(1, 4).toString()).toBe('PNG');

    // Un son : normalisé puis enregistré en WAV.
    const quiet = Float32Array.from({ length: 4000 }, (_, index) => 0.1 * Math.sin(index / 5));
    const wav = Buffer.from(encodeWav({ sampleRate: 8000, channels: [quiet] }));
    await page.evaluate((data) => window.gm.writeAsset('assets/audio/bip.wav', data), wav.toString('base64'));
    await click(/^Sons/);
    await page.getByRole('button', { name: 'bip.wav' }).click();
    await click('Éditer');
    await page.getByLabel('Forme d’onde').waitFor();
    await see('0.50 s · mono · 8000 Hz');
    await click('Normaliser');
    await shot('5d-editeur-son');
    await click('Enregistrer');
    const bip = path.join(parent, 'cristaux/assets/audio/bip.wav');
    await expect.poll(() => readFileSync(bip).equals(wav)).toBe(false);
    expect(Math.max(...[...new Int16Array(readFileSync(bip).buffer.slice(44))].map(Math.abs))).toBeGreaterThan(30_000);

    // Style du projet : rappelé ensuite à l'agent.
    await click('Style');
    await page.getByLabel('Couleur à ajouter').fill('#123456');
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await page.getByLabel('Style pour les prompts (en anglais)').fill('pixel art, dark outline');
    await click('Enregistrer le style');
    const styleFile = path.join(parent, 'cristaux/assets/source/style.json');
    await expect.poll(() => existsSync(styleFile) && JSON.parse(readFileSync(styleFile, 'utf8')).palette).toEqual(['#123456']);

    // Planche : deux images assemblées, avec leur animation Godot.
    await page.evaluate((data) => window.gm.writeAsset('assets/sprites/pion2.png', data), dot);
    await click('Planche');
    await click('Assembler des images');
    await page.locator('.frame-picker').getByRole('button', { name: 'pion.png' }).click();
    await page.locator('.frame-picker').getByRole('button', { name: 'pion2.png' }).click();
    await page.getByLabel('Nom de la planche').fill('marche');
    await see('2 images de 1×1 → 2×1 px');
    await shot('5e-planche');
    await click('Créer la planche');
    await page.locator('.studio-form.sheet').waitFor({ state: 'detached' });
    expect(existsSync(path.join(parent, 'cristaux/assets/sprites/marche.png'))).toBe(true);
    expect(readFileSync(path.join(parent, 'cristaux/assets/sprites/marche.tres'), 'utf8')).toContain('region = Rect2(1, 0, 1, 1)');

    // Jeu d'assets, sans ComfyUI : le Graphiste propose les variantes de chaque asset.
    const essais = path.join(parent, 'cristaux/assets/source/variants');
    const set: Block[] = [
      ...['epee', 'bouclier'].flatMap((name) => [1, 2].map((index): Block => ({ type: 'tool_use', name: 'Write', input: { file_path: path.join(essais, name, `v${index}.png`), content: 'essai' } }))),
      { type: 'text', text: 'Jeu proposé.' },
    ];
    fake.script = () => [set.shift() ?? { type: 'text', text: 'fin' }];
    await click('Jeu d’assets');
    await page.getByLabel('Variantes par asset').selectOption('2');
    await page.getByLabel('Assets, un par ligne').fill('Épée\nBouclier');
    await click('Lancer les variantes');
    await see('Jeu proposé.');
    expect(await page.locator('.chat .msg.user').last().innerText()).toMatch(/Respecte le style du projet .*#123456/s);
    await page.getByText(/travaille…/).waitFor({ state: 'detached' });
    await expect.poll(() => page.locator('.set-rows .variant-grid li').count()).toBe(4);
    await shot('5f-jeu-assets');
    await page.locator('.set-rows > li').first().getByRole('button', { name: 'Garder v2.png' }).click();
    await expect.poll(() => existsSync(path.join(parent, 'cristaux/assets/sprites/epee.png'))).toBe(true);
    await click('← Quitter le studio');
    await page.getByRole('button', { name: 'Nouvel asset…' }).waitFor();
  });

  it('passe d’un projet à l’autre en gardant les conversations', async () => {
    await click('← Projets');
    await create('Plateforme', '2d');
    await see(/Décrivez ce que vous voulez/);
    await click('← Projets');
    await page.getByRole('button', { name: /Plateforme/ }).waitFor();
    await shot('5-accueil');
    await click(/Cristaux/);
    await see('Le script hello est prêt.');
    expect(problems).toEqual([]);
  });
});
