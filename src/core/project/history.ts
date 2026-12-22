import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, gitAsync } from './git';

/** Une ligne de `git log --graph` : un commit, ou seulement des traits de liaison. */
export interface HistoryLine {
  graph: string;
  commit?: { hash: string; author: string; date: string; refs: string; subject: string };
}

export interface Branches {
  /** Nul en HEAD détachée. */
  current: string | null;
  all: string[];
  /** Branche principale (main, à défaut master), si elle existe. */
  main: string | null;
}

export interface CommitDetail {
  hash: string;
  author: string;
  date: string;
  message: string;
  files: { status: string; path: string }[];
  patch: string;
  truncated: boolean;
}

/** Nom lisible pour une branche ou un dossier : minuscules, sans accents, avec des tirets. */
export const slugify = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^()]+\))?!?: \S/;
/** D'après le premier mot d'une demande ; à défaut, elle ajoute quelque chose au jeu. */
const TYPES: [RegExp, string][] = [
  [/^(corrig|r[ée]par|r[ée]sou|d[ée]bug|bug|fix)/i, 'fix'],
  [/^(document|doc\b)/i, 'docs'],
  [/^(refactor|r[ée]organis|renomm|nettoi|simplifi)/i, 'refactor'],
  [/^(optimis|acc[ée]l[èe]r)/i, 'perf'],
  [/^test/i, 'test'],
];

/** Message Conventional Commits d'une demande libre ; un message déjà conforme est gardé tel quel. */
export function conventional(request: string): string {
  const text = request.trim().replace(/[\s.]+$/, '');
  if (CONVENTIONAL.test(text)) return text;
  const type = TYPES.find(([pattern]) => pattern.test(text))?.[1] ?? 'feat';
  // Les sigles (HUD, PNJ…) gardent leur majuscule.
  const description = /^\p{Lu}(?!\p{Lu})/u.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;
  return `${type}: ${description || 'demande'}`;
}

const MAX_PATCH = 200_000;
/** Les variantes du studio d'assets sont des essais : hors de l'historique. */
const EXCLUDED = ['.gamemaker/', '.godot/', '/build/', '/assets/source/variants/', '/assets/source/audio/variants/'];
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];
const FALLBACK = {
  GIT_AUTHOR_NAME: 'Game Maker', GIT_AUTHOR_EMAIL: 'gamemaker@localhost',
  GIT_COMMITTER_NAME: 'Game Maker', GIT_COMMITTER_EMAIL: 'gamemaker@localhost',
};

/**
 * Historique visible du projet, dans son dépôt git (celui de l'utilisateur s'il en a déjà un).
 * Rien n'est jamais poussé.
 */
export class History {
  constructor(private readonly dir: string) {}

  private git(args: string[], env?: NodeJS.ProcessEnv): string {
    return git(this.dir, ['--literal-pathspecs', ...args], env);
  }

  private gitAsync(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
    return gitAsync(this.dir, ['--literal-pathspecs', ...args], env);
  }

  private succeeds(args: string[]): boolean {
    try {
      this.git(args);
      return true;
    } catch {
      return false;
    }
  }

  private gitPath(name: string): string {
    return path.resolve(this.dir, this.git(['rev-parse', '--git-path', name]));
  }

  /** Un dépôt parent n'est repris que s'il suit déjà des fichiers du projet. */
  private hasRepository(): boolean {
    if (existsSync(path.join(this.dir, '.git'))) return true;
    return this.succeeds(['rev-parse', '--show-toplevel']) && this.git(['ls-files', '--', '.']) !== '';
  }

  /** Crée au besoin le dépôt et son premier commit. */
  async ensure(message = 'chore: création du projet'): Promise<void> {
    const created = !this.hasRepository();
    if (created) this.git(['init', '--quiet', '--initial-branch=main']);
    this.exclude();
    // Sans aucun commit, une création précédente a pu s'interrompre après `init`.
    if (created || !this.succeeds(['rev-parse', '--quiet', '--verify', 'HEAD'])) await this.record(message, ['.']);
  }

  /** Sans toucher au .gitignore de l'utilisateur. */
  private exclude(): void {
    const file = this.gitPath('info/exclude');
    const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const lines = content.split('\n');
    const missing = EXCLUDED.filter((line) => !lines.includes(line));
    if (!missing.length) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${content}${content && !content.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
  }

  /** Commite le projet, ou seulement les chemins donnés. Rend faux s'il n'y avait rien à faire. */
  async commit(message: string, files: string | string[] = '.'): Promise<boolean> {
    await this.ensure();
    return this.record(message, typeof files === 'string' ? [files] : await this.existing(files));
  }

  /** Parmi des chemins, ceux que git peut commiter : un fichier réservé n'a pas forcément été écrit. */
  private async existing(files: string[]): Promise<string[]> {
    if (!files.length) return [];
    const found = await this.gitAsync(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...files]);
    return [...new Set(found.split('\0').filter(Boolean))];
  }

  private async record(message: string, files: string[]): Promise<boolean> {
    // Sans chemin, git commiterait tout.
    if (!files.length) return false;
    // Un merge, un rebase ou une HEAD détachée appartiennent à l'utilisateur : on n'y touche pas.
    if (!this.succeeds(['symbolic-ref', '--quiet', 'HEAD'])) return false;
    if (IN_PROGRESS.some((name) => existsSync(this.gitPath(name)))) return false;
    if (await this.gitAsync(['ls-files', '--unmerged']) !== '') return false;
    if (await this.gitAsync(['status', '--porcelain', '--untracked-files=all', '--', ...files]) === '') return false;
    await this.gitAsync(['add', '-A', '--', ...files]);
    await this.gitAsync(['commit', '--quiet', '-m', message.trim() || 'chore: modifications', '--', ...files], this.identity());
    return true;
  }

  branches(): Branches {
    if (!this.hasRepository()) return { current: null, all: [], main: null };
    let current: string | null = null;
    try {
      current = this.git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
    } catch {
      // HEAD détachée.
    }
    const all = this.git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
    const names = all ? all.split('\n') : [];
    return { current, all: names, main: ['main', 'master'].find((name) => names.includes(name)) ?? null };
  }

  switchTo(branch: string): void {
    if (!this.branches().all.includes(branch)) throw new Error(`Branche inconnue : ${branch}`);
    this.git(['switch', '--quiet', '--no-guess', branch]);
  }

  /** Crée la branche d'un développement à partir de la branche courante, et s'y place. */
  async createBranch(plan: string): Promise<string> {
    await this.ensure();
    // Le premier titre ou la première ligne qui dit quelque chose du travail.
    const title = plan.split('\n').map(slugify).find((slug) => slug && slug !== 'plan') ?? 'developpement';
    const base = `plan/${title.slice(0, 40).replace(/-$/, '')}`;
    const { all } = this.branches();
    let name = base;
    for (let n = 2; all.includes(name); n++) name = `${base}-${n}`;
    this.git(['switch', '--quiet', '-c', name]);
    return name;
  }

  private identity(): NodeJS.ProcessEnv {
    return this.succeeds(['config', 'user.name']) && this.succeeds(['config', 'user.email']) ? {} : FALLBACK;
  }

  /**
   * Fusionne la branche courante dans la principale et s'y place. En cas de conflit,
   * tout est remis comme avant : la résolution se fait hors de l'application.
   */
  merge(): { branch: string; into: string } {
    const { current, main } = this.branches();
    if (!main) throw new Error('Aucune branche main.');
    if (!current || current === main) throw new Error('Placez-vous sur la branche à fusionner.');
    if (this.git(['status', '--porcelain', '--', '.']) !== '') throw new Error('Des modifications ne sont pas commitées : fusion impossible.');
    this.switchTo(main);
    try {
      // Toujours un commit de fusion, pour que la branche reste visible dans l'arbre.
      this.git(['merge', '--quiet', '--no-ff', '-m', `chore: fusion de ${current}`, current], this.identity());
    } catch (error) {
      const conflicts = this.git(['diff', '--name-only', '--diff-filter=U']);
      if (this.succeeds(['rev-parse', '--quiet', '--verify', 'MERGE_HEAD'])) this.git(['merge', '--abort']);
      this.switchTo(current);
      throw conflicts
        ? new Error(`Conflit, fusion annulée. Fichiers à départager : ${conflicts.split('\n').join(', ')}`)
        : error;
    }
    return { branch: current, into: main };
  }

  /** Du plus récent au plus ancien, toutes branches confondues. */
  log(limit = 200): HistoryLine[] {
    if (!this.hasRepository() || !this.succeeds(['rev-parse', '--quiet', '--verify', 'HEAD'])) return [];
    const out = this.git([
      'log', '--graph', '--no-color', `--max-count=${limit}`, '--format=%x00%H%x00%an%x00%aI%x00%D%x00%s',
      '--branches', '--remotes', '--tags', 'HEAD', '--',
    ]);
    return out.split('\n').map((line) => {
      const [graph = '', hash, author = '', date = '', refs = '', subject = ''] = line.split('\0');
      return hash ? { graph, commit: { hash, author, date, refs, subject } } : { graph };
    });
  }

  show(hash: string): CommitDetail {
    if (!/^[0-9a-f]{40,64}$/.test(hash)) throw new Error('Commit inconnu.');
    const show = (...args: string[]) =>
      this.git(['show', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--diff-merges=first-parent', ...args, hash, '--']);
    const [author = '', date = '', message = ''] = this.git(['show', '--no-patch', '--format=%an%x00%aI%x00%B', hash, '--']).split('\0');
    const names = show('--format=', '--name-status', '-z').split('\0');
    const files: CommitDetail['files'] = [];
    for (let i = 0; i + 1 < names.length; i += 2) files.push({ status: names[i]!.trim(), path: names[i + 1]! });
    let patch = '';
    let truncated = false;
    try {
      patch = show('--format=', '--patch');
    } catch {
      truncated = true; // Diff plus gros que le tampon.
    }
    if (patch.length > MAX_PATCH) {
      patch = patch.slice(0, MAX_PATCH);
      truncated = true;
    }
    return { hash, author, date, message: message.trim(), files, patch, truncated };
  }
}

/** Commit qui ne fait jamais échouer l'action en cours. */
export async function saveHistory(
  dir: string, message: string, report: (text: string) => void = console.warn, files?: string | string[],
): Promise<boolean> {
  try {
    return await new History(dir).commit(message, files);
  } catch (error) {
    report(`Historique git : ${(error as Error).message}`);
    return false;
  }
}
