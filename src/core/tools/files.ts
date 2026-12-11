import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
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
  pruneEmpty(root, parents);
  return result;
}

/** Supprime les dossiers laissés vides en remontant jusqu'à la racine (sauf les dossiers protégés). */
function pruneEmpty(root: string, parents: Iterable<string>): void {
  for (const parent of parents) {
    for (let dir = parent; dir !== root && dir.startsWith(`${root}${path.sep}`); dir = path.dirname(dir)) {
      // Le bac à sable ne protège que les dossiers qui existent.
      if (PROTECTED_DIRS.includes(relative(root, dir)) || !existsSync(dir) || readdirSync(dir).length > 0) break;
      rmdirSync(dir);
    }
  }
}

const relative = (root: string, target: string) => path.relative(root, target).split(path.sep).join('/');

/** Le chemin est un dossier protégé, ou en fait partie. */
function isProtected(root: string, target: string): boolean {
  const rel = relative(root, target);
  return PROTECTED_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`));
}

/** Fichiers sous un dossier (liens symboliques ignorés), chemins relatifs à `root`. */
function walk(root: string, dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isSymbolicLink() || isProtected(root, target)) return [];
    return entry.isDirectory() ? walk(root, target) : [relative(root, target)];
  });
}

/** Supprime des fichiers ou des dossiers entiers, avec les mêmes garde-fous que `deleteFiles`. */
export function deletePaths(projectDir: string, paths: string[]): Deletion {
  const root = realpathSync(projectDir);
  const files: string[] = [];
  const dirs: string[] = [];
  const errors: string[] = [];
  for (const item of paths) {
    try {
      const target = resolveInside(projectDir, item);
      if (target === root) throw new Error(`On ne supprime pas la racine du projet : ${item}`);
      if (isProtected(root, target)) throw new Error(`Dossier protégé : ${item}`);
      if (existsSync(target) && lstatSync(target).isDirectory()) {
        files.push(...walk(root, target));
        dirs.push(target);
      } else {
        files.push(item);
      }
    } catch (error) {
      errors.push((error as Error).message);
    }
  }
  // Les compagnons d'un fichier listé partent avec lui.
  const covered = new Set(files.flatMap((file) => companions([file]).slice(1)));
  const result = deleteFiles(projectDir, files.filter((file) => !covered.has(file)));
  result.errors.push(...errors);
  // Les dossiers qui n'avaient rien dedans ne sont pas visités par `deleteFiles`.
  for (const dir of dirs.sort((a, b) => b.length - a.length)) {
    if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
  }
  return result;
}

export interface Move {
  /** Fichiers déplacés (compagnons compris), à leur nouvel emplacement. */
  moved: string[];
  /** Fichiers texte dont les références `res://` ont été corrigées. */
  updated: string[];
  /** Nouveaux chemins des fichiers sources (sans compagnons), dont Godot doit refaire l'import. */
  sources: string[];
}

const REFERENCING = /\.(tscn|tres|gd|gdshader|gdshaderinc|godot|cfg|import|json|md)$/;
const SKIPPED_DIRS = new Set(['.godot', '.git', '.gamemaker', 'node_modules']);

function referencing(root: string, dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isSymbolicLink() || SKIPPED_DIRS.has(entry.name) || isProtected(root, target)) return [];
    if (entry.isDirectory()) return referencing(root, target);
    return REFERENCING.test(entry.name) ? [target] : [];
  });
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Déplace ou renomme un fichier ou un dossier avec ses compagnons, et corrige les références `res://`
 * des scènes, scripts et ressources. Le `.bin` d'un glTF garde son nom (le glTF le désigne par son nom).
 */
export function movePath(projectDir: string, from: string, to: string): Move {
  const root = realpathSync(projectDir);
  const source = resolveInside(projectDir, from);
  const target = resolveInside(projectDir, to);
  if (source === root || target === root) throw new Error('On ne déplace pas la racine du projet.');
  if (!existsSync(source)) throw new Error(`Introuvable : ${from}`);
  if (isProtected(root, source)) throw new Error(`Dossier protégé : ${from}`);
  if (isProtected(root, target)) throw new Error(`Dossier protégé : ${to}`);
  if (target === source) return { moved: [], updated: [], sources: [] };
  if (existsSync(target)) throw new Error(`Existe déjà : ${to}`);
  const directory = lstatSync(source).isDirectory();
  if (directory && target.startsWith(`${source}${path.sep}`)) throw new Error('Un dossier ne se déplace pas dans lui-même.');

  const pairs: [string, string][] = [];
  if (directory) {
    pairs.push([source, target]);
  } else {
    for (const companion of companions([source])) {
      if (companion !== source && !existsSync(companion)) continue;
      const kept = companion.endsWith('.bin') && source.endsWith('.gltf');
      const destination = kept ? path.join(path.dirname(target), path.basename(companion)) : companion.replace(source, target);
      if (existsSync(destination)) throw new Error(`Existe déjà : ${relative(root, destination)}`);
      pairs.push([companion, destination]);
    }
  }
  const sources = directory
    ? walk(root, source).filter((file) => !/\.(import|uid)$/.test(file)).map((file) => `${relative(root, target)}/${file.slice(relative(root, source).length + 1)}`)
    : [relative(root, target)];

  for (const [before, after] of pairs) {
    mkdirSync(path.dirname(after), { recursive: true });
    renameSync(before, after);
  }
  pruneEmpty(root, new Set(pairs.map(([before]) => path.dirname(before))));

  const oldRes = `res://${relative(root, source)}`;
  const newRes = `res://${relative(root, target)}`;
  const pattern = new RegExp(`${escapeRegExp(oldRes)}(?![\\w\\-.])`, 'g');
  const prefix = new RegExp(`${escapeRegExp(oldRes)}/`, 'g');
  const updated: string[] = [];
  for (const file of referencing(root, root)) {
    const text = readFileSync(file, 'utf8');
    const next = directory ? text.replace(prefix, `${newRes}/`).replace(pattern, newRes) : text.replace(pattern, newRes);
    if (next === text) continue;
    writeFileSync(file, next);
    updated.push(relative(root, file));
  }
  return { moved: pairs.map(([, after]) => relative(root, after)), updated, sources };
}
