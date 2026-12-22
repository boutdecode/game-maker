/**
 * Variantes d'un asset : propositions posées à côté de lui, dans un dossier hors git
 * et ignoré par Godot, puis l'une d'elles remplace l'asset.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../paths';
import { variantsDir } from './naming';

export { agentVariantsRequest, VARIANT_ROOTS, variantsDir } from './naming';

const VARIANT = /\.(png|jpe?g|webp|svg|wav|ogg|mp3|gltf|glb)$/i;
const META = 'variants.json';

export interface Variant {
  /** Chemin dans le projet. */
  file: string;
  /** Graine ComfyUI, pour affiner ; absente pour une variante de l'agent. */
  seed?: number;
  prompt?: string;
}

/** Crée le dossier, avec un .gdignore à la racine pour que Godot n'importe pas les variantes. */
export function prepareVariants(projectDir: string, target: string): string {
  const dir = variantsDir(target);
  mkdirSync(resolveInside(projectDir, dir), { recursive: true });
  const root = resolveInside(projectDir, path.dirname(dir));
  if (!existsSync(path.join(root, '.gdignore'))) writeFileSync(path.join(root, '.gdignore'), '');
  return dir;
}

function readMeta(projectDir: string, dir: string): Record<string, Omit<Variant, 'file'>> {
  try {
    return JSON.parse(readFileSync(resolveInside(projectDir, `${dir}/${META}`), 'utf8')) as Record<string, Omit<Variant, 'file'>>;
  } catch {
    return {};
  }
}

/** Note la graine et le prompt d'une variante générée. */
export function recordVariant(projectDir: string, variant: Variant): void {
  const dir = path.posix.dirname(variant.file);
  const meta = readMeta(projectDir, dir);
  meta[path.posix.basename(variant.file)] = { seed: variant.seed, prompt: variant.prompt };
  writeFileSync(resolveInside(projectDir, `${dir}/${META}`), `${JSON.stringify(meta, null, 2)}\n`);
}

/** Variantes présentes, dans l'ordre de leur nom (v2 avant v10). */
export function listVariants(projectDir: string, target: string): Variant[] {
  const dir = variantsDir(target);
  const absolute = resolveInside(projectDir, dir);
  if (!existsSync(absolute)) return [];
  const meta = readMeta(projectDir, dir);
  return readdirSync(absolute)
    .filter((name) => VARIANT.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((name) => ({ file: `${dir}/${name}`, ...meta[name] }));
}

/** Prochain nom libre : v1.png, v2.png… */
export function nextVariant(projectDir: string, target: string, extension: string): string {
  const dir = variantsDir(target);
  for (let index = 1; ; index += 1) {
    const file = `${dir}/v${index}.${extension}`;
    if (!existsSync(resolveInside(projectDir, file))) return file;
  }
}

/** La variante doit appartenir aux variantes de l'asset. */
export function checkVariant(target: string, variant: string): void {
  const dir = `${variantsDir(target)}/`;
  if (!variant.startsWith(dir) || variant.slice(dir.length).includes('/') || !VARIANT.test(variant)) throw new Error('Variante inconnue.');
}

/** Copie la variante à la place de l'asset (même format), puis efface les variantes. */
export function keepVariant(projectDir: string, target: string, variant: string): void {
  checkVariant(target, variant);
  if (path.extname(variant).toLowerCase() !== path.extname(target).toLowerCase()) {
    throw new Error(`La variante (${path.extname(variant)}) n’a pas le format de l’asset (${path.extname(target)}).`);
  }
  const destination = resolveInside(projectDir, target);
  mkdirSync(path.dirname(destination), { recursive: true });
  if (/\.gltf$/i.test(target)) copyGltf(resolveInside(projectDir, variant), destination);
  else copyFileSync(resolveInside(projectDir, variant), destination);
  discardVariants(projectDir, target);
}

/**
 * Un .gltf séparé désigne son .bin et ses textures par des chemins relatifs, nommés d'après lui
 * (v1.bin, v1_textures/) : ils suivent, renommés d'après l'asset.
 */
function copyGltf(source: string, destination: string): void {
  const gltf = JSON.parse(readFileSync(source, 'utf8')) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  const from = path.basename(source, path.extname(source));
  const to = path.basename(destination, path.extname(destination));
  for (const entry of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) {
    if (!entry.uri || /^[a-z]+:/i.test(entry.uri)) continue;
    const uri = decodeURIComponent(entry.uri);
    const renamed = uri.startsWith(from) ? `${to}${uri.slice(from.length)}` : uri;
    const input = resolveInside(path.dirname(source), uri);
    const output = resolveInside(path.dirname(destination), renamed);
    if (!existsSync(input)) continue;
    mkdirSync(path.dirname(output), { recursive: true });
    copyFileSync(input, output);
    entry.uri = renamed.split('/').map(encodeURIComponent).join('/');
  }
  writeFileSync(destination, JSON.stringify(gltf));
}

export function discardVariants(projectDir: string, target: string): void {
  rmSync(resolveInside(projectDir, variantsDir(target)), { recursive: true, force: true });
}

/** ComfyUI peut-il produire les variantes ? Sinon, pourquoi et où le régler. */
export interface ComfyReadiness {
  available: boolean;
  reason: string | null;
  /** Où corriger : l'onglet Workflow graphique ou l'onglet Modèles des Réglages. */
  fix: 'workflow' | 'models' | null;
}

interface Overview {
  comfyui: { error?: string };
  catalog: { id: string; label: string; installed: boolean; missingNodes: string[] }[];
}

interface Pipeline {
  enabled: boolean;
  textToImage: string;
  checkpoint?: string;
  imageTo3d: string;
}

/** Les modèles d'images seulement, ou aussi l'Image-to-3D pour un modèle 3D. */
export function comfyReadiness(pipeline: Pipeline, overview: Overview | null, needs3d: boolean): ComfyReadiness {
  const no = (reason: string, fix: ComfyReadiness['fix']): ComfyReadiness => ({ available: false, reason, fix });
  if (!pipeline.enabled) return no('Workflow graphique désactivé.', 'workflow');
  if (!overview) return no('État de ComfyUI inconnu.', 'workflow');
  if (overview.comfyui.error) return no(`ComfyUI injoignable : ${overview.comfyui.error}`, 'workflow');
  const steps = [{ id: pipeline.textToImage, weights: !pipeline.checkpoint }, ...(needs3d ? [{ id: pipeline.imageTo3d, weights: true }] : [])];
  for (const step of steps) {
    const model = overview.catalog.find((entry) => entry.id === step.id);
    if (!model) return no(`Modèle inconnu : ${step.id}.`, 'workflow');
    if (model.missingNodes.length) return no(`Nœuds ComfyUI manquants pour ${model.label} : ${model.missingNodes.join(', ')}.`, 'workflow');
    if (step.weights && !model.installed) return no(`Poids de ${model.label} absents.`, 'models');
  }
  return { available: true, reason: null, fix: null };
}
