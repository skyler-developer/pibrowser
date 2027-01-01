import { t } from "./ui-text";
import { IS_MAC } from "./platform";
import { useCallback, useEffect, useRef, useState } from "react";
import { internalPageForUrl, LAYOUT, type InternalPage } from "../../shared/ipc";
import { safeDecodeURIComponent } from "../../shared/address";
import { blockedTaskHost } from "../../shared/blocked-host";
import { useSyncExternalStore, type CSSProperties } from "react";
import { conversations } from "./conversations";
import productLogo from "./assets/product-logo.png";
import { AddressBar } from "./AddressBar";
import { AgentPanel, type AgentPanelHandle } from "./AgentPanel";
import { PanelIcon } from "./PanelIcon";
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
import { SettingsPage } from "./SettingsPage";
import { TaskGroupPage } from "./TaskGroupPage";
import { ProjectTrustDialog } from "./ProjectTrustDialog";
import { TooltipLayer } from "./TooltipLayer";
import { createProductUiRegistry, ProductUiSlot, type PageContextActionContribution, type WorkbenchPageContribution, type WorkspacePageContribution, type StandalonePageContribution } from "./product-plugin-host/ProductUi";
import type { ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { bindProductTabs } from "./product-plugin-host/tabs";
import { useShellTabs, useTabConversationBinding } from "./shell-tabs";
import { useShellSettings } from "./shell-settings";
import { useShellOverlay } from "./shell-overlay";
import { PanelResizer, useShellLayout } from "./shell-layout";
import { useInternalPages } from "./shell-pages";

/** Shell-drawn pages with a search field of their own: ⌘F and the menu's Find focus it instead of
 * opening the find bar. */
const INTERNAL_PAGE_SEARCH: Partial<Record<InternalPage, string>> = {
  settings: ".settings-search-field input",
  downloads: ".downloads-search input",
  history: ".visits-search input",
};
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
  const liveConversations = useSyncExternalStore(conversations.subscribe, conversations.running);
  const activeSessionFile = useSyncExternalStore(conversations.subscribe, conversations.activeSessionFile);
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
  const { tabs, internalTabIds } = useShellTabs();
  const { bookmarks, modelView, agentBackend, importPrompt, setImportPrompt, blockedSites, saveModelSelection } = useShellSettings();
  const { overlay, overlayRef, returnFocus, restoreFocus, historyLeaving, openOverlay, closeOverlay } = useShellOverlay();
  useEffect(() => window.piBrowser.shell.onFloatingPanelTransfer((transfer, attach) => {
    closeOverlay(false);
    panel.current?.restoreTransfer(transfer, attach);
  }), [closeOverlay]);
  const {
    temporary, tabLayout, railCollapsed, showFullUrls, showBookmarksBar, fullScreen, windowControlsOverlay,
    historyColumnWidth, setHistoryColumnWidth, panelMaxWidth, panelWidth, panelMinWidth, panelSidebarWidth,
    panelVisible, panelFloating, panelVisibleRef, panelDragging, setPanelDragging, drag, setPanelWidth, finishPanelDrag,
  } = useShellLayout({ closeOverlay, chatTriggerRef: chatTrigger, overlayRef });
  const active = tabs.find((tab) => tab.active);
  const activePage = active?.internalPage;
  const {
    sectionRequest, openSettings, openDownloads, openHistory, openExtensions,
    openWorkbenchPage, openWorkspaceTab, openWorkspaceConversation, returnToWorkspace,
  } = useInternalPages({ tabs, activePage, closeOverlay, setFindOpen, setPluginError });
  const activeTabId = active?.id ?? null;
  useTabConversationBinding({ tabs, activeTabId });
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
  const activeWorkbenchPage = activePage ?? internalPageForUrl(active?.url ?? "");
  const workbenchPageActive = workspacePages.some(({ page }) => page === activeWorkbenchPage);
  const [panelHistory, setPanelHistory] = useState(false);
  const sidebarVisible = panelVisible && (!internalActive || workbenchPageActive);
  // The width actually drawn: the main process animates it between 0 and the panel width, so the
  // sidebar and the page area move together instead of the panel popping in or out.
  const sidebarWidth = internalActive && !workbenchPageActive ? 0 : panelSidebarWidth;
  /** A page whose sidebar entry keeps the column open (项目): no dimming backdrop over the page. */
  const keepNavigationPage = workspacePages.some(({ page, keepNavigationOnOpen }) => page === activeWorkbenchPage && keepNavigationOnOpen === true);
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
  }), [closeOverlay, internalActive, newTabSurface, overlayRef]);
  // The new-tab conversation sidebar starts collapsed (2026-12-17 user decision): the corner toggle
  // is the way in. Navigating away still closes a leftover history overlay on the session surface.
  // The drawer belongs to the session surface: navigating away (address bar, a link from history,
  // the fixture flows) leaves it behind as an overlay that only an explicit close would lift, so
  // the surface transition closes it, exactly like submitting a prompt does.
  const wasWorkbenchSurface = useRef(false);
  useEffect(() => {
    if (wasWorkbenchSurface.current && !workbenchSurface && overlayRef.current === "taskHistory") closeOverlay(false);
    wasWorkbenchSurface.current = workbenchSurface;
  }, [workbenchSurface, closeOverlay, overlayRef]);
  const currentBookmark = active ? bookmarks.find((bookmark) => bookmark.kind === "bookmark" && bookmark.url === active.url) : undefined;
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
  }, [isNewTab, internalSearch, newTabSurface, overlay, overlayRef, panelVisibleRef, restoreFocus, returnFocus, workbenchSurface]);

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
  }, [internalActive, internalSearch, overlayRef]);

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
            if (isNewTab && (panelVisibleRef.current || panelFloating)) void window.piBrowser.shell.togglePanel();
          }} />
        <span className="strip-actions">
          {pluginError && <button type="button" className="nav plugin-error" title={pluginError} aria-label={t(`插件：${pluginError}，点击关闭`, `Plugins: ${pluginError}. Click to dismiss`)}
            onClick={() => setPluginError("")}><span role="alert">{pluginError}</span><ToolbarIcon kind="close" /></button>}
          {captureError && <button type="button" className="nav capture-trigger-error" title={captureError} aria-label={captureError}
            onClick={() => setCaptureError("")}><span role="alert">{captureError}</span><ToolbarIcon kind="close" /></button>}
          <DownloadFeedbackButton onOpen={openDownloads} />
          {!newTabSurface && (!internalActive || workbenchPageActive) ? <button
            ref={chatTrigger}
            type="button"
            className={`chat-toggle ${panelVisible || panelFloating ? "on" : ""}`}
            aria-label={t("对话：显示或隐藏 AI 助手", "Chat: show or hide the AI assistant")}
            aria-controls={panelFloating ? "agent-floating-panel" : "agent-sidebar"}
            aria-pressed={panelVisible || panelFloating}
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
      {sidebarWidth > 0 && (!newTabSurface || workbenchPageActive) ? (
        <PanelResizer
          sidebarWidth={sidebarWidth}
          panelWidth={panelWidth}
          panelMinWidth={panelMinWidth}
          panelMaxWidth={panelMaxWidth}
          dragging={panelDragging}
          dragRef={drag}
          onWidth={setPanelWidth}
          onDragging={setPanelDragging}
          onFinish={finishPanelDrag}
        />
      ) : null}
      {/* Keep the task subscription alive even when the user collapses the panel. */}
      <aside id="agent-sidebar" className={`sidebar ${workbenchSurface ? "new-tab-surface" : ""} ${workbenchPageActive ? "workspace-navigation-layer" : ""} ${panelHistory ? "panel-history" : ""}`}
        hidden={sidebarWidth <= 0 && !newTabSurface && !showWorkbenchDrawer} aria-label={t("AI 助手", "AI assistant")}
        data-panel-visible={sidebarVisible || undefined}
        style={workbenchSurface ? { "--history-column-width": `${historyColumnWidth}px` } as CSSProperties : { width: sidebarWidth }}>
        <AgentPanel ref={panel} variant={newTabSurface ? "newTab" : "sidebar"} inert={(!sidebarVisible && (!newTabSurface || workbenchPageActive)) || (overlay === "taskHistory" && !newTabSurface)} modelView={modelView} agentBackend={agentBackend} onModelSave={saveModelSelection} onOpenSettings={() => openSettings()} activeTab={internalActive && !workbenchPageActive ? undefined : active} historyOpen={overlay === "taskHistory"} onSwitchFloating={newTabSurface ? undefined : () => {
          const transfer = panel.current?.transferState();
          if (!transfer) return;
          const rect = chatTrigger.current?.getBoundingClientRect();
          if (rect) transfer.anchor = { x: window.screenX + rect.left, y: window.screenY + rect.bottom };
          void window.piBrowser.shell.openFloatingPanel(transfer).catch(() => setPluginError(t("无法切换到浮窗模式", "The panel could not be floated")));
        }} onToggleHistory={(trigger) => {
          const nextPanelHistory = workbenchPageActive;
          setPanelHistory(nextPanelHistory);
          if (overlayRef.current === "taskHistory" && panelHistory === nextPanelHistory) closeOverlay();
          else openOverlay("taskHistory", trigger);
        }} onPromptSent={() => { if (overlayRef.current === "taskHistory" && !newTabSurface) closeOverlay(false); }}
          pageContextActions={blockedTaskHost(active?.url ?? "", blockedSites) ? undefined : pageContextActions} />
        {workbenchPageActive && !keepNavigationPage && overlay === "taskHistory" && !panelHistory ? <button type="button" tabIndex={-1} className="workspace-navigation-backdrop" aria-label={t("收起侧边栏", "Collapse sidebar")}
          onPointerDown={(event) => event.preventDefault()} onClick={() => closeOverlay()} /> : null}
        {(sidebarVisible || workbenchSurface) && (overlay === "taskHistory" || historyLeaving) ? (
          <HistoryDrawer
            variant={workbenchSurface && !panelHistory ? "column" : "overlay"}
            currentPageUrl={active?.url}
            closing={historyLeaving}
            live={liveConversations}
            onSwitchLive={(id) => {
              closeOverlay(false);
              if (workbenchPageActive && !panelHistory) void openWorkspaceTab().then((tab) => {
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
                onClick={() => { setPanelHistory(false); void openWorkbenchPage(destination); }}><PanelIcon name={destination.icon} /><span>{destination.label}</span></button>
            )) : projectsDestination ? (
              // A temporary window keeps the 项目 entry (it only works on the shared project
              // registry); the other workbench destinations stay out of it.
              <button type="button" className="history-nav-item" aria-current={activePage === "projects" ? "page" : undefined}
                onClick={() => { setPanelHistory(false); void openWorkbenchPage(projectsDestination); }}><PanelIcon name={projectsDestination.icon} /><span>{projectsDestination.label}</span></button>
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
              if (workbenchPageActive && !panelHistory) void openWorkspaceTab().then((tab) => conversations.loadFromHistory(conversation, tab.id))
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
          productPluginOptions={productPlugins.flatMap((plugin) => {
            if (!plugin.optional) return [];
            const details = typeof plugin.optional === "function" ? plugin.optional(window.piBrowserUiLanguage) : plugin.optional;
            return [{ id: plugin.id, ...details, enabled: enabledProductPlugins.has(plugin.id), toggle: () => toggleProductPlugin(plugin) }];
          })} />
      ) : null}
      {historyTabId ? <HistoryPage key={historyTabId} tabId={historyTabId} visible={historyActive} /> : null}
      {downloadsTabId ? <DownloadsPage key={downloadsTabId} tabId={downloadsTabId} visible={downloadsActive} /> : null}
      {extensionsTabId ? <ExtensionsPage key={extensionsTabId} tabId={extensionsTabId} visible={extensionsActive} /> : null}
      {taskGroupId ? <TaskGroupPage groupId={taskGroupId} tabs={tabs} /> : null}
      {workspacePages.map(({ page, View }) => {
        const tabId = internalTabIds[page];
        const visible = activePage === page;
        return tabId ? <div key={tabId} data-workbench-tab={tabId} hidden={!visible}>
          <View tabId={tabId} visible={visible} temporary={temporary} navigationOpen={visible && overlay === "taskHistory" && !panelHistory}
            navigationWidth={historyColumnWidth} onOpenNavigation={(trigger) => { setPanelHistory(false); openOverlay("taskHistory", trigger); }} onOpenConversation={openWorkspaceConversation} />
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
