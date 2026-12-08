import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { exec, type ExecResult } from './exec';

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
}

/** Sous-dossiers du projet que le code généré ne doit jamais modifier. */
export const PROTECTED_DIRS = ['.git', '.gamemaker', 'assets/external', 'assets/library'];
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
