// Chrome extensions: the installed list, install, enable, uninstall, options and the Web Store tab.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, dialog } from "electron";
import { IPC } from "../../shared/ipc";
import { type Shell } from "../shell";
import { perWindowFor, mainFrameShell } from "./window";
import type { ShellApp } from "../index";
import { t } from "../ui-text";

/** What this channel group needs from the shell. */
export type ChromeExtensionsIpcHost = Pick<ShellApp, "readyExtensionHost" | "shellFor">;

export function registerChromeExtensionsIpc(shellApp: ChromeExtensionsIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  const pluginWindow = (event: Electron.IpcMainInvokeEvent) => mainFrameShell(shellApp, event);
  const extensionWindow = (event: Electron.IpcMainInvokeEvent): Shell => {
    const owner = pluginWindow(event);
    if (owner.temporary) throw new Error(t("临时窗口不加载或管理 Chrome 扩展", "Temporary windows do not load or manage Chrome extensions"));
    return owner;
  };
  ipcMain.handle(IPC.CHROME_EXTENSIONS_VIEW, async (event) => {
    const owner = pluginWindow(event);
    return (await shellApp.readyExtensionHost()).view(!owner.temporary);
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_OPEN_TAB, perWindow((s) => s.tabs.openInternalPage("extensions")));
  ipcMain.handle(IPC.CHROME_EXTENSIONS_RELOAD, perWindow((s, tabId) => s.win.webContents.send(IPC.CHROME_EXTENSIONS_RELOAD, tabId)));
  ipcMain.handle(IPC.CHROME_EXTENSIONS_INSTALL, async (event) => {
    const owner = extensionWindow(event);
    const selected = await dialog.showOpenDialog(owner.win, {
      title: t("安装 Chrome 扩展：选择包含 manifest.json 的目录", "Install Chrome extension: select a directory containing manifest.json"),
      properties: ["openDirectory"],
    });
    const path = selected.filePaths[0];
    if (selected.canceled || !path || owner.win.isDestroyed()) return null;
    const host = await shellApp.readyExtensionHost();
    const installed = await host.installUnpacked(owner.win, path);
    return installed ? host.view(true) : null;
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_ENABLE, async (event, id: unknown, enabled: unknown) => {
    extensionWindow(event);
    if (typeof enabled !== "boolean") throw new Error(t("扩展启用状态必须是布尔值", "The extension enabled state must be a boolean"));
    const host = await shellApp.readyExtensionHost();
    await host.setEnabled(id, enabled);
    return host.view(true);
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_INSTALL_STORE, async (event, id: unknown) => {
    const owner = extensionWindow(event);
    const host = await shellApp.readyExtensionHost();
    await host.installFromStore(owner.win, id);
    return host.view(true);
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_UNINSTALL, async (event, id: unknown) => {
    const owner = extensionWindow(event);
    const host = await shellApp.readyExtensionHost();
    await host.uninstall(owner.win, id);
    return host.view(true);
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_OPTIONS, async (event, id: unknown) => {
    const owner = extensionWindow(event);
    const host = await shellApp.readyExtensionHost();
    if (!owner.win.isDestroyed()) await host.openOptions(id, owner.win.id);
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_OPEN_STORE, async (event) => {
    const owner = extensionWindow(event);
    const view = await (await shellApp.readyExtensionHost()).view(true);
    if (!owner.win.isDestroyed()) await owner.tabs.create(view.storeUrl);
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_CHECK_UPDATES, async (event) => {
    extensionWindow(event);
    const host = await shellApp.readyExtensionHost();
    await host.checkForUpdates();
    return host.view(true);
  });
  ipcMain.handle(IPC.CHROME_EXTENSIONS_UPDATE, async (event, id: unknown) => {
    const owner = extensionWindow(event);
    const host = await shellApp.readyExtensionHost();
    await host.updateFromStore(owner.win, id);
    return host.view(true);
  });
}
