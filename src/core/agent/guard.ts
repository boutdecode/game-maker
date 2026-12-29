import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { PLANS_DIR } from '../levelPlan';
import { resolveInside } from '../paths';
import { PROTECTED_DIRS } from '../protected';
import { BUILTIN, DIRECT, ownersOf, PLANNERS, PLANNING_TOOLS, WRITES_EVERYWHERE, type Role, type Roster } from './roles';

export const STUDIO_PREFIX = 'mcp__studio__';
/** Offert à l'agent principal de toute demande qui modifie le projet, quel que soit son rôle. */
export const SUMMARY_TOOL = 'commit_summary';

/** Chemin d’un fichier du projet, depuis sa racine et avec des « / ». */
export function relative(projectDir: string, target: string): string {
  return path.relative(realpathSync(projectDir), resolveInside(projectDir, target)).split(path.sep).join('/');
}

/** Le contrat que le développeur doit remplir : il ne peut pas le réécrire pour le faire passer. */
const CONTRACTS: readonly string[] = ['tests/acceptance/'];

/** Les plans de niveaux sont dessinés par l'utilisateur : un agent les suit sans les réécrire. */
const isLevelPlan = (rel: string) => rel === PLANS_DIR || rel.startsWith(`${PLANS_DIR}/`);

export function canWrite(role: Role, projectDir: string, target: string, team: Roster = BUILTIN): boolean {
  const rel = relative(projectDir, target);
  if (PROTECTED_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`))) return false;
  if (role.id !== DIRECT && isLevelPlan(rel)) return false;
  if (WRITES_EVERYWHERE.includes(role.id) && !(role.id !== DIRECT && CONTRACTS.some((zone) => rel.startsWith(zone)))) return true;
  const owners = ownersOf(rel, team);
  return owners.length === 0 || owners.some((owner) => owner.id === role.id);
}

/** Pourquoi le rôle ne peut pas écrire ce chemin (dossier protégé ou zone d'un autre rôle). */
function denial(role: Role, projectDir: string, target: string, team: Roster): string {
  const rel = relative(projectDir, target);
  if (PROTECTED_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`))) {
    return `Dossiers protégés, en lecture seule : ${PROTECTED_DIRS.join(', ')}.`;
  }
  if (isLevelPlan(rel)) return `${PLANS_DIR}/ contient les plans dessinés par l'utilisateur, en lecture seule : suis-les, et signale ce qui te semble à changer.`;
  return `${rel} est réservé à : ${ownersOf(rel, team).map((owner) => owner.title).join(', ')}. ${role.title} ne peut pas y écrire ; demande-le à ce rôle.`;
}

/** Dossiers générés ou internes : les lire ne renseigne pas l'agent et remplit son contexte. */
const UNREADABLE_DIRS = ['.godot/', 'build/', '.gamemaker/'];
/** Exceptions : captures, aperçus et pièces jointes à regarder, logs des parties de débug à lire par morceaux. */
const READABLE_DIRS = ['.godot/gamemaker/', '.gamemaker/logs/', '.gamemaker/attachments/', '.gamemaker/captures/', '.gamemaker/bugs/'];
/** Fichiers binaires sans rien de lisible pour l'agent (les images, elles, se lisent). */
const BINARY = /\.(glb|blend\d*|fbx|obj|ply|wav|ogg|mp3|ctex|scn|res|pck|zip|exe|so|dll|bin|ttf|otf|woff2?)$/i;
/** Au-delà, un fichier se lit par morceaux (offset et limit) ou se cherche avec Grep. */
export const MAX_READ_BYTES = 50_000;
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;

const inside = (rel: string, dirs: readonly string[]) => dirs.some((dir) => rel === dir.slice(0, -1) || rel.startsWith(dir));

/** Ce qui empêche de lire ou de chercher dans ce chemin, ou null. */
function readProblem(rel: string, tool: string): string | null {
  if (inside(rel, UNREADABLE_DIRS) && !inside(rel, READABLE_DIRS)) {
    return `${rel} : dossier généré ou interne, sans intérêt à lire (${UNREADABLE_DIRS.join(', ')}). Lis les sources du projet ; pour l'état du jeu, utilise godot_play (étape tree ou get).`;
  }
  if (tool === 'Read' && BINARY.test(rel)) {
    return `${rel} est un fichier binaire. Pour un modèle, utilise blender_inspect ; pour un son, son fichier .import.`;
  }
  return null;
}

/** Un gros fichier lu sans `limit` entrerait en entier dans la conversation. */
function sizeProblem(rel: string, absolute: string, args: Record<string, unknown>): string | null {
  if (IMAGE.test(rel) || typeof args.limit === 'number') return null;
  let size: number;
  try {
    size = statSync(absolute).size;
  } catch {
    return null;
  }
  if (size <= MAX_READ_BYTES) return null;
  const hint = /\.gltf$/i.test(rel) ? ' Pour un modèle, blender_inspect donne taille, triangles et matériaux.' : '';
  return `${rel} fait ${Math.round(size / 1000)} Ko : lis-le par morceaux (offset et limit, quelques centaines de lignes) ou cherche ce qu'il te faut avec Grep.${hint}`;
}

/** Retire `model` d'une délégation (outil Agent/Task) ; rend l'entrée telle quelle s'il n'y en a pas. */
export function withoutModel(tool: string, input: unknown): Record<string, unknown> {
  const args = (input ?? {}) as Record<string, unknown>;
  if ((tool !== 'Agent' && tool !== 'Task') || args.model === undefined) return args;
  return Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'model'));
}

/**
 * Décide si un appel d'outil est permis. Retourne la raison du refus, ou null.
 * Tout ce qui n'est pas explicitement autorisé est refusé.
 */
export function checkToolUse(
  roleId: string, tool: string, input: unknown, projectDir: string, planning = false, team: Roster = BUILTIN,
): string | null {
  const role = Object.hasOwn(team.roles, roleId) ? team.roles[roleId] : undefined;
  if (!role) return `Rôle inconnu : ${roleId}`;
  const args = (input ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : undefined);

  const studio = tool.startsWith(STUDIO_PREFIX) ? tool.slice(STUDIO_PREFIX.length) : null;
  const planningTool = studio !== null && (PLANNING_TOOLS as readonly string[]).includes(studio);
  if (planning) {
    // En mode plan : lecture seule, quel que soit le demandeur.
    if (!PLANNERS.includes(role.id)) return 'Aucun rôle ne travaille avant la validation du plan.';
    if (planningTool || studio === 'library_search') return null;
    if (!['Read', 'Glob', 'Grep'].includes(tool)) return 'Mode plan : aucune action avant la validation du plan.';
  } else if (planningTool) {
    return 'Le plan est déjà validé.';
  } else if (studio === SUMMARY_TOOL) {
    return null;
  }

  try {
    if (tool === 'Read') {
      const file = text('file_path') ?? '';
      const absolute = resolveInside(projectDir, file);
      const rel = relative(projectDir, file);
      return readProblem(rel, tool) ?? sizeProblem(rel, absolute, args);
    }
    if (tool === 'Glob' || tool === 'Grep') {
      const where = text('path') ?? '.';
      resolveInside(projectDir, where);
      const pattern = tool === 'Glob' ? text('pattern') : text('glob');
      if (pattern && (path.isAbsolute(pattern) || pattern.includes('..'))) return 'Motif hors du projet.';
      return readProblem(relative(projectDir, where), tool);
    }
    if (tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') {
      const file = text(tool === 'NotebookEdit' ? 'notebook_path' : 'file_path');
      if (file && canWrite(role, projectDir, file, team)) return null;
      return file ? denial(role, projectDir, file, team) : 'Chemin du fichier manquant.';
    }
    if (tool === 'Agent' || tool === 'Task') {
      if (role.id !== 'director') return 'Seul le chef de projet peut déléguer.';
      const target = text('subagent_type');
      if (!team.team.some((member) => member.id === target)) return `Rôle inconnu : ${target}`;
      if (args.run_in_background === true) return 'Pas de rôle en arrière-plan : lance-le au premier plan (plusieurs rôles indépendants peuvent partir dans le même message).';
      return null;
    }
    if (studio === 'file_delete' && (role.tools as string[]).includes(studio)) {
      const files = Array.isArray(args.paths) ? args.paths : [];
      if (files.length === 0 || files.some((file) => typeof file !== 'string')) return 'Chemins des fichiers manquants.';
      for (const file of files as string[]) {
        if (relative(projectDir, file) === 'project.godot') return 'On ne supprime pas project.godot.';
        // Qui peut importer de la bibliothèque peut retirer ses copies, sans pouvoir les modifier.
        const imported = (role.tools as string[]).includes('library_import') && relative(projectDir, file).startsWith('assets/library/');
        if (!imported && !canWrite(role, projectDir, file, team)) return denial(role, projectDir, file, team);
      }
      return null;
    }
    if (tool.startsWith(STUDIO_PREFIX)) {
      const name = tool.slice(STUDIO_PREFIX.length);
      return (role.tools as string[]).includes(name) ? null : `${role.title} n'a pas l'outil ${name}.`;
    }
  } catch (error) {
    return (error as Error).message;
  }
  // Le chat direct a les autres outils du CLI (Bash, web…).
  if (role.id === DIRECT) return null;
  return `Outil non autorisé : ${tool}`;
}
