/**
 * Référence de l'API Godot de la version installée, tirée de `godot --doctool` : les modèles connaissent mal
 * les dernières versions (API renommées entre 4.x), l'agent vérifie ici un nom avant de l'écrire.
 * Les binaires officiels ne contiennent pas les descriptions : on a les signatures, ce qui suffit à ne pas inventer.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { exec } from '../exec';

export interface ClassDoc {
  name: string;
  inherits?: string;
  /** « nom: type = défaut ». */
  properties: string[];
  /** « nom(param: type = défaut, …) -> type ». */
  methods: string[];
  signals: string[];
  /** « ENUM.NOM = valeur » ou « NOM = valeur ». */
  constants: string[];
}

export type DocIndex = Record<string, ClassDoc>;

const attr = (tag: string, name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const unescape = (text: string) => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function params(block: string): string {
  return [...block.matchAll(/<param\b[^>]*>/g)].map(([tag]) => {
    const fallback = attr(tag, 'default');
    return `${attr(tag, 'name')}: ${attr(tag, 'type')}${fallback !== undefined ? ` = ${unescape(fallback)}` : ''}`;
  }).join(', ');
}

/** Lit un fichier XML de la référence des classes. */
export function parseClass(xml: string): ClassDoc | undefined {
  const head = /<class\b[^>]*>/.exec(xml)?.[0];
  const name = head && attr(head, 'name');
  if (!head || !name) return undefined;
  const section = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1] ?? '';
  const methods = [...section('methods').matchAll(/<method\b([^>]*)>([\s\S]*?)<\/method>/g)].map(([, tag, body]) => {
    const returns = /<return type="([^"]*)"/.exec(body!)?.[1] ?? 'void';
    const qualifiers = attr(tag!, 'qualifiers');
    return `${attr(tag!, 'name')}(${params(body!)}) -> ${returns}${qualifiers ? ` ${qualifiers}` : ''}`;
  });
  const properties = [...section('members').matchAll(/<member\b[^>]*>/g)].map(([tag]) => {
    const fallback = attr(tag, 'default');
    return `${attr(tag, 'name')}: ${attr(tag, 'type')}${fallback !== undefined ? ` = ${unescape(fallback)}` : ''}`;
  });
  const signals = [...section('signals').matchAll(/<signal\b([^>]*)>([\s\S]*?)<\/signal>/g)].map(([, tag, body]) => `${attr(tag!, 'name')}(${params(body!)})`);
  const constants = [...section('constants').matchAll(/<constant\b[^>]*>/g)].map(([tag]) => {
    const group = attr(tag, 'enum');
    return `${group ? `${group}.` : ''}${attr(tag, 'name')} = ${attr(tag, 'value')}`;
  });
  return { name, inherits: attr(head, 'inherits'), properties, methods, signals, constants };
}

/** Dossier de cache, par version de Godot. */
function cacheDir(version: string): string {
  const base = process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache');
  return path.join(base, 'game-maker', 'godot-docs', version.replace(/[^\w.-]/g, '_'));
}

const loaded = new Map<string, DocIndex>();

/** Index de la référence, généré une fois par version (environ 2 s), puis lu depuis le cache. */
export async function godotDocs(binary: string): Promise<DocIndex> {
  const version = (await exec(binary, ['--version'], { timeoutMs: 30_000 })).output.trim().split('\n').at(-1) || 'inconnue';
  const known = loaded.get(version);
  if (known) return known;
  const dir = cacheDir(version);
  const file = path.join(dir, 'index.json');
  if (!existsSync(file)) {
    const raw = path.join(dir, 'xml');
    rmSync(raw, { recursive: true, force: true });
    mkdirSync(raw, { recursive: true });
    const generated = await exec(binary, ['--headless', '--doctool', raw], { cwd: raw, timeoutMs: 120_000 });
    const index: DocIndex = {};
    const walk = (folder: string) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const child = path.join(folder, entry.name);
        if (entry.isDirectory()) walk(child);
        else if (entry.name.endsWith('.xml')) {
          const parsed = parseClass(readFileSync(child, 'utf8'));
          if (parsed) index[parsed.name] = parsed;
        }
      }
    };
    walk(raw);
    if (!Object.keys(index).length) throw new Error(`Référence Godot introuvable (godot --doctool) : ${generated.output.slice(-500)}`);
    writeFileSync(file, JSON.stringify(index));
    rmSync(raw, { recursive: true, force: true });
  }
  const index = JSON.parse(readFileSync(file, 'utf8')) as DocIndex;
  loaded.set(version, index);
  return index;
}

/** Classe et ses parents, du plus proche au plus lointain. */
function ancestry(index: DocIndex, name: string): ClassDoc[] {
  const chain: ClassDoc[] = [];
  for (let current = index[name]; current && chain.length < 20; current = current.inherits ? index[current.inherits] : undefined) chain.push(current);
  return chain;
}

const MAX_LINES = 120;

/** Fiche d'une classe ; `member` la réduit aux membres dont le nom contient ce texte, parents compris. */
export function describeClass(index: DocIndex, name: string, member?: string): string {
  const found = index[name] ?? Object.values(index).find((doc) => doc.name.toLowerCase() === name.toLowerCase());
  if (!found) {
    const close = Object.keys(index).filter((other) => other.toLowerCase().includes(name.toLowerCase())).slice(0, 10);
    return `Classe inconnue : ${name}.${close.length ? ` Proches : ${close.join(', ')}.` : ''}`;
  }
  const chain = ancestry(index, found.name);
  const lines = [`${chain.map((doc) => doc.name).join(' < ')}`];
  const wanted = member?.toLowerCase();
  const keep = (entry: string) => !wanted || entry.toLowerCase().split(/[(:= ]/)[0]!.includes(wanted);
  // Sans filtre, la classe seule (ses parents ont leur fiche) ; avec un filtre, toute la lignée.
  for (const doc of wanted ? chain : [found]) {
    const sections: [string, string[]][] = [['Propriétés', doc.properties], ['Méthodes', doc.methods], ['Signaux', doc.signals], ['Constantes', doc.constants]];
    for (const [title, entries] of sections) {
      const shown = entries.filter(keep);
      if (shown.length) lines.push(`${title}${doc === found ? '' : ` (de ${doc.name})`} :`, ...shown.map((entry) => `  ${entry}`));
    }
  }
  if (lines.length === 1) lines.push(wanted ? `Aucun membre ne contient « ${member} » dans ${found.name} ni ses parents.` : 'Aucun membre propre.');
  return lines.length > MAX_LINES ? `${lines.slice(0, MAX_LINES).join('\n')}\n… (tronqué : précise member)` : lines.join('\n');
}

/** Classes et membres dont le nom contient `text`. */
export function searchDocs(index: DocIndex, text: string, limit = 40): string {
  const wanted = text.toLowerCase();
  const hits: string[] = [];
  for (const doc of Object.values(index)) {
    if (doc.name.toLowerCase().includes(wanted)) hits.push(`${doc.name} (classe${doc.inherits ? `, hérite de ${doc.inherits}` : ''})`);
    const kinds: [string, string[]][] = [['propriété', doc.properties], ['méthode', doc.methods], ['signal', doc.signals], ['constante', doc.constants]];
    for (const [kind, entries] of kinds) {
      for (const entry of entries) if (entry.toLowerCase().split(/[(:= ]/)[0]!.includes(wanted)) hits.push(`${doc.name}.${entry} (${kind})`);
    }
  }
  if (!hits.length) return `Rien ne contient « ${text} » dans l'API de cette version de Godot.`;
  const rest = hits.length - limit;
  return [...hits.slice(0, limit), ...(rest > 0 ? [`… et ${rest} de plus : précise la recherche ou demande une classe.`] : [])].join('\n');
}
