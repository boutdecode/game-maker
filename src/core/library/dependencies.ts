import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { isInside, realTarget } from '../paths';

const IMAGE = /[^\\/\0"<>|*?:\r\n]{1,120}\.(?:png|jpe?g|tga|bmp|tif|tiff|webp|exr|hdr|dds)/gi;
const TEXTURE_DIRS = ['', 'textures', 'Textures', '../textures', '../Textures'];

/** Fichiers référencés directement par `file`, avec ceux qui manquent. */
function references(file: string, root: string): { found: string[]; missing: string[] } {
  const found: string[] = [];
  const missing: string[] = [];
  const dir = path.dirname(file);
  const add = (target: string, label: string) => {
    if (existsSync(target) && statSync(target).isFile() && isInside(root, realTarget(target))) found.push(target);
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
      const candidate = TEXTURE_DIRS.map((sub) => path.resolve(dir, sub, name)).find((p) => existsSync(p));
      add(candidate ?? path.resolve(dir, name), name);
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
