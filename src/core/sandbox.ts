import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { exec, start, type ExecResult, type Running } from './exec';
import { PROTECTED_DIRS } from './protected';

export interface SandboxOptions {
  /** Dossier du jeu, seul dossier persistant accessible en écriture. */
  projectDir: string;
  /** Dossiers supplémentaires en lecture seule (binaires, scripts). */
  readOnly: string[];
  /** Dossiers supplémentaires en écriture (sorties temporaires). */
  writable?: string[];
  timeoutMs?: number;
  /** Sous-dossiers du projet montés en lecture seule. */
  protect?: string[];
  /** Le processus lance un serveur X virtuel (Xvfb), qui exige d'être « root » et un rendu logiciel. */
  display?: boolean;
}

const MESA_EGL = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';

/**
 * Xvfb crée /tmp/.X11-unix seulement s'il est root (l'espace de noms utilisateur le permet sans
 * privilège réel), et plante dans l'EGL NVIDIA faute de /dev/nvidia* : on impose Mesa.
 */
function displayArgs(): string[] {
  const args = ['--uid', '0', '--gid', '0', '--setenv', 'LIBGL_ALWAYS_SOFTWARE', '1', '--setenv', '__GLX_VENDOR_LIBRARY_NAME', 'mesa'];
  if (existsSync(MESA_EGL)) args.push('--setenv', '__EGL_VENDOR_LIBRARY_FILENAMES', MESA_EGL);
  return args;
}

/** Godot écrit ses fichiers .import à côté des assets : seuls ceux-ci restent protégés. */
export const GODOT_PROTECTED_DIRS = ['.git', '.gamemaker'];

export function bwrapArgs(options: SandboxOptions): string[] {
  const project = realpathSync(options.projectDir);
  const args = [
    '--unshare-all', // inclut le réseau
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--ro-bind', '/usr', '/usr',
    '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/sbin', '/sbin',
    '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib64', '/lib64',
    '--ro-bind', '/etc', '/etc',
    '--ro-bind-try', '/sys', '/sys',
    '--proc', '/proc',
    '--dev', '/dev',
    '--tmpfs', '/tmp',
    '--dir', '/tmp/home',
    '--setenv', 'HOME', '/tmp/home',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'LANG', 'C.UTF-8',
    ...(options.display ? displayArgs() : []),
  ];
  for (const dir of options.readOnly) args.push('--ro-bind', dir, dir);
  args.push('--bind', project, project);
  for (const dir of options.writable ?? []) args.push('--bind', dir, dir);
  for (const dir of options.protect ?? PROTECTED_DIRS) {
    const full = path.join(project, dir);
    if (existsSync(full)) args.push('--ro-bind', full, full);
  }
  args.push('--chdir', project);
  return args;
}

export function sandboxed(command: string, args: string[], options: SandboxOptions): Promise<ExecResult> {
  return exec('bwrap', [...bwrapArgs(options), '--', command, ...args], { timeoutMs: options.timeoutMs });
}

/** Comme `sandboxed`, sans attendre la fin du processus. */
export function startSandboxed(command: string, args: string[], options: SandboxOptions): Running {
  return start('bwrap', [...bwrapArgs(options), '--', command, ...args], { timeoutMs: options.timeoutMs });
}
