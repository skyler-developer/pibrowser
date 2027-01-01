// Mobile pairing (ADR 0041): only a regular window's main frame manages the connection.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, clipboard } from "electron";
import { IPC } from "../../shared/ipc";
import { t } from "../ui-text";
import { regularWindow } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type CompanionIpcHost = Pick<ShellApp, "companion" | "shellFor">;

export function registerCompanionIpc(shellApp: CompanionIpcHost): void {
  const companionSettings = <T>(fn: (...args: unknown[]) => T | Promise<T>) =>
    (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => {
      regularWindow(shellApp, event, t("请在普通窗口管理手机连接。", "Manage mobile connection in a regular window."));
      return fn(...args);
    };
  ipcMain.handle(IPC.COMPANION_GET, companionSettings(() => shellApp.companion.view()));
  ipcMain.handle(IPC.COMPANION_ENABLE, companionSettings((endpoint, accessKey) => shellApp.companion.enable(endpoint, accessKey)));
  ipcMain.handle(IPC.COMPANION_DISABLE, companionSettings(() => shellApp.companion.disable()));
  ipcMain.handle(IPC.COMPANION_INVITE, companionSettings(() => shellApp.companion.invite()));
  ipcMain.handle(IPC.COMPANION_COPY_INVITE, companionSettings(() => shellApp.companion.copyInvitation((link) => clipboard.writeText(link))));
  ipcMain.handle(IPC.COMPANION_DECIDE, companionSettings((comparison, allow) => shellApp.companion.decide(comparison, allow)));
  ipcMain.handle(IPC.COMPANION_REVOKE, companionSettings((id) => shellApp.companion.revoke(id)));
}
