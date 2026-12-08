import { copyFileSync, existsSync, mkdirSync, realpathSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../paths';
import { collect } from './dependencies';

/** Importe un asset venu de l'extérieur (FBX, glTF, image, son) avec ses textures. */
export function importExternal(file: string, projectDir: string): { path: string; missing: string[] } {
  const source = realpathSync(file);
  // Les textures peuvent être dans un dossier voisin de celui du modèle.
  const base = path.dirname(path.dirname(source));
  const { files, missing } = collect(source, base);
  const name = path.parse(source).name;
  let folder = name;
  for (let i = 2; existsSync(path.join(projectDir, 'assets/external', folder)); i++) folder = `${name}-${i}`;
  let main = '';
  for (const item of files) {
    // Les dépendances situées au-dessus du modèle sont ramenées à côté de lui.
    const rel = path.relative(path.dirname(source), item);
    const flat = rel.startsWith('..') ? path.join(path.basename(path.dirname(item)), path.basename(item)) : rel;
    const target = resolveInside(projectDir, path.join('assets/external', folder, flat));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(item, target);
    if (item === source) main = `assets/external/${folder}/${flat}`;
  }
  mkdirSync(path.join(projectDir, 'docs'), { recursive: true });
  appendFileSync(resolveInside(projectDir, 'docs/ASSETS.md'), `- \`${main}\` (importé)\n`);
  return { path: main, missing };
}
