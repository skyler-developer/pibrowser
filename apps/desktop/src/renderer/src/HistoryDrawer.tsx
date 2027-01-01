import { t } from "./ui-text";
import { Fragment, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { HISTORY_COLUMN_WIDTH } from "../../shared/history-column";
import { DEFAULT_AGENT_MODE, type AgentMode, type ConversationDetail, type ConversationSummary } from "../../shared/ipc";
import productLogo from "./assets/product-logo.png";
import { PanelIcon } from "./PanelIcon";
import { DeleteConfirmDialog, RenameDialog, RowMenu } from "./history-drawer-dialogs";
import { HistoryRow, LiveRow } from "./history-drawer-rows";
import { useColumnResize } from "./history-drawer-resize";
import { messageOf, useHistoryData } from "./history-drawer-data";
import { useConversationActions } from "./history-drawer-actions";
import { ALL_GROUP, PINNED_GROUP, PROJECT_ROWS_INITIAL, ProjectsSection, projectIndexOf, projectKeyOf, RELATED_GROUP, useHistoryGroups } from "./history-drawer-groups";
import { useDeleteConfirm, useRenameDialog, useRowMenu } from "./history-drawer-overlays";

const FILTERS: ReadonlyArray<{ value: AgentMode; label: string }> = [
  { value: "local", label: t("本地", "Local") },
  { value: "chat", label: t("对话", "Chat") },
];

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
  const searchFieldId = useId();
  const resultsId = useId();
  const projectsRegionId = useId();
  // The filter opens on the profile's default mode, so a fresh install sees its own conversations.
  const [filter, setFilter] = useState<AgentMode>(DEFAULT_AGENT_MODE);
  const [titleQuery, setTitleQuery] = useState("");
  // Tabbit's sidebar keeps search behind a trigger button that swaps in the field in place and
  // closes it on the first Esc; the Tabbit history popover has no search field, so the overlay
  // keeps its own field always visible.
  const [searchOpen, setSearchOpen] = useState(variant === "overlay");
  const [now, setNow] = useState(() => Date.now());
  // Overlay only: Tabbit's popover sections fold from their headers; column headers stay static.
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());
  /** The 「…」 button the open menu came from, so focus goes back to that copy of the row. */
  const rowMenuTrigger = useRef<HTMLButtonElement | null>(null);
  /** Conversation whose more button should regain focus after a keyboard pin/unpin moves its row. */
  const pinFocus = useRef<string | null>(null);
  const mounted = useRef(false);
  const dismissed = useRef(false);
  const openingLock = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  /** A row's 「…」 button: the copy the action came from while it is still mounted (a pinned
   * conversation has one row in 置顶 and one in its project), else the first row with that id. */
  const moreButtonFor = useCallback((id: string): HTMLButtonElement | null => {
    const trigger = rowMenuTrigger.current;
    if (trigger?.isConnected && trigger.dataset.moreFor === id) return trigger;
    return dialogRef.current?.querySelector<HTMLButtonElement>(`[data-more-for="${CSS.escape(id)}"]`) ?? null;
  }, []);
  const {
    conversations, setConversations, loading, error, setError, refresh, projects, setProjects, projectsError, retryProjects,
  } = useHistoryData({ variant, dismissedRef: dismissed, openingLockRef: openingLock });
  const {
    onResizePointerDown, onResizePointerMove, onResizePointerUp, onResizeKeyDown,
  } = useColumnResize({ width, onResize });
  const { rowMenu, rowMenuRef, closeRowMenu, openRowMenu, onRowMenuKeyDown } = useRowMenu({
    dialogRef, bodyRef, rowMenuTriggerRef: rowMenuTrigger, moreButtonFor,
  });
  const {
    renaming, setRenaming, renameLayer, renameInputRef, renameDialogRef, renameTitleId, renameComposing,
    openRename, closeRename, submitRename, onRenameDialogKeyDown,
  } = useRenameDialog({
    conversations, setConversations, onRenamed, setError, moreButtonFor, bodyRef,
    mountedRef: mounted, dismissedRef: dismissed, messageOf,
  });
  const {
    confirmDelete, setConfirmDelete, confirmLayer, setConfirmLayer, deleting, deleteError, setDeleteError,
    confirmRef, confirmCancelRef, deleteTriggerRef, confirmTitleId, cancelDelete, performDelete,
  } = useDeleteConfirm({ setConversations, onDeleted, setError, bodyRef, mountedRef: mounted, dismissedRef: dismissed, messageOf });
  const { openingId, forkingId, open, fork, exportReplay } = useConversationActions({
    loading, dismissedRef: dismissed, mountedRef: mounted, openingLockRef: openingLock, moreButtonFor, onOpenConversation, setError, messageOf,
  });
  const {
    needle, searching, showProjects, filtered, projectGroups, groups,
    projectsCollapsed, setProjectsCollapsed, expandedProjects, setExpandedProjects, collapsedProjects, setCollapsedProjects,
    projectRowCounts, setProjectRowCounts,
    creatingProject, newChatProject, projectExpanded, toggleProject, showMoreProject, newChatInProject, createProject,
  } = useHistoryGroups({
    variant, filter, titleQuery, conversations, projects, currentPageUrl, activeSessionFile, setProjects, setError,
    mountedRef: mounted, dismissedRef: dismissed, messageOf,
  });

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

  const close = () => {
    if (dismissed.current) return;
    dismissed.current = true;
    onClose();
    // The parent restores the trigger or focuses the new conversation composer.
  };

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

  /** One conversation row, shared by 置顶 / 最近 and by a project's own list. A row inside a
   * project leaves the project name to the group heading above it. */
  const renderRow = (conversation: ConversationSummary, nested = false) => (
    <HistoryRow
      key={conversation.id}
      conversation={conversation}
      nested={nested}
      now={now}
      opening={openingId === conversation.id}
      forking={forkingId === conversation.id}
      confirming={confirmDelete?.id === conversation.id}
      menuOpen={rowMenu?.id === conversation.id}
      disabled={busy}
      mainDisabled={busy || confirmDelete !== null}
      onOpen={() => void open(conversation.id)}
      onMore={(trigger, keyboard) => {
        // Another copy of the same row can be clicked while its menu is open; that copy takes
        // over as the trigger before the menu closes.
        if (rowMenu?.id === conversation.id) {
          rowMenuTrigger.current = trigger;
          closeRowMenu(true);
        } else openRowMenu(conversation, trigger, keyboard);
      }}
    />
  );

  /** Tabbit's 项目 group: every registered project as a row that opens into its own conversations,
   * above the conversations that belong to no project. */
  const projectsSection = showProjects ? (
    <ProjectsSection
      regionId={projectsRegionId}
      groups={projectGroups}
      projects={projects}
      projectsError={projectsError}
      searching={searching}
      open={searching || !projectsCollapsed}
      creatingProject={creatingProject}
      newChatProject={newChatProject}
      projectRowCounts={projectRowCounts}
      projectExpanded={projectExpanded}
      onToggleOpen={() => setProjectsCollapsed((value) => !value)}
      onCreateProject={() => void createProject()}
      onRetryProjects={retryProjects}
      onToggleProject={toggleProject}
      onNewChatInProject={(group) => void newChatInProject(group)}
      onShowMoreProject={showMoreProject}
      renderRow={renderRow}
    />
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
            {variant === "overlay" && collapsedGroups.has(LIVE_GROUP) ? null : liveMatches.map((item) => <LiveRow key={item.id} item={item} onSwitch={onSwitchLive} />)}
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
        <RowMenu
          menu={rowMenu}
          conversation={menuConversation}
          menuRef={rowMenuRef}
          onKeyDown={onRowMenuKeyDown}
          onPin={(keyboard) => {
            pinFocus.current = keyboard ? menuConversation.id : null;
            closeRowMenu();
            togglePin(menuConversation);
          }}
          onRename={(trigger) => {
            closeRowMenu();
            openRename(menuConversation, trigger);
          }}
          onFork={() => {
            closeRowMenu();
            void fork(menuConversation);
          }}
          onExport={() => {
            closeRowMenu();
            void exportReplay(menuConversation);
          }}
          onDelete={(trigger) => {
            deleteTriggerRef.current = moreButtonFor(menuConversation.id);
            setConfirmLayer(trigger.closest(".sidebar") ?? trigger.closest(".agent-panel"));
            closeRowMenu();
            setDeleteError("");
            setConfirmDelete(menuConversation);
          }}
        />
      ) : null}
      {confirmDelete && confirmLayer ? (
        <DeleteConfirmDialog
          target={confirmDelete}
          layer={confirmLayer}
          titleId={confirmTitleId}
          error={deleteError}
          deleting={deleting}
          confirmRef={confirmRef}
          cancelRef={confirmCancelRef}
          onCancel={cancelDelete}
          onConfirm={() => void performDelete()}
        />
      ) : null}
      {/* Tabbit's 重命名会话 dialog, mounted on the panel like the expanded table dialog: a modal
       * within the panel box, centred on the panel rather than the viewport, which the native page
       * view partly covers. */}
      {renaming && !closing && renameLayer ? (
        <RenameDialog
          edit={renaming}
          layer={renameLayer}
          titleId={renameTitleId}
          inputRef={renameInputRef}
          formRef={renameDialogRef}
          composingRef={renameComposing}
          onChange={(value) => setRenaming({ id: renaming.id, value })}
          onClose={closeRename}
          onSubmit={submitRename}
          onKeyDown={onRenameDialogKeyDown}
        />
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
