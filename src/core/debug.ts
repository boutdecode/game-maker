/** Logs des parties lancées en débug et demande d'analyse qui en est tirée. */
import { appendFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseErrors } from './tools/godot';

/** Sous .gamemaker/ : hors git et points de sauvegarde, mais lisible par l'agent. */
export const LOGS_DIR = '.gamemaker/logs';
const KEPT_LOGS = 5;
const MAX_ENTRIES = 40;
const MAX_LINE = 300;
const TAIL_LINES = 100;
const WARNINGS = /^(WARNING|USER WARNING):/;

/** Ouvre le log d'une nouvelle partie, en ne gardant que les plus récents. */
export function openLog(projectDir: string): { file: string; write: (text: string) => void } {
  const dir = path.join(projectDir, LOGS_DIR);
  mkdirSync(dir, { recursive: true });
  const old = readdirSync(dir).filter((name) => name.endsWith('.log')).sort();
  for (const name of old.slice(0, Math.max(0, old.length - KEPT_LOGS + 1))) rmSync(path.join(dir, name), { force: true });
  const file = `${LOGS_DIR}/${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
  const target = path.join(projectDir, file);
  writeFileSync(target, '');
  return { file, write: (text) => appendFileSync(target, text) };
}

const clip = (line: string) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line);

function section(title: string, lines: string[]): string {
  if (!lines.length) return `${title} : aucune.`;
  const rest = lines.length - MAX_ENTRIES;
  return [`${title} (${lines.length}) :`, ...lines.slice(0, MAX_ENTRIES).map(clip), ...(rest > 0 ? [`… et ${rest} de plus.`] : [])].join('\n');
}

/** La sortie verbeuse pèse vite plusieurs Mo : seul l'essentiel est joint, le reste se lit dans le fichier. */
export function debugPrompt(output: string, file: string, end: string): string {
  const lines = output.trimEnd().split('\n');
  return [
    'Analyse les logs de la partie de débug',
    `Le jeu a été lancé avec --verbose puis ${end}. Le log complet (${lines.length} lignes) est dans ${file} : cherche-y avec Grep et lis-le par morceaux avec Read, jamais en entier.`,
    'Cherche les bugs que ces logs révèlent et propose un plan pour les corriger. S’il n’y a rien à corriger, dis-le et termine sans poser de question.',
    section('Erreurs', parseErrors(output)),
    section('Alertes', parseErrors(output, WARNINGS)),
    `Dernières lignes :\n${lines.slice(-TAIL_LINES).map(clip).join('\n')}`,
  ].join('\n\n');
}
