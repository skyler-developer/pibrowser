// Installed plugins: the catalog, running a command, installing and enabling.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, dialog } from "electron";
import { IPC } from "../../shared/ipc";
import { type PluginResult } from "../../shared/plugins";
import { mainFrameShell } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type PluginsIpcHost = Pick<ShellApp, "pluginView" | "plugins" | "runPlugin" | "shellFor">;

export function registerPluginsIpc(shellApp: PluginsIpcHost): void {
  const pluginWindow = (event: Electron.IpcMainInvokeEvent) => mainFrameShell(shellApp, event);
  ipcMain.handle(IPC.PLUGINS_VIEW, (event) => shellApp.pluginView(pluginWindow(event)));
  ipcMain.handle(IPC.PLUGINS_RUN, (event, action: unknown, target: unknown) => shellApp.runPlugin(pluginWindow(event), action, target));
  ipcMain.handle(IPC.PLUGINS_INSTALL, async (event): Promise<PluginResult | null> => {
    const owner = pluginWindow(event);
    if (owner.temporary) return { ok: false, error: "临时窗口不支持安装插件" };
    const selected = await dialog.showOpenDialog(owner.win, { title: "安装本地插件：选择包含 plugin.json 的目录", properties: ["openDirectory"] });
    const path = selected.filePaths[0];
    return selected.canceled || !path || owner.win.isDestroyed() ? null : shellApp.plugins.install(path);
  });
  ipcMain.handle(IPC.PLUGINS_ENABLE, (event, id: unknown, enabled: unknown) => pluginWindow(event).temporary
    ? { ok: false, error: "临时窗口不能管理插件" } : shellApp.plugins.setEnabled(id, enabled));
  ipcMain.handle(IPC.PLUGINS_UNINSTALL, (event, id: unknown) => pluginWindow(event).temporary
    ? { ok: false, error: "临时窗口不能管理插件" } : shellApp.plugins.uninstall(id));
}
