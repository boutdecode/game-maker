/**
 * Étapes ComfyUI du workflow graphique : Text-to-Image et Image-to-3D. Les fichiers
 * produits sont rapatriés dans le projet ; un maillage autre que GLB est converti par Blender.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { catalogModel, IMAGE_TO_3D, installedName, type ImageTo3d } from '../models/catalog';
import { adaptWorkflow, fetchOutput, fillWorkflow, objectInfo, outputFiles, runWorkflow, uploadImage, type Workflow } from '../models/comfyui';
import { samplingOf, type PipelineConfig } from '../models/pipeline';
import { appRoot, resolveInside } from '../paths';
import type { Blender } from './blender';

const workflowsDir = path.join(appRoot, 'src/core/tools/comfyui');

const MESH = /\.(glb|gltf|obj|ply)$/i;
const IMAGE = /\.(png|jpe?g|webp)$/i;

export interface Generated {
  /** Fichier écrit dans le projet. */
  file: string;
  /** Ce que l'outil dit de l'étape (conversion…). */
  notes: string[];
}

function loadWorkflow(file: string): Workflow {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Workflow;
  } catch (error) {
    throw new Error(`Workflow ComfyUI illisible (${file}) : ${(error as Error).message}`, { cause: error });
  }
}

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

export class Generator {
  constructor(
    private readonly projectDir: string,
    private readonly config: PipelineConfig,
    private readonly blender: Blender,
  ) {}

  /** Workflow d'un modèle personnalisé, sinon celui fourni. */
  private workflowOf(id: string, builtin: string): string {
    const custom = this.config.customModels?.find((model) => model.id === id);
    if (custom) return custom.workflow;
    return path.join(workflowsDir, builtin);
  }

  /** Remplit le workflow, l'accorde aux nœuds du serveur, l'exécute et rend ses fichiers. */
  private async run(template: Workflow, values: Record<string, string | number>, signal?: AbortSignal) {
    const url = this.config.comfyUrl;
    const filled = fillWorkflow(template, values);
    const { workflow, missing } = adaptWorkflow(filled, await objectInfo(url));
    if (missing.length) {
      throw new Error(`Nœuds ComfyUI manquants : ${missing.join(', ')}. Installez l’extension indiquée dans Réglages › Workflow graphique, ou utilisez Blender.`);
    }
    return outputFiles(await runWorkflow(url, workflow, { signal }));
  }

  async textToImage(prompt: string, output: string, options: { width: number; height: number; seed?: number }, signal?: AbortSignal): Promise<Generated> {
    const target = resolveInside(this.projectDir, output);
    const model = this.config.textToImage;
    const checkpoint = this.config.checkpoint || (() => { const file = catalogModel(model, this.config.customModels)?.files[0]; return file && installedName(file); })();
    if (!checkpoint) throw new Error(`Aucun checkpoint pour ${model}.`);
    const sampling = samplingOf(model);
    const seed = options.seed ?? randomSeed();
    const files = await this.run(loadWorkflow(this.config.workflows?.textToImage || this.workflowOf(model, 'text_to_image.json')), {
      checkpoint, prompt, negative: sampling.negative, width: options.width, height: options.height,
      seed, steps: sampling.steps, cfg: sampling.cfg, sampler: sampling.sampler, scheduler: sampling.scheduler,
    }, signal);
    const image = files.find((file) => IMAGE.test(file.filename));
    if (!image) throw new Error('ComfyUI n’a produit aucune image.');
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, await fetchOutput(this.config.comfyUrl, image, signal));
    return { file: output, notes: [`Graine : ${seed} (redonne-la pour reproduire l’image).`] };
  }

  async imageTo3d(image: string, output: string, options: { engine?: ImageTo3d; seed?: number }, signal?: AbortSignal): Promise<Generated> {
    const source = resolveInside(this.projectDir, image);
    const engine = options.engine ?? this.config.imageTo3d;
    const custom = this.config.customModels?.some((model) => model.id === engine && model.step === 'image-to-3d');
    if (!custom && !(IMAGE_TO_3D as readonly string[]).includes(engine)) throw new Error(`Moteur inconnu : ${engine}.`);
    const override = engine === this.config.imageTo3d ? this.config.workflows?.imageTo3d : undefined;
    const uploaded = await uploadImage(this.config.comfyUrl, readFileSync(source), path.basename(source));
    const files = await this.run(loadWorkflow(override || this.workflowOf(engine, `${engine}.json`)), {
      image: uploaded, seed: options.seed ?? randomSeed(),
    }, signal);
    const mesh = files.find((file) => MESH.test(file.filename));
    if (!mesh) throw new Error(`ComfyUI n’a produit aucun maillage (${engine}). Vérifiez que son workflow se termine par un nœud qui enregistre le modèle.`);
    const data = await fetchOutput(this.config.comfyUrl, mesh, signal);
    const extension = path.extname(mesh.filename).toLowerCase();
    if (extension === path.extname(output).toLowerCase() && extension !== '.gltf') {
      const target = resolveInside(this.projectDir, output);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data);
      return { file: output, notes: [`Moteur : ${engine}.`] };
    }
    // Autre format (OBJ de TripoSR…) : Blender le convertit.
    const temporary = `.godot/gamemaker/generated${extension}`;
    const staged = resolveInside(this.projectDir, temporary);
    mkdirSync(path.dirname(staged), { recursive: true });
    writeFileSync(staged, data);
    try {
      const converted = await this.blender.convert(temporary, output);
      if (!converted.ok) throw new Error(`Conversion du maillage ${extension} échouée :\n${converted.errors.join('\n')}\n${converted.log.slice(-1500)}`);
    } finally {
      rmSync(staged, { force: true });
    }
    return { file: output, notes: [`Moteur : ${engine}.`, `Maillage ${extension} converti en ${path.extname(output)}.`] };
  }
}
