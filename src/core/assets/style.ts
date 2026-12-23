/** Style partagé des assets du projet, dans assets/source/style.json : lu par le studio et par les agents. */

export interface AssetStyle {
  /** Couleurs en #rrggbb. */
  palette: string[];
  /** Ajouté aux prompts ComfyUI (en anglais) et cité aux agents. */
  prompt: string;
  /** Images de référence du projet. */
  references: string[];
  /** Taille des sprites, en pixels (côté), si le jeu en impose une. */
  spriteSize?: number;
}

export const STYLE_FILE = 'assets/source/style.json';

export const EMPTY_STYLE: AssetStyle = { palette: [], prompt: '', references: [] };

const HEX = /^#[0-9a-f]{6}$/i;

/** Style vérifié ; ce qui est invalide est écarté plutôt que refusé pour un fichier lu, refusé pour un enregistrement. */
export function checkStyle(value: unknown, strict = true): AssetStyle {
  const input = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof AssetStyle, unknown>>;
  const fail = (message: string) => { if (strict) throw new Error(message); };
  const palette = Array.isArray(input.palette) ? input.palette.filter((color): color is string => typeof color === 'string') : [];
  const bad = palette.find((color) => !HEX.test(color));
  if (bad) fail(`Couleur invalide : ${bad}`);
  if (palette.length > 64) fail('64 couleurs au plus.');
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim().slice(0, 1000) : '';
  const references = Array.isArray(input.references) ? input.references.filter((file): file is string => typeof file === 'string') : [];
  const outside = references.find((file) => !file.startsWith('assets/') || file.split('/').includes('..'));
  if (outside) fail(`Référence hors de assets/ : ${outside}`);
  const size = input.spriteSize === undefined || input.spriteSize === null || input.spriteSize === '' ? undefined : Math.round(Number(input.spriteSize));
  if (size !== undefined && (!Number.isFinite(size) || size < 4 || size > 2048)) fail('Taille de sprite attendue entre 4 et 2048 px.');
  return {
    palette: [...new Set(palette.filter((color) => HEX.test(color)).map((color) => color.toLowerCase()))].slice(0, 64),
    prompt,
    references: references.filter((file) => file.startsWith('assets/') && !file.split('/').includes('..')),
    ...(size !== undefined && Number.isFinite(size) && size >= 4 && size <= 2048 ? { spriteSize: size } : {}),
  };
}

export const isEmptyStyle = (style: AssetStyle) => !style.palette.length && !style.prompt && !style.references.length && !style.spriteSize;

/** Prompt ComfyUI complété par le style. */
export const styledPrompt = (prompt: string, style: AssetStyle) => (style.prompt ? `${prompt.trim()}, ${style.prompt}` : prompt.trim());

/** Ligne ajoutée aux demandes faites aux agents depuis le studio. */
export function styleNote(style: AssetStyle): string {
  if (isEmptyStyle(style)) return '';
  const parts = [
    style.palette.length ? `palette ${style.palette.join(' ')}` : '',
    style.spriteSize ? `sprites de ${style.spriteSize} px` : '',
    style.prompt ? `« ${style.prompt} »` : '',
    style.references.length ? `références ${style.references.join(', ')} (regarde-les)` : '',
  ].filter(Boolean);
  return `Respecte le style du projet (${STYLE_FILE}) : ${parts.join(' ; ')}.`;
}
