import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { findTexture } from '../core/library/dependencies';
import { resolveInside } from '../core/paths';
import type { Studio } from './studio';

export const TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary',
};

export const typeOf = (file: string) => TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

/**
 * Fichier désigné par un aperçu d'asset (`host` : project ou library, `pathname` encodé, commençant par « / »),
 * ou null s'il n'existe pas. Lève une erreur si le chemin sort du dossier.
 */
export async function assetFile(studio: Pick<Studio, 'projectRoot' | 'libraryRoot'>, host: string, pathname: string): Promise<string | null> {
  const root = host === 'project' ? studio.projectRoot() : host === 'library' ? await studio.libraryRoot() : null;
  if (!root) return null;
  const file = resolveInside(root, `.${decodeURIComponent(pathname)}`);
  if (existsSync(file) && statSync(file).isFile()) return file;
  // Un modèle venu d'ailleurs désigne souvent sa texture au mauvais endroit : on la cherche par son nom.
  const image = /\.(png|jpe?g|webp|bmp)$/i.test(file);
  return image ? findTexture(path.dirname(file), path.basename(file), realpathSync(root)) : null;
}
