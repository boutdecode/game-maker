import type { Question } from '../core/agent/mcp';
import type { AgentEvent, PlanState, SpecsPhase } from '../core/agent/session';
import type { BuiltinRoleId, CustomAgent, Effort, Mode, RoleId, StudioTool } from '../core/agent/roles';
import type { Quota } from '../core/agent/quota';
import type { Capture } from '../core/captures';
import type { AssetVersion } from '../core/assets/versions';
import type { ComfyReadiness, Variant } from '../core/assets/variants';
import type { ModelTransform } from '../core/assets/transform';
import type { AssetStyle } from '../core/assets/style';
import type { ModelStats } from '../core/tools/blender';
import type { Bug, BugDraft, BugSource, BugStatus } from '../core/bugs';
import type { Idea, IdeaDraft, IdeaStatus } from '../core/ideas';
import type { Brief } from '../core/brief';
import type { LevelPlan } from '../core/levelPlan';
import type { Asset, AssetType } from '../core/library/library';
import type { Branches, CommitDetail, HistoryLine } from '../core/project/history';
import type { GameKind, Project } from '../core/project/registry';
import type { OllamaModel } from '../core/agent/ollama';
import type { CatalogModel, CustomModel } from '../core/models/catalog';
import type { GgufVariant, HfRepo } from '../core/models/huggingface';
import type { PipelineSettings, PsxOptions } from '../core/models/pipeline';
import type { ModelRef, Provider } from '../core/models/providers';
import type { AgentModels } from '../core/project/agentModels';

export type { AgentEvent, AgentModels, Asset, Bug, BugDraft, BugSource, BugStatus, BuiltinRoleId, CustomAgent, StudioTool, CatalogModel, GgufVariant, HfRepo, ModelRef, OllamaModel, PipelineSettings, Provider, PsxOptions, Effort, Mode, AssetType, Branches, AssetVersion, Brief, ComfyReadiness, Variant, ModelTransform, ModelStats, AssetStyle, Capture, CommitDetail, GameKind, HistoryLine, Idea, IdeaDraft, IdeaStatus, PlanState, Project, Question, Quota, RoleId, SpecsPhase };

export type ChatItem = Exclude<AgentEvent, { type: 'usage' | 'thinking' | 'checking' }> | { type: 'user'; text: string } | { type: 'note'; text: string };

export interface Settings {
  libraryDir?: string;
  /** Agents ajoutés par l'utilisateur ; leur modèle et leur effort sont dans `models` et `efforts`. */
  agents?: CustomAgent[];
  /** Fournisseur et modèle par défaut, puis par rôle (voir providers.ts). */
  model: ModelRef;
  models: Partial<Record<RoleId, ModelRef>>;
  /** Effort par défaut, puis par rôle. */
  effort: Effort;
  efforts: Partial<Record<RoleId, Effort>>;
  budgetUsd: number;
  godot?: string;
  blender?: string;
  claude?: string;
  /** Le chef de projet crée une branche avant de lancer le développement. */
  branches?: boolean;
  /** Le chef de projet peut lancer plusieurs rôles en même temps (absent : oui). */
  parallel?: boolean;
  /** Le chef de projet peut choisir le modèle d'un rôle qu'il délègue (absent : non). */
  directorModel?: boolean;
  /** Tokens au-delà desquels la conversation est résumée (absent : COMPACT_WINDOW). */
  compactWindow?: number;
  /** Le chef de projet et Claude (direct) reprennent leur conversation à chaque demande (absent : non, contexte neuf par fonctionnalité). */
  keepConversation?: boolean;
  /** Une demande fait attendre les suivantes : un plan à la fois, un envoi à la fois par onglet (absent : oui). */
  waitForRuns?: boolean;
  /** Minutes sans réponse du modèle (hors outils) avant d'interrompre une demande (absent : 10 ; 0 : jamais). */
  idleMinutes?: number;
  /** Méthode du chef de projet : jalons jouables (absent) ou cascade, l'ancienne méthode. */
  workflow?: 'milestones' | 'cascade';
  /** Adresse d'Ollama, qui sert les modèles Ollama et Hugging Face. */
  ollama?: OllamaSettings;
  /** Jeton pour les modèles soumis à licence ; n'est envoyé qu'à huggingface.co. */
  huggingface?: { token?: string };
  comfyui?: ComfySettings;
  /** Modèles multimodaux ajoutés par l'utilisateur, à côté du catalogue. */
  customModels?: CustomModel[];
  /** Workflow graphique génératif ; absent : désactivé (voir DEFAULT_PIPELINE). */
  pipeline?: PipelineSettings;
}

export interface OllamaSettings {
  /** Absent : DEFAULT_OLLAMA_URL. */
  url?: string;
}

export interface ComfySettings {
  /** Absent : DEFAULT_COMFYUI_URL. */
  url?: string;
  /** Dossier d'installation de ComfyUI (celui de main.py), pour le démarrer depuis Game Maker. */
  dir?: string;
  /** Dossier models/ de ComfyUI, sur la machine de Game Maker : nécessaire pour y télécharger des poids. */
  modelsDir?: string;
}

/** Téléchargement de modèle en cours ou terminé en erreur. */
export interface Download {
  id: string;
  label: string;
  /** 0 à 100, ou null quand la taille est inconnue. */
  percent: number | null;
  status: string;
  error?: string;
}

export interface ModelsOverview {
  ollama: { url: string; error?: string; models: OllamaModel[]; /** Lancé par Game Maker : il peut l'arrêter. */ managed?: boolean };
  comfyui: {
    url: string;
    error?: string;
    devices: string[];
    /** Fichiers par dossier de models/. */
    models: Record<string, string[]>;
    modelsDir?: string;
    managed?: boolean;
  };
  /** Catalogue multimodal, avec l'état de chaque modèle sur le serveur ComfyUI. */
  catalog: (CatalogModel & { installed: boolean; missingNodes: string[] })[];
  suggestions: { name: string; description: string }[];
  /** Un jeton Hugging Face est enregistré. */
  huggingfaceToken: boolean;
}

export interface Status {
  claude: { ok: boolean; detail: string; subscription: boolean };
  godot: boolean;
  blender: boolean;
  bwrap: boolean;
  xvfb: boolean;
}

export interface ProjectCard extends Project {
  thumbnail?: string;
  missing: boolean;
}

/** Consommation en direct d'une demande en cours ; `costUsd` est estimé. */
export interface LiveUsage {
  tokens: number;
  costUsd: number;
}

export interface Activity {
  /** Projet dont des agents sont en train de travailler. */
  busy: string | null;
  /** Une entrée par onglet au travail. */
  runs: { chat: string; role: RoleId; /** Début de la demande, en ms depuis l'époque. */ startedAt: number }[];
  playing: boolean;
  /** La partie est diffusée au navigateur (mode web), sur /stream/video. */
  streaming: boolean;
  /** La partie diffusée a capturé la souris : le navigateur verrouille son pointeur. */
  mouseCaptured: boolean;
  checking: boolean;
  building: boolean;
  /** Avancement, en pour cent, du téléchargement des modèles d'exportation. */
  installing: number | null;
  /** Téléchargements de modèles (Ollama, Hugging Face, ComfyUI). */
  downloads: Download[];
}

export interface BuildInfo {
  /** Version des modèles d'exportation attendus par Godot. */
  version: string;
  platforms: { id: string; label: string; templates: boolean }[];
  presets: {
    name: string;
    platform: string;
    /** Godot choisit un preset par son nom : un doublon n'est pas constructible. */
    duplicate: boolean;
    built: boolean;
  }[];
}

export interface BuildResult {
  ok: boolean;
  message: string;
}

export interface ChatTab {
  /** « main » pour le premier onglet, qui ne se ferme pas. */
  id: string;
  title: string;
  /** Un fil par rôle. */
  items: Partial<Record<RoleId, ChatItem[]>>;
  /** Questions ou plan du chef de projet qui attendent l'utilisateur. */
  pending: PlanState | null;
}

export interface Workspace {
  project: Project;
  chats: ChatTab[];
  costUsd: number;
  undo: string | null;
}

export interface FileNode {
  /** Chemin relatif au projet, avec des « / ». */
  path: string;
  name: string;
  dir: boolean;
}

/** Un niveau de la bibliothèque. */
export interface LibraryFolder {
  dirs: string[];
  assets: Asset[];
  /** Entrées laissées de côté par la limite. */
  rest: number;
}

export interface LibrarySearch {
  assets: Asset[];
  rest: number;
}

/** Un niveau de l'arbre des fichiers. */
export interface Folder {
  nodes: FileNode[];
  /** Entrées laissées de côté par la limite. */
  rest: number;
}

/** Co-écriture des spécifications d'un jeu dont le projet n'existe pas encore. */
export interface SpecsState {
  id: string;
  name: string;
  kind: GameKind;
  brief: Brief;
  phase: SpecsPhase;
  /** Images de référence, au chemin qu'elles auront dans le projet. */
  images: string[];
  /** Le modèle de l'agent lit les images. */
  vision: boolean;
  /** Vide tant que l'agent n'a pas été lancé. */
  items: ChatItem[];
  /** Questions ou spécifications qui attendent l'utilisateur. */
  pending: PlanState | null;
  /** Début de la demande en cours, en ms depuis l'époque ; absent : l'agent attend. */
  startedAt?: number;
  costUsd: number;
}

export type StudioEvent =
  | { type: 'chat'; projectId: string; chat: string; role: RoleId; item: ChatItem }
  | { type: 'log'; projectId: string; text: string }
  | { type: 'activity'; activity: Activity }
  /** Réglages enregistrés : l'équipe a pu changer. */
  | { type: 'settings' }
  /** Émis par le navigateur (mode web) : des événements ont pu manquer pendant une coupure, l'état est à relire. */
  | { type: 'resync' }
  /** Consommation en direct d'une demande en cours ; `costUsd` est estimé. */
  | ({ type: 'usage'; projectId: string; chat: string } & LiveUsage)
  /** Suite du raisonnement d'une demande en cours ; non enregistré. */
  | { type: 'thinking'; projectId: string; chat: string; role: RoleId; text: string }
  /** Étape du contrôle par l'application d'une demande en cours ; null : terminé. Non enregistré. */
  | { type: 'checking'; projectId: string; chat: string; step: string | null }
  | { type: 'files'; projectId: string }
  /** Co-écriture des spécifications ; null : terminée ou abandonnée. */
  | { type: 'specs'; state: SpecsState | null }
  /** Onglet ouvert par le service de lui-même, à afficher. */
  | { type: 'open-chat'; projectId: string; chat: string; role: RoleId }
  /** Avancement des variantes du studio d'assets : `step` dit ce qui tourne. */
  | { type: 'variants'; projectId: string; target: string; step: 'image' | '3d' | 'psx' | 'done'; done: number; total: number; error?: string };

/** Méthodes du service, appelables depuis l'interface. */
export interface StudioApi {
  status(): Promise<Status>;
  /** Quota de l'abonnement claude.ai. */
  quota(): Promise<Quota>;
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
  /** Modèles et efforts des agents propres au projet ouvert ; null : il suit les réglages globaux. */
  getProjectModels(): Promise<AgentModels | null>;
  saveProjectModels(config: AgentModels | null): Promise<void>;
  /** Fournisseurs, modèles installés et catalogue, aux adresses réglées. */
  modelsOverview(): Promise<ModelsOverview>;
  /** Lance le téléchargement d'un modèle par Ollama : nom Ollama, ou `hf.co/org/depot:QUANT`. */
  pullModel(name: string): Promise<void>;
  deleteModel(name: string): Promise<void>;
  searchHuggingface(query: string): Promise<HfRepo[]>;
  huggingfaceVariants(repo: string): Promise<GgufVariant[]>;
  /** Lance le téléchargement des poids d'un modèle du catalogue dans models/ de ComfyUI. */
  downloadCatalog(id: string): Promise<void>;
  /** Démarre Ollama ou ComfyUI sur cette machine et attend sa réponse. */
  startEngine(engine: 'ollama' | 'comfyui'): Promise<void>;
  /** Arrête un moteur que Game Maker a lancé. */
  stopEngine(engine: 'ollama' | 'comfyui'): Promise<void>;
  /** Interrompt un téléchargement, ou retire de la liste celui qui a échoué. */
  cancelDownload(id: string): Promise<void>;
  activity(): Promise<Activity>;
  listProjects(): Promise<ProjectCard[]>;
  createProject(name: string, kind: GameKind, parent: string): Promise<Project>;
  /** Fait rédiger le AGENTS.md et le wiki du projet ouvert et rend l'onglet de la demande. */
  describeGame(brief: Brief): Promise<string>;
  /** Co-écriture en cours, pour la retrouver après un rechargement. */
  specs(): Promise<SpecsState | null>;
  /** Ouvre la co-écriture des spécifications d'un jeu, sans appeler l'agent. */
  prepareSpecs(name: string, kind: GameKind, brief: Brief): Promise<void>;
  /** Ajoute une image de référence (`data` en base64) et rend son chemin ; l'agent la reçoit au message suivant. */
  addSpecsImage(name: string, data: string): Promise<string>;
  /** Retire une image que l'agent n'a pas encore reçue. */
  removeSpecsImage(path: string): Promise<void>;
  /** L'image en `data:`. */
  specsImage(path: string): Promise<string>;
  startSpecs(): Promise<void>;
  /** `ask` : l'agent pose la série de questions suivante ; `write` : il rédige ou corrige les spécifications. */
  replySpecs(text: string, phase: SpecsPhase): Promise<void>;
  /** Interrompt l'agent ; la discussion continue. */
  stopSpecs(): Promise<void>;
  /** Abandonne la co-écriture. */
  closeSpecs(): Promise<void>;
  /** Crée le projet dans `parent`, avec les spécifications validées dans docs/GDD.md et les images de référence. */
  createFromSpecs(parent: string, specs: string): Promise<Project>;
  importProject(dir: string, kind: GameKind): Promise<Project>;
  removeProject(id: string): Promise<void>;
  /** Dossier que git refuse pour ce projet, car il appartient à un autre utilisateur. */
  untrustedRepository(id: string): Promise<string | null>;
  /** Le déclare sûr dans la configuration git de l'utilisateur. */
  trustRepository(id: string): Promise<void>;
  openProject(id: string): Promise<Workspace>;
  refresh(): Promise<Workspace>;
  folder(dir: string, hidden?: boolean, limit?: number): Promise<Folder>;
  /** Fichiers et dossiers du projet, sans les masqués ; les dossiers finissent par « / ». */
  paths(): Promise<string[]>;
  captures(): Promise<Capture[]>;
  /** Enregistre une image jointe à une demande (`data` en base64) et rend son chemin dans le projet. */
  attachImage(name: string, data: string): Promise<string>;
  history(): Promise<HistoryLine[]>;
  commitDetail(hash: string): Promise<CommitDetail>;
  branches(): Promise<Branches>;
  switchBranch(branch: string): Promise<void>;
  mergeBranch(): Promise<void>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  /** Ouvre un onglet et rend son identifiant. */
  newChat(): Promise<string>;
  renameChat(chat: string, title: string): Promise<void>;
  /** Supprime un onglet et son historique. */
  closeChat(chat: string): Promise<void>;
  /** `effort` remplace, pour cette demande seulement, celui des réglages ; `check` faux : sans vérification ; `keep` : reprend la conversation. */
  send(chat: string, role: RoleId, prompt: string, effort?: Effort, mode?: Mode, check?: boolean, keep?: boolean): Promise<void>;
  /** Le rôle oublie sa conversation dans cet onglet : la demande suivante repart de zéro. */
  newSession(chat: string, role: RoleId): Promise<void>;
  approvePlan(chat: string, plan: string, check?: boolean): Promise<void>;
  discardPlan(chat: string): Promise<void>;
  /** Interrompt un onglet, ou tous. */
  stop(chat?: string): Promise<void>;
  undo(): Promise<string | null>;
  ideas(): Promise<Idea[]>;
  saveIdea(draft: IdeaDraft): Promise<Idea>;
  /** Fait critiquer l'idée par le chef de projet et rend l'onglet de la discussion. */
  challengeIdea(id: string): Promise<string>;
  /** Retient, écarte, archive une idée ou la remet dans les retenues. */
  setIdeaStatus(id: string, status: 'retained' | 'rejected' | 'archived', plan?: string): Promise<void>;
  /** Inscrit une idée retenue dans les tâches ; avec `launch`, l'équipe la réalise et son onglet est rendu. */
  taskIdea(id: string, launch: boolean): Promise<string | null>;
  bugs(): Promise<Bug[]>;
  /** Corrige le titre ou la description d'un bug. */
  saveBug(draft: BugDraft): Promise<Bug>;
  setBugStatus(id: string, status: Exclude<BugStatus, 'fixing'>): Promise<void>;
  /** Confie le bug au développeur et rend l'onglet de la correction. */
  fixBug(id: string): Promise<string>;
  /** Confie au testeur le report des bugs de docs/BUGS.md et rend son onglet. */
  importBugs(): Promise<string>;
  /** Avec `debug`, le jeu est verbeux et ses logs sont analysés à sa fermeture. */
  play(debug?: boolean): Promise<void>;
  stopGame(): Promise<void>;
  check(): Promise<void>;
  /** Renomme ou déplace un fichier ou un dossier du projet ; Godot refait ensuite l'import et la vérification. */
  movePath(from: string, to: string): Promise<void>;
  /** Supprime des fichiers ou des dossiers (avec leur contenu) ; Godot refait ensuite l'import et la vérification. */
  deletePaths(paths: string[]): Promise<void>;
  /** Ouvre l'éditeur Godot, sur une scène du projet si elle est donnée. */
  openGodot(scene?: string): Promise<void>;
  openBlender(path: string): Promise<void>;
  buildInfo(): Promise<BuildInfo>;
  /** Exporte le jeu et rend la main à la fin. */
  build(preset: string, debug: boolean): Promise<BuildResult>;
  /** Interrompt l'export ou le téléchargement en cours. */
  stopBuild(): Promise<void>;
  installTemplates(): Promise<void>;
  openBuildFolder(preset: string): Promise<void>;
  importAssets(files: string[]): Promise<string[]>;
  /** Copie une image de référence dans assets/source/references/ et rend son chemin dans le projet. */
  importReference(file: string): Promise<string>;
  /** Un niveau de la bibliothèque, lu à l'ouverture du dossier. */
  libraryFolder(dir: string, limit?: number): Promise<LibraryFolder | null>;
  librarySearch(query: string, type?: AssetType, limit?: number): Promise<LibrarySearch | null>;
  libraryAdd(id: string): Promise<string>;
  libraryPublish(path: string, folder: string): Promise<string[]>;
  libraryOutdated(): Promise<string[]>;
  /** Studio d'assets : les commits qui ont modifié l'asset, du plus récent au plus ancien. */
  assetVersions(path: string): Promise<AssetVersion[]>;
  /** Copie une version de l'asset pour l'aperçu et rend son chemin dans le projet. */
  assetVersion(path: string, hash: string): Promise<string>;
  /** Remet l'asset dans l'état d'une version, puis commite. */
  restoreAssetVersion(path: string, hash: string): Promise<void>;
  /** Onglet de chat propre à l'asset, créé au premier appel. */
  assetChat(path: string): Promise<string>;
  /** ComfyUI peut-il produire les variantes de cet asset ? */
  variantsReadiness(path: string): Promise<ComfyReadiness>;
  listVariants(path: string): Promise<Variant[]>;
  /** Images par ComfyUI : la première graine est `seed` si elle est donnée. Rend les variantes produites, même après une erreur. */
  generateVariants(path: string, prompt: string, count: number, size: number, seed?: number): Promise<{ variants: Variant[]; error: string | null }>;
  /** Variante à la place de l'asset (une image passe par l'Image-to-3D et le PSX pour un modèle), puis commit. */
  keepVariant(path: string, variant: string): Promise<void>;
  discardVariants(path: string): Promise<void>;
  stopVariants(): Promise<void>;
  /** Enregistre une retouche faite à la main (PNG ou WAV, en base64), puis commite. */
  writeAsset(path: string, data: string): Promise<void>;
  /** Plusieurs PNG ou WAV d'un coup (planche découpée…), en un seul commit. */
  writeAssets(files: { path: string; data: string }[], message: string): Promise<void>;
  /** Style partagé des assets (assets/source/style.json). */
  getStyle(): Promise<AssetStyle>;
  saveStyle(style: AssetStyle): Promise<AssetStyle>;
  /** Écrit un plan de niveau dans docs/niveaux/ (.plan.json, .md et .png en base64), commite et rend le chemin du .plan.json. */
  saveLevelPlan(plan: LevelPlan, png: string): Promise<string>;
  /** Statistiques d'un modèle 3D et ce qu'il faudrait y corriger. */
  modelStats(path: string): Promise<{ stats: ModelStats | null; warnings: string[] }>;
  /** Échelle, rotation, origine et décimation d'un modèle .gltf ou .glb, réécrit en place, puis commit. */
  transformModel(path: string, transform: ModelTransform): Promise<void>;
}

export const STUDIO_METHODS: Record<keyof StudioApi, true> = {
  status: true, quota: true, getSettings: true, saveSettings: true, getProjectModels: true, saveProjectModels: true, activity: true,
  modelsOverview: true, pullModel: true, deleteModel: true, searchHuggingface: true, huggingfaceVariants: true, downloadCatalog: true, startEngine: true, stopEngine: true, cancelDownload: true,
  listProjects: true, createProject: true, describeGame: true, specs: true, prepareSpecs: true, addSpecsImage: true, removeSpecsImage: true, specsImage: true, startSpecs: true, replySpecs: true, stopSpecs: true, closeSpecs: true, createFromSpecs: true, importProject: true, removeProject: true,
  untrustedRepository: true, trustRepository: true, openProject: true, refresh: true, folder: true, paths: true, captures: true, attachImage: true, history: true, commitDetail: true, branches: true, switchBranch: true, mergeBranch: true, readFile: true, writeFile: true,
  newChat: true, renameChat: true, closeChat: true, send: true, newSession: true, approvePlan: true, discardPlan: true, stop: true, undo: true, play: true, stopGame: true, check: true, movePath: true, deletePaths: true,
  openGodot: true, openBlender: true, importAssets: true, importReference: true,
  buildInfo: true, build: true, stopBuild: true, installTemplates: true, openBuildFolder: true,
  ideas: true, saveIdea: true, challengeIdea: true, setIdeaStatus: true, taskIdea: true,
  bugs: true, saveBug: true, setBugStatus: true, fixBug: true, importBugs: true,
  libraryFolder: true, librarySearch: true, libraryAdd: true, libraryPublish: true, libraryOutdated: true,
  assetVersions: true, assetVersion: true, restoreAssetVersion: true, assetChat: true,
  variantsReadiness: true, listVariants: true, generateVariants: true, keepVariant: true, discardVariants: true, stopVariants: true,
  writeAsset: true, writeAssets: true, getStyle: true, saveStyle: true, modelStats: true, transformModel: true, saveLevelPlan: true,
};

export interface Bridge extends StudioApi {
  /** Interface ouverte dans un navigateur (mode web) plutôt que dans la fenêtre de l'application. */
  web: boolean;
  onEvent(listener: (event: StudioEvent) => void): () => void;
  pickDirectory(): Promise<string | null>;
  pickAssets(): Promise<string[]>;
  openCapturesFolder(): Promise<void>;
  openProjectFolder(): Promise<void>;
  /** Chemins, sur la machine du service, des fichiers glissés dans l'interface (envoyés d'abord en mode web). */
  filesForDrop(files: File[]): Promise<string[]>;
}
