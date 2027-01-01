// The omnibox: suggestions, the suggestions view, the site-info panel, find in page and the UI language.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain } from "electron";
import { IPC } from "../../shared/ipc";
import { uiLanguage } from "../ui-text";
import { HOME_URL } from "../tabs";
import { fetchSuggestions } from "../search";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type OmniboxIpcHost = Pick<ShellApp, "history" | "omniboxSearchSuggest" | "omniboxSuggest" | "popupOmniboxMenu" | "popupReloadMenu" | "relayOmniboxPopupIntent" | "setOmniboxPopup" | "toggleSiteInfo" | "shellFor">;

export function registerOmniboxIpc(shellApp: OmniboxIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.OMNIBOX_SUGGEST, (_e, query: string) => shellApp.omniboxSuggest(String(query)));
  ipcMain.handle(IPC.OMNIBOX_SEARCH_SUGGEST, (_e, query: string) => shellApp.omniboxSearchSuggest(String(query)));
  ipcMain.handle(IPC.OMNIBOX_REMOVE_HISTORY, (_e, id: number) => shellApp.history.remove(Number(id)));
  ipcMain.handle(IPC.SHELL_NEW_TAB_SEARCH_SUGGEST, perWindow((s, tabId, draft) => {
    if (typeof draft !== "string" || draft.length > 256 || typeof tabId !== "string" || tabId !== s.tabs.activeTabId()) return [];
    if (s.tabs.urlForTab(tabId) !== HOME_URL) return [];
    return fetchSuggestions(draft, "bing", 2);
  }));
  ipcMain.handle(IPC.SHELL_POPUP_OMNIBOX_MENU, perWindow((s) => shellApp.popupOmniboxMenu(s)));
  ipcMain.handle(IPC.SHELL_POPUP_RELOAD_MENU, perWindow((s) => shellApp.popupReloadMenu(s)));
  ipcMain.handle(IPC.SHELL_TOGGLE_SITE_INFO, perWindow((s, tabId, url, x, y) => shellApp.toggleSiteInfo(s, tabId, url, x, y)));
  ipcMain.handle(IPC.SHELL_DISMISS_SITE_INFO, perWindow((s) => s.siteInfo?.close()));
  ipcMain.handle(IPC.SHELL_SET_OMNIBOX_POPUP, perWindow((s, state) => shellApp.setOmniboxPopup(s, state)));
  // A press in the suggestions view moves native keyboard focus to it; the shell keeps editing, so
  // focus goes straight back and the shell is told the blur was only that. The same holds when the
  // view of a background tab the address bar just opened takes the native focus as it attaches:
  // only that recorded bounce answers "background" — any other blur (a click in the page, a
  // switch to another window) belongs to the user and keeps its usual meaning.
  ipcMain.handle(IPC.SHELL_RESOLVE_OMNIBOX_BLUR, perWindow((s): "popup" | "background" | "other" => {
    if (!s.omniboxPopup?.state || !s.omniboxPopup.view.webContents.isFocused()) {
      const bounced = s.backgroundOpen?.bounced === true;
      s.backgroundOpen = undefined;
      return bounced ? "background" : "other";
    }
    if (!s.win.isDestroyed()) s.win.webContents.focus();
    return "popup";
  }));
  ipcMain.on(IPC.UI_LANGUAGE, (event) => { event.returnValue = uiLanguage(); });
  ipcMain.on(IPC.OMNIBOX_POPUP_HOVER, (event, version, index) => shellApp.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_HOVER, version, index));
  ipcMain.on(IPC.OMNIBOX_POPUP_CHOOSE, (event, version, index, disposition) => shellApp.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_CHOOSE, version, index, disposition));
  ipcMain.on(IPC.OMNIBOX_POPUP_REMOVE, (event, version, index) => shellApp.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_REMOVE, version, index));
  ipcMain.on(IPC.OMNIBOX_POPUP_SWITCH, (event, version, index) => shellApp.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_SWITCH, version, index));
  ipcMain.handle(IPC.TABS_FIND, perWindow((s, text, forward) => s.tabs.find(String(text), Boolean(forward))));
  ipcMain.handle(IPC.TABS_FIND_STOP, perWindow((s) => s.tabs.stopFind()));
}
