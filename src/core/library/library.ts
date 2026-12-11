import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dataDir, isInside, resolveInside } from '../paths';
import { collect } from './dependencies';

export type AssetType = 'model' | 'image' | 'sound' | 'fx';

export interface Asset {
  /** Chemin relatif à la bibliothèque. */
  id: string;
  name: string;
  type: AssetType;
  tags: string[];
  size: number;
  license?: string;
  source?: string;
}

export interface AssetNotes {
  tags?: string[];
  license?: string;
  source?: string;
}

const TYPES: Record<string, AssetType> = {
  '.gltf': 'model', '.glb': 'model', '.fbx': 'model', '.obj': 'model', '.blend': 'model',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.svg': 'image',
  '.wav': 'sound', '.ogg': 'sound', '.mp3': 'sound',
  '.tscn': 'fx', '.gdshader': 'fx',
};

const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Bibliothèque d'assets partagée entre les projets. Seul `publish` y écrit. */
export class AssetLibrary {
  readonly root: string;
  private readonly notesFile: string;

  constructor(root: string, store = dataDir) {
    this.root = realpathSync(root);
    this.notesFile = path.join(store, 'library-notes.json');
  }

  private notes(): Record<string, AssetNotes> {
    if (!existsSync(this.notesFile)) return {};
    return JSON.parse(readFileSync(this.notesFile, 'utf8')) as Record<string, AssetNotes>;
  }

  /** Ajoute étiquettes, licence ou source ; stockés hors de la bibliothèque. */
  annotate(id: string, notes: AssetNotes): void {
    const all = this.notes();
    const key = resolveInside(this.root, id);
    all[key] = { ...all[key], ...notes };
    mkdirSync(path.dirname(this.notesFile), { recursive: true });
    writeFileSync(this.notesFile, JSON.stringify(all, null, 2));
  }

  private asset(full: string, notes: Record<string, AssetNotes>): Asset | null {
    const type = TYPES[path.extname(full).toLowerCase()];
    if (!type) return null;
    const id = path.relative(this.root, full).split(path.sep).join('/');
    const extra = notes[full];
    return {
      id,
      name: path.parse(full).name,
      type,
      tags: [...new Set([...id.split('/').slice(0, -1), ...(extra?.tags ?? [])])],
      size: statSync(full).size,
      license: extra?.license,
      source: extra?.source,
    };
  }

  /** Un seul niveau : les sous-dossiers et les assets de `dir`, triés. */
  folder(dir = ''): { dirs: string[]; assets: Asset[] } {
    const notes = this.notes();
    const full = resolveInside(this.root, dir || '.');
    const dirs: string[] = [];
    const assets: Asset[] = [];
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) dirs.push(entry.name);
      else if (entry.isFile()) {
        const asset = this.asset(path.join(full, entry.name), notes);
        if (asset) assets.push(asset);
      }
    }
    return { dirs: dirs.sort((a, b) => a.localeCompare(b)), assets: assets.sort((a, b) => a.id.localeCompare(b.id)) };
  }

  list(): Asset[] {
    const notes = this.notes();
    const assets: Asset[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          const asset = this.asset(full, notes);
          if (asset) assets.push(asset);
        }
      }
    };
    walk(this.root);
    return assets.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Tous les mots de la requête doivent apparaître dans le chemin ou les étiquettes. */
  search(query = '', type?: AssetType): Asset[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.list().filter((asset) => {
      const text = `${asset.id} ${asset.tags.join(' ')}`.toLowerCase();
      return (!type || asset.type === type) && words.every((word) => text.includes(word));
    });
  }

  /** Copie l'asset et ses dépendances dans `assets/library/` du projet. */
  addToProject(id: string, projectDir: string): { path: string; missing: string[] } {
    const source = resolveInside(this.root, id);
    const { files, missing } = collect(source, this.root);
    const recordFile = path.join(projectDir, '.gamemaker/library.json');
    const record = existsSync(recordFile) ? (JSON.parse(readFileSync(recordFile, 'utf8')) as Record<string, string>) : {};
    for (const file of files) {
      const rel = path.relative(this.root, file);
      const target = resolveInside(projectDir, path.join('assets/library', rel));
      // Une copie existante (peut-être adaptée au projet) n'est jamais écrasée d'office.
      if (existsSync(target)) continue;
      mkdirSync(path.dirname(target), { recursive: true });
      if (/\.(tscn|tres)$/i.test(file)) {
        const rewritten = readFileSync(file, 'utf8').replaceAll(/path="res:\/\/(?!assets\/library\/)/g, 'path="res://assets/library/');
        writeFileSync(target, rewritten);
      } else {
        copyFileSync(file, target);
      }
      record[rel] = sha(file);
    }
    mkdirSync(path.dirname(recordFile), { recursive: true });
    writeFileSync(recordFile, JSON.stringify(record, null, 2));
    const inProject = `assets/library/${path.relative(this.root, source)}`;
    const log = resolveInside(projectDir, 'docs/ASSETS.md');
    mkdirSync(path.dirname(log), { recursive: true });
    if (!existsSync(log) || !readFileSync(log, 'utf8').includes(`\`${inProject}\``)) {
      appendFileSync(log, `- \`${inProject}\` (bibliothèque : ${id})\n`);
    }
    return { path: inProject, missing };
  }

  /** Fichiers du projet dont la version en bibliothèque a changé depuis la copie. */
  outdated(projectDir: string): string[] {
    const recordFile = path.join(projectDir, '.gamemaker/library.json');
    if (!existsSync(recordFile)) return [];
    const record = JSON.parse(readFileSync(recordFile, 'utf8')) as Record<string, string>;
    return Object.entries(record)
      .filter(([rel, hash]) => existsSync(path.join(projectDir, 'assets/library', rel))
        && existsSync(path.join(this.root, rel)) && sha(path.join(this.root, rel)) !== hash)
      .map(([rel]) => rel);
  }

  /** Publie un asset d'un projet dans la bibliothèque (action de l'utilisateur uniquement). */
  publish(projectDir: string, file: string, folder: string): string[] {
    const root = realpathSync(projectDir);
    const source = resolveInside(root, file);
    const destination = resolveInside(this.root, folder);
    const { files } = collect(source, root);
    return files.map((item) => {
      const rel = path.relative(path.dirname(source), item);
      const target = path.join(destination, rel);
      if (!isInside(this.root, target)) throw new Error(`Dépendance hors du dossier de l'asset : ${rel}`);
      if (existsSync(target)) throw new Error(`Existe déjà dans la bibliothèque : ${path.relative(this.root, target)}`);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(item, target);
      return path.relative(this.root, target);
    });
  }
}
