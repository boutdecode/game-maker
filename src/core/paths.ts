import { existsSync, realpathSync, lstatSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Racine du dépôt de l'IDE (gabarits et scripts Blender). */
export const appRoot = process.env.GAME_MAKER_ROOT
  ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const toolsDir = process.env.GAME_MAKER_TOOLS ?? path.join(homedir(), '.local/share/game-maker');
export const dataDir = process.env.GAME_MAKER_DATA ?? path.join(homedir(), '.config/game-maker');

export function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

/** Résout les liens symboliques, y compris pour un chemin qui n'existe pas encore. */
export function realTarget(target: string, depth = 0): string {
  if (depth > 40) throw new Error(`Trop de liens symboliques : ${target}`);
  if (existsSync(target)) return realpathSync(target);
  let stat;
  try {
    stat = lstatSync(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realTarget(parent, depth + 1), path.basename(target));
  }
  // Lien symbolique cassé : on suit sa destination.
  if (stat.isSymbolicLink()) {
    return realTarget(path.resolve(path.dirname(target), readlinkSync(target)), depth + 1);
  }
  return target;
}

/** Chemin absolu garanti à l'intérieur de `root`, sinon une erreur. */
export function resolveInside(root: string, candidate: string): string {
  const realRoot = realpathSync(root);
  const target = realTarget(path.resolve(realRoot, candidate));
  if (!isInside(realRoot, target)) throw new Error(`Chemin hors du projet : ${candidate}`);
  return target;
}
