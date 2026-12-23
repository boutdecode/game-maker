/** Planches de sprites : disposition des images et ressource SpriteFrames de Godot. */

export interface SheetLayout {
  columns: number;
  rows: number;
  /** Taille d'une case (la plus grande image). */
  cell: { width: number; height: number };
  /** Marge entre les cases, en pixels. */
  spacing: number;
  width: number;
  height: number;
}

export function layoutSheet(count: number, cell: { width: number; height: number }, columns: number, spacing = 0): SheetLayout {
  if (count < 1) throw new Error('Aucune image.');
  const cols = Math.max(1, Math.min(count, Math.round(columns) || 1));
  const rows = Math.ceil(count / cols);
  return {
    columns: cols, rows, cell, spacing,
    width: cols * cell.width + (cols - 1) * spacing,
    height: rows * cell.height + (rows - 1) * spacing,
  };
}

/** Coin haut-gauche de la case `index`, ligne après ligne. */
export const cellOrigin = (layout: SheetLayout, index: number) => ({
  x: (index % layout.columns) * (layout.cell.width + layout.spacing),
  y: Math.floor(index / layout.columns) * (layout.cell.height + layout.spacing),
});

/** Ressource SpriteFrames (Godot 4) qui découpe la planche en une animation. */
export function spriteFramesTres(texture: string, layout: SheetLayout, count: number, options: { animation?: string; fps?: number; loop?: boolean } = {}): string {
  const name = (options.animation ?? 'default').replace(/[^\w-]/g, '_') || 'default';
  const fps = options.fps ?? 8;
  const lines = [`[gd_resource type="SpriteFrames" load_steps=${count + 2} format=3]`, '', `[ext_resource type="Texture2D" path="res://${texture}" id="1_sheet"]`, ''];
  for (let index = 0; index < count; index += 1) {
    const { x, y } = cellOrigin(layout, index);
    lines.push(`[sub_resource type="AtlasTexture" id="AtlasTexture_${index}"]`, 'atlas = ExtResource("1_sheet")', `region = Rect2(${x}, ${y}, ${layout.cell.width}, ${layout.cell.height})`, '');
  }
  const frames = Array.from({ length: count }, (_, index) => `{\n"duration": 1.0,\n"texture": SubResource("AtlasTexture_${index}")\n}`).join(', ');
  lines.push('[resource]', `animations = [{\n"frames": [${frames}],\n"loop": ${options.loop === false ? 'false' : 'true'},\n"name": &"${name}",\n"speed": ${Number.isFinite(fps) ? fps.toFixed(1) : '8.0'}\n}]`, '');
  return lines.join('\n');
}
