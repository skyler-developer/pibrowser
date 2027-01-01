import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { DEFAULT_AGENT_MODE, type AgentMode, type AgentPanelTransfer, type AgentState, type ConversationDetail, type ModelSelectionUpdate, type TabSummary } from "../../shared/ipc";
import { t } from "./ui-text";
import { CAPTURE_SHORTCUT } from "./platform";
import { resolveInput } from "../../shared/address";
import { LocalFilePreview } from "./LocalFilePreview";
import { Composer, type ComposerHandle, type ComposerKeyContext } from "./Composer";
import { conversations } from "./conversations";
import { BROWSER_RUNNING_LABEL, conversationRows, errorPrompts, formatTokensExact, OUTCOME_LABEL, runningStatusLabel, TASK_RUNNING_LABEL, taskReplies, taskResults, type Entry } from "./agent-entries";
import { PageAttachment, PanelHead, PanelSearch, QueuedFollowUps, type ChatSuggestion } from "./agent-panel-parts";
import type { EntryView, StepView } from "./agent-panel-entry-view";
import { useRegenMenu } from "./agent-panel-regen-menu";
import { useEntryViewState } from "./agent-panel-view-state";
import { useConversationLog } from "./agent-panel-log";
import { ReferencePickerPanel, useReferencePicker } from "./agent-panel-references";
import { useTurnActions } from "./agent-panel-turns";
import { useComposerDraft } from "./agent-panel-draft";
import { usePromptSender } from "./agent-panel-send";
import { useAgentBridge, useModeSwitch } from "./agent-panel-bridge";
import { usePageActions } from "./agent-panel-page";
import { useScreenshotCapture } from "./agent-panel-screenshot";
import { useLocalPreview } from "./agent-panel-preview";
import { useNewTabMark } from "./agent-panel-mark";
import { AgentThread } from "./agent-panel-thread";
import { ComposerActions, ComposerBar } from "./agent-panel-composer";
import { resolveModelName, useModelCatalog } from "./ModelCatalogClient";
import type { ModelSelectionView } from "./ModelSwitcher";
import { ProjectPicker } from "./ProjectPicker";
import type { PageContextActionContribution } from "./product-plugin-host/ProductUi";
import productLogo from "./assets/product-logo.png";

const SEARCH_MODIFIER = navigator.platform.startsWith("Mac") ? "Meta" : "Control";
const SEARCH_SUGGEST_DELAY_MS = 250;
/** How long the chat-mode "still generating" hint stays in the status row (Tabbit's transient toast). */
const BUSY_HINT_MS = 3_000;
const BUSY_HINT_TEXT = t("正在生成中，请稍后尝试", "Still generating. Try again shortly.");
const NEW_TAB_PLACEHOLDER: Record<AgentMode, string> = {
  local: t("描述要处理的网页或本地任务", "Describe the web page or local task to handle"),
  chat: t("与选中的模型对话", "Chat with the selected model"),
};
const NEW_TAB_PLACEHOLDERS: Record<AgentMode, readonly string[]> = {
  local: [
    NEW_TAB_PLACEHOLDER.local,
    t("总结打开的网页，整理成一份报告", "Summarize the open pages into a report"),
    t("打开几个网页，对比后整理成表格", "Open a few pages, compare them and build a table"),
    t("把本地文件夹的资料汇总成 HTML", "Turn the files in a local folder into one HTML page"),
    t("输入 @ 引用网页、标签页或文件", "Type @ to reference pages, tabs or files"),
  ],
  chat: [
    NEW_TAB_PLACEHOLDER.chat,
    t("输入 @ 引用网页或标签页", "Type @ to reference a page or tab"),
    t("打开一个网址，读完再总结", "Open a page, read it, then summarize"),
    t("对比两个标签页的内容", "Compare what two tabs say"),
    t("输入关键词，搜索或直接对话", "Type keywords to search, or just chat"),
  ],
};



export interface AgentPanelHandle {
  /** Enter a stored conversation and resume its session on the next prompt. */
  continueConversation(conversation: ConversationDetail): void;
  /** Shows a conversation that is still in memory (e.g. running in the background). */
  showConversation(id: string): void;
  /** Drops the deleted session file's conversation from view and starts a fresh draft. */
  dropSession(sessionFile: string): void;
  /** Applies a title set in the history list to the in-memory conversation of that session file. */
  retitle(sessionFile: string | null | undefined, title: string): void;
  /** Focus after the parent has dismissed any overlay. */
  focusComposer(): void;
  captureScreenshot(onError: (message: string) => void, onAttached: () => void): void;
  /** Starts a fresh draft; the session surface keeps this action inside its sidebar. */
  newConversation(): void;
  /** Opens the in-conversation search; the session surface keeps this action inside its sidebar. */
  openSearch(): void;
  /** Carries this surface's live conversation and unsubmitted editor content to the other surface. */
  transferState(): AgentPanelTransfer | null;
  restoreTransfer(transfer: AgentPanelTransfer, focus?: boolean): void;
}

// The sidebar follows the conversation tail only while the reader is at the bottom.
export const AgentPanel = forwardRef<
  AgentPanelHandle,
  { activeTab?: TabSummary; modelView: ModelSelectionView | null; agentBackend?: { id: string; model: string } | null; onModelSave: (patch: ModelSelectionUpdate) => Promise<void>; onOpenSettings: () => void; variant?: "sidebar" | "newTab"; historyOpen: boolean; onToggleHistory: (trigger: HTMLButtonElement) => void; onPromptSent: () => void; inert?: boolean; pageContextActions?: readonly PageContextActionContribution[]; floating?: boolean; onSwitchFloating?: () => void; onCloseFloating?: () => void }
>(function AgentPanel({ activeTab, modelView, agentBackend, onModelSave, onOpenSettings, variant = "sidebar", historyOpen, onToggleHistory, onPromptSent, inert = false, pageContextActions, floating = false, onSwitchFloating, onCloseFloating }, ref) {
  // Entries and usage come from the conversation on screen; other conversations keep recording
  // in the store while the panel shows this one (ADR 0020).
  const active = useSyncExternalStore(conversations.subscribe, conversations.active);
  const activeId = useSyncExternalStore(conversations.subscribe, conversations.activeId);
  const entries = active.entries;
  const rows = useMemo(() => conversationRows(entries, active.running), [entries, active.running]);
  const [state, setState] = useState<AgentState | null>(null);
  const [actionPending, setActionPending] = useState<"submit" | "reset" | "mode" | "search" | "open" | null>(null);
  const [stopPending, setStopPending] = useState(false);
  const [status, setStatus] = useState("");
  const [actionError, setActionError] = useState("");
  const [pageDetached, setPageDetached] = useState(false);
  const pageActionRef = useRef<{ id: string; scope: string; status: string } | null>(null);
  /** How long the chat-mode "still generating" hint stays in the status row (Tabbit's transient toast). */
  const busyHintTimer = useRef<number | null>(null);
  /** Drafts of queued prompts whose element references may go stale before they run. */
  const queuedElementDrafts = useRef(new Map<string, { conversationId: string; segments: ReturnType<ComposerHandle["snapshot"]> }>());
  /** Goal mode (ADR 0029): switched on by the user for the next prompt; local mode only. It goes back
   *  off once that prompt was accepted, so every goal is an explicit choice. */
  const [goalMode, setGoalMode] = useState(false);
  /** Which brain answers the next message (ADR 0040): the built-in pi session, or a local Agent CLI
   *  the settings page selected; the model that CLI runs its next turn with is the one saved beside
   *  it, and empty leaves the choice to the CLI itself. A phone conversation always stays on the
   *  built-in agent, whose path is the only one the companion protocol drives. */
  const backendSelection = agentBackend?.id && !active.companionId
    ? { id: agentBackend.id, ...(agentBackend.model ? { model: agentBackend.model } : {}) }
    : undefined;
  // Goal mode is a pi-agent feature; a backend chosen in settings has no such switch, so one left
  // on for the built-in agent must not come back when the settings page switches back.
  useEffect(() => { if (agentBackend?.id) setGoalMode(false); }, [agentBackend?.id]);
  const [initialRetry, setInitialRetry] = useState(0);
  const actionLock = useRef(false);
  const stopLock = useRef(false);
  const forkLock = useRef(false);
  const mounted = useRef(false);
  // Shown until the saved mode arrives over IPC; the profile default keeps a fresh install from
  // flashing the other mode's composer.
  const [mode, setModeState] = useState<AgentMode>(DEFAULT_AGENT_MODE);
  const [modeReady, setModeReady] = useState(false);
  const [projectPending, setProjectPending] = useState(false);
  const { usage, contextUsage } = active;
  const contextFill = contextUsage ? contextUsage.tokens / contextUsage.contextWindow : 0;
  const contextText = contextUsage
    ? t(`上下文已用 ${(contextFill * 100).toFixed(1)}% · 已用 ${formatTokensExact(contextUsage.tokens)} / ${formatTokensExact(contextUsage.contextWindow)} 词元`, `Context usage ${(contextFill * 100).toFixed(1)}% · ${formatTokensExact(contextUsage.tokens)} / ${formatTokensExact(contextUsage.contextWindow)} tokens`)
    : t("暂无上下文用量", "Context usage unavailable");
  const tokenTotals = t(`本对话累计 token：${formatTokensExact(usage.input)} in / ${formatTokensExact(usage.output)} out`, `Conversation token totals: ${formatTokensExact(usage.input)} in / ${formatTokensExact(usage.output)} out`);
  const tokenUsageText = `${contextText}\n${tokenTotals}`;
  const catalog = useModelCatalog();
  // Footer placeholder before a task announces its actual model: the current default selection.
  const defaultModelName = modelView ? resolveModelName(catalog.providers, modelView.customProviders, modelView.selectedModel) : "";
  const {
    nodeOverrides, fullOutputs, stageOverrides, setStageOverrides, runOverrides, setRunOverrides,
    groupOverrides, setGroupOverrides, copiedKey, now, toggleNode, toggleFullOutput, copyAnswer, resetEntryView,
  } = useEntryViewState({ entries, mounted, setActionError });
  const {
    regenMenuKey, setRegenMenuKey, regenMenuView, setRegenMenuView, regenMenuPointer, setRegenMenuPointer,
    regenMenuUp, regenMenuMaxH, regenMenuRef, regenTriggerRef, closeRegenMenu, openRegenModels, onRegenMenuKeyDown,
  } = useRegenMenu(activeId);
  const composerRef = useRef<ComposerHandle>(null);
  const {
    listRef, atBottom, setAtBottom, atBottomRef, onScroll, jumpToBottom,
    searchOpen, setSearchOpen, query, setQuery, needle, matches, visibleRows,
    searchInputRef, searchTriggerRef, openSearch, closeSearch,
  } = useConversationLog({ entries, rows, inert, composerRef });
  const { localPreviewPath, setLocalPreviewPath, openLocalFile, closeLocalFile } = useLocalPreview({ inert, composerRef });
  const screenshotLabel = t("截图对话", "Screenshot Chat");
  const screenshotShortcut = CAPTURE_SHORTCUT.text;
  const screenshotAvailable = variant === "sidebar" && !active.companionId && Boolean(activeTab && !activeTab.internalPage && !activeTab.navigationError);
  const urlActionRef = useRef<HTMLButtonElement>(null);
  const bingActionRef = useRef<HTMLButtonElement>(null);
  const focusedSeq = useRef(0);
  // The selection listener registers once; `inert` and the active tab are read through refs so
  // re-subscribing on every tab change (and its brief unsubscribe window) is unnecessary.
  const inertRef = useRef(inert);
  inertRef.current = inert;
  const activeTabIdRef = useRef<string | undefined>(activeTab?.id);
  activeTabIdRef.current = activeTab?.id;
  // Replays ask for the composer in an effect: the drawer that triggered them unmounts in the same
  // commit and would otherwise take focus back as it goes away.
  const [focusSeq, setFocusSeq] = useState(0);
  /** Asks for the composer in an effect, so an overlay that closes in the same commit cannot take focus back. */
  const requestComposerFocus = useCallback(() => setFocusSeq((seq) => seq + 1), []);

  useEffect(() => {
    if (!focusSeq || inert || focusedSeq.current === focusSeq) return;
    // Next frame: the history drawer closes in the same commit as replay and can still own focus.
    const before = document.activeElement;
    const frame = requestAnimationFrame(() => {
      // Marked handled even when focus moved on, so a later re-run cannot steal it back.
      focusedSeq.current = focusSeq;
      // A frame can land late on a loaded machine, after the column was reopened and a row took
      // the keyboard (unpinning moves focus with the row): whatever holds it then keeps it. The
      // composer only steps in when focus stayed where it was, or fell to the page body with the
      // element that had it.
      const focused = document.activeElement;
      if (focused !== before && focused !== document.body) return;
      composerRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusSeq, inert]);

  useEffect(() => {
    if (variant !== "newTab" || inert) return;
    const frame = requestAnimationFrame(() => {
      // A page view may have taken the native keyboard by the time this runs (the address bar just
      // opened a foreground tab): the composer autofocus must not steal it back.
      if (!document.hasFocus()) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== document.body && !focused.closest(".sidebar")) return;
      composerRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [variant, inert]);

  /** The conversation on screen, which may still be catching up with the store's active one. */
  const shownId = useRef(activeId);
  const composer = useComposerDraft({ composerRef, shownId, setActionError });
  const {
    input, attachments, hasReferences, pastedFilePaths, completions, composerActionsDismissed, composerComposing,
    setCompletions, setComposerActionsDismissed, setComposerComposing, setPastedFilePaths, composerChange,
    restoreDraft, saveDraft, draftFor, takeDraftError, clearDraft,
  } = composer;
  const { capturingScreenshot, captureScreenshot } = useScreenshotCapture({
    activeTabId: activeTab?.id, attachmentCount: attachments.length, composerRef, mountedRef: mounted,
    activeTabIdRef, setActionError, requestComposerFocus,
  });
  /** Tabbit's chat-mode busy hint: the draft stays in the editor and the status row says to try
   * later; the note clears itself unless a newer status replaced it meanwhile. */
  const showBusyHint = () => {
    setStatus(BUSY_HINT_TEXT);
    if (busyHintTimer.current !== null) window.clearTimeout(busyHintTimer.current);
    busyHintTimer.current = window.setTimeout(() => {
      busyHintTimer.current = null;
      if (mounted.current) setStatus((current) => current === BUSY_HINT_TEXT ? "" : current);
    }, BUSY_HINT_MS);
  };
  /** Drops a pending busy hint, so a re-read of the agent state does not leave it behind. */
  const clearBusyHint = useCallback(() => {
    if (busyHintTimer.current !== null) window.clearTimeout(busyHintTimer.current);
    busyHintTimer.current = null;
  }, []);
  useAgentBridge({
    composerRef, mountedRef: mounted, inertRef, activeTabIdRef, pageActionRef, stopLockRef: stopLock, queuedElementDrafts,
    restoreDraft, clearBusyHint, initialRetry, setState, setModeState, setModeReady, setStatus, setActionError, setStopPending,
  });

  /** Conversation-independent view state is reset whenever another conversation comes on screen. */
  const resetViewState = useCallback((status: string) => {
    setStatus(status);
    setActionError("");
    setStopPending(false);
    stopLock.current = false;
    resetEntryView();
    // The preview belongs to the conversation on screen, as the expanded table dialog belongs to its
    // message row: another conversation coming on screen closes it.
    setLocalPreviewPath(null);
    setSearchOpen(false);
    setPageDetached(false);
    setQuery("");
    setCompletions(null);
    atBottomRef.current = true;
    setAtBottom(true);
  }, [atBottomRef, resetEntryView, setAtBottom, setCompletions, setLocalPreviewPath, setQuery, setSearchOpen]);

  /** The prompt mode the next send would run with: the conversation's sticky mode, or the switch's
   * current position while the conversation has none. It decides whether the chip's unbind button
   * exists at all: only a local task borrows the source tab and carries sourcePage metadata (chat's
   * page context comes from the agent's read-only tools, so there is no grant to revoke). */
  const promptModeNow = active.mode ?? mode;
  /** Every reason the panel refuses input, except the local path picker the reference picker owns. */
  const busyInputs = actionPending !== null || state === null || !modeReady || !active.projectReady || projectPending;
  const {
    tabPicker, setTabPicker, pickingPaths, triggerRef: referenceTriggerRef, referenceLabel, panel: referencePanel,
    openTabPicker, closeTabPicker, referenceCount, addReferences,
  } = useReferencePicker({ busy: busyInputs, inert, promptModeNow, activeId, mounted, shownId, composerRef, setActionError });
  const busy = busyInputs || pickingPaths;
  const {
    pageAction, pageActionEnabled, pageActionScope, pageActionStatus,
    beginPageAction, finishPageAction, reportError: reportPageActionError, resetPageActions,
  } = usePageActions({
    activeId, activeTab, pageContextActions, variant, inert, running: active.running, busy, pageDetached, promptModeNow,
    composerComposing, composerRef, actionLockRef: actionLock, pageActionRef, referenceCount, addReferences, setActionError, setTabPicker,
  });
  const { chooseMode } = useModeSwitch({
    active, activeId, mode, busy, running: active.running, actionLockRef: actionLock, mountedRef: mounted, inert,
    composerRef, setActionPending, setActionError,
  });
  const {
    submit, stop, removeQueued, steerQueued, openUrl, searchBing,
  } = usePromptSender({
    active, activeId, mode, variant, backendSelection, modelView, providers: catalog.providers,
    busy, running: active.running, actionPending, goalMode, setGoalMode, pageDetached,
    composer, composerRef, actionLockRef: actionLock, stopLockRef: stopLock, pageActionRef, mountedRef: mounted,
    atBottomRef, setAtBottom, queuedElementDrafts, showBusyHint,
    setActionPending, setActionError, setStatus, setStopPending, setQuery, setSearchOpen, onPromptSent,
  });
  const switchDraft = useCallback((id: string, nextStatus: string) => {
    const previous = composerRef.current?.snapshot()?.filter((segment) => segment.type !== "quote" || !segment.quote.live);
    if (previous) saveDraft(shownId.current, previous);
    shownId.current = id;
    resetPageActions();
    resetViewState(nextStatus);
    const error = takeDraftError(id);
    if (error) setActionError(error);
    setTabPicker(null);
    const saved = draftFor(id);
    if (saved) composerRef.current?.restore(saved);
    else clearDraft();
  }, [clearDraft, draftFor, resetPageActions, saveDraft, takeDraftError, resetViewState, setTabPicker]);
  useLayoutEffect(() => {
    if (shownId.current !== activeId) switchDraft(activeId, "");
  }, [activeId, switchDraft]);

  const {
    canFork, canRegenerate, forkFromReply, regenerateFromReply, retryFailedTurn, regenOptions,
  } = useTurnActions({
    active, activeId, mode, backendSelection, mounted, forkLockRef: forkLock, actionLockRef: actionLock, modelView, providers: catalog.providers,
    setActionError, switchDraft, focusComposer: requestComposerFocus, onPromptSent, atBottomRef, setAtBottom,
  });

  useImperativeHandle(ref, () => ({
    focusComposer() { requestComposerFocus(); },
    captureScreenshot(onError, onAttached) { void captureScreenshot(onError, onAttached); },
    continueConversation(conversation) {
      conversations.loadFromHistory(conversation);
      const outcome = conversation.turns.at(-1)?.outcome;
      switchDraft(conversations.activeId(), outcome ? OUTCOME_LABEL[outcome] : t("历史会话 · 未完成", "Saved conversation · unfinished"));
      requestComposerFocus();
    },
    /** Shows a conversation that is still in memory, typically one running in the background. */
    showConversation(id) {
      const snapshot = conversations.get(id);
      if (!snapshot) return;
      conversations.activate(id);
      switchDraft(id, !snapshot.running && snapshot.outcome ? OUTCOME_LABEL[snapshot.outcome] : "");
      requestComposerFocus();
    },
    /** The conversation on screen (or in a tab) was deleted from history: fall back to a fresh draft. */
    dropSession(sessionFile) {
      conversations.dropSession(sessionFile);
      switchDraft(conversations.activeId(), t("会话已删除", "Conversation deleted"));
    },
    retitle(sessionFile, title) {
      conversations.retitle(sessionFile, title);
    },
    newConversation() { newConversation(); },
    openSearch() { openSearch(); },
    transferState() {
      const transfer = conversations.transferSnapshot(activeId);
      if (transfer.snapshot.running && !transfer.snapshot.taskId) return null;
      return {
        snapshot: transfer.snapshot,
        draft: composerRef.current?.snapshot() ?? draftFor(activeId) ?? [],
        conversationId: activeId,
        eventCursor: transfer.eventCursor,
        pageDetached,
        goalMode,
        ...(activeTab?.id ? { sourceTabId: activeTab.id } : {}),
      };
    },
    restoreTransfer(transfer, focus = true) {
      const id = conversations.importTransfer(transfer.snapshot, transfer.sourceTabId, transfer.conversationId, transfer.eventsAfterCursor);
      saveDraft(id, transfer.draft as ReturnType<ComposerHandle["snapshot"]>);
      switchDraft(id, "");
      setPageDetached(transfer.pageDetached);
      setGoalMode(transfer.goalMode);
      if (focus) requestComposerFocus();
    },
  }));

  // A conversation that stopped (finished, cancelled or failed) while buffered events were replayed
  // still has to release Stop and show its outcome.
  const wasRunning = useRef(active.running);
  useEffect(() => {
    if (wasRunning.current && !active.running) {
      stopLock.current = false;
      setStopPending(false);
      setStatus(active.outcome ? OUTCOME_LABEL[active.outcome] : "");
    }
    wasRunning.current = active.running;
  }, [active.running, active.outcome]);

  // "Running" is per conversation: another one may keep working in the background.
  const running = active.running;
  const stickyMode = active.mode;
  /** A conversation is on screen: it has entries, a task is running, or it carries a session. */
  const conversationStarted = active.entries.length > 0 || active.running || Boolean(active.sessionFile) || active.fromHistory;
  /** The conversation's project is fixed from its first send on: the picker serves only empty
   * drafts, so a started conversation never re-points its project (or silently opens a new draft
   * beside the running one) by picking another one. Mirrors `selectProject`'s pristine-draft rule. */
  const projectLocked = conversationStarted;
  /** Once the conversation on screen has a sticky mode (F5), the pills speak for that
   * conversation: the pressed pill is the mode its next prompt runs in. Switching re-points the
   * sticky mode, so it takes effect on this conversation's next task, not only on future ones. */
  const draft = input.trim();
  // Tabbit parity (matrix N1): a URL typed into the new-tab composer navigates this tab instead of
  // becoming a task; the resolver is the same one the address bar uses. Attachments (or a chip's
  // spaces in the text) make it a task again.
  const hasPastedPaths = [...pastedFilePaths].some((path) => input.includes(path));
  const canSearchDraft = !hasReferences && !hasPastedPaths;
  const draftIsUrl = variant === "newTab" && canSearchDraft && !attachments.length && Boolean(draft) && resolveInput(draft, "bing").kind === "url";
  // The actions under the composer belong to the blank new tab (2026-12-28): once a conversation is
  // on screen the next draft is a follow-up, so the menu and its Bing suggestions stay away.
  const showComposerActions = variant === "newTab" && !conversationStarted && canSearchDraft && !tabPicker && Boolean(draft) && !composerActionsDismissed;
  const tabId = activeTab?.id;
  // 取消引用 (B-020) follows the attached page: switching the active tab attaches a new page with a
  // fresh grant, so a detached state must not silently drop the next page's context.
  useEffect(() => { setPageDetached(false); }, [tabId]);
  const suggests = showComposerActions && !inert && !composerComposing && actionPending === null;
  const suggestions = !composerComposing && completions?.tabId === tabId && completions?.draft === draft ? completions.rows : [];
  const statusText = stopPending ? t("正在停止 · 等待确认", "Stopping · waiting for confirmation")
    : actionPending === "submit" ? t("正在提交", "Submitting")
    : actionPending === "reset" ? t("正在新建对话", "Starting a new conversation")
    : actionPending === "mode" ? t("正在切换模式", "Switching modes")
    : actionPending === "search" ? t("正在打开搜索结果", "Opening search results")
    : actionPending === "open" ? t("正在打开网址", "Opening URL")
    : projectPending ? t("正在切换项目", "Switching projects")
    : !active.projectReady ? t("正在读取项目", "Loading project")
    : running ? status || runningStatusLabel(active.browserReceipts.values())
    : state === null || !modeReady ? (actionError ? t("状态读取失败", "Couldn't read the state") : t("正在读取状态与模式", "Loading state and mode"))
    : null;
  const showRunningDot = statusText === TASK_RUNNING_LABEL || statusText === BROWSER_RUNNING_LABEL;
  useEffect(() => {
    if (!suggests || !tabId) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void window.piBrowser.shell.newTabSearchSuggest(tabId, draft).then((rows) => {
        if (current) setCompletions({ tabId, draft, rows });
      }).catch(() => {
        if (current) setCompletions({ tabId, draft, rows: [] });
      });
    }, SEARCH_SUGGEST_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [setCompletions, suggests, tabId, draft]);

  // The active tab can change a render before the conversation switches. Use its own binding.
  const sessionTitle = tabId === undefined ? undefined : conversations.titleForTab(tabId);
  useEffect(() => {
    if (variant !== "newTab" || tabId === undefined || sessionTitle === undefined) return;
    void window.piBrowser.shell.setTabTitle(tabId, sessionTitle || null).catch(() => {});
  }, [variant, tabId, sessionTitle]);

  // A new conversation only switches the panel to an empty one; whatever is running keeps going
  // in the background and stays reachable from the history list (ADR 0020).
  const newConversation = () => {
    if (!active.running && !active.entries.length && !input && !attachments.length && !active.sessionFile) return;
    conversations.startDraft();
    switchDraft(conversations.activeId(), "");
    requestComposerFocus();
  };

  /** A blank chat's suggestion enters the composer as a capsule, so the prompt can be edited before it is sent. */
  const chooseSuggestion = (suggestion: ChatSuggestion) => {
    composerRef.current?.insertCapsule({ id: Date.now(), label: suggestion.label, icon: suggestion.icon, prompt: suggestion.prompt });
    composerRef.current?.focus();
  };

  /** Enter without Shift sends; on a URL-like draft it navigates this tab instead (Tabbit parity:
   * the new-tab composer is an address bar for URLs), and the modifier keeps forcing a search. */
  const composerEnter = (event: KeyboardEvent) => {
    if (event.repeat) return;
    if (variant === "newTab" && canSearchDraft && event.getModifierState(SEARCH_MODIFIER)) searchBing();
    else if (draftIsUrl) openUrl(resolveInput(draft, "bing").url);
    else submit();
  };

  const dismissComposerActions = (event: { preventDefault(): void; stopPropagation(): void }) => {
    event.preventDefault();
    event.stopPropagation();
    composerRef.current?.focus({ preventScroll: true });
    setComposerActionsDismissed(true);
  };

  /** Runs before the editor acts on a key; true keeps the key from it. Enter is handled by `composerEnter`. */
  const composerKeyDown = (event: KeyboardEvent, { isAtEnd, canStartReference }: ComposerKeyContext): boolean => {
    if (composerComposing || event.isComposing || event.keyCode === 229) return false;
    if (showComposerActions && event.key === "Escape") {
      dismissComposerActions(event);
      return true;
    }
    // A word boundary opens the picker; the @ inside an email address stays literal.
    if (!active.companionId && event.key === "@" && !event.ctrlKey && !event.metaKey && !event.altKey && canStartReference && !busy) {
      event.preventDefault();
      openTabPicker("mention");
      return true;
    }
    if (showComposerActions && event.key === "ArrowDown" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey &&
        isAtEnd && !(draftIsUrl ? urlActionRef : bingActionRef).current?.disabled) {
      event.preventDefault();
      (draftIsUrl ? urlActionRef : bingActionRef).current?.focus();
      return true;
    }
    return false;
  };

  const composerActionsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      dismissComposerActions(event);
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[index + (event.key === "ArrowUp" ? -1 : 1)];
    if (next) next.focus();
    else if (event.key === "ArrowUp") composerRef.current?.focus({ preventScroll: true });
  };

  const page = activeTab?.url && activeTab.url !== "about:blank" ? activeTab : undefined;
  const pageTitle = page?.title || page?.url;
  const visiblePageActions = page && pageActionEnabled ? pageContextActions?.filter((item) => item.matches(page.url)) : undefined;

  const newTabEmpty = variant === "newTab" && entries.length === 0;
  const { markRef, markSettled } = useNewTabMark({ newTabEmpty, tabId });
  // Tabbit shows 新对话 only while there is a conversation to leave: the blank new-tab surface and
  // the blank right panel (no entries, nothing running, no saved session) do not render it.
  const hasConversation = active.running || entries.length > 0 || Boolean(active.sessionFile);
  // The store's title is the first prompt, or the name the user gave the conversation in history; a
  // failed first prompt leaves the title behind without a user row, which keeps the plain title.
  const firstPrompt = entries.find((entry) => entry.kind === "user");
  const conversationTitle = (firstPrompt && active.title) || firstPrompt?.text || t("新对话", "New chat");

  const replyPrompts = useMemo(() => taskReplies(entries), [entries]);
  const errorTurns = useMemo(() => errorPrompts(entries), [entries]);
  // Agent rows of turns that ran in local mode: only those turn a local-file link into a preview
  // button, as in Tabbit, where file links exist in local-task messages only. A turn whose mode is
  // not recorded yet (its metadata has not arrived) follows the conversation's current mode.
  const localAgentKeys = useMemo(() => {
    const keys = new Set<number>();
    let turnMode: AgentMode | undefined;
    for (const entry of entries) {
      if (entry.prompt) turnMode = entry.prompt.mode;
      else if (entry.kind === "agent" && (turnMode ?? active.mode ?? mode) === "local") keys.add(entry.key);
    }
    return keys;
  }, [entries, active.mode, mode]);
  const runningPrompt = active.running ? entries.findLast((entry) => entry.prompt) : undefined;
  // The result row that closes a finished turn shares its reply's footer line with the time
  // (`完成 · 42s ; 今天 17:21`). A turn still running, a search that hides rows and a reply folded
  // into the execution group keep the row on its own.
  const closingResults = useMemo(() => taskResults(entries), [entries]);
  const footerResults = useMemo(() => {
    const merged = new Map<number, Entry>();
    if (matches) return merged;
    for (const row of rows) {
      if (row.kind !== "entry" || row.groupKey !== undefined || row.entry.kind !== "agent") continue;
      const prompt = replyPrompts.get(row.entry.key);
      if (!prompt || prompt === runningPrompt) continue;
      const result = closingResults.get(prompt.key);
      if (result) merged.set(row.entry.key, result);
    }
    return merged;
  }, [rows, replyPrompts, closingResults, runningPrompt, matches]);
  const footerResultKeys = useMemo(() => new Set([...footerResults.values()].map((result) => result.key)), [footerResults]);

  const openGroups = new Set(rows.flatMap((row) => row.kind === "execution" && (groupOverrides.get(row.key) ?? row.running) ? [row.key] : []));
  const groupIsOpen = (key: number) => openGroups.has(key);

  /** What a row needs from the panel: the state it draws and the actions it can trigger. The
   * markup itself lives in agent-panel-entry-view.tsx, so the panel only decides what is on screen. */
  const entryView: EntryView = {
    conversationModel: active.model,
    defaultModelName,
    copiedKey,
    replyPrompts,
    footerResults,
    footerResultKeys,
    errorTurns,
    runningPrompt,
    localAgentKeys,
    nodeOverrides,
    running,
    busy,
    regenMenuKey,
    regenMenuView,
    regenMenuUp,
    regenMenuPointer,
    regenMenuMaxH,
    regenMenuRef,
    regenTriggerRef,
    regenOptions,
    backendSelection,
    mounted,
    copyAnswer,
    toggleNode,
    canFork,
    canRegenerate,
    retryFailedTurn,
    forkFromReply,
    regenerateFromReply,
    openLocalFile,
    closeRegenMenu,
    openRegenModels,
    setRegenMenuKey,
    setRegenMenuView,
    setRegenMenuPointer,
    setActionError,
    onRegenMenuKeyDown,
  };
  const stepView: StepView = {
    nodeOverrides,
    fullOutputs,
    runOverrides,
    stageOverrides,
    now,
    toggleNode,
    toggleFullOutput,
    setRunOverrides,
    setStageOverrides,
  };

  return (
    <div className={`agent-panel ${promptModeNow === "local" ? "local" : ""} ${variant === "newTab" ? "new-tab" : ""} ${newTabEmpty ? "empty" : ""} ${variant === "newTab" && historyOpen ? "history-column-open" : ""} ${floating ? "floating" : ""}`} data-panel-mode={floating ? "floating" : "docked"} inert={inert}>
      <PanelHead
        variant={variant}
        newTabEmpty={newTabEmpty}
        historyOpen={historyOpen}
        onToggleHistory={onToggleHistory}
        hasConversation={hasConversation}
        onNewConversation={newConversation}
        searchOpen={searchOpen}
        onOpenSearch={openSearch}
        onCloseSearch={closeSearch}
        searchTriggerRef={searchTriggerRef}
        conversationTitle={conversationTitle}
        floating={floating}
        transferDisabled={active.running && !active.taskId}
        onSwitchFloating={onSwitchFloating}
        onCloseFloating={onCloseFloating}
      />
      {searchOpen ? (
        <PanelSearch
          query={query}
          onQueryChange={setQuery}
          matchCount={matches ? matches.size : null}
          inputRef={searchInputRef}
          onClose={closeSearch}
        />
      ) : null}
      <AgentThread
        taskId={active.taskId ?? undefined}
        listRef={listRef}
        onScroll={onScroll}
        matches={matches}
        hasEntries={entries.length > 0}
        showSuggestions={entries.length === 0 && !needle && variant === "sidebar" && promptModeNow === "chat"}
        onChooseSuggestion={chooseSuggestion}
        rows={visibleRows}
        groupIsOpen={groupIsOpen}
        entryView={entryView}
        stepView={stepView}
        now={now}
        setGroupOverrides={setGroupOverrides}
        searchOpen={searchOpen}
        atBottom={atBottom}
        onJumpToBottom={jumpToBottom}
        onClearSearch={() => { setQuery(""); searchInputRef.current?.focus(); }}
      />
      <div className="agent-composer">
        {newTabEmpty ? <div key={tabId} className={`new-tab-mark ${markSettled ? "settled" : ""}`} aria-hidden="true">
          <img ref={markRef} src={productLogo} alt="" width="72" height="72" />
        </div> : null}
        {statusText ? (
          <div className="agent-status-row" role="status" aria-atomic="true">
            <span className="agent-status">
              {showRunningDot ? <span className="agent-status-dot" aria-hidden="true" /> : null}
              {statusText}
            </span>
          </div>
        ) : null}
        {actionError ? <p className="agent-action-error" role="alert">{actionError}</p> : null}
        {actionError && (state === null || !modeReady) ? (
          <button className="chip" onClick={() => { setActionError(""); setInitialRetry((seq) => seq + 1); }}>{t("重试读取状态", "Retry reading state")}</button>
        ) : null}
        <QueuedFollowUps queue={active.queue} onSteer={steerQueued} onRemove={removeQueued} />
        <div className="agent-input">
          {/* Project strip: the input card's top row (Tabbit 2.2.29.0's `data-home-task-bar`, live
              CDP 2026-12-30: 6px padding, 30px min height, bleeding to the card's edges, and no
              environment label, tint or hairline in either surface — Tabbit's 本地 label belongs
              to its active-task composer, not to this draft row). Displayed in local mode only,
              like Tabbit — hidden via CSS because this picker owns the project registry
              bootstrap. */}
          <div className="composer-project-row">
            <ProjectPicker
              project={active.project}
              disabled={busy}
              locked={projectLocked}
              surface={variant === "newTab" ? "newTab" : "sidebar"}
              onError={setActionError}
              onPendingChange={setProjectPending}
              onSelected={() => {
                resetViewState("");
                requestComposerFocus();
              }}
            />
          </div>
          {page && pageTitle && !active.companionId ? (
            <PageAttachment
              page={page}
              title={pageTitle}
              detached={pageDetached}
              onToggleDetached={() => setPageDetached((detached) => !detached)}
              status={pageActionStatus}
              actions={visiblePageActions}
              activeActionId={pageAction?.id}
              activeScope={pageAction?.scope}
              scope={pageActionScope}
              mode={promptModeNow}
              onBegin={beginPageAction}
              onFinish={finishPageAction}
              onReportError={reportPageActionError}
            />
          ) : null}
          <Composer
            ref={composerRef}
            placeholder={running ? t("执行中…可先写下来", "Running… you can write your next message now") : variant === "newTab" ? (newTabEmpty ? NEW_TAB_PLACEHOLDER[promptModeNow] : t("继续提问", "Ask a follow-up")) : screenshotAvailable ? t("在页面划词，或截图提问", "Select text on the page, or ask with a screenshot") : t("输入任务，或问问当前页面", "Enter a task, or ask about the current page")}
            placeholderCycle={variant === "newTab" && newTabEmpty && !running ? NEW_TAB_PLACEHOLDERS[promptModeNow] : undefined}
            ariaKeyshortcuts={variant === "newTab" ? `Enter ${SEARCH_MODIFIER}+Enter` : "Enter"}
            onChange={composerChange}
            onPasteFilePaths={(paths) => setPastedFilePaths((previous) => new Set([...previous, ...paths]))}
            onEnter={composerEnter}
            onKeyDown={composerKeyDown}
            onOverflow={(count) => setActionError(t(`一次最多发送 9 张图片，其余 ${count} 张未添加。`, `You can send up to 9 images at once. The other ${count} were not added.`))}
            onReadFailure={() => setActionError(t("读取粘贴的图片失败，请重新粘贴。", "Couldn't read the pasted image. Paste it again."))}
            onTooLarge={(limitMb) => setActionError(t(`图片超过 ${limitMb} MB，未添加。`, `The image exceeds ${limitMb} MB and was not added.`))}
            onFocus={() => setComposerActionsDismissed(false)}
            onBlur={() => setComposerComposing(false)}
            onCompositionStart={() => {
              setComposerComposing(true);
              setCompletions(null);
            }}
            onCompositionEnd={() => setComposerComposing(false)}
          />
          {tabPicker ? <ReferencePickerPanel {...referencePanel} /> : null}
          {/* One toolbar language on the blank tab, session page and sidebar: the same reference,
              mode, model and primary-action positions at every width. The project strip lives above
              the editor (Tabbit's composer header), not in this bar. */}
          <ComposerBar
            companion={Boolean(active.companionId)}
            tabPicker={tabPicker}
            referenceLabel={referenceLabel}
            referencePanelId={referencePanel.id}
            referenceTriggerRef={referenceTriggerRef}
            onToggleReferencePicker={() => tabPicker ? closeTabPicker() : openTabPicker("toolbar")}
            busy={busy}
            running={running}
            mode={stickyMode ?? mode}
            onChooseMode={chooseMode}
            promptModeNow={promptModeNow}
            backendSelection={backendSelection}
            goalMode={goalMode}
            onToggleGoalMode={() => setGoalMode((on) => !on)}
            modelView={modelView}
            onOpenSettings={onOpenSettings}
            onModelSave={onModelSave}
            onModelError={setActionError}
            tokenUsage={{ visible: Boolean(contextUsage || usage.input + usage.output > 0), text: tokenUsageText, fill: contextFill, key: activeId }}
            screenshot={{ available: screenshotAvailable, label: screenshotLabel, ariaKeyshortcuts: CAPTURE_SHORTCUT.aria, shortcut: screenshotShortcut, busy: capturingScreenshot, onCapture: () => void captureScreenshot() }}
            stopPending={stopPending}
            onStop={() => void stop()}
            send={{ enabled: Boolean(draft || attachments.length) && !busy && !pageActionStatus, ariaKeyshortcuts: draftIsUrl ? undefined : "Enter", onSubmit: submit }}
          />
          {showComposerActions ? (
            <ComposerActions
              draft={draft}
              draftIsUrl={draftIsUrl}
              suggestions={suggestions}
              busy={busy}
              actionPending={actionPending !== null}
              urlActionRef={urlActionRef}
              bingActionRef={bingActionRef}
              searchModifier={SEARCH_MODIFIER}
              onKeyDown={composerActionsKeyDown}
              onOpenUrl={() => openUrl(resolveInput(draft, "bing").url)}
              onSubmit={submit}
              onSearch={searchBing}
              onFocusComposer={() => composerRef.current?.focus({ preventScroll: true })}
            />
          ) : null}
        </div>
      </div>
      {localPreviewPath ? <LocalFilePreview key={localPreviewPath} path={localPreviewPath} onClose={closeLocalFile} /> : null}
    </div>
  );
});
