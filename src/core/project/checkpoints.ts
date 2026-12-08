import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, gitAsync } from './git';
import { History } from './history';

const PREFIX = 'refs/gamemaker/undo/';
const EXCLUDE = '.gamemaker/\n.godot/\n/build/\n';

/**
 * Points de sauvegarde dans un dépôt git à part (.gamemaker/checkpoints.git) :
 * le dépôt de l'utilisateur, s'il y en a un, n'est jamais touché.
 */
export class Checkpoints {
  private readonly gitDir: string;
  /** Conservé d'une sauvegarde à l'autre : git ne relit alors que les fichiers modifiés. */
  private readonly index: string;

  constructor(private readonly dir: string) {
    this.gitDir = path.join(dir, '.gamemaker/checkpoints.git');
    if (!existsSync(this.gitDir)) {
      mkdirSync(path.dirname(this.gitDir), { recursive: true });
      this.git(['init', '--quiet']);
    }
    this.index = path.join(this.gitDir, 'gamemaker-index');
    // Mis à jour à l'ouverture : les projets déjà ouverts profitent des nouvelles exclusions.
    const exclude = path.join(this.gitDir, 'info/exclude');
    if (existsSync(exclude) && readFileSync(exclude, 'utf8') === EXCLUDE) return;
    mkdirSync(path.dirname(exclude), { recursive: true });
    writeFileSync(exclude, EXCLUDE);
    // L'index garderait les fichiers désormais exclus.
    rmSync(this.index, { force: true });
  }

  private env(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return {
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.dir,
      GIT_AUTHOR_NAME: 'Game Maker',
      GIT_AUTHOR_EMAIL: 'gamemaker@localhost',
      GIT_COMMITTER_NAME: 'Game Maker',
      GIT_COMMITTER_EMAIL: 'gamemaker@localhost',
      ...env,
    };
  }

  private git(args: string[], env: NodeJS.ProcessEnv = {}): string {
    return git(this.dir, args, this.env(env));
  }

  private gitAsync(args: string[], env: NodeJS.ProcessEnv = {}): Promise<string> {
    return gitAsync(this.dir, args, this.env(env));
  }

  /** Index jetable, pour restaurer sans toucher à celui des sauvegardes. */
  private async withIndex(run: (env: NodeJS.ProcessEnv) => Promise<void>): Promise<void> {
    const index = path.join(this.gitDir, `gamemaker-index-${process.pid}`);
    try {
      await run({ GIT_INDEX_FILE: index });
    } finally {
      rmSync(index, { force: true });
    }
  }

  private async snapshot(label: string): Promise<string> {
    const env = { GIT_INDEX_FILE: this.index };
    const add = () => this.gitAsync(['add', '-A'], env);
    try {
      await add();
    } catch {
      // Index abîmé, ou verrou laissé par un processus tué : on repart de zéro.
      rmSync(this.index, { force: true });
      rmSync(`${this.index}.lock`, { force: true });
      await add();
    }
    const tree = await this.gitAsync(['write-tree'], env);
    return this.git(['commit-tree', tree, '-m', label]);
  }

  /** La branche est notée dans le nom de la référence : `<id>/<branche>`. */
  async save(label: string): Promise<void> {
    const commit = await this.snapshot(label);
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
  async undo(): Promise<string | null> {
    const last = this.list()[0];
    if (!last) return null;
    const current = await this.snapshot('avant annulation');
    const added = await this.gitAsync(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', last.ref, current]);
    for (const file of added.split('\0').filter(Boolean)) rmSync(path.join(this.dir, file), { force: true });
    await this.withIndex(async (env) => {
      await this.gitAsync(['read-tree', last.ref], env);
      await this.gitAsync(['checkout-index', '--all', '--force'], env);
    });
    this.git(['update-ref', '-d', last.ref]);
    return last.label;
  }
}
