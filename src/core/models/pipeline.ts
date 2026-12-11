/**
 * Workflow graphique génératif : Prompt → Text-to-Image (ou image de référence) →
 * Image-to-3D → Blender, traitement PSX → export GLB / glTF. Désactivé, le Graphiste
 * crée ses modèles avec Blender seul.
 */
import { IMAGE_TO_3D, type CustomModel, type ImageTo3d } from './catalog';

export interface PsxOptions {
  /** Budget de triangles du modèle entier. */
  triangles: number;
  /** Côté maximal des textures, en pixels. */
  textureSize: number;
  vertexColors: boolean;
  /** Déplie (UV) les maillages qui n'en ont pas. */
  uv: boolean;
}

export const TEXT_TO_IMAGE = ['flux-schnell', 'sdxl'] as const;
/** Modèle intégré, ou personnalisé (« custom-… »). */
export type TextToImage = string;

export const EXPORT_FORMATS = ['glb', 'gltf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface PipelineSettings {
  enabled: boolean;
  textToImage: TextToImage;
  /** Fichier de checkpoints/ à utiliser à la place de celui du catalogue. */
  checkpoint?: string;
  imageTo3d: ImageTo3d;
  /** Une image de référence fournie peut remplacer l'étape Text-to-Image. */
  reference: boolean;
  psx: PsxOptions;
  format: ExportFormat;
  /** Workflows ComfyUI (format API, exportés depuis ComfyUI) qui remplacent ceux fournis. */
  workflows?: { textToImage?: string; imageTo3d?: string };
}

/** Ce qu'une demande reçoit quand le workflow est activé. */
export interface PipelineConfig extends PipelineSettings {
  comfyUrl: string;
  customModels?: CustomModel[];
}

export const DEFAULT_PSX: PsxOptions = { triangles: 1500, textureSize: 128, vertexColors: true, uv: true };

export const DEFAULT_PIPELINE: PipelineSettings = {
  enabled: false,
  textToImage: 'flux-schnell',
  imageTo3d: 'sf3d',
  reference: true,
  psx: DEFAULT_PSX,
  format: 'glb',
};

export const MIN_TRIANGLES = 50;
export const MAX_TRIANGLES = 100_000;
export const TEXTURE_SIZES = [32, 64, 128, 256, 512, 1024] as const;

/** Problème des réglages, ou null. */
export function pipelineProblem(pipeline: PipelineSettings, custom: readonly CustomModel[] = []): string | null {
  const known = (id: string, builtin: readonly string[], step: CustomModel['step']) => builtin.includes(id) || custom.some((model) => model.id === id && model.step === step);
  if (!known(pipeline.textToImage, TEXT_TO_IMAGE, 'text-to-image')) return 'Modèle Text-to-Image inconnu.';
  if (!known(pipeline.imageTo3d, IMAGE_TO_3D, 'image-to-3d')) return 'Moteur Image-to-3D inconnu.';
  if (!EXPORT_FORMATS.includes(pipeline.format)) return 'Format d’export inconnu.';
  const { triangles, textureSize } = pipeline.psx;
  if (!(Number.isInteger(triangles) && triangles >= MIN_TRIANGLES && triangles <= MAX_TRIANGLES)) {
    return `Le budget de triangles doit être entre ${MIN_TRIANGLES} et ${MAX_TRIANGLES}.`;
  }
  if (!(TEXTURE_SIZES as readonly number[]).includes(textureSize)) return 'Taille de texture invalide.';
  return null;
}

/** Réglages d'échantillonnage adaptés au modèle Text-to-Image. */
export const SAMPLING: Record<string, { steps: number; cfg: number; sampler: string; scheduler: string; negative: string }> = {
  'flux-schnell': { steps: 4, cfg: 1, sampler: 'euler', scheduler: 'simple', negative: '' },
  sdxl: { steps: 25, cfg: 7, sampler: 'dpmpp_2m', scheduler: 'karras', negative: 'blurry, cropped, multiple objects, text, watermark, busy background' },
};

/** Réglages d'un modèle Text-to-Image : ceux de SDXL pour un modèle personnalisé. */
export const samplingOf = (model: string) => SAMPLING[model] ?? SAMPLING.sdxl!;
