import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { appRoot, resolveInside } from '../paths';
import { sandboxed } from '../sandbox';
import type { RunReport } from './godot';
import type { PsxOptions } from '../models/pipeline';

const scriptsDir = path.join(appRoot, 'src/core/tools/blender');

/** Vues de `blender_preview`, dans l'ordre où la planche les range. */
export const VIEWS = ['front', 'back', 'left', 'right', 'top', 'three_quarter'] as const;
export type View = (typeof VIEWS)[number];

export interface ModelStats {
  objects: { name: string; type: string; vertices?: number; triangles?: number; materials?: string[]; bones?: number;
    nonManifold?: number; flipped?: boolean; scale?: [number, number, number] }[];
  vertices: number;
  triangles: number;
  size: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
  materials: string[];
  textures: string[];
  animations: { name: string; frames: [number, number] }[];
}

export interface ModelReport extends RunReport {
  stats?: ModelStats;
}

/** Résumé lisible des statistiques, axes de Blender (Z vers le haut, l'avant vers -Y). */
export function formatStats(stats: ModelStats, budget?: number): string {
  const vector = (v: number[]) => `(${v.join(', ')})`;
  const meshes = stats.objects.filter((o) => o.triangles !== undefined);
  const lines = [
    `Taille (X, Y, Z ; Z vers le haut) : ${vector(stats.size)} m, de ${vector(stats.min)} à ${vector(stats.max)}`,
    `${stats.triangles} triangles, ${stats.vertices} sommets, ${meshes.length} maillage(s) sur ${stats.objects.length} objet(s)`,
    ...stats.objects.slice(0, 30).map((o) => `- ${o.name} (${o.type})${o.triangles !== undefined ? ` : ${o.triangles} triangles` : ''}`
      + `${o.materials?.length ? `, matériaux ${o.materials.join(', ')}` : ''}${o.bones ? ` : ${o.bones} os` : ''}`),
    ...(stats.objects.length > 30 ? [`… et ${stats.objects.length - 30} objet(s) de plus`] : []),
    `Matériaux : ${stats.materials.join(', ') || 'aucun'}`,
    `Textures : ${stats.textures.join(', ') || 'aucune'}`,
    `Animations : ${stats.animations.map((a) => `${a.name} [${a.frames.join('-')}]`).join(', ') || 'aucune'}`,
  ];
  const warnings = qualityWarnings(stats, budget);
  if (warnings.length) lines.push('À corriger :', ...warnings.map((w) => `- ${w}`));
  return lines.join('\n');
}

/** Défauts à corriger avant d'utiliser le modèle : géométrie, échelle, origine, budget de triangles. */
export function qualityWarnings(stats: ModelStats, budget?: number): string[] {
  const warnings: string[] = [];
  for (const o of stats.objects) {
    if (o.nonManifold) warnings.push(`${o.name} : ${o.nonManifold} arête(s) non manifold (trous ou faces isolées).`);
    if (o.flipped) warnings.push(`${o.name} : normales inversées (volume négatif).`);
    if (o.scale) warnings.push(`${o.name} : échelle non appliquée (${o.scale.join(', ')}).`);
  }
  const [minX, minY, minZ] = stats.min;
  const [maxX, maxY] = stats.max;
  if (stats.triangles > 0 && (Math.abs(minZ) > 0.01 || Math.abs((minX + maxX) / 2) > 0.01 || Math.abs((minY + maxY) / 2) > 0.01)) {
    warnings.push(`Origine hors de la base : le modèle devrait être centré en X et Y, avec son point le plus bas à Z = 0 (bas actuel : ${minZ}).`);
  }
  if (budget !== undefined && stats.triangles > budget) {
    warnings.push(`Budget dépassé : ${stats.triangles} triangles pour ${budget} au plus.`);
  }
  return warnings;
}

export class Blender {
  constructor(private readonly binary: string, private readonly projectDir: string) {}

  private async run(wrapper: string, args: string[], output: string): Promise<RunReport> {
    const started = Date.now();
    const result = await sandboxed(this.binary, [
      '--background', '--factory-startup', '--python-exit-code', '1',
      '--python', path.join(scriptsDir, wrapper), '--', ...args,
    ], {
      projectDir: this.projectDir,
      readOnly: [path.dirname(this.binary), scriptsDir],
      timeoutMs: 300_000,
    });
    const produced = existsSync(output) && statSync(output).mtimeMs >= started - 1000;
    const ok = result.code === 0 && !result.timedOut && produced;
    const log = result.output.slice(-6000);
    return { ok, errors: ok ? [] : [result.timedOut ? 'Délai dépassé.' : 'Blender a échoué, voir le journal.'], log };
  }

  /** `output` en .gltf (modèle) ou .png (sprite rendu de face). */
  build(script: string, output: string, size = 256): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('build.py', [resolveInside(this.projectDir, script), target, String(size)], target);
  }

  /** Rend le modèle (de trois quarts, ou une planche des vues données) et relève ses statistiques. */
  async preview(model: string, output: string, views: View[] = []): Promise<ModelReport> {
    const target = resolveInside(this.projectDir, output);
    const statsFile = resolveInside(this.projectDir, '.godot/gamemaker/stats.json');
    rmSync(statsFile, { force: true });
    const report = await this.run('preview.py', [resolveInside(this.projectDir, model), target, views.join(','), statsFile], target);
    return { ...report, stats: readStats(statsFile) };
  }

  /** Statistiques du modèle, sans rendu. */
  async inspect(model: string): Promise<ModelReport> {
    const statsFile = resolveInside(this.projectDir, '.godot/gamemaker/stats.json');
    rmSync(statsFile, { force: true });
    const report = await this.run('stats.py', [resolveInside(this.projectDir, model), statsFile], statsFile);
    return { ...report, stats: readStats(statsFile) };
  }

  /** Charge un modèle existant, applique le script de retouche, puis exporte vers `output` (.gltf ou .png). */
  edit(model: string, script: string, output: string, size = 256): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('edit.py', [resolveInside(this.projectDir, model), resolveInside(this.projectDir, script), target, String(size)], target);
  }

  /** Image calculée par un script ; `preview` est la version à regarder (damier, répétition). */
  image(script: string, output: string, preview: string, tile = false): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('image.py', [
      resolveInside(this.projectDir, script), target, resolveInside(this.projectDir, preview), tile ? '1' : '0',
    ], target);
  }

  /** Traitement PSX d'un modèle généré : décimation, UV, textures réduites, couleurs aux sommets ; sortie .glb ou .gltf. */
  psx(model: string, output: string, options: PsxOptions): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('psx.py', [
      resolveInside(this.projectDir, model), target, String(options.triangles), String(options.textureSize),
      options.vertexColors ? '1' : '0', options.uv ? '1' : '0',
    ], target);
  }

  /** Convertit un maillage (.obj, .ply, .stl…) en .glb ou .gltf. */
  convert(model: string, output: string): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('convert.py', [resolveInside(this.projectDir, model), target], target);
  }

  audio(script: string, output: string): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('audio.py', [resolveInside(this.projectDir, script), target], target);
  }
}

function readStats(file: string): ModelStats | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ModelStats;
  } catch {
    return undefined;
  }
}
