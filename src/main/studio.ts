/** Service de l'application, indépendant d'Electron pour pouvoir être testé. */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { claudeAuth, locateClaude } from '../core/agent/claude';
import { ROLES } from '../core/agent/roles';
import { DEFAULT_MODEL, discardPlan, readState, runRequest } from '../core/agent/session';
import { CAPTURES_DIR, listCaptures } from '../core/captures';
import { importExternal } from '../core/library/external';
import { AssetLibrary } from '../core/library/library';
import { appRoot, resolveInside } from '../core/paths';
import { Checkpoints } from '../core/project/checkpoints';
import { History, saveHistory, slugify } from '../core/project/history';
import { ProjectRegistry } from '../core/project/registry';
import { findXvfb, Godot } from '../core/tools/godot';
import { locateTools } from '../core/tools/locate';
import type {
  Activity, AssetType, ChatItem, FileNode, GameKind, Project, RoleId, Settings, Status, StudioApi, StudioEvent, Workspace,
} from '../shared/api';

const MAX_TEXT = 2_000_000;
const AUTOSAVE_MS = 5 * 60_000;
const HIDDEN = /^\.|\.(import|uid)$/;

export class Studio implements StudioApi {
  private readonly registry: ProjectRegistry;
  private current: Project | null = null;
  private run: { projectId: string; role: RoleId; abort: AbortController; done: Promise<void> } | null = null;
  private game: ChildProcess | null = null;
  private checking = false;
  private readonly autosaveTimer: NodeJS.Timeout;

  constructor(private readonly dataDir: string, private readonly emit: (event: StudioEvent) => void) {
    this.registry = new ProjectRegistry(dataDir);
    this.autosaveTimer = setInterval(() => this.autosave(), AUTOSAVE_MS).unref();
  }

  // --- Réglages et état -------------------------------------------------

  async getSettings(): Promise<Settings> {
    const file = path.join(this.dataDir, 'settings.json');
    const saved = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings>) : {};
    return { model: DEFAULT_MODEL, models: {}, budgetUsd: 5, ...saved };
  }

  async saveSettings(settings: Settings): Promise<void> {
    if (!(settings.budgetUsd > 0)) throw new Error('Le budget doit être positif.');
    if (settings.libraryDir && !existsSync(settings.libraryDir)) throw new Error('Dossier bibliothèque introuvable.');
    mkdirSync(this.dataDir, { recursive: true });
    writeFileSync(path.join(this.dataDir, 'settings.json'), JSON.stringify(settings, null, 2));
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
    let claude: Status['claude'];
    try {
      const auth = await claudeAuth(locateClaude(settings.claude || undefined));
      claude = {
        ok: auth.loggedIn,
        subscription: auth.authMethod === 'claude.ai',
        detail: auth.loggedIn
          ? `${auth.authMethod}${auth.subscriptionType ? ` (${auth.subscriptionType})` : ''}`
          : 'non connecté : lancez « claude auth login »',
      };
    } catch (error) {
      claude = { ok: false, subscription: false, detail: (error as Error).message };
    }
    return {
      claude,
      godot: found('godot'),
      blender: found('blender'),
      bwrap: existsSync('/usr/bin/bwrap'),
      xvfb: findXvfb() !== null,
    };
  }

  async activity(): Promise<Activity> {
    return {
      busy: this.run?.projectId ?? null,
      role: this.run?.role ?? null,
      playing: this.game !== null,
      checking: this.checking,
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

  async importProject(dir: string, kind: GameKind): Promise<Project> {
    return this.registry.import(dir, kind);
  }

  async removeProject(id: string): Promise<void> {
    if (this.run?.projectId === id) await this.stop();
    if (this.current?.id === id) {
      await this.stopGame();
      this.current = null;
    }
    this.registry.remove(id);
  }

  /** Un seul projet ouvert : en changer interrompt l'agent et le jeu du précédent. */
  async openProject(id: string): Promise<Workspace> {
    const project = this.registry.list().find((p) => p.id === id);
    if (!project) throw new Error('Projet introuvable.');
    if (!existsSync(path.join(project.dir, 'project.godot'))) throw new Error(`Dossier introuvable : ${project.dir}`);
    if (this.current && this.current.id !== id) {
      if (this.run) await this.stop();
      await this.stopGame();
      this.autosave();
    }
    this.current = project;
    this.registry.touch(id);
    try {
      new History(project.dir).ensure('Import du projet');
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
    const chats: Workspace['chats'] = {};
    for (const role of Object.keys(ROLES) as RoleId[]) {
      const file = this.chatFile(project, role);
      if (!existsSync(file)) continue;
      chats[role] = readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-500)
        .map((line) => JSON.parse(line) as ChatItem);
    }
    return {
      project,
      chats,
      costUsd: readState(project.dir).costUsd,
      pending: readState(project.dir).plan ?? null,
      undo: new Checkpoints(project.dir).list()[0]?.label ?? null,
    };
  }

  // --- Historique -------------------------------------------------------

  private commit(project: Project, message: string, file?: string): void {
    if (saveHistory(project.dir, message, (text) => this.log(project, text), file)) {
      this.emit({ type: 'files', projectId: project.id });
    }
  }

  /** Rattrape ce qui a changé hors de l'application (éditeur Godot, Blender…). */
  autosave(): void {
    const project = this.current;
    if (!project || this.run || !existsSync(path.join(project.dir, 'project.godot'))) return;
    this.commit(project, 'Sauvegarde automatique');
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
    if (this.run) throw new Error('Arrêtez l’agent avant de changer de branche.');
    const project = this.project();
    // Le travail en cours reste sur la branche qu'on quitte.
    this.autosave();
    new History(project.dir).switchTo(branch);
    this.emit({ type: 'files', projectId: project.id });
    this.log(project, `Branche : ${branch}`);
  }

  async mergeBranch(): Promise<void> {
    if (this.run) throw new Error('Arrêtez l’agent avant de fusionner.');
    const project = this.project();
    this.autosave();
    try {
      const { branch, into } = new History(project.dir).merge();
      // Annuler une demande d'avant la fusion effacerait aussi ce qu'elle a apporté.
      new Checkpoints(project.dir).forget();
      this.log(project, `${branch} fusionnée dans ${into}.`);
    } finally {
      this.emit({ type: 'files', projectId: project.id });
    }
  }

  // --- Fichiers ---------------------------------------------------------

  async tree(): Promise<FileNode[]> {
    const root = this.project().dir;
    let count = 0;
    const walk = (dir: string): FileNode[] =>
      readdirSync(path.join(root, dir), { withFileTypes: true })
        .filter((entry) => !HIDDEN.test(entry.name) && !entry.isSymbolicLink() && count++ < 5000)
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .map((entry) => {
          const rel = dir ? `${dir}/${entry.name}` : entry.name;
          return { path: rel, name: entry.name, children: entry.isDirectory() ? walk(rel) : undefined };
        });
    return walk('');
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
    this.commit(project, `Édition : ${rel}`, rel);
  }

  // --- Agents -----------------------------------------------------------

  private chatFile(project: Project, role: RoleId): string {
    return path.join(project.dir, '.gamemaker/chats', `${role}.jsonl`);
  }

  private record(project: Project, role: RoleId, item: ChatItem): void {
    const file = this.chatFile(project, role);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(item)}\n`);
    this.emit({ type: 'chat', projectId: project.id, role, item });
  }

  /** Démarre une demande et rend la main aussitôt ; la suite arrive en évènements. */
  async send(role: RoleId, prompt: string): Promise<void> {
    if (!Object.hasOwn(ROLES, role)) throw new Error(`Rôle inconnu : ${role}`);
    if (!prompt.trim()) throw new Error('Demande vide.');
    await this.start(role, prompt);
  }

  /** Fait exécuter par l'équipe le plan, éventuellement retouché par l'utilisateur. */
  async approvePlan(plan: string): Promise<void> {
    if (!readState(this.project().dir).plan?.plan) throw new Error('Aucun plan à valider.');
    if (!plan.trim()) throw new Error('Le plan est vide.');
    await this.start('director', '', plan);
  }

  async discardPlan(): Promise<void> {
    if (this.run) throw new Error('Un agent travaille déjà.');
    const project = this.project();
    discardPlan(project.dir);
    this.record(project, 'director', { type: 'note', text: 'Plan abandonné.' });
  }

  private async start(role: RoleId, prompt: string, approved?: string): Promise<void> {
    const project = this.project();
    if (this.run) throw new Error('Un agent travaille déjà.');
    const abort = new AbortController();
    const run = { projectId: project.id, role, abort, done: Promise.resolve() };
    this.run = run;
    run.done = (async () => {
      try {
        this.record(project, role, { type: 'user', text: approved === undefined ? prompt : 'Plan validé.' });
        const settings = await this.getSettings();
        await runRequest({
          project,
          role,
          prompt,
          approved,
          claude: locateClaude(settings.claude || undefined),
          tools: locateTools({ godot: settings.godot, blender: settings.blender }),
          library: settings.libraryDir ? new AssetLibrary(settings.libraryDir, this.dataDir) : undefined,
          models: Object.fromEntries(Object.keys(ROLES).map((id) => [id, settings.models[id as RoleId] || settings.model])),
          maxBudgetUsd: settings.budgetUsd,
          abort,
          branches: settings.branches,
          onWarning: (text) => this.log(project, text),
          onEvent: (event) => {
            this.record(project, role, event);
            if (event.type === 'tool' || event.type === 'capture') this.emit({ type: 'files', projectId: project.id });
          },
        });
      } catch (error) {
        this.record(project, role, { type: 'done', ok: false, costUsd: 0, error: (error as Error).message });
      } finally {
        this.run = null;
        this.emit({ type: 'files', projectId: project.id });
        await this.publishActivity();
      }
    })();
    await this.publishActivity();
  }

  async stop(): Promise<void> {
    const run = this.run;
    if (!run) return;
    run.abort.abort();
    await run.done;
  }

  /** Attend la fin de la demande en cours. */
  async idle(): Promise<void> {
    await this.run?.done;
  }

  async undo(): Promise<string | null> {
    if (this.run) throw new Error('Arrêtez l’agent avant d’annuler.');
    const project = this.project();
    const label = new Checkpoints(project.dir).undo();
    if (label) {
      this.emit({ type: 'files', projectId: project.id });
      this.log(project, `Annulé : ${label}`);
      this.commit(project, `Annulation : ${label}`);
    }
    return label;
  }

  // --- Godot et Blender -------------------------------------------------

  private log(project: Project, text: string): void {
    this.emit({ type: 'log', projectId: project.id, text });
  }

  private async toolPaths() {
    const settings = await this.getSettings();
    return locateTools({ godot: settings.godot, blender: settings.blender });
  }

  /** Lance le jeu hors bac à sable, avec les droits de l'utilisateur. */
  async play(): Promise<void> {
    const project = this.project();
    if (this.game) return;
    const { godot } = await this.toolPaths();
    const game = spawn(godot, ['--path', project.dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.game = game;
    const forward = (chunk: Buffer) => this.log(project, chunk.toString().trimEnd());
    game.stdout.on('data', forward);
    game.stderr.on('data', forward);
    const ended = (message: string) => {
      if (this.game !== game) return;
      this.game = null;
      this.log(project, message);
      void this.publishActivity();
    };
    game.on('error', (error) => ended(`Échec du lancement : ${error.message}`));
    game.on('exit', (code) => ended(`Jeu arrêté${code ? ` (code ${code})` : ''}.`));
    this.log(project, 'Jeu lancé.');
    await this.publishActivity();
  }

  async stopGame(): Promise<void> {
    this.game?.kill();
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
  async openGodot(): Promise<void> {
    const project = this.project();
    this.detached((await this.toolPaths()).godot, ['--editor', '--path', project.dir]);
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
    if (!this.run) this.commit(project, `Import : ${imported.map((file) => path.basename(file)).join(', ')}`);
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

  async librarySearch(query: string, type?: AssetType) {
    return (await this.library())?.search(query, type).slice(0, 500) ?? null;
  }

  async libraryAdd(id: string): Promise<string> {
    const project = this.project();
    const library = await this.library();
    if (!library) throw new Error('Aucune bibliothèque configurée.');
    const result = library.addToProject(id, project.dir);
    if (result.missing.length) this.log(project, `Dépendances manquantes : ${result.missing.join(', ')}`);
    this.emit({ type: 'files', projectId: project.id });
    if (!this.run) this.commit(project, `Import : ${path.basename(result.path)}`);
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
    await this.stopGame();
    this.autosave();
  }
}
