/** Images de référence données par l'utilisateur : elles guident la direction artistique, sans faire partie du jeu. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MAX_ATTACHMENT } from './captures';
import { resolveInside } from './paths';
import { slugify } from './project/history';

export const REFERENCES_DIR = 'assets/source/references';
export const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Extension d'une image de référence ; un autre format est refusé, avant même d'être lu. */
export function referenceExtension(name: string): string {
  const extension = path.extname(name).toLowerCase();
  if (!Object.hasOwn(IMAGE_MIME, extension)) throw new Error('Image de référence attendue : .png, .jpg ou .webp.');
  return extension;
}

/** Enregistre l'image sous un nom libre et rend son chemin relatif au projet. */
export function saveReference(projectDir: string, name: string, data: Buffer): string {
  const extension = referenceExtension(name);
  if (data.length === 0) throw new Error('Image vide.');
  if (data.length > MAX_ATTACHMENT) throw new Error('Image trop grosse (10 Mio au plus).');
  const base = slugify(path.basename(name, path.extname(name))) || 'reference';
  let relative = `${REFERENCES_DIR}/${base}${extension}`;
  for (let index = 2; existsSync(path.join(projectDir, relative)); index += 1) relative = `${REFERENCES_DIR}/${base}_${index}${extension}`;
  const target = resolveInside(projectDir, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
  return relative;
}
