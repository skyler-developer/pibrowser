import { t } from "./ui-text";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { HISTORY_COLUMN_WIDTH } from "../../shared/history-column";
import type { AgentMode, ConversationDetail, ConversationSummary, TaskOutcome } from "../../shared/ipc";
import productLogo from "./assets/product-logo.png";
import { PanelIcon } from "./PanelIcon";

const OUTCOME: Record<TaskOutcome, string> = {
  done: t("完成", "Done"),
  "done-warnings": t("完成但有警告", "Done with warnings"),
  "needs-handoff": t("需要接管", "Needs handoff"),
  "needs-review": t("结果待核对", "Result unverified"),
  cancelled: t("已暂停生成", "Paused"),
  failed: t("失败", "Failed"),
};

type ModeFilter = "all" | AgentMode;

const FILTERS: ReadonlyArray<{ value: ModeFilter; label: string }> = [
  { value: "all", label: t("全部", "All") },
  { value: "chat", label: t("对话", "Chat") },
  { value: "local", label: t("本机", "Local") },
];

const MODE_LABEL: Record<AgentMode, string> = {
  chat: t("对话", "Chat"),
  local: t("本机", "Local"),
};

/** The row's mode line: the current mode's label, or the whole trajectory when the conversation
 * switched modes mid-way (ADR 0020 决策 2 修订), e.g. 本机（对话 → 本机）. */
function modeText(conversation: Pick<ConversationSummary, "mode" | "modes">): string {
  const trajectory = conversation.modes?.map((mode) => MODE_LABEL[mode]);
  if (!trajectory || trajectory.length <= 1) return MODE_LABEL[conversation.mode];
  return t(
    `${MODE_LABEL[conversation.mode]}（${trajectory.join(" → ")}）`,
    `${MODE_LABEL[conversation.mode]} (${trajectory.join(" -> ")})`,
  );
}

const DAY_MS = 86_400_000;

/** Tabbit groups its history by date; the same buckets keep long lists scannable. */
function bucketLabel(iso: string, now: number): string {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const start = today.getTime();
  const time = new Date(iso).getTime();
  if (time >= start) return t("今天", "Today");
  if (time >= start - DAY_MS) return t("昨天", "Yesterday");
  if (time >= start - 6 * DAY_MS) return t("近 7 天", "Last 7 days");
  return t("更早", "Older");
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

/** Task history, shaped like Tabbit's: mode scope filter, title search and rows of
 * "标题 + 相对时间" plus per-row actions (star / fork / delete, ExecPlan 2026-12-06).
 * The sidebar overlay separates current-page conversations from all conversations; the new-tab
 * column keeps its existing starred/date groups. `overlay` is modal; `column` stays nonmodal. */
export function HistoryDrawer({ variant, currentPageUrl, closing, width, onResize, live, onSwitchLive, onClose, onOpenConversation, onDeleted, actions }: {
  variant: "overlay" | "column";
  /** Active page used only by the overlay's related-conversations group. */
  currentPageUrl?: string;
  /** True only for the visual exit copy; the parent has already restored the underlying UI. */
  closing: boolean;
  /** Current column width in CSS pixels; the parent owns and persists it. */
  width: number;
  onResize: (width: number) => void;
  /** Conversations still running in memory (ADR 0020); they are switched to, not resumed. */
  live: ReadonlyArray<{ id: string; title: string; active: boolean }>;
  onSwitchLive: (id: string) => void;
  onClose: () => void;
  onOpenConversation: (conversation: ConversationDetail) => void;
  /** Notified with the session file of a deleted conversation so open views drop it. */
  onDeleted: (sessionFile: string) => void;
  /** The conversation's own actions, shown in the column's header instead of a page header. */
  actions?: ReactNode;
}) {
  const titleId = useId();
  const confirmTitleId = useId();
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [filter, setFilter] = useState<ModeFilter>("all");
  const [titleQuery, setTitleQuery] = useState("");
  // Tabbit's sidebar keeps search behind a trigger button that swaps in the field in place; the
  // Tabbit history popover has no search field, so the overlay keeps its own field always visible.
  const [searchOpen, setSearchOpen] = useState(variant === "overlay");
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retrySeq, setRetrySeq] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  /** The conversation whose deletion is awaiting confirmation; its row keeps the actions visible. */
  const [confirmDelete, setConfirmDelete] = useState<ConversationSummary | null>(null);
  // Overlay only: Tabbit's popover sections fold from their headers; column headers stay static.
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [forkingId, setForkingId] = useState<string | null>(null);
  const deleteLock = useRef(false);
  const forkLock = useRef(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mounted = useRef(false);
  const dismissed = useRef(false);
  const openingLock = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const columnResize = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const stepWidth = (next: number) => onResize(Math.max(HISTORY_COLUMN_WIDTH.min, Math.min(HISTORY_COLUMN_WIDTH.max, next)));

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

  // The confirm dialog is modal within the drawer: focus starts on the safe option (UI 规范 §4).
  useEffect(() => {
    if (confirmDelete) confirmCancelRef.current?.focus({ preventScroll: true });
  }, [confirmDelete]);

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

  /** Stars or unstars in place: the list updates optimistically and reverts on a failed save. */
  const toggleStar = (conversation: ConversationSummary) => {
    const next = !conversation.starred;
    setConversations((items) => items?.map((item) => item.id === conversation.id ? { ...item, starred: next } : item) ?? items);
    void window.piBrowser.history.setStarred(conversation.id, next).catch(() => {
      if (!mounted.current || dismissed.current) return;
      setConversations((items) => items?.map((item) => item.id === conversation.id ? { ...item, starred: !next } : item) ?? items);
      setError(t("收藏状态保存失败，请重试。", "The bookmark could not be saved. Try again."));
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

  const cancelDelete = () => {
    setConfirmDelete(null);
    // The trigger row stays mounted, so focus can go straight back to where the confirm came from.
    deleteTriggerRef.current?.focus({ preventScroll: true });
  };

  const performDelete = async () => {
    const target = confirmDelete;
    if (!target || deleteLock.current) return;
    deleteLock.current = true;
    setDeleting(true);
    setError("");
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
      // The confirming row is gone with the conversation; land focus on the list, not the page body.
      bodyRef.current?.focus({ preventScroll: true });
    } catch (error) {
      if (mounted.current && !dismissed.current) setError(messageOf(error) || t("删除会话失败，请重试。", "The chat could not be deleted. Try again."));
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
  const filtered = useMemo(
    () => (conversations ?? []).filter((conversation) => (filter === "all" || conversation.mode === filter) && (!needle || conversation.title.toLowerCase().includes(needle))),
    [conversations, filter, needle],
  );
  const columnGroups = useMemo(() => {
    // The new-tab column keeps starred conversations above its date groups.
    const starred: ConversationSummary[] = [];
    const buckets = new Map<string, ConversationSummary[]>();
    for (const conversation of filtered) {
      if (conversation.starred) starred.push(conversation);
      else {
        const label = bucketLabel(conversation.updatedAt, now);
        const bucket = buckets.get(label);
        if (bucket) bucket.push(conversation);
        else buckets.set(label, [conversation]);
      }
    }
    return [...(starred.length ? [[t("已收藏", "Bookmarked"), starred] as const] : []), ...buckets.entries()];
  }, [filtered, now]);
  const RELATED_GROUP = t("与当前页面相关对话", "Chats related to this page");
  const ALL_GROUP = t("全部对话", "All chats");
  const currentPageKey = pageKey(currentPageUrl);
  const related = currentPageKey
    ? filtered.filter((conversation) => conversation.sourceUrls?.some((url) => pageKey(url) === currentPageKey))
    : [];
  const groups: ReadonlyArray<readonly [string, ConversationSummary[]]> = variant === "overlay"
    ? [[RELATED_GROUP, related], [ALL_GROUP, filtered]]
    : columnGroups;

  const hasConversations = (conversations?.length ?? 0) > 0;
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
  const liveMatches = live.filter((item) => !needle || item.title.toLowerCase().includes(needle));
  const filteredOut = hasConversations && filtered.length === 0;
  const resetFilters = () => {
    setFilter("all");
    setTitleQuery("");
  };
  const busy = openingId !== null || forkingId !== null || deleting;
  const statusText = deleting ? t("正在删除会话…", "Deleting chat…") : forkingId ? t("正在分叉会话…", "Forking chat…") : openingId ? t("正在打开会话…", "Opening chat…") : loading ? t("正在加载历史会话…", "Loading chats…") : error ? error : t(`${filtered.length} 个会话`, `${filtered.length} chats`);

  const dialog = (
    <div
      ref={dialogRef}
      className={`history history-${variant} ${closing ? "closing" : ""}`}
      role="dialog"
      aria-labelledby={variant === "column" ? titleId : undefined}
      aria-label={variant === "overlay" ? t("历史会话", "Chat history") : undefined}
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
          <span className="history-title" id={titleId}>{t("最近", "Recent")}</span>
          {actions}
          <button className="nav" onClick={refresh} disabled={busy} title={t("刷新列表", "Refresh list")} aria-label={t("刷新列表", "Refresh list")}>
            <PanelIcon name="refresh" />
          </button>
          <button className="nav" onClick={close} title={t("收起侧边栏", "Collapse sidebar")} aria-label={t("收起侧边栏", "Collapse sidebar")}>
            <PanelIcon name="back" />
          </button>
        </div>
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
            <button ref={searchTriggerRef} type="button" className="history-search-trigger" onClick={openSearch} title={t("搜索项目或会话", "Search projects or chats")} aria-label={t("搜索项目或会话", "Search projects or chats")}>
              <PanelIcon name="search" />
            </button>
          ) : null}
        </div>
        {searchOpen ? (
        <div className="history-search">
          <PanelIcon name="search" />
          <input
            ref={searchRef}
            value={titleQuery}
            onChange={(event) => setTitleQuery(event.target.value)}
            onKeyDown={(event) => {
              // First Escape clears the filter; in the column the next one collapses the form.
              // An empty overlay field falls through so the drawer's own Esc still closes it.
              if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (!titleQuery && variant !== "column") return;
              event.preventDefault();
              event.stopPropagation();
              if (titleQuery) setTitleQuery("");
              else closeSearch();
            }}
            placeholder={t("搜索项目或会话…", "Search projects or chats…")}
            aria-label={t("搜索项目或会话", "Search projects or chats")}
            spellCheck={false}
          />
          {titleQuery && variant === "overlay" ? (
            <button type="button" className="history-clear" aria-label={t("清除搜索", "Clear search")} onClick={() => setTitleQuery("")}>
              <PanelIcon name="close" />
            </button>
          ) : null}
          {variant === "column" ? (
            // One close button doubles as clear: it resets the query and returns to the trigger.
            <button type="button" className="history-clear" aria-label={t("关闭历史搜索", "Close history search")} title={t("关闭历史搜索", "Close history search")} onClick={closeSearch}>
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
          title={t("拖拽调整宽度（← → 微调，Shift 加速）", "Drag to resize (← → to nudge, Shift to speed up)")}
          tabIndex={0}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onPointerCancel={onResizePointerUp}
          onKeyDown={onResizeKeyDown}
        />
      ) : null}
      <p className="history-live" role="status" aria-atomic="true">{statusText}</p>
      {error ? (
        <div className="history-error-row">
          <p className="history-error" role="alert">{error}</p>
          <button className="chip" aria-disabled={loading || openingId !== null} onClick={refresh}>{t("重试", "Try again")}</button>
        </div>
      ) : null}
      <div ref={bodyRef} className="history-body" role="region" aria-label={t("历史会话列表", "Chat history list")} tabIndex={0} aria-busy={busy}>
        {!conversations && loading ? <div className="history-empty">{t("正在读取本地会话记录，请稍候。", "Reading local chats. Please wait.")}</div> : null}
        {variant === "column" && conversations && !hasConversations && !liveMatches.length ? <div className="history-empty">{t("还没有历史会话。返回后输入任务，第一段对话会出现在这里。", "No chats yet. Go back and enter a task; your first chat will appear here.")}</div> : null}
        {liveMatches.length ? (
          <section className="history-group" aria-label={t("进行中", "In progress")}>
            <h2 className="history-group-title">{groupHeader(LIVE_GROUP)}</h2>
            {variant === "overlay" && collapsedGroups.has(LIVE_GROUP) ? null : liveMatches.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`history-item live ${item.active ? "opening" : ""}`}
                title={item.title}
                aria-label={t(`${item.title}，回复中${item.active ? "，当前显示" : ""}`, `${item.title}, replying${item.active ? ", shown" : ""}`)}
                aria-current={item.active ? "true" : undefined}
                onClick={() => onSwitchLive(item.id)}
              >
                <span className="history-text">{item.title || t("新对话", "New chat")}</span>
                <span className="history-time">{item.active ? t("当前", "Current") : t("回复中", "Replying")}</span>
              </button>
            ))}
          </section>
        ) : null}
        {variant === "column" && filteredOut ? (
          <div className="history-empty">
            <p>{needle ? t("没有匹配的历史会话。", "No matching chats.") : t("该模式下还没有会话。", "No chats in this mode yet.")}</p>
            <button className="chip" onClick={resetFilters}>{needle ? t("清除搜索", "Clear search") : t("查看全部会话", "View all chats")}</button>
          </div>
        ) : null}
        {/* eslint-disable react-hooks/refs -- Native row callbacks run only on user events; the rule misclassifies this grouped map. */}
        {conversations ? groups.map(([label, items]) => (
          <section className={`history-group ${label === RELATED_GROUP ? "history-page-related" : ""}`} key={label} aria-label={label}>
            <h2 className="history-group-title">{groupHeader(label, label === RELATED_GROUP ? "page" : label === ALL_GROUP ? "chat" : undefined)}</h2>
            {variant === "overlay" && collapsedGroups.has(label) ? null : items.length === 0 && variant === "overlay" ? (
              <div className="history-empty history-section-empty">{needle || filter !== "all" ? t("没有匹配的历史会话。", "No matching chats.") : t("暂无历史", "No chats")}</div>
            ) : items.map((conversation) => {
              const outcome = outcomeLabel(conversation.latestOutcome);
              const time = formatTime(conversation.updatedAt, now);
              const model = conversation.modelName ? `${conversation.providerName ? `${conversation.providerName} · ` : ""}${conversation.modelName}` : "";
              // The mode glyph reuses the pills' icons and vocabulary; the trajectory lives in the
              // tooltip and the accessible name, not in extra row text (ui-interaction-guidelines).
              const mode = modeText(conversation);
              const busyRow = openingId === conversation.id || forkingId === conversation.id;
              const pendingText = forkingId === conversation.id ? t("分叉中…", "Forking…") : t("打开中…", "Opening…");
              return (
                <div
                  key={conversation.id}
                  className={`history-item ${busyRow ? "opening" : ""} ${confirmDelete?.id === conversation.id ? "confirming" : ""}`}
                >
                  <button
                    type="button"
                    className="history-item-main"
                    title={t(`${conversation.title}${conversation.projectName ? `\n项目：${conversation.projectName} · ${conversation.projectPath ?? ""}` : ""}${model ? `\n${model}` : ""}\n模式：${mode}\n${outcome} · ${conversation.turnCount} 轮 · ${new Date(conversation.updatedAt).toLocaleString()}`, `${conversation.title}${conversation.projectName ? `\nProject: ${conversation.projectName} · ${conversation.projectPath ?? ""}` : ""}${model ? `\n${model}` : ""}\nMode: ${mode}\n${outcome} · ${conversation.turnCount} turns · ${new Date(conversation.updatedAt).toLocaleString()}`)}
                    aria-label={t(`${conversation.title}${conversation.projectName ? `，项目 ${conversation.projectName}` : ""}${model ? `，${model}` : ""}，模式 ${mode}，${outcome}，${conversation.turnCount} 轮，${time}`, `${conversation.title}${conversation.projectName ? `, project ${conversation.projectName}` : ""}${model ? `, ${model}` : ""}, mode ${mode}, ${outcome}, ${conversation.turnCount} turns, ${time}`)}
                    aria-disabled={busy || confirmDelete !== null}
                    aria-busy={openingId === conversation.id}
                    onClick={() => void open(conversation.id)}
                  >
                    <span className="history-text">{conversation.title}</span>
                    <span className="history-mode" data-mode={conversation.mode} aria-hidden="true"><PanelIcon name={conversation.mode} /></span>
                    {conversation.projectName ? <span className="history-project" title={conversation.projectPath}>{conversation.projectName}</span> : null}
                    <span className="history-time">{busyRow ? pendingText : time}</span>
                  </button>
                  <div className="history-item-actions">
                    <button
                      type="button"
                      className="history-action"
                      title={conversation.starred ? t("取消收藏", "Remove bookmark") : t("收藏会话", "Bookmark chat")}
                      aria-label={t(`${conversation.starred ? "取消收藏" : "收藏"}${conversation.title}`, `${conversation.starred ? "Remove bookmark from " : "Bookmark "}${conversation.title}`)}
                      aria-pressed={conversation.starred}
                      disabled={busy}
                      onClick={() => toggleStar(conversation)}
                    >
                      <PanelIcon name={conversation.starred ? "star-filled" : "star"} />
                    </button>
                    <button
                      type="button"
                      className="history-action"
                      title={conversation.sessionFile ? t("分叉为新会话（保留全部对话，之后独立继续）", "Fork into a new chat (keeps the whole conversation, then continues on its own)") : t("该会话未保存到会话文件，无法分叉", "This chat is not saved to a chat file, so it cannot be forked")}
                      aria-label={t(`分叉会话 ${conversation.title}`, `Fork chat ${conversation.title}`)}
                      disabled={busy}
                      onClick={() => void fork(conversation)}
                    >
                      <PanelIcon name="fork" />
                    </button>
                    <button
                      type="button"
                      className="history-action"
                      title={t("删除会话（含任务记录与会话文件，不可恢复）", "Delete the chat with its task records and chat file; this cannot be undone")}
                      aria-label={t(`删除会话 ${conversation.title}`, `Delete chat ${conversation.title}`)}
                      disabled={busy}
                      onClick={(event) => {
                        deleteTriggerRef.current = event.currentTarget;
                        setConfirmDelete(conversation);
                      }}
                    >
                      <PanelIcon name="trash" />
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        )) : null}
        {/* eslint-enable react-hooks/refs */}
      </div>
      {confirmDelete ? (
        <div className="history-confirm-layer">
          <div
            ref={confirmRef}
            className="history-confirm"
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
            <h3 id={confirmTitleId}>{t("删除会话", "Delete chat")}</h3>
            <p>{t(`「${confirmDelete.title}」的 ${confirmDelete.turnCount} 轮任务记录与会话文件将从本机删除，此操作不可恢复。`, `The ${confirmDelete.turnCount} turns of task records and the chat file of “${confirmDelete.title}” will be deleted from this Mac. This cannot be undone.`)}</p>
            <div className="history-confirm-actions">
              <button ref={confirmCancelRef} type="button" className="chip" onClick={cancelDelete} disabled={deleting}>{t("取消", "Cancel")}</button>
              <button type="button" className="chip danger" onClick={() => void performDelete()} disabled={deleting} aria-busy={deleting}>{deleting ? t("删除中…", "Deleting…") : t("删除", "Remove")}</button>
            </div>
          </div>
        </div>
      ) : null}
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
