import { spawn } from 'node:child_process';

export interface ExecResult {
  code: number;
  output: string;
  timedOut: boolean;
}

/** Processus lancé sans l'attendre : sa sortie se lit au fil de l'eau. */
export interface Running {
  /** Sortie (stdout et stderr) reçue jusqu'ici, tronquée au début. */
  output(): string;
  /** Résolu quand le processus s'arrête. */
  done: Promise<ExecResult>;
  /** Tue le processus et ses enfants. */
  kill(): void;
}

const MAX_OUTPUT = 200_000;

export function start(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Running {
  // Groupe de processus séparé pour pouvoir tuer aussi les enfants.
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let timedOut = false;
  let exited = false;
  const collect = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-MAX_OUTPUT);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const kill = () => {
    if (exited || !child.pid) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Déjà arrêté.
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, options.timeoutMs ?? 120_000);
  const done = new Promise<ExecResult>((resolve, reject) => {
    child.on('error', (error) => {
      exited = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      exited = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, output, timedOut });
    });
  });
  return { output: () => output, done, kill };
}

export function exec(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<ExecResult> {
  return start(command, args, options).done;
}
