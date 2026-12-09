import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot, dataDir } from '../paths';
import { prepareWiki, syncAgents } from '../wiki';
import { History } from './history';

export type GameKind = '2d' | '3d';

export interface Project {
  id: string;
  name: string;
  kind: GameKind;
  dir: string;
  openedAt: string;
}

export class ProjectRegistry {
  private readonly file: string;

  constructor(private readonly root = dataDir) {
    this.file = path.join(root, 'projects.json');
  }

  list(): Project[] {
    if (!existsSync(this.file)) return [];
    const projects = JSON.parse(readFileSync(this.file, 'utf8')) as Project[];
    return projects.sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  }

  private write(projects: Project[]): void {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(projects, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }

  private register(name: string, kind: GameKind, dir: string): Project {
    const project = { id: randomUUID(), name, kind, dir: path.resolve(dir), openedAt: new Date().toISOString() };
    this.write([...this.list().filter((p) => p.dir !== project.dir), project]);
    return project;
  }

  async create(name: string, kind: GameKind, dir: string): Promise<Project> {
    if (!name.trim() || /["\\\n]/.test(name)) throw new Error('Nom de projet invalide.');
    if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`Le dossier n'est pas vide : ${dir}`);
    cpSync(path.join(appRoot, 'templates', kind), dir, { recursive: true });
    renameSync(path.join(dir, 'gitignore'), path.join(dir, '.gitignore'));
    const config = path.join(dir, 'project.godot');
    writeFileSync(config, readFileSync(config, 'utf8').replace('__NAME__', name));
    prepareProject(dir);
    await initHistory(dir, 'chore: création du projet');
    return this.register(name, kind, dir);
  }

  /** Ajoute un projet Godot existant. */
  async import(dir: string, kind: GameKind): Promise<Project> {
    const config = path.join(dir, 'project.godot');
    if (!existsSync(config)) throw new Error(`Aucun project.godot dans ${dir}`);
    const name = /config\/name="([^"]*)"/.exec(readFileSync(config, 'utf8'))?.[1] ?? path.basename(dir);
    prepareProject(dir);
    await initHistory(dir, 'chore: import du projet');
    return this.register(name, kind, dir);
  }

  /** Cherche par identifiant, nom ou dossier. */
  find(key: string): Project | undefined {
    return this.list().find((p) => p.id === key || p.name === key || p.dir === path.resolve(key));
  }

  touch(id: string): void {
    this.write(this.list().map((p) => (p.id === id ? { ...p, openedAt: new Date().toISOString() } : p)));
  }

  /** Retire de la liste sans supprimer les fichiers. */
  remove(id: string): void {
    this.write(this.list().filter((p) => p.id !== id));
  }
}

/** Un échec de git n'empêche pas d'avoir le projet : l'ouverture réessaiera et le signalera. */
async function initHistory(dir: string, message: string): Promise<void> {
  try {
    await new History(dir).ensure(message);
  } catch (error) {
    console.warn(`Historique git : ${(error as Error).message}`);
  }
}

const DOCS: Record<string, string> = {
  'GDD.md': '# Game design\n',
  'TASKS.md': '# Tâches\n',
  'BUGS.md': '# Bugs\n',
  'ASSETS.md': '# Assets\n',
};

function prepareProject(dir: string): void {
  mkdirSync(path.join(dir, 'docs'), { recursive: true });
  // Créés d'avance pour que le bac à sable puisse les monter en lecture seule.
  for (const sub of ['.gamemaker', 'assets/external', 'assets/library']) {
    mkdirSync(path.join(dir, sub), { recursive: true });
  }
  for (const [name, content] of Object.entries(DOCS)) {
    const file = path.join(dir, 'docs', name);
    if (!existsSync(file)) writeFileSync(file, content);
  }
  prepareWiki(dir);
  syncAgents(dir);
}
