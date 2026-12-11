/**
 * Catalogue des modèles proposés au téléchargement : poids pour ComfyUI (génération
 * multimodale du workflow graphique) et suggestions de LLM pour Ollama.
 */

export type PipelineStep = 'text-to-image' | 'image-to-3d';

export interface CatalogFile {
  repo: string;
  file: string;
  /** Sous-dossier de models/ de ComfyUI. */
  folder: string;
}

export interface CatalogModel {
  id: string;
  label: string;
  step: PipelineStep;
  description: string;
  /** Poids à placer dans models/ ; vide quand le nœud les télécharge lui-même. */
  files: CatalogFile[];
  /** Classes de nœuds ComfyUI que son workflow demande. */
  nodes: string[];
  /** Extension ComfyUI à installer pour ces nœuds (absent : nœuds de base). */
  extension?: { name: string; url: string };
  /** Licence à accepter sur Hugging Face : un jeton est nécessaire. */
  gated: boolean;
}

export const MULTIMODAL: CatalogModel[] = [
  {
    id: 'flux-schnell',
    label: 'FLUX.1 schnell (fp8)',
    step: 'text-to-image',
    description: 'Images de qualité en 4 étapes, licence Apache 2.0. ~17 Go, 12 Go de VRAM conseillés.',
    files: [{ repo: 'Comfy-Org/flux1-schnell', file: 'flux1-schnell-fp8.safetensors', folder: 'checkpoints' }],
    nodes: ['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'],
    gated: false,
  },
  {
    id: 'sdxl',
    label: 'Stable Diffusion XL base 1.0',
    step: 'text-to-image',
    description: 'Plus léger que FLUX (~7 Go, 8 Go de VRAM), large choix de styles.',
    files: [{ repo: 'stabilityai/stable-diffusion-xl-base-1.0', file: 'sd_xl_base_1.0.safetensors', folder: 'checkpoints' }],
    nodes: ['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'],
    gated: false,
  },
  {
    id: 'sf3d',
    label: 'Stable Fast 3D',
    step: 'image-to-3d',
    description: 'Maillage texturé et déplié (UV) en moins d’une seconde sur GPU. Le nœud télécharge ses poids (licence à accepter, connexion Hugging Face sur la machine de ComfyUI).',
    files: [],
    nodes: ['LoadImage', 'StableFast3DLoader', 'StableFast3DSampler', 'StableFast3DSave'],
    extension: { name: 'stable-fast-3d', url: 'https://github.com/Stability-AI/stable-fast-3d' },
    gated: true,
  },
  {
    id: 'trellis',
    label: 'TRELLIS.2',
    step: 'image-to-3d',
    description: 'Géométrie et textures les plus fidèles, plus lent et gourmand (24 Go de VRAM conseillés). Le nœud télécharge ses poids.',
    files: [],
    nodes: ['LoadImage', 'SimpleTrellis2ImageToGLB'],
    extension: { name: 'ComfyUI-SimpleTrellis2', url: 'https://github.com/starsFriday/ComfyUI-SimpleTrellis2' },
    gated: false,
  },
  {
    id: 'triposr',
    label: 'TripoSR',
    step: 'image-to-3d',
    description: 'Reconstruction rapide et légère (6 Go de VRAM), sans dépliage UV : couleurs aux sommets.',
    files: [{ repo: 'stabilityai/TripoSR', file: 'model.ckpt', folder: 'checkpoints' }],
    nodes: ['LoadImage', 'TripoSRModelLoader', 'TripoSRSampler', 'TripoSRViewer'],
    extension: { name: 'ComfyUI-Flowty-TripoSR', url: 'https://github.com/flowtyone/ComfyUI-Flowty-TripoSR' },
    gated: false,
  },
];

export const IMAGE_TO_3D = ['sf3d', 'trellis', 'triposr'] as const;
export type ImageTo3d = (typeof IMAGE_TO_3D)[number];

/** LLM proposés dans l'écran Modèles : capables d'appeler des outils. */
export const LLM_SUGGESTIONS = [
  { name: 'qwen3-coder:30b', description: 'Qwen pour Claude Code : code et agents, 19 Go' },
  { name: 'qwen3:8b', description: 'Comprendre les prompts, rédiger les descriptions d’assets, 5 Go' },
  { name: 'gpt-oss:20b', description: 'Raisonnement et appels d’outils, 14 Go' },
  { name: 'hf.co/unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M', description: 'Le même Qwen coder, depuis Hugging Face' },
];

export const catalogModel = (id: string): CatalogModel | undefined => MULTIMODAL.find((model) => model.id === id);
