// The browser's own saved data: visited pages and bookmarks, with the native menus the bookmarks bar opens.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain } from "electron";
import { IPC } from "../../shared/ipc";
import { favicons } from "../favicons";
import { finitePoint } from "../shell-input";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type BrowserDataIpcHost = Pick<ShellApp, "bookmarks" | "history" | "popupBookmarkFolder" | "popupBookmarkItemMenu" | "shellFor">;

export function registerBrowserDataIpc(shellApp: BrowserDataIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.BROWSER_HISTORY_LIST, () => shellApp.history.list());
  ipcMain.handle(IPC.BROWSER_HISTORY_REMOVE, (_e, id: number) => shellApp.history.remove(Number(id)));
  ipcMain.handle(IPC.BROWSER_HISTORY_CLEAR, () => shellApp.history.clear());
  ipcMain.handle(IPC.BROWSER_HISTORY_OPEN_TAB, perWindow((s) => s.tabs.openInternalPage("history")));
  ipcMain.handle(IPC.BROWSER_HISTORY_RELOAD, perWindow((s, tabId) => s.win.webContents.send(IPC.BROWSER_HISTORY_RELOAD, tabId)));
  ipcMain.handle(IPC.BOOKMARKS_LIST, () => shellApp.bookmarks.list());
  ipcMain.handle(IPC.BOOKMARKS_ADD, (_e, title: string, url: string, favicon: string | null) =>
    // A tab's icon address only means something while its bytes are cached, so a bookmark keeps
    // the bytes instead of the address (favicons.ts).
    shellApp.bookmarks.add(String(title), String(url), favicon ? favicons.selfContained(String(favicon)) : null),
  );
  ipcMain.handle(IPC.BOOKMARKS_REMOVE, (_e, id: number) => shellApp.bookmarks.remove(Number(id)));
  // The bookmarks bar sits above the page views, so its menus are native menus the main process opens.
  ipcMain.handle(IPC.BOOKMARKS_POPUP_FOLDER, perWindow((s, id: unknown, x: unknown, y: unknown, onlyIds: unknown) => {
      const at = finitePoint(x, y);
      const ids = Array.isArray(onlyIds) && onlyIds.every((value) => typeof value === "number") ? onlyIds : null;
      if (!at || (id !== null && typeof id !== "number")) return;
      shellApp.popupBookmarkFolder(s, typeof id === "number" ? id : null, at[0], at[1], ids);
  }));
  ipcMain.handle(IPC.BOOKMARKS_POPUP_ITEM_MENU, perWindow((s, id: unknown, x: unknown, y: unknown) => {
      const at = finitePoint(x, y);
      if (typeof id !== "number" || !at) return;
      shellApp.popupBookmarkItemMenu(s, id, at[0], at[1]);
  }));
}
