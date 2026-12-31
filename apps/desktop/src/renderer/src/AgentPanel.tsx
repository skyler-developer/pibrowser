import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { TabFavicon } from "@pibrowser/plugin-sdk";
import { DEFAULT_AGENT_MODE, ELEMENT_REFERENCE_DETACHED, ELEMENT_REFERENCE_STALE, MAX_PROMPT_IMAGES, MAX_PROMPT_REFERENCES, type AgentMode, type AgentState, type AreaCaptureResult, type ConversationDetail, type ModelSelectionUpdate, type ProjectRef, type PromptImage, type PromptReference, type TabSummary } from "../../shared/ipc";
import { t } from "./ui-text";
import { CAPTURE_SHORTCUT, IS_MAC } from "./platform";
import { resolveInput } from "../../shared/address";
import { copyText, Markdown } from "./Markdown";
import { LocalFilePreview } from "./LocalFilePreview";
import { Composer, segmentsHtml, segmentsMarkup, type ComposerHandle, type ComposerImage, type ComposerKeyContext, type ComposerReference, type ComposerValue } from "./Composer";
import { conversations, type QueuedPrompt } from "./conversations";
import { agentErrorText, BROWSER_RUNNING_LABEL, conversationRows, errorPrompts, formatClock, formatDuration, formatTokensExact, isVisibleStep, MODE_LABEL, OUTCOME_LABEL, recentOutput, runLabel, runningStatusLabel, runsOf, STAGE_LABEL, stageStatusLabel, stepKind, TASK_RUNNING_LABEL, taskReplies, taskResults, toolCommand, toolStatusLabel, type ConversationRow, type Entry, type StageRow, type StepKind } from "./agent-entries";
import { imageOnlyText } from "./image-only-text";
import { modelAcceptsImages, resolveModelName, useModelCatalog } from "./ModelCatalogClient";
import { ModelSwitcher, type ModelSelectionView } from "./ModelSwitcher";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import { ProjectPicker } from "./ProjectPicker";
import type { PageContextActionContribution } from "./product-plugin-host/ProductUi";
import { UserElementReferences, UserImages } from "./UserImages";
import productLogo from "./assets/product-logo.png";

const SEARCH_MODIFIER = navigator.platform.startsWith("Mac") ? "Meta" : "Control";
/** Where a deliverable card reveals its file: Finder on macOS, the folder manager elsewhere. */
const REVEAL_ACTION = IS_MAC ? t("在 Finder 中显示", "Show in Finder") : t("在文件夹中显示", "Show in folder");
const revealCardLabel = (name: string) => IS_MAC
  ? t(`在 Finder 中显示 ${name}`, `Show ${name} in Finder`)
  : t(`在文件夹中显示 ${name}`, `Show ${name} in folder`);
const revealFailedText = (name: string) => IS_MAC
  ? t(`无法在 Finder 中显示 ${name}，请检查文件是否仍存在。`, `Could not show ${name} in Finder. Check that the file still exists.`)
  : t(`无法在文件夹中显示 ${name}，请检查文件是否仍存在。`, `Could not show ${name} in folder. Check that the file still exists.`);
const SEARCH_SUGGEST_DELAY_MS = 250;
/** How long the chat-mode "still generating" hint stays in the status row (Tabbit's transient toast). */
const BUSY_HINT_MS = 3_000;
const BUSY_HINT_TEXT = "正在生成中，请稍后尝试";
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
const staleElementText = () => t("无法确认引用的元素。请移除失效引用，再重新点选。", "Couldn't verify the referenced element. Remove the stale reference and pick it again.");
const detachedElementText = () => t("请恢复当前页引用，或移除元素引用后再发送。", "Restore the current page reference or remove the element references before sending.");

function markStaleReferences(segments: ReturnType<ComposerHandle["snapshot"]>, nodeIds: readonly string[]) {
  return segments.map((segment) => segment.type === "reference" && segment.reference.type === "element" && nodeIds.includes(segment.reference.element.nodeId)
    ? { ...segment, reference: { ...segment.reference, stale: true as const } } : segment);
}
// Tabbit 2.1.39 侧栏推荐胶囊的原文（2026-12-19 CDP 实测，推荐接口与内置文案）；换行保留，单行预览里按空白折叠。
const CHAT_SUGGESTIONS = [
{ label: "总结", icon: "summary", prompt: "请阅读当前网页内容，扮演一位高效的信息分析师进行总结。\n请输出：\n1. 核心主旨：用一句话概括这篇文章/页面讲了什么。\n2. 关键要点：提取 3-5 个最重要的信息点，使用无序列表展示。\n3. 结论/建议：如果有，简述作者的结论或对读者的建议。\n要求：语言精炼、客观中立，便于我快速获取信息。" },
{ label: "解释", icon: "explain", prompt: "请用通俗易懂、简单直白的语言解释当前选中的内容（如果未选中文本，则解释当前页面的核心概念）。\n要求：\n1. 拆解术语：避免堆砌专业词汇，将复杂概念转化为大白话。\n2. 举例说明：如果概念抽象，请使用生活中的类比或具体例子辅助说明。\n3. 背景补充：简要说明这个概念通常用在什么场景下。" },
{ label: "润色", icon: "polish", prompt: "你是一位专业的文字编辑。请对我输入的这段文本进行润色和优化。\n请执行以下操作：\n1. 纠错：修正错别字、标点符号及语法错误。\n2. 优化：调整句子结构，使其朗朗上口，逻辑更通顺，表达更清晰。\n3. 风格：保持原意不变，提升文字的专业感和可读性。请直接输出润色后的最终版本。" },
] as const;

type UserChip = { kind: "capsule"; label: string; icon: PanelIconName; text: string } | { kind: "selection"; label: string; text: string };

/** The chips a user row shows for a capsule prompt: read from the row's `capsuleMarkup`, in order —
 * the capsule, then each selection quote sent beside it (Tabbit's user row shows both as chips,
 * never the prompt text). Rows without capsule chips render their text as before. */
function capsuleChips(markup: string | undefined): { chips: UserChip[]; text: string } | null {
  if (!markup) return null;
  const doc = new DOMParser().parseFromString(markup, "text/html");
  const chips: UserChip[] = [];
  for (const element of doc.querySelectorAll("pibrowser-reference")) {
    const type = element.getAttribute("data-type");
    const label = element.getAttribute("data-title") ?? "";
    const text = element.textContent ?? "";
    if (type === "capsule") chips.push({ kind: "capsule", label, icon: (element.getAttribute("data-icon") ?? "summary") as PanelIconName, text });
    else if (type === "selection") chips.push({ kind: "selection", label, text });
    else if (type === "file" || type === "folder") {
      element.replaceWith(text);
      continue;
    }
    element.remove();
  }
  if (!chips.length) return null;
  return { chips, text: (doc.body.textContent ?? "").trim() };
}

/** A user row's capsule prompt: the capsule chip, the quoted selections as truncated chips, then any
 * text typed beside them. */
function userCapsulesView(chips: UserChip[], text: string) {
  return (
    <>
      <div className="user-capsules">
        {chips.map((chip, index) => chip.kind === "capsule"
          ? <span key={index} className="user-capsule-chip" title={chip.text}><PanelIcon name={chip.icon} />{chip.label}</span>
          : <span key={index} className="user-capsule-chip user-capsule-selection" title={`${chip.label}\n${chip.text}`}>{chip.text}</span>)}
      </div>
      {text ? <Markdown text={text} /> : null}
    </>
  );
}

/** 11px file badge: the extension (or a generic glyph) instead of an emoji icon. */
function fileBadge(name: string): string {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  return ext ? ext.toUpperCase().slice(0, 4) : "文件";
}

/** The page a selection came from, as the quote chip's origin label. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** The glyph a node's toggle leads with, by what the call does; anything unknown reads as a page. */
const TOOL_ICON: Record<string, PanelIconName> = {
  bash: "terminal",
  powershell: "terminal",
  read: "file",
  write: "file",
  edit: "file",
  browser: "globe",
  browser_js: "globe",
  list_tabs: "globe",
  page_goto: "globe",
  page_click: "globe",
  page_click_link: "globe",
  page_fill: "globe",
  page_type: "globe",
  page_press: "globe",
  page_select_option: "globe",
  page_hover: "globe",
  page_scroll: "globe",
  page_scroll_into_view: "globe",
  page_keyboard_type: "globe",
  page_key_press: "globe",
  page_inner_text: "globe",
  page_read: "globe",
  page_markdown: "globe",
  page_wait_for: "globe",
  page_screenshot: "globe",
  page_evaluate: "globe",
  web_search: "search",
};

/** The glyph a stage row leads with, by what its steps did. */
const STAGE_ICON: Record<StepKind, PanelIconName> = {
  browse: "globe",
  command: "terminal",
  read: "file",
  write: "file",
  search: "search",
  other: "page",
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
}

// The sidebar follows the conversation tail only while the reader is at the bottom.
export const AgentPanel = forwardRef<
  AgentPanelHandle,
  { activeTab?: TabSummary; modelView: ModelSelectionView | null; agentBackend?: { id: string; model: string } | null; onModelSave: (patch: ModelSelectionUpdate) => Promise<void>; onOpenSettings: () => void; variant?: "sidebar" | "newTab"; historyOpen: boolean; onToggleHistory: (trigger: HTMLButtonElement) => void; onPromptSent: () => void; inert?: boolean; pageContextActions?: readonly PageContextActionContribution[] }
>(function AgentPanel({ activeTab, modelView, agentBackend, onModelSave, onOpenSettings, variant = "sidebar", historyOpen, onToggleHistory, onPromptSent, inert = false, pageContextActions }, ref) {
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
  /** The local file whose preview is open, and the file link that opened it, so closing the
   *  preview hands focus back to that link. */
  const [localPreviewPath, setLocalPreviewPath] = useState<string | null>(null);
  const localPreviewTrigger = useRef<HTMLElement | null>(null);
  const openLocalFile = useCallback((path: string, trigger: HTMLElement) => {
    localPreviewTrigger.current = trigger;
    setLocalPreviewPath(path);
  }, []);
  const closeLocalFile = useCallback(() => {
    setLocalPreviewPath(null);
    const trigger = localPreviewTrigger.current;
    if (trigger?.isConnected) { trigger.focus({ preventScroll: true }); return; }
    // The link is gone with its reply (the conversation moved on): the composer is the nearest
    // logical place, so focus does not fall back to the document body.
    composerRef.current?.focus({ preventScroll: true });
  }, []);
  const busyHintTimer = useRef<number | null>(null);
  const [pageDetached, setPageDetached] = useState(false);
  const [pageAction, setPageAction] = useState<{ id: string; scope: string; status: string } | null>(null);
  const pageActionRef = useRef<typeof pageAction>(null);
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
  const [input, setInput] = useState("");
  // The draft lives in the composer; `input` and `attachments` mirror what it reports.
  const [attachments, setAttachments] = useState<ComposerImage[]>([]);
  const [tabPicker, setTabPicker] = useState<"toolbar" | "mention" | null>(null);
  const [referenceTabs, setReferenceTabs] = useState<TabSummary[]>([]);
  const [referenceScope, setReferenceScope] = useState<"all" | "tabs">("all");
  const [referenceQuery, setReferenceQuery] = useState("");
  const [referenceIndex, setReferenceIndex] = useState(0);
  const [hasReferences, setHasReferences] = useState(false);
  const [pickingPaths, setPickingPaths] = useState(false);
  const pendingPathPicker = useRef(false);
  const tabPickerId = useId();
  const [tabPickerBelow, setTabPickerBelow] = useState(false);
  const [tabPickerMaxHeight, setTabPickerMaxHeight] = useState(280);
  const [composerActionsDismissed, setComposerActionsDismissed] = useState(false);
  const [composerComposing, setComposerComposing] = useState(false);
  // A system file paste is local context. Keep its full path out of remote search suggestions,
  // including after editing the surrounding text or restoring a draft from another tab.
  const [pastedFilePaths, setPastedFilePaths] = useState<ReadonlySet<string>>(new Set());
  const [completions, setCompletions] = useState<{ tabId: string; draft: string; rows: string[] } | null>(null);
  /** The tab whose idle mark the user has settled; the mark stays at rest on that tab only. */
  const [settledMarkTab, setSettledMarkTab] = useState<string>();
  const markRef = useRef<HTMLImageElement>(null);
  const { usage, contextUsage } = active;
  const contextFill = contextUsage ? contextUsage.tokens / contextUsage.contextWindow : 0;
  const contextText = contextUsage
    ? `${t("上下文已用 ", "Context usage ")}${(contextFill * 100).toFixed(1)}%${t(" · 已用 ", " · ")}${formatTokensExact(contextUsage.tokens)} / ${formatTokensExact(contextUsage.contextWindow)}${t(" 词元", " tokens")}`
    : t("暂无上下文用量", "Context usage unavailable");
  const tokenUsageText = `${contextText}\n${t("本对话累计 token：", "Conversation token totals: ")}${formatTokensExact(usage.input)} in / ${formatTokensExact(usage.output)} out`;
  const catalog = useModelCatalog();
  // Footer placeholder before a task announces its actual model: the current default selection.
  const defaultModelName = modelView ? resolveModelName(catalog.providers, modelView.customProviders, modelView.selectedModel) : "";
  /** Per-node disclosure overrides for tools and reasoning. */
  const [nodeOverrides, setNodeOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  /** Nodes showing a return in full instead of its recent tail; empty means every node shows the tail. */
  const [fullOutputs, setFullOutputs] = useState<ReadonlySet<number>>(new Set());
  /** Per-stage and per-run disclosure overrides; without one, each follows its own steps. */
  const [stageOverrides, setStageOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [runOverrides, setRunOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [groupOverrides, setGroupOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [atBottom, setAtBottom] = useState(true);
  const [regenMenuKey, setRegenMenuKey] = useState<number | null>(null);
  /** The regeneration popover shows two items first; 切换模型 swaps it to the model list. */
  const [regenMenuView, setRegenMenuView] = useState<"main" | "models">("main");
  // The popover was opened by a pointer (a click carries a click count, a key press does not), so
  // its focused row stays plain until a key moves the focus.
  const [regenMenuPointer, setRegenMenuPointer] = useState(false);
  /** Flipped upward when the popover would run off the bottom of the message log, and capped to
   * the room on its opening side so a long model list never disappears below the log's fold. */
  const [regenMenuUp, setRegenMenuUp] = useState(false);
  const [regenMenuMaxH, setRegenMenuMaxH] = useState<number | null>(null);
  /** The open regeneration menu and its trigger: Esc and outside-pointer close hand focus back. */
  const regenMenuRef = useRef<HTMLDivElement>(null);
  const regenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [copiedKey, setCopiedKey] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const composerRef = useRef<ComposerHandle>(null);
  const screenshotPending = useRef(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const screenshotLabel = t("截图对话", "Screenshot Chat");
  const screenshotShortcut = CAPTURE_SHORTCUT.text;
  const screenshotAvailable = variant === "sidebar" && !active.companionId && Boolean(activeTab && !activeTab.navigationError);
  /** Each conversation owns its unsubmitted editor content; switching tabs never leaks a draft. */
  const drafts = useRef(new Map<string, ReturnType<ComposerHandle["snapshot"]>>());
  const draftErrors = useRef(new Map<string, string>());
  const restoreDraft = useCallback((id: string, segments: ReturnType<ComposerHandle["snapshot"]>, message: string) => {
    const visible = shownId.current === id && conversations.activeId() === id;
    const kept = (visible ? composerRef.current?.snapshot() : drafts.current.get(id)) ?? [];
    const restored = [...segments, ...(segments.length && kept.length ? [{ type: "linebreak" as const }] : []), ...kept];
    if (visible) {
      composerRef.current?.restore(restored);
      setActionError(message);
    } else {
      drafts.current.set(id, restored);
      draftErrors.current.set(id, message);
    }
  }, []);
  // Programmatic text changes go to the editor, which reports the draft back through its onChange.
  const inputRef = useRef("");
  const setDraftText = (text: string) => {
    inputRef.current = text;
    setInput(text);
    composerRef.current?.setText(text);
  };
  const clearDraft = useCallback(() => {
    inputRef.current = "";
    setInput("");
    setAttachments([]);
    setHasReferences(false);
    composerRef.current?.clear();
  }, []);
  const urlActionRef = useRef<HTMLButtonElement>(null);
  const bingActionRef = useRef<HTMLButtonElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tabPickerRef = useRef<HTMLDivElement>(null);
  const referenceSearchRef = useRef<HTMLInputElement>(null);
  const referenceTriggerRef = useRef<HTMLButtonElement>(null);
  // The `@` picker hangs off the input card and stays inside the clipped surface (B-043): measure
  // the room above and below the card, flip when the lower side holds more, and cap the height so
  // every row stays reachable by scrolling.
  useLayoutEffect(() => {
    if (!tabPicker) return;
    const place = () => {
      const picker = tabPickerRef.current;
      const card = picker?.parentElement;
      if (!picker || !card) return;
      const bounds = (picker.closest(".sidebar") ?? picker.closest(".agent-panel"))?.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      const top = bounds ? bounds.top : 0;
      const bottom = bounds ? bounds.bottom : window.innerHeight;
      const above = rect.top - top - 14;
      const below = bottom - rect.bottom - 14;
      const preferBelow = below >= 180 || below > above;
      setTabPickerBelow(preferBelow);
      setTabPickerMaxHeight(Math.max(0, Math.min(360, preferBelow ? below : above)));
    };
    place();
    const card = tabPickerRef.current?.parentElement;
    const surface = card?.closest(".sidebar");
    const resize = new ResizeObserver(place);
    if (card) resize.observe(card);
    if (surface) resize.observe(surface);
    window.addEventListener("resize", place);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [tabPicker]);
  useLayoutEffect(() => {
    if (tabPicker) referenceSearchRef.current?.focus({ preventScroll: true });
  }, [tabPicker]);
  useEffect(() => {
    if (!tabPicker) return;
    let current = true;
    const updateTabs = (tabs: TabSummary[]) => {
      if (current) setReferenceTabs(tabs.filter((tab) => /^https?:/.test(tab.url)));
    };
    void window.piBrowser.tabs.list().then(updateTabs).catch(() => updateTabs([]));
    const unsubscribe = window.piBrowser.tabs.onChanged(updateTabs);
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (tabPickerRef.current?.contains(target) || referenceTriggerRef.current?.contains(target))) return;
      setTabPicker(null);
    };
    const blur = () => setTabPicker(null);
    const focusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && tabPickerRef.current?.contains(next)) return;
      setTabPicker(null);
    };
    document.addEventListener("pointerdown", outside, true);
    tabPickerRef.current?.addEventListener("focusout", focusOut);
    window.addEventListener("blur", blur);
    const picker = tabPickerRef.current;
    return () => {
      current = false;
      unsubscribe();
      document.removeEventListener("pointerdown", outside, true);
      picker?.removeEventListener("focusout", focusOut);
      window.removeEventListener("blur", blur);
    };
  }, [tabPicker]);
  useEffect(() => {
    // An inert panel cannot be clicked: the pickers and the preview go with it instead of staying on
    // top of the overlay that made the panel inert.
    if (inert) { setTabPicker(null); setLocalPreviewPath(null); }
  }, [inert]);
  const searchPosition = useRef({ top: 0, atBottom: true });
  const restoreSearchPosition = useRef(false);
  const wasSearchOpen = useRef(false);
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

  /** Conversation-independent view state is reset whenever another conversation comes on screen. */
  const resetViewState = useCallback((status: string) => {
    setStatus(status);
    setActionError("");
    setStopPending(false);
    stopLock.current = false;
    setNodeOverrides(new Map());
    setFullOutputs(new Set());
    setStageOverrides(new Map());
    setRunOverrides(new Map());
    setGroupOverrides(new Map());
    setCopiedKey(null);
    // The preview belongs to the conversation on screen, as the expanded table dialog belongs to its
    // message row: another conversation coming on screen closes it.
    setLocalPreviewPath(null);
    setSearchOpen(false);
    setPageDetached(false);
    setQuery("");
    setCompletions(null);
    atBottomRef.current = true;
    setAtBottom(true);
  }, []);

  // Switching conversations saves the visible editor before replacing it, then restores only the
  // target conversation's draft. Imperative history paths use the same handoff as tab switching.
  const shownId = useRef(activeId);
  const switchDraft = useCallback((id: string, nextStatus: string) => {
    const previous = composerRef.current?.snapshot()?.filter((segment) => segment.type !== "quote" || !segment.quote.live);
    if (previous) drafts.current.set(shownId.current, previous);
    shownId.current = id;
    pageActionRef.current = null;
    setPageAction(null);
    resetViewState(nextStatus);
    const error = draftErrors.current.get(id);
    if (error) { setActionError(error); draftErrors.current.delete(id); }
    setTabPicker(null);
    const saved = drafts.current.get(id);
    if (saved) composerRef.current?.restore(saved);
    else clearDraft();
  }, [clearDraft, resetViewState]);
  useLayoutEffect(() => {
    if (shownId.current !== activeId) switchDraft(activeId, "");
  }, [activeId, switchDraft]);

  useImperativeHandle(ref, () => ({
    focusComposer() { setFocusSeq((seq) => seq + 1); },
    captureScreenshot(onError, onAttached) { void captureScreenshot(onError, onAttached); },
    continueConversation(conversation) {
      conversations.loadFromHistory(conversation);
      const outcome = conversation.turns.at(-1)?.outcome;
      switchDraft(conversations.activeId(), outcome ? OUTCOME_LABEL[outcome] : "历史会话 · 未完成");
      setFocusSeq((seq) => seq + 1);
    },
    /** Shows a conversation that is still in memory, typically one running in the background. */
    showConversation(id) {
      const snapshot = conversations.get(id);
      if (!snapshot) return;
      conversations.activate(id);
      switchDraft(id, !snapshot.running && snapshot.outcome ? OUTCOME_LABEL[snapshot.outcome] : "");
      setFocusSeq((seq) => seq + 1);
    },
    /** The conversation on screen (or in a tab) was deleted from history: fall back to a fresh draft. */
    dropSession(sessionFile) {
      conversations.dropSession(sessionFile);
      switchDraft(conversations.activeId(), "会话已删除");
    },
    retitle(sessionFile, title) {
      conversations.retitle(sessionFile, title);
    },
    newConversation() { newConversation(); },
    openSearch() { openSearch(); },
  }));

  async function captureScreenshot(onError: (message: string) => void = setActionError, onAttached?: () => void): Promise<void> {
    if (screenshotPending.current) return;
    if (attachments.length >= MAX_PROMPT_IMAGES) {
      onError(t("一次最多发送 9 张图片，请先移除一张再截图。", "A message can contain up to 9 images. Remove one to attach a screenshot."));
      return;
    }
    const tabId = activeTab?.id;
    const conversationId = conversations.activeId();
    const insert = composerRef.current?.prepareImageInsertion();
    if (!tabId || !insert) return;
    const belongsToDraft = () => mounted.current && activeTabIdRef.current === tabId && conversations.activeId() === conversationId;
    const previousFocus = document.activeElement;
    screenshotPending.current = true;
    setCapturingScreenshot(true);
    setActionError("");
    try {
      let result: AreaCaptureResult;
      try {
        result = await window.piBrowser.shell.captureArea(tabId);
      } catch {
        result = { kind: "unavailable" };
      }
      if (!belongsToDraft()) return;
      if (result.kind === "image") {
        insert(result.image);
        onAttached?.();
        setFocusSeq((seq) => seq + 1);
      } else if (result.kind !== "cancelled") {
        const message = result.kind === "permission"
          ? t("请在系统设置的「屏幕与系统音频录制」中允许 PI 浏览器录制屏幕，然后重试。", "Allow PI Browser in Screen & System Audio Recording in System Settings, then try again.")
          : result.kind === "blocked"
            ? t("此网站已加入「AI 不可访问的网站」名单，无法使用截图对话。", "Screenshot Chat is unavailable on sites blocked from AI access.")
            : t("无法打开截图对话，请重试。", "Could not open Screenshot Chat. Try again.");
        onError(message);
      }
    } finally {
      screenshotPending.current = false;
      if (mounted.current) setCapturingScreenshot(false);
      if (belongsToDraft() && document.hasFocus() && previousFocus instanceof HTMLElement && previousFocus.isConnected && document.activeElement === document.body) {
        previousFocus.focus({ preventScroll: true });
      }
    }
  }

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let stateReceived = false;
    let modeReceived = false;
    const offState = window.piBrowser.agent.onState((next) => {
      stateReceived = true;
      setState(next);
      if (next !== "running") {
        stopLock.current = false;
        setStopPending(false);
      } else {
        setStatus("");
      }
    });
    const offMode = window.piBrowser.agent.onMode((next) => {
      modeReceived = true;
      setModeState(next);
      setModeReady(true);
    });
    void window.piBrowser.agent.state().then(
      (next) => { if (!cancelled && !stateReceived) setState(next); },
      () => { if (!cancelled) setActionError("无法读取 Agent 状态，请重试读取。"); },
    );
    void window.piBrowser.agent.mode().then(
      (next) => {
        if (!cancelled && !modeReceived) {
          setModeState(next);
          setModeReady(true);
        }
      },
      () => { if (!cancelled) setActionError("无法读取权限模式，请重试读取。"); },
    );
    // Entries are recorded by the conversation store for every conversation; the panel only reacts
    // to the conversation on screen (ADR 0020).
    const offEvent = window.piBrowser.agent.onEvent((taskId, event) => {
      if (event.kind === "queued-element-stale") {
        const draft = queuedElementDrafts.current.get(event.queueId);
        queuedElementDrafts.current.delete(event.queueId);
        if (draft) restoreDraft(draft.conversationId, markStaleReferences(draft.segments, event.nodeIds), staleElementText());
        return;
      }
      if (event.kind === "queued" || event.kind === "steered") queuedElementDrafts.current.delete(event.queueId);
      // The queued message just fired ("queued"), joined the running turn ("steered") or was
      // dropped with a cancelled task ("queued-dropped"): the previous task's browser phase no
      // longer describes the status line.
      if (event.kind === "queued" || event.kind === "steered" || event.kind === "queued-dropped") {
        setStatus("");
      }
      if (event.kind === "queued-dropped") {
        for (const [id, draft] of queuedElementDrafts.current) {
          const snapshot = conversations.get(draft.conversationId);
          if (snapshot?.sessionFile === event.sessionFile && !snapshot.queue.some((item) => item.id === id)) queuedElementDrafts.current.delete(id);
        }
        if (conversations.owns(taskId)) setActionError("任务已停止，排队中的消息未发送。");
      }
    });
    // Selection on the active tab's page mirrors into the composer's one live quote chip (F1): a
    // new selection replaces it, a cleared selection removes it, nothing is ever sent by itself.
    const offSelection = window.piBrowser.tabs.onSelection((tabId, text, url) => {
      if (inertRef.current || tabId !== activeTabIdRef.current || pageActionRef.current) return;
      composerRef.current?.updateLiveQuote(hostOf(url) || url, text || null, url, tabId);
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      if (busyHintTimer.current !== null) window.clearTimeout(busyHintTimer.current);
      offState();
      offMode();
      offEvent();
      offSelection();
    };
  }, [initialRetry, restoreDraft]);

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

  // Live elapsed time for running tool rows.
  useEffect(() => {
    if (!entries.some((entry) => entry.running && (entry.kind === "tool" || entry.kind === "browser"))) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [entries]);

  // Follow the tail only while the reader is at the bottom; scrolling up never yanks the view.
  useEffect(() => {
    if (!atBottomRef.current || searchOpen) return;
    const frame = requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
    return () => cancelAnimationFrame(frame);
  }, [entries, searchOpen]);

  useEffect(() => {
    const log = listRef.current;
    if (!log) return;
    // A growing draft changes the log viewport without adding any messages.
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current && !searchInputRef.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const element = listRef.current;
    if (!element || searchOpen) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    atBottomRef.current = near;
    setAtBottom(near);
  };

  const jumpToBottom = () => {
    const element = listRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    // Intermediate animation frames look like scrolling away from the tail to onScroll.
    element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
    atBottomRef.current = true;
    setAtBottom(true);
  };

  const closeSearch = () => {
    setQuery("");
    restoreSearchPosition.current = true;
    setSearchOpen(false);
    atBottomRef.current = searchPosition.current.atBottom;
    setAtBottom(searchPosition.current.atBottom);
    // The session surface keeps its search trigger in the sidebar, so focus returns to the composer.
    if (searchTriggerRef.current) searchTriggerRef.current.focus();
    else composerRef.current?.focus({ preventScroll: true });
  };

  const openSearch = () => {
    searchPosition.current = { top: listRef.current?.scrollTop ?? 0, atBottom: atBottomRef.current };
    setSearchOpen(true);
  };

  useEffect(() => {
    const justOpened = searchOpen && !wasSearchOpen.current;
    wasSearchOpen.current = searchOpen;
    if (inert) return;
    if (searchOpen) {
      if (justOpened) searchInputRef.current?.focus();
      return;
    }
    if (restoreSearchPosition.current) {
      restoreSearchPosition.current = false;
      if (listRef.current) listRef.current.scrollTop = searchPosition.current.top;
    }
  }, [searchOpen, inert]);

  // "Running" is per conversation: another one may keep working in the background.
  const running = active.running;
  const stickyMode = active.mode;
  const busy = actionPending !== null || state === null || !modeReady || !active.projectReady || projectPending || pickingPaths;
  const pageActionEnabled = Boolean(pageContextActions?.length && activeTab && !activeTab.navigationError && !activeTab.loading && !activeTab.taskOperating
    && variant === "sidebar" && !inert && !running && !busy && !pageDetached && (active.mode ?? mode) === "local");
  const pageActionScope = pageActionEnabled ? JSON.stringify([activeId, activeTab?.id, activeTab?.url]) : "";
  const pageActionScopeRef = useRef(pageActionScope);
  pageActionScopeRef.current = pageActionScope;
  useLayoutEffect(() => {
    if (pageActionRef.current && pageActionRef.current.scope !== pageActionScope) {
      pageActionRef.current = null;
      setPageAction(null);
    }
  }, [pageActionScope]);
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
  // The prompt mode the next send would run with decides whether the chip's unbind button exists at
  // all: only a local task borrows the source tab and carries sourcePage metadata (chat's page
  // context comes from the agent's read-only tools, so there is no grant to revoke).
  const promptModeNow = active.mode ?? mode;
  const suggests = showComposerActions && !inert && !composerComposing && actionPending === null;
  const suggestions = !composerComposing && completions?.tabId === tabId && completions?.draft === draft ? completions.rows : [];
  const statusText = stopPending ? "正在停止 · 等待确认"
    : actionPending === "submit" ? "正在提交"
    : actionPending === "reset" ? "正在新建对话"
    : actionPending === "mode" ? "正在切换模式"
    : actionPending === "search" ? "正在打开搜索结果"
    : actionPending === "open" ? "正在打开网址"
    : projectPending ? "正在切换项目"
    : !active.projectReady ? "正在读取项目"
    : running ? status || runningStatusLabel(active.browserReceipts.values())
    : state === null || !modeReady ? (actionError ? "状态读取失败" : "正在读取状态与模式")
    : null;
  const showRunningDot = statusText === TASK_RUNNING_LABEL || statusText === BROWSER_RUNNING_LABEL;
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => needle ? new Set(entries.filter((entry) => entry.text.toLowerCase().includes(needle)).map((entry) => entry.key)) : null, [entries, needle]);
  const visibleRows = useMemo(() => matches ? rows.flatMap<ConversationRow>((row) => {
    if (row.kind === "execution") return [];
    if (row.kind === "entry") return matches.has(row.entry.key) ? [row] : [];
    const steps = row.entries.filter((entry) => matches.has(entry.key));
    return steps.length ? [{ ...row, entries: steps, showSummary: !steps.some(isVisibleStep) }] : [];
  }) : rows, [matches, rows]);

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
  }, [suggests, tabId, draft]);

  useEffect(() => {
    // A regeneration menu belongs to the conversation on screen: another one coming on screen
    // closes it, like every other view-local state in resetViewState.
    setRegenMenuKey(null);
    setRegenMenuUp(false);
    setRegenMenuMaxH(null);
  }, [activeId]);

  // The regeneration menu closes on any pointer outside itself and its trigger, the way Tabbit's
  // listbox does; focus stays where the user pointed, so it is only handed back on keyboard close.
  useEffect(() => {
    if (regenMenuKey === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (regenMenuRef.current?.contains(target) || regenTriggerRef.current?.contains(target))) return;
      setRegenMenuKey(null);
      setRegenMenuUp(false);
      setRegenMenuMaxH(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [regenMenuKey]);

  /** Closes the regeneration menu and, for keyboard close, hands focus back to its trigger. */
  const closeRegenMenu = (restoreFocus: boolean) => {
    setRegenMenuKey(null);
    setRegenMenuView("main");
    setRegenMenuUp(false);
    setRegenMenuMaxH(null);
    if (restoreFocus) regenTriggerRef.current?.focus({ preventScroll: true });
  };

  /** 切换模型 swaps the popover to the model list, the way Tabbit's item opens its 可用模型 list. */
  const openRegenModels = () => setRegenMenuView("models");

  /** Opens and view swaps both land on the first enabled item, the way Tabbit's listbox opens on an
   * option; a layout effect runs after the commit, so the old view's buttons never take the focus.
   * It also lays the popover out against the message log: measurements use the footer rect and
   * the menu's content height only, never its currently rendered position, so re-measuring after
   * the view swap (or after an earlier flip) lands on the same side. */
  useLayoutEffect(() => {
    const menu = regenMenuRef.current;
    if (!menu || regenMenuKey === null) return;
    menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const log = menu.closest(".agent-log");
    const anchor = menu.parentElement;
    if (!log || !anchor) return;
    const bounds = log.getBoundingClientRect();
    const footer = anchor.getBoundingClientRect();
    const below = bounds.bottom - footer.bottom - 4 - 8;
    const above = footer.top - bounds.top - 4 - 8;
    const needed = menu.scrollHeight;
    const up = below < needed && above > below;
    setRegenMenuUp(up);
    setRegenMenuMaxH(Math.max(64, Math.min(220, up ? above : below)));
  }, [regenMenuKey, regenMenuView]);

  /** Menu keys for the regeneration menu: Esc/Tab close and return focus to the trigger (the row
   * menu does the same), arrows move between items the way the history row menu does. */
  const onRegenMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      closeRegenMenu(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(regenMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])') ?? [])
      .filter((element) => element.getClientRects().length > 0);
    if (!items.length) return;
    event.preventDefault();
    setRegenMenuPointer(false);
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (current < 0 ? 0 : (current + 1) % items.length)
      : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
    // Plain focus scrolls the long model list's own overflow, so the moved-to row stays visible.
    items[index]?.focus();
  };

  // The active tab can change a render before the conversation switches. Use its own binding.
  const sessionTitle = tabId === undefined ? undefined : conversations.titleForTab(tabId);
  useEffect(() => {
    if (variant !== "newTab" || tabId === undefined || sessionTitle === undefined) return;
    void window.piBrowser.shell.setTabTitle(tabId, sessionTitle || null).catch(() => {});
  }, [variant, tabId, sessionTitle]);

  const switchMode = async (next: AgentMode) => {
    if (next === (stickyMode ?? mode) || busy || running || actionLock.current) return;
    if (active.companionId) {
      conversations.switchMode(activeId, next);
      return;
    }
    // Captured before the IPC round-trip: the store re-points this conversation, not whichever
    // one is active when the await settles.
    const conversationId = activeId;
    actionLock.current = true;
    setActionPending("mode");
    setActionError("");
    try {
      await window.piBrowser.agent.setMode(next);
      // The window default covers future conversations; the conversation on screen keeps running in
      // its sticky mode unless it is re-pointed here (ADR 0020 决策 2 修订).
      conversations.switchMode(conversationId, next);
    }
    catch { if (mounted.current) setActionError("切换模式失败，请重试。当前模式未变更。"); }
    finally {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    }
  };

  const chooseMode = (next: AgentMode) => {
    // Like the reference composer, choosing a mode returns to the draft instead of leaving focus
    // on a control that becomes temporarily disabled while the preference is saved.
    void switchMode(next).finally(() => {
      if (mounted.current && !inert) composerRef.current?.focus({ preventScroll: true });
    });
  };

  // A new conversation only switches the panel to an empty one; whatever is running keeps going
  // in the background and stays reachable from the history list (ADR 0020).
  const newConversation = () => {
    if (!active.running && !active.entries.length && !input && !attachments.length && !active.sessionFile) return;
    conversations.startDraft();
    switchDraft(conversations.activeId(), "");
    setFocusSeq((seq) => seq + 1);
  };

  const stop = async () => {
    if (!running || stopLock.current) return;
    const taskId = active.taskId;
    if (!taskId) return;
    stopLock.current = true;
    setStopPending(true);
    setActionError("");
    try { await window.piBrowser.agent.cancel(taskId); }
    catch {
      stopLock.current = false;
      if (mounted.current) {
        setStopPending(false);
        setActionError("停止请求发送失败，请再次点击停止。任务可能仍在运行。");
      }
    }
    // Resolution is only an IPC acknowledgement. Terminal events/state clear pending.
  };

  const composerChange = (value: ComposerValue) => {
    inputRef.current = value.text;
    if (value.text.trim() !== draft) setCompletions(null);
    setInput(value.text);
    setAttachments(value.images);
    setHasReferences(value.hasReferences);
    setComposerActionsDismissed(false);
  };

  /** Enter without Shift sends; on a URL-like draft it navigates this tab instead (Tabbit parity:
   * the new-tab composer is an address bar for URLs), and the modifier keeps forcing a search. */
  const composerEnter = (event: KeyboardEvent) => {
    if (event.repeat) return;
    if (variant === "newTab" && canSearchDraft && event.getModifierState(SEARCH_MODIFIER)) searchBing();
    else if (draftIsUrl) openUrl(resolveInput(draft, "bing").url);
    else submit();
  };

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

  /** Chips become references the agent reads before the prompt runs: a tab chip names a page, a
   * selection quote names its text and the page it came from. The structured form travels whenever
   * any chip does (a capsule prompt has no references but still replays as chips). */
  const draftContext = (snapshot: ReturnType<ComposerHandle["snapshot"]>) => {
    const markup = segmentsMarkup(snapshot);
    const references: PromptReference[] = snapshot.flatMap((segment): PromptReference[] => {
      if (segment.type === "reference") {
        const item = segment.reference;
        if (item.type === "element") {
          const { tabId, tabInstance, url, title, element } = item;
          return [{ type: "element", tabId, tabInstance, url, title, element }];
        }
        return ["path" in item ? { type: item.type, path: item.path } : item];
      }
      if (segment.type === "quote" && segment.quote.tabId && segment.quote.url) return [{ type: "selection", tabId: segment.quote.tabId, title: segment.quote.origin, url: segment.quote.url, text: segment.quote.text }];
      return [];
    });
    const chips = references.length > 0 || snapshot.some((segment) => segment.type === "capsule");
    return { markup, references, htmlContent: chips ? segmentsHtml(snapshot) : undefined };
  };

  /** Restore the actual editor nodes, including local paths, without replacing new input. */
  const restoreFailedDraft = (conversationId: string, snapshot: ReturnType<ComposerHandle["snapshot"]>, project: ProjectRef | null, error: unknown, fallback: string) => {
    const reason = error instanceof Error ? error.message : "";
    if (mounted.current && (reason.includes(ELEMENT_REFERENCE_STALE) || reason.includes(ELEMENT_REFERENCE_DETACHED))) {
      const match = /element_reference_stale\[([0-9a-f,-]*)\]/i.exec(reason);
      restoreDraft(conversationId, match ? markStaleReferences(snapshot, match[1]?.split(",") ?? []) : snapshot,
        reason.includes(ELEMENT_REFERENCE_STALE) ? staleElementText() : detachedElementText());
      return;
    }
    if (mounted.current && reason.includes("上一轮任务已停止")) {
      restoreDraft(conversationId, snapshot, t("上一轮任务已停止，输入已保留。", "The previous task stopped. Your draft was kept."));
      return;
    }
    if (!mounted.current || conversations.activeId() !== conversationId) return;
    const editor = composerRef.current;
    if (editor) {
      const kept = editor.snapshot();
      const sent = kept.some((segment) => segment.type === "image")
        ? snapshot.filter((segment) => segment.type !== "image") : snapshot;
      const separator = sent.length && kept.length ? [{ type: "linebreak" as const }, { type: "linebreak" as const }] : [];
      editor.restore([...sent, ...separator, ...kept]);
    }
    const projectFailed = project && error instanceof Error && error.message.includes("项目");
    // The cross-window refusal names its cause; the generic text would hide it.
    const elsewhere = error instanceof Error && error.message.includes("另一个窗口");
    const mobileChanged = error instanceof Error && (error.message.includes("手机会话已更新") || error.message.includes("mobile chat has changed"));
    const mobileBusy = error instanceof Error && (error.message.includes("手机会话正在回复") || error.message.includes("mobile chat is replying"));
    setActionError(mobileChanged ? t("手机会话已更新，请从历史记录重新打开。输入已保留。", "The mobile chat has changed. Reopen it from history. Your draft was kept.")
      : mobileBusy ? t("该手机会话正在回复，请稍候。输入已保留。", "The mobile chat is replying. Try again shortly. Your draft was kept.")
      : projectFailed
      ? "项目目录不可用，输入已保留。请重新选择项目或不关联项目后再发送。"
      : elsewhere
        ? "该会话已在另一个窗口中打开。请在那个窗口继续使用它；要在这里使用，请在那边关闭该窗口或删除该会话后再试。"
        : fallback);
  };

  /** Sends a prompt, or queues it behind the conversation's running task (Tabbit's 待发送消息,
   * local mode only). The user row is recorded when the queued prompt actually starts — the queue
   * itself lives above the composer so it can never overwrite the reply still streaming in. */
  const submit = () => {
    // A capsule chip is the prompt: its text goes first and the quoted selection beside it travels as a
    // reference after it (Tabbit sends content plus selected_text), never inline ahead of the prompt.
    const snapshot = composerRef.current?.snapshot() ?? [];
    const capsule = snapshot.find((segment) => segment.type === "capsule");
    const typedText = snapshot.flatMap((segment) => (segment.type === "text" ? [segment.text] : segment.type === "linebreak" ? ["\n"] : [])).join("").trim();
    const typed = capsule ? `${capsule.capsule.prompt}${typedText ? `\n\n${typedText}` : ""}` : input.trim();
    // Images alone are a valid prompt; their chips serialize as `@name`, which the model, the task
    // record and the conversation's title all see (Tabbit parity).
    const text = typed || (attachments.length ? imageOnlyText(attachments.map((image) => image.name)) : "");
    if (!text || busy || actionLock.current || pageActionRef.current) return;
    if (conversations.sessionRunningElsewhere(active.sessionFile)) {
      setActionError("该会话正在另一个标签中执行任务，请等待完成或先停止后再发送。输入已保留。");
      return;
    }
    if (!backendSelection && attachments.length && modelView && modelAcceptsImages(catalog.providers, modelView.customProviders, modelView.selectedModel) === false) {
      setActionError("当前模型不支持图片输入，请切换到支持图片的模型，或移除图片后再发送。输入已保留。");
      return;
    }
    // A conversation with a file continues it (with the history note only on its first prompt after
    // being loaded from the task list); anything else starts a new conversation.
    const { sessionFile, continued, project } = active;
    // The conversation's sticky mode (F5): a running task's mode carries to follow-up prompts; a
    // fresh conversation starts with the switch's current position.
    const promptMode = active.mode ?? mode;
    // An external Agent reads its images from a task directory, which only Local mode has: in Chat
    // mode they would be dropped without the user noticing.
    if (backendSelection && promptMode !== "local" && attachments.length) {
      setActionError(t("外部 Agent 在对话模式下收不到图片，请切换到本地模式或移除图片后再发送。输入已保留。", "An external agent cannot receive images in Chat mode. Switch to Local mode or remove the images to send. Your input was kept."));
      return;
    }
    const { markup, references, htmlContent } = draftContext(snapshot);
    if (active.companionId && (references.length || attachments.length)) {
      setActionError(t("手机会话仅支持文本，请移除附件或引用后发送。", "Mobile chats support text only. Remove attachments and references to send."));
      return;
    }
    const hasElement = references.some((reference) => reference.type === "element");
    if (snapshot.some((segment) => segment.type === "reference" && segment.reference.type === "element" && segment.reference.stale)) {
      setActionError(staleElementText());
      return;
    }
    if (promptMode !== "local" && (hasElement || references.some((reference) => "path" in reference))) {
      setActionError(t("请切换到本地模式后发送本地引用。", "Switch to Local mode to send local references."));
      return;
    }
    if (pageDetached && hasElement) { setActionError(detachedElementText()); return; }
    const detached = pageDetached || Boolean(active.companionId);
    const promptContext = { references, htmlContent, ...(detached ? { sourceDetached: true as const } : {}) };
    const capsuleMarkup = capsule ? htmlContent : undefined;
    const images: PromptImage[] = attachments.map((image) => ({ name: image.name, mimeType: image.mimeType, data: image.dataUrl.slice(image.dataUrl.indexOf(",") + 1) }));
    const draftImages = attachments.map((image) => ({ src: image.dataUrl, name: image.name }));
    // 取消引用 (B-020, Tabbit side-panel alignment): the detached chip revokes the implicit page
    // grant for this prompt — no sourcePage metadata and no borrowed source tab.
    const sharedOptions = {
      projectId: project?.id ?? null,
      mode: promptMode,
      ...(backendSelection ? { backend: backendSelection } : {}),
      ...(detached ? { sourceDetached: true } : {}),
      ...(images.length ? { images, markup } : {}),
      ...(references.length ? { references } : {}),
      ...(htmlContent ? { htmlContent } : {}),
    };
    if (running) {
      // Tabbit parity (2026-12-17 CDP): a running task takes follow-ups only in local mode, as a
      // queue section above the composer; chat mode keeps the draft and asks the user to try later.
      if (active.companionId || promptMode !== "local" || !sessionFile) {
        showBusyHint();
        return;
      }
      actionLock.current = true;
      const queueId = crypto.randomUUID();
      const conversationId = conversations.enqueuePrompt(queueId, text, draftImages, markup, promptMode, capsuleMarkup, promptContext, true);
      if (hasElement) queuedElementDrafts.current.set(queueId, { conversationId, segments: snapshot });
      clearDraft();
      atBottomRef.current = true;
      setAtBottom(true);
      onPromptSent();
      void window.piBrowser.agent.prompt(text, {
        conversation: sessionFile,
        ...(continued ? { continued: true } : {}),
        ...(goalMode && promptMode === "local" && !backendSelection ? { goal: true } : {}),
        ...sharedOptions,
        queueId,
        ...(active.taskId ? { afterTaskId: active.taskId } : {}),
      })
        .then((taskId) => {
          setGoalMode(false);
          if (taskId === "queued") conversations.finishQueueSubmission(conversationId, queueId);
          else {
            queuedElementDrafts.current.delete(queueId);
            conversations.startQueuedPrompt(conversationId, queueId, taskId);
          }
        })
        .catch((error) => {
          queuedElementDrafts.current.delete(queueId);
          conversations.dropQueueItem(conversationId, queueId);
          restoreFailedDraft(conversationId, snapshot, project, error, "消息未能加入待发送列表，输入已保留，请重试。");
        })
        .finally(() => { actionLock.current = false; });
      return;
    }
    actionLock.current = true;
    setActionPending("submit");
    setActionError("");
    setStatus("");
    setQuery("");
    setSearchOpen(false);
    const conversationId = conversations.beginPrompt(text, draftImages, images.length ? markup : undefined, promptMode, capsuleMarkup, promptContext);
    clearDraft();
    atBottomRef.current = true;
    setAtBottom(true);
    // The history drawer covers the panel; it must not hide the running task or its Stop button.
    onPromptSent();
    void window.piBrowser.agent.prompt(text, {
      ...(sessionFile ? { conversation: sessionFile, ...(continued ? { continued: true } : {}) } : {}),
      ...(active.companionId ? { companionId: active.companionId } : {}),
      ...(goalMode && promptMode === "local" && !backendSelection ? { goal: true } : {}),
      ...sharedOptions,
    })
      .then((taskId) => { setGoalMode(false); if (taskId !== "queued") conversations.attach(conversationId, taskId); })
      .catch((error) => {
        conversations.failPrompt(conversationId);
        restoreFailedDraft(conversationId, snapshot, project, error, "任务提交失败，输入已保留，请重试。");
      })
      .finally(() => {
        actionLock.current = false;
        if (mounted.current) setActionPending(null);
      });
  };

  /** Withdraws one queued follow-up (Tabbit's trash action): the main-process queue drops it first so
   * it can never fire; the draft stays empty, exactly like Tabbit. */
  const removeQueued = (item: QueuedPrompt) => {
    const sessionFile = active.sessionFile;
    const conversationId = activeId;
    if (!sessionFile || item.steering || item.submitting) return;
    setActionError("");
    void window.piBrowser.agent.dequeue(sessionFile, item.id).then((deleted) => {
      if (!deleted) return;
      queuedElementDrafts.current.delete(item.id);
      conversations.dropQueueItem(conversationId, item.id);
    }).catch(() => {
      if (mounted.current) setActionError("删除待发送消息失败，请重试。");
    });
  };

  /** Adds one queued follow-up to the running turn (立即追问): pi injects it after the current
   * assistant turn, and the worker's `steered` event moves the row from the queue into the log. */
  const steerQueued = (item: QueuedPrompt) => {
    const sessionFile = active.sessionFile;
    const conversationId = activeId;
    if (!sessionFile || item.steering || item.submitting) return;
    setActionError("");
    conversations.setQueueSteering(conversationId, item.id, true);
    void window.piBrowser.agent.steer(sessionFile, item.id).catch((error) => {
      const snapshot = conversations.get(conversationId);
      if (!mounted.current || !snapshot?.queue.some((candidate) => candidate.id === item.id)) return;
      const message = error instanceof Error ? error.message : "";
      if (message.includes(ELEMENT_REFERENCE_STALE)) return;
      // A second click while the first request is in flight tells the user nothing new; the
      // spinner belongs to that request and must stay until it settles.
      if (message.includes("请稍候")) return;
      conversations.setQueueSteering(conversationId, item.id, false);
      setActionError(message.includes("任务已结束")
        ? "任务已结束，无法追加到当前轮次；消息仍在待发送列表。"
        : "立即追问失败，消息仍在待发送列表，请重试。");
    });
  };

  /** Opens a typed URL in this tab, replacing the new-tab page (Tabbit navigates in place). */
  const openUrl = (url: string) => {
    if (variant !== "newTab" || !url || actionPending || actionLock.current) return;
    actionLock.current = true;
    setActionPending("open");
    setActionError("");
    void window.piBrowser.tabs.navigate(url).then(() => {
      if (mounted.current && inputRef.current.trim() === draft) setDraftText("");
    }).catch(() => {
      if (mounted.current) setActionError("无法打开该网址，输入已保留，请重试。");
    }).finally(() => {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    });
  };

  const searchBing = (term = draft) => {
    if (variant !== "newTab" || !term || actionPending || actionLock.current) return;
    const url = new URL("https://www.bing.com/search");
    url.searchParams.set("q", term);
    actionLock.current = true;
    setActionPending("search");
    setActionError("");
    void window.piBrowser.tabs.navigate(url.href).then(() => {
      if (mounted.current && inputRef.current.trim() === draft) setDraftText("");
    }).catch(() => {
      if (mounted.current) setActionError("无法打开搜索结果，输入已保留，请重试。");
    }).finally(() => {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    });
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

  const openTabPicker = (source: "toolbar" | "mention") => {
    if (busy) return;
    composerRef.current?.rememberReferenceCaret();
    setReferenceQuery("");
    setReferenceScope("all");
    setReferenceIndex(0);
    setTabPicker(source);
  };

  const closeTabPicker = () => {
    setTabPicker(null);
    if (tabPicker === "toolbar") {
      referenceTriggerRef.current?.focus({ preventScroll: true });
    } else {
      composerRef.current?.restoreReferenceCaret(`@${referenceQuery}`);
    }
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

  const selectReferenceScope = (scope: "all" | "tabs") => {
    setReferenceScope(scope);
    setReferenceIndex(0);
  };

  const referenceCount = (editor: ComposerHandle) => editor.snapshot().filter((segment) => segment.type === "reference"
    || (segment.type === "quote" && segment.quote.tabId && segment.quote.url)).length;

  const addReferences = (items: ComposerReference[], preserveSelectionText = false) => {
    const editor = composerRef.current;
    if (!editor || !items.length) return;
    const count = referenceCount(editor);
    const room = Math.max(0, MAX_PROMPT_REFERENCES - count);
    if (items.length > room) setActionError(t(`一次最多添加 ${MAX_PROMPT_REFERENCES} 条引用。`, `Add up to ${MAX_PROMPT_REFERENCES} references per message.`));
    else setActionError("");
    if (room) editor.insertReferences(items.slice(0, room), { preserveSelectionText });
    else editor.restoreReferenceCaret();
  };

  const pickLocalPaths = async (kind: "file" | "folder") => {
    if (busy || pendingPathPicker.current || promptModeNow !== "local") return;
    const conversationId = activeId;
    const editor = composerRef.current;
    const isCurrent = () => mounted.current && shownId.current === conversationId && !inertRef.current && composerRef.current === editor;
    pendingPathPicker.current = true;
    setPickingPaths(true);
    setTabPicker(null);
    try {
      const paths = await window.piBrowser.shell.pickReferencePaths(kind);
      if (!isCurrent()) return;
      if (!paths.length) editor?.restoreReferenceCaret();
      else addReferences(paths.map((path) => ({ type: kind, path, title: path.split(navigator.platform.startsWith("Win") ? /[\\/]/ : "/").filter(Boolean).at(-1) ?? path })));
    } catch {
      if (isCurrent()) {
        setActionError(t("无法打开本地选择器，请重试。", "Couldn't open the local picker. Try again."));
        editor?.restoreReferenceCaret();
      }
    } finally {
      pendingPathPicker.current = false;
      if (mounted.current) setPickingPaths(false);
    }
  };

  const referenceNeedle = referenceQuery.trim().toLowerCase();
  const matchingTabs = referenceTabs.filter((tab) => `${tab.title} ${tab.url}`.toLowerCase().includes(referenceNeedle));
  const showAllTabs = !referenceNeedle && matchingTabs.length > 1;
  const pickTabs = (tabs: TabSummary[]) => {
    setTabPicker(null);
    addReferences(tabs.map((tab) => ({ type: "webpage", tabId: tab.id, title: (tab.title || tab.url).slice(0, 300), url: tab.url })));
  };
  const localReferenceActions = ([
    { kind: "file", icon: "upload", label: t("上传本地文件", "Upload local files") },
    { kind: "folder", icon: "folder", label: t("选择本地文件夹", "Select a local folder") },
  ] as const).filter(({ label }) => referenceScope === "all" && promptModeNow === "local" && label.toLowerCase().includes(referenceNeedle));
  const rowCount = localReferenceActions.length + Number(showAllTabs) + matchingTabs.length;
  const activeReferenceIndex = Math.min(referenceIndex, rowCount - 1);
  const referenceLabel = tabPicker ? t("关闭引用面板", "Close reference picker") : t("添加引用内容", "Add a reference");

  const tabPickerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeTabPicker();
      return;
    }
    if (event.key === "Enter" && event.target === referenceSearchRef.current) {
      event.preventDefault();
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-reference-option="${activeReferenceIndex}"]`)?.click();
      return;
    }
    if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || !rowCount) return;
    event.preventDefault();
    const next = (activeReferenceIndex + (event.key === "ArrowDown" ? 1 : -1) + rowCount) % rowCount;
    setReferenceIndex(next);
    const row = event.currentTarget.querySelector<HTMLButtonElement>(`[data-reference-option="${next}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  };

  const toggleNode = (entryKey: number, open: boolean) => {
    setNodeOverrides((current) => {
      const next = new Map(current);
      next.set(entryKey, !open);
      return next;
    });
  };

  const toggleFullOutput = (entryKey: number) => {
    setFullOutputs((current) => {
      const next = new Set(current);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  /** Every level of the step tree flips the same way: remember the reader's choice for that row. */
  const flip = (setter: (updater: (current: ReadonlyMap<number, boolean>) => ReadonlyMap<number, boolean>) => void, key: number, open: boolean) => {
    setter((current) => new Map(current).set(key, !open));
  };

  const page = activeTab?.url && activeTab.url !== "about:blank" ? activeTab : undefined;
  const pageTitle = page?.title || page?.url;
  const visiblePageActions = page && pageActionEnabled ? pageContextActions?.filter((item) => item.matches(page.url)) : undefined;
  const pageActionStatus = pageAction?.scope === pageActionScope ? pageAction.status : undefined;

  function beginPageAction(id: string, status: string): boolean {
    const editor = composerRef.current;
    if (!pageActionEnabled || !editor || pageActionRef.current || actionLock.current || composerComposing) return false;
    if (referenceCount(editor) >= MAX_PROMPT_REFERENCES) {
      setActionError(t(
        "引用已达到上限，请先移除一项。", "The reference limit is reached. Remove a reference first.",
      ));
      return false;
    }
    editor.rememberReferenceCaret();
    setTabPicker(null);
    setActionError("");
    const action = { id, scope: pageActionScope, status };
    pageActionRef.current = action;
    setPageAction(action);
    return true;
  }

  function finishPageAction(id: string, reference?: ComposerReference, restoreFocus = false) {
    const action = pageActionRef.current;
    if (!action || action.id !== id || action.scope !== pageActionScope || pageActionScopeRef.current !== action.scope
      || conversations.activeId() !== activeId) return;
    pageActionRef.current = null;
    setPageAction(null);
    if (reference) addReferences([reference], true);
    else if (restoreFocus) composerRef.current?.restoreReferenceCaret();
  }
  const newTabEmpty = variant === "newTab" && entries.length === 0;
  // Tabbit shows 新对话 only while there is a conversation to leave: the blank new-tab surface and
  // the blank right panel (no entries, nothing running, no saved session) do not render it.
  const hasConversation = active.running || entries.length > 0 || Boolean(active.sessionFile);
  // The store's title is the first prompt, or the name the user gave the conversation in history; a
  // failed first prompt leaves the title behind without a user row, which keeps the plain title.
  const firstPrompt = entries.find((entry) => entry.kind === "user");
  const conversationTitle = (firstPrompt && active.title) || firstPrompt?.text || "新对话";

  // Any key or pointer press on the page counts as the user starting to work: the mark listens for the
  // first one only while it is idle on this tab.
  const markSettled = settledMarkTab === tabId;
  useEffect(() => {
    if (!newTabEmpty || markSettled) return;
    // The pose in flight is kept as an inline style first: the settled class removes the keyframes,
    // which would otherwise snap the mark to rest.
    const settle = () => {
      const mark = markRef.current;
      if (mark) mark.style.transform = getComputedStyle(mark).transform;
      setSettledMarkTab(tabId);
    };
    document.addEventListener("pointerdown", settle, true);
    document.addEventListener("keydown", settle, true);
    return () => {
      document.removeEventListener("pointerdown", settle, true);
      document.removeEventListener("keydown", settle, true);
    };
  }, [newTabEmpty, markSettled, tabId]);
  useEffect(() => {
    const mark = markRef.current;
    if (!markSettled || !mark || !mark.style.transform) return;
    // The pose is read once so it is the current style, not only a pending one, when the move starts.
    void getComputedStyle(mark).transform;
    mark.style.transition = "transform 640ms cubic-bezier(.4, 0, .2, 1)";
    mark.style.transform = "none";
  }, [markSettled, tabId]);

  const copyAnswer = async (entry: Entry) => {
    try {
      if (!await copyText(entry.text)) throw new Error("Clipboard copy was rejected");
      if (!mounted.current) return;
      setCopiedKey(entry.key);
      window.setTimeout(() => {
        if (mounted.current) setCopiedKey((current) => current === entry.key ? null : current);
      }, 1200);
    } catch {
      if (mounted.current) setActionError("复制回答失败，请允许剪贴板访问后重试。");
    }
  };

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
  const canFork = (prompt?: Entry["prompt"]) => Boolean(active.sessionFile && !active.running && prompt?.taskId && prompt.sessionEndId);
  const canRegenerate = (prompt?: Entry["prompt"]) => canFork(prompt) && prompt?.sessionStartId !== undefined;

  /** The pasted images a turn carries, as composer draft sources and as prompt payloads. */
  const turnImages = (turn: Entry) => {
    const draftImages = (turn.images ?? []).map((src, index) => ({ name: turn.imageNames?.[index] ?? `image-${index + 1}`, src }));
    const images = draftImages.flatMap(({ name, src }): PromptImage[] => {
      const match = /^data:([^;]+);base64,(.+)$/u.exec(src);
      return match?.[1] && match[2] ? [{ name, mimeType: match[1], data: match[2] }] : [];
    });
    return { draftImages, images };
  };

  /** Forks the conversation after the turn this reply closes; the fork opens as a new conversation. */
  const forkFromReply = async (turn: Entry) => {
    const sessionFile = active.sessionFile;
    const taskId = turn.prompt?.taskId;
    if (!sessionFile || !taskId || !canFork(turn.prompt) || forkLock.current) return;
    forkLock.current = true;
    setActionError("");
    try {
      const forked = await window.piBrowser.history.fork(sessionFile, { taskId });
      if (!mounted.current || conversations.activeId() !== activeId) return;
      if (!forked) throw new Error("找不到会话记录。");
      switchDraft(conversations.loadFromHistory(forked), "已从此处分叉为新会话");
      setFocusSeq((seq) => seq + 1);
    } catch {
      if (mounted.current && conversations.activeId() === activeId) setActionError("分叉会话失败，请刷新历史后重试。");
    } finally {
      forkLock.current = false;
    }
  };

  /** Reruns the original prompt in a fork of the context preceding its task. */
  const regenerateFromReply = async (turn: Entry, model?: { providerId: string; modelId: string }) => {
    const sessionFile = active.sessionFile;
    const prompt = turn.prompt;
    if (!sessionFile || !prompt?.taskId || !canRegenerate(prompt) || forkLock.current || actionLock.current) return;
    const { draftImages, images } = turnImages(turn);
    if (!turn.text.trim() && !images.length && !prompt.references?.length) {
      setActionError("无法重新回答：这一轮没有可重发的内容。");
      return;
    }
    // An external Agent reads its images from a task directory, which only Local mode has.
    if (backendSelection && (prompt.mode ?? mode) !== "local" && images.length) {
      setActionError(t("外部 Agent 在对话模式下收不到图片，这一轮无法重新回答。", "An external agent cannot receive images in Chat mode, so this turn cannot be answered again."));
      return;
    }
    forkLock.current = true;
    setActionError("");
    let conversationId: string | undefined;
    try {
      const forked = prompt.sessionStartId === null ? null : await window.piBrowser.history.fork(sessionFile, { taskId: prompt.taskId, before: true });
      if (!mounted.current || conversations.activeId() !== activeId) return;
      if (prompt.sessionStartId !== null && !forked?.sessionFile) throw new Error("找不到会话记录。");
      conversationId = forked ? conversations.loadFromHistory(forked) : conversations.startDraft(active.project);
      switchDraft(conversationId, "正在重新回答…");
      setFocusSeq((seq) => seq + 1);
      const promptMode = prompt.mode ?? mode;
      const { references, htmlContent, sourceDetached } = prompt;
      const markup = images.length ? turn.markup : undefined;
      conversations.beginPrompt(turn.text, draftImages, markup, promptMode, turn.capsuleMarkup, { references, htmlContent, sourceDetached });
      const taskId = await window.piBrowser.agent.prompt(turn.text, {
        ...(forked ? { conversation: forked.sessionFile, continued: true } : {}),
        projectId: (forked ? forked.project : active.project)?.id ?? null,
        mode: promptMode,
        // An external backend brings its own model, so a regeneration only carries a pi model
        // override while the built-in agent is the one answering.
        ...(backendSelection ? { backend: backendSelection } : model ? { model } : {}),
        images,
        markup,
        references,
        matchReferenceUrls: true,
        htmlContent,
        sourceDetached,
      });
      if (taskId !== "queued") conversations.attach(conversationId, taskId);
    } catch (error) {
      if (conversationId) conversations.failPrompt(conversationId);
      if (mounted.current && conversations.activeId() === (conversationId ?? activeId)) {
        setActionError(error instanceof Error && error.message.includes(ELEMENT_REFERENCE_STALE)
          ? t("原来引用的元素已失效。请回到原网页，重新点选后发送。", "The original element is stale. Return to its page, pick it again, and send a new message.")
          : "重新回答失败，请重试。");
      }
    } finally {
      forkLock.current = false;
    }
  };

  /** Resends a failed turn's prompt in the same conversation, like Tabbit's error-block 重试: the
   * old error row stays and the new turn lands below it. */
  const retryFailedTurn = async (turn: Entry) => {
    const prompt = turn.prompt;
    if (!prompt || active.running || actionLock.current || forkLock.current) return;
    const { draftImages, images } = turnImages(turn);
    if (!turn.text.trim() && !images.length && !prompt.references?.length) {
      setActionError(t("无法重试：这一轮没有可重发的内容。", "There is nothing to resend for this turn."));
      return;
    }
    const promptMode = prompt.mode ?? mode;
    // An external Agent reads its images from a task directory, which only Local mode has.
    if (backendSelection && promptMode !== "local" && images.length) {
      setActionError(t("外部 Agent 在对话模式下收不到图片，这一轮无法重试。", "An external agent cannot receive images in Chat mode, so this turn cannot be retried."));
      return;
    }
    actionLock.current = true;
    setActionError("");
    const { sessionFile, continued, project } = active;
    const markup = images.length ? turn.markup : undefined;
    const conversationId = conversations.beginPrompt(turn.text, draftImages, markup, promptMode, turn.capsuleMarkup, {
      references: prompt.references, htmlContent: prompt.htmlContent, sourceDetached: prompt.sourceDetached,
    });
    atBottomRef.current = true;
    setAtBottom(true);
    onPromptSent();
    try {
      const taskId = await window.piBrowser.agent.prompt(turn.text, {
        ...(sessionFile ? { conversation: sessionFile, ...(continued ? { continued: true } : {}) } : {}),
        projectId: project?.id ?? null,
        mode: promptMode,
        ...(backendSelection ? { backend: backendSelection } : {}),
        images,
        markup,
        references: prompt.references,
        matchReferenceUrls: true,
        htmlContent: prompt.htmlContent,
        sourceDetached: prompt.sourceDetached,
      });
      if (taskId !== "queued") conversations.attach(conversationId, taskId);
    } catch (error) {
      conversations.failPrompt(conversationId);
      if (mounted.current && conversations.activeId() === conversationId) {
        setActionError(error instanceof Error && error.message.includes(ELEMENT_REFERENCE_STALE)
          ? t("原来引用的元素已失效。请回到原网页，重新点选后发送。", "The original element is stale. Return to its page, pick it again, and send a new message.")
          : t("重试失败，请重试。", "Retry failed. Please try again."));
      }
    } finally {
      actionLock.current = false;
    }
  };

  // The model list a regeneration may pick: the same options the quick switcher offers (built-ins
  // with a stored key plus custom endpoints), as provider/model id pairs.
  const regenOptions = useMemo(() => {
    if (!modelView) return [];
    const list: { providerId: string; modelId: string; label: string }[] = [];
    const seen = new Set<string>();
    for (const provider of catalog.providers) {
      if (modelView.hasApiKeys[provider.id] !== true) continue;
      for (const model of provider.models) {
        const value = `${provider.id}\n${model.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        list.push({ providerId: provider.id, modelId: model.id, label: model.name });
      }
    }
    for (const provider of modelView.customProviders) {
      for (const model of provider.models) {
        const value = `${provider.id}\n${model.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        list.push({ providerId: provider.id, modelId: model.id, label: model.name || model.id });
      }
    }
    return list;
  }, [modelView, catalog.providers]);

  const openGroups = new Set(rows.flatMap((row) => row.kind === "execution" && (groupOverrides.get(row.key) ?? row.running) ? [row.key] : []));
  const groupIsOpen = (key: number) => openGroups.has(key);

  const renderEntry = (entry: Entry, groupKey?: number) => {
    switch (entry.kind) {
      case "user": {
        // The user row is a right-aligned column: the bubble, then its meta line (time + actions).
        // A capsule prompt renders as chips (the capsule, then its quoted selections) instead of its text.
        const chips = entry.images?.length ? null : capsuleChips(entry.capsuleMarkup);
        const elementMarkup = entry.followUpMarkup ?? entry.prompt?.htmlContent;
        return (
          <div key={entry.key} className="entry-row">
            <div className={`entry user ${entry.error ? "error" : ""}`}>
              <div className="user-bubble">
                {elementMarkup?.includes('data-type="element"')
                  ? <UserElementReferences html={elementMarkup} names={entry.imageNames ?? []} images={entry.images ?? []} />
                  : entry.images?.length
                  ? <UserImages
                      text={entry.text}
                      markup={entry.markup}
                      names={entry.imageNames ?? []}
                      images={entry.images}
                    />
                  : chips ? userCapsulesView(chips.chips, chips.text) : <Markdown text={entry.text} />}
              </div>
              <div className="user-meta">
                {entry.at ? <time className="message-time" dateTime={new Date(entry.at).toISOString()}>{formatClock(entry.at)}</time> : null}
                <button className="message-action" title={copiedKey === entry.key ? "已复制" : ""} aria-label={copiedKey === entry.key ? "已复制" : "复制这条消息"} onClick={() => void copyAnswer(entry)}>
                  <PanelIcon name={copiedKey === entry.key ? "check" : "copy"} />
                </button>
              </div>
            </div>
          </div>
        );
      }
      case "agent": {
        const model = (entry.model ?? active.model)?.modelName ?? (defaultModelName || "未配置模型");
        const process = groupKey !== undefined || entry.phase === "commentary";
        const turn = groupKey === undefined ? replyPrompts.get(entry.key) : undefined;
        const canForkTurn = canFork(turn?.prompt);
        const canRegenerateTurn = canRegenerate(turn?.prompt);
        const footerResult = footerResults.get(entry.key);
        const retryTurn = entry.error ? errorTurns.get(entry.key) : undefined;
        return (
          <div key={entry.key} className={`entry agent ${process ? "process" : ""} ${entry.error ? "error" : ""} ${entry.streaming ? "streaming" : ""}`} aria-busy={entry.streaming || undefined}>
            {entry.error ? (
              <>
                <p className="agent-error-text" role="alert">{agentErrorText(entry.text, entry.providerError === true)}</p>
                {retryTurn ? (
                  <button type="button" className="agent-retry" disabled={running || busy} onClick={() => void retryFailedTurn(retryTurn)}>
                    {t("重试", "Retry")}
                  </button>
                ) : null}
              </>
            ) : <Markdown text={entry.text} onOpenLocalFile={localAgentKeys.has(entry.key) ? openLocalFile : undefined} />}
            {(() => {
              // Citation row (B-018/B-036): the pages this turn explicitly referenced.
              const sources = entry.sources;
              if (!sources?.length) return null;
              return (
                <div className="source-row" aria-label="来源">
                  {sources.map((source) => (
                    <a
                      key={source.url}
                      className="source-chip"
                      href={source.url}
                      title={source.url}
                      onClick={(event) => {
                        // Sources open in a new tab, like the message's own links.
                        event.preventDefault();
                        void window.piBrowser.tabs.create(source.url);
                      }}
                    >
                      {source.title || source.url}
                    </a>
                  ))}
                </div>
              );
            })()}
            {turn && turn !== runningPrompt ? (
              <div className="message-footer">
                <button className="message-action" title={copiedKey === entry.key ? "已复制" : ""} aria-label={copiedKey === entry.key ? "已复制" : "复制回答"} onClick={() => void copyAnswer(entry)}>
                  <PanelIcon name={copiedKey === entry.key ? "check" : "copy"} />
                </button>
                {/* The model lives in this control's accessible name and in the menu behind it, which
                    regenerates with the current model or another one; the tooltip names only the
                    action. A conversation that cannot be forked yet still names its model, so the
                    control stays and stays focusable; its tooltip only says it cannot regenerate. */}
                <button
                  className={`message-action model-trigger ${regenMenuKey === entry.key ? "on" : ""}`}
                  aria-haspopup={canRegenerateTurn ? "menu" : undefined}
                  aria-expanded={canRegenerateTurn ? regenMenuKey === entry.key : undefined}
                  aria-disabled={!canRegenerateTurn}
                  title={canRegenerateTurn ? (backendSelection ? "重新回答" : "重新或换模型回答") : "会话保存后才能重新回答"}
                  aria-label={canRegenerateTurn ? `重新回答（当前模型：${model}）` : `当前模型：${model}（会话保存后才能重新回答）`}
                  onClick={(event) => {
                    if (!canRegenerateTurn) return;
                    regenTriggerRef.current = event.currentTarget;
                    setRegenMenuPointer(event.detail > 0);
                    if (regenMenuKey === entry.key) closeRegenMenu(false);
                    else {
                      setRegenMenuKey(entry.key);
                      setRegenMenuView("main");
                    }
                  }}
                >
                  <PanelIcon name="refresh" />
                  <PanelIcon name="down" />
                </button>
                {canForkTurn ? (
                  <button className="message-action" title="分叉新会话" aria-label={`从回复「${entry.text.slice(0, 30)}」后分叉新会话`} onClick={() => void forkFromReply(turn)}>
                    <PanelIcon name="fork" />
                  </button>
                ) : null}
                {footerResult || entry.at ? (
                  <span className="message-meta">
                    {footerResult ? (
                      <span className={`entry result${footerResult.error ? " error" : ""}`}>
                        <span className="result-dot" aria-hidden />
                        <span>{footerResult.text}</span>
                      </span>
                    ) : null}
                    {footerResult && entry.at ? <span className="message-sep" aria-hidden>;</span> : null}
                    {entry.at ? <time className="message-time" dateTime={new Date(entry.at).toISOString()}>{formatClock(entry.at)}</time> : null}
                  </span>
                ) : null}
                {turn && canRegenerateTurn && regenMenuKey === entry.key ? (
                  <div ref={regenMenuRef} className={`regen-menu${regenMenuView === "models" ? " models" : ""}${regenMenuUp ? " up" : ""}`} data-pointer-open={regenMenuPointer ? "" : undefined} style={regenMenuMaxH === null ? undefined : { maxHeight: regenMenuMaxH }} role="menu" aria-label="重新回答或切换模型" tabIndex={-1} onKeyDown={onRegenMenuKeyDown}>
                    {regenMenuView === "main" ? (
                      <>
                        <button type="button" role="menuitem" tabIndex={-1} className="regen-option" onClick={() => { closeRegenMenu(true); void regenerateFromReply(turn); }}>
                          重新回答
                        </button>
                        {/* An external backend runs its own models, so the pi model list would
                            change nothing here; the row is left out instead of pretending. */}
                        {backendSelection ? null : (
                          <button type="button" role="menuitem" tabIndex={-1} className="regen-option" disabled={regenOptions.length === 0} title={regenOptions.length === 0 ? "没有可切换的模型，请先在设置中添加模型" : undefined} onClick={(event) => { setRegenMenuPointer(event.detail > 0); openRegenModels(); }}>
                            切换模型
                          </button>
                        )}
                      </>
                    ) : (
                      regenOptions.map((option) => (
                        <button
                          key={`${option.providerId}\n${option.modelId}`}
                          type="button"
                          role="menuitem"
                          tabIndex={-1}
                          className="regen-option"
                          onClick={() => { closeRegenMenu(true); void regenerateFromReply(turn, { providerId: option.providerId, modelId: option.modelId }); }}
                        >
                          {option.label}
                        </button>
                      ))
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      }
      case "thinking": {
        // A thinking (reasoning) node, Tabbit-aligned: one pill toggle over the raw text, opening
        // while it streams and closing itself when finished, like the tool nodes below.
        const open = nodeOverrides.get(entry.key) ?? Boolean(entry.streaming);
        return (
          <div key={entry.key} className={`entry thinking ${entry.streaming ? "streaming" : ""}`} aria-busy={entry.streaming || undefined}>
            <button type="button" className="tool-toggle" onClick={() => toggleNode(entry.key, open)} aria-expanded={open}>
              <span className="tool-toggle-main">
                <span className="thinking-title">思考过程</span>
                {entry.streaming ? <span className="tool-state">思考中…</span> : null}
              </span>
              <PanelIcon name="down" />
            </button>
            {open ? (
              <div className="tool-node">
                <pre className="thinking-text" aria-label="思考过程" tabIndex={0}>{entry.text}</pre>
              </div>
            ) : null}
          </div>
        );
      }
      case "file":
        return (
          <div key={entry.key} className="entry file">
            <button className="file-card" title={entry.path} aria-label={revealCardLabel(entry.text)} onClick={() => entry.path && void window.piBrowser.agent.reveal(entry.path).catch(() => {
              if (mounted.current) setActionError(revealFailedText(entry.text));
            })}>
              <span className="file-badge">{fileBadge(entry.text)}</span>
              <span className="file-name">{entry.text}</span>
              <span className="file-action">{REVEAL_ACTION}</span>
            </button>
          </div>
        );
      case "blocked":
        return (
          <div key={entry.key} className="entry blocked">
            <span className="entry-tag">已拦截</span>
            <span>{entry.text}</span>
          </div>
        );
      case "notice":
        return (
          <div key={entry.key} className={`entry notice ${entry.tone ?? "info"}`}>
            <span className="entry-tag">{entry.tone === "warning" ? "注意" : "提示"}</span>
            <span>{entry.text}</span>
          </div>
        );
      case "result":
        // The row its reply's footer already carries on the time's line renders once, there.
        if (footerResultKeys.has(entry.key)) return null;
        return (
          <div key={entry.key} className={`entry result ${entry.error ? "error" : ""}`}>
            <span className="result-dot" aria-hidden />
            <span>{entry.text}</span>
          </div>
        );
      case "browser":
        return (
          <div key={entry.key} className={`entry browser ${entry.error ? "error" : ""}`} data-receipt-status={entry.receiptStatus}>
            <span className="browser-head">
              <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : entry.receiptStatus === "ok" && !entry.incomplete ? "ok" : entry.receiptStatus === "uncertain" || entry.incomplete ? "review" : ""}`} aria-hidden />
              <span className="browser-text">{`浏览器任务 · ${entry.incomplete ? "已结束" : entry.text}`}</span>
            </span>
          </div>
        );
      case "mode":
        return (
          <div key={entry.key} className="entry mode">
            {entry.text}
          </div>
        );
      case "tool":
        return null;
    }
  };

  /** One step of the task: a browser receipt row, or an execution node with its three blocks. */
  const renderStep = (entry: Entry, autoOpen: boolean) => {
    if (entry.kind === "browser") {
      // A browser receipt is a step of the task: one quiet pill row whose state text and dot carry
      // the outcome. Issue codes, outcome and recovery details stay in the task receipts in the
      // session log, not in the conversation UI (2026-12-12 user decision, ADR 0022).
      return (
        <div key={entry.key} className={`entry tool browser-step ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`} data-receipt-status={entry.receiptStatus}>
          <div className="tool-block browser-step-head">
            <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : entry.receiptAttention || entry.receiptStatus === "uncertain" || entry.incomplete ? "review" : "ok"}`} aria-hidden />
            <span className="tool-text">{`浏览器任务 · ${entry.incomplete ? "已结束" : entry.text}`}</span>
          </div>
        </div>
      );
    }
    // The chat stream opens a running command. Local tasks keep the command details on demand.
    const open = nodeOverrides.get(entry.key) ?? (autoOpen && Boolean(entry.running));
    const command = toolCommand(entry.input);
    const returned = entry.running ? "等待命令返回…" : entry.output || (entry.incomplete ? "（未收到返回）" : "（无返回）");
    const elapsed = entry.running ? now - (entry.startedAt ?? now) : entry.durationMs ?? 0;
    const recent = recentOutput(returned);
    const trimmed = recent !== returned;
    const showFull = !trimmed || fullOutputs.has(entry.key);
    return (
      <div key={entry.key} className={`entry tool node ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`} data-tool={entry.tool}>
        <button type="button" className="tool-toggle" onClick={() => toggleNode(entry.key, open)} aria-expanded={open}>
          <span className="tool-toggle-main">
            <PanelIcon name={TOOL_ICON[entry.tool ?? ""] ?? "page"} />
            <span className="tool-title">{entry.text}</span>
            {entry.tool && entry.text !== entry.tool ? <span className="tool-name">{entry.tool}</span> : null}
            <span className="tool-state">{toolStatusLabel(entry)}</span>
            <span className="tool-time" aria-live="off">{formatDuration(elapsed)}</span>
          </span>
          <PanelIcon name="down" />
        </button>
        {open ? (
          <div className="tool-node">
            <pre className="tool-command" aria-label="命令内容" tabIndex={0}>{command || "（无参数）"}</pre>
            <pre className="tool-output" aria-label="命令返回" tabIndex={0}>{showFull ? returned : recent}</pre>
            {trimmed ? (
              <button type="button" className="tool-more" aria-expanded={showFull} onClick={() => toggleFullOutput(entry.key)}>
                {showFull ? "仅显示最近输出" : "展开更多输出"}
              </button>
            ) : null}
            {entry.exitCode === undefined ? null : <p className="tool-exit">{`退出码 ${entry.exitCode}`}</p>}
          </div>
        ) : null}
      </div>
    );
  };

  const renderStage = (stage: StageRow) => {
    const autoOpen = Boolean(stage.chat);
    const steps = stage.entries.filter(isVisibleStep);
    const runs = runsOf(steps, (entry) => entry.kind === "browser" ? `receipt:${entry.key}` : entry.tool ?? "");
    const renderRuns = () => runs.map((run) => {
      if (run.entries.length === 1) return renderStep(run.entries[0]!, autoOpen);
      const open = runOverrides.get(run.key) ?? (autoOpen && run.entries.some((entry) => entry.running));
      return (
        <div key={run.key} className="tool-run">
          <button type="button" className="tool-toggle tool-run-head" onClick={() => flip(setRunOverrides, run.key, open)} aria-expanded={open}>
            <span className="tool-toggle-main">
              <PanelIcon name={TOOL_ICON[run.bucket] ?? "page"} />
              <span className="tool-title">{runLabel(run.bucket, run.entries.length)}</span>
            </span>
            <PanelIcon name="down" />
          </button>
          {open ? <div className="tool-run-body">{run.entries.map((entry) => renderStep(entry, autoOpen))}</div> : null}
        </div>
      );
    });
    const open = stageOverrides.get(stage.key) ?? (autoOpen && stage.entries.some((entry) => entry.running));
    const kinds = [...new Set(stage.entries.map(stepKind))];
    const title = kinds.map((kind) => STAGE_LABEL[kind]).join("、");
    const state = stageStatusLabel(stage.entries);
    return (
      <div key={`stage-${stage.key}`} className="tool-stage">
        {stage.showSummary && steps.length ? (
          <>
            <button type="button" className="tool-toggle tool-stage-head" onClick={() => flip(setStageOverrides, stage.key, open)} aria-expanded={open}>
              <span className="tool-toggle-main">
                <PanelIcon name={STAGE_ICON[kinds[0] ?? "other"]} />
                <span className="tool-title">{title}</span>
                {state ? <span className="tool-state">{state}</span> : null}
              </span>
              <PanelIcon name="down" />
            </button>
            {open ? <div className="tool-stage-body">{renderRuns()}</div> : null}
          </>
        ) : stage.showSummary ? (
          <div className="tool-block tool-stage-label">
            <PanelIcon name={STAGE_ICON[kinds[0] ?? "other"]} />
            <span className="tool-title">{title}</span>
            {state ? <span className="tool-state">{state}</span> : null}
          </div>
        ) : renderRuns()}
      </div>
    );
  };

  return (
    <div className={`agent-panel ${promptModeNow === "local" ? "local" : ""} ${variant === "newTab" ? "new-tab" : ""} ${newTabEmpty ? "empty" : ""} ${variant === "newTab" && historyOpen ? "history-column-open" : ""}`} inert={inert}>
      {variant === "newTab" && !newTabEmpty && !historyOpen ? (
        // The session surface has no page header: one control in the corner reveals the sidebar,
        // and the conversation's own actions live inside it.
        <button className="sidebar-toggle" aria-label="展开侧边栏" aria-expanded={historyOpen} onClick={(event) => onToggleHistory(event.currentTarget)}>
          <PanelIcon name="panelLeft" />
        </button>
      ) : null}
      {variant === "sidebar" || newTabEmpty ? (
        <div className="agent-head">
          {/* The new-tab surface keeps its actions in the top-left corner in every state, so they come
              before the conversation title rather than being pushed to the right. */}
          <span className="head-actions">
            {variant === "newTab" ? (
              // Tabbit-shaped: the new-tab surface keeps history in a left column behind one toggle.
              <button className={`nav ${historyOpen ? "on" : ""}`} aria-label={historyOpen ? "收起历史会话" : "展开历史会话"} aria-expanded={historyOpen} aria-pressed={historyOpen} onClick={(event) => onToggleHistory(event.currentTarget)}>
                <PanelIcon name="panelLeft" />
              </button>
            ) : null}
            {variant === "sidebar" && hasConversation ? (
              // Tabbit's right panel shows 新对话 in the top bar only once a session exists; the
              // new-tab surface keeps its conversation actions in the sidebar lists instead.
              <button className="nav" aria-label="新对话" onClick={() => newConversation()}>
                <PanelIcon name="new" />
              </button>
            ) : null}
            {variant === "sidebar" ? <button className="nav" title="历史会话" aria-label="历史会话" onClick={(event) => onToggleHistory(event.currentTarget)}>
              <PanelIcon name="history" />
            </button> : null}
            {!newTabEmpty ? <button ref={searchTriggerRef} className={`nav ${searchOpen ? "on" : ""}`} aria-label="搜索对话" aria-expanded={searchOpen} onClick={() => {
              if (searchOpen) closeSearch();
              else openSearch();
            }}>
              <PanelIcon name="search" />
            </button> : null}
          </span>
          {variant === "newTab" && !newTabEmpty ? <h1 className="new-tab-title" data-tooltip-overflow={conversationTitle}>{conversationTitle}</h1> : null}
        </div>
      ) : null}
      {searchOpen ? (
        <div className="agent-search" onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.stopPropagation();
            closeSearch();
          }
        }}>
          <label className="search-pill">
            <PanelIcon name="search" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索对话内容"
              aria-label="搜索对话内容"
              spellCheck={false}
            />
          </label>
          <span className="hint" aria-live="polite">
            {matches ? `${matches.size} 条匹配` : ""}
          </span>
        </div>
      ) : null}
      <div className="agent-thread" data-task-id={active.taskId ?? undefined}>
        <div className="agent-log" role="region" aria-label="对话内容" tabIndex={0} ref={listRef} onScroll={onScroll}>
          {matches?.size === 0 ? (
            <div className="agent-no-match">
              <p>没有匹配的对话内容</p>
              <button className="chip" onClick={() => { setQuery(""); searchInputRef.current?.focus(); }}>清除搜索</button>
            </div>
          ) : null}
          {entries.length === 0 && !needle && variant === "sidebar" && promptModeNow === "chat" ? (
            <div className="agent-suggestions" aria-label="页面操作建议">
              {CHAT_SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion.label}
                  type="button"
                  className="agent-suggestion"
                  data-capsule={suggestion.icon}
                  aria-label={suggestion.label}
                  aria-describedby={`suggestion-${suggestion.icon}`}
                  onClick={() => { composerRef.current?.insertCapsule({ id: Date.now(), label: suggestion.label, icon: suggestion.icon, prompt: suggestion.prompt }); composerRef.current?.focus(); }}
                >
                  <PanelIcon name={suggestion.icon} />
                  <span className="agent-suggestion-label">{suggestion.label}</span>
                  <span className="agent-suggestion-prompt">{suggestion.prompt}</span>
                  <span className="agent-suggestion-badge" aria-hidden="true">荐</span>
                  {/* Tabbit's hover card: the full prompt above the row after a 500ms dwell. */}
                  <span className="agent-suggestion-card" id={`suggestion-${suggestion.icon}`} role="tooltip">
                    <span className="agent-suggestion-card-title">{suggestion.label}</span>
                    <span className="agent-suggestion-card-prompt">{suggestion.prompt}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {visibleRows.map((row) => {
            if (row.kind !== "execution") {
              if (!matches && row.groupKey !== undefined && !groupIsOpen(row.groupKey)) return null;
              return row.kind === "stage" ? renderStage(row) : renderEntry(row.entry, row.groupKey);
            }
            const open = groupIsOpen(row.key);
            const elapsed = row.running ? Math.max(0, now - (row.startedAt ?? now)) : row.durationMs;
            return (
              <div key={`group-${row.key}`} className="tool-group">
                <button type="button" className="tool-toggle tool-group-head" onClick={() => flip(setGroupOverrides, row.key, open)} aria-expanded={open}>
                  <span className="tool-group-title">执行步骤</span>
                  {row.running ? <span className="tool-state">执行中</span> : null}
                  <PanelIcon name="down" />
                  {elapsed === undefined ? null : <span className="tool-group-duration" aria-live="off">{`用时 ${formatDuration(elapsed)}`}</span>}
                </button>
              </div>
            );
          })}
          {/* Scrollable blank tail: reaching the true end is visually obvious. */}
          {entries.length > 0 ? <div className="agent-tail" aria-hidden /> : null}
        </div>
        {!searchOpen && !atBottom && entries.length > 0 ? (
          <button className="jump-bottom" aria-label="回到底部" onClick={jumpToBottom}>
            <PanelIcon name="down" />
          </button>
        ) : null}
      </div>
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
          <button className="chip" onClick={() => { setActionError(""); setInitialRetry((seq) => seq + 1); }}>重试读取状态</button>
        ) : null}
        {/* Queued follow-ups (Tabbit 2.0.50 local mode, 2026-12-17 CDP): a section above the
            composer, outside the transcript, so a waiting message never sits among the running
            task's rows. Each row can be added to the current turn (立即追问) or withdrawn. */}
        {active.queue.length ? (
          <section className="agent-queue" aria-label={t("待发送消息", "Messages to send")}>
            <div className="agent-queue-head" role="status">
              <PanelIcon name="listEnd" />
              <span>{t("将在本轮结束后发送", "Will be sent after this turn")}</span>
            </div>
            {active.queue.map((item) => (
              <div key={item.id} className="agent-queue-item" data-queued-message-id={item.id}>
                <div className="agent-queue-row">
                  {item.images?.length ? (
                    <span className="agent-queue-thumbs" aria-hidden="true">
                      {item.images.map((src, index) => <img key={index} src={src} alt="" />)}
                    </span>
                  ) : null}
                  <div className="agent-queue-text" title={item.text}>{item.text}</div>
                  <button
                    type="button"
                    className="agent-queue-advance"
                    title={t("立即追加到当前轮次", "Add to the current turn now")}
                    aria-busy={item.steering || undefined}
                    disabled={item.steering || item.submitting}
                    onClick={() => steerQueued(item)}
                  >
                    <PanelIcon name="spinner" />
                    <span>{t("立即追问", "Ask now")}</span>
                  </button>
                  <button
                    type="button"
                    className="agent-queue-remove"
                    aria-label={t("删除待发送消息", "Delete queued message")}
                    title={t("删除待发送消息", "Delete queued message")}
                    disabled={item.steering || item.submitting}
                    onClick={() => removeQueued(item)}
                  >
                    <PanelIcon name="trash" />
                  </button>
                </div>
              </div>
            ))}
          </section>
        ) : null}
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
                setFocusSeq((seq) => seq + 1);
              }}
            />
          </div>
          {page && pageTitle && !active.companionId ? (
            // Page-attachment chip inside the card top (Tabbit side-panel CDP, 2026-12-12): the site
            // favicon (glyph when absent) plus the page title only — no label or URL text, the URL
            // stays in the tooltip. Renders in every mode. The link button toggles the implicit page
            // grant (B-020, aligned with Tabbit's connected/disconnected row): detaching dims the row
            // and flips the button to 恢复引用; the next prompt then carries no page context. Only a
            // local task borrows the source tab, so the button renders in local mode only.
            <div className={`agent-page${pageDetached ? " agent-page-detached" : ""}`} title={page.title && page.title !== page.url ? `${pageTitle}\n${page.url}` : page.url}>
              {page.favicon ? <TabFavicon className="agent-page-favicon" src={page.favicon} fallback={<PanelIcon name="page" />} /> : <PanelIcon name="page" />}
              <span className="agent-page-title" role="status" aria-live="polite">{pageActionStatus ?? pageTitle}</span>
              {visiblePageActions?.map(({ id, View }) => (
                <View key={id + ":" + pageActionScope} tab={page} active={pageAction?.id === id && pageAction.scope === pageActionScope}
                  begin={(status) => beginPageAction(id, status)}
                  finish={(reference, restoreFocus) => finishPageAction(id, reference, restoreFocus)}
                  reportError={(message) => { if (pageActionScopeRef.current === pageActionScope) setActionError(message); }} />
              ))}
              {promptModeNow === "local" ? (
                <button
                  type="button"
                  className="agent-page-link"
                  aria-label={pageDetached ? "恢复引用" : "取消引用"}
                  title={pageDetached ? "恢复引用" : "取消引用"}
                  onClick={(event) => { event.stopPropagation(); setPageDetached((detached) => !detached); }}
                >
                  <PanelIcon name="link" />
                </button>
              ) : null}
            </div>
          ) : null}
          <Composer
            ref={composerRef}
            placeholder={running ? "执行中…可先写下来" : variant === "newTab" ? (newTabEmpty ? NEW_TAB_PLACEHOLDER[promptModeNow] : "继续提问") : screenshotAvailable ? t("在页面划词，或截图提问", "Select text on the page, or ask with a screenshot") : "输入任务，或问问当前页面"}
            placeholderCycle={variant === "newTab" && newTabEmpty && !running ? NEW_TAB_PLACEHOLDERS[promptModeNow] : undefined}
            ariaKeyshortcuts={variant === "newTab" ? `Enter ${SEARCH_MODIFIER}+Enter` : "Enter"}
            onChange={composerChange}
            onPasteFilePaths={(paths) => setPastedFilePaths((previous) => new Set([...previous, ...paths]))}
            onEnter={composerEnter}
            onKeyDown={composerKeyDown}
            onOverflow={(count) => setActionError(`一次最多发送 9 张图片，其余 ${count} 张未添加。`)}
            onReadFailure={() => setActionError("读取粘贴的图片失败，请重新粘贴。")}
            onTooLarge={(limitMb) => setActionError(`图片超过 ${limitMb} MB，未添加。`)}
            onFocus={() => setComposerActionsDismissed(false)}
            onBlur={() => setComposerComposing(false)}
            onCompositionStart={() => {
              setComposerComposing(true);
              setCompletions(null);
            }}
            onCompositionEnd={() => setComposerComposing(false)}
          />
          {tabPicker && (
            <div className={`tab-picker${tabPickerBelow ? " below" : ""}`} id={tabPickerId} role="dialog" aria-label={t("添加引用内容", "Add a reference")} ref={tabPickerRef} style={{ maxHeight: tabPickerMaxHeight }} onKeyDown={tabPickerKeyDown}>
              <label className="search-pill tab-picker-search">
                <PanelIcon name="search" />
                <input ref={referenceSearchRef} value={referenceQuery} placeholder={t("搜索引用内容…", "Search references…")} aria-label={t("搜索引用内容", "Search references")} onChange={(event) => {
                  setReferenceQuery(event.target.value);
                  setReferenceIndex(0);
                }} />
              </label>
              <div className="tab-picker-scopes" role="tablist" aria-label={t("引用范围", "Reference categories")} onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "all" : event.key === "End" ? "tabs" : referenceScope === "all" ? "tabs" : "all";
                selectReferenceScope(next);
                event.currentTarget.querySelector<HTMLButtonElement>(`[data-scope="${next}"]`)?.focus();
              }}>
                {(["all", "tabs"] as const).map((scope) => (
                  <button key={scope} type="button" role="tab" id={`${tabPickerId}-${scope}`} aria-controls={`${tabPickerId}-content`} aria-selected={referenceScope === scope} tabIndex={referenceScope === scope ? 0 : -1} data-scope={scope} onClick={() => selectReferenceScope(scope)}>
                    {scope === "all" ? t("所有", "All") : t("标签页", "Tabs")}
                  </button>
                ))}
              </div>
              <div className="tab-picker-results" id={`${tabPickerId}-content`} role="tabpanel" aria-labelledby={`${tabPickerId}-${referenceScope}`}>
                {localReferenceActions.length ? <div className="tab-picker-heading">{t("添加", "Add")}</div> : null}
                {localReferenceActions.map(({ kind, icon, label }, index) => (
                  <button key={kind} type="button" data-reference-option={index} data-active={index === activeReferenceIndex} onPointerMove={() => setReferenceIndex(index)} onClick={() => void pickLocalPaths(kind)}>
                    <PanelIcon name={icon} /><span className="tab-picker-title">{label}</span>
                  </button>
                ))}
                {referenceScope === "all" && matchingTabs.length ? <div className="tab-picker-heading">{t("标签页", "Tabs")}</div> : null}
                {showAllTabs ? (
                  <button type="button" data-reference-option={localReferenceActions.length} data-active={localReferenceActions.length === activeReferenceIndex} onPointerMove={() => setReferenceIndex(localReferenceActions.length)} onClick={() => pickTabs(matchingTabs)}>
                    <PanelIcon name="windows" /><span className="tab-picker-title">{t(`所有已打开标签页 (${matchingTabs.length})`, `All open tabs (${matchingTabs.length})`)}</span>
                  </button>
                ) : null}
                {matchingTabs.map((tab, offset) => {
                  const index = localReferenceActions.length + Number(showAllTabs) + offset;
                  return (
                    <button key={tab.id} type="button" data-reference-option={index} data-active={index === activeReferenceIndex} title={tab.url} onPointerMove={() => setReferenceIndex(index)} onClick={() => pickTabs([tab])}>
                      {tab.favicon ? <TabFavicon src={tab.favicon} fallback={<PanelIcon name="globe" />} /> : <PanelIcon name="globe" />}
                      <span className="tab-picker-title">{tab.title || tab.url}</span>
                      <span className="tab-picker-kind">{t("– 标签页", "– Tab")}</span>
                    </button>
                  );
                })}
                {!rowCount ? <div className="tab-picker-empty">{referenceNeedle ? t("找不到匹配的引用", "No matching references") : t("暂无可引用的标签页", "No tabs to reference")}</div> : null}
              </div>
            </div>
          )}
          {/* One toolbar language on the blank tab, session page and sidebar: the same reference,
              mode, model and primary-action positions at every width. The project strip lives above
              the editor (Tabbit's composer header), not in this bar. */}
          <div className="agent-bar session-bar">
            <div className="bar-left">
              {!active.companionId ? <button
                ref={referenceTriggerRef}
                type="button"
                className="bar-pill session-reference"
                title={referenceLabel}
                aria-label={referenceLabel}
                aria-haspopup="dialog"
                aria-expanded={Boolean(tabPicker)}
                aria-controls={tabPicker ? tabPickerId : undefined}
                disabled={busy && !tabPicker}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => tabPicker ? closeTabPicker() : openTabPicker("toolbar")}
              >
                {tabPicker ? <PanelIcon name="close" /> : <span className="bar-at" aria-hidden>@</span>}
              </button> : null}
              <div className="mode-pills" role="group" aria-label={active.companionId ? t("手机会话模式", "Mobile chat mode") : "权限模式"} data-mode={stickyMode ?? mode}>
                {(["local", "chat"] as const).map((value) => {
                  // The pills say which mode this conversation runs in next. While a task runs (or the
                  // state is still loading) they are truly disabled — no focus, no click; the running
                  // status line explains why without hovering a dead control.
                  const locked = busy || running;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={(stickyMode ?? mode) === value}
                      disabled={locked}
                      className="bar-pill"
                      title={running ? "任务运行中不能切换模式" : busy ? "正在读取状态或切换项目，稍后再切换模式" : active.companionId && value === "chat" ? t("手机会话的对话模式仅支持纯文本", "Chat mode in mobile conversations uses text only") : value === "chat" ? "对话" : "本地任务"}
                      aria-label={MODE_LABEL[value]}
                      onClick={() => { if (!locked) chooseMode(value); }}
                    >
                      <PanelIcon name={value} />
                    </button>
                  );
                })}
              </div>
              {promptModeNow === "local" && !active.companionId && !backendSelection ? (
                // Goal mode is a local-mode switch beside the mode pills (ADR 0029): on for the next
                // prompt only, so a goal is never started by accident. Off in chat mode, where it hides.
                <button
                  type="button"
                  className="bar-pill goal-pill"
                  aria-pressed={goalMode}
                  disabled={busy}
                  aria-label={t("目标模式", "Goal mode")}
                  title={t("目标模式", "Goal mode")}
                  onClick={() => { if (!busy) setGoalMode((on) => !on); }}
                >
                  <PanelIcon name="target" />
                </button>
              ) : null}
            </div>
            <div className="bar-right">
              {/* The Agent that answers is chosen on the settings page, never here (2026-12-28): an
                  external backend runs its own models, so the built-in model list would mislead and
                  is left out while one answers. */}
              {backendSelection ? null : (
                <ModelSwitcher
                  id="agent-model-switcher"
                  view={modelView}
                  disabled={running}
                  onOpenSettings={onOpenSettings}
                  onSave={onModelSave}
                  onError={setActionError}
                />
              )}
              {contextUsage || usage.input + usage.output > 0 ? (
                <span className="bar-pill static" role="img" tabIndex={0} title={tokenUsageText} aria-label={tokenUsageText}>
                  <span className="token-meter" aria-hidden="true" key={activeId}>
                    <span className="token-meter-fill" style={{ transform: `scaleY(${Math.min(1, contextFill)})` }} />
                  </span>
                </span>
              ) : null}
            </div>
            {screenshotAvailable ? (
              <button
                type="button"
                className="bar-pill session-screenshot"
                aria-label={screenshotLabel}
                aria-keyshortcuts={CAPTURE_SHORTCUT.aria}
                title={screenshotLabel}
                data-tooltip-shortcut={screenshotShortcut}
                aria-busy={capturingScreenshot}
                aria-disabled={capturingScreenshot}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void captureScreenshot()}
              >
                <PanelIcon name="screenshot" />
              </button>
            ) : null}
            {running ? (
              <button className="stop" title={stopPending ? "等待 Agent 确认停止" : "停止当前任务"} aria-label={stopPending ? "正在停止，等待确认" : "停止当前任务"} aria-disabled={stopPending} onClick={() => void stop()}>
                <PanelIcon name="stop" />
              </button>
            ) : (
              <button className="send" aria-label={t("发送", "Send")} aria-keyshortcuts={draftIsUrl ? undefined : "Enter"} onClick={submit} disabled={(!draft && !attachments.length) || busy || !!pageActionStatus}>
                <PanelIcon name="send" />
              </button>
            )}
          </div>
          {showComposerActions ? (
            <div className="composer-actions" role="group" aria-label="输入操作" onKeyDown={composerActionsKeyDown}>
              {draftIsUrl ? (
                <button type="button" className="composer-action" ref={urlActionRef} disabled={actionPending !== null} onClick={() => {
                  composerRef.current?.focus({ preventScroll: true });
                  openUrl(resolveInput(draft, "bing").url);
                }}>
                  <PanelIcon name="globe" />
                  <span className="composer-action-query">{draft}</span>
                  <span className="composer-action-label">打开网址</span>
                  <kbd aria-hidden="true">↵</kbd>
                </button>
              ) : null}
              <button type="button" className="composer-action" disabled={busy} onClick={() => {
                composerRef.current?.focus({ preventScroll: true });
                submit();
              }}>
                <PanelIcon name="chat" />
                <span className="composer-action-query">{draft}</span>
                <span className="composer-action-label">发送对话</span>
                {draftIsUrl ? null : <kbd aria-hidden="true">↵</kbd>}
              </button>
              <button type="button" className="composer-action" ref={bingActionRef} disabled={actionPending !== null} onClick={() => {
                composerRef.current?.focus({ preventScroll: true });
                searchBing();
              }}>
                <PanelIcon name="search" />
                <span className="composer-action-query">{draft}</span>
                <span className="composer-action-label">Microsoft Bing 搜索</span>
                <kbd aria-hidden="true">{SEARCH_MODIFIER === "Meta" ? "⌘ + ↵" : "Ctrl + ↵"}</kbd>
              </button>
              {suggestions.map((term) => (
                <button key={term} type="button" className="composer-action composer-suggestion" disabled={actionPending !== null} onClick={() => {
                  composerRef.current?.focus({ preventScroll: true });
                  searchBing(term);
                }}>
                  <PanelIcon name="search" />
                  <span className="composer-action-query">{term}</span>
                  <span className="composer-action-label">Microsoft Bing 搜索</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      {localPreviewPath ? <LocalFilePreview key={localPreviewPath} path={localPreviewPath} onClose={closeLocalFile} /> : null}
    </div>
  );
});
