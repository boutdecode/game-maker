import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { isInside, realTarget } from '../paths';

const IMAGE = /[^\\/\0"<>|*?:\r\n]{1,120}\.(?:png|jpe?g|tga|bmp|tif|tiff|webp|exr|hdr|dds)/gi;

const isFile = (file: string) => existsSync(file) && statSync(file).isFile();

/** Contenu trié d'un dossier, vide s'il n'est pas lisible. */
function list(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    return [];
  }
}

/** `dir` puis ses sous-dossiers, liens symboliques compris, sur `depth` niveaux. */
function folders(dir: string, depth: number): string[] {
  if (depth === 0) return [dir];
  const subs = list(dir).filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.'));
  return [dir, ...subs.flatMap((e) => folders(path.join(dir, e.name), depth - 1))];
}

/** La texture `name` d'un modèle rangé dans `dir`, sans sortir de `root`. */
export function findTexture(dir: string, name: string, root: string): string | null {
  const allowed = (file: string) => isFile(file) && isInside(root, realTarget(file));
  const dirs = [...folders(dir, 2), path.resolve(dir, '../textures'), path.resolve(dir, '../Textures')];
  const exact = dirs.map((d) => path.resolve(d, name)).find(allowed);
  if (exact) return exact;
  const wanted = name.toLowerCase();
  for (const d of dirs) {
    const match = list(d).find((e) => e.name.toLowerCase() === wanted);
    if (match && allowed(path.join(d, match.name))) return path.join(d, match.name);
  }
  return null;
}

/** Fichiers référencés directement par `file`, avec ceux qui manquent. */
function references(file: string, root: string): { found: string[]; missing: string[] } {
  const found: string[] = [];
  const missing: string[] = [];
  const dir = path.dirname(file);
  const add = (target: string, label: string) => {
    if (isFile(target) && isInside(root, realTarget(target))) found.push(target);
    else missing.push(label);
  };
  const extension = path.extname(file).toLowerCase();

  if (extension === '.gltf') {
    const gltf = JSON.parse(readFileSync(file, 'utf8')) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
    for (const { uri } of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) {
      if (uri && !uri.startsWith('data:')) add(path.resolve(dir, decodeURIComponent(uri)), uri);
    }
  } else if (extension === '.fbx') {
    // Les chemins de textures d'un FBX sont souvent ceux de la machine d'origine :
    // on cherche par nom de fichier à côté du modèle.
    const names = new Set(readFileSync(file).toString('latin1').match(IMAGE) ?? []);
    for (const name of names) {
      add(findTexture(dir, name, root) ?? path.resolve(dir, name), name);
    }
  } else if (extension === '.obj' || extension === '.mtl') {
    const pattern = extension === '.obj' ? /^mtllib\s+(.+)$/gm : /^map_\w+\s+(?:.*\s)?(\S+)$/gm;
    for (const match of readFileSync(file, 'utf8').matchAll(pattern)) {
      const name = match[1]!.trim();
      add(path.resolve(dir, name), name);
    }
  } else if (extension === '.tscn' || extension === '.tres') {
    for (const match of readFileSync(file, 'utf8').matchAll(/path="([^"]+)"/g)) {
      const ref = match[1]!;
      add(ref.startsWith('res://') ? path.resolve(root, ref.slice(6)) : path.resolve(dir, ref), ref);
    }
  }
  return { found, missing };
}

/** Le fichier et toutes ses dépendances, limités à `root`. */
export function collect(file: string, root: string): { files: string[]; missing: string[] } {
  const files = new Set<string>();
  const missing = new Set<string>();
  const queue = [file];
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (files.has(current)) continue;
    files.add(current);
    const refs = references(current, root);
    queue.push(...refs.found);
    refs.missing.forEach((name) => missing.add(name));
  }
  return { files: [...files], missing: [...missing] };
}
