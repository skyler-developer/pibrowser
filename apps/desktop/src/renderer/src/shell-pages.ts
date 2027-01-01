// Opening the shell's own destinations: the internal-page tabs (Settings, Downloads, history,
// extensions), the workbench pages a product plugin contributes, and the way back to the
// workspace. Each opener closes the shell's popover and the find bar first.

import { useCallback, useState } from "react";
import { INTERNAL_PAGES, type InternalPage, type TabSummary } from "../../shared/ipc";
import { t } from "./ui-text";
import { conversations } from "./conversations";
import type { SettingsSectionRequest } from "./SettingsPage";
import type { WorkspacePageContribution } from "./product-plugin-host/ProductUi";

export function useInternalPages({ tabs, activePage, closeOverlay, setFindOpen, setPluginError }: {
  tabs: TabSummary[];
  activePage: InternalPage | undefined;
  closeOverlay: (restore?: boolean) => void;
  setFindOpen: (open: boolean) => void;
  setPluginError: (message: string) => void;
}) {
  const [sectionRequest, setSectionRequest] = useState<{ tabId: string } & SettingsSectionRequest>();

  const openSettings = useCallback((section?: SettingsSectionRequest["section"]) => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.settings.open().then((tabId) => {
      if (section) setSectionRequest((request) => ({ tabId, section, sequence: (request?.sequence ?? 0) + 1 }));
    }).catch(() => setPluginError(t("无法打开设置，请重试", "Settings could not be opened. Try again")));
  }, [closeOverlay, setFindOpen, setPluginError]);

  const openDownloads = useCallback(() => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.downloads.openTab().catch(() => setPluginError(t("无法打开下载记录，请重试", "Downloads could not be opened. Try again")));
  }, [closeOverlay, setFindOpen, setPluginError]);

  const openHistory = useCallback(() => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.browserHistory.openTab().catch(() => setPluginError(t("无法打开历史记录，请重试", "History could not be opened. Try again")));
  }, [closeOverlay, setFindOpen, setPluginError]);

  const openExtensions = useCallback(() => {
    closeOverlay(false);
    setFindOpen(false);
    void window.piBrowser.chromeExtensions.openTab().catch(() => setPluginError(t("无法打开扩展管理页，请重试", "Extensions could not be opened. Try again")));
  }, [closeOverlay, setFindOpen, setPluginError]);

  const openWorkbenchPage = async (destination: WorkspacePageContribution) => {
    setFindOpen(false);
    try {
      const current = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
      const tabId = current
        ? await window.piBrowser.tabs.navigate(INTERNAL_PAGES[destination.page].url).then(() => current.id)
        : await destination.open();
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

  const openWorkspaceTab = async () => {
    const current = tabs.find((tab) => tab.active);
    if (!activePage || !current) return window.piBrowser.tabs.openWorkspace();
    await window.piBrowser.tabs.navigate("about:blank");
    return { id: current.id };
  };

  const openWorkspaceConversation = async (id: string) => {
    const conversation = await window.piBrowser.history.get(id);
    if (!conversation) throw new Error(t("这次运行已不在历史记录中。", "This run is no longer in history."));
    const tab = await openWorkspaceTab();
    conversations.loadFromHistory(conversation, tab.id);
  };

  const returnToWorkspace = (keepNavigation = false) => {
    // A page that keeps the navigation (Tabbit's 项目) leaves the column as the user has it.
    if (!keepNavigation) closeOverlay(false);
    const current = tabs.find((tab) => tab.active);
    if (activePage && current) {
      void window.piBrowser.tabs.navigate("about:blank").catch(() => setPluginError(t("无法打开首页", "Home could not be opened")));
      return;
    }
    const home = tabs.find((tab) => !tab.fromPage && !tab.taskRole && !tab.taskOperating && tab.url === "about:blank");
    const action = home ? window.piBrowser.tabs.activate(home.id) : window.piBrowser.tabs.openWorkspace();
    void action.catch(() => setPluginError(t("无法打开首页", "Home could not be opened")));
  };

  return { sectionRequest, openSettings, openDownloads, openHistory, openExtensions, openWorkbenchPage, openWorkspaceTab, openWorkspaceConversation, returnToWorkspace };
}
