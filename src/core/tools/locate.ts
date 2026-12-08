import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { toolsDir } from '../paths';

export interface ToolPaths {
  godot: string;
  blender: string;
}

function locate(name: keyof ToolPaths, override?: string): string {
  const candidates = [
    override,
    process.env[`GAME_MAKER_${name.toUpperCase()}`],
    path.join(toolsDir, name, name),
    ...(process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, name)),
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error(`${name} introuvable. Lancez « npm run fetch-tools » ou indiquez son chemin.`);
  return realpathSync(found);
}

export function locateTools(overrides: Partial<ToolPaths> = {}): ToolPaths {
  return { godot: locate('godot', overrides.godot), blender: locate('blender', overrides.blender) };
}
