/**
 * Lancement d'Ollama et de ComfyUI depuis Game Maker : commande à exécuter selon l'adresse
 * réglée, et attente de leur réponse. Seuls les serveurs de cette machine se démarrent.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Running } from '../exec';

export type Engine = 'ollama' | 'comfyui';

export interface EngineCommand {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

export const isLocalUrl = (url: string): boolean => {
  try {
    return LOCAL.has(new URL(url).hostname);
  } catch {
    return false;
  }
};

const portOf = (url: string, fallback: number): number => Number(new URL(url).port) || fallback;

/** Commande qui démarre le moteur à cette adresse, ou une erreur lisible. */
export function engineCommand(engine: Engine, url: string, options: { comfyDir?: string; env?: NodeJS.ProcessEnv } = {}): EngineCommand {
  const name = engine === 'ollama' ? 'Ollama' : 'ComfyUI';
  if (!isLocalUrl(url)) throw new Error(`${name} est réglé sur ${url} : démarrez-le sur sa machine.`);
  const parsed = new URL(url);
  if (engine === 'ollama') {
    return { command: 'ollama', args: ['serve'], env: { ...options.env, OLLAMA_HOST: `${parsed.hostname}:${portOf(url, 11434)}` } };
  }
  const dir = options.comfyDir;
  if (!dir) throw new Error('Renseignez le dossier de ComfyUI dans Réglages › Workflow graphique.');
  if (!existsSync(path.join(dir, 'main.py'))) throw new Error(`main.py introuvable dans ${dir} : ce n’est pas un dossier ComfyUI.`);
  const python = ['venv', '.venv'].map((venv) => path.join(dir, venv, 'bin', 'python')).find((file) => existsSync(file)) ?? 'python3';
  return { command: python, args: ['main.py', '--listen', parsed.hostname, '--port', String(portOf(url, 8188))], cwd: dir, env: options.env };
}

/**
 * Attend que `probe` réussisse. Échoue si le processus s'arrête avant (avec la fin de sa
 * sortie) ou si le délai est dépassé.
 */
export async function waitReady(running: Running, probe: () => Promise<unknown>, name: string, timeoutMs: number, intervalMs = 500): Promise<void> {
  let exited: { code: number } | null = null;
  let failure: Error | null = null;
  void running.done.then((result) => { exited = result; }, (error: Error) => { failure = error; exited = { code: 1 }; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await probe();
      return;
    } catch {
      // Pas encore prêt.
    }
    if (failure) throw failure;
    if (exited) throw new Error(`${name} s’est arrêté (code ${(exited as { code: number }).code}) :\n${running.output().trim().slice(-800)}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  running.kill();
  throw new Error(`${name} ne répond pas après ${Math.round(timeoutMs / 1000)} s.`);
}
