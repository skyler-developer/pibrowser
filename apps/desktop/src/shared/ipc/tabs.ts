// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import { translationSectionForUrl } from "../translation";

export const INTERNAL_PAGES = {
  settings: { url: "pibrowser://settings", title: "设置", titleEn: "Settings" },
  downloads: { url: "pibrowser://downloads", title: "下载记录", titleEn: "Downloads" },
  history: { url: "pibrowser://history", title: "历史记录", titleEn: "History" },
  extensions: { url: "pibrowser://extensions", title: "Chrome 扩展", titleEn: "Chrome Extensions" },
  "task-group": { url: "pibrowser://task-group", title: "任务组", titleEn: "Task Group" },
  projects: { url: "pibrowser://projects", title: "我的项目", titleEn: "My Projects" },
  "scheduled-tasks": { url: "pibrowser://scheduled-tasks", title: "定时任务", titleEn: "Scheduled Tasks" },
  translation: { url: "pibrowser://translation", title: "翻译选项", titleEn: "Translation options" },
  "quick-translate": { url: "pibrowser://quick-translate", title: "快速翻译", titleEn: "Quick translate" },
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

/** Where an address typed in the omnibox opens; the active tab when omitted, as in Chrome. */
export type NavigateDisposition = "new-tab" | "foreground-tab" | "new-window";
