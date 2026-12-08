import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git } from './git';
import { History } from './history';

const PREFIX = 'refs/gamemaker/undo/';

/**
 * Points de sauvegarde dans un dépôt git à part (.gamemaker/checkpoints.git) :
 * le dépôt de l'utilisateur, s'il y en a un, n'est jamais touché.
 */
export class Checkpoints {
  private readonly gitDir: string;

  constructor(private readonly dir: string) {
    this.gitDir = path.join(dir, '.gamemaker/checkpoints.git');
    if (!existsSync(this.gitDir)) {
      mkdirSync(path.dirname(this.gitDir), { recursive: true });
      this.git(['init', '--quiet']);
    }
    // Réécrit à chaque fois : les projets déjà ouverts profitent des nouvelles exclusions.
    mkdirSync(path.join(this.gitDir, 'info'), { recursive: true });
    writeFileSync(path.join(this.gitDir, 'info/exclude'), '.gamemaker/\n.godot/\n/build/\n');
  }

  private git(args: string[], env: NodeJS.ProcessEnv = {}): string {
    return git(this.dir, args, {
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.dir,
      GIT_AUTHOR_NAME: 'Game Maker',
      GIT_AUTHOR_EMAIL: 'gamemaker@localhost',
      GIT_COMMITTER_NAME: 'Game Maker',
      GIT_COMMITTER_EMAIL: 'gamemaker@localhost',
      ...env,
    });
  }

  private withIndex<T>(run: (env: NodeJS.ProcessEnv) => T): T {
    const index = path.join(this.gitDir, `gamemaker-index-${process.pid}`);
    try {
      return run({ GIT_INDEX_FILE: index });
    } finally {
      rmSync(index, { force: true });
    }
  }

  private snapshot(label: string): string {
    return this.withIndex((env) => {
      this.git(['add', '-A'], env);
      const tree = this.git(['write-tree'], env);
      return this.git(['commit-tree', tree, '-m', label], env);
    });
  }

  /** La branche est notée dans le nom de la référence : `<id>/<branche>`. */
  save(label: string): void {
    const commit = this.snapshot(label);
    const id = `${Date.now()}-${String(this.all().length).padStart(5, '0')}`;
    const branch = new History(this.dir).branches().current;
    this.git(['update-ref', PREFIX + id + (branch ? `/${branch}` : ''), commit]);
  }

  /** Renomme le dernier point de sauvegarde de la branche, partagé par des demandes parallèles. */
  relabel(label: string): void {
    const last = this.list()[0];
    if (!last) return;
    this.git(['update-ref', last.ref, this.git(['commit-tree', `${last.ref}^{tree}`, '-m', label])]);
  }

  private all(): { ref: string; label: string }[] {
    const out = this.git(['for-each-ref', '--sort=-refname', '--format=%(refname)%09%(subject)', PREFIX]);
    return out ? out.split('\n').map((line) => {
      const [ref = '', label = ''] = line.split('\t');
      return { ref, label };
    }) : [];
  }

  /**
   * Ceux de la branche courante, du plus récent au plus ancien : restaurer celui d'une autre
   * branche écraserait les fichiers avec les siens.
   */
  list(): { ref: string; label: string }[] {
    const current = new History(this.dir).branches().current ?? '';
    return this.all().filter(({ ref }) => {
      const [, ...branch] = ref.slice(PREFIX.length).split('/');
      return !branch.length || branch.join('/') === current;
    });
  }

  /** Oublie ceux de la branche courante, quand elle a avancé autrement que par des demandes. */
  forget(): void {
    for (const { ref } of this.list()) this.git(['update-ref', '-d', ref]);
  }

  /** Revient à l'état du dernier point de sauvegarde et le retire de la pile. */
  undo(): string | null {
    const last = this.list()[0];
    if (!last) return null;
    const current = this.snapshot('avant annulation');
    const added = this.git(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', last.ref, current]);
    for (const file of added.split('\0').filter(Boolean)) rmSync(path.join(this.dir, file), { force: true });
    this.withIndex((env) => {
      this.git(['read-tree', last.ref], env);
      this.git(['checkout-index', '--all', '--force'], env);
    });
    this.git(['update-ref', '-d', last.ref]);
    return last.label;
  }
}
