// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type {
  AgentElementReference,
  AgentEvent,
  AgentMode,
  AgentSettings,
  AgentTranslateBatch,
  AgentTranslateBatchResult,
  CustomApi,
  CustomAuthStyle,
  CustomModelConfig,
  CustomProviderConfig,
  DiscoverModelsRequest,
  DiscoverModelsResult,
  ModelCatalogModel,
  ModelCatalogProvider,
  ModelProviderSettings,
} from "@pibrowser/agent-core";
import type { ProductMenuItem, ProductMenuRequest } from "@pibrowser/plugin-sdk";
import { translationSectionForUrl, type TranslationOverlayAction, type TranslationOverlayState } from "./translation";

export type {
  AgentEvent,
  AgentMode,
  CustomApi,
  CustomAuthStyle,
  CustomModelConfig,
  CustomProviderConfig,
  DiscoverModelsRequest,
  DiscoverModelsResult,
  ModelCatalogModel,
  ModelCatalogProvider,
  ModelProviderSettings,
};

export const INTERNAL_PAGES = {
  settings: { url: "pibrowser://settings", title: "设置" },
  downloads: { url: "pibrowser://downloads", title: "下载记录" },
  history: { url: "pibrowser://history", title: "历史记录" },
  extensions: { url: "pibrowser://extensions", title: "Chrome 扩展" },
  "task-group": { url: "pibrowser://task-group", title: "任务组" },
  projects: { url: "pibrowser://projects", title: "我的项目" },
  "scheduled-tasks": { url: "pibrowser://scheduled-tasks", title: "定时任务" },
  translation: { url: "pibrowser://translation", title: "翻译选项" },
  "quick-translate": { url: "pibrowser://quick-translate", title: "快速翻译" },
} as const;

export type InternalPage = keyof typeof INTERNAL_PAGES;

/** Chromium adds a trailing slash when the internal scheme commits. */
export function internalPageForUrl(url: string): InternalPage | undefined {
  if (/^piBrowser:\/\/settings\/?$/i.test(url)) return "settings";
  if (/^(?:pibrowser|chrome):\/\/downloads\/?$/i.test(url)) return "downloads";
  if (/^(?:pibrowser|chrome):\/\/history\/?$/i.test(url)) return "history";
  if (/^(?:pibrowser|chrome):\/\/extensions\/?$/i.test(url)) return "extensions";
  // The task group home carries the conversation id as its path segment (encoded session file).
  if (/^(?:pibrowser|chrome):\/\/task-group(?:\/|\?|$)/i.test(url)) return "task-group";
  if (/^(?:pibrowser|chrome):\/\/projects\/?$/i.test(url)) return "projects";
  if (/^pibrowser:\/\/scheduled-tasks\/?$/i.test(url)) return "scheduled-tasks";
  if (/^pibrowser:\/\/translation\/?$/i.test(url)) return "translation";
  if (/^pibrowser:\/\/quick-translate\/?$/i.test(url)) return "quick-translate";
  const translation = translationSectionForUrl(url);
  if (translation) return translation === "quick" ? "quick-translate" : "translation";
  return undefined;
}

export interface NavigationError {
  url: string;
  detail: string;
  code: string;
  /** The failure is a certificate error the user may bypass; the error surface offers 仍要访问. */
  certificate?: boolean;
}

export type TaskPageRole = "scratch" | "result" | "login-handoff" | "user-original";

export interface TabSummary {
  id: string;
  /** Native id used only by the trusted shell's extension-action strip. Product plugins omit it. */
  webContentsId: number;
  url: string;
  internalPage?: InternalPage;
  title: string;
  active: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** True from navigation commit until the page finishes loading (matches Chrome's spinner). */
  loading: boolean;
  /** The failed navigation displayed in the shell instead of the native page. */
  navigationError?: NavigationError;
  /** The icon the shell can render for this tab: an address the host serves from bytes it fetched
   * with the tab's own session, or the page's own data: icon. Null while there is none. */
  favicon: string | null;
  /** The tab is currently playing audio (Chrome shows the speaker indicator). */
  audible: boolean;
  /** The tab's site is muted (Mute Site is site-wide in Chrome). */
  muted: boolean;
  /** Pinned tabs sit at the top of the rail and shrink to favicon width. */
  pinned: boolean;
  /** Task-owned display role. Finishing a task releases control without clearing this marker. */
  taskRole?: TaskPageRole;
  /** The tab's task group (one per conversation, Tabbit-parity B-034): the strips render one
   * collapsible chip per group instead of per-tab badges. Absent on user tabs and claimed tabs. */
  taskGroup?: { id: string; name: string };
  /** True while a running task owns this tab (its own page) or borrows it (the user's original
   * tab, a claimed tab, an adopted popup): the agent is operating it right now, and the strips
   * name it in that tab's hover tooltip until the task lets the tab go. */
  taskOperating?: boolean;
  /** Opened by the page itself (window.open / target=_blank), so its about:blank is page content. */
  fromPage: boolean;
  /** Zoom as a percentage (100 = default); Chrome shows it in the omnibox when it differs. */
  zoomPercent: number;
}

export type AgentState = "stopped" | "idle" | "running";

export interface TabsApi {
  list(): Promise<TabSummary[]>;
  /** Opens a new tab; without a URL it opens the in-shell new-tab page. */
  create(url?: string): Promise<TabSummary>;
  /** Opens the built-in new-tab workspace, even when a Chrome extension supplies a new-tab page. */
  openWorkspace(): Promise<TabSummary>;
  activate(id: string): Promise<void>;
  /** Opens (or focuses) the home page of a task group: its member cards, bookmark-all, new tab. */
  openTaskGroupPage(conversationId: string): Promise<void>;
  close(id: string): Promise<void>;
  /** Navigates the active tab, or opens the input elsewhere when `disposition` says so; the input
   * may be a URL or a search term. Resolves to the tab it opened, when it opened one. */
  navigate(input: string, disposition?: NavigateDisposition): Promise<TabSummary | void>;
  /** A tab strip drag of `id` ended at the screen point: outside every window the tab becomes its own window. */
  dragEnd(id: string, x: number, y: number): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  /** Trusts this page's certificate until the app quits (the error surface's 仍要访问), then the caller reloads. */
  allowInsecureHost(url: string): Promise<void>;
  /** Closes and reopens the most recently closed tab (Shift-Cmd-T). */
  reopenClosedTab(): Promise<TabSummary | null>;
  duplicate(id: string): Promise<void>;
  /** Moves a tab within the rail. */
  moveTab(id: string, toIndex: number): Promise<void>;
  togglePin(id: string): Promise<void>;
  /** Mutes or unmutes every tab on the tab's site. */
  toggleMuteSite(id: string): Promise<void>;
  closeOthers(id: string): Promise<void>;
  /** Closes the tabs below this one in the rail (vertical variant of Close Tabs to the Right). */
  closeTabsBelow(id: string): Promise<void>;
  /** Zoom on the active tab (matrix D9; per-site memory arrives with E3). */
  zoomIn(): Promise<void>;
  zoomOut(): Promise<void>;
  zoomReset(): Promise<void>;
  /** Find in page (E2): runs on the active tab; forward=false searches backwards. */
  find(text: string, forward: boolean): Promise<void>;
  /** Text the user selected in a tab's page (F1): reported after a finished selection drag and
   * when it is cleared; `url` is the page it came from. Only the active tab reports. */
  onSelection(listener: (tabId: string, text: string, url: string) => void): () => void;
  stopFind(): Promise<void>;
  onFindResult(listener: (result: FindResult) => void): () => void;
  /** Subscribes to the full tab list on every change. Returns an unsubscribe function. */
  onChanged(listener: (tabs: TabSummary[]) => void): () => void;
}

/** ⌘F match counter: 0/0 while nothing matches (Chrome's "0/0"). */
export interface FindResult {
  matches: number;
  activeMatch: number;
}

/** Search engine choice in settings (matrix decision: Google default, switchable, no commercial tie). */
export type SearchEngine = "google" | "duckduckgo" | "bing";

/** Tab strip placement: Chrome's horizontal strip above the omnibox (default) or the left rail. */
export type TabLayout = "horizontal" | "vertical";

/** One row of the omnibox dropdown (matrix D4): a visit from history or a search suggestion. */
export interface OmniboxSuggestion {
  kind: "history" | "suggest";
  /** The text shown first in the row; for history rows this is the title (or URL when untitled). */
  text: string;
  /** Dimmed text shown after `text`, as Chrome does for the first engine suggestion ("Microsoft Bing 搜索"). */
  detail?: string;
  /** History rows: the URL to navigate to and the entry id (for hover-X / Shift-Backspace removal). */
  url?: string;
  id?: number;
}

export interface OmniboxApi {
  /** History matches only, answered without network so the dropdown opens instantly. */
  suggest(query: string): Promise<OmniboxSuggestion[]>;
  /** The search engine's suggestions; arrives a moment later and is merged into the dropdown. */
  searchSuggest(query: string): Promise<OmniboxSuggestion[]>;
  /** Removes one history entry (hover-X on a row, or Shift-Backspace on the selected row). */
  removeHistory(id: number): Promise<void>;
}

/** One row of the omnibox suggestions view: what the shell shows, without navigation targets. The
 * shell adds the two rows for the typed text itself: `search` (search for it) and, when it reads as
 * an address, `url` (open it). */
export interface OmniboxPopupRow {
  kind: "search" | "url" | "history" | "suggest";
  text: string;
  /** Dimmed text after `text`: the engine description of the first suggestion, or the address of a
  * titled history row. */
  detail?: string;
  /** History rows whose address is open in another tab offer a button that switches to that tab. */
  open?: boolean;
}

/** The omnibox suggestions view's content. The shell owns the rows and the selection; the native view
 * only renders this state and reports pointer intent back by row index. */
export interface OmniboxPopupState {
  /** Changes whenever the rows change, so a pointer report about rows that are gone is dropped. */
  version: number;
  rows: OmniboxPopupRow[];
  /** Index of the highlighted row, -1 when none. */
  selected: number;
  /** The address-bar draft; its first occurrence in a row's text is bolded. */
  draft: string;
  /** Where the view goes, in window content coordinates (CSS pixels). */
  bounds: { x: number; y: number; width: number };
}

/** The suggestions view's bridge: it receives the shell's state and reports pointer intent. */
export interface OmniboxPopupApi {
  onState(listener: (state: OmniboxPopupState) => void): () => void;
  /** Asks for the current state once subscribed, since the first state may have arrived before that. */
  ready(): void;
  hover(version: number, index: number): void;
  choose(version: number, index: number, disposition: NavigateDisposition | null): void;
  remove(version: number, index: number): void;
  /** The row's "switch to this tab" button: the shell activates the tab whose address the row shows. */
  switchTab(version: number, index: number): void;
}

/** How the status bubble sits against the window edge: docked, slid down with every corner rounded,
 * or slid fully below the page area (shown as nothing). */
export type StatusBubbleStyle = "standard" | "floating" | "bottom";

/** The widths (CSS px) the status bubble may take: unexpanded and after the hover expansion. */
export interface StatusBubbleLimits {
  standard: number;
  max: number;
}

/** Space (CSS px) around the tooltip inside its native view, for the drop shadow. */
export const SHELL_TOOLTIP_MARGIN = 28;
/** Space on the side facing the described element: enough for the arrow, which reaches about 5 px out
 * of the tooltip box, and less than the gap to that element, which the view must not cover or the
 * pointer would leave it. */
export const SHELL_TOOLTIP_FACING_MARGIN = 7;

export type ShellTooltipSide = "bottom" | "top" | "right" | "left";

/** A tooltip the shell placed, in viewport (CSS px) coordinates; `width` and `height` are the tooltip
 * box's, without the arrow or the shadow. */
export interface ShellTooltipState {
  /** Changes for each element the tooltip describes, so the view's entrance animation plays afresh. */
  visit: number;
  text: string;
  shortcut?: string;
  side: ShellTooltipSide;
  /** Where the arrow sits on the tooltip's long axis, from its left or top edge. */
  arrow: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The shell tooltip view's bridge: the view asks for the current tooltip once subscribed, since it
 * may have arrived before that. The view receives no keyboard input and keeps no focus; it reports a
 * pointer press that landed on it, since the shell document cannot see presses inside the view. */
export interface ShellTooltipApi {
  ready(): void;
  onState(listener: (state: ShellTooltipState | null) => void): () => void;
  pointer(): void;
}

const SHELL_TOOLTIP_SIDES: readonly ShellTooltipSide[] = ["bottom", "top", "right", "left"];

/** Validates a tooltip state as it arrives from the shell renderer; null when a field is missing or
 * not a finite number. */
export function parseShellTooltipState(input: unknown): ShellTooltipState | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  const numbers = [record.visit, record.arrow, record.left, record.top, record.width, record.height];
  if (typeof record.text !== "string" || !record.text.trim()) return null;
  const { shortcut } = record;
  if (shortcut !== undefined && (typeof shortcut !== "string" || !shortcut.trim())) return null;
  if (!SHELL_TOOLTIP_SIDES.includes(record.side as ShellTooltipSide)) return null;
  if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  if ((record.width as number) <= 0 || (record.height as number) <= 0) return null;
  return {
    visit: record.visit as number, text: record.text, ...(shortcut === undefined ? {} : { shortcut }),
    side: record.side as ShellTooltipSide, arrow: record.arrow as number,
    left: record.left as number, top: record.top as number, width: record.width as number, height: record.height as number,
  };
}

/** The status bubble view's bridge: the main process sends the link under the pointer and where the
 * bubble sits; the view measures its text and reports the size to give the view, and when it has faded
 * out. The view receives no keyboard input and keeps no focus. */
export interface StatusBubbleApi {
  /** Asks for the link under the pointer once subscribed, since it may have arrived before that. */
  ready(): void;
  onUrl(listener: (url: string, limits: StatusBubbleLimits) => void): () => void;
  onStyle(listener: (style: StatusBubbleStyle) => void): () => void;
  onHide(listener: () => void): () => void;
  /** Sets the view to this size (CSS px); `expand` animates the width from the current size. */
  resize(width: number, height: number, expand: boolean): void;
  hidden(): void;
  /** The pointer entered the view itself at this position (view coordinates): the bubble slides away. */
  pointer(x: number, y: number): void;
}

/** One answered translate batch, the shell-facing form of the wire result: either the translations
 * (one per input, by index) or a user-readable error (`error` contains "cancelled" when the batch
 * was cancelled). */
export type TranslateBatchOutcome = { ok: true; translations: string[] } | { ok: false; error: string };

/** The shell -> agent translate.batch message; the wire definition lives in agent-core (`AgentTranslateBatch`)
 * and is aliased here for the shell-facing name used across main/preload. Without `providerId`/`modelId`
 * the request runs on the settings' default model. */
export type TranslateBatchRequest = AgentTranslateBatch;

/** The agent -> shell translate.batch.result message, aliased from agent-core's `AgentTranslateBatchResult`. */
export type TranslateBatchResult = AgentTranslateBatchResult;

/** The translate bubble view's bridge: the main process sends the active tab's translation state
 * (null hides the bubble); the view measures its card and reports the size the view needs, and
 * forwards the card's actions. The bubble takes focus for its buttons and nothing else. */
export interface TranslateBubbleApi {
  /** Asks for the current state once subscribed, since it may have arrived before that. */
  ready(): void;
  onState(listener: (state: TranslationOverlayState | null) => void): () => void;
  /** Sets the view to this size (CSS px) so it covers only what the card paints. */
  resize(token: number, width: number, height: number): void;
  move(token: number, deltaX: number, deltaY: number): void;
  action(token: number, kind: TranslationOverlayAction, value?: string | boolean): Promise<void>;
}

/** A browser-history row (H2 history page). */
export interface HistoryVisit {
  id: number;
  url: string;
  title: string;
  visitedAt: string;
}

export interface BrowserHistoryApi {
  /** Opens the history tab or focuses the existing one; resolves its tab id. */
  openTab(): Promise<string>;
  list(): Promise<HistoryVisit[]>;
  remove(id: number): Promise<void>;
  clear(): Promise<void>;
  /** ⌘R on the history tab with the given id: the list is read again. */
  onReload(listener: (tabId: string) => void): () => void;
}

/** A saved page. `parentId` is the folder it lives in, or null for the bookmarks bar itself. */
export interface BookmarkNode {
  kind: "bookmark";
  id: number;
  title: string;
  url: string;
  /** Favicon captured when the bookmark was created; null for entries saved before icons existed. */
  favicon: string | null;
  createdAt: string;
  parentId: number | null;
}

/** A folder on the bookmarks bar or inside another folder. */
export interface BookmarkFolder {
  kind: "folder";
  id: number;
  title: string;
  createdAt: string;
  parentId: number | null;
}

export type BookmarkEntry = BookmarkNode | BookmarkFolder;

export interface BookmarksApi {
  list(): Promise<BookmarkEntry[]>;
  /** Adds a page to the bookmarks bar; adding the same URL twice updates the title and icon instead of duplicating. */
  add(title: string, url: string, favicon?: string | null): Promise<void>;
  /** Removes a page, or a folder together with everything inside it. */
  remove(id: number): Promise<void>;
  /** Opens a folder's pages as a native menu below a point of the window (CSS pixels). `onlyIds`
   * narrows a `null` folder (the bar) to the given root entries, for the bar's overflow menu. */
  popupFolder(id: number | null, x: number, y: number, onlyIds?: number[]): Promise<void>;
  /** Opens the native context menu of one bar entry at a point of the window (CSS pixels). */
  popupItemMenu(id: number, x: number, y: number): Promise<void>;
  onChanged(listener: (bookmarks: BookmarkEntry[]) => void): () => void;
}

export type DownloadState = "progressing" | "paused" | "completed" | "cancelled" | "interrupted";

/** A download row shared by the toolbar indicator and the downloads tab. */
export interface DownloadEntry {
  id: number;
  filename: string;
  url: string;
  state: DownloadState;
  receivedBytes: number;
  totalBytes: number;
  savePath: string;
  startedAt: string;
}

export function isActiveDownload(state: DownloadState): boolean {
  return state === "progressing" || state === "paused";
}

export type DownloadAction = "pause" | "resume" | "cancel" | "open" | "show" | "copyLink" | "remove";

/** A download milestone sent to the window that started the download. */
export interface DownloadFeedback {
  state: "started" | "completed" | "cancelled" | "interrupted";
  filename: string;
}

export interface DownloadsApi {
  openTab(): Promise<string>;
  openFolder(): Promise<void>;
  clearFinished(): Promise<void>;
  list(): Promise<DownloadEntry[]>;
  action(id: number, action: DownloadAction): Promise<void>;
  onChanged(listener: (downloads: DownloadEntry[]) => void): () => void;
  onFeedback(listener: (feedback: DownloadFeedback) => void): () => void;
  onReload(listener: (tabId: string) => void): () => void;
}

/** A pending permission prompt (E4): the renderer shows a chip in the omnibox plus a bubble under it, as
 * Chrome does, and answers with one of the decisions below. */
export type PermissionKind = "geolocation" | "camera" | "microphone" | "notifications" | "clipboard-read" | "midi" | "other";
export type PermissionDecision = "allow-once" | "allow-always" | "deny";

export interface PermissionRequest {
  id: number;
  /** The site's host as Chrome's prompt names it (no scheme); a local file is named by its file name. */
  host: string;
  /** Every permission this request asks for, one bubble line each. Camera and microphone count separately. */
  kinds: readonly PermissionKind[];
  /** Chromium's name for the request; selects the generic line when `kinds` is `other`. */
  permission: string;
  /** The tab whose page asked. The prompt shows only while that tab is active. */
  tabId: string;
}

/** What the native permission bubble draws. */
export interface PermissionPopupState {
  id: number;
  host: string;
  kinds: readonly PermissionKind[];
  permission: string;
}

export interface PermissionsApi {
  respond(id: number, decision: PermissionDecision): Promise<void>;
  /** The request ended without a user decision: the prompt expired (`ignored`, as Chrome's does) or a newer
   * request replaced it (`superseded`). The page is refused and nothing is recorded. */
  dismiss(id: number, reason: "ignored" | "superseded"): Promise<void>;
  onRequest(listener: (request: PermissionRequest) => void): () => void;
  /** The page that asked navigated or closed, or the main process dropped the request: the prompt is gone. */
  onCancel(listener: (id: number) => void): () => void;
  /** Draws the request bubble in its native view, below the omnibox chip at the given content coordinates. */
  openBubble(id: number, x: number, y: number): Promise<void>;
  /** Removes the bubble; the request stays pending behind the chip. The shell closed it itself, so the main
   * process does not report it back; hiding it while another tab is active keeps the request's bubble marked
   * open, so it reopens when the tab returns (as Chrome's does). */
  closeBubble(): void;
  /** Follows the chip when the window layout changes. */
  moveBubble(x: number, y: number): void;
  /** The bubble went away: its close button, Escape, or the main process removed it. `decision` is set when a
   * button closed it, so the chip can confirm it. */
  onBubbleClosed(listener: (state: { id: number; decision?: PermissionDecision }) => void): () => void;
}

/** The bubble's own view: it receives the state to draw and reports its size, closing and decisions. */
export interface PermissionPopupApi {
  onState(listener: (state: PermissionPopupState | null) => void): () => void;
  ready(): void;
  resize(width: number, height: number): void;
  close(): void;
  respond(id: number, decision: PermissionDecision): Promise<void>;
}

/** Where an address typed in the omnibox opens; the active tab when omitted, as in Chrome. */
export type NavigateDisposition = "new-tab" | "foreground-tab" | "new-window";

/** A server asking for a username and password before it shows a page. */
export interface AuthRequest {
  id: number;
  title: string;
  message: string;
}

export interface AuthApi {
  /** `null` cancels; otherwise `[username, password]`. */
  respond(id: number, credentials: string[] | null): Promise<void>;
  onRequest(listener: (request: AuthRequest) => void): () => void;
  /** The page that asked closed before the form was answered. */
  onCancel(listener: (id: number) => void): () => void;
}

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

/** An image attached to a prompt; data is the base64 of the original bytes. */
export interface PromptImage {
  name: string;
  mimeType: string;
  data: string;
}

export const MAX_PROMPT_IMAGES = 9;
export const MAX_PROMPT_IMAGE_BYTES = 20 * 1024 * 1024;

/** Explicit composer context: a page, a DOM element, selected text, or a local path. */
export type PromptReference =
  | { type: "webpage"; tabId: string; title: string; url: string }
  | { type: "selection"; tabId: string; title: string; url: string; text: string }
  | AgentElementReference
  | { type: "file" | "folder"; path: string };

export type PageElementReference = AgentElementReference;
export const ELEMENT_REFERENCE_STALE = "element_reference_stale";
export const ELEMENT_REFERENCE_DETACHED = "element_reference_detached";
export const MAX_PROMPT_REFERENCES = 10;

/** The provider/model/key selection one prompt runs with when the user regenerates a reply with
 * another model: the ids the renderer picked plus the resolved provider settings and key from main. */
export interface PromptModelSelection {
  providerId: string;
  modelId: string;
}

/** External Agent backend for one prompt (ADR 0040); ids only, the agent process owns the CLI. */
export interface PromptBackendSelection {
  id: string;
  model?: string;
  effort?: string;
}

/** One installed external Agent backend and what its probe reported. */
export interface BackendInfo {
  id: string;
  displayName: string;
  available: boolean;
  path?: string;
  version?: string;
  authenticated?: boolean;
  versionSupported?: boolean;
  /** Why an unusable backend is unusable; the UI turns it into its own language. */
  reason?: "missing" | "unreadable" | "too-old" | "signed-out";
  /** The version a too-old backend needs. */
  requiredVersion?: string;
  /** A diagnostic detail for the settings page, never a sentence the UI renders as copy. */
  detail?: string;
}

export interface BackendModel {
  id: string;
  name?: string;
}

/** One image read for the panel's preview: its bytes as a data URL, or why there is none. */
export type LocalFilePreview =
  | { ok: true; path: string; name: string; mime: string; bytes: number; dataUrl: string }
  | { ok: false; reason: "invalid" | "outside" | "missing" | "not-file" | "too-large" | "too-many-pixels" | "not-image" | "denied" | "unreadable" };

export interface AgentApi {
  state(): Promise<AgentState>;
  mode(): Promise<AgentMode>;
  setMode(mode: AgentMode): Promise<void>;
  /** Sends a prompt and resolves to its task id, or "queued" when the conversation's task is
   * still running — the prompt then fires when it ends, and a "queued" event carries its new
   * task id to the conversation that owns the session file (F5). Without `conversation` a new
   * conversation starts; `continued` appends the continuation note for a conversation loaded from
   * history (ADR 0020). `projectId` is resolved to a canonical cwd by main; null keeps the
   * unassociated fallback. `images` are the pasted images of this prompt, validated by main before
   * they reach the agent. `markup` is the draft's text form with each image as `@name` where it
   * sat, kept for the replay. `model` picks the provider+model this prompt runs with (regenerate
   * with another model); main resolves it to full provider settings and the stored key. `mode` is
   * the conversation's sticky mode; it overrides the global switch for this prompt (F5). `references`
   * name the pages the composer referenced; the worker reads them and inlines their content.
   * `htmlContent` is the draft's structured form (reference chips keep their data-* attributes), kept
   * for the replay. `sourceDetached` revokes the implicit page grant for this prompt (取消引用，B-020):
   * main skips the source-tab capture, so the model sees no sourcePage metadata and a local task
   * borrows no user tab. `queueId` is the renderer's id of a queued follow-up: when the prompt goes
   * behind a running task, the item stays out of the log and its `queued`/`steered` events name it. */
  prompt(text: string, options?: { conversation?: string; companionId?: string; continued?: boolean; projectId?: string | null; images?: PromptImage[]; markup?: string; references?: PromptReference[]; matchReferenceUrls?: boolean; htmlContent?: string; model?: PromptModelSelection; backend?: PromptBackendSelection; mode?: AgentMode; sourceDetached?: boolean; goal?: boolean; queueId?: string; afterTaskId?: string }): Promise<string>;
  /** The installed external Agent backends and their probe state (ADR 0040). */
  backends(): Promise<BackendInfo[]>;
  /** One backend's models, discovered through that provider's own channel. */
  backendModels(backendId: string): Promise<BackendModel[]>;
  /** Releases conversations that are not running. */
  reset(): Promise<void>;
  /** Stops the task with this id; other conversations keep running. */
  cancel(taskId: string): Promise<void>;
  /** Withdraws one queued follow-up of the conversation's running task (`conversation` is the
   * session file, `queueId` the renderer's item id). A no-op once it already fired or was dropped. */
  dequeue(conversation: string, queueId: string): Promise<boolean>;
  /** Adds one queued follow-up to the running task's current turn (立即追问). Rejects when the task
   * already ended or pi refused; the message then stays in the queue. */
  steer(conversation: string, queueId: string): Promise<void>;
  /** `taskId` is null only for events raised outside any prompt. */
  onEvent(listener: (taskId: string | null, event: AgentEvent) => void): () => void;
  onState(listener: (state: AgentState) => void): () => void;
  onMode(listener: (mode: AgentMode) => void): () => void;
  /** Reveals a produced file in the system file manager. */
  reveal(path: string): Promise<void>;
  /** Reads one image inside the deliverables or project directories, for the panel's preview. */
  previewFile(path: string): Promise<LocalFilePreview>;
}

export type TaskOutcome = "done" | "done-warnings" | "needs-handoff" | "needs-review" | "cancelled" | "failed";

/** Longest conversation title the user can set (Tabbit's own limit on its 编辑标题 field); longer
 * input is refused, never truncated on disk. */
export const CONVERSATION_TITLE_MAX = 500;

export interface TaskMeta {
  id: string;
  startedAt: string;
  text: string;
  mode: AgentMode;
  /** Model the task actually ran with; recorded when the task begins from the then-current settings. */
  providerId?: string;
  providerName?: string;
  modelId?: string;
  modelName?: string;
  outcome?: TaskOutcome;
  endedAt?: string;
  /** Conversation file the task ran in, if one was recorded. */
  sessionFile?: string;
  /** pi entry just before the prompt. Null means the conversation had no prior context. */
  sessionStartId?: string | null;
  /** pi entry at settlement, when the task wrote to the session. */
  sessionEndId?: string;
  /** Project directory snapshot, when the conversation chose a project. */
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  /** Source page granted at send time, for current-page history matching. */
  sourceUrl?: string;
  sourceDetached?: true;
  references?: PromptReference[];
  /** Images pasted into the prompt. The named files live beside task.json. */
  attachments?: TaskAttachment[];
  /** The prompt as the user laid it out: the text with each attached image standing as `@name` where
   * it was pasted. The replay puts the image chips back between the words. */
  markup?: string;
  /** The draft's structured form: reference chips as `<pibrowser-reference data-*>` elements, so the
   * replay can restore them. */
  htmlContent?: string;
}

/** One image attached to a task's prompt. */
export interface TaskAttachment {
  /** File name inside the task directory. */
  file: string;
  /** Display name: the paste's file name or `image.png`. */
  name: string;
  mimeType: string;
}

export interface TaskDetail extends TaskMeta {
  events: AgentEvent[];
  /** Data URLs of the prompt's attached images, read from the task directory; in attachment order,
   * skipping an attachment whose file is gone. `imageNames` names them in the same order. */
  images?: string[];
  imageNames?: string[];
}

export interface ConversationSummary {
  /** Durable conversation ID, independent of task retention. */
  id: string;
  /** The user's title when one was set, otherwise the first prompt. */
  title: string;
  updatedAt: string;
  turnCount: number;
  companion?: true;
  running?: true;
  /** Mode of the most recent turn, used to filter history by 对话 / 本地. */
  mode: AgentMode;
  /** Consecutive mode runs of retained turns, oldest first (adjacent repeats collapsed); present
   * only when the conversation switched modes mid-way, for the history row's accessible name
   * (e.g. 对话 → 本地); its last entry always matches `mode`. */
  modes?: AgentMode[];
  latestOutcome?: TaskOutcome;
  /** Starred conversations surface in their own top group of the history list. */
  starred: boolean;
  /** Conversation file the tasks run in; undefined for single tasks that never got a session. */
  sessionFile?: string;
  /** Model the most recent turn actually ran with, for the history rows (never a key). */
  providerName?: string;
  modelName?: string;
  /** Project of the most recent turn, used to identify and resume the conversation. */
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  /** Unique source pages of retained turns, most recent first. */
  sourceUrls?: string[];
}

export interface ConversationDetail {
  id: string;
  title: string;
  mode: AgentMode;
  project?: ProjectRef;
  sessionFile?: string;
  companion?: true;
  runningTaskId?: string;
  /** Retained turns, oldest first. */
  turns: TaskDetail[];
}

export interface HistoryForkBoundary {
  taskId: string;
  /** Stop before this task's prompt, to rerun it against the preceding model context. */
  before?: boolean;
}

export interface HistoryApi {
  list(): Promise<ConversationSummary[]>;
  get(id: string): Promise<ConversationDetail | null>;
  onCompanionTask(listener: (conversationId: string, task: TaskMeta, startedRemotely: boolean) => void): () => void;
  /** Stars or unstars one conversation by its durable ID. */
  setStarred(id: string, starred: boolean): Promise<void>;
  /** Sets the title of one conversation by its durable ID. Resolves to the
   * title that was saved; rejects when it is blank or longer than `CONVERSATION_TITLE_MAX`. */
  rename(id: string, title: string): Promise<string>;
  /** Deletes one conversation's task records and its session file; refuses while a turn runs.
   * Resolves to the removed conversation's session file (null when it had none) so open views can
   * drop it, or null when the conversation no longer exists. */
  delete(id: string): Promise<{ sessionFile: string | null } | null>;
  /** Forks the whole session or at a retained task boundary, returning the new conversation. */
  fork(sessionFile: string, boundary?: HistoryForkBoundary): Promise<ConversationDetail | null>;
}

export type ThemePreference = "system" | "light" | "dark";

/** Mode of a profile that never saved one: local (ADR 0034). A stored `defaultMode` is the user's and
 * is kept; main seeds each window's mode from it, and the panel shows it before the IPC round-trip
 * settles. */
export const DEFAULT_AGENT_MODE: AgentMode = "local";

/** Shell-side defaults for custom models, mirrored by agent-core registration. */
export const CUSTOM_MODEL_DEFAULTS = {
  contextWindow: 600_000,
  maxTokens: 16_384,
  input: ["text", "image"],
} as const;

/** Settings as the page sees them; keys are handled separately and never sent back in full. */
export interface AppSettingsView {
  /** Default model for new conversations: a built-in provider id or a custom provider id. */
  selectedModel: { providerId: string; modelId: string };
  /** Last model picked per provider, so switching back restores the previous choice. */
  modelByProvider: Record<string, string>;
  /** User-defined providers; the built-in catalog is never copied into settings. */
  customProviders: CustomProviderConfig[];
  defaultMode: AgentMode;
  workspaceDir: string;
  blockedSites: string[];
  /** Confirm before Cmd-Q quits (the app-menu checkbox). */
  warnBeforeQuit: boolean;
  /** External Agent CLI control plane (ADR 0028): token-gated socket for pibrowser-cli. */
  externalAgentCli: boolean;
  /** Which Agent answers the panel's next message (ADR 0040): empty is the built-in agent, any other
   * value is the id of a local Agent CLI. Chosen on the settings page only. */
  agentBackend: string;
  /** The model that CLI runs its next turn with; empty leaves the choice to the CLI itself. */
  agentBackendModel: string;
  /** Where the app-managed pibrowser-cli launcher lives and how to verify it. */
  externalAgentCliInstall: { path: string; installed: boolean; verifyCommand: string };
  /** Default search engine for omnibox searches and the new-tab page fallback. */
  searchEngine: SearchEngine;
  /** Always show `https://` in the address bar (View menu checkbox, matrix D8). */
  alwaysShowFullUrls: boolean;
  /** Tab strip placement: horizontal tabs above the omnibox (default) or a left vertical rail. */
  tabLayout: TabLayout;
  theme: ThemePreference;
  /** Which providers have a stored key (never the keys themselves). */
  hasApiKeys: Record<string, boolean>;
  /** Whether the OS keychain is available to store keys encrypted. */
  keyStorageAvailable: boolean;
  /** Chrome is installed and the first-launch offer to import from it has not been answered yet. */
  chromeImportPrompt: boolean;
  /** When the last Chrome import ran and from which profile; null before the first import. */
  lastChromeImport: { profileName: string; at: string } | null;
}

/** Settings the page may write back; key state is read-only. Absent model-selection and Agent-backend
 * fields keep the stored values: the settings page's own draft never carries the backend choice,
 * which the Agent-backend row owns and saves on its own. */
export type AppSettingsUpdate = Omit<AppSettingsView, "hasApiKeys" | "keyStorageAvailable" | "theme" | "selectedModel" | "modelByProvider" | "customProviders" | "agentBackend" | "agentBackendModel" | "chromeImportPrompt" | "lastChromeImport" | "externalAgentCliInstall">
  & Partial<Pick<AppSettingsView, "selectedModel" | "modelByProvider" | "customProviders" | "agentBackend" | "agentBackendModel">>;

/** A model-selection-only save: the Agent panel's quick switcher writes exactly these two fields. */
export type ModelSelectionUpdate = Pick<AppSettingsView, "selectedModel" | "modelByProvider">;

/** What a save expects to find on disk. A caller that decided from a snapshot it read (the Agent
 * backend row falls back only when the backend it saw is unusable) passes what it saw; a save that
 * finds something else is refused instead of overwriting the newer decision. */
export interface SettingsExpectation {
  agentBackend?: string;
  agentBackendModel?: string;
}

/** The message a refused save carries. The renderer matches on it to tell "another window saved
 * first" from a real failure; it is an error marker, not UI text. */
export const SETTINGS_CHANGED_ELSEWHERE = "设置已被其他窗口更新";

export interface SettingsApi {
  /** Opens a settings tab in this window, or switches to its existing settings tab. */
  open(): Promise<string>;
  get(): Promise<AppSettingsView>;
  onChanged(listener: () => void): () => void;
  onReload(listener: (tabId: string) => void): () => void;
  save(settings: Partial<AppSettingsUpdate>, expect?: SettingsExpectation): Promise<void>;
  setTheme(theme: ThemePreference): Promise<void>;
  onThemeChanged(listener: (theme: ThemePreference) => void): () => void;
  /** Stores one provider's API key. */
  setApiKey(providerId: string, key: string): Promise<{ stored: boolean }>;
  /** Removes one provider's stored key. */
  clearApiKey(providerId: string): Promise<void>;
  /** The offline built-in provider/model catalog; no keys, no prices. */
  modelCatalog(): Promise<{ providers: ModelCatalogProvider[] }>;
  /** Fetches a custom endpoint's model list; only issued by an explicit user action. */
  discoverModels(request: DiscoverModelsRequest): Promise<DiscoverModelsResult>;
  clearBrowsingData(): Promise<void>;
  pickDirectory(): Promise<string | null>;
}

export interface ChromeExtensionEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  source: "store" | "unpacked";
  enabled: boolean;
  permissions: string[];
  hasOptions: boolean;
  hasAction: boolean;
  error?: string;
}

export interface ChromeExtensionsView {
  /** False in temporary windows, which never load the persistent profile's extensions. */
  managementAvailable: boolean;
  /** Monotonic snapshot revision; async reads and notifications can arrive out of order. */
  revision: number;
  storeUrl: string;
  entries: ChromeExtensionEntry[];
}

export interface ChromeExtensionsApi {
  /** Opens the extensions tab or focuses the existing one; resolves its tab id. */
  openTab(): Promise<string>;
  view(): Promise<ChromeExtensionsView>;
  installUnpacked(): Promise<ChromeExtensionsView | null>;
  setEnabled(id: string, enabled: boolean): Promise<ChromeExtensionsView>;
  uninstall(id: string): Promise<ChromeExtensionsView>;
  openOptions(id: string): Promise<void>;
  openStore(): Promise<void>;
  onChanged(listener: (view: ChromeExtensionsView) => void): () => void;
  /** ⌘R on the extensions tab with the given id: the view is read again. */
  onReload(listener: (tabId: string) => void): () => void;
}

/** One Chrome profile the import can read; `id` is the profile directory name (Default, Profile 1, …). */
export interface ChromeProfile {
  id: string;
  name: string;
}

/** What the import found in a Chrome profile, before anything is written. */
export interface ChromeImportPreview {
  bookmarks: number;
  folders: number;
  /** Distinct pages among the newest visits, after the history cap. */
  history: number;
  /** Cookies in the profile; values are not read before the import asks for the keychain. */
  cookies: number;
  extensions: ChromeImportExtension[];
}

export type ChromeImportSkipReason = "disabled" | "builtin" | "manifest-v2" | "missing" | "unsupported";

/** One extension of a Chrome profile as the settings page sees it: installable from the store or a local
 * directory, or left out with the reason. Local directories are not shown. */
export type ChromeImportExtension =
  | { id: string; name: string; source: "store" | "unpacked"; status: "installable" }
  | { id: string; name: string; status: "skipped"; reason: ChromeImportSkipReason };

/** The same list for the import itself, which also needs the local directory of an unpacked extension. */
export type ChromeImportCandidate =
  | { id: string; name: string; source: "store"; status: "installable" }
  | { id: string; name: string; source: "unpacked"; path: string; status: "installable" }
  | { id: string; name: string; status: "skipped"; reason: ChromeImportSkipReason };

export interface ChromeImportOptions {
  bookmarks: boolean;
  history: boolean;
  /** Logins: cookies with their values decrypted through the system keychain. */
  cookies: boolean;
  extensions: boolean;
}

/** The result of one import; counts say what changed, every extension names its outcome, and a data
 * kind that could not be read carries `error` instead of leaving the report silently incomplete. */
export interface ChromeImportReport {
  bookmarks: { added: number; folders: number; skipped: number; error?: string };
  history: { added: number; error?: string };
  /** `failed` cookies could not be decrypted or were refused by the session; `appBound` ones use Chrome's App-Bound Encryption (Windows Chrome 127+), which only Chrome can open; `expired` ones were left out on purpose. */
  cookies: { added: number; expired: number; failed: number; appBound?: number; error?: string };
  /** Why the extension list could not be read; set instead of `extensions` in that case. */
  extensionsError?: string;
  extensions: Array<
    | { id: string; name: string; status: "installed" | "already-installed" | "cancelled" | "failed"; error?: string }
    | { id: string; name: string; status: "skipped"; reason: ChromeImportSkipReason }
  >;
}

export interface ChromeImportApi {
  /** Chrome profiles on this computer; empty when Chrome is not installed. */
  scan(): Promise<{ profiles: ChromeProfile[]; lastProfile: string | null }>;
  preview(profileId: string): Promise<ChromeImportPreview>;
  run(profileId: string, options: ChromeImportOptions): Promise<ChromeImportReport>;
  /** Closes the first-launch guidance for good; importing closes it too. */
  dismissPrompt(): Promise<void>;
}

/** Window layout shared by the main process (native page views) and the renderer (CSS).
 * The renderer's CSS values must match; both sides import these numbers. */
export const LAYOUT = {
  /** Height of the top bar (address bar row); page views start below it. */
  stripHeight: 44,
  /** Height of the horizontal tab strip above the address bar row (traffic lights live here). */
  tabStripHeight: 40,
  /** Width of the vertical tab rail. */
  railWidth: 220,
  /** Width of the collapsed rail (favicon icons only). */
  railCollapsedWidth: 44,
  /** Default width of the agent sidebar; page views end left of it. */
  sidebarWidth: 360,
  sidebarMinWidth: 280,
  sidebarMaxRatio: 0.6,
} as const;

export function maxPanelWidth(windowWidth: number, railWidth: number): number {
  // The cap uses the whole content width; at extreme sizes, also leave room for the tab rail.
  return Math.max(0, Math.min(Math.floor(windowWidth * LAYOUT.sidebarMaxRatio), windowWidth - railWidth));
}

export function clampPanelWidth(width: number, maxWidth: number): number {
  const requested = Number.isFinite(width) ? Math.round(width) : LAYOUT.sidebarWidth;
  return Math.min(maxWidth, Math.max(LAYOUT.sidebarMinWidth, requested));
}

/** Per-window shell layout state the renderer must mirror (main process is the source of truth). */
export interface LayoutState {
  /** Whether this window belongs to an ephemeral browser session. */
  temporary: boolean;
  /** Where the tab strip lives; decides the header height and the page area's left edge. */
  tabLayout: TabLayout;
  /** The tab rail is collapsed to a favicon column (Shift-Cmd-L; vertical layout only). */
  railCollapsed: boolean;
  /** Views, not layout: the View menu's Always Show Full URLs checkbox (D8). */
  showFullUrls: boolean;
  /** The bookmarks bar band (H5) is visible; page views start below it. */
  showBookmarksBar: boolean;
  /** Native macOS fullscreen: the system hides the real traffic lights, so the strip draws stand-ins. Never set elsewhere. */
  fullScreen: boolean;
  /** Windows hides the native frame and keeps the system caption buttons as a Window Controls Overlay at the top right; the top row leaves that box clear. */
  windowControlsOverlay: boolean;
  /** New-tab history column width in CSS pixels, clamped to the platform limits by the main process. */
  historyColumnWidth: number;
  /** The agent sidebar (A1/A6) is visible; hidden means the page area widens. */
  panelVisible: boolean;
  /** Effective Agent sidebar width for this window, in CSS pixels; mirrors contentBounds. */
  panelWidth: number;
  /** Sidebar width applied right now: equals `panelWidth` when shown and 0 when hidden, and moves
   * between the two while a show/hide transition runs. */
  panelSidebarWidth: number;
  /** Current drag limit, derived from this window's content width. */
  panelMaxWidth: number;
}

export interface SiteInfoPopupState {
  open: boolean;
  focus?: "trigger" | "address";
}

export type BrowserMenuPageAction = "history" | "downloads" | "manage-extensions" | "find" | "settings";
export type BrowserMenuAction = BrowserMenuPageAction | "new-tab" | "new-window" | "temporary-window" | "bookmarks-bar";

export interface BrowserMenuState {
  mac: boolean;
  bookmarksBar: boolean;
  canFindInPage: boolean;
  extensions: { tabId: number; x: number; y: number } | null;
  pluginCommands: { label: string; enabled: boolean }[];
  focusLast: boolean;
  /** The trigger was clicked with a pointer: the menu keeps its focused first row ringless until a key moves the focus. */
  pointerOpen: boolean;
  maxHeight: number;
  /** Changes for each open, so the list mounts afresh even when the close and the next open reach the
   * renderer in one render; the fresh mount is what reports the menu's size. */
  visit: number;
}

export interface BrowserMenuPopupApi {
  /** The state to draw, or null while no menu is open: the view outlives the menu, so it is emptied between opens. */
  onState(listener: (state: BrowserMenuState | null) => void): () => void;
  ready(): void;
  resize(height: number): void;
  select(action: BrowserMenuAction | number): Promise<void>;
  close(restoreFocus?: boolean): void;
}

/** Native screen capture reports only the user-confirmed crop to the shell. */
export type AreaCaptureResult =
  | { kind: "image"; image: PromptImage }
  | { kind: "cancelled" }
  | { kind: "permission" | "unavailable" | "blocked" };

export type PageElementPickResult =
  | { kind: "element"; reference: PageElementReference }
  | { kind: "cancelled"; restoreFocus?: true }
  | { kind: "unavailable" };

export interface AreaCaptureApi {
  snapshot(): Promise<{ dataUrl: string; cursor: { x: number; y: number } } | null>;
  ready(): void;
  complete(action: "attach" | "copy" | "save", png: Uint8Array): Promise<"done" | "cancelled" | "failed">;
  copyColor(color: string): void;
  cancel(): void;
}

/** Result of ShellApi.saveReplay: the chosen path once written, or a cancelled dialog. */
export type ReplaySaveResult = { saved: false } | { saved: true; path: string };

export interface ShellApi {
  captureArea(tabId: string): Promise<AreaCaptureResult>;
  onCaptureShortcut(listener: () => void): () => void;
  pickPageElement(tabId: string, requestId: string): Promise<PageElementPickResult>;
  cancelPageElementPick(requestId: string, restoreFocus?: boolean): void;
  /** Opens a native picker and returns the chosen paths for this draft. */
  pickReferencePaths(kind: "file" | "folder"): Promise<string[]>;
  /** Saves a replay export (replay-export.ts) where the user chooses: the shell proposes the
   * deliverables directory, writes the document and reveals it; `saved` is false when the user
   * cancelled. The name and the HTML are validated in the shell before anything is written. */
  saveReplay(name: string, html: string): Promise<ReplaySaveResult>;
  /** Resolves a native File from a paste or drop. In-memory files have no path. */
  getPathForFile(file: File): string;
  /** Shows the hosted conversation's title as the new-tab tab's display title (Tabbit parity:
   * a session is a tab). Targets the tab by id; null restores its plain new-tab title. */
  setTabTitle(tabId: string, title: string | null): Promise<void>;
  newTemporaryWindow(): Promise<void>;
  /** Opens the toolbar menu. Only shell-rendered actions are returned to the trigger. */
  popupBrowserMenu(right: number, bottom: number, focusLast: boolean, canFindInPage: boolean, pointerOpen: boolean): Promise<BrowserMenuPageAction | "restore-focus" | null>;
  dismissBrowserMenu(restoreFocus?: boolean): Promise<void>;
  /** Reports whether the toolbar menu is on screen; the trigger's expanded state and its
   * click-outside dismissal follow it, so a press during the short opening window cannot cancel a
   * menu the user has not seen. */
  onBrowserMenuShown(listener: (shown: boolean) => void): () => void;
  /** Opens the native tab context menu, optionally including bounded product-provider items. */
  popupTabMenu(id: string, items?: readonly ProductMenuItem[]): Promise<string | null>;
  /** A bounded native menu for trusted product UI providers; no plugin-specific interpretation. */
  popupProductMenu(request: ProductMenuRequest): Promise<string | null>;
  layout(): Promise<LayoutState>;
  /** Draws the shell tooltip in its native view at the placed box; resolves to whether the view was
 * ready to show it (false right after a window opens, when the native `title` tooltip stays). */
  showTooltip(state: ShellTooltipState): Promise<boolean>;
  /** Removes the shell tooltip. */
  hideTooltip(): void;
  /** Calls `listener` when the tooltip view itself took a pointer press; the tooltip is hidden by then,
   * and the shell drops its shown state so the tooltip can return on the next hover or focus. */
  onTooltipConcealed(listener: () => void): () => void;
  /** Close, minimize or toggle native fullscreen for the focused window (the fullscreen stand-in lights). */
  performWindowControl(action: "close" | "minimize" | "toggleFullScreen"): Promise<void>;
  setRailCollapsed(collapsed: boolean): Promise<void>;
  onLayoutChanged(listener: (state: LayoutState) => void): () => void;
  /** Cmd-L from the menu: focuses the address bar in the focused window's renderer. */
  onFocusAddressBar(listener: () => void): () => void;
  /** Opens the clipboard's address or search in the active tab (Shift-Cmd-V). */
  pasteAndGo(): Promise<void>;
  /** The omnibox context menu (D5): Paste and Go / Paste and Search, handled in the main process. */
  popupOmniboxMenu(): Promise<void>;
  /** Bing completions for a draft in the active new tab, independent of the address-bar engine. */
  newTabSearchSuggest(tabId: string, draft: string): Promise<string[]>;
  /** The reload button's menu (D6): Normal / Hard / Empty Cache and Hard Reload. */
  popupReloadMenu(): Promise<void>;
  toggleSiteInfo(tabId: string, url: string, x: number, y: number): Promise<void>;
  dismissSiteInfo(): Promise<void>;
  onSiteInfoChanged(listener: (state: SiteInfoPopupState) => void): () => void;
  /** Shows, moves or updates the omnibox suggestions view stacked above the page; null hides it. */
  setOmniboxPopup(state: OmniboxPopupState | null): Promise<void>;
  /** The suggestions view reports pointer intent by row index of the rows it was given, with their version;
   * the shell drops a report whose version is no longer the current rows. */
  onOmniboxPopupHover(listener: (version: number, index: number) => void): () => void;
  onOmniboxPopupChoose(listener: (version: number, index: number, disposition: NavigateDisposition | undefined) => void): () => void;
  onOmniboxPopupRemove(listener: (version: number, index: number) => void): () => void;
  onOmniboxPopupSwitch(listener: (version: number, index: number) => void): () => void;
  /** Called when the address bar loses focus to no other element: "popup" means keyboard focus moved
   * to the suggestions view and the main process has returned it to the shell; "background" means the
   * same for the view of a background tab the address bar just opened; "other" means elsewhere. */
  resolveOmniboxBlur(): Promise<"popup" | "background" | "other">;
  /** The main process dismissed the suggestions or the user pressed the active native page. */
  onOmniboxPopupDismiss(listener: () => void): () => void;
  /** ⌘,: open the settings tab. */
  onOpenSettings(listener: () => void): () => void;
  /** ⌘Y: open the history tab. */
  onOpenHistory(listener: () => void): () => void;
  /** ⌘⇧J: open the downloads tab. */
  onOpenDownloads(listener: () => void): () => void;
  /** ⌘D: toggle a bookmark for the active page. */
  onToggleBookmark(listener: () => void): () => void;
  /** ⌘F: open the find bar. */
  onOpenFind(listener: () => void): () => void;
  /** ⌘G / ⇧⌘G from the menu: step through matches in the open find bar. */
  onFindStep(listener: (forward: boolean) => void): () => void;
  /** Drag the sidebar's left edge (A1): resize and remember the width. */
  setPanelWidth(width: number): Promise<void>;
  /** Resizes the new-tab history column; the main process clamps and persists it. */
  setHistoryColumnWidth(width: number): Promise<void>;
  /** Cmd-\ or the View menu: show/hide the agent sidebar (A6). `animate: false` snaps (reduced motion). */
  togglePanel(animate?: boolean): Promise<void>;
}

export const IPC = {
  PLUGINS_VIEW: "plugins:view",
  PLUGINS_INSTALL: "plugins:install",
  PLUGINS_ENABLE: "plugins:enable",
  PLUGINS_UNINSTALL: "plugins:uninstall",
  PLUGINS_RUN: "plugins:run",
  PLUGINS_CHANGED: "plugins:changed",
  PLUGINS_ERROR: "plugins:error",
  TABS_LIST: "tabs:list",
  TABS_CREATE: "tabs:create",
  TABS_OPEN_WORKSPACE: "tabs:open-workspace",
  TABS_OPEN_TASK_GROUP: "tabs:open-task-group",
  TABS_ACTIVATE: "tabs:activate",
  TABS_CLOSE: "tabs:close",
  TABS_NAVIGATE: "tabs:navigate",
  TABS_BACK: "tabs:back",
  TABS_FORWARD: "tabs:forward",
  TABS_RELOAD: "tabs:reload",
  TABS_REOPEN_CLOSED: "tabs:reopen-closed",
  TABS_DUPLICATE: "tabs:duplicate",
  TABS_MOVE: "tabs:move",
  TABS_TOGGLE_PIN: "tabs:toggle-pin",
  TABS_TOGGLE_MUTE_SITE: "tabs:toggle-mute-site",
  TABS_CLOSE_OTHERS: "tabs:close-others",
  TABS_CLOSE_BELOW: "tabs:close-below",
  TABS_ZOOM_IN: "tabs:zoom-in",
  TABS_ZOOM_OUT: "tabs:zoom-out",
  TABS_ZOOM_RESET: "tabs:zoom-reset",
  TABS_CHANGED: "tabs:changed",
  TABS_SELECTION: "tabs:selection",
  AGENT_STATE: "agent:state",
  AGENT_MODE: "agent:mode",
  AGENT_SET_MODE: "agent:set-mode",
  AGENT_PROMPT: "agent:prompt",
  AGENT_BACKENDS: "agent:backends",
  AGENT_BACKEND_MODELS: "agent:backend-models",
  AGENT_RESET: "agent:reset",
  AGENT_CANCEL: "agent:cancel",
  AGENT_DEQUEUE: "agent:dequeue",
  AGENT_STEER: "agent:steer",
  AGENT_EVENT: "agent:event",
  AGENT_STATE_CHANGED: "agent:state-changed",
  AGENT_MODE_CHANGED: "agent:mode-changed",
  AGENT_REVEAL: "agent:reveal",
  AGENT_PREVIEW_FILE: "agent:preview-file",
  HISTORY_LIST: "history:list",
  HISTORY_GET: "history:get",
  HISTORY_SET_STARRED: "history:set-starred",
  HISTORY_RENAME: "history:rename",
  HISTORY_DELETE: "history:delete",
  HISTORY_FORK: "history:fork",
  HISTORY_COMPANION_TASK: "history:companion-task",
  COMPANION_GET: "companion:get",
  COMPANION_ENABLE: "companion:enable",
  COMPANION_DISABLE: "companion:disable",
  COMPANION_INVITE: "companion:invite",
  COMPANION_COPY_INVITE: "companion:copy-invite",
  COMPANION_DECIDE: "companion:decide",
  COMPANION_REVOKE: "companion:revoke",
  COMPANION_CHANGED: "companion:changed",
  SETTINGS_GET: "settings:get",
  SETTINGS_SAVE: "settings:save",
  SETTINGS_SET_THEME: "settings:set-theme",
  SETTINGS_OPEN: "settings:open",
  SETTINGS_CHANGED: "settings:changed",
  SETTINGS_RELOAD: "settings:reload",
  SETTINGS_THEME_CHANGED: "settings:theme-changed",
  SETTINGS_SET_KEY: "settings:set-key",
  SETTINGS_CLEAR_KEY: "settings:clear-key",
  SETTINGS_MODEL_CATALOG: "settings:model-catalog",
  SETTINGS_DISCOVER_MODELS: "settings:discover-models",
  SETTINGS_CLEAR_DATA: "settings:clear-data",
  SETTINGS_PICK_DIR: "settings:pick-dir",
  PROJECTS_LIST: "projects:list",
  PROJECTS_PICK: "projects:pick",
  PROJECTS_CREATE: "projects:create",
  PROJECTS_SELECT: "projects:select",
  PROJECTS_PIN: "projects:pin",
  PROJECTS_REMOVE: "projects:remove",
  PROJECTS_OPEN_MANAGER: "projects:open-manager",
  PROJECTS_RELOAD: "projects:reload",
  PROJECTS_CHANGED: "projects:changed",
  SCHEDULED_TASKS_OPEN: "scheduled-tasks:open",
  SCHEDULED_TASKS_LIST: "scheduled-tasks:list",
  SCHEDULED_TASKS_SAVE: "scheduled-tasks:save",
  SCHEDULED_TASKS_PAUSE: "scheduled-tasks:pause",
  SCHEDULED_TASKS_REMOVE: "scheduled-tasks:remove",
  SCHEDULED_TASKS_RUN: "scheduled-tasks:run",
  SCHEDULED_TASKS_STOP: "scheduled-tasks:stop",
  SCHEDULED_TASKS_CHANGED: "scheduled-tasks:changed",
  CHROME_EXTENSIONS_VIEW: "chrome-extensions:view",
  CHROME_EXTENSIONS_OPEN_TAB: "chrome-extensions:open-tab",
  CHROME_EXTENSIONS_RELOAD: "chrome-extensions:reload",
  CHROME_EXTENSIONS_INSTALL: "chrome-extensions:install",
  CHROME_EXTENSIONS_ENABLE: "chrome-extensions:enable",
  CHROME_EXTENSIONS_UNINSTALL: "chrome-extensions:uninstall",
  CHROME_EXTENSIONS_OPTIONS: "chrome-extensions:options",
  CHROME_EXTENSIONS_OPEN_STORE: "chrome-extensions:open-store",
  CHROME_EXTENSIONS_CHANGED: "chrome-extensions:changed",

  CHROME_IMPORT_SCAN: "chrome-import:scan",
  CHROME_IMPORT_PREVIEW: "chrome-import:preview",
  CHROME_IMPORT_RUN: "chrome-import:run",
  CHROME_IMPORT_DISMISS_PROMPT: "chrome-import:dismiss-prompt",
  SHELL_SET_TAB_TITLE: "shell:set-tab-title",
  SHELL_NEW_TEMP_WINDOW: "shell:new-temp-window",
  SHELL_POPUP_BROWSER_MENU: "shell:popup-browser-menu",
  SHELL_DISMISS_BROWSER_MENU: "shell:dismiss-browser-menu",
  SHELL_BROWSER_MENU_SHOWN: "shell:browser-menu-shown",
  BROWSER_MENU_STATE: "browser-menu:state",
  BROWSER_MENU_READY: "browser-menu:ready",
  BROWSER_MENU_RESIZE: "browser-menu:resize",
  BROWSER_MENU_SELECT: "browser-menu:select",
  BROWSER_MENU_CLOSE: "browser-menu:close",
  SHELL_POPUP_TAB_MENU: "shell:popup-tab-menu",
  SHELL_POPUP_PRODUCT_MENU: "shell:popup-product-menu",
  SHELL_GET_LAYOUT: "shell:get-layout",
  SHELL_SET_RAIL_COLLAPSED: "shell:set-rail-collapsed",
  SHELL_LAYOUT_CHANGED: "shell:layout-changed",
  SHELL_FOCUS_ADDRESS_BAR: "shell:focus-address-bar",
  SHELL_POPUP_OMNIBOX_MENU: "shell:popup-omnibox-menu",
  SHELL_NEW_TAB_SEARCH_SUGGEST: "shell:new-tab-search-suggest",
  SHELL_POPUP_RELOAD_MENU: "shell:popup-reload-menu",
  SHELL_TOGGLE_SITE_INFO: "shell:toggle-site-info",
  SHELL_DISMISS_SITE_INFO: "shell:dismiss-site-info",
  SHELL_SITE_INFO_CHANGED: "shell:site-info-changed",
  SITE_INFO_CLOSE: "site-info:close",
  /** Sync: the renderer asks once for the UI language the main process shows menus in. */
  UI_LANGUAGE: "ui:language",
  SHELL_SET_OMNIBOX_POPUP: "shell:set-omnibox-popup",
  SHELL_RESOLVE_OMNIBOX_BLUR: "shell:resolve-omnibox-blur",
  SHELL_OMNIBOX_POPUP_DISMISS: "shell:omnibox-popup-dismiss",
  SHELL_OMNIBOX_POPUP_HOVER: "shell:omnibox-popup-hover",
  SHELL_OMNIBOX_POPUP_CHOOSE: "shell:omnibox-popup-choose",
  SHELL_OMNIBOX_POPUP_REMOVE: "shell:omnibox-popup-remove",
  SHELL_OMNIBOX_POPUP_SWITCH: "shell:omnibox-popup-switch",
  OMNIBOX_POPUP_STATE: "omnibox-popup:state",
  OMNIBOX_POPUP_READY: "omnibox-popup:ready",
  OMNIBOX_POPUP_HOVER: "omnibox-popup:hover",
  OMNIBOX_POPUP_CHOOSE: "omnibox-popup:choose",
  OMNIBOX_POPUP_REMOVE: "omnibox-popup:remove",
  OMNIBOX_POPUP_SWITCH: "omnibox-popup:switch",
  STATUS_BUBBLE_READY: "status-bubble:ready",
  STATUS_BUBBLE_URL: "status-bubble:url",
  STATUS_BUBBLE_STYLE: "status-bubble:style",
  STATUS_BUBBLE_HIDE: "status-bubble:hide",
  STATUS_BUBBLE_RESIZE: "status-bubble:resize",
  STATUS_BUBBLE_HIDDEN: "status-bubble:hidden",
  STATUS_BUBBLE_POINTER: "status-bubble:pointer",
  SHELL_CAPTURE_AREA: "shell:capture-area",
  SHELL_CAPTURE_SHORTCUT: "shell:capture-shortcut",
  SHELL_PICK_PAGE_ELEMENT: "shell:pick-page-element",
  SHELL_CANCEL_PAGE_ELEMENT_PICK: "shell:cancel-page-element-pick",
  AREA_CAPTURE_SNAPSHOT: "area-capture:snapshot",
  AREA_CAPTURE_READY: "area-capture:ready",
  AREA_CAPTURE_COMPLETE: "area-capture:complete",
  AREA_CAPTURE_COPY_COLOR: "area-capture:copy-color",
  AREA_CAPTURE_CANCEL: "area-capture:cancel",
  SHELL_PICK_REFERENCE_PATHS: "shell:pick-reference-paths",
  SHELL_SAVE_REPLAY: "shell:save-replay",
  SHELL_TOOLTIP_SHOW: "shell:tooltip-show",
  SHELL_TOOLTIP_HIDE: "shell:tooltip-hide",
  SHELL_TOOLTIP_STATE: "shell:tooltip-state",
  SHELL_TOOLTIP_READY: "shell:tooltip-ready",
  SHELL_TOOLTIP_POINTER: "shell:tooltip-pointer",
  SHELL_TOOLTIP_CONCEALED: "shell:tooltip-concealed",
  TRANSLATE_BUBBLE_READY: "translate-bubble:ready",
  TRANSLATE_BUBBLE_STATE: "translate-bubble:state",
  TRANSLATE_BUBBLE_RESIZE: "translate-bubble:resize",
  TRANSLATE_BUBBLE_MOVE: "translate-bubble:move",
  TRANSLATE_BUBBLE_ACTION: "translate-bubble:action",
  TRANSLATION_TOGGLE_PANEL: "translation:toggle-panel",
  TRANSLATION_CLOSE_PANEL: "translation:close-panel",
  TRANSLATION_PANEL_CHANGED: "translation:panel-changed",
  TRANSLATION_OPEN: "translation:open",
  TRANSLATION_NAVIGATE: "translation:navigate",
  TRANSLATION_RECORD_SHORTCUT: "translation:record-shortcut",
  TRANSLATION_PREFERENCES: "translation:preferences",
  TRANSLATION_SAVE_PREFERENCES: "translation:save-preferences",
  TRANSLATION_EDIT_LIST: "translation:edit-list",
  TRANSLATION_PREFERENCES_CHANGED: "translation:preferences-changed",
  TRANSLATION_CLEAR_CACHE: "translation:clear-cache",
  TRANSLATION_DETECT: "translation:detect",
  TRANSLATION_QUICK: "translation:quick",
  TRANSLATION_QUICK_CANCEL: "translation:quick-cancel",
  TRANSLATION_QUICK_PROGRESS: "translation:quick-progress",
  TRANSLATION_RELOAD: "translation:reload",
  TRANSLATION_COPY: "translation:copy",
  OMNIBOX_SUGGEST: "omnibox:suggest",
  OMNIBOX_SEARCH_SUGGEST: "omnibox:search-suggest",
  OMNIBOX_REMOVE_HISTORY: "omnibox:remove-history",
  BROWSER_HISTORY_LIST: "browser-history:list",
  BROWSER_HISTORY_REMOVE: "browser-history:remove",
  BROWSER_HISTORY_CLEAR: "browser-history:clear",
  BROWSER_HISTORY_OPEN_TAB: "browser-history:open-tab",
  BROWSER_HISTORY_RELOAD: "browser-history:reload",
  BOOKMARKS_LIST: "bookmarks:list",
  BOOKMARKS_ADD: "bookmarks:add",
  BOOKMARKS_REMOVE: "bookmarks:remove",
  BOOKMARKS_POPUP_FOLDER: "bookmarks:popup-folder",
  BOOKMARKS_POPUP_ITEM_MENU: "bookmarks:popup-item-menu",
  BOOKMARKS_CHANGED: "bookmarks:changed",
  DOWNLOADS_OPEN_TAB: "downloads:open-tab",
  DOWNLOADS_OPEN_FOLDER: "downloads:open-folder",
  DOWNLOADS_CLEAR_FINISHED: "downloads:clear-finished",
  DOWNLOADS_RELOAD: "downloads:reload",
  DOWNLOADS_LIST: "downloads:list",
  DOWNLOADS_ACTION: "downloads:action",
  DOWNLOADS_CHANGED: "downloads:changed",
  DOWNLOADS_FEEDBACK: "downloads:feedback",
  TABS_FIND: "tabs:find",
  TABS_FIND_STOP: "tabs:find-stop",
  TABS_FIND_RESULT: "tabs:find-result",
  PERMISSION_REQUEST: "permission:request",
  PERMISSION_RESPOND: "permission:respond",
  PERMISSION_DISMISS: "permission:dismiss",
  PERMISSION_CANCEL: "permission:cancel",
  PERMISSION_BUBBLE_OPEN: "permission:bubble-open",
  PERMISSION_BUBBLE_CLOSE: "permission:bubble-close",
  PERMISSION_BUBBLE_MOVE: "permission:bubble-move",
  PERMISSION_BUBBLE_CLOSED: "permission:bubble-closed",
  PERMISSION_POPUP_STATE: "permission-popup:state",
  PERMISSION_POPUP_READY: "permission-popup:ready",
  PERMISSION_POPUP_RESIZE: "permission-popup:resize",
  PERMISSION_POPUP_CLOSE: "permission-popup:close",
  AUTH_REQUEST: "auth:request",
  AUTH_RESPOND: "auth:respond",
  AUTH_CANCEL: "auth:cancel",
  TABS_ALLOW_INSECURE_HOST: "tabs:allow-insecure-host",
  SHELL_PASTE_AND_GO: "shell:paste-and-go",
  TABS_DRAG_END: "tabs:drag-end",
  SHELL_OPEN_HISTORY: "shell:open-history",
  SHELL_OPEN_DOWNLOADS: "shell:open-downloads",
  SHELL_TOGGLE_BOOKMARK: "shell:toggle-bookmark",
  SHELL_OPEN_FIND: "shell:open-find",
  SHELL_OPEN_SETTINGS: "shell:open-settings",
  SHELL_FIND_NEXT: "shell:find-next",
  SHELL_FIND_PREVIOUS: "shell:find-previous",
  SHELL_SET_PANEL_WIDTH: "shell:set-panel-width",
  SHELL_TOGGLE_PANEL: "shell:toggle-panel",
  SHELL_WINDOW_CONTROL: "shell:window-control",
  SHELL_SET_HISTORY_COLUMN_WIDTH: "shell:set-history-column-width",
} as const;

export type { AgentSettings };
