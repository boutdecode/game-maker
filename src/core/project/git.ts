import { execFile, execFileSync } from 'node:child_process';

/** Pas de hooks, de fsmonitor ni de signature : rien de ce que contient le projet ne doit s'exécuter ici. */
const SAFE = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.quotepath=false', 'commit.gpgsign=false', 'log.showSignature=false'];

const MAX_BUFFER = 64 * 1024 * 1024;

const command = (args: string[]) => [...SAFE.flatMap((option) => ['-c', option]), ...args];

function environment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base = { ...process.env };
  // Hérités d'un éventuel git parent, ils désigneraient un autre dépôt.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete base[name];
  return { ...base, ...env };
}

/** Bloque le processus : réservé aux commandes qui ne parcourent pas les fichiers. */
export function git(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  return execFileSync('git', command(args), {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_BUFFER,
    env: environment(env),
  }).trimEnd();
}

/** Pour les commandes qui parcourent les fichiers : sur un gros projet, la fenêtre resterait figée. */
export function gitAsync(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', command(args), { cwd: dir, encoding: 'utf8', maxBuffer: MAX_BUFFER, env: environment(env) },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trimEnd())));
    child.stdin?.end();
  });
}

const queues = new Map<string, Promise<unknown>>();

/**
 * Exécute `run` après les opérations git déjà demandées sur ce dossier, dans l'ordre des appels.
 * Non réentrant : `run` ne doit pas rappeler `locked` sur le même dossier.
 */
export function locked<T>(dir: string, run: () => T | Promise<T>): Promise<T> {
  const result = (queues.get(dir) ?? Promise.resolve()).then(run);
  queues.set(dir, result.catch(() => {}));
  return result;
}
