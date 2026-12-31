import { t } from "./ui-text";
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PointerEvent as ReactPointerEvent } from "react";
import { HISTORY_COLUMN_WIDTH } from "../../shared/history-column";
import { CONVERSATION_TITLE_MAX, DEFAULT_AGENT_MODE, type AgentMode, type ConversationDetail, type ConversationSummary, type ProjectSummary, type TaskOutcome } from "../../shared/ipc";
import productLogo from "./assets/product-logo.png";
import { PanelIcon } from "./PanelIcon";
import { conversations as conversationStore } from "./conversations";
import { requestProjectCreation } from "./project-creation";
import { renderReplayHtml } from "./replay-export";

const OUTCOME: Record<TaskOutcome, string> = {
  done: t("完成", "Done"),
  "done-warnings": t("完成但有警告", "Done with warnings"),
  "needs-handoff": t("需要接管", "Needs handoff"),
  "needs-review": t("结果待核对", "Result unverified"),
  cancelled: t("已暂停生成", "Paused"),
  failed: t("失败", "Failed"),
};

/** Rows a project shows before its 展开更多 stepper, and how many each press adds (Tabbit's
 * 5 / +10, live CDP 2026-12-30). */
const PROJECT_ROWS_INITIAL = 5;
const PROJECT_ROWS_STEP = 10;

/** One entry of the sidebar's 项目 group: a registered project (or a project a conversation still
 * carries after its record was removed) with the conversations that belong to it. */
interface ProjectGroup {
  key: string;
  /** Project id; for a project only a conversation remembers it is the id that record carried. */
  id: string | null;
  /** True while the project registry still knows the project; only then can a new chat bind to it. */
  registered: boolean;
  name: string;
  path: string;
  conversations: ConversationSummary[];
}

/** Last path segment, the name Tabbit gives a project only a conversation remembers. */
function lastSegment(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).at(-1) || value;
}

/** The 项目 group a conversation belongs to: its registered project when the registry still knows
 * it, otherwise whatever project the conversation itself remembers. Null means no project. */
function projectKeyOf(conversation: ConversationSummary, index: { byId: ReadonlyMap<string, ProjectSummary>; byPath: ReadonlyMap<string, ProjectSummary> }): string | null {
  const registered = (conversation.projectId ? index.byId.get(conversation.projectId) : undefined) ??
    (conversation.projectPath ? index.byPath.get(conversation.projectPath) : undefined);
  return registered?.id ?? conversation.projectId ?? conversation.projectPath ?? conversation.projectName ?? null;
}

/** Registered projects by id and by folder, so a conversation that only remembers one of them
 * still lands in that project's group. Built per use: the maps are mutable, so they never become
 * a memo dependency. */
function projectIndexOf(projects: ReadonlyArray<ProjectSummary> | null) {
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

const FILTERS: ReadonlyArray<{ value: AgentMode; label: string }> = [
  { value: "local", label: t("本地", "Local") },
  { value: "chat", label: t("对话", "Chat") },
];

const MODE_LABEL: Record<AgentMode, string> = {
  chat: t("对话", "Chat"),
  local: t("本地", "Local"),
};

const PINNED_GROUP = t("置顶", "Pinned");
const RECENT_GROUP = t("最近", "Recent");
const PROJECTS_GROUP = t("项目", "Projects");

/** The row's mode line: the current mode's label, or the whole trajectory when the conversation
 * switched modes mid-way (ADR 0020 决策 2 修订), e.g. 本地（对话 → 本地）. */
function modeText(conversation: Pick<ConversationSummary, "mode" | "modes">): string {
  const trajectory = conversation.modes?.map((mode) => MODE_LABEL[mode]);
  if (!trajectory || trajectory.length <= 1) return MODE_LABEL[conversation.mode];
  return t(
    `${MODE_LABEL[conversation.mode]}（${trajectory.join(" → ")}）`,
    `${MODE_LABEL[conversation.mode]} (${trajectory.join(" -> ")})`,
  );
}

const DAY_MS = 86_400_000;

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

function formatTime(iso: string, now: number): string {
  const time = new Date(iso).getTime();
  const elapsed = Math.max(0, now - time);
  if (elapsed < 60_000) return t("刚刚", "Just now");
  if (elapsed < 3_600_000) return t(`${Math.floor(elapsed / 60_000)} 分钟前`, `${Math.floor(elapsed / 60_000)} min ago`);
  if (elapsed < DAY_MS) return t(`${Math.floor(elapsed / 3_600_000)} 小时前`, `${Math.floor(elapsed / 3_600_000)} h ago`);
  if (elapsed < 2 * DAY_MS) return t("昨天", "Yesterday");
  if (elapsed < 7 * DAY_MS) return t(`${Math.floor(elapsed / DAY_MS)} 天前`, `${Math.floor(elapsed / DAY_MS)} d ago`);
  const date = new Date(time);
  return date.getFullYear() === new Date(now).getFullYear()
    ? t(`${date.getMonth() + 1} 月 ${date.getDate()} 日`, `${date.getMonth() + 1}/${date.getDate()}`)
    : t(`${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`, `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`);
}

function outcomeLabel(outcome?: TaskOutcome): string {
  return outcome ? OUTCOME[outcome] : t("未完成", "Unfinished");
}

/** Task history, shaped like Tabbit's: top-level 对话/项目 navigation, a 对话/本地 mode filter,
 * title search and rows of "标题 + 相对时间" plus per-row actions (pin / rename / fork / delete); rename
 * opens Tabbit's 重命名会话 dialog. The sidebar
 * overlay separates current-page conversations from all conversations; the new-tab column keeps
 * pinned chats above its 最近 group. `overlay` is modal; `column` stays nonmodal. */
export function HistoryDrawer({ variant, currentPageUrl, closing, width, onResize, live, onSwitchLive, onClose, onOpenConversation, onDeleted, onRenamed, actions, navigation, activeDestination, onHome, activeSessionFile }: {
  variant: "overlay" | "column";
  /** Active page used only by the overlay's related-conversations group. */
  currentPageUrl?: string;
  /** True only for the visual exit copy; the parent has already restored the underlying UI. */
  closing: boolean;
  /** Current column width in CSS pixels; the parent owns and persists it. */
  width: number;
  onResize: (width: number) => void;
  /** Conversations still running in memory (ADR 0020); they are switched to, not resumed. */
  live: ReadonlyArray<{ id: string; title: string; active: boolean; mode: AgentMode }>;
  onSwitchLive: (id: string) => void;
  onClose: () => void;
  onOpenConversation: (conversation: ConversationDetail) => void;
  /** Notified with the session file of a deleted conversation so open views drop it. */
  onDeleted: (sessionFile: string) => void;
  /** Notified when a title was set, so conversations still in memory show the new name. */
  onRenamed: (conversation: ConversationSummary, title: string) => void;
  /** The conversation's own actions, shown in the column's header instead of a page header. */
  actions?: ReactNode;
  /** Additional destinations in the full-page workbench. */
  navigation?: ReactNode;
  activeDestination?: boolean;
  onHome?: () => void;
  /** Session file of the conversation on screen; the 项目 group opens the project that holds it. */
  activeSessionFile?: string | null;
}) {
  const confirmTitleId = useId();
  const searchFieldId = useId();
  const resultsId = useId();
  const projectsRegionId = useId();
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  // The filter opens on the profile's default mode, so a fresh install sees its own conversations.
  const [filter, setFilter] = useState<AgentMode>(DEFAULT_AGENT_MODE);
  const [titleQuery, setTitleQuery] = useState("");
  // Tabbit's sidebar keeps search behind a trigger button that swaps in the field in place and
  // closes it on the first Esc; the Tabbit history popover has no search field, so the overlay
  // keeps its own field always visible.
  const [searchOpen, setSearchOpen] = useState(variant === "overlay");
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retrySeq, setRetrySeq] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  /** The conversation whose deletion is awaiting confirmation; its row keeps the actions visible. */
  const [confirmDelete, setConfirmDelete] = useState<ConversationSummary | null>(null);
  /** The panel the delete confirmation is mounted on, the same box the rename dialog uses: a modal
   * within the panel, never the viewport, which the native page view partly covers. */
  const [confirmLayer, setConfirmLayer] = useState<Element | null>(null);
  // Overlay only: Tabbit's popover sections fold from their headers; column headers stay static.
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());
  /** Registered projects for the column's 项目 group (Tabbit's 本地 history); null until read. */
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [projectsError, setProjectsError] = useState("");
  const [projectsSeq, setProjectsSeq] = useState(0);
  /** The 项目 group folds from its heading like Tabbit's; each project row folds on its own. */
  const [projectsCollapsed, setProjectsCollapsed] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<ReadonlySet<string>>(new Set());
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(new Set());
  /** Visible conversation count per project; a project shows PROJECT_ROWS_INITIAL rows first. */
  const [projectRowCounts, setProjectRowCounts] = useState<Readonly<Record<string, number>>>({});
  const [creatingProject, setCreatingProject] = useState(false);
  /** Project whose 在 X 中新建对话 is in flight. */
  const [newChatProject, setNewChatProject] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** Delete failure surfaced inside the confirm dialog; the list-level error row sits under the
   * dialog's overlay, so the reason must live in the dialog itself (B-068). */
  const [deleteError, setDeleteError] = useState("");
  const [forkingId, setForkingId] = useState<string | null>(null);
  /** The conversation being renamed in the dialog, with the field's current text. */
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameDialogRef = useRef<HTMLFormElement>(null);
  const renameTitleId = useId();
  /** The panel the rename dialog is mounted in: a modal within the panel box, never the viewport. */
  const [renameLayer, setRenameLayer] = useState<Element | null>(null);
  /** Set while an IME composition is active in the field, so the Enter that confirms a candidate
   * does not submit the form. */
  const renameComposing = useRef(false);
  /** The row whose more button regains focus once the rename dialog has closed. */
  const renameFocus = useRef<string | null>(null);
  /** Row action menu: anchored inside the drawer so it never scrolls or clips with the row. */
  const [rowMenu, setRowMenu] = useState<{ id: string; top: number; left: number; focusFirst: boolean } | null>(null);
  /** The 「…」 button the open menu came from, so focus goes back to that copy of the row. */
  const rowMenuTrigger = useRef<HTMLButtonElement | null>(null);
  const deleteLock = useRef(false);
  const forkLock = useRef(false);
  const exportLock = useRef(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  /** Conversation whose more button should regain focus after a keyboard pin/unpin moves its row. */
  const pinFocus = useRef<string | null>(null);
  const mounted = useRef(false);
  const dismissed = useRef(false);
  const openingLock = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const columnResize = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const stepWidth = (next: number) => onResize(Math.max(HISTORY_COLUMN_WIDTH.min, Math.min(HISTORY_COLUMN_WIDTH.max, next)));

  /** A row's 「…」 button: the copy the action came from while it is still mounted (a pinned
   * conversation has one row in 置顶 and one in its project), else the first row with that id. */
  const moreButtonFor = (id: string): HTMLButtonElement | null => {
    const trigger = rowMenuTrigger.current;
    if (trigger?.isConnected && trigger.dataset.moreFor === id) return trigger;
    return dialogRef.current?.querySelector<HTMLButtonElement>(`[data-more-for="${CSS.escape(id)}"]`) ?? null;
  };

  // Edge drag: track the pointer until release; the width follows the pointer's horizontal travel.
  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || columnResize.current) return;
    columnResize.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = columnResize.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    stepWidth(drag.startWidth + event.clientX - drag.startX);
  };
  const onResizePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (columnResize.current?.pointerId !== event.pointerId) return;
    columnResize.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === "ArrowLeft") stepWidth(width - step);
    else if (event.key === "ArrowRight") stepWidth(width + step);
    else if (event.key === "Home") stepWidth(HISTORY_COLUMN_WIDTH.min);
    else if (event.key === "End") stepWidth(HISTORY_COLUMN_WIDTH.max);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  useEffect(() => {
    mounted.current = true;
    dismissed.current = false;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (closing) return;
    // Reopening during exit reuses this component, including its dismiss guard.
    dismissed.current = false;
  }, [closing, variant]);

  // Focus hand-off across the form swap: into the field on open, back to the trigger on close.
  // The overlay has no header (Tabbit's popover is headless), so its initial focus is the search field.
  useEffect(() => {
    if (closing) return;
    (variant === "column" ? (searchOpen ? searchRef.current : searchTriggerRef.current) : searchRef.current)?.focus({ preventScroll: true });
  }, [closing, variant, searchOpen]);

  /** Opens the in-place search form; the field mounts after this render and takes focus below. */
  const openSearch = () => setSearchOpen(true);

  /** Closes the search form the Tabbit way: the query resets and the list shows unfiltered. */
  const closeSearch = () => {
    setSearchOpen(false);
    setTitleQuery("");
  };

  // Relative times stay honest while the drawer remains open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void window.piBrowser.history.list().then(
      (items) => {
        if (cancelled || dismissed.current) return;
        setConversations(items);
        setLoading(false);
      },
      () => {
        if (cancelled || dismissed.current) return;
        setError(t("加载历史会话失败。请点击刷新重试。", "Chats could not be loaded. Click refresh to try again."));
        setLoading(false);
      },
    );
    return () => { cancelled = true; };
  }, [retrySeq]);

  useEffect(() => window.piBrowser.history.onCompanionTask(() => {
    setRetrySeq((seq) => seq + 1);
  }), []);

  // The 项目 group lists every registered project, so the column reads the registry itself and
  // follows later changes (a project added from the dialog or the manager shows up here too).
  useEffect(() => {
    if (variant !== "column") return;
    let cancelled = false;
    let changed = false;
    const off = window.piBrowser.projects.onChanged((view) => {
      changed = true;
      if (!cancelled) {
        setProjects(view.projects);
        setProjectsError("");
      }
    });
    void window.piBrowser.projects.list().then((view) => {
      if (!cancelled && !changed) {
        setProjects(view.projects);
        setProjectsError("");
      }
    }, () => {
      if (!cancelled) setProjectsError(t("项目列表读取失败，请重试。", "The project list could not be read. Try again."));
    });
    return () => { cancelled = true; off(); };
  }, [variant, projectsSeq]);

  // The confirm dialog is modal within the drawer: focus starts on the safe option (UI 规范 §4).
  useEffect(() => {
    if (confirmDelete) confirmCancelRef.current?.focus({ preventScroll: true });
  }, [confirmDelete]);

  // The dialog opens on its field with the caret after the current title; Tabbit does not select it.
  const renamingId = renaming?.id;
  useLayoutEffect(() => {
    if (!renamingId) return;
    const input = renameInputRef.current;
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [renamingId]);

  // Every way the dialog closes hands focus back to the row's more button, or to the list when the
  // new title no longer matches the search.
  useEffect(() => {
    if (renaming) return;
    const id = renameFocus.current;
    if (!id) return;
    renameFocus.current = null;
    (moreButtonFor(id) ?? bodyRef.current)?.focus({ preventScroll: true });
  }, [renaming]);

  // Pinning moves a row between the 置顶 and 最近 groups; when the action came from the keyboard,
  // hand focus to the moved row's more button instead of letting it fall to the page body.
  useEffect(() => {
    const id = pinFocus.current;
    if (!id) return;
    // Pinning moves the row: focus follows it to the group it lands in (置顶 sits above the project
    // groups, and unpinning leaves the project copy as the only one), not to the copy it left.
    const button = dialogRef.current?.querySelector<HTMLButtonElement>(`[data-more-for="${CSS.escape(id)}"]`);
    pinFocus.current = null;
    // A row that is no longer on screen (filtered out, deleted) hands focus to the list, never to
    // the page body, and the pending id is dropped so a later render cannot steal focus.
    (button && !button.disabled ? button : bodyRef.current)?.focus({ preventScroll: true });
  }, [conversations, expandedProjects, collapsedProjects]);

  // Focus the row menu container for pointer opens (no row highlighted until hovered), or its first
  // item for keyboard opens so Enter/arrow keys continue working immediately.
  useLayoutEffect(() => {
    if (!rowMenu) return;
    const menu = rowMenuRef.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])');
    (rowMenu.focusFirst && first ? first : menu).focus({ preventScroll: true });
  }, [rowMenu]);

  // Menu dismissal outside its trigger, and whenever the list moves under the anchored panel.
  useEffect(() => {
    if (!rowMenu) return;
    const body = bodyRef.current;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (rowMenuRef.current?.contains(target) || target.closest(`[data-more-for="${CSS.escape(rowMenu.id)}"]`)) return;
      setRowMenu(null);
    };
    const closeOnMove = () => setRowMenu(null);
    window.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("resize", closeOnMove);
    body?.addEventListener("scroll", closeOnMove, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("resize", closeOnMove);
      body?.removeEventListener("scroll", closeOnMove);
    };
  }, [rowMenu]);

  const close = () => {
    if (dismissed.current) return;
    dismissed.current = true;
    onClose();
    // The parent restores the trigger or focuses the new conversation composer.
  };

  const refresh = () => {
    if (loading || openingLock.current) return;
    setError("");
    setLoading(true);
    setRetrySeq((seq) => seq + 1);
  };

  const open = async (id: string) => {
    if (openingLock.current || loading || dismissed.current) return;
    openingLock.current = true;
    setOpeningId(id);
    setError("");
    try {
      const detail = await window.piBrowser.history.get(id);
      if (!mounted.current || dismissed.current) return;
      if (detail) {
        dismissed.current = true;
        onOpenConversation(detail);
      } else setError(t("该会话已不在历史记录中，请刷新列表后选择其他会话。", "This chat is no longer in history. Refresh the list and choose another chat."));
    } catch {
      if (mounted.current && !dismissed.current) setError(t("读取会话失败，请再次选择该会话，或刷新列表。", "The chat could not be read. Select it again or refresh the list."));
    } finally {
      openingLock.current = false;
      if (mounted.current && !dismissed.current) setOpeningId(null);
    }
  };

  /** Pins or unpins in place: the list updates optimistically and reverts on a failed save.
   * Persisted task metadata still calls the flag `starred`; the UI presents it as 置顶. */
  const togglePin = (conversation: ConversationSummary) => {
    const next = !conversation.starred;
    setConversations((items) => items?.map((item) => item.id === conversation.id ? { ...item, starred: next } : item) ?? items);
    // Unpinning a project conversation moves it back into its project; open that project so the
    // row stays on screen and keeps keyboard focus.
    const key = !next && showProjects ? projectKeyOf(conversation, projectIndexOf(projects)) : null;
    if (key) {
      // The row can sit past the project's first rows: show enough of them to keep it in view.
      const index = projectIndexOf(projects);
      const position = (conversations ?? [])
        .filter((item) => (item.companion || item.mode === filter) && projectKeyOf(item, index) === key)
        .findIndex((item) => item.id === conversation.id);
      setExpandedProjects((prev) => new Set(prev).add(key));
      setCollapsedProjects((prev) => {
        const remaining = new Set(prev);
        remaining.delete(key);
        return remaining;
      });
      if (position >= 0) setProjectRowCounts((prev) => ({ ...prev, [key]: Math.max(prev[key] ?? PROJECT_ROWS_INITIAL, position + 1) }));
    }
    void window.piBrowser.history.setStarred(conversation.id, next).catch(() => {
      if (!mounted.current || dismissed.current) return;
      setConversations((items) => items?.map((item) => item.id === conversation.id ? { ...item, starred: !next } : item) ?? items);
      setError(t("置顶状态保存失败，请重试。", "The pin could not be saved. Try again."));
    });
  };

  /** Forks a whole conversation; the fork opens as a new conversation, like `open`. */
  const fork = async (conversation: ConversationSummary) => {
    if (forkLock.current || openingLock.current || loading || dismissed.current) return;
    if (!conversation.sessionFile) {
      // No file-backed session to fork: the reason surfaces on click instead of a bare disabled button.
      setError(t("该会话未保存到会话文件，无法分叉。", "This chat is not saved to a chat file, so it cannot be forked."));
      return;
    }
    forkLock.current = true;
    setForkingId(conversation.id);
    setError("");
    try {
      const forked = await window.piBrowser.history.fork(conversation.sessionFile);
      if (!mounted.current || dismissed.current) return;
      if (forked) {
        dismissed.current = true;
        onOpenConversation(forked);
      } else setError(t("分叉失败：找不到该会话的记录，请刷新列表后重试。", "Fork failed: the chat's record was not found. Refresh the list and try again."));
    } catch (error) {
      if (mounted.current && !dismissed.current) setError(messageOf(error) || t("分叉会话失败，请重试。", "The chat could not be forked. Try again."));
    } finally {
      forkLock.current = false;
      if (mounted.current && !dismissed.current) setForkingId(null);
    }
  };

  /** Exports one conversation as a self-contained HTML replay (PRD §10 第 78 项): the history's
   * record is rendered here and saved where the user chooses; once the save dialog is gone, focus
   * returns to the row's trigger, whether or not a file was written. A second click while one export
   * is running is ignored, as with fork. */
  const exportReplay = async (conversation: ConversationSummary) => {
    if (exportLock.current || dismissed.current) return;
    exportLock.current = true;
    setError("");
    try {
      const detail = await window.piBrowser.history.get(conversation.id);
      if (!detail) throw new Error(t("找不到该会话的记录，请刷新列表后重试。", "The chat's record was not found. Refresh the list and try again."));
      const { name, html } = renderReplayHtml(detail);
      await window.piBrowser.shell.saveReplay(name, html);
    } catch (error) {
      if (mounted.current && !dismissed.current) setError(messageOf(error) || t("导出回放失败，请重试。", "The replay could not be exported. Try again."));
    } finally {
      exportLock.current = false;
      if (mounted.current && !dismissed.current) moreButtonFor(conversation.id)?.focus({ preventScroll: true });
    }
  };

  /** Opens the rename dialog on one row with the field holding the current title. The layer mounts
   * on the sidebar root, the box that holds the panel and, on the new tab, the history column. */
  const openRename = (conversation: ConversationSummary, trigger: HTMLElement) => {
    setError("");
    setRenameLayer(trigger.closest(".sidebar") ?? trigger.closest(".agent-panel"));
    setRenaming({ id: conversation.id, value: conversation.title.slice(0, CONVERSATION_TITLE_MAX) });
  };

  /** Closes the rename dialog without saving; focus follows to the row once the dialog is gone. */
  const closeRename = () => {
    if (renaming) renameFocus.current = renaming.id;
    setRenaming(null);
    setRenameLayer(null);
  };

  /** Saves the dialog's title: the list updates optimistically and reverts on a failed save. Like
   * Tabbit, a real rename moves the row to the top of its group; an unchanged title only closes. */
  const submitRename = () => {
    const edit = renaming;
    if (!edit) return;
    renameFocus.current = edit.id;
    setRenaming(null);
    setRenameLayer(null);
    const conversation = conversations?.find((item) => item.id === edit.id);
    const title = edit.value.trim();
    if (!conversation || !title || title === conversation.title) return;
    setError("");
    const titled = (items: ConversationSummary[] | null, next: string) => items?.map((item) => item.id === edit.id ? { ...item, title: next } : item) ?? items;
    // The row goes to the front of the pinned or the recent rows, whichever it belongs to.
    const moved = (items: ConversationSummary[] | null) => {
      if (!items) return items;
      const row = items.find((item) => item.id === edit.id);
      if (!row) return items;
      const rest = items.filter((item) => item !== row);
      const groupStart = row.starred ? 0 : Math.max(rest.findIndex((item) => !item.starred), 0);
      rest.splice(groupStart, 0, { ...row, title });
      return rest;
    };
    setConversations(moved);
    onRenamed(conversation, title);
    void window.piBrowser.history.rename(edit.id, title).catch((error: unknown) => {
      if (!mounted.current || dismissed.current) return;
      setConversations((items) => titled(items, conversation.title));
      onRenamed(conversation, conversation.title);
      setError(messageOf(error) || t("名称保存失败，请重试。", "The name could not be saved. Try again."));
    });
  };

  /** Keeps keyboard focus inside the rename dialog (Tabbit cycles field → 取消 → 保存 → close)
   * and lets Esc close it; the drawer's own Esc and Tab handling stays one level up. */
  const onRenameDialogKeyDown = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeRename();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(renameDialogRef.current?.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled)") ?? []).filter((element) => element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    event.preventDefault();
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey) (index <= 0 ? last : focusable[index - 1])?.focus();
    else (index < 0 || index === focusable.length - 1 ? first : focusable[index + 1])?.focus();
  };

  const closeRowMenu = (restoreFocus = false) => {
    const id = rowMenu?.id;
    setRowMenu(null);
    if (!restoreFocus || !id) return;
    moreButtonFor(id)?.focus({ preventScroll: true });
  };

  /** Anchors the menu to the row's 24px trigger, clamped inside the drawer so it never clips. */
  const openRowMenu = (conversation: ConversationSummary, trigger: HTMLButtonElement, keyboard: boolean) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    rowMenuTrigger.current = trigger;
    const dialogRect = dialog.getBoundingClientRect();
    const rect = trigger.getBoundingClientRect();
    const MENU_WIDTH = 120;
    // 8px padding + five 32px rows + five 2px gaps + the 4.5px separator box (2px margins + .5px hairline).
    const MENU_HEIGHT = 183;
    const left = Math.min(Math.max(4, rect.left - dialogRect.left), Math.max(4, dialogRect.width - MENU_WIDTH - 4));
    const below = rect.bottom - dialogRect.top + 4;
    const above = rect.top - dialogRect.top - 4 - MENU_HEIGHT;
    const top = below + MENU_HEIGHT <= dialogRect.height - 4 ? below : Math.max(4, above);
    setRowMenu({ id: conversation.id, top, left, focusFirst: keyboard });
  };

  const onRowMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      closeRowMenu(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(rowMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])') ?? [])
      .filter((element) => element.getClientRects().length > 0);
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (current < 0 ? 0 : (current + 1) % items.length)
      : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
    items[index]?.focus({ preventScroll: true });
  };

  const cancelDelete = () => {
    setConfirmDelete(null);
    setConfirmLayer(null);
    // The trigger row stays mounted, so focus can go straight back to where the confirm came from.
    deleteTriggerRef.current?.focus({ preventScroll: true });
  };

  const performDelete = async () => {
    const target = confirmDelete;
    if (!target || deleteLock.current) return;
    deleteLock.current = true;
    setDeleting(true);
    setError("");
    setDeleteError("");
    try {
      const removed = await window.piBrowser.history.delete(target.id);
      if (!mounted.current || dismissed.current) return;
      if (removed === null) {
        setConversations((items) => items?.filter((item) => item.id !== target.id) ?? items);
        setError(t("该会话已不在历史记录中。", "This chat is no longer in history."));
      } else {
        if (removed.sessionFile) onDeleted(removed.sessionFile);
        setConversations((items) => items?.filter((item) => item.id !== target.id) ?? items);
      }
      setConfirmDelete(null);
      setConfirmLayer(null);
      // The confirming row is gone with the conversation; land focus on the list, not the page body.
      bodyRef.current?.focus({ preventScroll: true });
    } catch (error) {
      const message = messageOf(error) || t("删除会话失败，请重试。", "The chat could not be deleted. Try again.");
      if (mounted.current && !dismissed.current) {
        setError(message);
        setDeleteError(message);
      }
    } finally {
      deleteLock.current = false;
      if (mounted.current) setDeleting(false);
    }
  };

  /** Removes the ipcRenderer wrapper so users see the handler's own Chinese message. */
  function messageOf(reason: unknown): string {
    const message = reason instanceof Error ? reason.message : String(reason);
    return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").slice(0, 300);
  }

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
  const RELATED_GROUP = t("与当前页面相关对话", "Chats related to this page");
  const ALL_GROUP = t("全部对话", "All chats");
  const ordered = useMemo(() => [...filtered].sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred))), [filtered]);
  const currentPageKey = pageKey(currentPageUrl);
  const related = currentPageKey
    ? ordered.filter((conversation) => conversation.sourceUrls?.some((url) => pageKey(url) === currentPageKey))
    : [];
  const groups: ReadonlyArray<readonly [string, ConversationSummary[]]> = variant === "overlay"
    ? [[RELATED_GROUP, related], [ALL_GROUP, ordered]]
    : columnGroups;

  const hasConversations = (conversations?.length ?? 0) > 0;
  const hasProjects = (projects?.length ?? 0) > 0;
  const LIVE_GROUP = t("进行中", "In progress");
  const toggleGroup = (label: string) =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  /** Section header: a fold toggle in the overlay, plain text in the column. */
  const groupHeader = (label: string, icon?: "page" | "chat") =>
    variant === "overlay" ? (
      <button type="button" className="history-group-toggle" aria-expanded={!collapsedGroups.has(label)} onClick={() => toggleGroup(label)}>
        <span className="history-group-label">{icon ? <PanelIcon name={icon} /> : null}<span>{label}</span></span>
        <PanelIcon name="down" />
      </button>
    ) : (
      label
    );
  // Folding is overlay-only and gated by variant here, not just by which header renders: the same
  // component instance serves both variants, so a stale collapsed set must not hide column rows.
  const liveMatches = live.filter((item) => item.mode === filter && (!needle || item.title.toLowerCase().includes(needle)));
  const filteredOut = hasConversations && filtered.length === 0;
  const resetFilters = () => {
    setFilter(DEFAULT_AGENT_MODE);
    setTitleQuery("");
  };
  const busy = openingId !== null || forkingId !== null || deleting;
  const menuConversation = rowMenu ? conversations?.find((conversation) => conversation.id === rowMenu.id) ?? null : null;
  const statusText = deleting ? t("正在删除会话…", "Deleting chat…") : forkingId ? t("正在分叉会话…", "Forking chat…") : openingId ? t("正在打开会话…", "Opening chat…") : loading ? t("正在加载历史会话…", "Loading chats…") : error ? error
    // While a search is on, the fold controls are disabled: say so once for the whole list.
    : searching && showProjects ? t(`${filtered.length} 个会话，搜索期间分组与项目保持展开`, `${filtered.length} chats; groups and projects stay open while searching`)
    : t(`${filtered.length} 个会话`, `${filtered.length} chats`);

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
      if (mounted.current && !dismissed.current) setError(messageOf(reason) || t("无法在该项目中新建对话，请重试。", "A chat could not be started in this project. Try again."));
    } finally {
      if (mounted.current) setNewChatProject(null);
    }
  };

  /** 创建项目: the same picker → trust → register flow the project dialog and manager use. */
  const createProject = async () => {
    if (creatingProject) return;
    setCreatingProject(true);
    setError("");
    try {
      const view = await requestProjectCreation();
      if (view && mounted.current) {
        setProjects(view.projects);
        setProjectsCollapsed(false);
      }
    } catch {
      if (mounted.current && !dismissed.current) setError(t("无法创建项目，请重试。", "The project could not be created. Try again."));
    } finally {
      if (mounted.current) setCreatingProject(false);
    }
  };

  /** One conversation row, shared by 置顶 / 最近 and by a project's own list. A row inside a
   * project leaves the project name to the group heading above it. */
  const renderRow = (conversation: ConversationSummary, nested = false) => {
    const outcome = outcomeLabel(conversation.latestOutcome);
    const time = formatTime(conversation.updatedAt, now);
    const model = conversation.modelName ? `${conversation.providerName ? `${conversation.providerName} · ` : ""}${conversation.modelName}` : "";
    // The row carries only its title and time: the mode is already layered by the filter
    // above, and the only tooltip is the full title while it is clipped. The rest of the
    // trajectory stays in the accessible name, not in extra row text (ui-interaction-guidelines).
    const mode = modeText(conversation);
    const busyRow = openingId === conversation.id || forkingId === conversation.id;
    const pendingText = forkingId === conversation.id ? t("分叉中…", "Forking…") : t("打开中…", "Opening…");
    return (
      <div
        key={conversation.id}
        className={`history-item ${busyRow ? "opening" : ""} ${confirmDelete?.id === conversation.id ? "confirming" : ""} ${rowMenu?.id === conversation.id ? "menu-open" : ""}`}
      >
        <button
          type="button"
          className="history-item-main"
          data-tooltip-overflow={conversation.title || undefined}
          aria-label={t(`${conversation.title}${conversation.projectName ? `，项目 ${conversation.projectName}` : ""}${model ? `，${model}` : ""}，模式 ${mode}，${outcome}，${conversation.turnCount} 轮，${time}`, `${conversation.title}${conversation.projectName ? `, project ${conversation.projectName}` : ""}${model ? `, ${model}` : ""}, mode ${mode}, ${outcome}, ${conversation.turnCount} turns, ${time}`)}
          aria-disabled={busy || confirmDelete !== null}
          aria-busy={openingId === conversation.id}
          onClick={() => void open(conversation.id)}
        >
          <span className="history-text" data-tooltip-label>{conversation.title}</span>
          {conversation.projectName && !nested ? <span className="history-project">{conversation.projectName}</span> : null}
          <span className="history-time">{busyRow ? pendingText : time}</span>
        </button>
        <button
          type="button"
          className="history-more"
          aria-label={t(`更多操作 ${conversation.title}`, `More actions for ${conversation.title}`)}
          aria-haspopup="menu"
          aria-expanded={rowMenu?.id === conversation.id}
          data-more-for={conversation.id}
          disabled={busy}
          onClick={(event) => {
            // Another copy of the same row can be clicked while its menu is open; that copy takes
            // over as the trigger before the menu closes.
            if (rowMenu?.id === conversation.id) {
              rowMenuTrigger.current = event.currentTarget;
              closeRowMenu(true);
            } else openRowMenu(conversation, event.currentTarget, event.detail === 0);
          }}
        >
          <PanelIcon name="more" />
        </button>
      </div>
    );
  };

  const projectsOpen = searching || !projectsCollapsed;
  /** Tabbit's 项目 group: every registered project as a row that opens into its own conversations,
   * above the conversations that belong to no project. */
  const projectsSection = showProjects ? (
    <section className="history-group history-projects" aria-label={PROJECTS_GROUP}>
      <div className="history-group-head">
        <h2 className="history-group-title">
          <button
            type="button"
            className="history-projects-heading"
            aria-expanded={projectsOpen}
            aria-controls={projectsRegionId}
            disabled={searching}
            onClick={() => setProjectsCollapsed((value) => !value)}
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
          onClick={() => void createProject()}
        >
          <PanelIcon name="plus" />
        </button>
      </div>
      <div className="history-projects-body" id={projectsRegionId} hidden={!projectsOpen}>
        {projectsError ? (
          <div className="history-projects-error">
            <p className="history-error" role="alert">{projectsError}</p>
            <button type="button" className="chip" onClick={() => { setProjectsError(""); setProjectsSeq((seq) => seq + 1); }}>{t("重试", "Try again")}</button>
          </div>
        ) : null}
        {projectGroups.length === 0 ? (projects === null || projectsError ? null : (
          <p className="history-projects-empty" role="status">{searching ? t("未找到匹配的聊天记录", "No matching chats") : t("暂无项目", "No projects")}</p>
        )) : projectGroups.map((group, index) => {
          const expanded = projectExpanded(group);
          const total = group.conversations.length;
          const visible = searching ? group.conversations : group.conversations.slice(0, projectRowCounts[group.key] ?? PROJECT_ROWS_INITIAL);
          const rowsId = `${projectsRegionId}-rows-${index}`;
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
                  onClick={() => toggleProject(group)}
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
                    onClick={() => void newChatInProject(group)}
                  >
                    <PanelIcon name="plus" />
                  </button>
                ) : null}
              </div>
              {expanded ? (
                <div className="history-project-rows" id={rowsId}>
                  {visible.length === 0 ? <p className="history-project-empty" role="status">{t("暂无任务", "No tasks")}</p> : visible.map((conversation) => renderRow(conversation, true))}
                  {total > visible.length ? (
                    <button type="button" className="history-project-more" onClick={() => showMoreProject(group.key)}>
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
  ) : null;

  const dialog = (
    <div
      ref={dialogRef}
      className={`history history-${variant} ${closing ? "closing" : ""}`}
      role="dialog"
      aria-label={variant === "overlay" ? t("历史会话", "Chat history") : t("主要功能", "Main features")}
      aria-modal={variant === "overlay" ? true : undefined}
      aria-hidden={closing || undefined}
      inert={closing}
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Tab" && variant === "overlay") {
          const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled):not([aria-disabled="true"]), input:not(:disabled), [tabindex="0"]',
          ) ?? []).filter((element) => element.getClientRects().length > 0);
          const first = focusable[0];
          const last = focusable.at(-1);
          if (!first || !last) return;
          if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      {/* Tabbit's popover is headless: the column keeps its header, the overlay starts at the
       * filters (B-028). Overlay closing paths stay Esc, the backdrop and the head toggle. */}
      {variant === "column" ? (
        <div className="history-head">
          <img className="history-mark" src={productLogo} alt="" width="24" height="24" aria-hidden="true" />
          {actions}
          <button className="nav" onClick={refresh} disabled={busy} aria-label={t("刷新列表", "Refresh list")}>
            <PanelIcon name="refresh" />
          </button>
          <button className="nav" onClick={close} aria-label={t("收起侧边栏", "Collapse sidebar")}>
            <PanelIcon name="back" />
          </button>
        </div>
      ) : null}
      {variant === "column" ? (
        <nav className="history-nav" aria-label={t("侧栏导航", "Sidebar navigation")}>
          <button type="button" className="history-nav-item" aria-current={!activeDestination ? "page" : undefined} onClick={onHome}>
            <PanelIcon name="chat" />
            <span>{t("对话", "Chats")}</span>
          </button>
          {navigation}
        </nav>
      ) : null}
      <div className="history-filters">
        <div className="history-filter-row">
          <div className="history-tabs" role="group" aria-label={t("按模式筛选历史会话", "Filter chats by mode")}>
            {FILTERS.map((option) => (
              <button key={option.value} type="button" className="history-tab" aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>
                {option.label}
              </button>
            ))}
          </div>
          {variant === "column" && !searchOpen ? (
            <button ref={searchTriggerRef} type="button" className="history-search-trigger" onClick={openSearch} aria-label={t("搜索项目或会话", "Search projects or chats")} aria-expanded={searchOpen} aria-controls={searchFieldId}>
              <PanelIcon name="search" />
            </button>
          ) : null}
        </div>
        {searchOpen ? (
        <div className="search-pill history-search">
          <PanelIcon name="search" />
          <input
            ref={searchRef}
            id={searchFieldId}
            value={titleQuery}
            onChange={(event) => setTitleQuery(event.target.value)}
            onKeyDown={(event) => {
              // In the column, one Escape closes the search like Tabbit: the query resets and the
              // trigger returns. The overlay field stays mounted; with text Escape clears it, and
              // an empty field falls through so the drawer's own Esc still closes the overlay.
              if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (variant === "column") {
                event.preventDefault();
                event.stopPropagation();
                closeSearch();
                return;
              }
              if (!titleQuery) return;
              event.preventDefault();
              event.stopPropagation();
              setTitleQuery("");
            }}
            placeholder={t("搜索项目或会话…", "Search projects or chats…")}
            aria-label={t("搜索项目或会话", "Search projects or chats")}
            aria-expanded={searchOpen}
            aria-controls={resultsId}
            spellCheck={false}
          />
          {titleQuery && variant === "overlay" ? (
            <button type="button" className="history-clear" aria-label={t("清除搜索", "Clear search")} onClick={() => setTitleQuery("")}>
              <PanelIcon name="close" />
            </button>
          ) : null}
          {variant === "column" ? (
            // One close button doubles as clear: it resets the query and returns to the trigger.
            <button type="button" className="history-clear" aria-label={t("关闭历史搜索", "Close history search")} onClick={closeSearch}>
              <PanelIcon name="close" />
            </button>
          ) : null}
        </div>
        ) : null}
      </div>
      {variant === "column" ? (
        <div
          className="history-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("调整历史栏宽度", "Resize the history sidebar")}
          aria-valuenow={width}
          aria-valuemin={HISTORY_COLUMN_WIDTH.min}
          aria-valuemax={HISTORY_COLUMN_WIDTH.max}
          aria-valuetext={t(`${width} 像素`, `${width} px`)}
          tabIndex={0}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onPointerCancel={onResizePointerUp}
          onKeyDown={onResizeKeyDown}
        />
      ) : null}
      <>
      <p className="history-live" role="status" aria-atomic="true">{statusText}</p>
      {error ? (
        <div className="history-error-row">
          <p className="history-error" role="alert">{error}</p>
          <button className="chip" aria-disabled={loading || openingId !== null} onClick={refresh}>{t("重试", "Try again")}</button>
        </div>
      ) : null}
      <div ref={bodyRef} id={resultsId} className="history-body" role="region" aria-label={t("历史会话列表", "Chat history list")} tabIndex={0} aria-busy={busy}>
        {!conversations && loading ? <div className="history-empty">{t("正在读取本地会话记录，请稍候。", "Reading local chats. Please wait.")}</div> : null}
        {variant === "column" && conversations && !hasConversations && !(hasProjects && showProjects) && !liveMatches.length ? <div className="history-empty">{t("还没有历史会话。返回后输入任务，第一段对话会出现在这里。", "No chats yet. Go back and enter a task; your first chat will appear here.")}</div> : null}
        {liveMatches.length ? (
          <section className="history-group" aria-label={t("进行中", "In progress")}>
            <h2 className="history-group-title">{groupHeader(LIVE_GROUP)}</h2>
            {variant === "overlay" && collapsedGroups.has(LIVE_GROUP) ? null : liveMatches.map((item) => {
              const liveTitle = item.title || t("新对话", "New chat");
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`history-item live ${item.active ? "opening" : ""}`}
                  data-tooltip-overflow={liveTitle}
                  aria-label={t(`${liveTitle}，回复中${item.active ? "，当前显示" : ""}`, `${liveTitle}, replying${item.active ? ", shown" : ""}`)}
                  aria-current={item.active ? "true" : undefined}
                  onClick={() => onSwitchLive(item.id)}
                >
                  <span className="history-text" data-tooltip-label>{liveTitle}</span>
                  <span className="history-time">{item.active ? t("当前", "Current") : t("回复中", "Replying")}</span>
                </button>
              );
            })}
          </section>
        ) : null}
        {variant === "column" && filteredOut && !(showProjects && searching) ? (
          <div className="history-empty">
            <p>{needle ? t("没有匹配的历史会话。", "No matching chats.") : t("该模式下还没有会话。", "No chats in this mode yet.")}</p>
            {needle ? (
              <button className="chip" onClick={resetFilters}>{t("清除搜索", "Clear search")}</button>
            ) : (conversations ?? []).some((conversation) => conversation.mode !== filter) ? (
              <button className="chip" onClick={() => setFilter(filter === "chat" ? "local" : "chat")}>{filter === "chat" ? t("查看本地会话", "View local chats") : t("查看对话", "View chats")}</button>
            ) : null}
          </div>
        ) : null}
        {conversations && showProjects && !groups.some(([name]) => name === PINNED_GROUP) ? projectsSection : null}
        {conversations ? groups.map(([label, items]) => (
          <Fragment key={label}>
            <section className={`history-group ${label === RELATED_GROUP ? "history-page-related" : ""}`} aria-label={label}>
              <h2 className="history-group-title">{groupHeader(label, label === RELATED_GROUP ? "page" : label === ALL_GROUP ? "chat" : undefined)}</h2>
              {variant === "overlay" && collapsedGroups.has(label) ? null : items.length === 0 && variant === "overlay" ? (
                <div className="history-empty history-section-empty">{needle || filter !== DEFAULT_AGENT_MODE ? t("没有匹配的历史会话。", "No matching chats.") : t("暂无历史", "No chats")}</div>
              ) : items.map((conversation) => renderRow(conversation))}
            </section>
            {label === PINNED_GROUP ? projectsSection : null}
          </Fragment>
        )) : null}
      </div>
        </>
      {rowMenu && !closing && menuConversation ? (
        <div
          ref={rowMenuRef}
          className="history-row-menu"
          role="menu"
          aria-label={t("会话操作", "Chat actions")}
          tabIndex={-1}
          style={{ top: rowMenu.top, left: rowMenu.left }}
          onKeyDown={onRowMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="history-menu-item"
            onClick={(event) => {
              pinFocus.current = event.detail === 0 ? menuConversation.id : null;
              closeRowMenu();
              togglePin(menuConversation);
            }}
          >
            <PanelIcon name={menuConversation.starred ? "pin-filled" : "pin"} />
            <span>{menuConversation.starred ? t("取消置顶", "Unpin") : t("置顶", "Pin")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="history-menu-item"
            onClick={(event) => {
              closeRowMenu();
              openRename(menuConversation, event.currentTarget);
            }}
          >
            <PanelIcon name="edit" />
            <span>{t("重命名", "Rename")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="history-menu-item"
            onClick={() => {
              closeRowMenu();
              void fork(menuConversation);
            }}
          >
            <PanelIcon name="fork" />
            <span>{t("分叉", "Fork")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="history-menu-item"
            title={t("导出为自包含 HTML 文件（含提问、执行步骤、回答与用量）", "Export as a self-contained HTML file (prompts, steps, replies and token use)")}
            onClick={() => {
              closeRowMenu();
              void exportReplay(menuConversation);
            }}
          >
            <PanelIcon name="download" />
            <span>{t("导出回放", "Export replay")}</span>
          </button>
          <div className="history-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="history-menu-item danger"
            title={t("删除会话（含任务记录与会话文件，不可恢复）", "Delete the chat with its task records and chat file; this cannot be undone")}
            onClick={(event) => {
              deleteTriggerRef.current = moreButtonFor(menuConversation.id);
              setConfirmLayer(event.currentTarget.closest(".sidebar") ?? event.currentTarget.closest(".agent-panel"));
              closeRowMenu();
              setDeleteError("");
              setConfirmDelete(menuConversation);
            }}
          >
            <PanelIcon name="trash" />
            <span>{t("删除", "Delete")}</span>
          </button>
        </div>
      ) : null}
      {confirmDelete && confirmLayer ? createPortal(
        <div
            className="history-confirm-layer"
            onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
              if (event.target !== event.currentTarget) return;
              // Canceling the pointerdown suppresses the compatibility mousedown; without it the
              // native focus after the dialog unmounts lands on the body and overwrites the restore.
              event.preventDefault();
              cancelDelete();
            }}
        >
          <div
            ref={confirmRef}
            className="project-modal history-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby={confirmTitleId}
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
              // Only this layer answers Esc while it is open; the drawer's own Esc stays one level up.
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelDelete();
                return;
              }
              if (event.key === "Tab") {
                const focusable = Array.from(confirmRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []).filter((element) => element.getClientRects().length > 0);
                const first = focusable[0];
                const last = focusable.at(-1);
                if (!first || !last) return;
                if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first.focus();
                }
              }
            }}
          >
            <div className="project-modal-body">
              <h2 id={confirmTitleId}>{t("删除会话", "Delete chat")}</h2>
              <p>{t(`「${confirmDelete.title}」的 ${confirmDelete.turnCount} 轮任务记录与会话文件将从本地删除，此操作不可恢复。`, `The ${confirmDelete.turnCount} turns of task records and the chat file of “${confirmDelete.title}” will be deleted from this computer. This cannot be undone.`)}</p>
              {deleteError ? <p className="history-error" role="alert">{deleteError}</p> : null}
            </div>
            <div className="project-modal-actions">
              <button ref={confirmCancelRef} type="button" className="project-modal-cancel" onClick={cancelDelete} disabled={deleting}>{t("取消", "Cancel")}</button>
              <button type="button" className="project-modal-confirm danger" onClick={() => void performDelete()} disabled={deleting} aria-busy={deleting}>{deleting ? t("删除中…", "Deleting…") : t("删除", "Delete")}</button>
            </div>
          </div>
        </div>,
        confirmLayer,
      ) : null}
      {/* Tabbit's 重命名会话 dialog, mounted on the panel like the expanded table dialog: a modal
       * within the panel box, centred on the panel rather than the viewport, which the native page
       * view partly covers. */}
      {renaming && !closing && renameLayer
        ? createPortal(
          <div
            className="history-rename-layer"
            onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
              if (event.target !== event.currentTarget) return;
              // Same as the delete confirm: cancel the compatibility mousedown so the effect's
              // focus restore below survives the dialog unmounting.
              event.preventDefault();
              closeRename();
            }}
          >
            <form
              ref={renameDialogRef}
              className="history-rename-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby={renameTitleId}
              onSubmit={(event) => {
                event.preventDefault();
                if (!renameComposing.current) submitRename();
              }}
              onCompositionStart={() => { renameComposing.current = true; }}
              onCompositionEnd={() => { renameComposing.current = false; }}
              onKeyDown={onRenameDialogKeyDown}
            >
              <div className="history-rename-head">
                <h3 id={renameTitleId}>{t("重命名会话", "Rename chat")}</h3>
                <button type="button" className="history-rename-close" aria-label={t("取消", "Cancel")} onClick={closeRename}>
                  <PanelIcon name="close" />
                </button>
              </div>
              <div className="history-rename-field">
                <input
                  ref={renameInputRef}
                  aria-label={t("编辑标题", "Edit title")}
                  type="text"
                  maxLength={CONVERSATION_TITLE_MAX}
                  value={renaming.value}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setRenaming({ id: renaming.id, value: event.target.value })}
                />
              </div>
              <div className="history-rename-actions">
                <button type="button" className="history-rename-button" onClick={closeRename}>{t("取消", "Cancel")}</button>
                <button type="submit" className="history-rename-button primary" disabled={!renaming.value.trim()}>{t("保存", "Save")}</button>
              </div>
            </form>
          </div>,
          renameLayer,
        )
        : null}
    </div>
  );

  if (variant === "column") return dialog;
  return (
    <div className={`history-layer ${closing ? "closing" : ""}`}>
      <div className="history-backdrop" aria-hidden="true" onClick={close} />
      {dialog}
    </div>
  );
}
