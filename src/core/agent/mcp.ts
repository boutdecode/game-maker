import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { z } from 'zod';
import type { CaptureKind } from '../captures';
import { resolveInside } from '../paths';
import { Blender } from '../tools/blender';
import { deleteFiles } from '../tools/files';
import { Godot, type RunReport } from '../tools/godot';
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
}

// Godot (cache d'import, images à chemin fixe) et Blender ne servent qu'une demande à la fois.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}

/** Une erreur en entraîne souvent des dizaines d'autres : les premières suffisent. */
const MAX_ERRORS = 30;

export function studioServer(projectDir: string, paths: ToolPaths, { library, planning, summarize, capture }: StudioOptions = {}) {
  const godot = new Godot(paths.godot, projectDir);
  const blender = new Blender(paths.blender, projectDir);

  const say = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });

  const exists = (file: string) => existsSync(resolveInside(projectDir, file));
  // Une image restée d'un essai précédent ne doit pas passer pour le résultat du suivant.
  const forget = (file: string) => rmSync(resolveInside(projectDir, file), { force: true });

  interface Shot { tool: string; image?: string; kind: CaptureKind; label: string }
  const report = (result: RunReport, shot?: Shot) => {
    const rest = result.errors.length - MAX_ERRORS;
    const errors = [...result.errors.slice(0, MAX_ERRORS), ...(rest > 0 ? [`… et ${rest} erreur(s) de plus.`] : [])];
    const content: Content[] = [{
      type: 'text',
      text: result.ok ? `OK\n${result.log.slice(-2000)}` : `${errors.join('\n')}\n--- journal ---\n${result.log.slice(-3000)}`,
    }];
    // Même avec des erreurs de script, l'image obtenue reste utile à regarder.
    if (shot?.image && exists(shot.image)) {
      const { tool, image, kind, label } = shot;
      content.push({ type: 'image', data: readFileSync(resolveInside(projectDir, image)).toString('base64'), mimeType: 'image/png' });
      capture?.(image, kind, result.ok ? label : `${label} (avec erreurs)`, tool);
    }
    return { content, isError: !result.ok };
  };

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

  return createSdkMcpServer({
    name: 'studio',
    version: '0.1.0',
    tools: [
      ...planningTools,
      ...summaryTools,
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
      tool('godot_run', 'Exécute le jeu sans affichage pendant N images et renvoie les erreurs et le journal.',
        { frames: z.number().int().min(1).max(3600).default(300) },
        ({ frames }) => inTurn(async () => report(await godot.runFrames(frames)))),
      tool('godot_screenshot', 'Capture une image du jeu après N images (30 par seconde). Si aucun écran virtuel n\'est disponible, renvoie une erreur : cite-la telle quelle dans ton rapport.',
        { frames: z.number().int().min(1).max(600).default(60) },
        ({ frames }) => inTurn(async () => {
          const output = '.godot/gamemaker/screenshot.png';
          forget(output);
          return report(await godot.screenshot(output, frames), { tool: 'godot_screenshot', image: output, kind: 'game', label: `Jeu après ${frames} images` });
        })),
      tool('blender_build', 'Exécute un script bpy et exporte en .gltf (modèle) ou .png (sprite, renvoyé en image).',
        {
          script: under('assets/source/', 'py'),
          output: under('assets/(models|sprites)/', 'gltf|png'),
          size: z.number().int().min(16).max(2048).default(256),
        },
        ({ script, output, size }) => inTurn(async () => {
          const image = output.endsWith('.png') ? output : undefined;
          if (image) forget(image);
          return report(await blender.build(script, output, size), { tool: 'blender_build', image, kind: 'sprite', label: output });
        })),
      tool('blender_preview', 'Rend une image d’un modèle (.gltf, .glb, .fbx, .blend) du projet.',
        { model: z.string() },
        ({ model }) => inTurn(async () => {
          const output = '.godot/gamemaker/preview.png';
          forget(output);
          return report(await blender.preview(model, output), { tool: 'blender_preview', image: output, kind: 'model', label: model });
        })),
      tool('image_build', 'Exécute un script numpy qui calcule un PNG avec save(pixels), et renvoie son aperçu.',
        {
          script: under('assets/source/images/', 'py'),
          output: under('assets/(textures|sprites)/', 'png'),
          tile: z.boolean().default(false).describe('Aperçu répété 2×2, pour contrôler les raccords'),
        },
        ({ script, output, tile }) => inTurn(async () => {
          const preview = '.godot/gamemaker/image.png';
          forget(preview);
          return report(await blender.image(script, output, preview, tile), { tool: 'image_build', image: preview, kind: 'image', label: output });
        })),
      tool('svg_preview', 'Rend un SVG du projet en image pour le contrôler.',
        { file: z.string().regex(/\.svg$/i, 'attendu : un fichier .svg'), size: z.number().int().min(16).max(1024).default(512) },
        ({ file, size }) => inTurn(async () => {
          const output = '.godot/gamemaker/image.png';
          forget(output);
          return report(await godot.svg(file, output, size), { tool: 'svg_preview', image: output, kind: 'image', label: file });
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
