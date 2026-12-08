/** Presets d'export Godot et installation des modèles d'exportation. */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { exec } from '../exec';
import { slugify } from '../project/history';

export interface Platform {
  /** Valeur de « platform » dans export_presets.cfg. */
  id: string;
  label: string;
  /** Extension du fichier produit ; le Web impose « index.html ». */
  extension: string;
  /** Modèle d'exportation sans lequel un build en release échoue. */
  template: string;
}

export const PLATFORMS: Platform[] = [
  { id: 'Linux', label: 'Linux', extension: '.x86_64', template: 'linux_release.x86_64' },
  { id: 'Windows Desktop', label: 'Windows', extension: '.exe', template: 'windows_release_x86_64.exe' },
  { id: 'macOS', label: 'macOS (non signé)', extension: '.zip', template: 'macos.zip' },
  { id: 'Web', label: 'Web', extension: '.html', template: 'web_nothreads_release.zip' },
];

export interface Preset {
  name: string;
  platform: string;
}

/** Une chaîne peut s'étendre sur plusieurs lignes : son contenu n'est pas lu comme des clés. */
export function parsePresets(text: string): Preset[] {
  const presets: Preset[] = [];
  let preset: Preset | null = null;
  let quoted = false;
  for (const line of text.split('\n')) {
    if (!quoted) {
      const section = /^\[(.+)\]\s*$/.exec(line);
      if (section) {
        preset = /^preset\.\d+$/.test(section[1]!) ? { name: '', platform: '' } : null;
        if (preset) presets.push(preset);
        continue;
      }
      const entry = /^(name|platform)="((?:\\.|[^"\\])*)"\s*$/.exec(line);
      if (preset && entry) preset[entry[1] as keyof Preset] = entry[2]!.replace(/\\(.)/g, '$1');
    }
    if ((line.replace(/\\./g, '').split('"').length - 1) % 2) quoted = !quoted;
  }
  return presets.filter((p) => p.name && p.platform);
}

/** Fichier produit par un preset, depuis la racine du projet. */
export function outputFile(preset: Preset): string {
  const slug = slugify(preset.name) || 'jeu';
  const extension = PLATFORMS.find((p) => p.id === preset.platform)?.extension ?? '';
  return `build/${slug}/${preset.platform === 'Web' ? 'index' : slug}${extension}`;
}

/** « 4.7.2.stable.official.ed1daf0bf » donne « 4.7.2.stable », le nom du dossier des modèles. */
export function templatesVersion(output: string): string {
  const match = /^(\d+(?:\.\d+)+\.[a-z]+\d*(?:\.mono)?)/m.exec(output);
  if (!match) throw new Error(`Version de Godot illisible : ${output.trim()}`);
  return match[1]!;
}

export async function godotVersion(binary: string): Promise<string> {
  return templatesVersion((await exec(binary, ['--version'], { timeoutMs: 30_000 })).output);
}

export function templatesDir(version: string): string {
  const data = process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share');
  return path.join(data, 'godot/export_templates', version);
}

export function hasTemplate(version: string, platform: Platform): boolean {
  return existsSync(path.join(templatesDir(version), platform.template));
}

const RELEASES = 'https://github.com/godotengine/godot-builds/releases/download';

/**
 * Télécharge et installe les modèles officiels de la version donnée, après contrôle de leur somme.
 * Un échec ou une interruption ne laisse rien d'installé.
 */
export async function installTemplates(
  version: string,
  { signal, onProgress = () => {} }: { signal?: AbortSignal; onProgress?: (percent: number) => void } = {},
): Promise<void> {
  const release = /^([\d.]+)\.([a-z]+\d*)$/.exec(version);
  if (!release) throw new Error(`Pas de modèles officiels pour Godot ${version}.`);
  const tag = `${release[1]}-${release[2]}`;
  const name = `Godot_v${tag}_export_templates.tpz`;

  const get = async (file: string) => {
    const response = await fetch(`${RELEASES}/${tag}/${file}`, { signal });
    if (!response.ok || !response.body) throw new Error(`Téléchargement impossible (${response.status}) : ${file}`);
    return response;
  };
  const sums = await (await get('SHA512-SUMS.txt')).text();
  const expected = sums.split('\n').map((line) => line.trim().split(/\s+/)).find(([, file]) => file === name)?.[0];
  if (!expected) throw new Error(`Somme de contrôle absente pour ${name}.`);

  const target = templatesDir(version);
  mkdirSync(path.dirname(target), { recursive: true });
  // À côté de la destination : plus d'un gigaoctet ne tient pas forcément dans /tmp.
  const work = mkdtempSync(path.join(path.dirname(target), '.download-'));
  try {
    const response = await get(name);
    const total = Number(response.headers.get('content-length'));
    const hash = createHash('sha512');
    let received = 0;
    const archive = path.join(work, name);
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          received += chunk.length;
          if (total) onProgress(Math.floor((received / total) * 100));
          yield chunk;
        }
      },
      createWriteStream(archive),
      { signal },
    );
    if (hash.digest('hex') !== expected) throw new Error('Somme de contrôle incorrecte : téléchargement abandonné.');
    const unzipped = await exec('unzip', ['-q', archive, '-d', work], { timeoutMs: 600_000 });
    if (unzipped.code !== 0) throw new Error(`Décompression impossible : ${unzipped.output.slice(-500)}`);
    signal?.throwIfAborted();
    rmSync(target, { recursive: true, force: true });
    renameSync(path.join(work, 'templates'), target);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
