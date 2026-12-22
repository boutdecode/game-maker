/** Versions d'un asset tirées de l'historique git du projet. */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../paths';
import { git, gitBuffer } from '../project/git';

export interface AssetVersion {
  hash: string;
  /** Date du commit, en millisecondes. */
  date: number;
  subject: string;
}

const HASH = /^[0-9a-f]{7,40}$/;

/** Dossier hors git et hors lecture des agents où sont posées les copies des versions. */
export const VERSIONS_DIR = '.godot/gamemaker/versions';

/** Les commits qui ont modifié le fichier, du plus récent au plus ancien (renommages compris). */
export function assetVersions(dir: string, file: string, limit = 50): AssetVersion[] {
  resolveInside(dir, file);
  let output: string;
  try {
    output = git(dir, ['log', '--follow', `--max-count=${limit}`, '--format=%H%x09%at%x09%s', '--', file]);
  } catch {
    return [];
  }
  return output.split('\n').filter(Boolean).map((line) => {
    const [hash = '', date = '0', ...subject] = line.split('\t');
    return { hash, date: Number(date) * 1000, subject: subject.join('\t') };
  });
}

/** Chemin du fichier dans le commit donné : il a pu être renommé depuis. */
function pathAt(dir: string, file: string, hash: string): string {
  const names = git(dir, ['log', '--follow', '--format=%H', '--name-only', '--', file]).split('\n');
  for (let index = 0; index < names.length; index += 1) {
    if (names[index] !== hash) continue;
    const name = names.slice(index + 1).find((line) => line && !HASH.test(line));
    if (name) return name;
  }
  return file;
}

/** Contenu du fichier dans le commit donné. */
export function assetContent(dir: string, file: string, hash: string): Buffer {
  if (!HASH.test(hash)) throw new Error('Version inconnue.');
  resolveInside(dir, file);
  try {
    return gitBuffer(dir, ['show', `${hash}:${pathAt(dir, file, hash)}`]);
  } catch {
    throw new Error(`${file} n’existe pas dans cette version.`);
  }
}

/** Copie la version dans VERSIONS_DIR pour l'aperçu, et rend son chemin dans le projet. */
export function stageVersion(dir: string, file: string, hash: string): string {
  const data = assetContent(dir, file, hash);
  const relative = `${VERSIONS_DIR}/${hash}/${path.basename(file)}`;
  const target = resolveInside(dir, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
  return relative;
}

/** Remet le fichier dans l'état de la version donnée ; le commit est à la charge de l'appelant. */
export function restoreVersion(dir: string, file: string, hash: string): void {
  const data = assetContent(dir, file, hash);
  const target = resolveInside(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
}
