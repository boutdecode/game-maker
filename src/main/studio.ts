/** Service de l'application, indépendant d'Electron pour pouvoir être testé. */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { claudeAuth, locateClaude } from '../core/agent/claude';
import { DEFAULT_OLLAMA_URL, isKnownModel, isOllamaModel, isOllamaUrl, listOllamaModels, ollamaName, OLLAMA_PREFIX } from '../core/agent/ollama';
import { readQuota } from '../core/agent/quota';
import { Coordinator, type Ticket } from '../core/agent/coordinator';
import { DEFAULT_EFFORT, EFFORTS, MAX_COMPACT_WINDOW, MIN_COMPACT_WINDOW, MODES, plans, ROLE_EFFORTS, ROLES, type Effort, type Mode } from '../core/agent/roles';
import { briefPrompt, type Brief } from '../core/brief';
import { DEFAULT_MODEL, discardPlan, forgetSession, forgetThread, isPending, MAIN_CHAT, planOwner, readState, runRequest, threadOf } from '../core/agent/session';
import { CAPTURES_DIR, listCaptures } from '../core/captures';
import { debugPrompt, openLog } from '../core/debug';
import { ideaById, ideaOfChat, listIdeas, saveIdea, tasksOf, updateIdea } from '../core/ideas';
import { importExternal } from '../core/library/external';
import { AssetLibrary } from '../core/library/library';
import { appRoot, resolveInside } from '../core/paths';
import { Checkpoints } from '../core/project/checkpoints';
import { locked, trust, untrusted } from '../core/project/git';
import { History, saveHistory, slugify } from '../core/project/history';
import { ProjectRegistry } from '../core/project/registry';
import { godotVersion, hasTemplate, installTemplates, outputFile, parsePresets, PLATFORMS, type Preset } from '../core/tools/export';
import { findXvfb, Godot, parseErrors } from '../core/tools/godot';
import { locateTools } from '../core/tools/locate';
import { GameStream } from '../core/tools/stream';
import type {
  Activity, AssetType, BuildInfo, BuildResult, ChatItem, ChatTab, Folder, GameKind, Idea, IdeaDraft, IdeaStatus, LibraryFolder, LibrarySearch, Project, RoleId, Settings, Status, StudioApi, StudioEvent, Workspace,
} from '../shared/api';

const MAX_TEXT = 2_000_000;
const AUTOSAVE_MS = 5 * 60_000;
const HIDDEN = /^\.|\.(import|uid)$/;
const MAX_PATHS = 50_000;
const CHAT_ID = /^c\d+$/;
const NEW_CHAT = 'Nouveau chat';

export class Studio implements StudioApi {
  private readonly registry: ProjectRegistry;
  private current: Project | null = null;
  /** Demandes en cours, une par onglet au plus. */
  private readonly runs = new Map<string, { projectId: string; role: RoleId; abort: AbortController; done: Promise<void>; startedAt: number }>();
  private readonly coordinator = new Coordinator();
  private game: ChildProcess | null = null;
  /** Diffusion de la partie en cours au navigateur, en mode web. */
  private stream: GameStream | null = null;
  /** Parties arrêtées par le studio lui-même : leurs logs ne sont pas analysés. */
  private readonly abandoned = new WeakSet<ChildProcess>();
  private checking = false;
  private building: { abort: AbortController } | null = null;
  private installing: { abort: AbortController; percent: number } | null = null;
  private readonly autosaveTimer: NodeJS.Timeout;

  constructor(
    private readonly dataDir: string,
    private readonly emit: (event: StudioEvent) => void,
    /** Mode web : la partie tourne dans un écran virtuel diffusé au navigateur plutôt que dans une fenêtre. */
    private readonly options: { streamGame?: boolean } = {},
  ) {
    this.registry = new ProjectRegistry(dataDir);
    this.autosaveTimer = setInterval(() => void this.autosave(), AUTOSAVE_MS).unref();
  }

  // --- Réglages et état -------------------------------------------------

  async getSettings(): Promise<Settings> {
    const file = path.join(this.dataDir, 'settings.json');
    const saved = existsSync(file) ? migrate(JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings> & Legacy) : {};
    return { model: DEFAULT_MODEL, models: {}, effort: DEFAULT_EFFORT, efforts: { ...ROLE_EFFORTS }, budgetUsd: 5, ...saved };
  }

  async saveSettings(settings: Settings): Promise<void> {
    if (!(settings.budgetUsd > 0)) throw new Error('Le budget doit être positif.');
    const known = (effort: unknown) => EFFORTS.some(([id]) => id === effort);
    if (!known(settings.effort) || !Object.values(settings.efforts ?? {}).every((effort) => effort === undefined || known(effort))) {
      throw new Error('Niveau d’effort inconnu.');
    }
    const compact = settings.compactWindow;
    if (compact !== undefined && !(Number.isInteger(compact) && compact >= MIN_COMPACT_WINDOW && compact <= MAX_COMPACT_WINDOW)) {
      throw new Error(`La fenêtre de compaction doit être entre ${MIN_COMPACT_WINDOW / 1000} et ${MAX_COMPACT_WINDOW / 1000} milliers de tokens.`);
    }
    if (![settings.model, ...Object.values(settings.models ?? {})].every((model) => model === undefined || isKnownModel(model))) {
      throw new Error('Modèle inconnu : claude-… ou un modèle Ollama.');
    }
    if (settings.ollama?.url && !isOllamaUrl(settings.ollama.url)) throw new Error('Adresse d’Ollama invalide (http://hôte:port).');
    if (settings.libraryDir && !existsSync(settings.libraryDir)) throw new Error('Dossier bibliothèque introuvable.');
    mkdirSync(this.dataDir, { recursive: true });
    writeFileSync(path.join(this.dataDir, 'settings.json'), JSON.stringify(settings, null, 2));
  }

  async ollamaModels(url?: string): Promise<string[]> {
    if (url && !isOllamaUrl(url)) throw new Error('Adresse d’Ollama invalide (http://hôte:port).');
    return listOllamaModels(url || (await this.getSettings()).ollama?.url || DEFAULT_OLLAMA_URL);
  }

  /** Modèle de chaque rôle et l'adresse d'Ollama, pour ceux qui y tournent. */
  private modelSetup(settings: Settings): { models: Record<RoleId, string>; ollama: { url: string } } {
    return {
      models: Object.fromEntries(Object.keys(ROLES).map((id) => [id, settings.models[id as RoleId] || settings.model])) as Record<RoleId, string>,
      ollama: { url: settings.ollama?.url || DEFAULT_OLLAMA_URL },
    };
  }

  async status(): Promise<Status> {
    const settings = await this.getSettings();
    const found = (name: 'godot' | 'blender') => {
      try {
        return Boolean(locateTools({ godot: settings.godot, blender: settings.blender })[name]);
      } catch {
        return false;
      }
    };
    const models = Object.values(this.modelSetup(settings).models);
    const local = [...new Set(models.filter(isOllamaModel).map(ollamaName))];
    const parts: Status['claude'][] = [];
    if (models.some((model) => !isOllamaModel(model))) {
      try {
        const auth = await claudeAuth(locateClaude(settings.claude || undefined));
        parts.push({
          ok: auth.loggedIn,
          subscription: auth.authMethod === 'claude.ai',
          detail: auth.loggedIn
            ? `Claude : ${auth.authMethod}${auth.subscriptionType ? ` (${auth.subscriptionType})` : ''}`
            : 'Claude : non connecté, lancez « claude auth login »',
        });
      } catch (error) {
        parts.push({ ok: false, subscription: false, detail: (error as Error).message });
      }
    }
    if (local.length) {
      // Le CLI reste nécessaire, sans connexion : il parle à Ollama.
      const url = settings.ollama?.url || DEFAULT_OLLAMA_URL;
      try {
        locateClaude(settings.claude || undefined);
        const installed = await listOllamaModels(url);
        const missing = local.filter((model) => !installed.includes(model));
        parts.push({
          ok: missing.length === 0,
          subscription: false,
          detail: missing.length ? `Ollama (${url}) : ${missing.join(', ')} non installé(s) ou sans appel d’outils` : `Ollama (${url}) : ${local.length} modèle(s) prêt(s)`,
        });
      } catch (error) {
        parts.push({ ok: false, subscription: false, detail: (error as Error).message });
      }
    }
    const claude: Status['claude'] = {
      ok: parts.every((part) => part.ok),
      subscription: parts.some((part) => part.subscription),
      detail: parts.map((part) => part.detail).join(' · '),
    };
    return {
      claude,
      godot: found('godot'),
      blender: found('blender'),
      bwrap: existsSync('/usr/bin/bwrap'),
      xvfb: findXvfb() !== null,
    };
  }

  async quota() {
    const settings = await this.getSettings();
    // Les modèles locaux n'entament aucun forfait.
    if (Object.values(this.modelSetup(settings).models).every(isOllamaModel)) return { available: false, plan: null, windows: [] };
    return readQuota(locateClaude(settings.claude || undefined));
  }

  async activity(): Promise<Activity> {
    return {
      busy: this.runs.values().next().value?.projectId ?? null,
      runs: [...this.runs].map(([chat, { role, startedAt }]) => ({ chat, role, startedAt })),
      playing: this.game !== null,
      streaming: this.stream !== null,
      mouseCaptured: this.stream?.captured ?? false,
      checking: this.checking,
      building: this.building !== null,
      installing: this.installing?.percent ?? null,
    };
  }

  private async publishActivity(): Promise<void> {
    this.emit({ type: 'activity', activity: await this.activity() });
  }

  // --- Projets ----------------------------------------------------------

  async listProjects() {
    return this.registry.list().map((project) => {
      const shot = path.join(project.dir, '.godot/gamemaker/screenshot.png');
      return {
        ...project,
        missing: !existsSync(path.join(project.dir, 'project.godot')),
        thumbnail: existsSync(shot) ? `data:image/png;base64,${readFileSync(shot).toString('base64')}` : undefined,
      };
    });
  }

  async createProject(name: string, kind: GameKind, parent: string): Promise<Project> {
    const slug = slugify(name);
    if (!slug) throw new Error('Nom de projet invalide.');
    return this.registry.create(name.trim(), kind, path.join(parent, slug));
  }

  /** Fait écrire par le développeur le AGENTS.md et le wiki du projet ouvert, dans un onglet dédié qui est rendu. */
  async describeGame(brief: Brief): Promise<string> {
    // Avant d'ouvrir l'onglet : une fiche incomplète n'en laisse pas un vide.
    const prompt = briefPrompt(brief);
    const chat = await this.newChat();
    await this.renameChat(chat, '📝 AGENTS.md');
    await this.send(chat, 'developer', prompt);
    return chat;
  }

  async importProject(dir: string, kind: GameKind): Promise<Project> {
    return this.registry.import(dir, kind);
  }

  async removeProject(id: string): Promise<void> {
    if (this.current?.id === id) await this.stop();
    if (this.current?.id === id) {
      this.abandonGame();
      this.building?.abort.abort();
      this.current = null;
    }
    this.registry.remove(id);
  }

  async untrustedRepository(id: string): Promise<string | null> {
    const dir = this.registry.list().find((p) => p.id === id)?.dir;
    return dir && existsSync(dir) ? untrusted(dir) : null;
  }

  async trustRepository(id: string): Promise<void> {
    const dir = this.registry.list().find((p) => p.id === id)?.dir;
    if (!dir) throw new Error('Projet introuvable.');
    trust(dir);
  }

  /** Un seul projet ouvert : en changer interrompt l'agent et le jeu du précédent. */
  async openProject(id: string): Promise<Workspace> {
    const project = this.registry.list().find((p) => p.id === id);
    if (!project) throw new Error('Projet introuvable.');
    if (!existsSync(path.join(project.dir, 'project.godot'))) throw new Error(`Dossier introuvable : ${project.dir}`);
    if (this.current && this.current.id !== id) {
      await this.stop();
      this.abandonGame();
      this.building?.abort.abort();
      await this.autosave();
    }
    this.current = project;
    this.registry.touch(id);
    try {
      await locked(project.dir, () => new History(project.dir).ensure('Import du projet'));
    } catch (error) {
      this.log(project, `Historique git : ${(error as Error).message}`);
    }
    return this.refresh();
  }

  private project(): Project {
    if (!this.current) throw new Error('Aucun projet ouvert.');
    return this.current;
  }

  async refresh(): Promise<Workspace> {
    const project = this.project();
    const state = readState(project.dir);
    return {
      project,
      chats: this.chatIds(project).map((id) => this.loadChat(project, id, threadOf(state, id).plan ?? null)),
      costUsd: state.costUsd,
      undo: new Checkpoints(project.dir).list()[0]?.label ?? null,
    };
  }

  // --- Historique -------------------------------------------------------

  /** Seulement sous le verrou du dossier ; sinon, passer par `commit`. */
  private async save(project: Project, message: string, file?: string): Promise<void> {
    if (await saveHistory(project.dir, message, (text) => this.log(project, text), file)) {
      this.emit({ type: 'files', projectId: project.id });
    }
  }

  private commit(project: Project, message: string, file?: string): Promise<void> {
    return locked(project.dir, () => this.save(project, message, file));
  }

  /** Rattrape ce qui a changé hors de l'application (éditeur Godot, Blender…). */
  async autosave(): Promise<void> {
    const project = this.current;
    if (!project || this.runs.size || !existsSync(path.join(project.dir, 'project.godot'))) return;
    await this.commit(project, 'chore: sauvegarde automatique');
  }

  async history() {
    return new History(this.project().dir).log();
  }

  async commitDetail(hash: string) {
    return new History(this.project().dir).show(hash);
  }

  async branches() {
    return new History(this.project().dir).branches();
  }

  async switchBranch(branch: string): Promise<void> {
    if (this.runs.size) throw new Error('Arrêtez l’agent avant de changer de branche.');
    const project = this.project();
    await locked(project.dir, async () => {
      // Le travail en cours reste sur la branche qu'on quitte.
      await this.save(project, 'chore: sauvegarde automatique');
      new History(project.dir).switchTo(branch);
    });
    this.emit({ type: 'files', projectId: project.id });
    this.log(project, `Branche : ${branch}`);
  }

  async mergeBranch(): Promise<void> {
    if (this.runs.size) throw new Error('Arrêtez l’agent avant de fusionner.');
    const project = this.project();
    await locked(project.dir, async () => {
      await this.save(project, 'chore: sauvegarde automatique');
      try {
        const { branch, into } = new History(project.dir).merge();
        // Annuler une demande d'avant la fusion effacerait aussi ce qu'elle a apporté.
        new Checkpoints(project.dir).forget();
        this.log(project, `${branch} fusionnée dans ${into}.`);
      } finally {
        this.emit({ type: 'files', projectId: project.id });
      }
    });
  }

  // --- Fichiers ---------------------------------------------------------

  /** `hidden` ajoute les fichiers masqués ; le dépôt git reste toujours à part. */
  async folder(dir: string, hidden = false, limit = 200): Promise<Folder> {
    const entries = this.entries(dir, hidden);
    const nodes = entries.slice(0, limit)
      .map((entry) => ({ path: dir ? `${dir}/${entry.name}` : entry.name, name: entry.name, dir: entry.isDirectory() }));
    return { nodes, rest: entries.length - nodes.length };
  }

  /** Parcours en largeur : la limite ne coupe que les niveaux les plus profonds. */
  async paths(): Promise<string[]> {
    const found: string[] = [];
    const queue = [''];
    for (let next = 0; next < queue.length && found.length < MAX_PATHS; next++) {
      const dir = queue[next]!;
      for (const entry of this.entries(dir, false).slice(0, MAX_PATHS - found.length)) {
        const rel = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) queue.push(rel);
        found.push(entry.isDirectory() ? `${rel}/` : rel);
      }
    }
    return found;
  }

  /** Contenu d'un dossier du projet, dossiers d'abord, sans les liens symboliques. */
  private entries(dir: string, hidden: boolean) {
    return readdirSync(resolveInside(this.project().dir, dir || '.'), { withFileTypes: true })
      .filter((entry) => (hidden ? entry.name !== '.git' : !HIDDEN.test(entry.name)) && !entry.isSymbolicLink())
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  }

  async captures() {
    return listCaptures(this.project().dir);
  }

  /** Dossier des captures du projet ouvert, créé au besoin. */
  capturesDir(): string {
    const dir = resolveInside(this.project().dir, CAPTURES_DIR);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  async readFile(file: string): Promise<string> {
    const target = resolveInside(this.project().dir, file);
    if (statSync(target).size > MAX_TEXT) throw new Error('Fichier trop gros pour l’éditeur.');
    return readFileSync(target, 'utf8');
  }

  async writeFile(file: string, content: string): Promise<void> {
    const project = this.project();
    const target = resolveInside(project.dir, file);
    const rel = path.relative(resolveInside(project.dir, '.'), target);
    if (/^\.(git|gamemaker)(\/|$)/.test(rel)) throw new Error('Fichier protégé.');
    writeFileSync(target, content);
    await this.commit(project, `chore: édition de ${rel}`, rel);
  }

  // --- Agents -----------------------------------------------------------

  private chatDir(project: Project, chat: string): string {
    if (chat !== MAIN_CHAT && !CHAT_ID.test(chat)) throw new Error('Onglet inconnu.');
    return path.join(project.dir, '.gamemaker/chats', chat === MAIN_CHAT ? '' : chat);
  }

  /** Le principal, puis les autres du plus ancien au plus récent. */
  private chatIds(project: Project): string[] {
    const dir = this.chatDir(project, MAIN_CHAT);
    const others = existsSync(dir) ? readdirSync(dir).filter((name) => CHAT_ID.test(name)).sort() : [];
    return [MAIN_CHAT, ...others];
  }

  private loadChat(project: Project, id: string, pending: ChatTab['pending']): ChatTab {
    const items: ChatTab['items'] = {};
    for (const role of Object.keys(ROLES) as RoleId[]) {
      const file = path.join(this.chatDir(project, id), `${role}.jsonl`);
      if (!existsSync(file)) continue;
      items[role] = readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-500)
        .map((line) => JSON.parse(line) as ChatItem);
    }
    return { id, title: this.chatTitle(project, id), items, pending };
  }

  /** Le nom choisi, sinon le début du premier message envoyé dans l'onglet. */
  private chatTitle(project: Project, chat: string): string {
    const file = path.join(this.chatDir(project, chat), 'title');
    if (existsSync(file)) return readFileSync(file, 'utf8');
    return chat === MAIN_CHAT ? 'Principal' : NEW_CHAT;
  }

  private record(project: Project, chat: string, role: RoleId, item: ChatItem): void {
    const dir = this.chatDir(project, chat);
    mkdirSync(dir, { recursive: true });
    const title = path.join(dir, 'title');
    if (chat !== MAIN_CHAT && item.type === 'user' && !existsSync(title)) {
      writeFileSync(title, item.text.trim().split('\n')[0]!.slice(0, 40));
    }
    appendFileSync(path.join(dir, `${role}.jsonl`), `${JSON.stringify(item)}\n`);
    this.emit({ type: 'chat', projectId: project.id, chat, role, item });
  }

  private openChat(chat: string): Project {
    const project = this.project();
    if (!existsSync(this.chatDir(project, chat)) && chat !== MAIN_CHAT) throw new Error('Onglet inconnu.');
    return project;
  }

  async newChat(): Promise<string> {
    const project = this.project();
    let stamp = Date.now();
    while (existsSync(this.chatDir(project, `c${stamp}`))) stamp++;
    mkdirSync(this.chatDir(project, `c${stamp}`), { recursive: true });
    return `c${stamp}`;
  }

  async renameChat(chat: string, title: string): Promise<void> {
    const name = title.trim().slice(0, 40);
    if (!name) throw new Error('Nom d’onglet vide.');
    const dir = this.chatDir(this.openChat(chat), chat);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'title'), name);
  }

  async closeChat(chat: string): Promise<void> {
    if (chat === MAIN_CHAT) throw new Error('L’onglet principal ne se ferme pas.');
    if (this.runs.has(chat)) throw new Error('Arrêtez l’agent avant de fermer l’onglet.');
    const project = this.openChat(chat);
    rmSync(this.chatDir(project, chat), { recursive: true, force: true });
    forgetThread(project.dir, chat);
    const idea = ideaOfChat(project.dir, chat);
    if (!idea) return;
    updateIdea(project.dir, idea.id, { chat: undefined, status: idea.status === 'challenging' ? 'new' : idea.status });
    this.emit({ type: 'files', projectId: project.id });
  }

  /** Démarre une demande et rend la main aussitôt ; la suite arrive en évènements. */
  async send(chat: string, role: RoleId, prompt: string, effort?: Effort, mode?: Mode): Promise<void> {
    if (!Object.hasOwn(ROLES, role)) throw new Error(`Rôle inconnu : ${role}`);
    if (!prompt.trim()) throw new Error('Demande vide.');
    if (effort !== undefined && !EFFORTS.some(([id]) => id === effort)) throw new Error(`Effort inconnu : ${effort}`);
    if (mode !== undefined && !MODES.some(([id]) => id === mode)) throw new Error(`Mode inconnu : ${mode}`);
    const pending = threadOf(readState(this.openChat(chat).dir), chat).plan;
    if (isPending(pending)) {
      // Réponses et remarques reviennent au plan en attente ; un autre plan attend qu'on en finisse.
      if (planOwner(pending) === role) mode = 'plan';
      else if (plans(role, mode)) throw new Error(`Validez ou abandonnez d’abord le plan de ${ROLES[planOwner(pending)].title}.`);
    }
    await this.start(chat, role, prompt, undefined, undefined, effort, mode);
  }

  async newSession(chat: string, role: RoleId): Promise<void> {
    if (!Object.hasOwn(ROLES, role)) throw new Error(`Rôle inconnu : ${role}`);
    if (this.runs.has(chat)) throw new Error('Un agent travaille déjà dans cet onglet.');
    const project = this.openChat(chat);
    const plan = threadOf(readState(project.dir), chat).plan;
    if (plan && planOwner(plan) === role) {
      throw new Error('Validez ou abandonnez d’abord le plan en cours.');
    }
    if (!forgetSession(project.dir, chat, role)) return;
    this.record(project, chat, role, { type: 'note', text: 'Nouvelle conversation : l’agent repart sans l’historique ci-dessus.' });
  }

  /** Fait exécuter par l'équipe le plan, éventuellement retouché par l'utilisateur. */
  async approvePlan(chat: string, plan: string): Promise<void> {
    const project = this.openChat(chat);
    const pending = threadOf(readState(project.dir), chat).plan;
    if (!pending?.plan) throw new Error('Aucun plan à valider.');
    if (!plan.trim()) throw new Error('Le plan est vide.');
    const idea = ideaOfChat(project.dir, chat);
    if (idea && idea.status !== 'tasked') throw new Error('Retenez d’abord l’idée, puis lancez-la depuis la boîte à idées.');
    await this.start(chat, planOwner(pending), '', plan);
  }

  async discardPlan(chat: string): Promise<void> {
    if (this.runs.has(chat)) throw new Error('Un agent travaille déjà dans cet onglet.');
    const project = this.openChat(chat);
    const pending = threadOf(readState(project.dir), chat).plan;
    discardPlan(project.dir, chat);
    this.record(project, chat, pending ? planOwner(pending) : 'director', { type: 'note', text: 'Plan abandonné.' });
  }

  /** `prepare` s'exécute une fois la demande acceptée, avant que l'agent ne commence. */
  private async start(chat: string, role: RoleId, prompt: string, approved?: string, prepare?: () => void, effort?: Effort, mode?: Mode): Promise<void> {
    const settings = await this.getSettings();
    const { models, ollama } = this.modelSetup(settings);
    // Plus d'attente jusqu'à l'inscription de la demande : deux envois ne peuvent pas se croiser.
    const project = this.openChat(chat);
    const ticket: Ticket = this.coordinator.join({
      chat,
      name: this.chatTitle(project, chat),
      writes: !plans(role, mode, approved),
      plan: approved !== undefined,
      exclusive: approved !== undefined && settings.branches,
    });
    try {
      prepare?.();
    } catch (error) {
      ticket.release();
      throw error;
    }
    const idea = ideaOfChat(project.dir, chat);
    const abort = new AbortController();
    const run = { projectId: project.id, role, abort, done: Promise.resolve(), startedAt: Date.now() };
    this.runs.set(chat, run);
    run.done = (async () => {
      try {
        this.record(project, chat, role, { type: 'user', text: approved === undefined ? prompt : 'Plan validé.' });
        await runRequest({
          project,
          chat,
          ticket,
          role,
          prompt,
          approved,
          mode,
          challenge: idea !== undefined && idea.status !== 'tasked',
          claude: locateClaude(settings.claude || undefined),
          tools: locateTools({ godot: settings.godot, blender: settings.blender }),
          library: settings.libraryDir ? new AssetLibrary(settings.libraryDir, this.dataDir) : undefined,
          models,
          ollama,
          efforts: Object.fromEntries(Object.keys(ROLES).map((id) => [id, settings.efforts[id as RoleId] || settings.effort])),
          effort,
          maxBudgetUsd: settings.budgetUsd,
          abort,
          branches: settings.branches,
          parallel: settings.parallel ?? true,
          compactWindow: settings.compactWindow,
          onWarning: (text) => this.log(project, text),
          onEvent: (event) => {
            if (event.type === 'usage') {
              this.emit({ type: 'usage', projectId: project.id, chat, tokens: event.tokens, costUsd: event.costUsd });
              return;
            }
            if (event.type === 'plan' && idea) updateIdea(project.dir, idea.id, { plan: event.plan });
            this.record(project, chat, role, event);
            if (event.type === 'tool' || event.type === 'result' || event.type === 'capture') this.emit({ type: 'files', projectId: project.id });
          },
        });
      } catch (error) {
        this.record(project, chat, role, { type: 'done', ok: false, costUsd: 0, error: (error as Error).message });
      } finally {
        ticket.release();
        this.runs.delete(chat);
        this.emit({ type: 'files', projectId: project.id });
        await this.publishActivity();
      }
    })();
    await this.publishActivity();
  }

  async stop(chat?: string): Promise<void> {
    const runs = [...this.runs].filter(([id]) => chat === undefined || id === chat).map(([, run]) => run);
    for (const run of runs) run.abort.abort();
    await Promise.all(runs.map((run) => run.done));
  }

  /** Attend la fin des demandes en cours. */
  async idle(): Promise<void> {
    await Promise.all([...this.runs.values()].map((run) => run.done));
  }

  async undo(): Promise<string | null> {
    if (this.runs.size) throw new Error('Arrêtez l’agent avant d’annuler.');
    const project = this.project();
    return locked(project.dir, async () => {
      const label = await new Checkpoints(project.dir).undo();
      if (label) {
        this.emit({ type: 'files', projectId: project.id });
        this.log(project, `Annulé : ${label}`);
        await this.save(project, `revert: ${label}`);
      }
      return label;
    });
  }

  // --- Boîte à idées ----------------------------------------------------

  async ideas(): Promise<Idea[]> {
    return listIdeas(this.project().dir);
  }

  async saveIdea(draft: IdeaDraft): Promise<Idea> {
    const project = this.project();
    const idea = saveIdea(project.dir, draft);
    this.emit({ type: 'files', projectId: project.id });
    return idea;
  }

  /** L'onglet de l'idée, ouvert au besoin. */
  private async ideaChat(project: Project, idea: Idea): Promise<string> {
    if (idea.chat && existsSync(this.chatDir(project, idea.chat))) return idea.chat;
    const chat = await this.newChat();
    await this.renameChat(chat, `💡 ${idea.title}`);
    updateIdea(project.dir, idea.id, { chat });
    return chat;
  }

  private idleIdea(project: Project, id: string): Idea {
    const idea = ideaById(project.dir, id);
    if (idea.chat && this.runs.has(idea.chat)) throw new Error('Un agent travaille sur cette idée.');
    return idea;
  }

  async challengeIdea(id: string): Promise<string> {
    const project = this.project();
    const idea = this.idleIdea(project, id);
    const chat = await this.ideaChat(project, idea);
    const prompt = [
      `Challenge cette idée : ${idea.title}`,
      idea.description,
      idea.plan && `Plan proposé la dernière fois, à remettre en question :\n\n${idea.plan}`,
    ].filter(Boolean).join('\n\n');
    // Une carte restée en attente prendrait ce message pour la réponse à ses questions.
    await this.start(chat, 'director', prompt, undefined, () => {
      discardPlan(project.dir, chat);
      updateIdea(project.dir, id, { status: 'challenging', chat });
    });
    this.emit({ type: 'files', projectId: project.id });
    return chat;
  }

  async setIdeaStatus(id: string, status: Extract<IdeaStatus, 'retained' | 'rejected' | 'archived'>, plan?: string): Promise<void> {
    if (!['retained', 'rejected', 'archived'].includes(status)) throw new Error(`État inconnu : ${status}`);
    const project = this.project();
    const idea = this.idleIdea(project, id);
    updateIdea(project.dir, id, { status, ...(plan?.trim() ? { plan: plan.trim() } : {}) });
    const chat = idea.chat;
    if (chat && existsSync(this.chatDir(project, chat))) {
      discardPlan(project.dir, chat);
      const text = { retained: 'Idée retenue.', rejected: 'Idée non retenue.', archived: 'Idée archivée.' }[status];
      this.record(project, chat, 'director', { type: 'note', text });
    }
    this.emit({ type: 'files', projectId: project.id });
  }

  /** Le plan complet dans docs/idees/, ses tâches à la suite de docs/TASKS.md. */
  private async writeTasks(project: Project, idea: Idea): Promise<void> {
    const file = `docs/idees/${slugify(idea.title) || 'idee'}-${idea.id}.md`;
    const target = resolveInside(project.dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `# ${idea.title}\n\n${[idea.description, idea.plan].filter(Boolean).join('\n\n')}\n`);

    const tasks = resolveInside(project.dir, 'docs/TASKS.md');
    const before = existsSync(tasks) ? readFileSync(tasks, 'utf8').trimEnd() : '# Tâches';
    // Une idée remise dans les retenues puis réinscrite n'ajoute que ses nouvelles tâches.
    const known = before.includes(`Détail : ${file}`);
    const added = tasksOf(idea.plan ?? '', idea.title).filter((task) => !known || !before.includes(task.slice('- [ ] '.length)));
    if (added.length) {
      const section = [`## ${idea.title}`, '', `Détail : ${file}`, '', ...added].join('\n');
      writeFileSync(tasks, `${before}\n\n${section}\n`);
    }
    updateIdea(project.dir, idea.id, { status: 'tasked' });
    // Pendant une demande, c'est le commit de fin de demande qui les prendra.
    if (!this.runs.size) await this.commit(project, `docs: tâches de l’idée « ${idea.title} »`);
  }

  async taskIdea(id: string, launch: boolean): Promise<string | null> {
    const project = this.project();
    const idea = this.idleIdea(project, id);
    if (idea.status !== 'retained' && idea.status !== 'tasked') throw new Error('Retenez d’abord l’idée.');
    // Le commit prend sa place dans la file dès l'appel : la demande lancée passe après.
    const write = async () => {
      if (idea.status === 'retained') await this.writeTasks(project, ideaById(project.dir, id));
    };
    if (!launch) {
      await write();
      this.emit({ type: 'files', projectId: project.id });
      return null;
    }
    const chat = await this.ideaChat(project, idea);
    const plan = idea.plan || [`# ${idea.title}`, idea.description].filter(Boolean).join('\n\n');
    await this.start(chat, 'director', 'Coche les tâches de cette idée dans docs/TASKS.md au fur et à mesure.', plan, () => void write());
    this.emit({ type: 'files', projectId: project.id });
    return chat;
  }

  // --- Godot et Blender -------------------------------------------------

  private log(project: Project, text: string): void {
    this.emit({ type: 'log', projectId: project.id, text });
  }

  private async toolPaths() {
    const settings = await this.getSettings();
    return locateTools({ godot: settings.godot, blender: settings.blender });
  }

  /** Lance le jeu hors bac à sable, avec les droits de l'utilisateur. En débug, ses logs sont analysés à la fermeture. */
  async play(debug = false): Promise<void> {
    const project = this.project();
    if (this.game) return;
    const { godot } = await this.toolPaths();
    const stream = this.options.streamGame ? await GameStream.start(godot, project.dir, debug) : null;
    // Un second clic pendant le lancement de l'écran virtuel ne doit pas lancer deux parties.
    if (this.game) {
      stream?.process.kill();
      stream?.close();
      return;
    }
    const log = debug ? openLog(project.dir) : undefined;
    const game = stream?.process ?? spawn(godot, [...(debug ? ['--verbose'] : []), '--path', project.dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.game = game;
    this.stream = stream;
    if (stream) stream.onCapture = () => void this.publishActivity();
    const forward = (chunk: Buffer) => {
      const text = stripVTControlCharacters(chunk.toString());
      if (!this.abandoned.has(game)) log?.write(text);
      this.log(project, text.trimEnd());
    };
    game.stdout.on('data', forward);
    game.stderr.on('data', forward);
    const ended = (message: string) => {
      if (this.game !== game) return;
      this.game = null;
      this.stream?.close();
      this.stream = null;
      this.log(project, message);
      void this.publishActivity();
    };
    game.on('error', (error) => ended(`Échec du lancement : ${error.message}`));
    game.on('exit', (code) => ended(`Jeu arrêté${code ? ` (code ${code})` : ''}.`));
    // « close » et non « exit » : toute la sortie est alors arrivée.
    game.on('close', (code, signal) => {
      if (!log || game.pid === undefined || this.abandoned.has(game) || this.current?.id !== project.id) return;
      const end = game.killed ? 'arrêté depuis le studio'
        : signal ? `interrompu par le signal ${signal}` : `fermé avec le code ${code}`;
      void this.analyzeLog(project, log.file, end).catch((error: Error) => {
        this.log(project, `Analyse impossible : ${error.message} Le log reste dans ${log.file}.`);
      });
    });
    this.log(project, debug ? 'Jeu lancé en débug.' : 'Jeu lancé.');
    await this.publishActivity();
  }

  /** Confie les logs d'une partie au développeur, dans un nouvel onglet qui s'affiche. */
  private async analyzeLog(project: Project, file: string, end: string): Promise<void> {
    const prompt = debugPrompt(readFileSync(path.join(project.dir, file), 'utf8'), file, end);
    const chat = await this.newChat();
    await this.renameChat(chat, `🐞 Débug ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`);
    await this.send(chat, 'developer', prompt);
    this.emit({ type: 'open-chat', projectId: project.id, chat, role: 'developer' });
  }

  /** La partie diffusée en cours, s'il y en a une. */
  gameStream(): GameStream | null {
    return this.stream;
  }

  async stopGame(): Promise<void> {
    this.game?.kill();
  }

  /** Arrête le jeu parce que son projet est quitté : pas d'analyse. */
  private abandonGame(): void {
    if (!this.game) return;
    this.abandoned.add(this.game);
    this.game.kill();
  }

  async check(): Promise<void> {
    const project = this.project();
    if (this.checking) return;
    this.checking = true;
    await this.publishActivity();
    try {
      const report = await new Godot((await this.toolPaths()).godot, project.dir).check();
      this.log(project, report.ok ? 'Vérification : aucune erreur.' : report.errors.join('\n'));
    } finally {
      this.checking = false;
      await this.publishActivity();
    }
  }

  private detached(command: string, args: string[]): void {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', (error) => this.current && this.log(this.current, error.message));
    child.unref();
  }

  /** L'éditeur exécute les scripts @tool avec les droits de l'utilisateur. */
  async openGodot(scene?: string): Promise<void> {
    const { dir } = this.project();
    const args = ['--editor', '--path', dir];
    if (scene) {
      resolveInside(dir, scene);
      if (!/\.tscn$/i.test(scene)) throw new Error('Godot ouvre les scènes .tscn.');
      args.push(`res://${scene}`);
    }
    this.detached((await this.toolPaths()).godot, args);
  }

  async openBlender(file: string): Promise<void> {
    const target = resolveInside(this.project().dir, file);
    const { blender } = await this.toolPaths();
    const args = ['--disable-autoexec'];
    if (/\.blend$/i.test(target)) args.push(target);
    else if (/\.(gltf|glb|fbx)$/i.test(target)) args.push('--python', path.join(appRoot, 'src/core/tools/blender/open.py'), '--', target);
    else throw new Error('Blender ouvre les .blend, .gltf, .glb et .fbx.');
    this.detached(blender, args);
  }

  // --- Build ------------------------------------------------------------

  private presets(project: Project): Preset[] {
    const file = path.join(project.dir, 'export_presets.cfg');
    return existsSync(file) ? parsePresets(readFileSync(resolveInside(project.dir, 'export_presets.cfg'), 'utf8')) : [];
  }

  private preset(project: Project, name: string): Preset {
    const found = this.presets(project).filter((p) => p.name === name);
    if (!found.length) throw new Error(`Preset introuvable : ${name}`);
    if (found.length > 1) throw new Error(`Plusieurs presets s’appellent « ${name} » : renommez-les dans export_presets.cfg.`);
    return found[0]!;
  }

  async buildInfo(): Promise<BuildInfo> {
    const project = this.project();
    const version = await godotVersion((await this.toolPaths()).godot);
    const presets = this.presets(project);
    return {
      version,
      platforms: PLATFORMS.map((platform) => ({ id: platform.id, label: platform.label, templates: hasTemplate(version, platform) })),
      presets: presets.map((preset) => ({
        ...preset,
        duplicate: presets.filter((p) => p.name === preset.name).length > 1,
        built: existsSync(path.join(project.dir, outputFile(preset))),
      })),
    };
  }

  /** Comme « Jouer », l'export exécute les scripts du projet avec les droits de l'utilisateur. */
  async build(name: string, debug: boolean): Promise<BuildResult> {
    const project = this.project();
    if (this.building) throw new Error('Un build est déjà en cours.');
    if (this.runs.size) throw new Error('Attendez la fin du travail des agents avant de construire.');
    const preset = this.preset(project, name);
    const abort = new AbortController();
    const building = { abort };
    this.building = building;
    try {
      const { godot } = await this.toolPaths();
      const output = outputFile(preset);
      const folder = path.dirname(output);
      mkdirSync(path.join(project.dir, folder), { recursive: true });
      const target = path.join(resolveInside(project.dir, folder), path.basename(output));
      // Sans quoi Godot importerait le build et l'embarquerait dans le suivant.
      writeFileSync(path.join(path.dirname(target), '.gdignore'), '');
      // Un ancien fichier ferait passer un échec pour une réussite.
      rmSync(target, { force: true });
      await this.publishActivity();
      this.log(project, `Build de « ${name} » (${debug ? 'debug' : 'release'})…`);
      const { code, errors } = await this.exportProject(
        project, godot, ['--headless', '--path', project.dir, debug ? '--export-debug' : '--export-release', name, target], abort.signal,
      );
      const ok = code === 0 && existsSync(target);
      const message = abort.signal.aborted ? 'Build interrompu.'
        : ok ? `Build terminé : ${output}`
          : ['Échec du build.', ...errors.slice(0, 8)].join('\n');
      this.log(project, message);
      return { ok: ok && !abort.signal.aborted, message };
    } finally {
      if (this.building === building) this.building = null;
      await this.publishActivity();
    }
  }

  private exportProject(project: Project, godot: string, args: string[], signal: AbortSignal): Promise<{ code: number | null; errors: string[] }> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return resolve({ code: null, errors: [] });
      // Groupe de processus séparé pour pouvoir tuer aussi les enfants.
      const child = spawn(godot, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      const forward = (chunk: Buffer) => {
        // Godot colore sa progression même hors d'un terminal.
        const text = stripVTControlCharacters(chunk.toString());
        output = (output + text).slice(-200_000);
        this.log(project, text.trimEnd());
      };
      child.stdout.on('data', forward);
      child.stderr.on('data', forward);
      const kill = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Déjà terminé.
        }
      };
      signal.addEventListener('abort', kill, { once: true });
      child.on('error', reject);
      child.on('close', (code) => {
        signal.removeEventListener('abort', kill);
        resolve({ code, errors: parseErrors(output) });
      });
    });
  }

  async stopBuild(): Promise<void> {
    this.building?.abort.abort();
    this.installing?.abort.abort();
  }

  async installTemplates(): Promise<void> {
    const project = this.project();
    if (this.installing) return;
    const installing = { abort: new AbortController(), percent: 0 };
    this.installing = installing;
    try {
      await this.publishActivity();
      const version = await godotVersion((await this.toolPaths()).godot);
      this.log(project, `Téléchargement des modèles d’exportation ${version}…`);
      await installTemplates(version, {
        signal: installing.abort.signal,
        onProgress: (percent) => {
          if (percent === installing.percent) return;
          installing.percent = percent;
          void this.publishActivity();
        },
      });
      this.log(project, 'Modèles d’exportation installés.');
    } catch (error) {
      if (!installing.abort.signal.aborted) throw error;
      this.log(project, 'Téléchargement interrompu.');
    } finally {
      this.installing = null;
      await this.publishActivity();
    }
  }

  async openBuildFolder(name: string): Promise<void> {
    const project = this.project();
    const folder = path.dirname(outputFile(this.preset(project, name)));
    if (!existsSync(path.join(project.dir, folder))) throw new Error('Ce preset n’a pas encore été construit.');
    this.detached('xdg-open', [resolveInside(project.dir, folder)]);
  }

  // --- Assets -----------------------------------------------------------

  async importAssets(files: string[]): Promise<string[]> {
    const project = this.project();
    const imported = files.map((file) => {
      const result = importExternal(file, project.dir);
      if (result.missing.length) this.log(project, `Textures manquantes pour ${result.path} : ${result.missing.join(', ')}`);
      return result.path;
    });
    this.emit({ type: 'files', projectId: project.id });
    // Pendant une demande, c'est le commit de fin de demande qui les prendra.
    if (!this.runs.size) await this.commit(project, `feat(assets): import de ${imported.map((file) => path.basename(file)).join(', ')}`);
    return imported;
  }

  private async library(): Promise<AssetLibrary | null> {
    const { libraryDir } = await this.getSettings();
    return libraryDir && existsSync(libraryDir) ? new AssetLibrary(libraryDir, this.dataDir) : null;
  }

  /** Dossier de la bibliothèque, pour servir les aperçus. */
  async libraryRoot(): Promise<string | null> {
    return (await this.library())?.root ?? null;
  }

  projectRoot(): string | null {
    return this.current?.dir ?? null;
  }

  async libraryFolder(dir: string, limit = 200): Promise<LibraryFolder | null> {
    const library = await this.library();
    if (!library) return null;
    const { dirs, assets } = library.folder(dir);
    const shown = dirs.slice(0, limit);
    const kept = assets.slice(0, limit - shown.length);
    return { dirs: shown, assets: kept, rest: dirs.length + assets.length - shown.length - kept.length };
  }

  async librarySearch(query: string, type?: AssetType, limit = 500): Promise<LibrarySearch | null> {
    const found = (await this.library())?.search(query, type);
    return found ? { assets: found.slice(0, limit), rest: Math.max(0, found.length - limit) } : null;
  }

  async libraryAdd(id: string): Promise<string> {
    const project = this.project();
    const library = await this.library();
    if (!library) throw new Error('Aucune bibliothèque configurée.');
    const result = library.addToProject(id, project.dir);
    if (result.missing.length) this.log(project, `Dépendances manquantes : ${result.missing.join(', ')}`);
    this.emit({ type: 'files', projectId: project.id });
    if (!this.runs.size) await this.commit(project, `feat(assets): import de ${path.basename(result.path)}`);
    return result.path;
  }

  async libraryPublish(file: string, folder: string): Promise<string[]> {
    const library = await this.library();
    if (!library) throw new Error('Aucune bibliothèque configurée.');
    return library.publish(this.project().dir, file, folder);
  }

  async libraryOutdated(): Promise<string[]> {
    return (await this.library())?.outdated(this.project().dir) ?? [];
  }

  async dispose(): Promise<void> {
    clearInterval(this.autosaveTimer);
    await this.stop();
    this.abandonGame();
    await this.stopBuild();
    await this.autosave();
  }
}

/** Réglages enregistrés avant le choix du fournisseur par rôle : un interrupteur global. */
interface Legacy {
  provider?: 'claude' | 'ollama';
  ollama?: { url?: string; model?: string; models?: Partial<Record<RoleId, string>> };
}

function migrate(saved: Partial<Settings> & Legacy): Partial<Settings> {
  const { provider, ollama, ...rest } = saved;
  if (!ollama && provider === undefined) return saved;
  const prefixed = (model?: string) => (model ? OLLAMA_PREFIX + model : undefined);
  const migrated: Partial<Settings> = { ...rest, ...(ollama?.url ? { ollama: { url: ollama.url } } : {}) };
  if (provider === 'ollama') {
    if (ollama?.model) migrated.model = prefixed(ollama.model);
    migrated.models = Object.fromEntries(Object.entries(ollama?.models ?? {}).filter(([, model]) => model).map(([id, model]) => [id, prefixed(model)]));
  }
  return migrated;
}
