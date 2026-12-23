import type { RoleId } from '../../../shared/api';
import { PROTECTED_DIRS } from '../../../core/protected';
import { kindOf } from '../util';

export type Category = 'sprites' | 'textures' | 'models' | 'sounds';

export const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'sprites', label: 'Sprites' },
  { id: 'textures', label: 'Textures' },
  { id: 'models', label: 'Modèles' },
  { id: 'sounds', label: 'Sons' },
];

/** Dossiers de travail : sources, références et variantes ne sont montrés qu'à la demande. */
export const SOURCES = 'assets/source/';

/** Catégorie d'un fichier de assets/, ou null s'il n'en a pas. */
export function categoryOf(file: string): Category | null {
  if (!file.startsWith('assets/') || file.endsWith('/')) return null;
  const kind = kindOf(file);
  if (kind === 'model' && !/\.blend$/i.test(file)) return 'models';
  if (kind === 'sound') return 'sounds';
  if (kind === 'image') return /(^|\/)(textures?|materials?)\//i.test(file) ? 'textures' : 'sprites';
  return null;
}

/** Agent chargé des retouches d'un asset. */
export const roleOf = (file: string): RoleId => (kindOf(file) === 'sound' ? 'sound' : 'artist');

export const fileName = (file: string) => file.split('/').pop() ?? file;

/** Original importé ou venu de la bibliothèque : les agents n'y écrivent pas. */
export const isProtected = (file: string) => PROTECTED_DIRS.some((dir) => file.startsWith(`${dir}/`));
