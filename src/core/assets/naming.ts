/** Noms des variantes du studio d'assets ; sans accès disque : l'interface s'en sert aussi. */

const SOUND = /\.(wav|ogg|mp3)$/i;

const slug = (name: string) =>
  name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9-]+/g, '_').replace(/^_+|_+$/g, '') || 'asset';

const baseName = (file: string) => (file.split('/').pop() ?? file).replace(/\.[^.]*$/, '');

/** Racines des variantes : celle des sons appartient au Sound designer. */
export const VARIANT_ROOTS = ['assets/source/variants/', 'assets/source/audio/variants/'] as const;

/** Dossier des variantes d'un asset. */
export function variantsDir(target: string): string {
  const root = SOUND.test(target) ? VARIANT_ROOTS[1] : VARIANT_ROOTS[0];
  return `${root}${slug(baseName(target))}`;
}

/** Demande à l'agent quand ComfyUI ne sert pas : N essais posés dans le dossier des variantes. */
export function agentVariantsRequest(target: string, count: number, description: string, extension: string): string {
  const dir = variantsDir(target);
  return [
    `Propose ${count} variantes de ${target}, différentes entre elles (forme, couleurs, détails), pour que je choisisse.`,
    `Écris-les dans ${dir}/ : ${Array.from({ length: count }, (_, index) => `v${index + 1}.${extension}`).join(', ')}.`,
    `Ne modifie pas ${target} lui-même, et ne note pas ces essais dans docs/ASSETS.md.`,
    description.trim() ? `\nIndications : ${description.trim()}` : '',
  ].join('\n');
}

