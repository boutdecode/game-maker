/**
 * Modèles et efforts des agents propres à un projet. Ils vivent dans
 * .gamemaker/ : hors git et des points de sauvegarde. Absents, le projet suit
 * les réglages globaux ; présents, ils les remplacent en bloc.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Effort, RoleId } from '../agent/roles';
import { migrateModel, type ModelRef } from '../models/providers';

export const AGENT_MODELS_FILE = '.gamemaker/settings.json';

export interface AgentModels {
  model: ModelRef;
  models: Partial<Record<RoleId, ModelRef>>;
  effort: Effort;
  efforts: Partial<Record<RoleId, Effort>>;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Configuration du projet, ou null s'il suit les réglages globaux (fichier absent ou illisible). */
export function readAgentModels(dir: string): AgentModels | null {
  const file = path.join(dir, AGENT_MODELS_FILE);
  if (!existsSync(file)) return null;
  let saved: Record<string, unknown>;
  try {
    saved = record(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
  const model = migrateModel(saved.model);
  if (!model || typeof saved.effort !== 'string') return null;
  const models = Object.fromEntries(Object.entries(record(saved.models))
    .map(([id, value]) => [id, migrateModel(value)] as const)
    .filter((entry): entry is readonly [string, ModelRef] => entry[1] !== undefined));
  const efforts = Object.fromEntries(Object.entries(record(saved.efforts)).filter(([, value]) => typeof value === 'string')) as Partial<Record<RoleId, Effort>>;
  return { model, models, effort: saved.effort as Effort, efforts };
}

/** Écrit la configuration du projet ; null la supprime pour revenir aux réglages globaux. */
export function writeAgentModels(dir: string, config: AgentModels | null): void {
  const file = path.join(dir, AGENT_MODELS_FILE);
  if (config === null) {
    rmSync(file, { force: true });
    return;
  }
  const { model, models, effort, efforts } = config;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify({ model, models, effort, efforts }, null, 2));
  renameSync(`${file}.tmp`, file);
}
