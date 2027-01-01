// What the history list shows and how it is grouped: the conversations a mode filter and a title
// search leave, Tabbit's 置顶 / 最近 / 项目 grouping, and the project section's own fold state and
// actions. The drawer decides what a row does; the grouping model lives here.

import { useMemo, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { t } from "./ui-text";
import type { ConversationSummary, ProjectSummary } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";
import { conversations as conversationStore } from "./conversations";
import { requestProjectCreation } from "./project-creation";

/** Rows a project shows before its 展开更多 stepper, and how many each press adds (Tabbit's
 * 5 / +10, live CDP 2026-12-30). */
export const PROJECT_ROWS_INITIAL = 5;
const PROJECT_ROWS_STEP = 10;

/** One entry of the sidebar's 项目 group: a registered project (or a project a conversation still
 * carries after its record was removed) with the conversations that belong to it. */
export interface ProjectGroup {
  key: string;
  /** Project id; for a project only a conversation remembers it is the id that record carried. */
  id: string | null;
  /** True while the project registry still knows the project; only then can a new chat bind to it. */
  registered: boolean;
  name: string;
  path: string;
  conversations: ConversationSummary[];
}

export const PINNED_GROUP = t("置顶", "Pinned");
export const RECENT_GROUP = t("最近", "Recent");
export const PROJECTS_GROUP = t("项目", "Projects");
export const RELATED_GROUP = t("与当前页面相关对话", "Chats related to this page");
export const ALL_GROUP = t("全部对话", "All chats");

/** Last path segment, the name Tabbit gives a project only a conversation remembers. */
function lastSegment(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).at(-1) || value;
}

/** The 项目 group a conversation belongs to: its registered project when the registry still knows
 * it, otherwise whatever project the conversation itself remembers. Null means no project. */
export function projectKeyOf(conversation: ConversationSummary, index: { byId: ReadonlyMap<string, ProjectSummary>; byPath: ReadonlyMap<string, ProjectSummary> }): string | null {
  const registered = (conversation.projectId ? index.byId.get(conversation.projectId) : undefined) ??
    (conversation.projectPath ? index.byPath.get(conversation.projectPath) : undefined);
  return registered?.id ?? conversation.projectId ?? conversation.projectPath ?? conversation.projectName ?? null;
}

/** Registered projects by id and by folder, so a conversation that only remembers one of them
 * still lands in that project's group. Built per use: the maps are mutable, so they never become
 * a memo dependency. */
export function projectIndexOf(projects: ReadonlyArray<ProjectSummary> | null) {
  const byId = new Map<string, ProjectSummary>();
  const byPath = new Map<string, ProjectSummary>();
  for (const project of projects ?? []) {
    byId.set(project.id, project);
    byPath.set(project.path, project);
  }
  return { byId, byPath };
}

/** The name the group shows for a conversation's project, so search and display agree even after
 * the project was renamed in the registry. */
function projectNameOf(conversation: ConversationSummary, index: { byId: ReadonlyMap<string, ProjectSummary>; byPath: ReadonlyMap<string, ProjectSummary> }): string | null {
  const key = projectKeyOf(conversation, index);
  if (!key) return null;
  const registered = index.byId.get(key) ?? index.byPath.get(key);
  return registered?.name ?? conversation.projectName ?? lastSegment(key);
}

/** Hash-only navigation stays on the same page; query and path changes remain distinct contexts. */
function pageKey(url: string | undefined): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return "";
  }
}

export function useHistoryGroups({ variant, filter, titleQuery, conversations, projects, currentPageUrl, activeSessionFile, setProjects, setError, mountedRef, dismissedRef, messageOf }: {
  variant: "overlay" | "column";
  filter: "local" | "chat";
  titleQuery: string;
  conversations: ConversationSummary[] | null;
  projects: ProjectSummary[] | null;
  /** Active page used only by the overlay's related-conversations group. */
  currentPageUrl?: string;
  /** Session file of the conversation on screen; its project opens. */
  activeSessionFile?: string | null;
  setProjects: Dispatch<SetStateAction<ProjectSummary[] | null>>;
  setError: (message: string) => void;
  mountedRef: RefObject<boolean>;
  dismissedRef: RefObject<boolean>;
  messageOf: (reason: unknown) => string;
}) {
  /** The 项目 group folds from its heading like Tabbit's; each project row folds on its own. */
  const [projectsCollapsed, setProjectsCollapsed] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<ReadonlySet<string>>(new Set());
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(new Set());
  /** Visible conversation count per project; a project shows PROJECT_ROWS_INITIAL rows first. */
  const [projectRowCounts, setProjectRowCounts] = useState<Readonly<Record<string, number>>>({});
  const [creatingProject, setCreatingProject] = useState(false);
  /** Project whose 在 X 中新建对话 is in flight. */
  const [newChatProject, setNewChatProject] = useState<string | null>(null);

  const needle = titleQuery.trim().toLowerCase();
  const searching = needle !== "";
  /** Tabbit shows the 项目 group in the 本地 scope only; chat conversations keep their project
   * binding but never get a project section of their own. */
  const showProjects = variant === "column" && filter === "local";
  const filtered = useMemo(
    () => {
      const index = projectIndexOf(projects);
      return (conversations ?? []).filter((conversation) => (conversation.companion || conversation.mode === filter) &&
        (!needle || conversation.title.toLowerCase().includes(needle) ||
          (filter === "local" && (projectNameOf(conversation, index)?.toLowerCase().includes(needle) ?? false))));
    },
    [conversations, filter, needle, projects],
  );
  /** Tabbit's grouping: projects that hold conversations first, in the order their most recent
   * conversation appears; projects without conversations after them in the registry's order. A
   * search keeps a conversation-less project only when its name matches. */
  const projectGroups = useMemo<ProjectGroup[]>(() => {
    if (!(variant === "column" && filter === "local")) return [];
    const index = projectIndexOf(projects);
    const groups = new Map<string, ProjectGroup>();
    for (const conversation of filtered) {
      const key = projectKeyOf(conversation, index);
      if (!key) continue;
      const registered = index.byId.get(key) ?? index.byPath.get(key);
      const group = groups.get(key);
      if (group) {
        group.conversations.push(conversation);
        continue;
      }
      groups.set(key, {
        key,
        id: registered?.id ?? conversation.projectId ?? null,
        registered: Boolean(registered),
        name: projectNameOf(conversation, index) ?? lastSegment(key),
        path: registered?.path ?? conversation.projectPath ?? "",
        conversations: [conversation],
      });
    }
    for (const project of projects ?? []) {
      if (groups.has(project.id)) continue;
      if (searching && !project.name.toLowerCase().includes(needle)) continue;
      groups.set(project.id, { key: project.id, id: project.id, registered: true, name: project.name, path: project.path, conversations: [] });
    }
    return [...groups.values()];
  }, [variant, filter, filtered, projects, searching, needle]);
  const columnGroups = useMemo(() => {
    // Pinned conversations sit above the single Tabbit-style 最近 list; with the 项目 group on,
    // 最近 keeps only the conversations that belong to no project. A pinned conversation stays in
    // its project too: 置顶 is a shortcut, the project is where the conversation is categorized.
    const pinned = filtered.filter((conversation) => conversation.starred);
    const index = projectIndexOf(projects);
    const grouped = variant === "column" && filter === "local";
    const recent = filtered.filter((conversation) => !conversation.starred && !(grouped && projectKeyOf(conversation, index)));
    return [
      ...(pinned.length ? [[PINNED_GROUP, pinned] as const] : []),
      ...(recent.length ? [[RECENT_GROUP, recent] as const] : []),
    ];
  }, [variant, filter, filtered, projects]);
  const ordered = useMemo(() => [...filtered].sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred))), [filtered]);
  const currentPageKey = pageKey(currentPageUrl);
  const related = currentPageKey
    ? ordered.filter((conversation) => conversation.sourceUrls?.some((url) => pageKey(url) === currentPageKey))
    : [];
  const groups: ReadonlyArray<readonly [string, ConversationSummary[]]> = variant === "overlay"
    ? [[RELATED_GROUP, related], [ALL_GROUP, ordered]]
    : columnGroups;

  /** A project opens when the user opened it, or when it holds the conversation on screen (Tabbit
   * starts every project collapsed except that one); a search opens all of them. */
  const projectExpanded = (group: ProjectGroup): boolean => {
    if (searching) return true;
    if (collapsedProjects.has(group.key)) return false;
    return expandedProjects.has(group.key) ||
      (!!activeSessionFile && group.conversations.some((conversation) => conversation.sessionFile === activeSessionFile));
  };

  const toggleProject = (group: ProjectGroup) => {
    const expanded = projectExpanded(group);
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (expanded) next.delete(group.key);
      else next.add(group.key);
      return next;
    });
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (expanded) next.add(group.key);
      else next.delete(group.key);
      return next;
    });
  };

  const showMoreProject = (key: string) => {
    setProjectRowCounts((prev) => ({ ...prev, [key]: (prev[key] ?? PROJECT_ROWS_INITIAL) + PROJECT_ROWS_STEP }));
  };

  /** 在 X 中新建对话: a new tab whose draft is bound to the project in local mode, like the project
   * manager's 新建本地任务; the window's default project stays as the user left it. */
  const newChatInProject = async (group: ProjectGroup) => {
    if (!group.registered || !group.id || newChatProject) return;
    setNewChatProject(group.key);
    setError("");
    try {
      const tab = await window.piBrowser.tabs.create();
      conversationStore.prepareTab(tab.id, { id: group.id, name: group.name, path: group.path }, "local");
    } catch (reason) {
      if (mountedRef.current && !dismissedRef.current) setError(messageOf(reason) || t("无法在该项目中新建对话，请重试。", "A chat could not be started in this project. Try again."));
    } finally {
      if (mountedRef.current) setNewChatProject(null);
    }
  };

  /** 创建项目: the same picker → trust → register flow the project dialog and manager use. */
  const createProject = async () => {
    if (creatingProject) return;
    setCreatingProject(true);
    setError("");
    try {
      const view = await requestProjectCreation();
      if (view && mountedRef.current) {
        setProjects(view.projects);
        setProjectsCollapsed(false);
      }
    } catch {
      if (mountedRef.current && !dismissedRef.current) setError(t("无法创建项目，请重试。", "The project could not be created. Try again."));
    } finally {
      if (mountedRef.current) setCreatingProject(false);
    }
  };

  return {
    needle, searching, showProjects, filtered, projectGroups, groups,
    projectsCollapsed, setProjectsCollapsed, expandedProjects, setExpandedProjects,
    collapsedProjects, setCollapsedProjects, projectRowCounts, setProjectRowCounts,
    creatingProject, newChatProject,
    projectExpanded, toggleProject, showMoreProject, newChatInProject, createProject,
  };
}

/** Tabbit's 项目 group: every registered project as a row that opens into its own conversations,
 * above the conversations that belong to no project. */
export function ProjectsSection({ regionId, groups, projects, projectsError, searching, open, creatingProject, newChatProject, projectRowCounts, projectExpanded, onToggleOpen, onCreateProject, onRetryProjects, onToggleProject, onNewChatInProject, onShowMoreProject, renderRow }: {
  regionId: string;
  groups: readonly ProjectGroup[];
  projects: ProjectSummary[] | null;
  projectsError: string;
  searching: boolean;
  open: boolean;
  creatingProject: boolean;
  newChatProject: string | null;
  projectRowCounts: Readonly<Record<string, number>>;
  projectExpanded: (group: ProjectGroup) => boolean;
  onToggleOpen: () => void;
  onCreateProject: () => void;
  onRetryProjects: () => void;
  onToggleProject: (group: ProjectGroup) => void;
  onNewChatInProject: (group: ProjectGroup) => void;
  onShowMoreProject: (key: string) => void;
  /** One conversation row; `nested` rows leave the project name to the heading above them. */
  renderRow: (conversation: ConversationSummary, nested: boolean) => ReactNode;
}) {
  return (
    <section className="history-group history-projects" aria-label={PROJECTS_GROUP}>
      <div className="history-group-head">
        <h2 className="history-group-title">
          <button
            type="button"
            className="history-projects-heading"
            aria-expanded={open}
            aria-controls={regionId}
            disabled={searching}
            onClick={onToggleOpen}
          >
            <span>{PROJECTS_GROUP}</span>
            <PanelIcon name="right" />
          </button>
        </h2>
        <button
          type="button"
          className="history-projects-add"
          aria-label={t("创建项目", "Create project")}
          disabled={creatingProject}
          onClick={onCreateProject}
        >
          <PanelIcon name="plus" />
        </button>
      </div>
      <div className="history-projects-body" id={regionId} hidden={!open}>
        {projectsError ? (
          <div className="history-projects-error">
            <p className="history-error" role="alert">{projectsError}</p>
            <button type="button" className="chip" onClick={onRetryProjects}>{t("重试", "Try again")}</button>
          </div>
        ) : null}
        {groups.length === 0 ? (projects === null || projectsError ? null : (
          <p className="history-projects-empty" role="status">{searching ? t("未找到匹配的聊天记录", "No matching chats") : t("暂无项目", "No projects")}</p>
        )) : groups.map((group, index) => {
          const expanded = projectExpanded(group);
          const total = group.conversations.length;
          const visible = searching ? group.conversations : group.conversations.slice(0, projectRowCounts[group.key] ?? PROJECT_ROWS_INITIAL);
          const rowsId = `${regionId}-rows-${index}`;
          return (
            <section key={group.key} className="history-project-group" data-project-key={group.key}>
              <div className="history-project-row" data-expanded={expanded}>
                <button
                  type="button"
                  className="history-project-toggle"
                  aria-expanded={expanded}
                  aria-controls={expanded ? rowsId : undefined}
                  disabled={searching}
                  data-tooltip-overflow={group.path ? `${group.name}\n${group.path}` : group.name}
                  onClick={() => onToggleProject(group)}
                >
                  <PanelIcon name="right" className="history-project-chevron" />
                  <PanelIcon name="folder" className="history-project-folder" />
                  <span className="history-project-name" data-tooltip-label>{group.name}</span>
                </button>
                {group.registered ? (
                  <button
                    type="button"
                    className="history-project-new"
                    aria-label={t(`在 ${group.name} 中新建对话`, `New chat in ${group.name}`)}
                    disabled={newChatProject === group.key}
                    onClick={() => onNewChatInProject(group)}
                  >
                    <PanelIcon name="plus" />
                  </button>
                ) : null}
              </div>
              {expanded ? (
                <div className="history-project-rows" id={rowsId}>
                  {visible.length === 0 ? <p className="history-project-empty" role="status">{t("暂无任务", "No tasks")}</p> : visible.map((conversation) => renderRow(conversation, true))}
                  {total > visible.length ? (
                    <button type="button" className="history-project-more" onClick={() => onShowMoreProject(group.key)}>
                      <PanelIcon name="down" />
                      <span>{t(`展开更多（${visible.length} / ${total}）`, `Show more (${visible.length} / ${total})`)}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </section>
  );
}
