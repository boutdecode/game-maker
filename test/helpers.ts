import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProjectRegistry, type GameKind } from '../src/core/project/registry';

export const temp = (prefix = 'gm-test-') => mkdtempSync(path.join(tmpdir(), prefix));

export function newProject(kind: GameKind = '3d') {
  const registry = new ProjectRegistry(temp('gm-data-'));
  return registry.create('Essai', kind, path.join(temp(), 'jeu'));
}
