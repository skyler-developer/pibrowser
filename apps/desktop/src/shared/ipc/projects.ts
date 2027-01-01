// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

export interface ProjectRef {
  id: string;
  name: string;
  /** Canonical absolute directory path, resolved and validated by the main process. */
  path: string;
}

export interface ProjectEntry extends ProjectRef {
  /** Last time the project was opened or selected; the manager's 改动时间. */
  lastOpenedAt: string;
  /** When the project was first added; the manager's 添加时间. */
  addedAt: string;
  /** Pinned projects sit in the manager's 置顶项目 section. */
  pinned: boolean;
}

export interface ProjectSummary extends ProjectEntry {
  /** Conversations whose latest mode is local and that are bound to this project. */
  localTaskCount: number;
  /** Latest activity of a local task bound to this project, or null when it has none; the
   * manager's 默认排序 ranks by it (Tabbit: projects with recent task activity first). */
  lastTaskAt: string | null;
}

export interface ProjectsView {
  /** Default for empty drafts and new conversations; existing conversations keep their project. */
  selectedProjectId: string | null;
  /** Most recently opened first. */
  projects: ProjectSummary[];
}

export interface ProjectsApi {
  list(): Promise<ProjectsView>;
  /** Opens the native directory picker only; resolves to the canonical folder or null (cancel). */
  pickFolder(): Promise<string | null>;
  /** Registers the folder the native picker just returned for this window and selects it; any other
   * path is refused, so the renderer cannot register an arbitrary directory (ADR 0016 decision 2). */
  create(path: string): Promise<ProjectsView>;
  /** Selects a recent project for new conversations; null restores the unassociated-directory fallback. */
  select(id: string | null): Promise<ProjectsView>;
  /** Pins or unpins a project on the manager page; the recent order does not change. */
  setPinned(id: string, pinned: boolean): Promise<ProjectsView>;
  /** Hides a project from the lists. Files and conversations stay; reopening the folder revives it. */
  remove(id: string): Promise<ProjectsView>;
  /** Opens the 我的项目 manager page in a new foreground tab and resolves to its tab id — Tabbit's
   * 管理项目 link opens `/project-manager` with `target="_blank"` every time. `reuse` focuses the
   * page tab that is already open instead (the sidebar's 项目 entry). */
  openManager(reuse?: boolean): Promise<string>;
  onChanged(listener: (view: ProjectsView) => void): () => void;
  /** The manager tab asked to reload its list. */
  onReload(listener: () => void): () => void;
}
