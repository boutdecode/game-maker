/**
 * Le CLI `claude` installé sur la machine : c'est lui qui s'authentifie (connexion
 * claude.ai, Console ou clé API). Game Maker ne lit ni ne stocke aucun identifiant.
 *
 * Réservé à un usage personnel : une application distribuée à des tiers ne peut pas
 * leur proposer la connexion claude.ai.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { exec } from '../exec';

export function locateClaude(override = process.env.GAME_MAKER_CLAUDE): string {
  const candidates = override
    ? [override]
    : (process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, 'claude'));
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('CLI « claude » introuvable. Installez Claude Code ou définissez GAME_MAKER_CLAUDE.');
  return found;
}

/** Variables propres à une session Claude Code en cours, à ne pas transmettre. */
const PARENT_SESSION = /^(CLAUDECODE$|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SESSION|CHILD|MESSAGING))/;

export function claudeEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(source).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !PARENT_SESSION.test(entry[0]),
  ));
}

export interface ClaudeAuth {
  loggedIn: boolean;
  authMethod?: string;
  subscriptionType?: string;
}

export async function claudeAuth(binary: string): Promise<ClaudeAuth> {
  const { output } = await exec(binary, ['auth', 'status'], { env: claudeEnv(), timeoutMs: 30_000 });
  try {
    return JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1)) as ClaudeAuth;
  } catch {
    throw new Error('Réponse inattendue de « claude auth status ». Mettez Claude Code à jour.');
  }
}
