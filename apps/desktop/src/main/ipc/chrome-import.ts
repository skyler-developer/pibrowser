// Importing a Chrome profile (ADR 0026); a temporary window has no profile to fill and is refused.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain } from "electron";
import { IPC, type ChromeImportOptions } from "../../shared/ipc";
import { type Shell } from "../shell";
import { mainFrameShell } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type ChromeImportIpcHost = Pick<ShellApp, "chromeImport" | "shellFor">;

export function registerChromeImportIpc(shellApp: ChromeImportIpcHost): void {
  const pluginWindow = (event: Electron.IpcMainInvokeEvent) => mainFrameShell(shellApp, event);
  const importWindow = (event: Electron.IpcMainInvokeEvent): Shell => {
    const owner = pluginWindow(event);
    if (owner.temporary) throw new Error("临时窗口不能导入 Chrome 数据");
    return owner;
  };
  ipcMain.handle(IPC.CHROME_IMPORT_SCAN, (event) => {
    importWindow(event);
    return shellApp.chromeImport.scan();
  });
  ipcMain.handle(IPC.CHROME_IMPORT_PREVIEW, async (event, profileId: unknown) => {
    importWindow(event);
    if (typeof profileId !== "string") throw new Error("无效的 Chrome 配置文件");
    return shellApp.chromeImport.preview(profileId);
  });
  ipcMain.handle(IPC.CHROME_IMPORT_RUN, async (event, profileId: unknown, options: unknown) => {
    const owner = importWindow(event);
    if (typeof profileId !== "string") throw new Error("无效的 Chrome 配置文件");
    const raw = (options ?? {}) as Record<string, unknown>;
    const parsed: ChromeImportOptions = { bookmarks: raw.bookmarks === true, history: raw.history === true, cookies: raw.cookies === true, extensions: raw.extensions === true };
    if (!parsed.bookmarks && !parsed.history && !parsed.cookies && !parsed.extensions) throw new Error("请选择至少一项要导入的内容");
    if (owner.win.isDestroyed()) throw new Error("窗口已关闭");
    return shellApp.chromeImport.run(owner.win, profileId, parsed);
  });
  ipcMain.handle(IPC.CHROME_IMPORT_DISMISS_PROMPT, (event) => {
    importWindow(event);
    shellApp.chromeImport.dismissPrompt();
  });
}
