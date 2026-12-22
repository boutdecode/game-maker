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
/** Images collées ou glissées dans le champ de demande. */
export const ATTACHMENTS_DIR = '.gamemaker/attachments';
const ATTACHMENT_TYPES = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
export const MAX_ATTACHMENT = 10 * 1024 * 1024;

/** Enregistre une image jointe à une demande et rend son chemin relatif au projet. */
export function saveAttachment(projectDir: string, name: string, data: Buffer): string {
  const ext = path.extname(name).slice(1).toLowerCase() || 'png';
  if (!ATTACHMENT_TYPES.includes(ext)) throw new Error(`Format d’image non pris en charge : ${ext}`);
  if (data.length === 0) throw new Error('Image vide.');
  if (data.length > MAX_ATTACHMENT) throw new Error('Image trop grosse (10 Mio au plus).');
  const folder = resolveInside(projectDir, ATTACHMENTS_DIR);
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.basename(name, path.extname(name)).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'image';
  let file = `${stamp}-${base}.${ext}`;
  for (let i = 2; existsSync(path.join(folder, file)); i++) file = `${stamp}-${base}-${i}.${ext}`;
  // wx : deux envois au même instant ne s'écrasent pas.
  writeFileSync(path.join(folder, file), data, { flag: 'wx' });
  return `${ATTACHMENTS_DIR}/${file}`;
}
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
