import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { closeSync, existsSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CaptureKind } from '../captures';
import { resolveInside } from '../paths';
import { Blender, formatStats, VIEWS, type ModelReport } from '../tools/blender';
import { deleteFiles } from '../tools/files';
import { Generator } from '../tools/generate';
import { IMAGE_TO_3D } from '../models/catalog';
import { MAX_TRIANGLES, MIN_TRIANGLES, TEXTURE_SIZES, type PipelineConfig } from '../models/pipeline';
import { Godot, type GodotSession, type PlayReport, type RunReport, type Step } from '../tools/godot';
import type { ToolPaths } from '../tools/locate';
import type { AssetLibrary } from '../library/library';

export interface Question {
  question: string;
  options: string[];
}

/** Reçoit les questions et le plan du chef de projet ; renvoie un refus éventuel. */
export interface Planning {
  ask(questions: Question[]): string | null;
  propose(plan: string): string | null;
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** Ce que l'agent principal dit de son travail, pour le message du commit. */
export interface Summary {
  title: string;
  body: string;
}

export interface StudioOptions {
  library?: AssetLibrary;
  planning?: Planning;
  /** Présent quand la demande modifie le projet. */
  summarize?: (summary: Summary) => void;
  /** Appelé pour chaque image produite, avant qu'elle ne soit écrasée par la suivante, avec l'outil qui l'a faite. */
  capture?: (source: string, kind: CaptureKind, label: string, tool: string) => void;
  /** Reçoit le nettoyage à faire à la fin de la demande (session Godot restée ouverte). */
  onDispose?: (dispose: () => Promise<void>) => void;
  /** Workflow graphique activé : ses outils (ComfyUI puis Blender) sont offerts. */
  pipeline?: PipelineConfig;
  /** Renvoie les images à l'agent (défaut) ; faux, il n'a que du texte (modèle local sans vision). */
  images?: boolean;
  /** Interrompt une génération ComfyUI en cours avec la demande. */
  signal?: AbortSignal;
}

/** Une session oubliée par l'agent s'arrête d'elle-même. */
const SESSION_IDLE_MS = 10 * 60_000;
const MAX_SHOTS = 8;
/** Grand côté des images montrées au modèle, sauf demande de pleine résolution. */
export const MAX_IMAGE_SIDE = 768;
/** Copies réduites, refaites à chaque réponse. */
const SMALL_DIR = '.godot/gamemaker/small';
const FULL = z.boolean().default(false).describe('pleine résolution (sinon 768 px de côté, moins coûteux)');

/** Grand côté d'un PNG, lu dans son en-tête ; undefined si ce n'est pas un PNG lisible. */
export function pngSide(file: string): number | undefined {
  try {
    const header = Buffer.alloc(24);
    const fd = openSync(file, 'r');
    try {
      readSync(fd, header, 0, 24, 0);
    } finally {
      closeSync(fd);
    }
    if (header.readUInt32BE(0) !== 0x89504e47) return undefined;
    return Math.max(header.readUInt32BE(16), header.readUInt32BE(20));
  } catch {
    return undefined;
  }
}

const value = z.union([z.string(), z.number(), z.boolean(), z.null()]);
// Descriptions courtes : ce schéma figure dans godot_play et godot_session_do, relus à chaque appel.
const nodeProperty = z.string().min(1).describe('« Noeud:propriete » relatif à la scène (« .:position », « Player:velocity:x ») ou absolu (« /root/Auto:score »)');

/** Étapes de `play.gd`. Le jeu est en pause entre les étapes : seuls wait et les entrées le font avancer. */
const STEP = z.union([
  z.object({ wait: z.number().int().min(1).max(3600).describe('images à 60 par seconde') }).strict(),
  z.object({ press: z.string().min(1).describe('action InputMap gardée enfoncée') }).strict(),
  z.object({ release: z.string().min(1) }).strict(),
  z.object({ key: z.string().min(1).describe('« Space », « A », « Left »…'), down: z.boolean().optional().describe('absent : appui bref') }).strict(),
  z.object({
    click: z.tuple([z.number(), z.number()]).describe('[x, y] en pixels'),
    button: z.number().int().min(1).max(9).optional().describe('1 gauche, 2 droit, 3 milieu'),
    down: z.boolean().optional(),
  }).strict(),
  z.object({ get: nodeProperty }).strict(),
  z.object({ set: nodeProperty, value: value.describe('texte Godot (« Vector2(3, 4) ») ou JSON') }).strict(),
  z.object({ call: z.string().min(1).describe('« Noeud:methode »'), args: z.array(value).max(10).default([]) }).strict(),
  z.object({ eval: z.string().min(1).describe('expression Godot sur la racine de la scène') }).strict(),
  z.object({ tree: z.string().default('.'), depth: z.number().int().min(0).max(10).default(3) }).strict(),
  z.object({ shot: z.string().min(1).describe('libellé de la capture') }).strict(),
]);
const STEPS = z.array(STEP).min(1).max(200)
  .refine((steps) => steps.filter((step) => 'shot' in step).length <= MAX_SHOTS, `${MAX_SHOTS} captures au plus`);

/**
 * Schéma montré au modèle : une ligne d'aide au lieu de l'union détaillée, deux fois plus légère dans chaque appel.
 * Les étapes sont ensuite validées par `STEPS`, dont les erreurs reviennent à l'agent.
 */
const STEPS_INPUT = z.array(z.record(z.string(), z.unknown())).min(1).max(200).describe(
  `Étapes : {wait:N} images à 60/s ; {press:"action"}, {release:"action"} (InputMap) ; {key:"Space", down?} ; {click:[x, y], button?, down?} ; `
  + `{get:"Noeud:prop"} ; {set:"Noeud:prop", value} (texte Godot « Vector2(3, 4) » ou JSON) ; {call:"Noeud:methode", args?} ; {eval:"expression"} ; `
  + `{tree:".", depth?} ; {shot:"libellé"} (${MAX_SHOTS} au plus). « Noeud:prop » : relatif à la scène (« .:position », « Player:velocity:x ») ou absolu (« /root/Auto:score »).`);

/** Étapes validées, ou la raison du refus, à renvoyer à l'agent. */
export function parseSteps(steps: unknown): { steps: Step[] } | { error: string } {
  const parsed = STEPS.safeParse(steps);
  if (parsed.success) return { steps: parsed.data as Step[] };
  const issues = parsed.error.issues.slice(0, 5).map((issue) => `- étape ${issue.path.map(String).join('.') || '?'} : ${issue.message}`);
  return { error: `Étapes invalides :\n${issues.join('\n')}` };
}
const SCENE = z.string().regex(/^(res:\/\/)?(?!.*\.\.)[\w\-./ ]+\.t?scn$/, 'attendu : une scène .tscn du projet').optional()
  .describe('Scène à lancer ; la scène principale par défaut');

// Godot (cache d'import, images à chemin fixe) et Blender ne servent qu'une demande à la fois.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}

/** Une erreur en entraîne souvent des dizaines d'autres : les premières suffisent. */
const MAX_ERRORS = 30;

export function studioServer(projectDir: string, paths: ToolPaths, { library, planning, summarize, capture, onDispose, pipeline, images = true, signal }: StudioOptions = {}) {
  const godot = new Godot(paths.godot, projectDir);
  const blender = new Blender(paths.blender, projectDir);

  const say = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });

  /**
   * Images à joindre à une réponse ; vide si le modèle ne sait pas les lire (les fichiers restent dans les captures).
   * Au-delà de `MAX_IMAGE_SIDE`, le modèle en reçoit une copie réduite, sauf si `full` : une capture 1280×720 pèse
   * environ 1 200 tokens, quatre fois moins réduite, et reste dans la conversation jusqu'à son résumé.
   */
  const pictures = async (files: string[], full = false): Promise<Content[]> => {
    if (!images || !files.length) return [];
    const sent = [...files];
    const large = full ? [] : files.map((file, index) => [file, index] as const).filter(([file]) => (pngSide(resolveInside(projectDir, file)) ?? 0) > MAX_IMAGE_SIDE);
    // Un dossier par réponse : des rôles en parallèle ne s'effacent pas leurs copies.
    const dir = `${SMALL_DIR}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      if (large.length) {
        const pairs = large.map(([file, index]) => [file, `${dir}/${index}-${path.basename(file)}`] as const);
        // Une réduction ratée n'empêche pas de voir l'image : elle part alors en entier.
        const shrunk = await godot.shrink(pairs, MAX_IMAGE_SIDE).catch(() => undefined);
        large.forEach(([, index], i) => {
          const small = pairs[i]![1];
          if (shrunk?.ok && exists(small)) sent[index] = small;
        });
      }
      return sent.map((file) => ({ type: 'image', data: readFileSync(resolveInside(projectDir, file)).toString('base64'), mimeType: 'image/png' }));
    } finally {
      if (large.length) rmSync(resolveInside(projectDir, dir), { recursive: true, force: true });
    }
  };
  const exists = (file: string) => existsSync(resolveInside(projectDir, file));
  // Une image restée d'un essai précédent ne doit pas passer pour le résultat du suivant.
  const forget = (file: string) => rmSync(resolveInside(projectDir, file), { force: true });

  interface Shot { tool: string; image?: string; kind: CaptureKind; label: string }
  const errorText = (errors: string[]) => {
    const rest = errors.length - MAX_ERRORS;
    return [...errors.slice(0, MAX_ERRORS), ...(rest > 0 ? [`… et ${rest} erreur(s) de plus.`] : [])].join('\n');
  };
  const report = async (result: RunReport, shots: Shot[] = [], header = '', full = false) => {
    const content: Content[] = [{
      type: 'text',
      text: header + (result.ok ? `OK\n${result.log.slice(-2000)}` : `${errorText(result.errors)}\n--- journal ---\n${result.log.slice(-3000)}`),
    }];
    // Même avec des erreurs de script, l'image obtenue reste utile à regarder.
    const shown: string[] = [];
    for (const { tool, image, kind, label } of shots) {
      if (!image || !exists(image)) continue;
      shown.push(image);
      capture?.(image, kind, result.ok ? label : `${label} (avec erreurs)`, tool);
    }
    content.push(...await pictures(shown, full));
    return { content, isError: !result.ok };
  };
  const modelReport = (result: ModelReport, shot?: Shot, budget?: number) =>
    report(result, shot ? [shot] : [], result.stats ? `${formatStats(result.stats, budget)}\n\n` : '');
  /** Compte rendu d'un scénario : une ligne par étape, les erreurs, puis les captures. */
  const played = async (result: PlayReport, tool: string, full = false) => {
    const steps = result.steps.map((line, index) => `${index + 1}. ${line}`).join('\n');
    const text = [
      result.ok ? 'OK' : 'ÉCHEC',
      steps && `Étapes :\n${steps}`,
      result.errors.length ? `Erreurs :\n${errorText(result.errors)}` : '',
      result.ok ? '' : `--- journal ---\n${result.log.slice(-1500)}`,
    ].filter(Boolean).join('\n\n');
    const content: Content[] = [{ type: 'text', text }];
    const shown = result.shots.filter((shot) => exists(shot.file));
    for (const shot of shown) capture?.(shot.file, 'game', shot.label, tool);
    content.push(...await pictures(shown.map((shot) => shot.file), full));
    return { content, isError: !result.ok };
  };
  /** Une erreur d'argument (scène introuvable…) devient une réponse d'erreur, pas une exception. */
  const guarded = <A>(run: (args: A) => Promise<ReturnType<typeof say> | { content: Content[]; isError: boolean }>) =>
    async (args: A) => {
      try {
        return await run(args);
      } catch (error) {
        return say((error as Error).message, true);
      }
    };

  let session: GodotSession | undefined;
  let idle: NodeJS.Timeout | undefined;
  const stopSession = async () => {
    clearTimeout(idle);
    const current = session;
    session = undefined;
    await current?.stop();
  };
  const touchSession = () => {
    clearTimeout(idle);
    idle = setTimeout(() => void stopSession(), SESSION_IDLE_MS);
    idle.unref?.();
  };
  onDispose?.(stopSession);

  // Une sortie ne doit pas déborder du dossier prévu pour son type.
  const under = (prefix: string, extensions: string) =>
    z.string().regex(new RegExp(`^${prefix}(?!.*\\.\\.)[\\w\\-./ ]+\\.(${extensions})$`), `attendu : ${prefix}….(${extensions})`);

  const handOver = (refusal: string | null) =>
    say(refusal ?? 'Transmis à l’utilisateur. Termine ton tour maintenant, sans rien ajouter.', refusal !== null);

  const planningTools = planning ? [
    tool('ask_questions', 'Pose des questions à l’utilisateur avant de proposer un plan.',
      {
        questions: z.array(z.object({
          question: z.string().min(1),
          options: z.array(z.string()).max(4).default([]),
        })).min(1).max(5),
      },
      async ({ questions }) => handOver(planning.ask(questions))),
    tool('propose_plan', 'Soumet le plan complet à la validation de l’utilisateur.',
      { plan: z.string().min(1).describe('Plan complet en Markdown') },
      async ({ plan }) => handOver(planning.propose(plan))),
  ] : [];

  const summaryTools = summarize ? [
    tool('commit_summary', 'Résume le travail terminé : ce sera le message du commit.',
      {
        title: z.string().min(1).describe('Titre Conventional Commits en français, 72 caractères au plus, ex. « feat: double saut du joueur »'),
        body: z.string().default('').describe('Ce qui a été fait et changé, en quelques puces'),
      },
      async (summary) => {
        summarize(summary);
        return say('Noté.');
      }),
  ] : [];

  const generator = pipeline ? new Generator(projectDir, pipeline, blender) : undefined;
  /** Image d'un fichier du projet, renvoyée à l'agent et gardée parmi les captures. */
  const imageOf = async (file: string, kind: CaptureKind, label: string, tool: string): Promise<Content[]> => {
    if (!exists(file)) return [];
    capture?.(file, kind, label, tool);
    return pictures([file]);
  };
  const pipelineTools = generator && pipeline ? [
    tool('text_to_image', 'Workflow graphique, étape 1 : génère une image avec ComfyUI (FLUX ou SDXL) à partir d’une description, et la renvoie. '
      + 'Pour un futur modèle 3D : un seul objet entier, centré, fond uni clair.',
      {
        prompt: z.string().min(3).describe('Description en anglais : sujet, forme, matières, couleurs, style'),
        output: under('assets/source/images/', 'png'),
        width: z.number().int().min(256).max(2048).multipleOf(64).default(1024),
        height: z.number().int().min(256).max(2048).multipleOf(64).default(1024),
        seed: z.number().int().min(0).optional().describe('Graine, pour reproduire une image'),
      },
      guarded(async ({ prompt, output, width, height, seed }) => {
        forget(output);
        const generated = await generator.textToImage(prompt, output, { width, height, seed }, signal);
        return { content: [{ type: 'text' as const, text: `Image : ${generated.file}\n${generated.notes.join('\n')}${images ? '' : '\nL’image n’est pas jointe : ton modèle ne lit pas les images. Continue avec ce fichier sans la regarder.'}` }, ...await imageOf(output, 'image', output, 'text_to_image')], isError: false };
      })),
    tool('image_to_3d', 'Workflow graphique, étape 2 : reconstruit un modèle 3D texturé à partir d’une image du projet (ComfyUI : Stable Fast 3D, TRELLIS, Hunyuan3D, TripoSR ou un modèle personnalisé), '
      + 'puis renvoie ses statistiques et un aperçu. Le résultat est lourd : passe-le ensuite à psx_process.',
      {
        image: z.string().regex(/\.(png|jpe?g|webp)$/i, 'attendu : une image .png, .jpg ou .webp du projet'),
        output: under('assets/source/models/', 'glb'),
        engine: z.string().optional().describe(`Moteur (${[...IMAGE_TO_3D, ...(pipeline.customModels ?? []).filter((model) => model.step === 'image-to-3d').map((model) => model.id)].join(', ')}) ; par défaut celui des réglages (${pipeline.imageTo3d})`),
        seed: z.number().int().min(0).optional(),
      },
      guarded(async ({ image, output, engine, seed }) => {
        forget(output);
        const generated = await generator.imageTo3d(image, output, { engine, seed }, signal);
        return inTurn(async () => {
          const preview = '.godot/gamemaker/preview.png';
          forget(preview);
          const previewed = await modelReport(await blender.preview(output, preview), { tool: 'image_to_3d', image: preview, kind: 'model', label: output });
          // Un aperçu raté n'annule pas la génération : le modèle est là.
          return { content: [{ type: 'text' as const, text: `Modèle : ${generated.file}\n${generated.notes.join('\n')}` }, ...previewed.content], isError: false };
        });
      })),
    tool('psx_process', 'Workflow graphique, étape 3 : traitement PSX d’un modèle avec Blender (décimation jusqu’au budget de triangles, dépliage UV si absent, '
      + 'textures basse résolution filtrées au plus proche, couleurs aux sommets), puis export .glb ou .gltf. Renvoie statistiques et aperçu.',
      {
        model: z.string().regex(/\.(glb|gltf|obj|ply|fbx)$/i, 'attendu : un modèle .glb, .gltf, .obj, .ply ou .fbx'),
        output: under('assets/models/', 'glb|gltf'),
        triangles: z.number().int().min(MIN_TRIANGLES).max(MAX_TRIANGLES).default(pipeline.psx.triangles),
        textureSize: z.number().int().refine((size) => (TEXTURE_SIZES as readonly number[]).includes(size), `parmi ${TEXTURE_SIZES.join(', ')}`).default(pipeline.psx.textureSize),
        vertexColors: z.boolean().default(pipeline.psx.vertexColors),
        uv: z.boolean().default(pipeline.psx.uv),
      },
      ({ model, output, triangles, textureSize, vertexColors, uv }) => inTurn(async () => {
        const processed = await blender.psx(model, output, { triangles, textureSize, vertexColors, uv });
        if (!processed.ok) return report(processed);
        const preview = '.godot/gamemaker/preview.png';
        forget(preview);
        return modelReport(await blender.preview(output, preview, ['front', 'three_quarter']), { tool: 'psx_process', image: preview, kind: 'model', label: output });
      })),
  ] : [];

  return createSdkMcpServer({
    name: 'studio',
    version: '0.1.0',
    tools: [
      ...planningTools,
      ...summaryTools,
      ...pipelineTools,
      tool('godot_check', 'Importe les ressources et vérifie tous les scripts, scènes et shaders.', {},
        () => inTurn(async () => report(await godot.check()))),
      tool('godot_reimport', 'Force le réimport Godot des assets donnés (cache .godot/imported périmé ou corrompu, réglages .import modifiés). Sans fichier, importe seulement ce qui a changé.',
        { files: z.array(z.string()).max(50).default([]) },
        ({ files }) => inTurn(async () => report(await godot.reimport(files)))),
      tool('file_delete', 'Supprime des fichiers du projet devenus inutiles (fichiers temporaires, scripts ou images de contrôle), avec leurs .import et .uid, puis les dossiers laissés vides. Fichiers seulement, pas de dossier.',
        { paths: z.array(z.string().min(1)).min(1).max(50).describe('Chemins relatifs des fichiers à supprimer') },
        async ({ paths }) => {
          const { deleted, errors } = deleteFiles(projectDir, paths);
          const lines = [deleted.length ? `Supprimé :\n${deleted.join('\n')}` : 'Rien supprimé.', ...errors];
          return say(lines.join('\n'), errors.length > 0);
        }),
      tool('godot_run', 'Exécute une scène (la principale par défaut) sans affichage pendant N images et renvoie les erreurs et le journal.',
        { frames: z.number().int().min(1).max(3600).default(300), scene: SCENE },
        guarded(({ frames, scene }) => inTurn(async () => report(await godot.runFrames(frames, scene))))),
      tool('godot_screenshot', 'Capture une image d’une scène (la principale par défaut) après N images (30 par seconde). Si aucun écran virtuel n\'est disponible, renvoie une erreur : cite-la telle quelle dans ton rapport.',
        { frames: z.number().int().min(1).max(600).default(60), scene: SCENE, full: FULL },
        guarded(({ frames, scene, full }) => inTurn(async () => {
          const output = '.godot/gamemaker/screenshot.png';
          forget(output);
          return report(await godot.screenshot(output, frames, scene), [{ tool: 'godot_screenshot', image: output, kind: 'game', label: `${scene ?? 'Jeu'} après ${frames} images` }], '', full);
        }))),
      tool('godot_test', 'Lance un script de test GDScript sans affichage : « extends SceneTree », il charge ce qu\'il teste, affiche « TEST FAILED: <raison> » pour chaque échec et appelle quit(). '
        + 'Les autoloads du projet sont disponibles à partir de la première image (await process_frame).',
        { script: z.string().regex(/^tests\/(?!.*\.\.)[\w\-./ ]+\.gd$/, 'attendu : tests/….gd') },
        ({ script }) => inTurn(async () => report(await godot.test(script)))),
      tool('godot_play', 'Joue une scène (la principale par défaut) selon un scénario : entrées, lecture et écriture de propriétés, appels, arbre, captures. '
        + 'Jeu en pause entre les étapes : seuls wait et les entrées (1 image chacune) le font avancer, d\'où un résultat reproductible.',
        { scene: SCENE, steps: STEPS_INPUT, full: FULL },
        guarded(({ scene, steps, full }) => {
          const valid = parseSteps(steps);
          if ('error' in valid) return Promise.resolve(say(valid.error, true));
          return inTurn(async () => played(await godot.play(valid.steps, scene), 'godot_play', full));
        })),
      tool('godot_session_start', 'Ouvre une scène (la principale par défaut) et la garde en pause pour la déboguer pas à pas avec godot_session_do. Remplace la session déjà ouverte. '
        + 'Ferme-la avec godot_session_stop dès que tu as fini ; elle s\'arrête seule après 10 minutes sans commande. Les fichiers modifiés ne sont pris en compte qu\'en rouvrant la session.',
        { scene: SCENE },
        guarded(({ scene }) => inTurn(async () => {
          await stopSession();
          const started = await godot.startSession(scene);
          session = started.session;
          if (session) touchSession();
          return played(started.report, 'godot_session_start');
        }))),
      tool('godot_session_do', 'Envoie des étapes (celles de godot_play) à la session ouverte ; l\'état du jeu est conservé d\'un appel à l\'autre.',
        { steps: STEPS_INPUT, full: FULL },
        async ({ steps, full }) => {
          const valid = parseSteps(steps);
          if ('error' in valid) return say(valid.error, true);
          if (!session?.alive) return say('Aucune session ouverte : appelle godot_session_start.', true);
          touchSession();
          const result = await session.send(valid.steps);
          if (!session.alive) await stopSession();
          return played(result, 'godot_session_do', full);
        }),
      tool('godot_session_stop', 'Ferme la session Godot ouverte.', {},
        async () => {
          const open = session?.alive;
          await stopSession();
          return say(open ? 'Session fermée.' : 'Aucune session ouverte.');
        }),
      tool('blender_build', 'Exécute un script bpy et exporte en .gltf (modèle) ou .png (sprite, renvoyé en image).',
        {
          script: under('assets/source/', 'py'),
          output: under('assets/(models|sprites)/', 'gltf|png'),
          size: z.number().int().min(16).max(2048).default(256),
        },
        ({ script, output, size }) => inTurn(async () => {
          const image = output.endsWith('.png') ? output : undefined;
          if (image) forget(image);
          return report(await blender.build(script, output, size), [{ tool: 'blender_build', image, kind: 'sprite', label: output }]);
        })),
      tool('blender_edit', 'Retouche un modèle existant (.gltf, .glb, .fbx, .blend) : le charge dans une scène vide, exécute ton script bpy (les objets du modèle sont déjà là), puis exporte vers une sortie .gltf ou .png. Le modèle d\'origine n\'est pas modifié, sauf si la sortie est ce même fichier.',
        {
          model: z.string().min(1),
          script: under('assets/source/', 'py'),
          output: under('assets/(models|sprites)/', 'gltf|png'),
          size: z.number().int().min(16).max(2048).default(256),
        },
        ({ model, script, output, size }) => inTurn(async () => {
          const image = output.endsWith('.png') ? output : undefined;
          if (image) forget(image);
          return report(await blender.edit(model, script, output, size), [{ tool: 'blender_edit', image, kind: 'sprite', label: output }]);
        })),
      tool('blender_preview', 'Rend une image d’un modèle (.gltf, .glb, .fbx, .blend) du projet, avec ses statistiques (taille, triangles, matériaux, animations). '
        + 'Sans vue, une image de trois quarts ; avec des vues, une planche rangée de gauche à droite puis de haut en bas, dans l’ordre donné. L’avant du modèle regarde -Y.',
        { model: z.string(), views: z.array(z.enum(VIEWS)).max(6).default([]), budget: z.number().int().positive().optional() },
        ({ model, views, budget }) => inTurn(async () => {
          const output = '.godot/gamemaker/preview.png';
          forget(output);
          const label = views.length ? `${model} (${views.join(', ')})` : model;
          return modelReport(await blender.preview(model, output, views), { tool: 'blender_preview', image: output, kind: 'model', label }, budget);
        })),
      tool('blender_inspect', 'Statistiques d’un modèle (.gltf, .glb, .fbx, .blend) sans rendu : taille et emprise (Z vers le haut), triangles, objets, matériaux, textures, os, animations. Signale aussi les défauts (arêtes non manifold, normales inversées, échelle non appliquée, origine hors de la base) et, si `budget` est donné, un dépassement de triangles.',
        { model: z.string(), budget: z.number().int().positive().optional() },
        ({ model, budget }) => inTurn(async () => modelReport(await blender.inspect(model), undefined, budget))),
      tool('image_build', 'Exécute un script numpy qui calcule un PNG avec save(pixels), et renvoie son aperçu.',
        {
          script: under('assets/source/images/', 'py'),
          output: under('assets/(textures|sprites)/', 'png'),
          tile: z.boolean().default(false).describe('Aperçu répété 2×2, pour contrôler les raccords'),
        },
        ({ script, output, tile }) => inTurn(async () => {
          const preview = '.godot/gamemaker/image.png';
          forget(preview);
          return report(await blender.image(script, output, preview, tile), [{ tool: 'image_build', image: preview, kind: 'image', label: output }]);
        })),
      tool('svg_preview', 'Rend un SVG du projet en image pour le contrôler.',
        { file: z.string().regex(/\.svg$/i, 'attendu : un fichier .svg'), size: z.number().int().min(16).max(1024).default(512) },
        ({ file, size }) => inTurn(async () => {
          const output = '.godot/gamemaker/image.png';
          forget(output);
          return report(await godot.svg(file, output, size), [{ tool: 'svg_preview', image: output, kind: 'image', label: file }]);
        })),
      tool('audio_build', 'Exécute un script de synthèse qui écrit un WAV.',
        { script: under('assets/source/audio/', 'py'), output: under('assets/audio/', 'wav') },
        async ({ script, output }) => report(await blender.audio(script, output))),
      tool('library_search', 'Cherche dans la bibliothèque d’assets partagée. La recherche est littérale : chaque mot doit figurer dans le chemin ou les étiquettes. '
        + 'Cherche un seul mot à la fois, d’abord en anglais ; essaie le français ou un synonyme seulement si rien ne vient.',
        { query: z.string().default(''), type: z.enum(['model', 'image', 'sound', 'fx']).optional() },
        async ({ query, type }) => {
          if (!library) return say('Aucune bibliothèque configurée.');
          const found = library.search(query, type);
          const lines = found.slice(0, 50).map((a) => `${a.id} [${a.type}] ${a.tags.join(', ')}${a.license ? ` (${a.license})` : ''}`);
          return say(lines.length ? `${found.length} résultat(s) :\n${lines.join('\n')}` : 'Aucun résultat.');
        }),
      tool('library_import', 'Copie un asset de la bibliothèque (avec ses dépendances) dans le projet.',
        { id: z.string() },
        async ({ id }) => {
          if (!library) return say('Aucune bibliothèque configurée.', true);
          try {
            const { path, missing } = library.addToProject(id, projectDir);
            return say(`Copié : ${path}${missing.length ? `\nDépendances manquantes : ${missing.join(', ')}` : ''}`);
          } catch (error) {
            return say((error as Error).message, true);
          }
        }),
    ],
  });
}
