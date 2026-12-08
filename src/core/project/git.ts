import { execFileSync } from 'node:child_process';

/** Pas de hooks, de fsmonitor ni de signature : rien de ce que contient le projet ne doit s'exécuter ici. */
const SAFE = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.quotepath=false', 'commit.gpgsign=false', 'log.showSignature=false'];

export function git(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  const base = { ...process.env };
  // Hérités d'un éventuel git parent, ils désigneraient un autre dépôt.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete base[name];
  return execFileSync('git', [...SAFE.flatMap((option) => ['-c', option]), ...args], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    env: { ...base, ...env },
  }).trimEnd();
}
