/**
 * Historique des images produites pendant le travail des agents. Il vit dans
 * .gamemaker/, en lecture seule pour le code généré et hors des points de sauvegarde.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from './paths';
import type { RoleId } from './agent/roles';

export type CaptureKind = 'game' | 'model' | 'sprite' | 'image';

export interface Capture {
  /** Chemin relatif au projet. */
  file: string;
  at: string;
  kind: CaptureKind;
  label: string;
  role?: RoleId;
}

export const CAPTURES_DIR = '.gamemaker/captures';
const KEPT = 200;

const index = (projectDir: string) => path.join(projectDir, CAPTURES_DIR, 'index.jsonl');

function read(projectDir: string): Capture[] {
  if (!existsSync(index(projectDir))) return [];
  return readFileSync(index(projectDir), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Capture);
}

/** Les plus récentes d'abord. */
export function listCaptures(projectDir: string): Capture[] {
  return read(projectDir).filter((capture) => existsSync(path.join(projectDir, capture.file))).reverse();
}

export function saveCapture(projectDir: string, source: string, details: Omit<Capture, 'file' | 'at'>): Capture {
  const at = new Date().toISOString();
  const folder = resolveInside(projectDir, CAPTURES_DIR);
  mkdirSync(folder, { recursive: true });
  const stamp = at.replace(/[:.]/g, '-');
  let name = `${stamp}-${details.kind}.png`;
  for (let i = 2; existsSync(path.join(folder, name)); i++) name = `${stamp}-${details.kind}-${i}.png`;
  copyFileSync(resolveInside(projectDir, source), path.join(folder, name));
  const capture: Capture = { file: `${CAPTURES_DIR}/${name}`, at, ...details };
  appendFileSync(index(projectDir), `${JSON.stringify(capture)}\n`);

  const all = read(projectDir);
  if (all.length > KEPT) {
    for (const old of all.slice(0, -KEPT)) rmSync(path.join(folder, path.basename(old.file)), { force: true });
    writeFileSync(index(projectDir), all.slice(-KEPT).map((c) => `${JSON.stringify(c)}\n`).join(''));
  }
  return capture;
}
