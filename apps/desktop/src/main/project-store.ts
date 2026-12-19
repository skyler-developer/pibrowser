// Local project registry. Main owns canonical paths; the renderer only sees records and sends ids back.
// A project is a stable id pointing at a real directory, not a user-editable filesystem path.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProjectEntry, ProjectRef } from "../shared/ipc";

export const MAX_PROJECTS = 24;
/** Removed records stay only so reopening the same folder revives its id (and its task history). */
export const MAX_REMOVED_PROJECTS = 24;

/** Visible entries in recent order; removed entries are kept in the file but not listed. */
export interface ProjectsSnapshot {
  selectedProjectId: string | null;
  projects: ProjectEntry[];
}

interface StoredProject extends ProjectEntry {
  removed?: boolean;
}

interface ProjectsFile {
  selectedProjectId?: unknown;
  projects?: unknown;
}

/** The shape task.json-style reading accepts before normalization; older files lack addedAt/pinned. */
interface LoadedProject {
  id: string;
  name: string;
  path: string;
  lastOpenedAt: string;
  addedAt?: unknown;
  pinned?: unknown;
  removed?: unknown;
}

function validProject(value: unknown): value is LoadedProject {
  if (!value || typeof value !== "object") return false;
  const project = value as Record<string, unknown>;
  return typeof project.id === "string" && project.id.length > 0 && project.id.length <= 64 &&
    typeof project.name === "string" && project.name.length > 0 && project.name.length <= 256 &&
    typeof project.path === "string" && project.path.length > 0 && project.path.length <= 4096 &&
    typeof project.lastOpenedAt === "string" && project.lastOpenedAt.length > 0;
}

function normalizeProject(project: LoadedProject): StoredProject {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    lastOpenedAt: project.lastOpenedAt,
    addedAt: typeof project.addedAt === "string" && project.addedAt.length > 0 ? project.addedAt : project.lastOpenedAt,
    pinned: project.pinned === true,
    ...(project.removed === true ? { removed: true } : {}),
  };
}

function entry(project: StoredProject): ProjectEntry {
  return { id: project.id, name: project.name, path: project.path, lastOpenedAt: project.lastOpenedAt, addedAt: project.addedAt, pinned: project.pinned };
}

function ref(project: StoredProject): ProjectRef {
  return { id: project.id, name: project.name, path: project.path };
}

/** Resolves a picked folder to the canonical directory projects are registered under. */
export async function canonicalProjectDirectory(path: string): Promise<string> {
  try {
    const canonical = await realpath(path);
    if (!(await stat(canonical)).isDirectory()) throw new Error("not a directory");
    return canonical;
  } catch {
    throw new Error("项目目录不存在或不可用，请重新选择。");
  }
}

/** Canonical path with every existing ancestor's symlinks resolved; a missing tail stays lexical. */
async function canonicalPath(path: string): Promise<string> {
  const resolved = resolve(path);
  try {
    return await realpath(resolved);
  } catch {
    const parent = dirname(resolved);
    if (parent === resolved) return resolved;
    return join(await canonicalPath(parent), basename(resolved));
  }
}

/** The canonical target when it is inside the configured delivery root or a registered project
 * root, else null. Symlinks are resolved first, so a link inside a project cannot reveal outside. */
export async function allowedRevealPath(target: string, roots: readonly string[]): Promise<string | null> {
  const canonicalTarget = await canonicalPath(target);
  for (const root of roots) {
    const rel = relative(await canonicalPath(root), canonicalTarget);
    if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) return canonicalTarget;
  }
  return null;
}

export class ProjectStore {
  private projects: StoredProject[] = [];
  private selectedProjectId: string | null = null;
  private mutation: Promise<void> = Promise.resolve();
  private readonly userData: string;

  constructor(userData: string) {
    this.userData = userData;
    this.load();
  }

  private get file(): string {
    return join(this.userData, "projects.json");
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    let parsed: ProjectsFile;
    try {
      const value: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      // A truncated, hand-edited or foreign-shaped registry must not take the shell down at startup:
      // keep the unreadable file beside the registry and start from an empty list, like history.json.
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("projects.json is not an object");
      parsed = value as ProjectsFile;
    } catch {
      try { renameSync(this.file, `${this.file}.corrupt`); } catch { /* unreadable file stays; it is skipped on the next launch too */ }
      return;
    }
    const seenIds = new Set<string>();
    const seenPaths = new Set<string>();
    const loaded = (Array.isArray(parsed.projects) ? parsed.projects : [])
      .filter(validProject)
      .map(normalizeProject)
      .filter((project) => {
        if (seenIds.has(project.id) || seenPaths.has(project.path)) return false;
        seenIds.add(project.id);
        seenPaths.add(project.path);
        return true;
      });
    this.projects = [
      ...loaded.filter((project) => !project.removed).slice(0, MAX_PROJECTS),
      ...loaded.filter((project) => project.removed).slice(0, MAX_REMOVED_PROJECTS),
    ];
    this.selectedProjectId = typeof parsed.selectedProjectId === "string" && this.visible().some((project) => project.id === parsed.selectedProjectId)
      ? parsed.selectedProjectId
      : null;
  }

  private save(): void {
    mkdirSync(this.userData, { recursive: true });
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify({ selectedProjectId: this.selectedProjectId, projects: this.projects } satisfies ProjectsFile, null, 2));
    renameSync(temporary, this.file);
  }

  /** Visible entries keep the saved order; removed records are parked behind them and bounded. */
  private trim(): void {
    this.projects = [
      ...this.projects.filter((project) => !project.removed).slice(0, MAX_PROJECTS),
      ...this.projects.filter((project) => project.removed).slice(0, MAX_REMOVED_PROJECTS),
    ];
  }

  private visible(): StoredProject[] {
    return this.projects.filter((project) => !project.removed);
  }

  view(): ProjectsSnapshot {
    return { selectedProjectId: this.selectedProjectId, projects: this.visible().map(entry) };
  }

  /** Canonical directories allowed by the file-reveal IPC. */
  directories(): string[] {
    return this.visible().map((project) => project.path);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutation.then(operation, operation);
    this.mutation = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Registers and selects a native-picker result. Reopening the same realpath preserves its id,
   * its addedAt and its pin, and revives a removed record whose folder is picked again. */
  open(path: string): Promise<ProjectsSnapshot> {
    return this.serialize(async () => {
      const canonical = await canonicalProjectDirectory(path);
      const now = new Date().toISOString();
      const existing = this.projects.find((project) => project.path === canonical);
      const project: StoredProject = existing
        ? { id: existing.id, name: basename(canonical) || canonical, path: canonical, lastOpenedAt: now, addedAt: existing.addedAt, pinned: existing.pinned }
        : { id: randomUUID(), name: basename(canonical) || canonical, path: canonical, lastOpenedAt: now, addedAt: now, pinned: false };
      this.projects = [project, ...this.projects.filter((candidate) => candidate.id !== project.id)];
      this.trim();
      this.selectedProjectId = project.id;
      this.save();
      return this.view();
    });
  }

  /** Selects a recent project without changing any existing conversation. */
  select(id: string | null): Promise<ProjectsSnapshot> {
    return this.serialize(async () => {
      if (id === null) {
        this.selectedProjectId = null;
        this.save();
        return this.view();
      }
      const existing = this.visible().find((project) => project.id === id);
      if (!existing) throw new Error("项目已不在列表中，请重新选择。");
      const canonical = await canonicalProjectDirectory(existing.path);
      const project: StoredProject = { ...existing, path: canonical, name: basename(canonical) || canonical, lastOpenedAt: new Date().toISOString() };
      this.projects = [project, ...this.projects.filter((candidate) => candidate.id !== id)];
      this.selectedProjectId = id;
      this.save();
      return this.view();
    });
  }

  /** Pins or unpins a project without touching the recent order. */
  setPinned(id: string, pinned: boolean): Promise<ProjectsSnapshot> {
    return this.serialize(async () => {
      if (!this.visible().some((project) => project.id === id)) throw new Error("项目已不在列表中，请重新选择。");
      this.projects = this.projects.map((project) => project.id === id ? { ...project, pinned } : project);
      this.save();
      return this.view();
    });
  }

  /** Hides a project from the lists; its folder and conversations stay on disk. */
  remove(id: string): Promise<ProjectsSnapshot> {
    return this.serialize(async () => {
      if (!this.visible().some((project) => project.id === id)) throw new Error("项目已不在列表中，请重新选择。");
      this.projects = this.projects.map((project) => project.id === id ? { ...project, removed: true } : project);
      if (this.selectedProjectId === id) this.selectedProjectId = null;
      this.trim();
      this.save();
      return this.view();
    });
  }

  /** Resolves a project referenced by retained task history. A record evicted by the recent cap is
   * re-registered; a project the user removed stays hidden (continuing its history works, but only
   * picking the folder again revives it in the lists, as the removal dialog states). */
  restore(project: ProjectRef): Promise<ProjectRef> {
    return this.serialize(async () => {
      const canonical = await canonicalProjectDirectory(project.path);
      const existing = this.projects.find((candidate) => candidate.id === project.id);
      if (existing?.removed) return { id: existing.id, name: existing.name, path: canonical };
      const now = new Date().toISOString();
      const entry: StoredProject = {
        id: project.id,
        name: existing?.name ?? project.name,
        path: canonical,
        lastOpenedAt: now,
        addedAt: existing?.addedAt ?? now,
        pinned: existing?.pinned ?? false,
      };
      this.projects = [entry, ...this.projects.filter((candidate) => candidate.id !== entry.id)];
      this.trim();
      this.save();
      return ref(entry);
    });
  }

  /** Resolves an untrusted renderer id at prompt time without changing the default or recent order.
   * Queued with the mutations so a pending remove() is seen before the id is accepted. */
  async resolve(id: string | null): Promise<ProjectRef | null> {
    if (id === null) return null;
    return this.serialize(async () => {
      const project = this.visible().find((candidate) => candidate.id === id);
      if (!project) throw new Error("项目已不在列表中，请重新选择。");
      const canonical = await canonicalProjectDirectory(project.path);
      return { id: project.id, name: project.name, path: canonical };
    });
  }
}
