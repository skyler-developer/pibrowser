// Tab commands: create, close, move, pin, mute, zoom, history and the omnibox navigation they share.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain } from "electron";
import { IPC } from "../../shared/ipc";
import { HOME_URL } from "../tabs";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type TabsIpcHost = Pick<ShellApp, "allowInsecureHost" | "dropTab" | "navigateFromOmnibox" | "pasteAndGo" | "shells" | "shellFor">;

export function registerTabsIpc(shellApp: TabsIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.TABS_LIST, perWindow((s) => s.tabs.list()));
  ipcMain.handle(IPC.TABS_CREATE, perWindow((s, url) => s.tabs.create(typeof url === "string" && url ? url : HOME_URL)));
  ipcMain.handle(IPC.TABS_OPEN_WORKSPACE, perWindow((s) => s.tabs.create(HOME_URL, { useNewTabOverride: false })));
  ipcMain.handle(IPC.TABS_ACTIVATE, perWindow((s, id) => s.tabs.activate(String(id))));
  ipcMain.handle(IPC.TABS_OPEN_TASK_GROUP, perWindow((s, conversationId) => {
    if (typeof conversationId !== "string" || !conversationId) throw new Error("openTaskGroupPage expects the conversation's session file");
    return s.tabs.openTaskGroupPage(conversationId);
  }));
  ipcMain.handle(IPC.TABS_CLOSE, perWindow((s, id) => s.tabs.close(String(id))));
  ipcMain.handle(IPC.TABS_NAVIGATE, perWindow((s, input, disposition) => shellApp.navigateFromOmnibox(s, String(input), disposition)));
  ipcMain.handle(IPC.TABS_DRAG_END, perWindow((s, id, x, y) => shellApp.dropTab(s, id, x, y)));
  ipcMain.handle(IPC.SHELL_PASTE_AND_GO, perWindow((s) => shellApp.pasteAndGo(s)));
  ipcMain.handle(IPC.TABS_BACK, perWindow((s) => s.tabs.back()));
  ipcMain.handle(IPC.TABS_FORWARD, perWindow((s) => s.tabs.forward()));
  ipcMain.handle(IPC.TABS_RELOAD, perWindow((s) => s.tabs.reload()));
  ipcMain.handle(IPC.TABS_ALLOW_INSECURE_HOST, (event, url) => {
    // Only the shell window whose active tab currently shows this exact bypassable certificate
    // error may grant the host (ADR 0036): no trusting arbitrary hosts off a bare URL.
    const shellRecord = [...shellApp.shells.values()].find((s) => s.win.webContents.id === event.sender.id);
    const error = shellRecord?.tabs.activeNavigationError();
    const pageUrl = String(url);
    let https = false;
    try { https = new URL(pageUrl).protocol === "https:"; } catch { /* rejected below */ }
    if (error?.certificate !== true || error.url !== pageUrl || !https) return;
    shellApp.allowInsecureHost(pageUrl);
  });
  ipcMain.handle(IPC.TABS_REOPEN_CLOSED, perWindow((s) => s.tabs.reopenClosedTab()));
  ipcMain.handle(IPC.TABS_DUPLICATE, perWindow((s, id) => s.tabs.duplicate(String(id))));
  ipcMain.handle(IPC.TABS_MOVE, perWindow((s, id, toIndex) => s.tabs.moveTab(String(id), Number(toIndex))));
  ipcMain.handle(IPC.TABS_TOGGLE_PIN, perWindow((s, id) => s.tabs.togglePin(String(id))));
  ipcMain.handle(IPC.TABS_TOGGLE_MUTE_SITE, perWindow((s, id) => s.tabs.toggleMuteSite(String(id))));
  ipcMain.handle(IPC.TABS_CLOSE_OTHERS, perWindow((s, id) => s.tabs.closeOthers(String(id))));
  ipcMain.handle(IPC.TABS_CLOSE_BELOW, perWindow((s, id) => s.tabs.closeTabsBelow(String(id))));
  ipcMain.handle(IPC.TABS_ZOOM_IN, perWindow((s) => s.tabs.zoomIn()));
  ipcMain.handle(IPC.TABS_ZOOM_OUT, perWindow((s) => s.tabs.zoomOut()));
  ipcMain.handle(IPC.TABS_ZOOM_RESET, perWindow((s) => s.tabs.zoomReset()));
}
