/**
 * Boîte à idées du projet. Elle vit dans .gamemaker/ : « Annuler » et les
 * changements de branche ne la font pas revenir en arrière.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from './paths';

export type IdeaStatus = 'new' | 'challenging' | 'retained' | 'tasked' | 'rejected' | 'archived';

export interface Idea {
  id: string;
  title: string;
  description: string;
  status: IdeaStatus;
  /** Dernier plan proposé par le chef de projet. */
  plan?: string;
  /** Onglet de chat où l'idée est discutée. */
  chat?: string;
  createdAt: string;
  updatedAt: string;
}

export interface IdeaDraft {
  /** Absent pour une nouvelle idée. */
  id?: string;
  title: string;
  description: string;
}

const FILE = '.gamemaker/ideas.json';

export function listIdeas(projectDir: string): Idea[] {
  const file = path.join(projectDir, FILE);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Idea[]) : [];
}

function write(projectDir: string, ideas: Idea[]): void {
  const file = resolveInside(projectDir, FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(ideas, null, 2));
  renameSync(`${file}.tmp`, file);
}

export function ideaById(projectDir: string, id: string): Idea {
  const idea = listIdeas(projectDir).find((other) => other.id === id);
  if (!idea) throw new Error('Idée inconnue.');
  return idea;
}

export const ideaOfChat = (projectDir: string, chat: string): Idea | undefined =>
  listIdeas(projectDir).find((idea) => idea.chat === chat);

export function updateIdea(projectDir: string, id: string, change: Partial<Omit<Idea, 'id' | 'createdAt'>>): Idea {
  const ideas = listIdeas(projectDir);
  const idea = ideas.find((other) => other.id === id);
  if (!idea) throw new Error('Idée inconnue.');
  Object.assign(idea, change, { updatedAt: new Date().toISOString() });
  write(projectDir, ideas);
  return idea;
}

export function saveIdea(projectDir: string, draft: IdeaDraft): Idea {
  const title = draft.title.trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!title) throw new Error('Donnez un titre à l’idée.');
  const description = draft.description.trim();
  if (draft.id) return updateIdea(projectDir, draft.id, { title, description });

  const ideas = listIdeas(projectDir);
  let stamp = Date.now();
  while (ideas.some((idea) => idea.id === `i${stamp}`)) stamp++;
  const at = new Date().toISOString();
  const idea: Idea = { id: `i${stamp}`, title, description, status: 'new', createdAt: at, updatedAt: at };
  write(projectDir, [...ideas, idea]);
  return idea;
}

/** Les puces de premier niveau de la section « Tâches » du plan, en cases à cocher. */
export function tasksOf(plan: string, title: string): string[] {
  const tasks: string[] = [];
  let level = 0;
  for (const line of plan.split('\n')) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      if (level && heading[1]!.length <= level) break;
      if (!level && /^(\d+[.)]\s*)?tâches\b/i.test(heading[2]!)) level = heading[1]!.length;
      continue;
    }
    const item = level ? /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+)$/.exec(line) : null;
    if (item) tasks.push(`- [ ] ${item[1]!.trim()}`);
  }
  return tasks.length ? tasks : [`- [ ] ${title}`];
}
