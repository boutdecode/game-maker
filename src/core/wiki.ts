/** Wiki du jeu : une page markdown par sujet sous docs/wiki, résumée dans le sommaire d'AGENTS.md. */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveInside } from './paths';

export const WIKI_DIR = 'docs/wiki';

/** Socle créé avec chaque projet : un dossier par contexte. */
export const WIKI_SECTIONS: readonly { dir: string; title: string }[] = [
  { dir: 'gameplay', title: 'Gameplay' },
  { dir: 'graphisme', title: 'Graphisme' },
  { dir: 'son', title: 'Son' },
  { dir: 'niveaux', title: 'Niveaux' },
  { dir: 'code', title: 'Code' },
];

export const SUMMARY_START = '<!-- wiki:sommaire -->';
export const SUMMARY_END = '<!-- /wiki:sommaire -->';
const MAX_SUMMARY = 120;

export interface WikiPage {
  /** Chemin relatif à la racine du projet. */
  path: string;
  title: string;
  summary: string;
}

/** Crée les dossiers du socle et leur index.md, sans rien écraser. */
export function prepareWiki(dir: string): void {
  for (const section of WIKI_SECTIONS) {
    const folder = path.join(dir, WIKI_DIR, section.dir);
    mkdirSync(folder, { recursive: true });
    const index = path.join(folder, 'index.md');
    if (!existsSync(index)) writeFileSync(index, `# ${section.title}\n`);
  }
}

/** Titre (premier « # ») et résumé (première ligne de texte qui suit) d'une page. */
export function describePage(content: string, fallback: string): { title: string; summary: string } {
  const lines = content.split('\n').map((line) => line.trim());
  const heading = lines.findIndex((line) => /^#\s+\S/.test(line));
  const title = heading >= 0 ? lines[heading]!.replace(/^#\s+/, '') : fallback;
  const text = lines.slice(heading + 1).find((line) => line && !line.startsWith('#') && !line.startsWith('<!--')) ?? '';
  const summary = text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY - 1).trimEnd()}…` : text;
  return { title, summary };
}

/** Pages du wiki, triées par chemin ; les liens symboliques sont ignorés. */
export function wikiPages(dir: string): WikiPage[] {
  const pages: WikiPage[] = [];
  const walk = (relative: string) => {
    let entries;
    try {
      entries = readdirSync(path.join(dir, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        const content = readFileSync(path.join(dir, child), 'utf8');
        pages.push({ path: child, ...describePage(content, entry.name.replace(/\.md$/, '')) });
      }
    }
  };
  try {
    if (lstatSync(path.join(dir, WIKI_DIR)).isDirectory()) walk(WIKI_DIR);
  } catch {
    // Pas de wiki.
  }
  return pages;
}

/** Liste markdown groupée par dossier ; une page sans résumé (titre seul) n'y figure pas. */
export function wikiSummary(pages: readonly WikiPage[]): string {
  const groups = new Map<string, string[]>();
  for (const page of pages) {
    if (!page.summary) continue;
    const folder = path.posix.dirname(path.posix.relative(WIKI_DIR, page.path));
    const lines = groups.get(folder) ?? [];
    lines.push(`- [${page.title}](${page.path}) : ${page.summary}`);
    groups.set(folder, lines);
  }
  return [...groups].map(([folder, lines]) => `### ${folder === '.' ? 'Général' : folder}\n${lines.join('\n')}`).join('\n\n');
}

function summaryBlock(summary: string): string {
  return `${SUMMARY_START}
<!-- Section générée par l'application à partir de ${WIKI_DIR} : ne pas modifier à la main. -->
${summary || '_Aucune page pour l\'instant._'}
${SUMMARY_END}`;
}

/** Met à jour le sommaire du wiki dans AGENTS.md ; rend vrai si le fichier a changé. */
export function syncAgents(dir: string): boolean {
  try {
    return writeSummary(dir, resolveInside(dir, 'AGENTS.md'));
  } catch {
    return false; // Lien qui sort du projet, ou fichier illisible : on n'y touche pas.
  }
}

function writeSummary(dir: string, file: string): boolean {
  const summary = wikiSummary(wikiPages(dir));
  const current = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const start = current?.indexOf(SUMMARY_START) ?? -1;
  const end = start >= 0 ? current!.indexOf(SUMMARY_END, start) : -1;
  const marked = start >= 0 && end > start;
  // Tant que le wiki n'a aucune page résumée, AGENTS.md n'a pas de sommaire.
  if (!summary && !marked) return false;

  const block = summaryBlock(summary);
  let next: string;
  if (current !== null && marked) {
    next = current.slice(0, start) + block + current.slice(end + SUMMARY_END.length);
  } else {
    const head = current?.trimEnd();
    next = `${head ? `${head}\n\n` : ''}## Wiki du projet\n\n${block}\n`;
  }
  if (next === current) return false;
  writeFileSync(file, next);
  return true;
}
