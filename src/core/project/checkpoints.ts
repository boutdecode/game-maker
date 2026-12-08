import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PREFIX = 'refs/gamemaker/undo/';

/**
 * Points de sauvegarde dans un dépôt git à part (.gamemaker/checkpoints.git) :
 * le dépôt de l'utilisateur, s'il y en a un, n'est jamais touché.
 */
export class Checkpoints {
  private readonly gitDir: string;

  constructor(private readonly dir: string) {
    this.gitDir = path.join(dir, '.gamemaker/checkpoints.git');
    if (existsSync(this.gitDir)) return;
    mkdirSync(path.dirname(this.gitDir), { recursive: true });
    this.git(['init', '--quiet']);
    mkdirSync(path.join(this.gitDir, 'info'), { recursive: true });
    writeFileSync(path.join(this.gitDir, 'info/exclude'), '.gamemaker/\n.godot/\n');
  }

  private git(args: string[], env: NodeJS.ProcessEnv = {}): string {
    // Pas de hooks ni de fsmonitor : rien de ce que contient le projet ne doit s'exécuter ici.
    return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
      cwd: this.dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_DIR: this.gitDir,
        GIT_WORK_TREE: this.dir,
        GIT_AUTHOR_NAME: 'Game Maker',
        GIT_AUTHOR_EMAIL: 'gamemaker@localhost',
        GIT_COMMITTER_NAME: 'Game Maker',
        GIT_COMMITTER_EMAIL: 'gamemaker@localhost',
        ...env,
      },
    }).trim();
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

  save(label: string): void {
    const commit = this.snapshot(label);
    const id = `${Date.now()}-${String(this.list().length).padStart(5, '0')}`;
    this.git(['update-ref', PREFIX + id, commit]);
  }

  /** Du plus récent au plus ancien. */
  list(): { ref: string; label: string }[] {
    const out = this.git(['for-each-ref', '--sort=-refname', '--format=%(refname)%09%(subject)', PREFIX]);
    return out ? out.split('\n').map((line) => {
      const [ref = '', label = ''] = line.split('\t');
      return { ref, label };
    }) : [];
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
