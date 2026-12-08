import { realpathSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../paths';
import { PROTECTED_DIRS } from '../protected';
import { EVERYWHERE, PLANNING_TOOLS, ROLES, type Role, type RoleId } from './roles';

export const STUDIO_PREFIX = 'mcp__studio__';
/** Offert à l'agent principal de toute demande qui modifie le projet, quel que soit son rôle. */
export const SUMMARY_TOOL = 'commit_summary';

/** Chemin d’un fichier du projet, depuis sa racine et avec des « / ». */
export function relative(projectDir: string, target: string): string {
  return path.relative(realpathSync(projectDir), resolveInside(projectDir, target)).split(path.sep).join('/');
}

export function canWrite(role: Role, projectDir: string, target: string): boolean {
  const rel = relative(projectDir, target);
  if (PROTECTED_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`))) return false;
  return role.writes.some((entry) => entry === EVERYWHERE || (entry.endsWith('/') ? rel.startsWith(entry) : rel === entry));
}

/**
 * Décide si un appel d'outil est permis. Retourne la raison du refus, ou null.
 * Tout ce qui n'est pas explicitement autorisé est refusé.
 */
export function checkToolUse(
  roleId: string, tool: string, input: unknown, projectDir: string, planning = false,
): string | null {
  const role = ROLES[roleId as RoleId] as Role | undefined;
  if (!role) return `Rôle inconnu : ${roleId}`;
  const args = (input ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : undefined);

  const studio = tool.startsWith(STUDIO_PREFIX) ? tool.slice(STUDIO_PREFIX.length) : null;
  const planningTool = studio !== null && (PLANNING_TOOLS as readonly string[]).includes(studio);
  if (planning) {
    // En mode plan : lecture seule, quel que soit le demandeur.
    if (role.id !== 'director') return 'Aucun rôle ne travaille avant la validation du plan.';
    if (planningTool || studio === 'library_search') return null;
    if (!['Read', 'Glob', 'Grep'].includes(tool)) return 'Mode plan : aucune action avant la validation du plan.';
  } else if (planningTool) {
    return 'Le plan est déjà validé.';
  } else if (studio === SUMMARY_TOOL) {
    return null;
  }

  try {
    if (tool === 'Read') {
      resolveInside(projectDir, text('file_path') ?? '');
      return null;
    }
    if (tool === 'Glob' || tool === 'Grep') {
      resolveInside(projectDir, text('path') ?? '.');
      const pattern = tool === 'Glob' ? text('pattern') : text('glob');
      if (pattern && (path.isAbsolute(pattern) || pattern.includes('..'))) return 'Motif hors du projet.';
      return null;
    }
    if (tool === 'Write' || tool === 'Edit') {
      const file = text('file_path');
      if (file && canWrite(role, projectDir, file)) return null;
      return role.writes.includes(EVERYWHERE)
        ? `Dossiers protégés, en lecture seule : ${PROTECTED_DIRS.join(', ')}.`
        : `${role.title} ne peut écrire que dans : ${role.writes.join(', ')}.`;
    }
    if (tool === 'Agent' || tool === 'Task') {
      if (role.id !== 'director') return 'Seul le chef de projet peut déléguer.';
      const target = text('subagent_type');
      if (!target || target === 'director' || !(target in ROLES)) return `Rôle inconnu : ${target}`;
      if (args.run_in_background === true) return 'Les rôles travaillent un par un, au premier plan.';
      return null;
    }
    if (tool.startsWith(STUDIO_PREFIX)) {
      const name = tool.slice(STUDIO_PREFIX.length);
      return (role.tools as string[]).includes(name) ? null : `${role.title} n'a pas l'outil ${name}.`;
    }
  } catch (error) {
    return (error as Error).message;
  }
  return `Outil non autorisé : ${tool}`;
}
