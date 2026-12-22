/**
 * Délai d'inactivité : une demande dont le modèle ne répond plus (flux de l'API resté ouvert sans rien envoyer)
 * attendrait indéfiniment, le CLI ne s'en rendant pas compte. Le temps ne compte pas pendant un outil
 * (Godot, Blender, export… ont leurs propres limites) ni pendant un contrôle de l'application ;
 * une délégation, elle, compte : le rôle délégué envoie ses messages.
 */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

/** Par défaut : 10 minutes sans aucun message du modèle. */
export const IDLE_TIMEOUT_MS = 10 * 60_000;

/** Outils dont le temps compte : le rôle délégué envoie ses messages. */
const DELEGATIONS = new Set(['Agent', 'Task']);

export class Watchdog {
  private last: number;
  private readonly pending = new Set<string>();
  private working = 0;
  private fired = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    readonly idleMs: number,
    private readonly onIdle: () => void,
    private readonly now: () => number = Date.now,
  ) {
    this.last = now();
    this.timer = setInterval(() => this.check(), Math.max(50, Math.min(15_000, idleMs / 4)));
    this.timer.unref?.();
  }

  /** Le délai est dépassé et la demande a été interrompue. */
  get stalled(): boolean {
    return this.fired;
  }

  /** Un message du flux : le modèle répond ; ses appels d'outils suspendent le décompte jusqu'à leur résultat. */
  record(message: SDKMessage): void {
    this.last = this.now();
    const content = message.type === 'assistant' || message.type === 'user' ? message.message.content : undefined;
    if (!Array.isArray(content)) return;
    for (const block of content as { type: string; id?: string; name?: string; tool_use_id?: string }[]) {
      if (block.type === 'tool_use' && block.id && !DELEGATIONS.has(block.name ?? '')) this.pending.add(block.id);
      else if (block.type === 'tool_result' && block.tool_use_id) this.pending.delete(block.tool_use_id);
    }
  }

  /** Travail de l'application (contrôle du projet…) pendant lequel le modèle n'a rien à envoyer. */
  async busy<T>(work: () => Promise<T>): Promise<T> {
    this.working++;
    try {
      return await work();
    } finally {
      this.working--;
      this.last = this.now();
    }
  }

  check(): void {
    if (this.fired || this.pending.size || this.working) return;
    if (this.now() - this.last < this.idleMs) return;
    this.fired = true;
    this.stop();
    this.onIdle();
  }

  stop(): void {
    clearInterval(this.timer);
  }
}

export const idleMessage = (idleMs: number) => `Le modèle ne répond plus depuis ${Math.round(idleMs / 60_000) || '<1'} min : demande interrompue. Relancez-la ; le travail déjà fait est gardé.`;
