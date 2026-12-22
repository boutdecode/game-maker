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

/** Nombre de tokens lisible : 850, 4.2 k, 45 k, 1.2 M. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 10_000) return `${(tokens / 1000).toFixed(1)} k`;
  if (tokens < 999_500) return `${Math.round(tokens / 1000)} k`;
  return `${(tokens / 1_000_000).toFixed(1)} M`;
}

/** Durée lisible : 45 s, 3 min 05 s, 1 h 02 min. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, '0');
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${pad(seconds % 60)} s`;
  return `${Math.floor(seconds / 3600)} h ${pad(Math.floor(seconds / 60) % 60)} min`;
}

/** Taille de fichier lisible : « 4,7 Go », « 512 Mo ». */
export function formatBytes(bytes: number): string {
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('fr-FR', { maximumFractionDigits: unit >= 3 ? 1 : 0 })} ${units[unit]}`;
}

/** Images d'un collage, d'un dépôt ou d'un sélecteur, prêtes à être envoyées au service (`data` en base64). */
export function readImages(files: File[]): Promise<{ name: string; data: string }[]> {
  return Promise.all(files.map(async (file) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
    return { name: /\.[a-z0-9]+$/i.test(file.name) ? file.name : `image.${ext}`, data: btoa(binary) };
  }));
}
