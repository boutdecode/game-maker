/** Service de l'application, indépendant d'Electron pour pouvoir être testé. */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { claudeAuth, locateClaude } from '../core/agent/claude';
import { DEFAULT_OLLAMA_URL, deleteOllamaModel, isOllamaModel, isOllamaUrl, listOllamaModels, ollamaInventory, ollamaName, OLLAMA_PREFIX, pullOllamaModel, type Progress } from '../core/agent/ollama';
import { allModels, catalogModel, installedName, CUSTOM_PREFIX, customModelProblem, LLM_SUGGESTIONS, MULTIMODAL } from '../core/models/catalog';
import { COMFY_FOLDERS, comfyModels, comfyStatus, DEFAULT_COMFYUI_URL, isHttpUrl, missingNodes, objectInfo, type ObjectInfo } from '../core/models/comfyui';
import { engineCommand, waitReady, type Engine } from '../core/models/engines';
import { start, type Running } from '../core/exec';
import { downloadFile, ggufVariants, searchGguf } from '../core/models/huggingface';
import { DEFAULT_PIPELINE, pipelineProblem, type PipelineConfig } from '../core/models/pipeline';
import { DEFAULT_MODEL_REF, isValidRef, migrateModel, servedName, type ModelRef } from '../core/models/providers';
import { readQuota } from '../core/agent/quota';
import { Coordinator, type Ticket } from '../core/agent/coordinator';
import { agentsProblem, DEFAULT_EFFORT, EFFORTS, isBuiltin, MAX_COMPACT_WINDOW, MIN_COMPACT_WINDOW, MODES, plans, ROLE_EFFORTS, roleTitle, roster, type Effort, type Mode, type Roster } from '../core/agent/roles';
import { briefPrompt, type Brief } from '../core/brief';
import { checkPlan, planBrief, planFiles, PLANS_DIR, planSlug, type LevelPlan } from '../core/levelPlan';
import { discardPlan, forgetSession, forgetThread, isPending, MAIN_CHAT, planOwner, readState, resumes, runRequest, threadOf, type Request, type SpecsPhase } from '../core/agent/session';
import { addBug, BUGS_DIR, bugById, bugOfChat, bugPrompt, editBug, IMPORT_PROMPT, listBugs, updateBug } from '../core/bugs';
import { CAPTURES_DIR, listCaptures, saveAttachment } from '../core/captures';
import { debugPrompt, openLog } from '../core/debug';
import { ideaById, ideaOfChat, listIdeas, saveIdea, tasksOf, updateIdea } from '../core/ideas';
import { assetVersions, restoreVersion, stageVersion } from '../core/assets/versions';
import { checkVariant, comfyReadiness, discardVariants, keepVariant, listVariants, nextVariant, prepareVariants, recordVariant, variantsDir, type ComfyReadiness, type Variant } from '../core/assets/variants';
import { Generator } from '../core/tools/generate';
import { Blender, qualityWarnings, type ModelStats } from '../core/tools/blender';
import { checkTransform, isIdentity, transformScript, type ModelTransform } from '../core/assets/transform';
import { checkStyle, EMPTY_STYLE, STYLE_FILE, styledPrompt, type AssetStyle } from '../core/assets/style';
import { importExternal } from '../core/library/external';
import { AssetLibrary } from '../core/library/library';
import { appRoot, resolveInside } from '../core/paths';
import { referenceExtension, saveReference } from '../core/references';
import { Checkpoints } from '../core/project/checkpoints';
import { git, locked, trust, untrusted } from '../core/project/git';
import { History, saveHistory, slugify } from '../core/project/history';
import { readAgentModels, writeAgentModels, type AgentModels } from '../core/project/agentModels';
import { ProjectRegistry } from '../core/project/registry';
import { godotVersion, hasTemplate, installTemplates, outputFile, parsePresets, PLATFORMS, type Preset } from '../core/tools/export';
import { deletePaths, movePath } from '../core/tools/files';
import { findXvfb, Godot, parseErrors } from '../core/tools/godot';
import { locateTools } from '../core/tools/locate';
import { GameLink, GameStream, type BugReport } from '../core/tools/stream';
import type {
  Activity, AssetType, Bug, BugDraft, BugStatus, BuildInfo, BuildResult, ChatItem, ChatTab, Download, Folder, GameKind, GgufVariant, HfRepo, Idea, IdeaDraft, IdeaStatus, LibraryFolder, LibrarySearch, ModelsOverview, Project, RoleId, Settings, Status, StudioApi, StudioEvent, Workspace,
} from '../shared/api';
import { SpecsDraft } from './specs';

const MAX_TEXT = 2_000_000;
const AUTOSAVE_MS = 5 * 60_000;
const HIDDEN = /^\.|\.(import|uid)$/;
const MAX_PATHS = 50_000;
const CHAT_ID = /^c\d+$/;
const NEW_CHAT = 'Nouveau chat';
/** 50 Mo une fois décodé. */
const MAX_ASSET_BASE64 = Math.ceil((50 * 1024 * 1024 * 4) / 3);

/** Le studio d'assets ne travaille que sous assets/. */
function assetPath(file: string): string {
  if (typeof file !== 'string') throw new Error('Chemin invalide.');
  const relative = path.posix.normalize(file.replace(/\\/g, '/'));
  if (!relative.startsWith('assets/') || relative.split('/').includes('..')) throw new Error('Le studio ne travaille que dans assets/.');
  return relative;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Nom de dossier d'un nouveau projet ; un nom que Godot ou le dossier refuserait lève une erreur. */
function projectSlug(name: string): string {
  const slug = slugify(name);
  if (!slug || /["\\\n]/.test(name.trim())) throw new Error('Nom de projet invalide.');
  return slug;
}

export class Studio implements StudioApi {
  private readonly registry: ProjectRegistry;
  private current: Project | null = null;
  /** Demandes en cours, une par onglet au plus. */
  private readonly runs = new Map<string, { projectId: string; role: RoleId; abort: AbortController; done: Promise<void>; startedAt: number }>();
  private readonly coordinator = new Coordinator();
  private game: ChildProcess | null = null;
  /** Diffusion de la partie en cours au navigateur, en mode web. */
  private stream: GameStream | null = null;
  /** Liaison avec la partie en cours, sur bureau comme en web. */
  private link: GameLink | null = null;
  /** Parties arrêtées par le studio lui-même : leurs logs ne sont pas analysés. */
  private readonly abandoned = new WeakSet<ChildProcess>();
  private checking = false;
  private building: { abort: AbortController } | null = null;
  /** Variantes ComfyUI en cours (studio d'assets). */
  private variants: AbortController | null = null;
  private installing: { abort: AbortController; percent: number } | null = null;
  /** Téléchargements de modèles, en cours ou échoués (gardés pour montrer l'erreur). */
  private readonly engines = new Map<Engine, Running>();
  private readonly downloads = new Map<string, { download: Download; abort: AbortController }>();
  private readonly autosaveTimer: NodeJS.Timeout;
  private readonly draft: SpecsDraft;

  constructor(
    private readonly dataDir: string,
    private readonly emit: (event: StudioEvent) => void,
    /** Mode web : la partie tourne dans un écran virtuel diffusé au navigateur plutôt que dans une fenêtre. */
    private readonly options: { streamGame?: boolean } = {},
  ) {
    this.registry = new ProjectRegistry(dataDir);
    this.draft = new SpecsDraft(path.join(dataDir, 'brouillon'), (state) => this.emit({ type: 'specs', state }), async () => {
      // Aucun projet : les réglages globaux. Seul le chef de projet travaille, son modèle décide donc des images.
      const settings = await this.effectiveSettings(null);
      const { models, ollama } = this.modelSetup(settings);
      return { ...this.requestSettings(settings), vision: await this.canSeeImages(settings, { director: models.director! }, ollama.url) };
    });
    this.autosaveTimer = setInterval(() => void this.autosave(), AUTOSAVE_MS).unref();
  }

  // --- Réglages et état -------------------------------------------------

  async getSettings(): Promise<Settings> {
    const file = path.join(this.dataDir, 'settings.json');
    const saved = existsSync(file) ? migrate(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
    return { model: DEFAULT_MODEL_REF, models: {}, effort: DEFAULT_EFFORT, efforts: { ...ROLE_EFFORTS }, budgetUsd: 5, ...saved };
  }

  async saveSettings(settings: Settings): Promise<void> {
    if (!(settings.budgetUsd > 0)) throw new Error('Le budget doit être positif.');
    checkAgentModels(settings);
    const compact = settings.compactWindow;
    if (compact !== undefined && !(Number.isInteger(compact) && compact >= MIN_COMPACT_WINDOW && compact <= MAX_COMPACT_WINDOW)) {
      throw new Error(`La fenêtre de compaction doit être entre ${MIN_COMPACT_WINDOW / 1000} et ${MAX_COMPACT_WINDOW / 1000} milliers de tokens.`);
    }
    if (settings.ollama?.url && !isOllamaUrl(settings.ollama.url)) throw new Error('Adresse d’Ollama invalide (http://hôte:port).');
    if (settings.comfyui?.url && !isHttpUrl(settings.comfyui.url)) throw new Error('Adresse de ComfyUI invalide (http://hôte:port).');
    if (settings.comfyui?.dir && !existsSync(path.join(settings.comfyui.dir, 'main.py'))) throw new Error('Dossier de ComfyUI invalide : main.py introuvable.');
    if (settings.comfyui?.modelsDir && !existsSync(settings.comfyui.modelsDir)) throw new Error('Dossier models/ de ComfyUI introuvable.');
    if (settings.huggingface?.token !== undefined && !/^[\w-]*$/.test(settings.huggingface.token)) throw new Error('Jeton Hugging Face invalide.');
    if (settings.pipeline) {
      const problem = pipelineProblem(settings.pipeline, settings.customModels);
      if (problem) throw new Error(problem);
      const custom = Object.values(settings.pipeline.workflows ?? {}).filter((file): file is string => Boolean(file));
      const absent = custom.find((file) => !existsSync(file));
      if (absent) throw new Error(`Workflow ComfyUI introuvable : ${absent}`);
    }
    const seen = new Set<string>();
    for (const model of settings.customModels ?? []) {
      if (!model.id.startsWith(CUSTOM_PREFIX) || seen.has(model.id) || MULTIMODAL.some((builtin) => builtin.id === model.id)) throw new Error(`Identifiant de modèle invalide ou en double : ${model.id}`);
      seen.add(model.id);
      const problem = customModelProblem(model, this.readableWorkflow(model.workflow));
      if (problem) throw new Error(`${model.label || model.id} : ${problem}`);
    }
    if (settings.libraryDir && !existsSync(settings.libraryDir)) throw new Error('Dossier bibliothèque introuvable.');
    const agents = settings.agents ?? [];
    if (!Array.isArray(agents)) throw new Error('Agents personnalisés invalides.');
    const problem = agentsProblem(agents);
    if (problem) throw new Error(problem);
    // Modèle et effort d'un agent supprimé ne lui survivent pas.
    const saved: Settings = { ...settings, ...keepKnown(settings, agents) };
    mkdirSync(this.dataDir, { recursive: true });
    writeFileSync(path.join(this.dataDir, 'settings.json'), JSON.stringify(saved, null, 2));
    this.emit({ type: 'settings' });
  }

  /**
   * Réglages qui s'appliquent au projet : les globaux, dont le projet peut remplacer
   * en bloc les modèles et les efforts des agents (voir agentModels.ts).
   */
  private async effectiveSettings(project: Project | null = this.current): Promise<Settings> {
    const settings = await this.getSettings();
    const own = project ? readAgentModels(project.dir) : null;
    return own ? { ...settings, ...keepKnown(own, settings.agents ?? []) } : settings;
  }

  /** Modèles et efforts propres au projet ouvert, ou null s'il suit les réglages globaux. */
  async getProjectModels(): Promise<AgentModels | null> {
    const own = readAgentModels(this.project().dir);
    return own && keepKnown(own, (await this.getSettings()).agents ?? []);
  }

  async saveProjectModels(config: AgentModels | null): Promise<void> {
    const project = this.project();
    if (config) checkAgentModels(config);
    writeAgentModels(project.dir, config && keepKnown(config, (await this.getSettings()).agents ?? []));
    this.emit({ type: 'settings' });
  }

  /** Rôles du studio et agents personnalisés des réglages. */
  private async roster(): Promise<Roster> {
    return roster((await this.getSettings()).agents);
  }

  /** Modèle de chaque rôle, sous le nom transmis au CLI (`claude-…` ou `ollama/…`), et l'adresse d'Ollama. */
  private modelSetup(settings: Settings): { models: Record<RoleId, string>; ollama: { url: string } } {
    return {
      models: Object.fromEntries(Object.keys(roster(settings.agents).roles).map((id) => [id, servedName(settings.models[id] ?? settings.model)])),
      ollama: { url: settings.ollama?.url || DEFAULT_OLLAMA_URL },
    };
  }

  /** Chaque modèle local de la demande lit les images : sinon les outils ne renvoient que du texte. */
  private async canSeeImages(settings: Settings, models: Record<string, string>, url: string): Promise<boolean> {
    const local = [...new Set(Object.values(models).filter(isOllamaModel).map(ollamaName))];
    if (local.length === 0) return true;
    const inventory = await ollamaInventory(url).catch(() => []);
    return local.every((name) => inventory.find((model) => model.name === name)?.vision === true);
  }

  private readableWorkflow(file: string): boolean {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    } catch {
      return false;
    }
  }

  /** Workflow graphique à donner aux demandes, s'il est activé. */
  private pipelineConfig(settings: Settings): PipelineConfig | undefined {
    const pipeline = { ...DEFAULT_PIPELINE, ...settings.pipeline };
    return pipeline.enabled ? { ...pipeline, comfyUrl: settings.comfyui?.url || DEFAULT_COMFYUI_URL, customModels: settings.customModels } : undefined;
  }

  // --- Modèles ----------------------------------------------------------

  async modelsOverview(): Promise<ModelsOverview> {
    const settings = await this.getSettings();
    const ollamaUrl = settings.ollama?.url || DEFAULT_OLLAMA_URL;
    const comfyUrl = settings.comfyui?.url || DEFAULT_COMFYUI_URL;
    const reason = (error: unknown) => (error as Error).message;
    const [ollama, comfy] = await Promise.all([
      ollamaInventory(ollamaUrl).then((models) => ({ models }), (error: unknown) => ({ models: [], error: reason(error) })),
      (async () => {
        const { devices } = await comfyStatus(comfyUrl);
        const [info, folders] = await Promise.all([
          objectInfo(comfyUrl).catch((): ObjectInfo => ({})),
          Promise.all(COMFY_FOLDERS.map(async (folder) => [folder, await comfyModels(comfyUrl, folder).catch(() => [])] as const)),
        ]);
        return { devices, info, models: Object.fromEntries(folders) as Record<string, string[]> };
      })().catch((error: unknown) => ({ devices: [], info: null, models: {} as Record<string, string[]>, error: reason(error) })),
    ]);
    const local = this.localModels(settings.comfyui?.modelsDir);
    return {
      ollama: { url: ollamaUrl, ...ollama, managed: this.engines.has('ollama') },
      comfyui: { url: comfyUrl, error: 'error' in comfy ? comfy.error : undefined, devices: comfy.devices, models: comfy.models, modelsDir: settings.comfyui?.modelsDir, managed: this.engines.has('comfyui') },
      catalog: allModels(settings.customModels).map((model) => ({
        ...model,
        installed: model.files.every((file) => comfy.models[file.folder]?.includes(installedName(file)) || local.has(`${file.folder}/${installedName(file)}`)),
        missingNodes: comfy.info ? missingNodes(model.nodes, comfy.info) : [],
      })),
      suggestions: LLM_SUGGESTIONS,
      huggingfaceToken: Boolean(settings.huggingface?.token),
    };
  }

  /** Poids présents dans le dossier models/ réglé, même si ComfyUI ne répond pas : « dossier/fichier ». */
  private localModels(modelsDir?: string): Set<string> {
    const found = new Set<string>();
    if (!modelsDir || !existsSync(modelsDir)) return found;
    for (const folder of COMFY_FOLDERS) {
      const dir = path.join(modelsDir, folder);
      if (existsSync(dir)) for (const name of readdirSync(dir)) if (!name.endsWith('.part')) found.add(`${folder}/${name}`);
    }
    return found;
  }

  /** Suit un téléchargement dans l'activité ; une erreur y reste jusqu'à ce qu'on la retire. */
  private track(id: string, label: string, run: (progress: Progress, signal: AbortSignal) => Promise<void>): void {
    const current = this.downloads.get(id);
    if (current && !current.download.error) throw new Error(`${label} est déjà en cours de téléchargement.`);
    const abort = new AbortController();
    const download: Download = { id, label, percent: null, status: 'Démarrage…' };
    this.downloads.set(id, { download, abort });
    void this.publishActivity();
    let last = 0;
    const progress: Progress = (fraction, status) => {
      download.percent = fraction === null ? null : Math.round(fraction * 100);
      download.status = status;
      const now = Date.now();
      if (now - last > 300) {
        last = now;
        void this.publishActivity();
      }
    };
    void run(progress, abort.signal).then(
      () => { this.downloads.delete(id); },
      (error: unknown) => {
        if (abort.signal.aborted) this.downloads.delete(id);
        else download.error = (error as Error).message;
      },
    ).finally(() => void this.publishActivity());
  }

  async pullModel(name: string): Promise<void> {
    const model = name.trim();
    if (!/^[\w.:/-]+$/.test(model)) throw new Error('Nom de modèle invalide : « qwen3:8b » ou « hf.co/organisation/depot:Q4_K_M ».');
    const url = (await this.getSettings()).ollama?.url || DEFAULT_OLLAMA_URL;
    this.track(`ollama:${model}`, model, (progress, signal) => pullOllamaModel(url, model, progress, signal));
  }

  async deleteModel(name: string): Promise<void> {
    await deleteOllamaModel((await this.getSettings()).ollama?.url || DEFAULT_OLLAMA_URL, name);
  }

  async searchHuggingface(query: string): Promise<HfRepo[]> {
    if (!query.trim()) return [];
    return searchGguf(query, (await this.getSettings()).huggingface?.token);
  }

  async huggingfaceVariants(repo: string): Promise<GgufVariant[]> {
    return ggufVariants(repo, (await this.getSettings()).huggingface?.token);
  }

  async downloadCatalog(id: string): Promise<void> {
    const settings = await this.getSettings();
    const model = catalogModel(id, settings.customModels);
    if (!model) throw new Error(`Modèle inconnu : ${id}`);
    if (model.files.length === 0) {
      throw new Error(`${model.label} télécharge ses poids lui-même au premier usage : installez l’extension ${model.extension?.name ?? ''} dans ComfyUI.`);
    }
    const modelsDir = settings.comfyui?.modelsDir;
    if (!modelsDir) throw new Error('Renseignez le dossier models/ de ComfyUI dans Réglages › Workflow graphique : Game Maker y écrit les poids.');
    if (model.gated && !settings.huggingface?.token) throw new Error(`${model.label} demande un jeton Hugging Face et l’acceptation de sa licence.`);
    const token = settings.huggingface?.token;
    this.track(`catalog:${id}`, model.label, async (progress, signal) => {
      for (const [index, file] of model.files.entries()) {
        await downloadFile(file.repo, file.file, path.join(modelsDir, file.folder, installedName(file)), {
          token, signal,
          onProgress: (fraction, status) => progress(fraction === null ? null : (index + fraction) / model.files.length, status),
        });
      }
    });
  }

  /** Démarre un moteur local ; sans effet s'il répond déjà. */
  async startEngine(engine: Engine): Promise<void> {
    if (this.engines.has(engine)) throw new Error('Ce moteur est déjà en cours de démarrage.');
    const settings = await this.getSettings();
    const url = engine === 'ollama' ? settings.ollama?.url || DEFAULT_OLLAMA_URL : settings.comfyui?.url || DEFAULT_COMFYUI_URL;
    const probe = () => (engine === 'ollama' ? listOllamaModels(url, 1500) : comfyStatus(url));
    if (await probe().then(() => true, () => false)) return;
    const { command, args, cwd, env } = engineCommand(engine, url, { comfyDir: settings.comfyui?.dir, env: process.env });
    // Pas de limite : le serveur doit vivre jusqu'à son arrêt.
    const running = start(command, args, { cwd, env, timeoutMs: 2 ** 31 - 1 });
    this.engines.set(engine, running);
    void running.done.catch(() => undefined).finally(() => { if (this.engines.get(engine) === running) this.engines.delete(engine); });
    try {
      await waitReady(running, probe, engine === 'ollama' ? 'Ollama' : 'ComfyUI', engine === 'ollama' ? 15_000 : 90_000);
    } catch (error) {
      running.kill();
      this.engines.delete(engine);
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${command} introuvable : installez-le ou ajoutez-le au PATH.`, { cause: error });
      throw error;
    }
  }

  async stopEngine(engine: Engine): Promise<void> {
    this.engines.get(engine)?.kill();
    this.engines.delete(engine);
  }

  async cancelDownload(id: string): Promise<void> {
    const entry = this.downloads.get(id);
    if (!entry) return;
    entry.abort.abort();
    this.downloads.delete(id);
    await this.publishActivity();
  }

  async status(): Promise<Status> {
    const settings = await this.effectiveSettings();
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
        // Sans étiquette, Ollama installe « :latest ».
        const tagged = (model: string) => (/:[^/]+$/.test(model) ? model : `${model}:latest`);
        const missing = local.filter((model) => !installed.map(tagged).includes(tagged(model)));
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
    const settings = await this.effectiveSettings();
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
      mouseCaptured: this.stream !== null && (this.link?.captured ?? false),
      checking: this.checking,
      building: this.building !== null,
      installing: this.installing?.percent ?? null,
      downloads: [...this.downloads.values()].map(({ download }) => ({ ...download })),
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
    return this.registry.create(name.trim(), kind, path.join(parent, projectSlug(name)));
  }

  async specs() {
    return this.draft.state();
  }

  async prepareSpecs(name: string, kind: GameKind, brief: Brief): Promise<void> {
    // Un nom refusé à la création, après toute la discussion, serait trop tard.
    projectSlug(name);
    await this.draft.prepare(name, kind, brief);
  }

  async addSpecsImage(name: string, data: string): Promise<string> {
    return this.draft.addImage(name, data);
  }

  async removeSpecsImage(file: string): Promise<void> {
    this.draft.removeImage(file);
  }

  async specsImage(file: string): Promise<string> {
    return this.draft.image(file);
  }

  async startSpecs(): Promise<void> {
    await this.draft.start();
  }

  async replySpecs(text: string, phase: SpecsPhase): Promise<void> {
    await this.draft.reply(text, phase);
  }

  async stopSpecs(): Promise<void> {
    await this.draft.stop();
  }

  async closeSpecs(): Promise<void> {
    await this.draft.close();
  }

  async createFromSpecs(parent: string, specs: string): Promise<Project> {
    if (!specs.trim()) throw new Error('Les spécifications sont vides.');
    const { name, kind } = this.draft.ready().project;
    const project = await this.createProject(name, kind, parent);
    this.draft.copyImages(project.dir);
    writeFileSync(resolveInside(project.dir, 'docs/GDD.md'), `${specs.trimEnd()}\n`);
    await this.commit(project, 'docs: spécifications du jeu');
    await this.draft.close();
    return project;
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

  /** Enregistre une image collée ou glissée dans le chat (`data` en base64) et rend son chemin. */
  async attachImage(name: string, data: string): Promise<string> {
    if (typeof name !== 'string' || typeof data !== 'string') throw new Error('Image invalide.');
    return saveAttachment(this.project().dir, name, Buffer.from(data, 'base64'));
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

  /** Renomme ou déplace un fichier ou un dossier, puis fait refaire l'import et la vérification à Godot. */
  async movePath(from: string, to: string): Promise<void> {
    const project = this.editable();
    const { moved, updated, sources } = movePath(project.dir, from, to);
    if (moved.length === 0) return;
    if (updated.length) this.log(project, `Références mises à jour : ${updated.join(', ')}`);
    this.emit({ type: 'files', projectId: project.id });
    await this.commit(project, `chore: déplacement de ${from} vers ${to}`);
    this.verifyAfterChange(project, sources);
  }

  /** Supprime des fichiers ou des dossiers du projet, puis fait refaire l'import et la vérification à Godot. */
  async deletePaths(paths: string[]): Promise<void> {
    const project = this.editable();
    if (!Array.isArray(paths) || paths.some((item) => typeof item !== 'string')) throw new Error('Chemins invalides.');
    const { deleted, errors } = deletePaths(project.dir, paths);
    if (deleted.length) {
      this.emit({ type: 'files', projectId: project.id });
      await this.commit(project, `chore: suppression de ${paths.join(', ')}`);
      this.verifyAfterChange(project, []);
    }
    if (errors.length) throw new Error(errors.join('\n'));
  }

  /** Le projet ouvert, si aucun agent n'est en train d'y écrire. */
  private editable(): Project {
    if (this.runs.size) throw new Error('Arrêtez l’agent avant de modifier les fichiers.');
    return this.project();
  }

  /** Réimporte les fichiers déplacés puis vérifie le projet, sans bloquer l'interface. */
  private verifyAfterChange(project: Project, reimport: string[]): void {
    if (!existsSync(path.join(project.dir, 'project.godot'))) return;
    void this.verify(project, reimport).catch((error: Error) => this.log(project, error.message));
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
    const dir = this.chatDir(project, id);
    // Un fichier par rôle, agents supprimés depuis compris : leur historique reste lisible.
    const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.jsonl')) : [];
    for (const name of files) {
      const role = name.slice(0, -'.jsonl'.length);
      const file = path.join(dir, name);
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
    const bug = bugOfChat(project.dir, chat);
    if (bug) {
      updateBug(project.dir, bug.id, { chat: undefined, status: bug.status === 'fixing' ? 'new' : bug.status });
      this.emit({ type: 'files', projectId: project.id });
    }
    const idea = ideaOfChat(project.dir, chat);
    if (!idea) return;
    updateIdea(project.dir, idea.id, { chat: undefined, status: idea.status === 'challenging' ? 'new' : idea.status });
    this.emit({ type: 'files', projectId: project.id });
  }

  /** Démarre une demande et rend la main aussitôt ; la suite arrive en évènements. */
  async send(chat: string, role: RoleId, prompt: string, effort?: Effort, mode?: Mode, check?: boolean, keep?: boolean): Promise<void> {
    const team = await this.roster();
    if (!Object.hasOwn(team.roles, role)) throw new Error(`Rôle inconnu : ${role}`);
    if (!prompt.trim()) throw new Error('Demande vide.');
    if (effort !== undefined && !EFFORTS.some(([id]) => id === effort)) throw new Error(`Effort inconnu : ${effort}`);
    if (mode !== undefined && !MODES.some(([id]) => id === mode)) throw new Error(`Mode inconnu : ${mode}`);
    const pending = threadOf(readState(this.openChat(chat).dir), chat).plan;
    if (isPending(pending)) {
      // Réponses et remarques reviennent au plan en attente ; un autre plan attend qu'on en finisse.
      if (planOwner(pending) === role) mode = 'plan';
      else if (plans(role, mode)) throw new Error(`Validez ou abandonnez d’abord le plan de ${roleTitle(planOwner(pending), team)}.`);
    }
    await this.start(chat, role, prompt, undefined, undefined, effort, mode, check, keep);
  }

  async newSession(chat: string, role: RoleId): Promise<void> {
    if (!Object.hasOwn((await this.roster()).roles, role)) throw new Error(`Rôle inconnu : ${role}`);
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
  async approvePlan(chat: string, plan: string, check?: boolean): Promise<void> {
    const project = this.openChat(chat);
    const pending = threadOf(readState(project.dir), chat).plan;
    if (!pending?.plan) throw new Error('Aucun plan à valider.');
    if (!plan.trim()) throw new Error('Le plan est vide.');
    const idea = ideaOfChat(project.dir, chat);
    if (idea && idea.status !== 'tasked') throw new Error('Retenez d’abord l’idée, puis lancez-la depuis la boîte à idées.');
    await this.start(chat, planOwner(pending), '', plan, undefined, undefined, undefined, check);
  }

  async discardPlan(chat: string): Promise<void> {
    if (this.runs.has(chat)) throw new Error('Un agent travaille déjà dans cet onglet.');
    const project = this.openChat(chat);
    const pending = threadOf(readState(project.dir), chat).plan;
    discardPlan(project.dir, chat);
    this.record(project, chat, pending ? planOwner(pending) : 'director', { type: 'note', text: 'Plan abandonné.' });
  }

  /** Ce que les réglages apportent à une demande, quel que soit le rôle. */
  private requestSettings(settings: Settings): Omit<Request, 'project' | 'role' | 'prompt' | 'onEvent'> {
    return {
      claude: locateClaude(settings.claude || undefined),
      tools: locateTools({ godot: settings.godot, blender: settings.blender }),
      library: settings.libraryDir ? new AssetLibrary(settings.libraryDir, this.dataDir) : undefined,
      agents: settings.agents,
      ...this.modelSetup(settings),
      efforts: Object.fromEntries(Object.keys(roster(settings.agents).roles).map((id) => [id, settings.efforts[id] || settings.effort])),
      pipeline: this.pipelineConfig(settings),
      maxBudgetUsd: settings.budgetUsd,
      branches: settings.branches,
      parallel: settings.parallel ?? true,
      directorModel: settings.directorModel ?? false,
      compactWindow: settings.compactWindow,
      keepConversation: settings.keepConversation,
      workflow: settings.workflow,
      idleTimeoutMs: settings.idleMinutes === undefined ? undefined : settings.idleMinutes * 60_000,
    };
  }

  /** `prepare` s'exécute une fois la demande acceptée, avant que l'agent ne commence. */
  private async start(chat: string, role: RoleId, prompt: string, approved?: string, prepare?: () => void, effort?: Effort, mode?: Mode, check?: boolean, keep?: boolean): Promise<void> {
    const settings = await this.effectiveSettings(this.openChat(chat));
    const { models, ollama } = this.modelSetup(settings);
    // Plus d'attente jusqu'à l'inscription de la demande : deux envois ne peuvent pas se croiser.
    const project = this.openChat(chat);
    const ticket: Ticket = this.coordinator.join({
      chat,
      name: this.chatTitle(project, chat),
      writes: !plans(role, mode, approved),
      // Sans attente, plusieurs plans s'exécutent ensemble ; celui sur sa propre branche reste seul.
      plan: approved !== undefined && (settings.waitForRuns ?? true),
      exclusive: approved !== undefined && settings.branches,
    });
    try {
      prepare?.();
    } catch (error) {
      ticket.release();
      throw error;
    }
    const idea = ideaOfChat(project.dir, chat);
    const bug = bugOfChat(project.dir, chat);
    const abort = new AbortController();
    const run = { projectId: project.id, role, abort, done: Promise.resolve(), startedAt: Date.now() };
    this.runs.set(chat, run);
    run.done = (async () => {
      try {
        this.record(project, chat, role, { type: 'user', text: approved === undefined ? prompt : 'Plan validé.' });
        const thread = threadOf(readState(project.dir), chat);
        const keepConversation = keep || settings.keepConversation;
        if (approved === undefined && thread.sessions[role] && !resumes({ role, approved, keepConversation }, thread)) {
          this.record(project, chat, role, { type: 'note', text: 'Nouvelle demande, nouveau contexte : l’agent ne relit pas la conversation ci-dessus (case « Garder le contexte » sous la saisie).' });
        }
        await runRequest({
          project,
          chat,
          ticket,
          role,
          prompt,
          approved,
          mode,
          challenge: idea !== undefined && idea.status !== 'tasked',
          ...this.requestSettings(settings),
          keepConversation,
          vision: await this.canSeeImages(settings, models, ollama.url),
          effort,
          health: check,
          abort,
          onWarning: (text) => this.log(project, text),
          onEvent: (event) => {
            if (event.type === 'usage') {
              this.emit({ type: 'usage', projectId: project.id, chat, tokens: event.tokens, costUsd: event.costUsd });
              return;
            }
            if (event.type === 'checking') {
              this.emit({ type: 'checking', projectId: project.id, chat, step: event.step });
              return;
            }
            if (event.type === 'thinking') {
              this.emit({ type: 'thinking', projectId: project.id, chat, role: event.role, text: event.text });
              return;
            }
            if (event.type === 'plan' && idea) updateIdea(project.dir, idea.id, { plan: event.plan });
            // Une correction menée à son terme attend d'être vérifiée par l'utilisateur.
            if (event.type === 'done' && event.ok && bug && !plans(role, mode, approved) && bugById(project.dir, bug.id).status === 'fixing') {
              updateBug(project.dir, bug.id, { status: 'review' });
            }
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
    await this.draft.settled();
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

  // --- Bugs -------------------------------------------------------------

  async bugs(): Promise<Bug[]> {
    return listBugs(this.project().dir);
  }

  private idleBug(project: Project, id: string): Bug {
    const bug = bugById(project.dir, id);
    if (bug.chat && this.runs.has(bug.chat)) throw new Error('Un agent travaille sur ce bug.');
    return bug;
  }

  async saveBug(draft: BugDraft): Promise<Bug> {
    const project = this.project();
    const bug = editBug(project.dir, draft);
    this.emit({ type: 'files', projectId: project.id });
    return bug;
  }

  async setBugStatus(id: string, status: Exclude<BugStatus, 'fixing'>): Promise<void> {
    if (!['new', 'review', 'resolved', 'rejected', 'archived'].includes(status)) throw new Error(`État inconnu : ${status}`);
    const project = this.project();
    this.idleBug(project, id);
    updateBug(project.dir, id, { status });
    this.emit({ type: 'files', projectId: project.id });
  }

  /** Confie le bug au développeur, dans son onglet, et rend celui-ci. */
  async fixBug(id: string): Promise<string> {
    const project = this.project();
    const bug = this.idleBug(project, id);
    let chat = bug.chat;
    if (!chat || !existsSync(this.chatDir(project, chat))) {
      chat = await this.newChat();
      await this.renameChat(chat, `🐛 ${bug.title}`);
      updateBug(project.dir, id, { chat });
    }
    const tab = chat;
    await this.start(tab, 'developer', bugPrompt(bug), undefined, () => updateBug(project.dir, id, { status: 'fixing', chat: tab }));
    this.emit({ type: 'files', projectId: project.id });
    return tab;
  }

  /** Fait reporter au tableau les bugs de docs/BUGS.md, dont le format est libre, et rend l'onglet du testeur. */
  async importBugs(): Promise<string> {
    const project = this.project();
    const file = path.join(project.dir, 'docs/BUGS.md');
    const written = existsSync(file) && readFileSync(file, 'utf8').split('\n').some((line) => line.trim() && !line.startsWith('# '));
    if (!written) throw new Error('docs/BUGS.md ne contient aucun bug.');
    const chat = await this.newChat();
    await this.renameChat(chat, '🐛 Import de BUGS.md');
    await this.start(chat, 'tester', IMPORT_PROMPT);
    return chat;
  }

  /** Enregistre un bug signalé pendant une partie, avec ce que le studio sait d'elle. */
  private reportBug(project: Project, report: BugReport, context: { mode: string; debug: boolean }, log: string[]): void {
    let commit = '';
    try {
      commit = git(project.dir, ['rev-parse', '--short', 'HEAD']).trim();
    } catch {
      // Pas encore de commit : le contexte s'en passe.
    }
    const bug = addBug(project.dir, {
      title: report.title,
      description: report.description,
      source: 'player',
      ...(report.shot ? { screenshot: `${BUGS_DIR}/${report.shot}`, move: true } : {}),
      meta: { ...report.meta, ...context, ...(commit ? { commit } : {}) },
      log: log.join('\n'),
    });
    this.log(project, `Bug signalé : ${bug.title}`);
    this.emit({ type: 'files', projectId: project.id });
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
    const link = await GameLink.open();
    let stream: GameStream | null = null;
    try {
      stream = this.options.streamGame ? await GameStream.start(godot, project.dir, debug, link) : null;
    } catch (error) {
      link.close();
      throw error;
    }
    // Un second clic pendant le lancement ne doit pas lancer deux parties.
    if (this.game) {
      stream?.process.kill();
      stream?.close();
      link.close();
      return;
    }
    const log = debug ? openLog(project.dir) : undefined;
    const game = stream?.process
      ?? spawn(godot, [...(debug ? ['--verbose'] : []), '--path', project.dir, ...link.args()], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.game = game;
    this.stream = stream;
    this.link = link;
    /** Dernières lignes de la partie, jointes aux bugs signalés. */
    const recent: string[] = [];
    link.onCapture = () => void this.publishActivity();
    link.onBug = (report) => this.reportBug(project, report, { mode: stream ? 'web' : 'bureau', debug }, recent);
    const forward = (chunk: Buffer) => {
      const text = stripVTControlCharacters(chunk.toString());
      if (!this.abandoned.has(game)) log?.write(text);
      recent.push(...text.trimEnd().split('\n').map((line) => line.slice(0, 300)));
      recent.splice(0, Math.max(0, recent.length - 40));
      this.log(project, text.trimEnd());
    };
    game.stdout.on('data', forward);
    game.stderr.on('data', forward);
    const ended = (message: string) => {
      if (this.game !== game) return;
      this.game = null;
      this.stream?.close();
      this.stream = null;
      this.link?.close();
      this.link = null;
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
    this.log(project, 'En jeu, F8 signale un bug.');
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
    await this.verify(this.project(), []);
  }

  /** Import (forcé pour `reimport`) puis vérification des scripts, scènes et shaders. */
  private async verify(project: Project, reimport: string[]): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    await this.publishActivity();
    try {
      const godot = new Godot((await this.toolPaths()).godot, project.dir);
      if (reimport.length) await godot.reimport(reimport);
      const report = await godot.check();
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

  async importReference(file: string): Promise<string> {
    const project = this.project();
    referenceExtension(file);
    const relative = saveReference(project.dir, path.basename(file), readFileSync(file));
    this.emit({ type: 'files', projectId: project.id });
    return relative;
  }

  // --- Studio d'assets ---------------------------------------------------

  async assetVersions(file: string) {
    return assetVersions(this.project().dir, assetPath(file));
  }

  async assetVersion(file: string, hash: string): Promise<string> {
    return stageVersion(this.project().dir, assetPath(file), hash);
  }

  async restoreAssetVersion(file: string, hash: string): Promise<void> {
    const project = this.editable();
    const relative = assetPath(file);
    restoreVersion(project.dir, relative, hash);
    this.emit({ type: 'files', projectId: project.id });
    await this.commit(project, `feat(assets): restaure ${path.basename(relative)} (${hash.slice(0, 7)})`, relative);
    this.verifyAfterChange(project, [relative]);
  }

  async assetChat(file: string): Promise<string> {
    const project = this.project();
    const relative = assetPath(file);
    const stateFile = path.join(project.dir, '.gamemaker/studio.json');
    const state = readJson<{ chats?: Record<string, string> }>(stateFile) ?? {};
    const chats = state.chats ?? {};
    const known = chats[relative];
    if (known && CHAT_ID.test(known) && existsSync(this.chatDir(project, known))) return known;
    const chat = await this.newChat();
    await this.renameChat(chat, `🎨 ${path.basename(relative)}`);
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, `${JSON.stringify({ ...state, chats: { ...chats, [relative]: chat } }, null, 2)}\n`);
    return chat;
  }

  async variantsReadiness(file: string): Promise<ComfyReadiness> {
    const relative = assetPath(file);
    const settings = await this.getSettings();
    const pipeline = { ...DEFAULT_PIPELINE, ...settings.pipeline };
    const overview = pipeline.enabled ? await this.modelsOverview().catch(() => null) : null;
    return comfyReadiness(pipeline, overview, /\.(gltf|glb)$/i.test(relative));
  }

  async listVariants(file: string): Promise<Variant[]> {
    return listVariants(this.project().dir, assetPath(file));
  }

  /** Générateur ComfyUI et Blender du projet, si le workflow est prêt. */
  private async generator(project: Project, target: string): Promise<{ generator: Generator; blender: Blender; pipeline: PipelineConfig }> {
    const readiness = await this.variantsReadiness(target);
    if (!readiness.available) throw new Error(readiness.reason ?? 'ComfyUI indisponible.');
    const settings = await this.getSettings();
    const pipeline = this.pipelineConfig(settings)!;
    const { blender: binary } = locateTools({ godot: settings.godot, blender: settings.blender });
    const blender = new Blender(binary ?? 'blender', project.dir);
    return { generator: new Generator(project.dir, pipeline, blender), blender, pipeline };
  }

  async generateVariants(file: string, prompt: string, count: number, size: number, seed?: number): Promise<{ variants: Variant[]; error: string | null }> {
    const project = this.project();
    const target = assetPath(file);
    if (!/\.(png|jpe?g|webp|gltf|glb)$/i.test(target)) throw new Error('ComfyUI ne produit que des images (et des modèles 3D à partir d’elles).');
    if (typeof prompt !== 'string' || prompt.trim().length < 3) throw new Error('Décrivez l’asset.');
    const total = Math.max(1, Math.min(8, Math.round(Number(count) || 1)));
    const side = Math.max(256, Math.min(2048, Math.round((Number(size) || 1024) / 64) * 64));
    if (this.variants) throw new Error('Des variantes sont déjà en cours.');
    const abort = new AbortController();
    this.variants = abort;
    const produced: Variant[] = [];
    const progress = (step: 'image' | 'done', error?: string) =>
      this.emit({ type: 'variants', projectId: project.id, target, step, done: produced.length, total, error });
    try {
      const { generator } = await this.generator(project, target);
      const style = await this.getStyle();
      prepareVariants(project.dir, target);
      for (let index = 0; index < total; index += 1) {
        progress('image');
        const variant: Variant = {
          file: nextVariant(project.dir, target, 'png'),
          seed: index === 0 && Number.isInteger(seed) ? seed : Math.floor(Math.random() * 2 ** 31),
          prompt: prompt.trim(),
        };
        await generator.textToImage(styledPrompt(variant.prompt!, style), variant.file, { width: side, height: side, seed: variant.seed }, abort.signal);
        recordVariant(project.dir, variant);
        produced.push(variant);
      }
      progress('done');
      return { variants: produced, error: null };
    } catch (error) {
      const text = abort.signal.aborted ? 'Arrêté.' : (error as Error).message;
      progress('done', text);
      return { variants: produced, error: text };
    } finally {
      this.variants = null;
    }
  }

  async stopVariants(): Promise<void> {
    this.variants?.abort();
  }

  async keepVariant(file: string, variant: string): Promise<void> {
    const project = this.editable();
    const target = assetPath(file);
    checkVariant(target, variant);
    const image = /\.(png|jpe?g|webp)$/i.test(variant);
    const model = /\.(gltf|glb)$/i;
    if (model.test(target) && image) {
      await this.variantTo3d(project, target, variant);
    } else if (model.test(target) && model.test(variant) && path.extname(target).toLowerCase() !== path.extname(variant).toLowerCase()) {
      // Les scripts Blender de l'agent sortent en .gltf : converti pour un asset .glb (et inversement).
      const converted = await (await this.blender(project)).convert(variant, target);
      if (!converted.ok) throw new Error(`Conversion de la variante échouée : ${converted.errors.join(' ')}\n${converted.log.slice(-800)}`);
      discardVariants(project.dir, target);
    } else {
      keepVariant(project.dir, target, variant);
    }
    this.emit({ type: 'files', projectId: project.id });
    await this.commit(project, `feat(assets): garde une variante de ${path.basename(target)}`);
    this.verifyAfterChange(project, [target]);
  }

  /** L'image retenue devient le modèle : Image-to-3D vers assets/source/models/, puis traitement PSX vers l'asset. */
  private async variantTo3d(project: Project, target: string, image: string): Promise<void> {
    if (this.variants) throw new Error('Des variantes sont déjà en cours.');
    const abort = new AbortController();
    this.variants = abort;
    const emit = (step: '3d' | 'psx' | 'done', done: number, error?: string) =>
      this.emit({ type: 'variants', projectId: project.id, target, step, done, total: 2, error });
    try {
      const { generator, blender, pipeline } = await this.generator(project, target);
      const name = path.basename(variantsDir(target));
      // L'image source est gardée, comme dans le workflow du Graphiste.
      const source = `assets/source/images/${name}.png`;
      mkdirSync(path.dirname(resolveInside(project.dir, source)), { recursive: true });
      writeFileSync(resolveInside(project.dir, source), readFileSync(resolveInside(project.dir, image)));
      emit('3d', 0);
      const raw = `assets/source/models/${name}.glb`;
      await generator.imageTo3d(source, raw, {}, abort.signal);
      emit('psx', 1);
      const processed = await blender.psx(raw, target, pipeline.psx);
      if (!processed.ok) throw new Error(`Traitement PSX échoué : ${processed.errors.join(' ')}\n${processed.log.slice(-800)}`);
      discardVariants(project.dir, target);
      emit('done', 2);
    } catch (error) {
      emit('done', 0, abort.signal.aborted ? 'Arrêté.' : (error as Error).message);
      throw error;
    } finally {
      this.variants = null;
    }
  }

  async writeAsset(file: string, data: string): Promise<void> {
    await this.writeAssets([{ path: file, data }], `feat(assets): retouche ${path.basename(String(file))}`);
  }

  async writeAssets(files: { path: string; data: string }[], message: string): Promise<void> {
    const project = this.editable();
    if (!Array.isArray(files) || !files.length || files.length > 256) throw new Error('Entre 1 et 256 fichiers.');
    const decoded = files.map(({ path: file, data }) => {
      const relative = assetPath(file);
      if (!/\.(png|wav)$/i.test(relative)) throw new Error('Le studio enregistre les PNG et les WAV.');
      if (typeof data !== 'string' || !data) throw new Error('Contenu vide.');
      if (data.length > MAX_ASSET_BASE64) throw new Error('Fichier trop gros (50 Mo au plus).');
      const bytes = Buffer.from(data, 'base64');
      const valid = /\.png$/i.test(relative) ? bytes.subarray(1, 4).toString() === 'PNG' : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WAVE';
      if (!valid) throw new Error(`${relative} : ce n’est pas un ${path.extname(relative).slice(1).toUpperCase()} valide.`);
      return { relative, bytes };
    });
    for (const { relative, bytes } of decoded) {
      const target = resolveInside(project.dir, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    this.emit({ type: 'files', projectId: project.id });
    const title = typeof message === 'string' && message.trim() ? message.trim().slice(0, 120) : 'feat(assets): retouches';
    await this.commit(project, title);
    this.verifyAfterChange(project, decoded.map(({ relative }) => relative));
  }

  async getStyle(): Promise<AssetStyle> {
    const file = path.join(this.project().dir, STYLE_FILE);
    return checkStyle(readJson(file) ?? EMPTY_STYLE, false);
  }

  async saveStyle(style: AssetStyle): Promise<AssetStyle> {
    const project = this.project();
    const checked = checkStyle(style);
    const target = resolveInside(project.dir, STYLE_FILE);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(checked, null, 2)}\n`);
    this.emit({ type: 'files', projectId: project.id });
    if (!this.runs.size) await this.commit(project, 'docs(assets): style des assets', STYLE_FILE);
    return checked;
  }

  async saveLevelPlan(plan: LevelPlan, png: string): Promise<string> {
    const project = this.project();
    const checked = checkPlan(plan);
    if (typeof png !== 'string' || !png || png.length > MAX_ASSET_BASE64) throw new Error('Dessin du plan absent ou trop gros.');
    const image = Buffer.from(png, 'base64');
    if (image.subarray(1, 4).toString() !== 'PNG') throw new Error('Le dessin du plan n’est pas un PNG valide.');
    const files = planFiles(planSlug(checked.name));
    const write = (file: string, content: string | Buffer) => {
      const target = resolveInside(project.dir, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    };
    // Sans lui, Godot importerait les dessins comme des textures du jeu.
    write(`${PLANS_DIR}/.gdignore`, '');
    write(files.json, `${JSON.stringify(checked, null, 2)}\n`);
    write(files.md, planBrief(checked, project.kind));
    write(files.png, image);
    this.emit({ type: 'files', projectId: project.id });
    if (!this.runs.size) await this.commit(project, `docs(niveaux): plan ${checked.name}`.slice(0, 120));
    return files.json;
  }

  /** Blender du projet ouvert, ou une erreur s'il est introuvable. */
  private async blender(project: Project): Promise<Blender> {
    const { blender } = await this.toolPaths();
    if (!blender) throw new Error('Blender introuvable : réglez son chemin dans Réglages › Général.');
    return new Blender(blender, project.dir);
  }

  async modelStats(file: string): Promise<{ stats: ModelStats | null; warnings: string[] }> {
    const project = this.project();
    const relative = assetPath(file);
    const report = await (await this.blender(project)).inspect(relative);
    if (!report.stats) throw new Error(`Lecture du modèle échouée : ${report.errors.join(' ')}`);
    return { stats: report.stats, warnings: qualityWarnings(report.stats) };
  }

  async transformModel(file: string, transform: ModelTransform): Promise<void> {
    const project = this.editable();
    const relative = assetPath(file);
    if (!/\.(gltf|glb)$/i.test(relative)) throw new Error('Seuls les modèles .gltf et .glb se transforment ici.');
    const checked = checkTransform(transform);
    if (isIdentity(checked)) return;
    const script = '.godot/gamemaker/transform.py';
    const absolute = resolveInside(project.dir, script);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, transformScript(checked));
    const report = await (await this.blender(project)).edit(relative, script, relative);
    if (!report.ok) throw new Error(`Blender a échoué : ${report.errors.join(' ')}\n${report.log.slice(-1200)}`);
    this.emit({ type: 'files', projectId: project.id });
    await this.commit(project, `feat(assets): transforme ${path.basename(relative)}`);
    this.verifyAfterChange(project, [relative]);
  }

  async discardVariants(file: string): Promise<void> {
    discardVariants(this.project().dir, assetPath(file));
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
    await this.draft.close();
    this.abandonGame();
    await this.stopBuild();
    for (const { abort } of this.downloads.values()) abort.abort();
    for (const running of this.engines.values()) running.kill();
    await this.autosave();
  }
}

/**
 * Réglages d'anciennes versions : un interrupteur global Ollama (`provider`), puis des modèles
 * en chaînes (`claude-…`, `ollama/<nom>`) avant le couple fournisseur et modèle.
 */
function checkAgentModels(config: AgentModels): void {
  const known = (effort: unknown) => EFFORTS.some(([id]) => id === effort);
  if (!known(config.effort) || !Object.values(config.efforts ?? {}).every((effort) => effort === undefined || known(effort))) {
    throw new Error('Niveau d’effort inconnu.');
  }
  if (![config.model, ...Object.values(config.models ?? {})].every((model) => model === undefined || isValidRef(model))) {
    throw new Error('Modèle inconnu : choisissez un fournisseur (Anthropic, Ollama, Hugging Face) et un modèle valide.');
  }
}

/** Les quatre champs, sans les modèles et efforts d'agents qui n'existent plus. */
function keepKnown(config: AgentModels, agents: { id: string }[]): AgentModels {
  const kept = (id: string) => isBuiltin(id) || agents.some((agent) => agent.id === id);
  const keep = <T>(values: Partial<Record<string, T>> | undefined) => Object.fromEntries(Object.entries(values ?? {}).filter(([id]) => kept(id)));
  return { model: config.model, models: keep(config.models), effort: config.effort, efforts: keep(config.efforts) };
}

function migrate(saved: Record<string, unknown>): Partial<Settings> {
  const { provider, ollama, model, models, ...rest } = saved as {
    provider?: 'claude' | 'ollama';
    ollama?: { url?: string; model?: string; models?: Partial<Record<RoleId, string>> };
    model?: unknown;
    models?: Partial<Record<RoleId, unknown>>;
  } & Record<string, unknown>;
  const migrated: Partial<Settings> = { ...(rest as Partial<Settings>), ...(ollama?.url ? { ollama: { url: ollama.url } } : {}) };
  let chosen: unknown = model;
  let perRole: Partial<Record<RoleId, unknown>> = models ?? {};
  if (provider === 'ollama') {
    const prefixed = (name?: string) => (name ? OLLAMA_PREFIX + name : undefined);
    if (ollama?.model) chosen = prefixed(ollama.model);
    perRole = Object.fromEntries(Object.entries(ollama?.models ?? {}).filter(([, name]) => name).map(([id, name]) => [id, prefixed(name)]));
  }
  const ref = migrateModel(chosen);
  if (ref) migrated.model = ref;
  migrated.models = Object.fromEntries(Object.entries(perRole)
    .map(([id, value]) => [id, migrateModel(value)] as const)
    .filter((entry): entry is readonly [string, ModelRef] => entry[1] !== undefined));
  return migrated;
}
