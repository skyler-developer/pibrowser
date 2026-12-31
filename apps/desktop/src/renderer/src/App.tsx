import { t } from "./ui-text";
import { IS_MAC, MOD_KEY } from "./platform";
import { useCallback, useEffect, useRef, useState } from "react";
import { clampPanelWidth, INTERNAL_PAGES, LAYOUT, maxPanelWidth, type InternalPage } from "../../shared/ipc";
import { safeDecodeURIComponent } from "../../shared/address";
import { blockedTaskHost } from "../../shared/blocked-host";
import { useSyncExternalStore, type CSSProperties } from "react";
import { conversations } from "./conversations";
import productLogo from "./assets/product-logo.png";
import type { BookmarkEntry, LayoutState, ModelSelectionUpdate, TabLayout, TabSummary } from "../../shared/ipc";
import { AddressBar } from "./AddressBar";
import { AgentPanel, type AgentPanelHandle } from "./AgentPanel";
import { PanelIcon } from "./PanelIcon";
import type { ModelSelectionView } from "./ModelSwitcher";
import { BookmarksBar } from "./BookmarksBar";
import { TrafficLights } from "./TrafficLights";
import { AuthPrompt } from "./AuthPrompt";
import { DownloadFeedbackButton, DownloadsPage, useActiveDownloadCount } from "./Downloads";
import { FindBar } from "./FindBar";
import { HistoryDrawer } from "./HistoryDrawer";
import { HistoryPage } from "./HistoryPage";
import { ExtensionsPage } from "./ChromeExtensions";
import { ImportPrompt } from "./ImportPrompt";
import { PermissionPrompt } from "./PermissionPrompt";
import type { SettingsSectionRequest } from "./SettingsPage";
import { SettingsPage } from "./SettingsPage";
import { TaskGroupPage } from "./TaskGroupPage";
import { ProjectTrustDialog } from "./ProjectTrustDialog";
import { TooltipLayer } from "./TooltipLayer";
import { createProductUiRegistry, ProductUiSlot, type PageContextActionContribution, type WorkbenchPageContribution, type WorkspacePageContribution, type StandalonePageContribution } from "./product-plugin-host/ProductUi";
import type { ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { bindProductTabs } from "./product-plugin-host/tabs";

/** Popovers the shell draws itself; the page views stay visible underneath. Pages that replace the
 * page area are internal-page tabs instead. */
type Overlay = "none" | "taskHistory";
/** Shell-drawn pages with a search field of their own: ⌘F and the menu's Find focus it instead of
 * opening the find bar. */
const INTERNAL_PAGE_SEARCH: Partial<Record<InternalPage, string>> = {
  settings: ".settings-search-field input",
  downloads: ".downloads-search input",
  history: ".visits-search input",
};
/** Each internal page's tab: the active one, else the tracked one while it still shows that page. */
function retainedInternalTabIds(next: TabSummary[], current: Partial<Record<InternalPage, string>>): Partial<Record<InternalPage, string>> {
  const result: Partial<Record<InternalPage, string>> = {};
  for (const page of Object.keys(INTERNAL_PAGES) as InternalPage[]) {
    const id = next.find((tab) => tab.active && tab.internalPage === page)?.id
      ?? next.find((tab) => tab.id === current[page] && tab.internalPage === page)?.id;
    if (id) result[page] = id;
  }
  return result;
}
const PANEL_RESIZER_WIDTH = 9;
const HISTORY_EXIT_MS = 160;
function ToolbarIcon({ kind }: { kind: "chat" | "close" | "menu" }) {
  return (
    <svg className="toolbar-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {kind === "chat" ? <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M15 4v16M7 9l3 3-3 3" /></> : null}
      {kind === "close" ? <path d="m6 6 12 12M18 6 6 18" /> : null}
      {kind === "menu" ? <path d="M12 5h.01M12 12h.01M12 19h.01" strokeWidth="3" /> : null}
    </svg>
  );
}

// The shell's UI: a left vertical tab rail, a top bar (address bar), and a right sidebar (agent panel).
// Page views are native WebContentsViews laid out by the main process in the remaining area;
// every width/height here must match LAYOUT and the main process's contentBounds math.
export function App({ productPlugins, workbenchPages, pageContextActions }: { productPlugins: readonly ProductUiPlugin[]; workbenchPages: readonly WorkbenchPageContribution[]; pageContextActions: readonly PageContextActionContribution[] }) {
  const workspacePages = workbenchPages.filter((entry): entry is WorkspacePageContribution => entry.workspaceNavigation !== false);
  const projectsDestination = workspacePages.find(({ page }) => page === "projects");
  const standalonePages = workbenchPages.filter((entry): entry is StandalonePageContribution => entry.workspaceNavigation === false);
  const [enabledProductPlugins, setEnabledProductPlugins] = useState<ReadonlySet<string>>(() => new Set());
  const productUi = createProductUiRegistry(productPlugins, enabledProductPlugins);
  const toggleProductPlugin = (plugin: ProductUiPlugin) => {
    setEnabledProductPlugins((current) => {
      const next = new Set(current);
      if (next.delete(plugin.id)) return next;
      const regions = new Set(plugin.ui.map(({ region }) => region));
      for (const other of productPlugins) {
        if (other.ui.some(({ region }) => regions.has(region))) next.delete(other.id);
      }
      next.add(plugin.id);
      return next;
    });
  };
  const [{ tabs, internalTabIds }, setTabState] = useState<{ tabs: TabSummary[]; internalTabIds: Partial<Record<InternalPage, string>> }>({ tabs: [], internalTabIds: {} });
  const [overlay, setOverlay] = useState<Overlay>("none");
  const [tabLayout, setTabLayout] = useState<TabLayout>("horizontal");
  const [temporary, setTemporary] = useState(true);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [showFullUrls, setShowFullUrls] = useState(false);
  const [showBookmarksBar, setShowBookmarksBar] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [windowControlsOverlay, setWindowControlsOverlay] = useState(false);
  const [requestedPanelWidth, setPanelWidth] = useState<number>(LAYOUT.sidebarWidth);
  const [panelMaxWidth, setPanelMaxWidth] = useState(() => maxPanelWidth(window.innerWidth, 0));
  const panelWidth = clampPanelWidth(requestedPanelWidth, panelMaxWidth);
  const panelMinWidth = Math.min(LAYOUT.sidebarMinWidth, panelMaxWidth);
  const [historyColumnWidth, setHistoryColumnWidth] = useState(300);
  const liveConversations = useSyncExternalStore(conversations.subscribe, conversations.running);
  const activeSessionFile = useSyncExternalStore(conversations.subscribe, conversations.activeSessionFile);
  const [panelVisible, setPanelVisible] = useState(true);
  /** Sidebar width the main process currently applies (0 while hidden); animated on show/hide. */
  const [panelSidebarWidth, setPanelSidebarWidth] = useState<number>(LAYOUT.sidebarWidth);
  const [panelDragging, setPanelDragging] = useState(false);
  const [historyLeaving, setHistoryLeaving] = useState(false);
  const [sectionRequest, setSectionRequest] = useState<{ tabId: string } & SettingsSectionRequest>();
  // False until the first settings snapshot says whether the import offer is due, so nothing else
  // claims the new-tab surface first.
  const [importPrompt, setImportPrompt] = useState<{ known: boolean; pending: boolean }>({ known: false, pending: false });
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>([]);
  const [modelView, setModelView] = useState<ModelSelectionView | null>(null);
  /** Which Agent the settings page selected for the panel's next message (ADR 0040); null until the
   * first settings snapshot arrives, which the panel reads as the built-in agent. */
  const [agentBackend, setAgentBackend] = useState<{ id: string; model: string } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const findTrigger = useRef<HTMLElement | null>(null);
  const activeDownloads = useActiveDownloadCount();
  /** Whether the toolbar menu is on screen; the main process reports it when the menu is shown and when it closes. */
  const [browserMenuShown, setBrowserMenuShown] = useState(false);
  const [pluginError, setPluginError] = useState("");
  const [captureError, setCaptureError] = useState("");
  useEffect(() => window.piBrowser.plugins.onError(setPluginError), []);
  useEffect(() => window.piBrowser.shell.onBrowserMenuShown(setBrowserMenuShown), []);
  const panel = useRef<AgentPanelHandle>(null);
  const browserMenuTrigger = useRef<HTMLButtonElement>(null);
  const browserMenuPending = useRef(false);
  const chatTrigger = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<Overlay>("none");
  const returnFocus = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const drag = useRef<{ startX: number; startWidth: number; width: number; frame: number | null } | null>(null);
  const historyExitTimer = useRef<number | null>(null);
  const panelVisibleRef = useRef(panelVisible);
  const cancelHistoryExit = useCallback(() => {
    if (historyExitTimer.current !== null) window.clearTimeout(historyExitTimer.current);
    historyExitTimer.current = null;
    setHistoryLeaving(false);
  }, []);
  const openOverlay = useCallback((next: Exclude<Overlay, "none">, trigger?: HTMLElement | null) => {
    if (overlayRef.current === next) return;
    cancelHistoryExit();
    const focused = trigger ?? document.activeElement;
    // Capture at the action, before the child has focused itself.
    if (focused instanceof HTMLElement && focused !== document.body && !focused.closest('.settings, .history')) {
      returnFocus.current = focused;
    } else if (overlayRef.current === "none") {
      returnFocus.current = null;
    }
    restoreFocus.current = false;
    overlayRef.current = next;
    setOverlay(next);
  }, [cancelHistoryExit]);

  const closeOverlay = useCallback((restore = true) => {
    const current = overlayRef.current;
    if (current === "none") return;
    restoreFocus.current = restore;
    overlayRef.current = "none";
    setOverlay("none");
    if (current !== "taskHistory") return;
    cancelHistoryExit();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Keep only a visual copy during exit. The underlying panel is interactive and focus returns now.
    setHistoryLeaving(true);
    historyExitTimer.current = window.setTimeout(() => {
      historyExitTimer.current = null;
      setHistoryLeaving(false);
    }, HISTORY_EXIT_MS);
  }, [cancelHistoryExit]);
  const openSettings = useCallback((section?: SettingsSectionRequest["section"]) => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.settings.open().then((tabId) => {
      if (section) setSectionRequest((request) => ({ tabId, section, sequence: (request?.sequence ?? 0) + 1 }));
    }).catch(() => setPluginError(t("无法打开设置，请重试", "Settings could not be opened. Try again")));
  }, [closeOverlay]);
  const openDownloads = useCallback(() => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.downloads.openTab().catch(() => setPluginError(t("无法打开下载记录，请重试", "Downloads could not be opened. Try again")));
  }, [closeOverlay]);
  const openHistory = useCallback(() => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.browserHistory.openTab().catch(() => setPluginError(t("无法打开历史记录，请重试", "History could not be opened. Try again")));
  }, [closeOverlay]);
  const openExtensions = useCallback(() => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.chromeExtensions.openTab().catch(() => setPluginError(t("无法打开扩展管理页，请重试", "Extensions could not be opened. Try again")));
  }, [closeOverlay]);
  const openWorkbenchPage = async (destination: WorkspacePageContribution) => {
    setFindOpen(false);
    try {
      const tabId = await destination.open();
      // A destination that keeps the navigation (Tabbit's 项目) leaves the column exactly as the
      // user has it; every other one closes the column and lands focus on its own sidebar toggle.
      if (destination.keepNavigationOnOpen) return;
      closeOverlay(activePage === destination.page);
      if (activePage !== destination.page) requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('[data-workbench-tab="' + CSS.escape(tabId) + '"] .sidebar-toggle')?.focus({ preventScroll: true });
      });
    } catch {
      setPluginError(t("无法打开「" + destination.label + "」，请重试", "Could not open " + destination.label + ". Try again."));
    }
  };
  const openWorkspaceConversation = async (id: string) => {
    const conversation = await window.piBrowser.history.get(id);
    if (!conversation) throw new Error(t("这次运行已不在历史记录中。", "This run is no longer in history."));
    const tab = await window.piBrowser.tabs.openWorkspace();
    conversations.loadFromHistory(conversation, tab.id);
  };
  const returnToWorkspace = (keepNavigation = false) => {
    // A page that keeps the navigation (Tabbit's 项目) leaves the column as the user has it.
    if (!keepNavigation) closeOverlay(false);
    const home = tabs.find((tab) => !tab.fromPage && !tab.taskRole && !tab.taskOperating && tab.url === "about:blank");
    const action = home ? window.piBrowser.tabs.activate(home.id) : window.piBrowser.tabs.openWorkspace();
    void action.catch(() => setPluginError(t("无法打开首页", "Home could not be opened")));
  };
  const active = tabs.find((tab) => tab.active);
  const activePage = active?.internalPage;
  const settingsActive = activePage === "settings";
  const downloadsActive = activePage === "downloads";
  const historyActive = activePage === "history";
  const extensionsActive = activePage === "extensions";
  // The task-group home carries its conversation id in the URL path (encoded session file); it is
  // a full internal page like Settings and Downloads, so the Agent panel stays hidden on it.
  // Fail-soft decode: a malformed id segment (e.g. a stray `%`) must not blank the whole shell.
  const taskGroupId = activePage === "task-group" ? safeDecodeURIComponent(active?.url.split("/").pop() ?? "") ?? undefined : undefined;
  const internalActive = activePage !== undefined;
  const internalSearch = activePage ? INTERNAL_PAGE_SEARCH[activePage] : undefined;
  const settingsTabId = internalTabIds.settings;
  const downloadsTabId = internalTabIds.downloads;
  const historyTabId = internalTabIds.history;
  const extensionsTabId = internalTabIds.extensions;
  const sidebarVisible = panelVisible && !internalActive;
  // The width actually drawn: the main process animates it between 0 and the panel width, so the
  // sidebar and the page area move together instead of the panel popping in or out.
  const sidebarWidth = internalActive ? 0 : panelSidebarWidth;
  // Horizontal Chrome-like strip by default; the vertical rail stays available from the View menu.
  const vertical = tabLayout === "vertical";
  const railWidth = vertical ? (railCollapsed ? LAYOUT.railCollapsedWidth : LAYOUT.railWidth) : 0;
  const stripTop = vertical ? 0 : LAYOUT.tabStripHeight;
  const pageTop = vertical ? LAYOUT.stripHeight : LAYOUT.tabStripHeight + LAYOUT.stripHeight;
  // The strip only exists while it has bookmarks; an empty bar would be a blank band with a hint.
  const bookmarksBarVisible = showBookmarksBar && bookmarks.length > 0;
  const band = bookmarksBarVisible ? 32 : 0;
  // The new-tab page is drawn here while its native page view stays hidden (N1). A popup the page
  // wrote into is content, even on about:blank, so it keeps its page view.
  const isNewTab = !active || (!active.fromPage && (active.url === "" || active.url === "about:blank"));
  // Tabbit's new tab owns the whole page area, including its history drawer. The sidebar preference
  // still applies to ordinary web pages, but must never create a second composer beside this one.
  const newTabSurface = isNewTab && (overlay === "none" || overlay === "taskHistory");
  const workbenchPageActive = workspacePages.some(({ page }) => page === activePage);
  /** A page whose sidebar entry keeps the column open (项目): no dimming backdrop over the page. */
  const keepNavigationPage = workspacePages.some(({ page, keepNavigationOnOpen }) => page === activePage && keepNavigationOnOpen === true);
  const workbenchSurface = newTabSurface || workbenchPageActive;
  const showWorkbenchDrawer = workbenchSurface && (overlay === "taskHistory" || historyLeaving);
  useEffect(() => window.piBrowser.shell.onCaptureShortcut(() => {
    if (internalActive) {
      setCaptureError(t("请切到网页或新标签页使用截图对话。", "Switch to a web page or new tab to use Screenshot Chat."));
      return;
    }
    setCaptureError("");
    panel.current?.captureScreenshot(setCaptureError, () => {
      if (overlayRef.current === "taskHistory" && !newTabSurface) closeOverlay(false);
    });
  }), [closeOverlay, internalActive, newTabSurface]);
  // The new-tab conversation sidebar starts collapsed (2026-12-17 user decision): the corner toggle
  // is the way in. Navigating away still closes a leftover history overlay on the session surface.
  // The drawer belongs to the session surface: navigating away (address bar, a link from history,
  // the fixture flows) leaves it behind as an overlay that only an explicit close would lift, so
  // the surface transition closes it, exactly like submitting a prompt does.
  const wasWorkbenchSurface = useRef(false);
  useEffect(() => {
    if (wasWorkbenchSurface.current && !workbenchSurface && overlayRef.current === "taskHistory") closeOverlay(false);
    wasWorkbenchSurface.current = workbenchSurface;
  }, [workbenchSurface, closeOverlay]);
  const currentBookmark = active ? bookmarks.find((bookmark) => bookmark.kind === "bookmark" && bookmark.url === active.url) : undefined;

  useEffect(() => {
    let useInitial = true;
    const setTabs = (next: TabSummary[]) => setTabState((current) => ({
      tabs: next,
      // Keep a page's surface mounted when switching to a website, but only mount one copy of its form.
      internalTabIds: retainedInternalTabIds(next, current.internalTabIds),
    }));
    const off = window.piBrowser.tabs.onChanged((next) => { useInitial = false; setTabs(next); });
    void window.piBrowser.tabs.list().then((initial) => { if (useInitial) setTabs(initial); }).catch(() => undefined);
    return () => { useInitial = false; off(); };
  }, []);

  // Conversations belong to tabs (ADR 0020): switching tabs puts that tab's conversation on
  // screen; a tab that never sent one shows its default state.
  const activeTabId = active?.id ?? null;
  useEffect(() => {
    if (activeTabId) conversations.switchTab(activeTabId);
  }, [activeTabId]);

  // A closed tab releases its conversation binding; the conversation stays reachable from history.
  const knownTabs = useRef<Set<string>>(new Set());
  useEffect(() => {
    const live = new Set(tabs.map((tab) => tab.id));
    for (const id of knownTabs.current) if (!live.has(id)) conversations.forgetTab(id);
    knownTabs.current = live;
  }, [tabs]);

  const [blockedSites, setBlockedSites] = useState<string[]>([]);
  // Settings can change with the tab in the background or in another window.
  useEffect(() => {
    let request = 0;
    let attempts = 0;
    let retry: number | null = null;
    const refresh = () => {
      // One read at a time: a retry another read superseded must not fire later.
      if (retry !== null) {
        window.clearTimeout(retry);
        retry = null;
      }
      const id = ++request;
      void window.piBrowser.settings.get().then((view) => {
      if (id !== request) return;
      attempts = 0;
      setModelView({
        selectedModel: view.selectedModel,
        modelByProvider: view.modelByProvider,
        customProviders: view.customProviders,
        hasApiKeys: view.hasApiKeys,
      });
      setAgentBackend({ id: view.agentBackend, model: view.agentBackendModel });
      setImportPrompt({ known: true, pending: view.chromeImportPrompt });
      setBlockedSites(view.blockedSites);
      }).catch(() => {
        // A snapshot that could not be read leaves the window on the built-in agent, which is not
        // what the settings say: retry a few times before waiting for the next settings change.
        if (id !== request || attempts >= 3) return;
        retry = window.setTimeout(refresh, 1000 * 2 ** attempts);
        attempts += 1;
      });
    };
    const off = window.piBrowser.settings.onChanged(() => { attempts = 0; refresh(); });
    refresh();
    return () => { ++request; if (retry !== null) window.clearTimeout(retry); off(); };
  }, []);

  // Saves a selection picked in the panel's model switcher; the switcher keeps its previous
  // selection on screen when this rejects (a failed save leaves nothing changed).
  const saveModelSelection = useCallback(async (patch: ModelSelectionUpdate) => {
    await window.piBrowser.settings.save(patch);
    setModelView((current) => current ? { ...current, ...patch } : current);
  }, []);

  useEffect(() => {
    void window.piBrowser.bookmarks.list().then(setBookmarks);
    return window.piBrowser.bookmarks.onChanged(setBookmarks);
  }, []);

  useEffect(() => {
    let useInitial = true;
    const sync = (state: LayoutState) => {
      setTemporary(state.temporary);
      setTabLayout(state.tabLayout);
      setRailCollapsed(state.railCollapsed);
      setShowFullUrls(state.showFullUrls);
      setShowBookmarksBar(state.showBookmarksBar);
      setFullScreen(state.fullScreen);
      setWindowControlsOverlay(state.windowControlsOverlay);
      setHistoryColumnWidth(state.historyColumnWidth);
      setPanelMaxWidth(state.panelMaxWidth);
      if (!drag.current) setPanelWidth(state.panelWidth);
      setPanelSidebarWidth(state.panelSidebarWidth);
      if (!state.panelVisible && panelVisibleRef.current) {
        if (overlayRef.current === "taskHistory") closeOverlay(false);
        if (document.activeElement?.closest(".sidebar, .panel-resizer")) chatTrigger.current?.focus({ preventScroll: true });
      }
      panelVisibleRef.current = state.panelVisible;
      setPanelVisible(state.panelVisible);
    };
    const off = window.piBrowser.shell.onLayoutChanged((state) => { useInitial = false; sync(state); });
    void window.piBrowser.shell.layout().then((state) => { if (useInitial) sync(state); });
    return () => { useInitial = false; off(); };
  }, [closeOverlay]);

  // Every overlay and the top bar end where the sidebar begins; one CSS variable keeps them in sync
  // with the main process's contentBounds math (A1). The header variables carry the tab layout.
  useEffect(() => {
    document.body.classList.toggle("panel-dragging", panelDragging);
    return () => document.body.classList.remove("panel-dragging");
  }, [panelDragging]);

  useEffect(() => () => {
    if (historyExitTimer.current !== null) window.clearTimeout(historyExitTimer.current);
    if (drag.current?.frame !== null && drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
  }, []);

  useEffect(() => {
    const style = document.documentElement.style;
    // Header geometry for the host CSS: the vertical rail moves the top bar right, and Windows'
    // caption-button overlay claims the top-right box of whichever header touches the window top.
    document.documentElement.dataset.windowControls = windowControlsOverlay ? "overlay" : "native";
    document.documentElement.dataset.tabLayout = tabLayout;
    style.setProperty("--panel-w", `${sidebarWidth}px`);
    style.setProperty("--rail-w", `${railWidth}px`);
    style.setProperty("--strip-top", `${stripTop}px`);
    // The header is the tab strip plus the omnibox row; the page area (and the panel beside it)
    // starts below the optional bookmarks band on top of that.
    style.setProperty("--header-h", `${pageTop}px`);
    style.setProperty("--page-top", `${pageTop + band}px`);
    // With the vertical rail the panel hugs the omnibox row and the bookmarks bar stays beside it;
    // with horizontal tabs both run the full width, so the panel starts below the whole header.
    style.setProperty("--panel-top", `${vertical ? pageTop : pageTop + band}px`);
    // The toolbar is always above the sidebar. Only the bookmark band shares the sidebar's
    // horizontal space in the vertical layout.
    style.setProperty("--topbar-right", vertical ? `${sidebarWidth}px` : "0px");
  }, [sidebarWidth, railWidth, stripTop, pageTop, band, vertical, tabLayout, windowControlsOverlay]);

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    const focusSurface = () => {
      frame = requestAnimationFrame(() => {
        if (cancelled || overlayRef.current !== overlay || document.querySelector(".permission-pop")) return;
        if (overlay === "none" && restoreFocus.current) {
          restoreFocus.current = false;
          const target = returnFocus.current;
          if (target?.isConnected && !target.closest("[inert]") && !target.matches(":disabled")) target.focus({ preventScroll: true });
          // The session surface's sidebar toggle only exists while the sidebar is closed, so the
          // recorded trigger is gone by now; the toggle that replaced it takes the focus back.
          else if (workbenchSurface) {
            const toggle = Array.from(document.querySelectorAll<HTMLButtonElement>(".sidebar-toggle")).find((button) => button.getClientRects().length > 0);
            if (toggle) toggle.focus({ preventScroll: true });
            else if (newTabSurface) panel.current?.focusComposer();
          }
          else if (internalSearch) document.querySelector<HTMLInputElement>(internalSearch)?.focus({ preventScroll: true });
          else if (panelVisibleRef.current || isNewTab) panel.current?.focusComposer();
          else (browserMenuTrigger.current ?? chatTrigger.current)?.focus({ preventScroll: true });
        }
      });
    };
    focusSurface();
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [overlay, isNewTab, internalSearch, newTabSurface, workbenchSurface]);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || document.querySelector(".permission-pop")) return;
      if (browserMenuPending.current) {
        event.preventDefault();
        void window.piBrowser.shell.dismissBrowserMenu(true).catch(() => undefined);
        return;
      }
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, []);

  useEffect(() => {
    let pressed: Node | null = null;
    let pointerFocus: Element | null = null;
    const clearPointerFocus = () => {
      pointerFocus?.removeAttribute("data-pointer-focus");
      pointerFocus = null;
    };
    // Chromium can match :focus-visible after a keypress even though the mouse placed the focus.
    const markPointerFocus = (element: Element | null) => {
      if (!pressed || !element?.contains(pressed) || !element.closest(".agent-panel, .history")) return;
      if (element.matches("input, textarea, [contenteditable]")) return;
      pointerFocus = element;
      element.setAttribute("data-pointer-focus", "");
    };
    const onMouseDown = (event: MouseEvent) => {
      pressed = event.target instanceof Node ? event.target : null;
      markPointerFocus(document.activeElement);
    };
    const onMouseUp = () => { pressed = null; };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element) markPointerFocus(event.target);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      pressed = null;
      if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) clearPointerFocus();
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", clearPointerFocus, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("mouseup", onMouseUp, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", clearPointerFocus, true);
      document.removeEventListener("keydown", onKeyDown, true);
      clearPointerFocus();
    };
  }, []);

  const openFind = useCallback(() => {
    const existing = document.querySelector<HTMLInputElement>(".findbar input");
    if (existing) { existing.focus(); existing.select(); return; }
    if (overlayRef.current !== "none") return;
    if (internalActive) {
      // A shell-drawn page has no find bar; one with a search field takes the focus there.
      if (internalSearch) document.querySelector<HTMLInputElement>(internalSearch)?.focus();
      return;
    }
    findTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFindOpen(true);
  }, [internalActive, internalSearch]);

  const toggleBrowserMenu = async (trigger: HTMLButtonElement, focusLast = false, pointerOpen = false, clickCount = 1) => {
    if (browserMenuPending.current) {
      // A press while the menu is still opening must not cancel a menu the user has not seen, and a
      // double-click on an open menu must not close it again: only a single press on a shown menu dismisses it.
      if (browserMenuShown && clickCount <= 1) void window.piBrowser.shell.dismissBrowserMenu(true).catch(() => undefined);
      return;
    }
    trigger.focus({ preventScroll: true });
    const { right, bottom } = trigger.getBoundingClientRect();
    const canFindInPage = overlayRef.current === "none" &&
      (Boolean(internalSearch) || (!internalActive && !isNewTab && !active?.navigationError));
    browserMenuPending.current = true;
    try {
      const action = await window.piBrowser.shell.popupBrowserMenu(right, bottom + 4, focusLast, canFindInPage, pointerOpen);
      if (!action) return;
      trigger.focus({ preventScroll: true });
      switch (action) {
        case "settings": openSettings(); break;
        case "manage-extensions": openExtensions(); break;
        case "history": openHistory(); break;
        case "downloads": openDownloads(); break;
        case "find": openFind(); break;
      }
    } catch {
      setPluginError(t("无法完成浏览器菜单操作，请重试", "The browser menu action could not be completed. Try again"));
    } finally {
      browserMenuPending.current = false;
      setBrowserMenuShown(false);
    }
  };

  useEffect(() => {
    if (!browserMenuShown) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && browserMenuTrigger.current?.contains(event.target)) return;
      void window.piBrowser.shell.dismissBrowserMenu().catch(() => undefined);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [browserMenuShown]);

  // Menu-driven actions (⌘D / ⌘F / ⌘Y / ⌘⇧J and the Bookmarks bar toggle).
  useEffect(() => {
    const offSettings = window.piBrowser.shell.onOpenSettings(() => openSettings());
    const offHistory = window.piBrowser.shell.onOpenHistory(openHistory);
    const offDownloads = window.piBrowser.shell.onOpenDownloads(openDownloads);
    const offFind = window.piBrowser.shell.onOpenFind(openFind);
    return () => {
      offSettings();
      offHistory();
      offDownloads();
      offFind();
    };
  }, [openOverlay, openSettings, openDownloads, openHistory, openFind]);

  // ⌘D: toggle a bookmark for the current page. The star button does the same.
  const toggleBookmark = () => {
    if (!active || !/^https?:/.test(active.url)) return;
    const existing = bookmarks.find((bookmark) => bookmark.kind === "bookmark" && bookmark.url === active.url);
    if (existing) void window.piBrowser.bookmarks.remove(existing.id);
    else void window.piBrowser.bookmarks.add(active.title || active.url, active.url, active.favicon);
  };

  useEffect(() => {
    return window.piBrowser.shell.onToggleBookmark(toggleBookmark);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toggleBookmark closes over the latest tabs/bookmarks state
  }, [tabs, bookmarks]);

  // Chrome's Cmd+1..9 on macOS and Ctrl+1..9 on Windows work even while the omnibox has focus;
  // TabManager only sees keys that reach the page views, so the shell covers the same keys while
  // it has the focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const primary = IS_MAC ? event.metaKey : event.ctrlKey;
      const secondary = IS_MAC ? event.ctrlKey : event.metaKey;
      if (primary && !secondary && !event.altKey && !event.shiftKey && event.key === "\\") {
        // Cmd-\ / Ctrl-\ also arrives through the View menu; this is the fallback when the shell has focus.
        event.preventDefault();
        void window.piBrowser.shell.togglePanel(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
        return;
      }
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
        event.preventDefault();
        const index = tabs.findIndex((tab) => tab.active);
        const next = (index + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
        if (tabs[next]) void window.piBrowser.tabs.activate(tabs[next].id);
        return;
      }
      if (primary && !secondary && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
        const n = Number(event.key);
        const target = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
        if (target) {
          event.preventDefault();
          void window.piBrowser.tabs.activate(target.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tabs]);

  const finishPanelDrag = (width?: number) => {
    const current = drag.current;
    if (!current) return;
    current.width = clampPanelWidth(width ?? current.width, panelMaxWidth);
    setPanelWidth(current.width);
    if (current.frame !== null) cancelAnimationFrame(current.frame);
    drag.current = null;
    setPanelDragging(false);
    void window.piBrowser.shell.setPanelWidth(current.width);
  };

  const tabViewProps = {
    tabs: bindProductTabs(tabs),
  };
  return (
    <>
      {vertical ? (
        <ProductUiSlot registry={productUi} region="window.verticalTabs" className="rail-slot-fixed" style={{ width: railWidth }}
          viewProps={{ ...tabViewProps, orientation: "vertical", collapsed: railCollapsed }} />
      ) : (
        <ProductUiSlot registry={productUi} region="window.topTabs" className="top-tabs-slot" viewProps={{ ...tabViewProps, orientation: "horizontal" }} />
      )}
      {fullScreen ? <TrafficLights /> : null}
      <div className="topbar" style={{ left: railWidth, top: stripTop }}>
        <AddressBar active={active} tabs={tabs} showFullUrls={showFullUrls} bookmarked={Boolean(currentBookmark)} onToggleBookmark={toggleBookmark}
          translationAllowed={!blockedTaskHost(active?.url ?? "", blockedSites)}
          onNavigateCurrentTab={() => {
            // Tabbit replaces its panel tab when a URL is typed over it (B-030): a current-tab
            // navigation away from the new-tab surface dismisses the Agent panel; the session
            // stays in history. The panel folds on the submit intent, not on the navigation's
            // outcome, and agent-driven navigation keeps the panel.
            if (isNewTab && panelVisibleRef.current) void window.piBrowser.shell.togglePanel();
          }} />
        <span className="strip-actions">
          {pluginError && <button type="button" className="nav plugin-error" title={pluginError} aria-label={t(`插件：${pluginError}，点击关闭`, `Plugins: ${pluginError}. Click to dismiss`)}
            onClick={() => setPluginError("")}><span role="alert">{pluginError}</span><ToolbarIcon kind="close" /></button>}
          {captureError && <button type="button" className="nav capture-trigger-error" title={captureError} aria-label={captureError}
            onClick={() => setCaptureError("")}><span role="alert">{captureError}</span><ToolbarIcon kind="close" /></button>}
          <DownloadFeedbackButton onOpen={openDownloads} />
          {!newTabSurface && !internalActive ? <button
            ref={chatTrigger}
            type="button"
            className={`chat-toggle ${panelVisible ? "on" : ""}`}
            title={t(`显示 / 隐藏 AI 助手（${MOD_KEY}\\）`, `Show / hide AI assistant (${MOD_KEY}\\)`)}
            aria-label={t("对话：显示或隐藏 AI 助手", "Chat: show or hide the AI assistant")}
            aria-controls="agent-sidebar"
            aria-pressed={panelVisible}
            onClick={() => void window.piBrowser.shell.togglePanel(!window.matchMedia("(prefers-reduced-motion: reduce)").matches)}
          >
            {/* Tabbit's states: the product mark while the panel is closed, the collapse glyph once
                it is open. Both stay mounted so the swap cross-fades with the panel's slide. */}
            <span className="chat-toggle-icon" aria-hidden="true">
              <img className="chat-toggle-logo" src={productLogo} alt="" width="16" height="16" />
              <ToolbarIcon kind="chat" />
            </span>
            <span>{t("对话", "Chat")}</span>
          </button> : null}
          <button ref={browserMenuTrigger} type="button" className="nav browser-menu-trigger" aria-haspopup="menu" aria-expanded={browserMenuShown}
            aria-label={activeDownloads ? t(`浏览器菜单，${activeDownloads} 个未完成的下载`, `Browser menu, ${activeDownloads} downloads in progress`) : t("浏览器菜单", "Browser menu")}
            onClick={(event) => void toggleBrowserMenu(event.currentTarget, false, event.detail > 0, event.detail)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
              event.preventDefault();
              if (!event.repeat && !browserMenuPending.current) void toggleBrowserMenu(event.currentTarget, event.key === "ArrowUp");
            }}>
            <ToolbarIcon kind="menu" />
            {activeDownloads ? <span className="downloads-badge" aria-hidden="true">{activeDownloads > 9 ? "9+" : activeDownloads}</span> : null}
          </button>
        </span>
      </div>
      {bookmarksBarVisible ? <BookmarksBar bookmarks={bookmarks} railWidth={railWidth} top={stripTop + LAYOUT.stripHeight} /> : null}
      {sidebarWidth > 0 && !newTabSurface ? (
          <div
            className={`panel-resizer ${panelDragging ? "dragging" : ""}`}
            role="separator"
            tabIndex={0}
            aria-label={t("调整 AI 助手宽度", "Resize the AI assistant")}
            aria-orientation="vertical"
            aria-controls="agent-sidebar"
            aria-valuemin={panelMinWidth}
            aria-valuemax={panelMaxWidth}
            aria-valuenow={panelWidth}
            aria-valuetext={t(`${panelWidth} 像素`, `${panelWidth} px`)}
            style={{ right: sidebarWidth - PANEL_RESIZER_WIDTH, touchAction: "none" }}
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
              const step = 50;
              const width = event.key === "ArrowLeft" ? clampPanelWidth(panelWidth + step, panelMaxWidth)
                : event.key === "ArrowRight" ? clampPanelWidth(panelWidth - step, panelMaxWidth) : null;
              if (width === null) return;
              event.preventDefault();
              setPanelWidth(width);
              void window.piBrowser.shell.setPanelWidth(width);
            }}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              // Pointer capture doesn't require focus. Leave focus where it was so a drag cannot
              // leave the keyboard highlight on the divider (or take focus from the composer).
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              // Capture keeps the drag in the shell even across the native page boundary.
              drag.current = { startX: event.clientX, startWidth: panelWidth, width: panelWidth, frame: null };
              setPanelDragging(true);
            }}
            onPointerMove={(event) => {
              const current = drag.current;
              if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              current.width = clampPanelWidth(current.startWidth + current.startX - event.clientX, panelMaxWidth);
              setPanelWidth(current.width);
              // Match the native page to the same render cadence as the shell instead of a 25fps timer.
              if (current.frame === null) {
                current.frame = requestAnimationFrame(() => {
                  current.frame = null;
                  if (drag.current === current) void window.piBrowser.shell.setPanelWidth(current.width);
                });
              }
            }}
            onPointerUp={(event) => {
              const current = drag.current;
              if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              finishPanelDrag(current.startWidth + current.startX - event.clientX);
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={() => finishPanelDrag()}
            onLostPointerCapture={() => finishPanelDrag()}
          />
      ) : null}
      {/* Keep the task subscription alive even when the user collapses the panel. */}
      <aside id="agent-sidebar" className={`sidebar ${workbenchSurface ? "new-tab-surface" : ""} ${workbenchPageActive ? "workspace-navigation-layer" : ""}`}
        hidden={sidebarWidth <= 0 && !newTabSurface && !showWorkbenchDrawer} aria-label={t("AI 助手", "AI assistant")}
        style={workbenchSurface ? { "--history-column-width": `${historyColumnWidth}px` } as CSSProperties : { width: sidebarWidth }}>
        <AgentPanel ref={panel} variant={newTabSurface ? "newTab" : "sidebar"} inert={(!sidebarVisible && !newTabSurface) || (overlay === "taskHistory" && !newTabSurface)} modelView={modelView} agentBackend={agentBackend} onModelSave={saveModelSelection} onOpenSettings={() => openSettings()} activeTab={internalActive ? undefined : active} historyOpen={overlay === "taskHistory"} onToggleHistory={(trigger) => { if (overlayRef.current === "taskHistory") closeOverlay(); else openOverlay("taskHistory", trigger); }} onPromptSent={() => { if (overlayRef.current === "taskHistory" && !newTabSurface) closeOverlay(false); }}
          pageContextActions={blockedTaskHost(active?.url ?? "", blockedSites) ? undefined : pageContextActions} />
        {workbenchPageActive && !keepNavigationPage && overlay === "taskHistory" ? <button type="button" tabIndex={-1} className="workspace-navigation-backdrop" aria-label={t("收起侧边栏", "Collapse sidebar")}
          onPointerDown={(event) => event.preventDefault()} onClick={() => closeOverlay()} /> : null}
        {(sidebarVisible || workbenchSurface) && (overlay === "taskHistory" || historyLeaving) ? (
          <HistoryDrawer
            variant={workbenchSurface ? "column" : "overlay"}
            currentPageUrl={active?.url}
            closing={historyLeaving}
            live={liveConversations}
            onSwitchLive={(id) => {
              closeOverlay(false);
              if (workbenchPageActive) void window.piBrowser.tabs.openWorkspace().then((tab) => {
                conversations.switchTab(tab.id);
                panel.current?.showConversation(id);
              }).catch(() => setPluginError(t("无法打开会话", "Chat could not be opened")));
              else panel.current?.showConversation(id);
            }}
            width={historyColumnWidth}
            onResize={(width) => { setHistoryColumnWidth(width); void window.piBrowser.shell.setHistoryColumnWidth(width); }}
            onClose={() => closeOverlay()}
            navigation={!temporary ? workspacePages.map((destination) => (
              <button type="button" key={destination.page} className="history-nav-item" aria-current={destination.page === activePage ? "page" : undefined}
                onClick={() => void openWorkbenchPage(destination)}><PanelIcon name={destination.icon} /><span>{destination.label}</span></button>
            )) : projectsDestination ? (
              // A temporary window keeps the 项目 entry (it only works on the shared project
              // registry); the other workbench destinations stay out of it.
              <button type="button" className="history-nav-item" aria-current={activePage === "projects" ? "page" : undefined}
                onClick={() => void openWorkbenchPage(projectsDestination)}><PanelIcon name={projectsDestination.icon} /><span>{projectsDestination.label}</span></button>
            ) : null}
            actions={workbenchPageActive ? (
              <button className="nav" type="button" title={t("返回首页", "Back to home")} aria-label={t("返回首页", "Back to home")}
                onClick={() => returnToWorkspace()}><PanelIcon name="back" /></button>
            ) : newTabSurface ? (
              // The session surface has no page header, so the conversation's own actions live here.
              <>
                <button className="nav" aria-label={t("新对话", "New chat")} onClick={() => { panel.current?.newConversation(); closeOverlay(false); }}>
                  <PanelIcon name="new" />
                </button>
                <button className="nav" aria-label={t("搜索对话", "Search chats")} onClick={() => { panel.current?.openSearch(); closeOverlay(false); }}>
                  <PanelIcon name="search" />
                </button>
              </>
            ) : undefined}
            activeDestination={workbenchPageActive}
            onHome={workbenchPageActive ? () => returnToWorkspace(keepNavigationPage) : undefined}
            onOpenConversation={(conversation) => {
              if (workbenchPageActive) void window.piBrowser.tabs.openWorkspace().then((tab) => conversations.loadFromHistory(conversation, tab.id))
                .catch(() => setPluginError(t("无法打开会话", "Chat could not be opened")));
              else panel.current?.continueConversation(conversation);
              closeOverlay(false);
            }}
            onDeleted={(sessionFile) => panel.current?.dropSession(sessionFile)}
            onRenamed={(conversation, title) => panel.current?.retitle(conversation.sessionFile, title)}
            activeSessionFile={activeSessionFile}
          />
        ) : null}
      </aside>
      {findOpen && !internalActive && overlay === "none" ? (
        <FindBar
          top={stripTop + 3}
          onClose={() => {
            setFindOpen(false);
            const target = findTrigger.current;
            const fallback = document.querySelector<HTMLInputElement>(".omnibox .input");
            (target?.isConnected && target !== document.body && !target.matches(":disabled") ? target : fallback)?.focus({ preventScroll: true });
          }}
        />
      ) : null}
      {active?.navigationError ? (
        <main className="navigation-error" aria-labelledby="navigation-error-title" aria-busy={active.loading}>
          <div className="navigation-error-content">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 3h9l5 5v13H5zM14 3v5h5M9 16a4 4 0 0 1 6 0M9 11h.01M15 11h.01" />
            </svg>
            <h1 id="navigation-error-title">{t("无法访问此网站", "This site can't be reached")}</h1>
            <p>{active.navigationError.detail}</p>
            <p><code>{active.navigationError.code}</code></p>
            <div className="navigation-error-actions">
              <button type="button" className="surface-state-action" disabled={active.loading} onClick={() => void window.piBrowser.tabs.reload()}>
                {active.loading ? t("正在重新加载…", "Reloading…") : t("重新加载", "Reload")}
              </button>
              {active.navigationError.certificate ? (
                <button type="button" className="surface-state-action" disabled={active.loading}
                  onClick={() => void window.piBrowser.tabs.allowInsecureHost(active.navigationError!.url).then(() => window.piBrowser.tabs.reload())}>
                  {t("仍要访问", "Visit anyway")}
                </button>
              ) : null}
            </div>
          </div>
        </main>
      ) : null}
      {settingsTabId ? (
        <SettingsPage key={settingsTabId} tabId={settingsTabId} visible={settingsActive} temporary={temporary} onOpenExtensions={openExtensions}
        sectionRequest={sectionRequest?.tabId === settingsTabId ? { sequence: sectionRequest.sequence, section: sectionRequest.section } : undefined}
          productPluginOptions={productPlugins.flatMap((plugin) => plugin.optional ? [{
            id: plugin.id, ...plugin.optional, enabled: enabledProductPlugins.has(plugin.id), toggle: () => toggleProductPlugin(plugin),
          }] : [])} />
      ) : null}
      {historyTabId ? <HistoryPage key={historyTabId} tabId={historyTabId} visible={historyActive} /> : null}
      {downloadsTabId ? <DownloadsPage key={downloadsTabId} tabId={downloadsTabId} visible={downloadsActive} /> : null}
      {extensionsTabId ? <ExtensionsPage key={extensionsTabId} tabId={extensionsTabId} visible={extensionsActive} /> : null}
      {taskGroupId ? <TaskGroupPage groupId={taskGroupId} tabs={tabs} /> : null}
      {workspacePages.map(({ page, View }) => {
        const tabId = internalTabIds[page];
        const visible = activePage === page;
        return tabId ? <div key={tabId} data-workbench-tab={tabId} hidden={!visible}>
          <View tabId={tabId} visible={visible} temporary={temporary} navigationOpen={visible && overlay === "taskHistory"}
            navigationWidth={historyColumnWidth} onOpenNavigation={(trigger) => openOverlay("taskHistory", trigger)} onOpenConversation={openWorkspaceConversation} />
        </div> : null;
      })}
      {standalonePages.flatMap(({ page, aliases, View }) =>
        tabs.filter((tab) => tab.internalPage && (tab.internalPage === page || aliases?.includes(tab.internalPage)))
          .map(({ id, active: visible, url }) => <View key={id} tabId={id} visible={visible} url={url} />)
      )}
      <TooltipLayer />
      <ProjectTrustDialog scope={newTabSurface || internalActive ? "full" : "panel"} />
      <PermissionPrompt />
      <AuthPrompt railWidth={railWidth} top={stripTop} />
      {importPrompt.pending && isNewTab ? (
        <ImportPrompt
          onImport={() => {
            // Going to the settings page answers the offer too; otherwise the next settings change would bring it back.
            setImportPrompt({ known: true, pending: false });
            void window.piBrowser.chromeImport.dismissPrompt().catch(() => undefined);
            openSettings("import");
          }}
          onDismiss={() => {
            setImportPrompt({ known: true, pending: false });
            void window.piBrowser.chromeImport.dismissPrompt().catch(() => setImportPrompt({ known: true, pending: true }));
          }}
        />
      ) : null}
    </>
  );
}
