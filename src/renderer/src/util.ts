/** Message lisible d'une erreur renvoyée par le processus principal. */
export const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** Aperçu d'un asset : protocole gm-asset dans l'application, /asset/ en mode web. */
export const assetUrl = (host: 'project' | 'library', file: string) =>
  `${window.gm.web ? '/asset/' : 'gm-asset://'}${host}/${file.split('/').map(encodeURIComponent).join('/')}`;

export type AssetKind = 'model' | 'image' | 'sound' | 'text' | 'other';

export function kindOf(file: string): AssetKind {
  const extension = file.split('.').pop()?.toLowerCase() ?? '';
  if (['gltf', 'glb', 'fbx', 'blend'].includes(extension)) return 'model';
  if (['png', 'jpg', 'jpeg', 'webp', 'svg'].includes(extension)) return 'image';
  if (['wav', 'ogg', 'mp3'].includes(extension)) return 'sound';
  if (['gd', 'tscn', 'tres', 'godot', 'gdshader', 'json', 'md', 'py', 'txt', 'cfg', 'csv', 'gitignore'].includes(extension)) return 'text';
  return 'other';
}
