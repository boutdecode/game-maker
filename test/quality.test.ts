import { describe, expect, it } from 'vitest';
import { formatStats, qualityWarnings, type ModelStats } from '../src/core/tools/blender';

const base: ModelStats = {
  objects: [{ name: 'Cube', type: 'MESH', vertices: 8, triangles: 12 }],
  vertices: 8, triangles: 12, size: [1, 1, 1], min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1],
  materials: [], textures: [], animations: [],
};

describe('qualityWarnings', () => {
  it('ne signale rien pour un modèle sain posé sur sa base', () => {
    expect(qualityWarnings(base, 100)).toEqual([]);
    expect(formatStats(base)).not.toContain('À corriger');
  });

  it('signale les défauts de géométrie et d\'échelle', () => {
    const bad: ModelStats = { ...base, objects: [{ name: 'Cube', type: 'MESH', nonManifold: 4, flipped: true, scale: [2, 2, 2] }] };
    const text = qualityWarnings(bad).join('\n');
    expect(text).toContain('4 arête(s) non manifold');
    expect(text).toContain('normales inversées');
    expect(text).toContain('échelle non appliquée (2, 2, 2)');
  });

  it('signale une origine hors de la base et un budget dépassé', () => {
    const off: ModelStats = { ...base, min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
    expect(qualityWarnings(off).join()).toContain('Origine hors de la base');
    expect(qualityWarnings(base, 10).join()).toContain('Budget dépassé : 12 triangles pour 10');
    expect(formatStats(base, 10)).toContain('À corriger :');
  });
});
