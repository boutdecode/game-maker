import type { Question } from '../core/agent/mcp';
import type { AgentEvent, PlanState } from '../core/agent/session';
import type { RoleId } from '../core/agent/roles';
import type { Capture } from '../core/captures';
import type { Asset, AssetType } from '../core/library/library';
import type { Branches, CommitDetail, HistoryLine } from '../core/project/history';
import type { GameKind, Project } from '../core/project/registry';

export type { AgentEvent, Asset, AssetType, Branches, Capture, CommitDetail, GameKind, HistoryLine, PlanState, Project, Question, RoleId };

export type ChatItem = AgentEvent | { type: 'user'; text: string } | { type: 'note'; text: string };

export interface Settings {
  libraryDir?: string;
  model: string;
  models: Partial<Record<RoleId, string>>;
  budgetUsd: number;
  godot?: string;
  blender?: string;
  claude?: string;
  /** Le chef de projet crée une branche avant de lancer le développement. */
  branches?: boolean;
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

export interface Activity {
  /** Projet dont un agent est en train de travailler. */
  busy: string | null;
  role: RoleId | null;
  playing: boolean;
  checking: boolean;
}

export interface Workspace {
  project: Project;
  chats: Partial<Record<RoleId, ChatItem[]>>;
  costUsd: number;
  undo: string | null;
  /** Questions ou plan du chef de projet qui attendent l'utilisateur. */
  pending: PlanState | null;
}

export interface FileNode {
  /** Chemin relatif au projet, avec des « / ». */
  path: string;
  name: string;
  children?: FileNode[];
}

export type StudioEvent =
  | { type: 'chat'; projectId: string; role: RoleId; item: ChatItem }
  | { type: 'log'; projectId: string; text: string }
  | { type: 'activity'; activity: Activity }
  | { type: 'files'; projectId: string };

/** Méthodes du service, appelables depuis l'interface. */
export interface StudioApi {
  status(): Promise<Status>;
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
  activity(): Promise<Activity>;
  listProjects(): Promise<ProjectCard[]>;
  createProject(name: string, kind: GameKind, parent: string): Promise<Project>;
  importProject(dir: string, kind: GameKind): Promise<Project>;
  removeProject(id: string): Promise<void>;
  openProject(id: string): Promise<Workspace>;
  refresh(): Promise<Workspace>;
  tree(): Promise<FileNode[]>;
  captures(): Promise<Capture[]>;
  history(): Promise<HistoryLine[]>;
  commitDetail(hash: string): Promise<CommitDetail>;
  branches(): Promise<Branches>;
  switchBranch(branch: string): Promise<void>;
  mergeBranch(): Promise<void>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  send(role: RoleId, prompt: string): Promise<void>;
  approvePlan(plan: string): Promise<void>;
  discardPlan(): Promise<void>;
  stop(): Promise<void>;
  undo(): Promise<string | null>;
  play(): Promise<void>;
  stopGame(): Promise<void>;
  check(): Promise<void>;
  openGodot(): Promise<void>;
  openBlender(path: string): Promise<void>;
  importAssets(files: string[]): Promise<string[]>;
  librarySearch(query: string, type?: AssetType): Promise<Asset[] | null>;
  libraryAdd(id: string): Promise<string>;
  libraryPublish(path: string, folder: string): Promise<string[]>;
  libraryOutdated(): Promise<string[]>;
}

export const STUDIO_METHODS: Record<keyof StudioApi, true> = {
  status: true, getSettings: true, saveSettings: true, activity: true,
  listProjects: true, createProject: true, importProject: true, removeProject: true,
  openProject: true, refresh: true, tree: true, captures: true, history: true, commitDetail: true, branches: true, switchBranch: true, mergeBranch: true, readFile: true, writeFile: true,
  send: true, approvePlan: true, discardPlan: true, stop: true, undo: true, play: true, stopGame: true, check: true,
  openGodot: true, openBlender: true, importAssets: true,
  librarySearch: true, libraryAdd: true, libraryPublish: true, libraryOutdated: true,
};

export interface Bridge extends StudioApi {
  onEvent(listener: (event: StudioEvent) => void): () => void;
  pickDirectory(): Promise<string | null>;
  pickAssets(): Promise<string[]>;
  openCapturesFolder(): Promise<void>;
  pathForFile(file: File): string;
}
