/**
 * Co-écriture des spécifications d'un jeu avant la création de son projet. La discussion a lieu dans un
 * brouillon, un dossier hors du registre où l'agent ne fait que lire : abandonner ne laisse aucun projet.
 */
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { isPending, readState, runRequest, type Request, type SpecsPhase } from '../core/agent/session';
import { specsMessage, specsRequest, type Brief } from '../core/brief';
import { IMAGE_MIME, REFERENCES_DIR, saveReference } from '../core/references';
import type { ChatItem, GameKind, Project, SpecsState } from '../shared/api';

export const MAX_SPECS_IMAGES = 10;

/** Ce que les réglages apportent à une demande. */
export type SpecsSettings = Omit<Request, 'project' | 'role' | 'prompt' | 'onEvent'>;

interface Draft {
  project: Project;
  brief: Brief;
  phase: SpecsPhase;
  images: string[];
  /** Images déjà signalées à l'agent : les suivantes le seront au prochain message. */
  announced: number;
  vision: boolean;
  items: ChatItem[];
  /** Messages restés sans réponse (échec, interruption) : l'agent a pu ne pas les garder, le suivant les reprend. */
  unanswered: string[];
  /** Coût estimé de la demande en cours, en plus de celui du brouillon. */
  liveUsd: number;
  run?: { abort: AbortController; done: Promise<void>; startedAt: number };
}

export class SpecsDraft {
  private draft: Draft | null = null;

  constructor(
    private readonly dir: string,
    private readonly emit: (state: SpecsState | null) => void,
    /** Relus à chaque message : un changement de modèle vaut dès la série suivante. */
    private readonly settings: () => Promise<SpecsSettings>,
  ) {}

  state(): SpecsState | null {
    if (!this.draft) return null;
    const { project, brief, phase, images, vision, items, liveUsd, run } = this.draft;
    const { plan, costUsd } = readState(project.dir);
    return {
      id: project.id, name: project.name, kind: project.kind, brief, phase, images, vision, items,
      pending: !run && isPending(plan) ? plan : null, startedAt: run?.startedAt, costUsd: costUsd + liveUsd,
    };
  }

  private publish(): void {
    this.emit(this.state());
  }

  private current(): Draft {
    if (!this.draft) throw new Error('Aucune co-écriture en cours.');
    return this.draft;
  }

  private idle(): Draft {
    const draft = this.current();
    if (draft.run) throw new Error('L’agent travaille : attendez sa réponse ou interrompez-le.');
    return draft;
  }

  /** Ouvre un brouillon vide ; l'agent ne commence qu'à `start`. */
  async prepare(name: string, kind: GameKind, brief: Brief): Promise<void> {
    if (this.draft) throw new Error('Une co-écriture est déjà en cours.');
    // Une description manquante est refusée ici, avant tout appel au modèle.
    specsRequest(name, kind, brief);
    const { vision } = await this.settings();
    if (this.draft) throw new Error('Une co-écriture est déjà en cours.');
    // Reste d'une application fermée en pleine discussion.
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    this.draft = {
      project: { id: randomUUID(), name: name.trim(), kind, dir: this.dir, openedAt: new Date().toISOString() },
      brief, phase: 'ask', images: [], announced: 0, vision: vision !== false, items: [], unanswered: [], liveUsd: 0,
    };
    this.publish();
  }

  addImage(name: string, data: string): string {
    const draft = this.current();
    if (typeof name !== 'string' || typeof data !== 'string') throw new Error('Image invalide.');
    if (draft.images.length >= MAX_SPECS_IMAGES) throw new Error(`${MAX_SPECS_IMAGES} images de référence au plus.`);
    const file = saveReference(draft.project.dir, name, Buffer.from(data, 'base64'));
    draft.images = [...draft.images, file];
    this.publish();
    return file;
  }

  /** Une image signalée à l'agent peut déjà être citée : elle ne se retire plus. */
  removeImage(file: string): void {
    const draft = this.current();
    const index = draft.images.indexOf(file);
    if (index < 0) throw new Error('Image inconnue.');
    if (index < draft.announced) throw new Error('L’agent a déjà vu cette image.');
    draft.images = draft.images.filter((other) => other !== file);
    rmSync(path.join(draft.project.dir, file), { force: true });
    this.publish();
  }

  /** L'image en `data:`, pour sa vignette. */
  image(file: string): string {
    const draft = this.current();
    if (!draft.images.includes(file)) throw new Error('Image inconnue.');
    return `data:${IMAGE_MIME[path.extname(file)]};base64,${readFileSync(path.join(draft.project.dir, file)).toString('base64')}`;
  }

  async start(): Promise<void> {
    const { project, brief, items } = this.idle();
    if (items.length) throw new Error('La co-écriture a déjà commencé.');
    await this.send(specsRequest(project.name, project.kind, brief), 'ask');
  }

  async reply(text: string, phase: SpecsPhase): Promise<void> {
    if (phase !== 'ask' && phase !== 'write') throw new Error(`Phase inconnue : ${String(phase)}`);
    if (!this.idle().items.length) throw new Error('La co-écriture n’a pas commencé.');
    if (!text.trim()) throw new Error('Message vide.');
    await this.send(text.trim(), phase);
  }

  private async send(text: string, phase: SpecsPhase): Promise<void> {
    const settings = await this.settings();
    // Plus d'attente jusqu'à l'inscription : deux envois ne peuvent pas se croiser.
    const draft = this.idle();
    const vision = settings.vision !== false;
    const message = specsMessage(text, phase, draft.images.slice(draft.announced), vision);
    const prompt = draft.unanswered.length
      ? `Mes messages précédents, restés sans réponse :\n\n${draft.unanswered.join('\n\n---\n\n')}\n\n---\n\n${message}`
      : message;
    draft.unanswered.push(message);
    const abort = new AbortController();
    const run = { abort, done: Promise.resolve(), startedAt: Date.now() };
    Object.assign(draft, { phase, vision, announced: draft.images.length, run });
    draft.items.push({ type: 'user', text });
    run.done = runRequest({
      ...settings,
      project: draft.project,
      role: 'director',
      mode: 'plan',
      specs: phase,
      prompt,
      abort,
      // Toute la discussion compte, même après un tour sans question ou interrompu.
      keepConversation: true,
      onEvent: (event) => {
        if (event.type === 'thinking' || event.type === 'checking') return;
        if (event.type === 'usage') draft.liveUsd = event.costUsd;
        else draft.items.push(event);
        // Le coût réel rejoint le brouillon à la fin de la demande.
        if (event.type === 'done') {
          draft.liveUsd = 0;
          if (event.ok) draft.unanswered = [];
        }
        if (this.draft === draft) this.publish();
      },
    }).catch((error: unknown) => {
      draft.items.push({ type: 'done', ok: false, costUsd: 0, error: (error as Error).message });
    }).finally(() => {
      draft.run = undefined;
      draft.liveUsd = 0;
      if (this.draft === draft) this.publish();
    });
    this.publish();
  }

  async stop(): Promise<void> {
    const run = this.draft?.run;
    run?.abort.abort();
    await run?.done;
  }

  /** Attend la fin de la demande en cours. */
  async settled(): Promise<void> {
    await this.draft?.run?.done;
  }

  /** Le brouillon dont on tire un projet : il doit être au repos. */
  ready(): { project: Project } {
    return this.idle();
  }

  /** Copie les images de référence au même endroit dans le projet : les spécifications les citent par leur chemin. */
  copyImages(target: string): void {
    const source = path.join(this.current().project.dir, REFERENCES_DIR);
    if (existsSync(source)) cpSync(source, path.join(target, REFERENCES_DIR), { recursive: true });
  }

  /** Abandonne ou termine la co-écriture : le brouillon disparaît. */
  async close(): Promise<void> {
    const draft = this.draft;
    if (!draft) return;
    await this.stop();
    if (this.draft !== draft) return;
    this.draft = null;
    rmSync(this.dir, { recursive: true, force: true });
    this.publish();
  }
}
