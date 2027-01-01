// The downloads tab and the per-item actions of a finished or running download.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, shell, app } from "electron";
import { mkdirSync } from "node:fs";
import { IPC } from "../../shared/ipc";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type DownloadsIpcHost = Pick<ShellApp, "downloadAction" | "downloads" | "shellFor">;

export function registerDownloadsIpc(shellApp: DownloadsIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.DOWNLOADS_OPEN_TAB, perWindow((s) => s.tabs.openInternalPage("downloads")));
  ipcMain.handle(IPC.DOWNLOADS_OPEN_FOLDER, perWindow(async () => {
    const folder = app.getPath("downloads");
    mkdirSync(folder, { recursive: true });
    if (await shell.openPath(folder)) throw new Error("Could not open downloads folder");
  }));
  ipcMain.handle(IPC.DOWNLOADS_CLEAR_FINISHED, perWindow(() => shellApp.downloads.clearFinished()));
  ipcMain.handle(IPC.DOWNLOADS_LIST, () => shellApp.downloads.list());
  ipcMain.handle(IPC.DOWNLOADS_ACTION, perWindow((_s, id, action) => shellApp.downloadAction(Number(id), String(action))));
}
