import type { ProductTab, ProductTabs } from "@pibrowser/plugin-sdk";
import type { TabSummary } from "../../../shared/ipc";

function toProductTab({ id, url, title, active, pinned, loading, favicon, audible, muted, taskRole, taskGroup, taskOperating }: TabSummary): ProductTab {
  return {
    id, url, title, active, pinned, loading, favicon, audible, muted,
    ...(taskRole ? { taskRole } : {}),
    ...(taskGroup ? { taskGroup } : {}),
    ...(taskOperating ? { taskOperating } : {}),
  };
}

/** Adapt the shell bridge without passing it to the plugin. App owns the window snapshot. */
export function bindProductTabs(items: readonly TabSummary[]): ProductTabs {
  return {
    language: window.piBrowserUiLanguage,
    items: items.map(toProductTab),
    // A dropped address may be a search term, so it goes through the omnibox's resolution.
    create: async (url) => {
      if (!url) return window.piBrowser.tabs.create().then(toProductTab);
      const opened = await window.piBrowser.tabs.navigate(url, "new-tab");
      return opened ? toProductTab(opened) : window.piBrowser.tabs.create().then(toProductTab);
    },
    dragEnd: (id, x, y) => window.piBrowser.tabs.dragEnd(id, x, y),
    activate: (id) => window.piBrowser.tabs.activate(id),
    openGroup: (id) => window.piBrowser.tabs.openTaskGroupPage(id),
    close: (id) => window.piBrowser.tabs.close(id),
    move: (id, toIndex) => window.piBrowser.tabs.moveTab(id, toIndex),
    openContextMenu: (id, items) => window.piBrowser.shell.popupTabMenu(id, items),
    openMenu: (request) => window.piBrowser.shell.popupProductMenu(request),
  };
}
