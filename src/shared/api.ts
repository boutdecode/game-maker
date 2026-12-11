import type { Question } from '../core/agent/mcp';
import type { AgentEvent, PlanState } from '../core/agent/session';
import type { Effort, Mode, RoleId } from '../core/agent/roles';
import type { Quota } from '../core/agent/quota';
import type { Capture } from '../core/captures';
import type { Idea, IdeaDraft, IdeaStatus } from '../core/ideas';
import type { Brief } from '../core/brief';
import type { Asset, AssetType } from '../core/library/library';
import type { Branches, CommitDetail, HistoryLine } from '../core/project/history';
import type { GameKind, Project } from '../core/project/registry';

export type { AgentEvent, Asset, Effort, Mode, AssetType, Branches, Brief, Capture, CommitDetail, GameKind, HistoryLine, Idea, IdeaDraft, IdeaStatus, PlanState, Project, Question, Quota, RoleId };

export type ChatItem = Exclude<AgentEvent, { type: 'usage' }> | { type: 'user'; text: string } | { type: 'note'; text: string };

export interface Settings {
  libraryDir?: string;
  /** Modèle par défaut, puis par rôle : `claude-…`, ou `ollama/<nom>` pour un modèle local. */
  model: string;
  models: Partial<Record<RoleId, string>>;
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
  /** Tokens au-delà desquels la conversation est résumée (absent : COMPACT_WINDOW). */
  compactWindow?: number;
  /** Adresse d'Ollama, qui sert les modèles préfixés `ollama/`. */
  ollama?: OllamaSettings;
}

export interface OllamaSettings {
  /** Absent : DEFAULT_OLLAMA_URL. */
  url?: string;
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

export type StudioEvent =
  | { type: 'chat'; projectId: string; chat: string; role: RoleId; item: ChatItem }
  | { type: 'log'; projectId: string; text: string }
  | { type: 'activity'; activity: Activity }
  /** Consommation en direct d'une demande en cours ; `costUsd` est estimé. */
  | ({ type: 'usage'; projectId: string; chat: string } & LiveUsage)
  | { type: 'files'; projectId: string }
  /** Onglet ouvert par le service de lui-même, à afficher. */
  | { type: 'open-chat'; projectId: string; chat: string; role: RoleId };

/** Méthodes du service, appelables depuis l'interface. */
export interface StudioApi {
  status(): Promise<Status>;
  /** Quota de l'abonnement claude.ai. */
  quota(): Promise<Quota>;
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
  /** Modèles Ollama utilisables par les agents (appel d'outils), à l'adresse donnée ou réglée. */
  ollamaModels(url?: string): Promise<string[]>;
  activity(): Promise<Activity>;
  listProjects(): Promise<ProjectCard[]>;
  createProject(name: string, kind: GameKind, parent: string): Promise<Project>;
  /** Fait rédiger le AGENTS.md et le wiki du projet ouvert et rend l'onglet de la demande. */
  describeGame(brief: Brief): Promise<string>;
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
  /** `effort` remplace, pour cette demande seulement, celui des réglages. */
  send(chat: string, role: RoleId, prompt: string, effort?: Effort, mode?: Mode): Promise<void>;
  /** Le rôle oublie sa conversation dans cet onglet : la demande suivante repart de zéro. */
  newSession(chat: string, role: RoleId): Promise<void>;
  approvePlan(chat: string, plan: string): Promise<void>;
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
  /** Avec `debug`, le jeu est verbeux et ses logs sont analysés à sa fermeture. */
  play(debug?: boolean): Promise<void>;
  stopGame(): Promise<void>;
  check(): Promise<void>;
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
  /** Un niveau de la bibliothèque, lu à l'ouverture du dossier. */
  libraryFolder(dir: string, limit?: number): Promise<LibraryFolder | null>;
  librarySearch(query: string, type?: AssetType, limit?: number): Promise<LibrarySearch | null>;
  libraryAdd(id: string): Promise<string>;
  libraryPublish(path: string, folder: string): Promise<string[]>;
  libraryOutdated(): Promise<string[]>;
}

export const STUDIO_METHODS: Record<keyof StudioApi, true> = {
  status: true, quota: true, getSettings: true, saveSettings: true, ollamaModels: true, activity: true,
  listProjects: true, createProject: true, describeGame: true, importProject: true, removeProject: true,
  untrustedRepository: true, trustRepository: true, openProject: true, refresh: true, folder: true, paths: true, captures: true, history: true, commitDetail: true, branches: true, switchBranch: true, mergeBranch: true, readFile: true, writeFile: true,
  newChat: true, renameChat: true, closeChat: true, send: true, newSession: true, approvePlan: true, discardPlan: true, stop: true, undo: true, play: true, stopGame: true, check: true,
  openGodot: true, openBlender: true, importAssets: true,
  buildInfo: true, build: true, stopBuild: true, installTemplates: true, openBuildFolder: true,
  ideas: true, saveIdea: true, challengeIdea: true, setIdeaStatus: true, taskIdea: true,
  libraryFolder: true, librarySearch: true, libraryAdd: true, libraryPublish: true, libraryOutdated: true,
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
