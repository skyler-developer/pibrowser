// Tab management for the shell: one WebContentsView per tab, stacked in the window's content view.
// The agent process identifies tabs by CDP target id, so each tab records its target id at creation.

import { dialog, nativeImage, nativeTheme, session, WebContentsView, type Rectangle, type View, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import type { TabInfo } from "@pibrowser/agent-core";
import productLogo from "../renderer/src/assets/product-logo.png?inline";
import { internalPageForUrl, INTERNAL_PAGES, type InternalPage, type FindResult, type NavigationError, type SearchEngine, type TabSummary, type TaskPageRole } from "../shared/ipc";
import { sessionTitleOverride } from "../shared/session-title";
import { externalProtocolOf, resolveInput, safeDecodeURIComponent } from "./address";
import type { PageMenuContext } from "./page-menu";
import { describeNavigationError } from "./error-page";
import { favicons } from "./favicons";
import type { NetworkLog, TabNetworkLog } from "./network-log";
import type { ConsoleLog, TabConsoleLog } from "./console-log";
import { taskPageCommand } from "./task-page-cdp";
import { blockedTaskHost } from "../shared/blocked-host";
import { isTaskPageUrl } from "./task-page-url";
import { t } from "./ui-text";
import { translationSectionForUrl, translationSectionUrl, type TranslationSection } from "../shared/translation";

interface Tab {
  id: string;
  instanceId: string;
  view: WebContentsView;
  /** API traffic of this page, written under the window's network log directory (ADR 0008). */
  log: TabNetworkLog;
  /** Console messages of this page, written under the window's console log directory (ADR 0025). */
  consoleLog: TabConsoleLog;
  /** CDP target id; empty until Chromium has answered, which is when the agent may list the tab. */
  targetId: string;
  /** True from navigation commit until the page finishes loading. */
  loading: boolean;
  /** The address of a main-frame navigation that has not committed yet. Chromium's getURL() is the
   * committed entry, which stays about:blank until the server answers; Chrome's address bar shows the
   * pending address meanwhile. */
  pendingUrl?: string;
  navigationError?: NavigationError;
  favicon: string | null;
  /** The tab is currently playing audio (drives the speaker indicator). */
  audible: boolean;
  pinned: boolean;
  /** Opened by the page itself (window.open / target=_blank), so its about:blank is page content. */
  fromPage: boolean;
  /** Display title set by the new-tab surface while it hosts a conversation (Tabbit parity: a
   * session is a tab); cleared on any main-frame navigation, so a web page always shows its own. */
  titleOverride?: string;
  /** The tab that opened this one; Chrome returns to it when this tab closes. */
  openerId?: string;
  /** Candidate download navigation of a page-opened popup, recorded before the first web commit. */
  popupUrl?: string;
  /** Persistent display role; independent of whether the task still controls this tab. */
  taskRole?: TaskPageRole;
  /** Conversation (session file) whose task opened this tab; the strips group these tabs under
   * one chip named after the conversation. Claimed user tabs never join the group. */
  taskGroupId?: string;
  /** Set when a receipt assigned the current taskRole during the active borrow. A receipt role
   * survives the borrow even when it equals the borrow's own role (user-original), so the original
   * tab keeps its badge after the user takes it back; the borrow default alone does not. */
  receiptTaskRole?: boolean;
  /** Set on a result page when its task ends: which conversation kept it, and the address and
   * navigation count it was left at, so a later turn of that conversation can take the page back
   * only while the user has left it in place. */
  retainedResult?: { conversation: string; url: string; navigationVersion: number };
  releaseTask?: () => void;
  borrowedForTask?: () => void;
  revokeTaskBorrow?: () => void;
  /** Set while a close the model asked for is underway: the page's beforeunload must not ask,
   * because the model cannot answer a native dialog and the modal loop freezes the CDP bridge. */
  taskCloseUnderway?: boolean;
  /** Reopen Closed Tab entry a user close earns, recorded once the page is destroyed so a close
   * the page's unload confirmation keeps leaves no phantom entry. */
  closeHistory?: ClosedTab;
  /** Set while a task controls this page: decides whether a popup the page opens may join the
   * task's scope (absent for task pages, which may open any regular web page), and receives each
   * popup it opens, by tab id. Cleared when the task lets the page go. */
  taskPopupPolicy?: (details: Electron.HandlerDetails) => boolean;
  adoptTaskPopup?: (popupTabId: string) => void;
  /** Set while a task controls a page the user is not looking at (a claimed tab, a popup it
   * opened): the popups that page opens join the rail in the background instead of taking the
   * front. Absent for the borrowed source page, whose popups activate like any page the user is
   * using. */
  taskPopupsInBackground?: boolean;
  /** Viewport override held by an active task: "hidden" is the host's non-paintable viewport,
   * "page" is one the page set through Playwright. */
  taskViewport?: "hidden" | "page";
  /** True while the task's page is hidden and needs a layout viewport. */
  taskViewHidden: boolean;
  navigationVersion: number;
}

/** A closed tab, kept so Shift-Cmd-T can reopen it. */
interface ClosedTab {
  url: string;
  title: string;
}

/** Whether leaving this page asks in the unload dialog (E7). The user's own tab asks, and a user
 * close runs beforeunload so the question is reached at all; a page the task owns, a tab lent to a
 * task, or a close the model asked for never asks (ADR 0036). */
function asksBeforeUnload(tab: Tab): boolean {
  return !tab.releaseTask && !tab.borrowedForTask && !tab.taskCloseUnderway;
}

/** Whether a page's address may be sent as the Referer of its own icon request, the way a browser
 * sends it. An internal or blank document has no address to refer from. */
function isReferablePageUrl(url: string): boolean {
  const protocol = URL.parse(url)?.protocol;
  return protocol === "http:" || protocol === "https:" || protocol === "file:";
}

const MAX_CLOSED_TABS = 25;
/** Delayed second read of a tab's selection after a click (F1), in ms: long enough for the page's
 * own click handlers to have cleared a selection, short enough to feel like it vanished at once. */
const SELECTION_RECHECK_DELAY = 120;
/** Isolated world for inspecting a blank download popup's document. */
const DOWNLOAD_POPUP_WORLD = 1003;

/** Where the page views go: the area right of the tab rail, left of the sidebar, below the top bar. */
export type ContentBounds = () => Rectangle;

export interface TabManagerOptions {
  contentView: View;
  bounds: ContentBounds;
  /** Session partition for every tab. Without a `persist:` prefix it is in-memory only. */
  partition: string;
  /** Whether the shell may fetch this icon for the page. A task page's own network policy answers:
   * the icon request is the host's, so nothing else would apply the site's blocklist to it. */
  faviconAllowed?: (contents: WebContents, url: string) => boolean;
  /** Resolves the display name of a task group (a conversation, by session file) for the strips. */
  taskGroupName?: (conversation: string) => string | undefined;
  /** The search engine new searches go to (settings, matrix decision). */
  engine: () => SearchEngine;
  /** Called when a page finishes loading, so the shell can record browser history (D4/H1). */
  onVisit: (url: string, title: string) => void;
  /** Page right-click (E1): the shell builds the native menu from these fields. */
  onContextMenu: (tabId: string, payload: PageContextMenu) => void;
  /** Per-site zoom memory (E3). */
  zoomLevel: (host: string) => number;
  onZoomChange: (host: string, level: number) => void;
  /** ⌘F match counter for the active tab (E2). */
  onFindResult: (result: FindResult) => void;
  onReloadInternalPage: (page: InternalPage, tabId: string) => void;
  /** Where each tab's API traffic is logged (ADR 0008). */
  networkLog: NetworkLog;
  /** Where each tab's console messages are logged (ADR 0025). */
  consoleLog: ConsoleLog;
  /** Called when a tab's page is pressed or takes keyboard focus, so the shell can close what it shows over it. */
  onPageInteract: (pressedActivePage: boolean) => void;
  /** Returns true when closing the last tab needs a quit decision first. */
  beforeCloseLastTab: () => boolean;
  /** Closes the owning window after its final tab is gone, matching Chrome. */
  onEmpty: () => void;
  /** Chrome extension API tracking is restricted to the persistent main session by the shell. */
  onExtensionTabCreated?: (contents: WebContents) => void;
  onExtensionTabActivated?: (contents: WebContents) => void;
  /** chrome_url_overrides.newtab; null keeps PI 浏览器's built-in Agent new-tab surface. */
  newTabOverride?: () => string | null;
  /** Hands a `mailto:`, `tel:` or app link to the system; `ask` is set when a page asked, not the user. */
  openExternal: (url: string, ask: boolean) => void;
  /** Asks for the username and password a server requires, shown in the shell strip above the page views. */
  requestAuth: (webContentsId: number, server: string, realm: string, answer: (credentials: string[] | null) => void) => void;
  /** The page that asked is gone: its request is cancelled and its form closed. */
  cancelAuth: (webContentsId: number) => void;
  /** Forwards a shell-side block to the owning task's receipts (ADR 0036); no-op for plain user tabs. */
  taskHostEvent?: (webContentsId: number, event: { kind: "http-auth" | "permission" | "external-protocol"; state: "pending" | "resolved" | "blocked"; origin?: string; detail?: string }) => void;
  /** The link under the pointer in the active page ("" when none), for the status bubble. */
  onTargetUrl: (url: string) => void;
  /** The pointer moved over or left the active page, in page coordinates, for the status bubble's
   * avoidance of the pointer. */
  onPagePointer?: (tabId: string, event: { type: "move" | "leave"; x: number; y: number; modifiers?: Electron.MouseInputEvent["modifiers"] }) => void;
  /** The page area changed position or size (every tab was re-laid out). */
  onLayout?: () => void;
  /** Text selected in the active page (F1): empty selection clears the pending quote chip. */
  onSelection: (tabId: string, text: string, url: string) => void;
  onPageSelectionGesture?: (tabId: string) => void;
  onPageLoaded?: (tabId: string) => void;
  onPageModifier?: (tabId: string, input: Electron.Input) => void;
  onPageScroll?: () => void;
  /** The window title for the active tab, or null when the window has no tab. */
  onTitle: (title: string | null) => void;
  /** The active tab's main-frame navigation failed and the shell now draws the error page: the
   * keyboard belongs to that surface. */
  onNavigationError: () => void;
  onPageKey?: (event: Electron.Event, input: Electron.Input) => boolean;
  interceptPageInput?: {
    mouse(tabId: string, input: Electron.MouseInputEvent): boolean;
    key(tabId: string, input: Electron.Input): boolean;
  };
  /** A tab's main frame started navigating to a new document (not an in-page navigation): what the
   * page carried is gone; the shell resets per-page state (page translation). */
  onMainFrameNavigated?: (tabId: string) => void;
  /** A tab's main frame committed a new document: nothing of the outgoing one may survive, including
   * what a pending navigation left behind (a page-translation panel opened while it was pending). */
  onPageCommitted?: (tabId: string) => void;
  onMainFrameUrlChanged?: (tabId: string) => void;
  /** A tab's page was destroyed (closed): the shell drops its per-tab state and cancels its work. */
  onTabClosed?: (tabId: string) => void;
}

/** The webContents 'context-menu' fields the shell needs to build Chrome's page menu variants. */
export interface PageContextMenu extends PageMenuContext {
  raw: Electron.ContextMenuParams;
  /** Where the click landed, in the page's CSS pixels (Inspect, Copy Image). */
  x: number;
  y: number;
}

export class TabManager {
  private readonly tabs = new Map<string, Tab>();
  /** Tab order in the rail; pinned tabs always sit at the front of this array. */
  private order: string[] = [];
  private activeId: string | null = null;
  private seq = 0;
  private readonly listeners = new Set<() => void>();
  /** Hosts the user muted (Chrome's Mute Site is site-wide). */
  private readonly mutedSites = new Set<string>();
  private readonly closed: ClosedTab[] = [];
  /** True while `create` wires a tab that must open in the background; see `activate`. */
  private openingInBackground = false;
  /** Last reported selection text per tab, so repeat reports are skipped (F1). */
  private readonly lastSelections = new Map<string, string>();
  /** Pending delayed re-reads of a tab's selection (F1), one per tab at most. */
  private readonly selectionRechecks = new Map<string, NodeJS.Timeout>();
  /** Current find query on the active tab; equal text on the next call means "next match". */
  private findText = "";
  private readonly openingInternalPages = new Map<InternalPage, Promise<TabSummary>>();

  constructor(private readonly options: TabManagerOptions) {}

  async create(url: string, options?: { atIndex?: number; activate?: boolean; useNewTabOverride?: boolean; onRegistered?: (tabId: string) => void }): Promise<TabSummary> {
    const initialUrl = url === HOME_URL && options?.useNewTabOverride !== false ? this.options.newTabOverride?.() ?? url : url;
    const view = new WebContentsView({ webPreferences: { partition: this.options.partition } });
    this.openingInBackground = options?.activate === false;
    const tab = this.register(view, initialUrl, options?.atIndex ?? this.order.length, false);
    this.openingInBackground = false;
    // Right after the view is added to the window and before the load awaits: callers that keep
    // keyboard focus elsewhere hook the view's focus here rather than after the load settles.
    try {
      options?.onRegistered?.(tab.id);
    } catch (error) {
      console.error("[tabs] onRegistered callback failed", error);
    }
    await this.identify(tab);
    const loaded = this.loadUrl(tab, initialUrl);
    // Commit the internal URL before selecting it, so no blank tab is selected in between.
    if (internalPageForUrl(initialUrl)) await loaded;
    // A tab closed while its first page was loading is gone from the rail: selecting it would point
    // the rail at nothing, and its summary has no webContents to read.
    if (!tab.view.webContents) throw new Error("The tab was closed while it opened");
    if (options?.activate !== false) this.activate(tab.id);
    else this.notify();
    return this.summary(tab);
  }

  /** Task tabs join the normal rail without activating and share this window's partition. */
  async createTaskTab(url: string, prepare: (contents: WebContents) => Promise<() => void>): Promise<TabSummary> {
    const view = new WebContentsView({ webPreferences: { partition: this.options.partition, sandbox: true, backgroundThrottling: false } });
    this.openingInBackground = true;
    let tab: Tab;
    try {
      tab = this.register(view, HOME_URL, this.order.length, true);
      tab.taskRole = "scratch";
    } finally {
      this.openingInBackground = false;
    }
    const contents = view.webContents;
    tab.releaseTask = () => {};
    contents.on("will-frame-navigate", (event) => {
      if ((tab.releaseTask || tab.borrowedForTask) && !isTaskPageUrl(event.url)) {
        event.preventDefault();
        this.options.taskHostEvent?.(contents.id, { kind: "external-protocol", state: "blocked", detail: event.url });
      }
    });
    try {
      // Start the renderer on an inert document before issuing renderer-scoped debugger commands.
      await contents.loadURL("about:blank");
      const release = await prepare(contents);
      if (contents.isDestroyed()) {
        release();
        throw new Error("Task page closed during startup");
      }
      tab.releaseTask = release;
      contents.once("destroyed", release);
      await this.identify(tab);
      if (contents.isDestroyed() || !tab.view.webContents) throw new Error("Task page closed during startup");
      if (!tab.targetId) throw new Error("Could not identify the task page");
      this.applyVisibility();
      // The tab is task-operated from here (taskOperating): the strip flash starts with this summary.
      this.notify();
      if (url !== HOME_URL) void this.loadUrl(tab, url);
      return this.summary(tab);
    } catch (error) {
      if (!contents.isDestroyed()) contents.close();
      throw error;
    }
  }

  releaseTaskTab(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab?.releaseTask) return;
    if (tab.view.webContents && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.stop();
      tab.view.webContents.removeListener("destroyed", tab.releaseTask);
    }
    tab.releaseTask();
    tab.releaseTask = undefined;
    if (tab.view.webContents && !tab.view.webContents.isDestroyed()) this.applyVisibility();
    // The task letting the page go ends its strip flash (taskOperating).
    this.notify();
  }

  /** Lets a task decide which popups its pages may open (a borrowed page inherits the user's site
   * blocklist) and receive each popup its pages open, by tab id. `popupsInBackground` keeps the
   * popups of a page the user is not looking at out of the front. Cleared when the task lets the
   * page go, so the user's own popups are never routed to a task. */
  setPopupHooks(id: string, adopt: (popupTabId: string) => void, policy?: (details: Electron.HandlerDetails) => boolean, options?: { popupsInBackground?: boolean }): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.adoptTaskPopup = adopt;
    tab.taskPopupPolicy = policy;
    tab.taskPopupsInBackground = options?.popupsInBackground === true;
  }

  clearPopupHooks(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.adoptTaskPopup = undefined;
    tab.taskPopupPolicy = undefined;
    tab.taskPopupsInBackground = undefined;
  }

  /** Records a page-set viewport override (or clears it) for a task page. A hidden task view
   * keeps a non-zero layout viewport so Playwright actionability works without painting over the shell. */
  setTaskViewport(id: string, kind: "page" | undefined): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.taskViewport = kind;
    if (tab.taskViewHidden && kind === undefined) this.applyHiddenViewport(tab);
  }

  /** Ensures a hidden task view has its default viewport once the page debugger session exists. */
  syncTaskViewport(id: string): void {
    const tab = this.tabs.get(id);
    if (tab?.taskViewHidden && tab.taskViewport === undefined) this.applyHiddenViewport(tab);
  }

  /** Lends an ordinary tab without reloading or replacing its WebContents. `role` is the display
   * role the tab carries while lent: a borrowed user page shows as the user's, a task-owned popup
   * as scratch content. */
  borrowTaskTab(id: string, revoke: () => void, role: TaskPageRole = "user-original"): () => void {
    const tab = this.lendableTab(id);
    const previousRole = tab.taskRole;
    const release = this.lend(tab, revoke);
    tab.taskRole = role;
    tab.receiptTaskRole = false;
    this.applyVisibility();
    return () => {
      release();
      // The borrow mark is scoped to the task: once it lets go, the tab stops being a task page.
      // A role a receipt assigned while borrowed (a login handoff on this very page) stays visible.
      if (tab.taskRole === role) {
        if (!tab.receiptTaskRole) tab.taskRole = previousRole;
        tab.receiptTaskRole = false;
        // Same invariant as setTaskRole: only a result page keeps its retention record.
        if (tab.taskRole !== "result") tab.retainedResult = undefined;
      }
      this.notify();
    };
  }

  /** Takes back a result page an earlier turn of the same conversation kept. Its role and place in the
   * rail stay as they are; otherwise it is lent and released exactly like the original tab. */
  reuseResultTab(id: string, revoke: () => void): () => void {
    const tab = this.lendableTab(id);
    const release = this.lend(tab, revoke);
    this.applyVisibility();
    return release;
  }

  /** Records where a conversation's result page was left when its task ended. */
  retainResult(id: string, conversation: string | undefined): void {
    const tab = this.tabs.get(id);
    const contents = tab?.view.webContents;
    if (!tab || tab.taskRole !== "result" || !conversation || !contents || contents.isDestroyed()) return;
    tab.retainedResult = { conversation, url: contents.getURL(), navigationVersion: tab.navigationVersion };
  }

  /** Result pages this conversation kept and the user has neither navigated nor closed since. */
  retainedResults(conversation: string): Tab[] {
    // The navigation count catches a user who left the page and came back to the same address.
    return [...this.tabs.values()].filter((tab) => tab.retainedResult?.conversation === conversation && tab.view.webContents && !tab.view.webContents.isDestroyed() && tab.navigationVersion === tab.retainedResult.navigationVersion && tab.view.webContents.getURL() === tab.retainedResult.url);
  }

  /** Assigns the tab to a task group (its conversation's session file); the strips render one
   * chip per group. Claiming detaches (undefined) a leftover task tab from its old group. */
  setTaskGroup(id: string, groupId: string | undefined): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.taskGroupId === groupId) return;
    tab.taskGroupId = groupId;
    this.notify();
  }

  /** Opens (or focuses) a task group's home page: member cards, bookmark-all, new tab (B-034). */
  async openTaskGroupPage(conversationId: string): Promise<void> {
    const url = `${INTERNAL_PAGES["task-group"].url}/${encodeURIComponent(conversationId)}`;
    const segment = url.split("/").pop()?.toLowerCase();
    const existing = this.order.find((id) => {
      const tab = this.tabs.get(id);
      const contents = tab?.view.webContents;
      return tab && contents && !tab.navigationError && !tab.pendingUrl && internalPageForUrl(contents.getURL()) === "task-group" && contents.getURL().split("/").pop()?.toLowerCase() === segment;
    });
    const openerId = this.activeId;
    if (existing) {
      const tab = this.tabs.get(existing);
      if (tab && openerId && this.activeId !== existing) tab.openerId = openerId;
      this.activate(existing);
      return;
    }
    const { id } = await this.create(url, { activate: true });
    const tab = this.tabs.get(id);
    // Closing the group home returns to the tab that opened it, like Chrome's close rule.
    if (tab && openerId) tab.openerId = openerId;
  }

  /** Updates the display role without changing task ownership or closing the tab. */
  setTaskRole(id: string, role: TaskPageRole): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    // Mark before the equality early-return: a receipt role must survive the borrow even when it
    // equals the borrow's own role, so the original tab keeps its user-original badge.
    tab.receiptTaskRole = true;
    if (tab.taskRole === role) return;
    tab.taskRole = role;
    if (role !== "result") tab.retainedResult = undefined;
    this.notify();
  }

  private lendableTab(id: string): Tab {
    const tab = this.tabs.get(id);
    if (!tab || tab.releaseTask || tab.borrowedForTask || !tab.view.webContents || tab.view.webContents.isDestroyed()) throw new Error("The original tab is unavailable or in use by another task");
    return tab;
  }

  private lend(tab: Tab, revoke: () => void): () => void {
    const release = () => {
      tab.borrowedForTask = undefined;
      tab.revokeTaskBorrow = undefined;
      // A close the model asked for never covers the user's tab again once the task lets it go.
      tab.taskCloseUnderway = false;
      // A tab can be torn down while lent out (a popup closed mid-task releases after the close);
      // both the view and its webContents may already be gone, and touching them crashes the main
      // process with a blocking error dialog.
      if (tab.view.webContents && !tab.view.webContents.isDestroyed()) this.applyVisibility();
      this.notify();
    };
    tab.borrowedForTask = release;
    tab.revokeTaskBorrow = revoke;
    // The borrow mark is renderer-visible (taskOperating), so the strip names the agent in that
    // tab's hover tooltip from the moment the task takes it; the same summary change on release
    // ends the mark.
    this.notify();
    return release;
  }

  /** Browser commands reuse their page tab; typing an address still navigates normally. A caller
   * that mirrors a link opened in a new tab (the project dialog's 管理项目) passes `reuse: false`
   * and always gets a new foreground tab right after the tab it was opened from, like Tabbit's
   * `target="_blank"` link (live CDP 2026-12-30: the 我的项目 tab lands at opener index + 1). */
  async openInternalPage(page: InternalPage, options: { reuse?: boolean } = {}): Promise<string> {
    const reuse = options.reuse !== false;
    const opening = reuse ? this.openingInternalPages.get(page) : undefined;
    if (opening) return (await opening).id;
    const existing = reuse
      ? this.order.find((id) => {
        const tab = this.tabs.get(id);
        const contents = tab?.view.webContents;
        return tab && contents && !tab.navigationError && !tab.pendingUrl && internalPageForUrl(contents.getURL()) === page;
      })
      : undefined;
    if (existing) {
      const tab = this.tabs.get(existing);
      if (tab && this.activeId && this.activeId !== existing) tab.openerId = this.activeId;
      this.activate(existing);
      return existing;
    }
    const openerId = this.activeId;
    const openerIndex = reuse || !openerId ? -1 : this.order.indexOf(openerId);
    const creation = this.create(page === "quick-translate" ? translationSectionUrl("quick") : INTERNAL_PAGES[page].url, {
      activate: false,
      atIndex: openerIndex >= 0 ? openerIndex + 1 : undefined,
    });
    // Only a reusing caller shares the in-flight map. A `reuse: false` tab is always a new one, so it
    // must neither overwrite the entry a reusing caller is waiting on nor delete it on its way out.
    if (reuse) this.openingInternalPages.set(page, creation);
    try {
      const { id } = await creation;
      const tab = this.tabs.get(id);
      if (tab && openerId) tab.openerId = openerId;
      if (tab) this.activate(id);
      return id;
    } finally {
      if (this.openingInternalPages.get(page) === creation) this.openingInternalPages.delete(page);
    }
  }

  async navigateTranslation(id: string, section: TranslationSection): Promise<void> {
    const tab = this.tabs.get(id);
    const contents = tab?.view.webContents;
    if (!tab || !contents || id !== this.activeId) return;
    const page = internalPageForUrl(contents.getURL());
    if (page !== "translation" && page !== "quick-translate") return;
    const next = translationSectionUrl(section);
    if (translationSectionForUrl(contents.getURL())) await contents.executeJavaScript(`location.hash = ${JSON.stringify(next.split("#")[1])}`);
    else await contents.loadURL(next);
  }

  /** Wires a page view into the rail. The caller decides what loads in it: `create` loads a URL,
   * a page-opened popup is already loading when its view arrives, so its first requests are not recorded. */
  private register(view: WebContentsView, initialUrl: string, atIndex: number, fromPage: boolean): Tab {
    const id = `tab-${++this.seq}`;
    const page = internalPageForUrl(initialUrl);
    // Registration happens before activation, including for page-opened background tabs.
    view.setVisible(false);
    this.options.contentView.addChildView(view);
    view.setBounds(this.options.bounds());
    // Recording starts before the first load so that a page's startup requests are captured too.
    const log = this.options.networkLog.attach(view.webContents, id);
    log.start();
    const consoleLog = this.options.consoleLog.attach(view.webContents, id);
    consoleLog.start();
    const tab: Tab = { id, instanceId: randomUUID(), view, targetId: "", log, consoleLog, loading: true, pendingUrl: page === "task-group" ? initialUrl : page ? INTERNAL_PAGES[page].url : undefined, favicon: null, audible: false, pinned: false, fromPage, taskViewHidden: false, navigationVersion: 0 };
    // Mute Site applies to tabs opened later on the same site, not just the ones open now.
    if (this.mutedSites.has(hostOf(initialUrl))) view.webContents.setAudioMuted(true);
    this.tabs.set(id, tab);
    this.order.splice(atIndex, 0, id);
    // The id is read now: the webContents object is gone by the time the page is destroyed.
    const webContentsId = view.webContents.id;
    this.wirePageEvents(view, tab);
    this.wirePageInput(view, tab);
    this.wireTeardown(view, tab);
    this.wirePageDialogs(view, tab, webContentsId);
    this.wireTaskGuards(view, tab, webContentsId);
    this.options.onExtensionTabCreated?.(view.webContents);
    return tab;
  }

  /** What the page reports about itself: its title, icon, loading and navigation state, its
   * audio, the link under the pointer, and a load that failed. */
  private wirePageEvents(view: WebContentsView, tab: Tab): void {
    const id = tab.id;
    view.webContents.on("page-title-updated", () => {
      this.notify();
      this.onVisitIfLoaded(tab);
    });
    view.webContents.on("page-favicon-updated", (_e, icons: string[]) => {
      tab.favicon = icons[icons.length - 1] ?? tab.favicon;
      this.loadFavicon(tab);
      this.notify();
    });
    // Chrome's spinner runs from commit until load completes (verified on-device), not until "interactive".
    view.webContents.on("did-start-loading", () => {
      tab.loading = true;
      this.notify();
    });
    view.webContents.on("did-start-navigation", ({ url, isMainFrame, isSameDocument }) => {
      if (!isMainFrame) return;
      tab.navigationVersion++;
      if (isSameDocument) return;
      tab.pendingUrl = url;
      if (tab.openerId && tab.fromPage && isNewTabPage(view.webContents.getURL())) tab.popupUrl = url;
      // The shell can name a session before the initial blank document starts loading.
      if (tab.navigationVersion !== 1 || url !== HOME_URL) delete tab.titleOverride;
      this.notify();
      this.options.onMainFrameNavigated?.(id);
    });
    view.webContents.on("did-stop-loading", () => {
      tab.loading = false;
      // A stopped navigation (Esc) never commits, so the address bar returns to the current page.
      tab.pendingUrl = undefined;
      this.applyVisibility();
      this.onVisitIfLoaded(tab);
      // The icon store skips a fresh entry, so this only refetches one that aged out or was evicted.
      this.loadFavicon(tab);
      this.notify();
      this.options.onPageLoaded?.(tab.id);
    });
    view.webContents.on("did-navigate", () => {
      tab.pendingUrl = undefined;
      tab.popupUrl = undefined;
      tab.navigationError = undefined;
      this.applyStoredZoom(tab);
      this.applyVisibility();
      // A new document holds no old selection: the chip mirroring it goes with it (F1).
      this.clearSelectionReport(tab);
      this.options.onPageCommitted?.(tab.id);
      this.notify();
    });
    view.webContents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
      this.notify();
      if (isMainFrame) this.options.onMainFrameUrlChanged?.(tab.id);
    });
    view.webContents.on("audio-state-changed", ({ audible }) => {
      // Chromium reports the audio state while tearing a page down too, after its
      // WebContentsView has dropped the webContents and before "destroyed" removes the tab.
      if (!view.webContents) return;
      tab.audible = audible;
      this.notify();
    });
    // E1: hand the click context to the shell, which owns the native menu and the open-in-tab policy.
    // The link under the pointer, for the shell's status bubble; empty when there is none.
    view.webContents.on("update-target-url", (_e, url: string) => {
      if (this.activeId === id) this.options.onTargetUrl(url);
    });
    // E6: leave Chromium's failed navigation in place for Back, Forward and Reload.
    // Only the shell draws the error UI; no synthetic URL is added to navigation history.
    view.webContents.on("did-fail-load", (_e, code, description, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || !failedUrl) return;
      tab.pendingUrl = undefined;
      tab.navigationError = describeNavigationError(code, description, failedUrl);
      tab.favicon = null;
      this.applyVisibility();
      this.notify();
      if (this.activeId === tab.id) this.options.onNavigationError();
    });
  }

  /** What the reader does on the page: focus, the mouse (selection, pointer position, scrolling)
   * and the keys Chrome keeps out of its own menus. */
  private wirePageInput(view: WebContentsView, tab: Tab): void {
    const id = tab.id;
    view.webContents.on("focus", () => this.options.onPageInteract(false));
    view.webContents.on("before-mouse-event", (event, input: Electron.MouseInputEvent) => {
      if (this.options.interceptPageInput?.mouse(id, input)) { event.preventDefault(); return; }
      if (input.type === "mouseDown" || input.type === "contextMenu") this.options.onPageInteract(this.activeId === id);
      if (this.activeId === id && (input.type === "mouseMove" || input.type === "mouseLeave")) {
        this.options.onPagePointer?.(id, { type: input.type === "mouseMove" ? "move" : "leave", x: input.x, y: input.y, modifiers: input.modifiers });
      }
      if (input.type === "mouseWheel" && this.activeId === id) this.options.onPageScroll?.();
      // A finished drag in the page may have selected text: read it once, throttled per tab (F1).
      if (input.type === "mouseUp" && this.activeId === id) {
        if (input.button === "left") this.options.onPageSelectionGesture?.(id);
        void this.readSelection(tab);
        // Pages clear their selection in the click handler, after mouseUp: re-read once more
        // just after, so a chip mirroring a selection the page already dropped disappears too.
        this.scheduleSelectionRecheck(tab);
      }
    });
    // Chrome keeps Cmd+1..9 (macOS) / Ctrl+1..9 (Windows, Linux) out of its menus; key equivalents
    // are per-window, so we watch the page's keys here. Digit 1..8 selects by absolute position,
    // digit 9 selects the last tab, out-of-range presses do nothing.
    view.webContents.on("before-input-event", (event, input) => {
      if (this.options.interceptPageInput?.key(id, input)) { event.preventDefault(); return; }
      if (tab.id === this.activeId) this.options.onPageModifier?.(id, input);
      if (input.type !== "keyDown") return;
      if (tab.id === this.activeId && this.options.onPageKey?.(event, input)) return;
      // Esc stops a loading page, as in Chrome; once loaded the page keeps the key for its own dialogs.
      if (input.key === "Escape" && !input.meta && !input.control && !input.alt && !input.shift && tab.loading) {
        event.preventDefault();
        view.webContents.stop();
        return;
      }
      if (input.control && !input.meta && !input.alt && input.key === "Tab") {
        event.preventDefault();
        this.cycle(input.shift ? -1 : 1);
        return;
      }
      const isMac = process.platform === "darwin";
      const primary = isMac ? input.meta : input.control;
      const secondary = isMac ? input.control : input.meta;
      if (!primary || secondary || input.alt || input.shift) return;
      const digit = /^Digit([1-9])$/.exec(input.code);
      if (!digit || this.order.length === 0) return;
      event.preventDefault();
      const n = Number(digit[1]);
      if (n === 9) this.activateLast();
      else this.activateIndex(n - 1);
    });
  }

  /** A destroyed page view leaves the rail: its logs close, its closed-tab entry is kept, and the
   * tab beside it takes over when it was the active one. */
  private wireTeardown(view: WebContentsView, tab: Tab): void {
    const id = tab.id;
    view.webContents.on("destroyed", () => {
      tab.log.close();
      tab.consoleLog.close();
      if (tab.closeHistory) {
        this.closed.push(tab.closeHistory);
        if (this.closed.length > MAX_CLOSED_TABS) this.closed.shift();
      }
      this.lastSelections.delete(id);
      const recheck = this.selectionRechecks.get(id);
      if (recheck) {
        clearTimeout(recheck);
        this.selectionRechecks.delete(id);
      }
      const index = this.order.indexOf(id);
      this.tabs.delete(id);
      this.order = this.order.filter((tabId) => tabId !== id);
      if (this.activeId === id) this.activateReplacementOf(tab, index);
      this.notify();
      this.options.onTabClosed?.(id);
      if (this.order.length === 0) this.options.onEmpty();
    });
  }

  /** The dialogs and hand-offs a page asks for: its context menu, Find, the unload question, the
   * windows it opens, and HTTP authentication. */
  private wirePageDialogs(view: WebContentsView, tab: Tab, webContentsId: number): void {
    const id = tab.id;
    view.webContents.on("context-menu", (_e, params) => {
      this.options.onContextMenu(id, {
        raw: params,
        linkURL: params.linkURL,
        linkText: params.linkText,
        srcURL: params.srcURL,
        mediaType: params.mediaType,
        selectionText: params.selectionText,
        isEditable: params.isEditable,
        canUndo: params.editFlags.canUndo,
        canRedo: params.editFlags.canRedo,
        canCut: params.editFlags.canCut,
        canCopy: params.editFlags.canCopy,
        canPaste: params.editFlags.canPaste,
        x: params.x,
        y: params.y,
      });
    });
    view.webContents.on("found-in-page", (_e, result) => {
      this.options.onFindResult({ matches: result.matches, activeMatch: result.activeMatchOrdinal });
    });
    // E7: preventDefault on 'will-prevent-unload' means "allow leaving" - the reverse of the DOM event.
    // The dialog is blocking so the answer is known synchronously.
    view.webContents.on("will-prevent-unload", (event) => {
      // The model cannot answer a native dialog, which would block the main process and the task's
      // CDP bridge with it (ADR 0036). Claiming the tab hands its unload decision to the task.
      if (!asksBeforeUnload(tab)) {
        event.preventDefault();
        return;
      }
      const choice = dialog.showMessageBoxSync({
        type: "question",
        buttons: ["离开", "留在本页"],
        defaultId: 1,
        cancelId: 1,
        message: "离开此页面？",
        detail: "所做的更改可能不会被保存。",
      });
      if (choice === 0) event.preventDefault();
      // 留在本页: the tab stays, so this close earns no Reopen Closed Tab entry.
      else tab.closeHistory = undefined;
    });
    // Chrome gives what a page launches with window.open / target=_blank a tab beside the opener.
    // With no handler Electron would create an unmanaged BrowserWindow instead. A task page (one
    // the task created, borrowed from the user, or kept from an earlier turn) has its popups join
    // the task's scope instead of being denied, so the model can follow flows that leave the page.
    view.webContents.setWindowOpenHandler((details) => (tab.releaseTask || tab.borrowedForTask) ? this.openFromTaskPage(tab, details) : this.openFromPage(tab, details));
    // With no handler Chromium cancels HTTP authentication, so a Basic-auth site could not open.
    view.webContents.on("login", (event, _request, authInfo, callback) => {
      event.preventDefault();
      const server = authInfo.isProxy ? `代理服务器 ${authInfo.host}:${authInfo.port}` : `${authInfo.host}:${authInfo.port}`;
      this.options.requestAuth(webContentsId, server, authInfo.realm, (credentials) => callback(credentials?.[0], credentials?.[1]));
    });
    view.webContents.on("destroyed", () => this.options.cancelAuth(webContentsId));
  }

  /** What a claimed task page may not do: leave its task scope, open an external protocol, or
   * replace itself with an internal page. */
  private wireTaskGuards(view: WebContentsView, tab: Tab, webContentsId: number): void {
    const id = tab.id;
    // A mailto:, tel: or app link opens in its application (Chrome asks first when a page asked).
    // A file dropped on the page opens as a tab of its own instead of replacing the page, as in Chrome;
    // links between local files stay in the tab.
    // External-protocol navigations (mailto: and friends) surface here, not in will-navigate:
    // a claimed tab gets the same visible block as a task page (ADR 0036).
    view.webContents.on("will-frame-navigate", (event) => {
      if (tab.borrowedForTask && !isTaskPageUrl(event.url)) {
        event.preventDefault();
        this.options.taskHostEvent?.(view.webContents.id, { kind: "external-protocol", state: "blocked", detail: event.url });
      }
    });
    view.webContents.on("will-redirect", (event) => {
      if (internalPageForUrl(event.url) || ((tab.releaseTask || tab.borrowedForTask) && !isTaskPageUrl(event.url))) {
        event.preventDefault();
        if (!internalPageForUrl(event.url)) this.options.taskHostEvent?.(webContentsId, { kind: "external-protocol", state: "blocked", detail: event.url });
      }
    });
    view.webContents.on("will-navigate", (event, url) => {
      if ((tab.releaseTask || tab.borrowedForTask) && !isTaskPageUrl(url)) {
        event.preventDefault();
        this.options.taskHostEvent?.(webContentsId, { kind: "external-protocol", state: "blocked", detail: url });
      } else if (internalPageForUrl(url)) {
        event.preventDefault();
      } else if (externalProtocolOf(url)) {
        event.preventDefault();
        this.options.openExternal(url, true);
      } else if (url.startsWith("file:") && !view.webContents.getURL().startsWith("file:")) {
        event.preventDefault();
        void this.create(url, { atIndex: this.order.indexOf(id) + 1 });
      }
    });
  }

  /** Resolves the tab's CDP target id, then tells the agent process, which lists the tab from then on.
   * One debugger fits a page: the network log holds it while recording, and a page it could not attach
   * to is asked through a short session of its own. */
  private async identify(tab: Tab): Promise<void> {
    tab.targetId = tab.view.webContents.debugger.isAttached()
      ? await tab.log.targetId()
      : await targetIdOf(tab.view.webContents);
    this.notify();
  }

  /** A page opening a link or a popup: a tab right after the opener, in front unless the click asked
   * for a background tab. Chromium has already created the new page and started loading `details.url`
   * when `createWindow` runs, so the tab wraps that page instead of a fresh view; this keeps what
   * `deny` plus create(url) loses: window.opener, window.close() from the popup, and POST form targets.
   * Chrome opens Shift-click in a new window; it gets a foreground tab here like the other kinds. */
  private openFromPage(opener: Tab, details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse {
    if (internalPageForUrl(details.url)) return { action: "deny" };
    // window.open("mailto:…") has no page to show, so the application opens instead of a blank tab.
    if (externalProtocolOf(details.url)) {
      this.options.openExternal(details.url, true);
      return { action: "deny" };
    }
    if (details.disposition !== "foreground-tab" && details.disposition !== "background-tab" && details.disposition !== "new-window") {
      return { action: "deny" };
    }
    return {
      action: "allow",
      // A tab outlives the tab that opened it, as in Chrome; Electron would close it with its opener.
      outlivesOpener: true,
      createWindow: (options) => {
        // Electron passes the page Chromium created; its typings leave this field out.
        const guest = (options as { webContents: WebContents }).webContents;
        this.wrapPopup(opener, details.url, details.disposition, guest);
        // Electron checks that the window built here is the page it passed in.
        return guest;
      },
    };
  }

  /** A task page (one the task created, borrowed from the user, or kept from an earlier turn) opening
   * a link or a popup: the popup joins the task's scope automatically, so the model can follow flows
   * that leave the page — an OAuth popup, a print preview. The task's policy decides first (a page
   * borrowed from the user inherits the site blocklist); internal pages and external protocols behave
   * as always. Until the adoption completes the popup is an ordinary, untracked tab. */
  private openFromTaskPage(opener: Tab, details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse {
    if (internalPageForUrl(details.url)) return { action: "deny" };
    // window.open("mailto:…") from a task page: the model cannot answer the external-application
    // confirmation, so block it and say so in the task's receipts (ADR 0036).
    if (externalProtocolOf(details.url)) {
      this.options.taskHostEvent?.(opener.view.webContents.id, { kind: "external-protocol", state: "blocked", detail: details.url });
      return { action: "deny" };
    }
    if (details.disposition !== "foreground-tab" && details.disposition !== "background-tab" && details.disposition !== "new-window") {
      return { action: "deny" };
    }
    if (opener.taskPopupPolicy && !opener.taskPopupPolicy(details)) return { action: "deny" };
    return {
      action: "allow",
      outlivesOpener: true,
      createWindow: (options) => {
        // Electron passes the page Chromium created; its typings leave this field out.
        const guest = (options as { webContents: WebContents }).webContents;
        // A task-created page is hidden; its popups must not surface over the user's work. A popup
        // of the borrowed source page still activates, like a popup of any page the user is using;
        // a claimed tab and the popups it opens are not in front either, so theirs stay behind too.
        this.openingInBackground = !opener.borrowedForTask || opener.taskPopupsInBackground === true;
        try {
          this.wrapPopup(opener, details.url, details.disposition, guest, (popup) => opener.adoptTaskPopup?.(popup.id));
        } finally {
          this.openingInBackground = false;
        }
        // Electron checks that the window built here is the page it passed in.
        return guest;
      },
    };
  }

  /** Wraps the page Chromium created for a window.open into a rail tab beside its opener, and hands
   * it to `adopted` once its target id is known (a debugger roundtrip; a popup that closes before
   * that is already gone from the rail). */
  private wrapPopup(opener: Tab, url: string, disposition: Electron.HandlerDetails["disposition"], guest: WebContents, adopted?: (popup: Tab) => void): Tab {
    const view = new WebContentsView({ webContents: guest });
    const tab = this.register(view, url, this.order.indexOf(opener.id) + 1, true);
    tab.openerId = opener.id;
    tab.popupUrl = url;
    void this.identify(tab).then(() => adopted?.(tab)).catch(() => { /* The page closed before Chromium answered; it is already gone from the rail. */ });
    // An activation suppressed by `openingInBackground` (a task page's popup) still joins the rail.
    if (disposition === "background-tab" || this.openingInBackground) this.notify();
    else this.activate(tab.id);
    return tab;
  }

  activate(id: string | null): void {
    // The extension store selects each tab it has not seen and asks the shell to show it; a tab
    // opening in the background must stay behind.
    if (this.openingInBackground) return;
    // The link under the pointer belongs to the page that was in front when it was reported.
    if (id !== this.activeId) this.options.onTargetUrl("");
    const changed = this.activeId !== id;
    this.activeId = id;
    const active = this.activeTab();
    if (changed && active) {
      this.options.onExtensionTabActivated?.(active.view.webContents);
      // The chip mirrors the active tab's selection: switching re-reads it, so a selection made
      // before the switch still quotes, and an empty tab drops the stale chip (F1).
      void this.readSelection(active);
    }
    this.applyVisibility();
    this.notify();
  }

  /** Selects a tab by its position in the rail; out-of-range presses do nothing (Chrome behavior). */
  activateIndex(index: number): void {
    const id = this.order[index];
    if (id) this.activate(id);
  }

  activateLast(): void {
    this.activate(this.order[this.order.length - 1] ?? null);
  }

  /** Cmd-Option-Left/Right: the neighbouring tab, staying at either end as Chrome does. */
  selectNeighbour(delta: 1 | -1): void {
    const current = this.activeId ? this.order.indexOf(this.activeId) : -1;
    this.activateIndex(Math.max(0, Math.min(this.order.length - 1, current + delta)));
  }

  cycle(delta: 1 | -1): void {
    if (this.order.length === 0) return;
    const current = this.activeId ? this.order.indexOf(this.activeId) : -1;
    const next = (current + delta + this.order.length) % this.order.length;
    this.activate(this.order[next] ?? null);
  }

  /** Closes a tab the user chose to close (close button, Cmd-W, Close Other Tabs, an extension's
   * tabs.remove). The page answers its beforeunload first: 留在本页 keeps the tab and no history
   * entry; a page the task owns or a tab lent to a task closes directly. */
  close(id: string): void {
    const tab = this.tabs.get(id);
    // A repeat close (double click, second Cmd-W) can arrive while the page is tearing down.
    if (!tab?.view.webContents) return;
    if (this.order.length === 1 && this.options.beforeCloseLastTab()) return;
    const url = this.displayUrl(tab);
    if (url && url !== HOME_URL) tab.closeHistory = { url, title: tab.view.webContents.getTitle() };
    // Electron runs beforeunload only on request: without the option the page never gets to ask.
    tab.view.webContents.close(asksBeforeUnload(tab) ? { waitForBeforeUnload: true } : undefined);
  }

  /** Closes the active tab (menu Close Tab / Cmd-W when the renderer has no focused element). */
  closeActive(): void {
    if (this.activeId) this.close(this.activeId);
  }

  /** Closes the tab without keeping it for Reopen Closed Tab: the shell reopens it in another window. */
  detach(id: string): void {
    this.tabs.get(id)?.view.webContents?.close();
  }

  /** A popup used only to start a download has no document to keep in the strip. */
  dismissDownloadPopup(contentsId: number, urlChain: readonly string[]): void {
    const id = this.findByWebContentsId(contentsId);
    const tab = id ? this.tabs.get(id) : undefined;
    if (!tab?.popupUrl || !urlChain.includes(tab.popupUrl)) return;
    const contents = tab.view.webContents;
    const version = tab.navigationVersion;
    const canDismiss = () => !contents.isDestroyed() && tab.navigationVersion === version && tab.popupUrl !== undefined &&
      !tab.navigationError && !contents.isLoadingMainFrame() && isNewTabPage(contents.getURL()) && !contents.navigationHistory.canGoBack();
    const dismiss = async () => {
      if (!canDismiss()) return;
      // Some sites open about:blank first, then navigate it to the download. Keep a popup the
      // opener has populated, even if the document still has a blank URL.
      if (contents.getURL()) {
        const empty: unknown = await contents.executeJavaScriptInIsolatedWorld(DOWNLOAD_POPUP_WORLD, [{
          code: "!document.title && document.head?.childNodes.length === 0 && document.body?.childNodes.length === 0",
        }]).catch(() => false);
        if (empty !== true || !canDismiss()) return;
      }
      this.detach(tab.id);
    };
    // Let will-download return and the aborted navigation settle before closing its tab.
    setImmediate(() => {
      if (contents.isDestroyed()) return;
      if (contents.isLoadingMainFrame()) contents.once("did-stop-loading", () => void dismiss());
      else void dismiss();
    });
  }

  /** Closes a task-scope tab at the model's request (CDP Page.close / Target.closeTarget /
   * settleToOriginal, and the host's iframe-attach failure cleanup): the page's beforeunload never
   * asks whether to leave — the model cannot answer a native dialog, and the blocking message box
   * would stall the main process and the task's CDP bridge with it. The user's own closes keep the
   * question. */
  closeTaskPage(id: string): void {
    const tab = this.tabs.get(id);
    const contents = tab?.view.webContents;
    if (!tab || !contents || contents.isDestroyed()) return;
    // The renderer answers beforeunload asynchronously, so the flag cannot lift on close()'s stack;
    // it lifts when the page is gone, or when the task hands the tab back untouched (lend's
    // release). A page whose renderer never settles keeps the flag and the page alive together, so
    // at worst the user's close of that one page skips the question until then.
    tab.taskCloseUnderway = true;
    contents.once("destroyed", () => { tab.taskCloseUnderway = false; });
    this.detach(id);
  }

  /** Chrome's rule after a tab closes: the tab that opened it, if still open; else the tab that was
   * to its right, else the one to its left. */
  private activateReplacementOf(closed: Tab, index: number): void {
    const opener = closed.openerId ? this.order.indexOf(closed.openerId) : -1;
    this.activate(this.order[opener >= 0 ? opener : Math.min(index, this.order.length - 1)] ?? null);
  }

  indexOf(id: string): number {
    return this.order.indexOf(id);
  }

  count(): number {
    return this.order.length;
  }

  /** Whether the site's host is in the mute list (the context menu's checkbox state). */
  isSiteMuted(host: string): boolean {
    return this.mutedSites.has(host);
  }

  /** Closes every tab except the given one (Close Other Tabs). */
  closeOthers(id: string): void {
    for (const tabId of [...this.order]) {
      if (tabId !== id) this.close(tabId);
    }
  }

  /** Closes the tabs below the given one in the rail; disabled for the bottom tab. */
  closeTabsBelow(id: string): void {
    const index = this.order.indexOf(id);
    if (index < 0) return;
    for (const tabId of this.order.slice(index + 1)) this.close(tabId);
  }

  async reopenClosedTab(): Promise<TabSummary | null> {
    const last = this.closed.pop();
    if (!last) return null;
    return this.create(last.url);
  }

  async duplicate(id: string): Promise<void> {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const index = this.order.indexOf(id);
    await this.create(this.displayUrl(tab), { atIndex: index + 1 });
  }

  /** Moves a tab within the rail. */
  moveTab(id: string, toIndex: number): void {
    const from = this.order.indexOf(id);
    if (from < 0) return;
    const clamped = Math.max(0, Math.min(this.order.length - 1, toIndex));
    this.order.splice(from, 1);
    this.order.splice(clamped, 0, id);
    this.notify();
  }

  togglePin(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.pinned = !tab.pinned;
    const from = this.order.indexOf(id);
    // Pinned tabs sit at the front as a block; unpinning drops the tab right after that block.
    this.order.splice(from, 1);
    const pinnedCount = this.order.filter((tabId) => this.tabs.get(tabId)?.pinned).length;
    this.order.splice(tab.pinned ? 0 : pinnedCount, 0, id);
    this.notify();
  }

  toggleMuteSite(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const host = hostOf(this.displayUrl(tab));
    if (this.mutedSites.has(host)) this.mutedSites.delete(host);
    else this.mutedSites.add(host);
    for (const other of this.tabs.values()) {
      const contents = other.view.webContents;
      if (hostOf(this.displayUrl(other)) === host && contents) contents.setAudioMuted(this.mutedSites.has(host));
    }
    this.notify();
  }

  private activeTab(): Tab | undefined {
    return (this.activeId && this.tabs.get(this.activeId)) || undefined;
  }

  /** The active tab's current navigation error; the 仍要访问 grant IPC validates against it (ADR 0036). */
  activeNavigationError(): NavigationError | undefined {
    return this.activeTab()?.navigationError;
  }

  /** Reads the page's selection after a mouse-up in the active tab and reports it (F1). Same text
   * as the last report is skipped; a cleared selection reports "" so the panel can drop its chip.
   * Pages that refuse the script (devtools, chrome-extension) simply report nothing. */
  private async readSelection(tab: Tab): Promise<void> {
    if (tab !== this.activeTab()) return;
    let text = "";
    try {
      const selection = await tab.view.webContents.executeJavaScript("window.getSelection().toString()", true);
      text = typeof selection === "string" ? selection.trim() : "";
    } catch {
      return;
    }
    if (tab !== this.activeTab() || tab.id !== this.activeId) return;
    if (text === (this.lastSelections.get(tab.id) ?? "")) return;
    this.lastSelections.set(tab.id, text);
    this.options.onSelection(tab.id, text.slice(0, 4000), this.displayUrl(tab));
  }

  /** Second selection read shortly after the click, catching selections cleared by the page's
   * own click handlers (zhihu's copy bar and friends do it after mouseup). One timer per tab. */
  private scheduleSelectionRecheck(tab: Tab): void {
    const prior = this.selectionRechecks.get(tab.id);
    if (prior) clearTimeout(prior);
    this.selectionRechecks.set(tab.id, setTimeout(() => {
      this.selectionRechecks.delete(tab.id);
      void this.readSelection(tab);
    }, SELECTION_RECHECK_DELAY));
  }

  /** Drops a tab's selection state: reports it cleared and forgets the last text. */
  private clearSelectionReport(tab: Tab): void {
    this.lastSelections.delete(tab.id);
    const recheck = this.selectionRechecks.get(tab.id);
    if (recheck) {
      clearTimeout(recheck);
      this.selectionRechecks.delete(tab.id);
    }
    this.options.onSelection(tab.id, "", this.displayUrl(tab));
  }

  /** Navigation actions on the active tab. */
  navigate(input: string): void {
    const { url } = resolveInput(input, this.options.engine());
    this.navigateUrl(url);
  }
  /** Navigates the active tab to an already-resolved URL (search fallback, paste-and-go). */
  navigateUrl(url: string): void {
    const tab = this.activeTab();
    if (tab) void this.loadUrl(tab, url);
  }
  private loadUrl(tab: Tab, url: string): Promise<void> | undefined {
    tab.revokeTaskBorrow?.();
    // An address such as mailto:someone@example.com has no page to load; the system opens it, as in Chrome.
    if (externalProtocolOf(url)) {
      this.options.openExternal(url, false);
      return;
    }
    if (tab.releaseTask && !isTaskPageUrl(url)) return Promise.resolve();
    const page = internalPageForUrl(url);
    // The task group home's path segment carries the conversation id; keep it intact, unlike the
    // canonical (id-less) form of the other internal pages (B-034).
    const target = page && page !== "task-group" && !translationSectionForUrl(url) ? INTERNAL_PAGES[page].url : url;
    const contents = tab.view.webContents;
    // The tab can be closed while its first page is still loading (create awaits it); there is no page left to navigate.
    if (!contents) return;
    return contents.loadURL(target).catch(() => { /* Navigation errors are handled by did-fail-load. */ });
  }

  /** Trackpad swipe between pages: fingers moving right go back, left go forward, as in Chrome. */
  swipe(direction: string): void {
    const tab = this.activeTab();
    const history = tab?.view.webContents?.navigationHistory;
    if (direction === "right" || direction === "left") tab?.revokeTaskBorrow?.();
    if (direction === "right") history?.goBack();
    else if (direction === "left") history?.goForward();
  }
  back(): void { this.swipe("right"); }
  forward(): void { this.swipe("left"); }
  reload(): void {
    if (this.activeId) this.reloadTab(this.activeId);
  }
  /** Reloads one specific tab (the context menu can act on a background tab). */
  reloadTab(id: string, hard = false): void {
    const tab = this.tabs.get(id);
    const contents = tab?.view.webContents;
    if (!tab || !contents) return;
    tab.revokeTaskBorrow?.();
    const page = internalPageForUrl(contents.getURL());
    // The group home is a plain document, unlike the shell-state pages whose reload is a signal.
    if (page === "task-group") contents.reload();
    else if (page && !tab.navigationError && !tab.pendingUrl) this.options.onReloadInternalPage(page, id);
    else if (hard) contents.reloadIgnoringCache();
    else contents.reload();
  }
  hardReload(): void {
    if (this.activeId) this.reloadTab(this.activeId, true);
  }
  stopLoading(): void {
    this.activeTab()?.view.webContents?.stop();
  }
  /** Zoom on the active tab; the shell persists per-site levels (E3). */
  zoomIn(): void {
    this.zoomBy(0.5);
  }
  zoomOut(): void {
    this.zoomBy(-0.5);
  }
  zoomReset(): void {
    const contents = this.activeTab()?.view.webContents;
    if (!contents) return;
    contents.setZoomLevel(0);
    this.options.onZoomChange(hostOf(contents.getURL()), 0);
    this.notify();
  }
  private zoomBy(delta: number): void {
    const active = this.activeTab()?.view.webContents;
    if (!active) return;
    active.setZoomLevel(active.getZoomLevel() + delta);
    this.options.onZoomChange(hostOf(active.getURL()), active.getZoomLevel());
    this.notify();
  }

  private applyStoredZoom(tab: Tab): void {
    const contents = tab.view.webContents;
    if (!contents) return;
    const host = hostOf(contents.getURL());
    if (!host) return;
    contents.setZoomLevel(this.options.zoomLevel(host));
  }

  /** E2: find in page. Same text again means "next match"; new text starts a fresh search. */
  find(text: string, forward: boolean): void {
    const wc = this.activeTab()?.view.webContents;
    if (!wc) return;
    if (!text) {
      wc.stopFindInPage("clearSelection");
      this.findText = "";
      return;
    }
    wc.findInPage(text, { forward, findNext: text === this.findText });
    this.findText = text;
  }

  stopFind(): void {
    this.activeTab()?.view.webContents?.stopFindInPage("clearSelection");
    this.findText = "";
  }

  /** E9: Cmd-P opens the system print panel for the active page. */
  print(): void {
    this.activeTab()?.view.webContents?.print({});
  }

  /** Looks a tab up by its webContents id (permission prompts arrive per webContents). A tab whose
   * page is already destroyed has no webContents to compare: the extension host's tabs.onUpdated
   * runs for a live page while a closing one is still in the map, so such a tab is skipped. */
  findByWebContentsId(id: number): string | undefined {
    for (const [tabId, tab] of this.tabs) {
      const contents = tab.view.webContents;
      if (!contents) {
        console.warn(`[tabs] tab ${tabId} has no webContents (releaseTask=${Boolean(tab.releaseTask)} borrowed=${Boolean(tab.borrowedForTask)} taskClose=${Boolean(tab.taskCloseUnderway)} error=${Boolean(tab.navigationError)})`);
        continue;
      }
      if (contents.id === id) return tabId;
    }
    return undefined;
  }
  /** Opens the page's own devtools (Chrome's Alt-Cmd-I), detached so it never covers the page. */
  activeDevTools(): void {
    this.activeTab()?.view.webContents?.openDevTools({ mode: "detach" });
  }

  /** Normal / Hard / Empty Cache and Hard Reload (D6). The cache clear is session-wide: Electron
   * has no per-origin cache clear, so this is heavier than Chrome's site-scoped variant. */
  emptyCacheHardReload(): void {
    const active = this.activeTab();
    const contents = active?.view.webContents;
    if (!active || !contents) return;
    if (internalPageForUrl(this.displayUrl(active))) {
      this.reloadTab(active.id);
      return;
    }
    void contents.session.clearCache().then(() => this.reloadTab(active.id, true));
  }

  /** Tabs as the agent process sees them (with CDP target ids). */
  listForAgent(): TabInfo[] {
    // Extension documents can call privileged chrome.* APIs. They are browser UI, never Agent
    // targets. Internal pages belong to the browser shell, not the Agent either.
    return this.order.filter((id) => {
      const tab = this.tabs.get(id)!;
      const contents = tab.view.webContents;
      if (!contents || tab.targetId === "") return false;
      return [this.displayUrl(tab), contents.getURL()]
        .every((url) => !internalPageForUrl(url) && URL.parse(url)?.protocol !== "chrome-extension:");
    }).map((id) => {
      const tab = this.tabs.get(id)!;
      return { id, targetId: tab.targetId, url: this.displayUrl(tab), title: this.summary(tab).title };
    });
  }

  activeTabId(): string | null {
    return this.activeId;
  }

  /** Why a task cannot claim this tab, or undefined when it can. */
  taskClaimBlock(id: string, blockedSites: readonly string[]): string | undefined {
    const tab = this.tabs.get(id);
    if (!tab) return "No tab has this id; call tabList() again";
    if (tab.releaseTask || tab.borrowedForTask) return "The tab is in use by another task";
    if (!tab.targetId || !tab.view.webContents || tab.view.webContents.isDestroyed()) return "The tab is not ready";
    const url = tab.view.webContents.getURL();
    if (internalPageForUrl(url) || URL.parse(url)?.protocol === "chrome-extension:") return "Browser pages cannot be claimed";
    if (!/^https?:\/\//i.test(url)) return "Only regular web pages can be claimed";
    const blocked = blockedTaskHost(url, blockedSites);
    return blocked ? `${blocked} is on the user's site blocklist` : undefined;
  }

  /** Tabs in rail order, for the renderer. A tab whose page is already destroyed is left out: it is
   * on its way out of the rail, and its summary would read a webContents that no longer exists. */
  list(): TabSummary[] {
    return this.order.flatMap((id) => {
      const tab = this.tabs.get(id);
      return tab?.view.webContents ? [this.summary(tab)] : [];
    });
  }

  tab(id: string): Tab | undefined {
    return this.tabs.get(id);
  }

  /** Re-lays out every page view; call on window resize. */
  layout(): void {
    const bounds = this.options.bounds();
    for (const tab of this.tabs.values()) {
      tab.view.setBounds(bounds);
      if (tab.taskViewport === "hidden") this.applyHiddenViewport(tab);
    }
    this.options.onLayout?.();
  }

  /** True when the tab's native view owns the page area. Only that view may receive keyboard focus. */
  pageViewPaints(id: string): boolean {
    const tab = this.tabs.get(id);
    if (!tab || this.activeId !== id || tab.navigationError) return false;
    const url = tab.view.webContents?.getURL();
    return url !== undefined && !internalPageForUrl(url) && (tab.fromPage || !isNewTabPage(url));
  }

  /** Names the tab that hosts the conversation, including while its blank document is loading.
   * The displayed URL follows pending navigation, so a tab leaving for a web page cannot take it. */
  setSessionTitle(id: string, title: string | null): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.fromPage || !isNewTabPage(this.displayUrl(tab))) return;
    const override = sessionTitleOverride(title);
    if (tab.titleOverride === override) return;
    tab.titleOverride = override;
    this.notify();
  }

  /** Internal pages and the new-tab page are drawn by the shell; their native views stay hidden.
   * A page-opened popup on about:blank is content the opener wrote, not the new-tab page.
   * Only the active tab may paint. A background task keeps its layout viewport via CDP, since a
   * visible view could show through an uncommitted popup or over a shell-drawn surface. */
  private applyVisibility(): void {
    for (const [tabId, tab] of this.tabs) {
      const visible = this.pageViewPaints(tabId);
      const taskControlled = Boolean(tab.releaseTask || tab.borrowedForTask);
      tab.view.setVisible(visible);
      if (taskControlled && !visible) {
        tab.taskViewHidden = true;
        if (tab.taskViewport === undefined) this.applyHiddenViewport(tab);
        continue;
      }
      tab.taskViewHidden = false;
      if (!taskControlled) {
        if (tab.taskViewport !== undefined) {
          tab.taskViewport = undefined;
          this.clearTaskViewport(tab);
        }
      } else if (tab.taskViewport === "hidden") {
        tab.taskViewport = undefined;
        this.clearTaskViewport(tab);
      }
    }
  }

  /** Gives a non-paintable task view the window's page-area size without resizing its native view. */
  private applyHiddenViewport(tab: Tab): void {
    const bounds = tab.view.getBounds();
    const width = Math.round(bounds.width);
    const height = Math.round(bounds.height);
    const contents = tab.view.webContents;
    if (width <= 0 || height <= 0 || !contents || contents.isDestroyed() || !contents.debugger.isAttached()) return;
    const params = taskPageCommand("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      screenWidth: width,
      screenHeight: height,
      deviceScaleFactor: 1,
      mobile: false,
      screenOrientation: { angle: 0, type: "landscapePrimary" },
    });
    tab.taskViewport = "hidden";
    void contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", params).catch(() => {
      if (this.tabs.get(tab.id) === tab && tab.taskViewport === "hidden") tab.taskViewport = undefined;
    });
  }

  private clearTaskViewport(tab: Tab): void {
    const contents = tab.view.webContents;
    if (!contents || contents.isDestroyed() || !contents.debugger.isAttached()) return;
    void contents.debugger.sendCommand("Emulation.clearDeviceMetricsOverride").catch(() => {});
  }

  private onVisitIfLoaded(tab: Tab): void {
    const { webContents } = tab.view;
    if (!webContents) return;
    if (tab.navigationError || webContents.isLoading() || internalPageForUrl(webContents.getURL())) return;
    this.options.onVisit(webContents.getURL(), webContents.getTitle());
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Re-pushes the summaries after something outside the tabs changed what they show (the colour scheme). */
  refresh(): void {
    this.notify();
  }

  urlForTab(id: string): string {
    const tab = this.tabs.get(id);
    return tab ? this.displayUrl(tab) : "";
  }

  private displayUrl(tab: Tab): string {
    return tab.navigationError?.url ?? tab.pendingUrl ?? tab.view.webContents?.getURL() ?? "";
  }

  /** The icon address the shell can render: a page's own data: icon as it is, otherwise the address
   * the icon store serves the cached bytes from, and null while there are none — the shell then
   * shows its page glyph instead of a broken image. */
  private shellFavicon(tab: Tab): string | null {
    const announced = tab.favicon;
    if (!announced) return null;
    if (announced.startsWith("data:")) return announced;
    return favicons.renderUrl(this.options.partition, announced);
  }

  /** Fetches the page's icon with this window's session, so a site that only serves it to a
   * signed-in browser answers; the shell is told once the bytes are there. */
  private loadFavicon(tab: Tab): void {
    const url = tab.favicon;
    const contents = tab.view.webContents;
    if (!url || url.startsWith("data:") || contents.isDestroyed()) return;
    if (this.options.faviconAllowed && !this.options.faviconAllowed(contents, url)) return;
    const before = favicons.renderUrl(this.options.partition, url);
    const page = contents.getURL();
    void favicons.resolve({
      session: session.fromPartition(this.options.partition),
      scope: this.options.partition,
      url,
      ...(isReferablePageUrl(page) ? { referer: page } : {}),
    }).then((address) => {
      if (address && address !== before) this.notify();
    });
  }

  private summary(tab: Tab): TabSummary {
    const { webContents } = tab.view;
    const history = webContents.navigationHistory;
    const url = this.displayUrl(tab);
    const page = tab.navigationError ? undefined : internalPageForUrl(webContents.getURL());
    const internal = page ? INTERNAL_PAGES[page] : undefined;
    const host = hostOf(url);
    // The task group home's path segment is the conversation id: the tab title is the group's
    // name, and the summary keeps the full URL so the renderer can read the id back out.
    // A malformed id segment (e.g. a stray `%`) must not reject the whole snapshot, so the decode is
    // fail-soft: an undecodable id simply leaves the group name to fall back below.
    const taskGroupId = page === "task-group" ? safeDecodeURIComponent(url.split("/").pop() ?? "") ?? undefined : undefined;
    const internalTitle = page === "task-group" && taskGroupId ? this.options.taskGroupName?.(taskGroupId) ?? INTERNAL_PAGES["task-group"].title :
      page === "translation" ? t(INTERNAL_PAGES.translation.title, "Translation options") :
      page === "quick-translate" ? t(INTERNAL_PAGES["quick-translate"].title, "Quick translate") : internal?.title;
    // The in-shell new-tab surface uses the same URL as the renderer, even before commit.
    const newTab = !tab.fromPage && isNewTabPage(url);
    const newTabTitle = newTab ? tab.titleOverride ?? "新标签页" : undefined;
    return {
      id: tab.id,
      webContentsId: webContents.id,
      // Canonicalize the committed internal URL (Chromium appends a slash), except the task group
      // home, whose id segment is load-bearing.
      url: internal && !tab.pendingUrl && page !== "task-group" && !translationSectionForUrl(url) ? internal.url : url,
      ...(page ? { internalPage: page } : {}),
      title: newTabTitle ?? internalTitle ?? (tab.navigationError ? hostOf(tab.navigationError.url) || "无法访问此网站" : webContents.getTitle()),
      active: tab.id === this.activeId,
      canGoBack: history.canGoBack(),
      canGoForward: history.canGoForward(),
      loading: tab.loading,
      navigationError: tab.navigationError,
      favicon: page === "task-group" ? taskGroupFavicon() : page ? INTERNAL_FAVICONS[page] : newTab ? newTabFavicon() : this.shellFavicon(tab),
      audible: tab.audible,
      muted: this.mutedSites.has(host),
      pinned: tab.pinned,
      ...(tab.taskRole ? { taskRole: tab.taskRole } : {}),
      // Tabbit names a task's strip group 任务：<conversation title>; keep that form verbatim.
      ...(tab.taskGroupId ? { taskGroup: { id: tab.taskGroupId, name: this.options.taskGroupName?.(tab.taskGroupId) ?? "任务" } } : {}),
      ...(tab.releaseTask || tab.borrowedForTask ? { taskOperating: true } : {}),
      fromPage: tab.fromPage,
      zoomPercent: Math.round(Math.pow(1.2, webContents.getZoomLevel()) * 100),
    };
  }

  /** The window title for the active tab, as Chrome shows it: the page title, else its address. */
  activeTitle(): string | null {
    const tab = this.activeTab();
    // The active tab can be mid-teardown (its page is gone, the TabManager "destroyed"
    // listener has not run yet): there is no summary to read without a webContents.
    if (!tab?.view.webContents) return null;
    const { title, url } = this.summary(tab);
    return title || url || "新标签页";
  }

  private notify(): void {
    this.options.onTitle(this.activeTitle());
    for (const listener of this.listeners) listener();
  }
}

const SETTINGS_FAVICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#707984" stroke-width="2" stroke-linejoin="round"><path d="m9 3-.7 2.4-2 .9L4 5.8l-2 3.4 1.7 1.8v2L2 14.8l2 3.4 2.3-.5 2 .9L9 21h6l.7-2.4 2-.9 2.3.5 2-3.4-1.7-1.8v-2L22 9.2l-2-3.4-2.3.5-2-.9L15 3Z"/><circle cx="12" cy="12" r="3"/></svg>')}`;

const TRANSLATION_FAVICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#707984" stroke-width="1.8" stroke-linecap="round"><path d="M3 6h10M8 3v3m3 0c-1 5-4 8-8 10m2-7c1 3 3 5 5 6m3 6 4.5-10 4.5 10m-7-3h5"/></svg>')}`;

const INTERNAL_FAVICONS: Record<Exclude<InternalPage, "task-group">, string> = {
  settings: SETTINGS_FAVICON,
  translation: TRANSLATION_FAVICON,
  "quick-translate": TRANSLATION_FAVICON,
  "scheduled-tasks": `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#707984" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>')}`,
  downloads: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#707984" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/></svg>')}`,
  history: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#707984" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>')}`,
  extensions: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#707984" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4.5a2 2 0 0 1 4 0V6h3.5A1.5 1.5 0 0 1 18 7.5V11h-1.5a2 2 0 0 0 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9V4.5Z"/></svg>')}`,
  projects: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#707984" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>')}`,
};

/** The task group home's icon: a plain dot in the theme's accent, the same colour as the task tab's
 * dot. The main process cannot read a CSS variable, so the two `--accent-ink` values of app.css are
 * named here and picked by the effective colour scheme. */
function taskGroupFavicon(): string {
  const fill = nativeTheme.shouldUseDarkColors ? "#60a5fa" : "#1d4ed8";
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="${fill}"/></svg>`)}`;
}

/** The default tab's icon: the brand symbol without a plate, cropped to its ink so it fills the
 * 16px favicon slot (the asset ships with transparent padding around the mark). Built on first use,
 * so the image work happens after the app is ready. */
let newTabIcon: string | undefined;
function newTabFavicon(): string {
  return (newTabIcon ??= brandSymbolFavicon(productLogo));
}

/** The brand symbol as a favicon: the tightest square around its ink, plus a hair of margin so the
 * slot's rounded corners do not clip it, rendered at twice the slot size so it stays sharp on HiDPI
 * screens. An asset with no ink, or one whose square would leave the canvas, is used as it is. */
function brandSymbolFavicon(asset: string): string {
  const image = nativeImage.createFromDataURL(asset);
  const { width, height } = image.getSize();
  const bitmap = image.toBitmap();
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((bitmap[(y * width + x) * 4 + 3] ?? 0) < 8) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return asset;
  const side = Math.round(Math.max(right - left + 1, bottom - top + 1) * 1.12);
  const x = Math.round((left + right + 1) / 2 - side / 2);
  const y = Math.round((top + bottom + 1) / 2 - side / 2);
  if (x < 0 || y < 0 || x + side > width || y + side > height) return asset;
  return image.crop({ x, y, width: side, height: side }).resize({ width: 32, height: 32, quality: "best" }).toDataURL();
}

/** The new tab opens on the in-shell Agent page (matrix N1), drawn by the renderer. */
export const HOME_URL = "about:blank";

/** The new-tab page: the renderer draws the Agent composer over the hidden page view (matrix N1). */
function isNewTabPage(url: string): boolean {
  return url === "" || url === "about:blank";
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// Identity for a page the network log could not attach to: a short-lived debugger session yields the
// CDP target id of its webContents.
async function targetIdOf(webContents: WebContents): Promise<string> {
  const dbg = webContents.debugger;
  dbg.attach("1.3");
  try {
    const { targetInfo } = await dbg.sendCommand("Target.getTargetInfo");
    return targetInfo.targetId;
  } finally {
    dbg.detach();
  }
}
