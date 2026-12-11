import { existsSync, lstatSync, readdirSync, realpathSync, rmdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../paths';
import { PROTECTED_DIRS } from '../protected';

/** Un fichier et ceux que Godot et Blender y attachent (import, uid, données d'un glTF). */
export const companions = (files: string[]) => files.flatMap((file) => [
  file, `${file}.import`, `${file}.uid`, ...(file.endsWith('.gltf') ? [file.replace(/gltf$/, 'bin')] : []),
]);

export interface Deletion {
  deleted: string[];
  errors: string[];
}

/**
 * Supprime des fichiers du projet avec leurs compagnons, puis les dossiers qu'ils laissent vides (sauf les dossiers protégés).
 * Les dossiers eux-mêmes ne sont pas acceptés : on supprime fichier par fichier.
 */
export function deleteFiles(projectDir: string, files: string[]): Deletion {
  const root = realpathSync(projectDir);
  const rel = (target: string) => path.relative(root, target).split(path.sep).join('/');
  const result: Deletion = { deleted: [], errors: [] };
  const parents = new Set<string>();
  for (const file of files) {
    try {
      const target = resolveInside(projectDir, file);
      if (target === root) throw new Error(`On ne supprime pas la racine du projet : ${file}`);
      if (!existsSync(target)) throw new Error(`Fichier absent : ${file}`);
      if (lstatSync(target).isDirectory()) throw new Error(`${file} est un dossier : donne les fichiers à supprimer.`);
      for (const companion of companions([target])) {
        if (companion !== target && !existsSync(companion)) continue;
        rmSync(companion, { force: true });
        result.deleted.push(rel(companion));
      }
      parents.add(path.dirname(target));
    } catch (error) {
      result.errors.push((error as Error).message);
    }
  }
  for (const parent of parents) {
    for (let dir = parent; dir !== root && dir.startsWith(`${root}${path.sep}`); dir = path.dirname(dir)) {
      // Le bac à sable ne protège que les dossiers qui existent.
      if (PROTECTED_DIRS.includes(rel(dir)) || !existsSync(dir) || readdirSync(dir).length > 0) break;
      rmdirSync(dir);
    }
  }
  return result;
}
