/**
 * Hugging Face : recherche de dépôts GGUF (servis ensuite par Ollama) et téléchargement
 * de fichiers de poids (pour ComfyUI). Le jeton n'est envoyé qu'à huggingface.co.
 */
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Progress } from '../agent/ollama';

export const HF_URL = 'https://huggingface.co';

export interface HfRepo {
  id: string;
  downloads: number;
  likes: number;
  /** Accès soumis à l'acceptation d'une licence : un jeton est nécessaire. */
  gated: boolean;
}

export interface GgufVariant {
  /** Quantisation, à mettre après « : » dans le nom Ollama : Q4_K_M, Q8_0… */
  quant: string;
  file: string;
  size?: number;
}

const headers = (token?: string): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {});

async function getJson<T>(url: string, token?: string, base = HF_URL): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { headers: headers(token), signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error(`Hugging Face injoignable (${base}).`);
  }
  if (response.status === 401 || response.status === 403) throw new Error('Hugging Face refuse l’accès : jeton absent ou invalide, ou licence du modèle à accepter sur son site.');
  if (response.status === 404) throw new Error('Dépôt Hugging Face introuvable.');
  if (!response.ok) throw new Error(`Hugging Face a répondu ${response.status}.`);
  return (await response.json()) as T;
}

/** Dépôts GGUF les plus téléchargés correspondant à la recherche. */
export async function searchGguf(query: string, token?: string, base = HF_URL): Promise<HfRepo[]> {
  const url = new URL('/api/models', base);
  url.searchParams.set('search', query.trim());
  url.searchParams.set('filter', 'gguf');
  url.searchParams.set('sort', 'downloads');
  url.searchParams.set('direction', '-1');
  url.searchParams.set('limit', '30');
  const found = await getJson<{ id?: string; modelId?: string; downloads?: number; likes?: number; gated?: boolean | string }[]>(url.href, token, base);
  return found.map((repo) => ({
    id: repo.id ?? repo.modelId ?? '',
    downloads: repo.downloads ?? 0,
    likes: repo.likes ?? 0,
    gated: Boolean(repo.gated),
  })).filter((repo) => repo.id);
}

/** Quantisation lue dans un nom de fichier GGUF : « Qwen3-8B-Q4_K_M.gguf » → Q4_K_M. */
export function quantOf(file: string): string | null {
  const match = /[-_.]((?:I?Q\d+(?:_[A-Z0-9]+)*)|F16|BF16|F32)(?:-\d{5}-of-\d{5})?\.gguf$/i.exec(path.basename(file));
  return match ? match[1]!.toUpperCase() : null;
}

/** Quantisations proposées par un dépôt GGUF, de la plus légère à la plus lourde. */
export async function ggufVariants(repo: string, token?: string, base = HF_URL): Promise<GgufVariant[]> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Dépôt invalide : attendu « organisation/nom ».');
  const info = await getJson<{ siblings?: { rfilename: string; size?: number }[] }>(
    new URL(`/api/models/${repo}?blobs=true`, base).href, token, base,
  );
  const variants = new Map<string, GgufVariant>();
  for (const sibling of info.siblings ?? []) {
    // Les projecteurs multimodaux (mmproj) ne sont pas des modèles à lancer.
    if (!sibling.rfilename.endsWith('.gguf') || /mmproj/i.test(sibling.rfilename)) continue;
    const quant = quantOf(sibling.rfilename);
    if (!quant) continue;
    const known = variants.get(quant);
    // Un modèle découpé en plusieurs fichiers : on additionne.
    variants.set(quant, { quant, file: known?.file ?? sibling.rfilename, size: (known?.size ?? 0) + (sibling.size ?? 0) || undefined });
  }
  return [...variants.values()].sort((a, b) => (a.size ?? 0) - (b.size ?? 0));
}

/**
 * Télécharge `file` du dépôt dans `dest`. Écrit d'abord `<dest>.part`, reprise comprise
 * (en-tête Range), et ne le renomme qu'une fois complet.
 */
export async function downloadFile(
  repo: string, file: string, dest: string, options: { token?: string; onProgress?: Progress; signal?: AbortSignal; base?: string } = {},
): Promise<void> {
  if (existsSync(dest)) return;
  const partial = `${dest}.part`;
  mkdirSync(path.dirname(dest), { recursive: true });
  const already = existsSync(partial) ? statSync(partial).size : 0;
  const url = new URL(`/${repo}/resolve/main/${file.split('/').map(encodeURIComponent).join('/')}`, options.base ?? HF_URL);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { ...headers(options.token), ...(already ? { range: `bytes=${already}-` } : {}) },
      signal: options.signal,
    });
  } catch {
    if (options.signal?.aborted) throw new Error('Téléchargement annulé.');
    throw new Error('Hugging Face injoignable.');
  }
  if (response.status === 401 || response.status === 403) throw new Error(`Accès refusé à ${repo} : renseignez un jeton Hugging Face et acceptez la licence du modèle sur son site.`);
  if (!response.ok || !response.body) throw new Error(`Hugging Face a répondu ${response.status} pour ${repo}/${file}.`);
  // 206 : le serveur reprend où l'on s'était arrêté ; 200 : il renvoie tout, on repart de zéro.
  const resumed = response.status === 206;
  const start = resumed ? already : 0;
  const total = Number(response.headers.get('content-length') ?? 0) + start;
  let received = start;
  let last = 0;
  const body = Readable.fromWeb(response.body as never);
  body.on('data', (chunk: Buffer) => {
    received += chunk.length;
    const now = Date.now();
    if (now - last > 250) {
      last = now;
      options.onProgress?.(total ? received / total : null, file);
    }
  });
  try {
    await pipeline(body, createWriteStream(partial, { flags: resumed ? 'a' : 'w' }), { signal: options.signal });
  } catch (error) {
    if (options.signal?.aborted) throw new Error('Téléchargement annulé.', { cause: error });
    throw error;
  }
  renameSync(partial, dest);
  options.onProgress?.(1, file);
}
