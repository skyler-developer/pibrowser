// The settings page: reading and saving settings, the theme, provider keys, the model catalog and clearing browsing data.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, dialog, session, nativeTheme } from "electron";
import { IPC } from "../../shared/ipc";
import { isThemePreference } from "../settings";
import { resolveDiscoverRequest } from "../discovery-request";
import { MAIN_PARTITION } from "../shell";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type SettingsIpcHost = Pick<ShellApp, "layoutState" | "publishSettingsChange" | "rebuildMenu" | "refreshAgentSettings" | "settings" | "settingsStore" | "settingsUpdates" | "settingsView" | "shells" | "syncExternalAgentCli" | "shellFor">;

export function registerSettingsIpc(shellApp: SettingsIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.SETTINGS_OPEN, perWindow((s) => s.tabs.openInternalPage("settings")));
  ipcMain.handle(IPC.SETTINGS_GET, () => shellApp.settingsView());
  ipcMain.handle(IPC.SETTINGS_SAVE, perWindow((s, next, expect) => shellApp.settingsUpdates.run(async () => {
    const previousMode = shellApp.settings.defaultMode;
    shellApp.settings = shellApp.settingsStore.update(shellApp.settings, next, expect, { ...(s.pickedWorkspaceDir !== undefined ? { pickedWorkspaceDir: s.pickedWorkspaceDir } : {}) });
    s.pickedWorkspaceDir = undefined;
    shellApp.rebuildMenu();
    // A changed default mode applies to every window's new conversations now (the settings page's
    // defaults are for new tasks); a save that leaves it alone keeps each window's composer choice.
    if (shellApp.settings.defaultMode !== previousMode) for (const shell of shellApp.shells.values()) shell.agent.setMode(shellApp.settings.defaultMode);
    // The settings page can change the tab layout, which moves every window's page area.
    for (const shell of shellApp.shells.values()) {
      shell.elementPicker?.update();
      shell.tabs.layout();
      shell.translate?.preferencesChanged();
      shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, shellApp.layoutState(shell));
    }
    // The external CLI switch (ADR 0028) starts/stops the control plane immediately.
    await shellApp.syncExternalAgentCli();
    shellApp.publishSettingsChange();
    await shellApp.refreshAgentSettings();
  })));
  ipcMain.handle(IPC.SETTINGS_SET_THEME, (_e, theme: unknown) => {
    if (!isThemePreference(theme)) throw new Error("Invalid theme preference");
    return shellApp.settingsUpdates.run(async () => {
      if (theme === shellApp.settings.theme) return;
      const next = { ...shellApp.settings, theme };
      shellApp.settingsStore.save(next);
      shellApp.settings = next;
      nativeTheme.themeSource = theme;
      for (const { win } of shellApp.shells.values()) win.webContents.send(IPC.SETTINGS_THEME_CHANGED, theme);
    });
  });
  ipcMain.handle(IPC.SETTINGS_SET_KEY, (_e, providerId: unknown, key: unknown) => shellApp.settingsUpdates.run(async () => {
    if (typeof providerId !== "string" || !providerId || providerId.length > 64) throw new Error("无效的供应商 ID");
    if (typeof key !== "string" || !key) throw new Error("无效的 API Key");
    const result = await shellApp.settingsStore.saveApiKey(providerId, key.trim());
    shellApp.publishSettingsChange();
    await shellApp.refreshAgentSettings();
    return result;
  }));
  ipcMain.handle(IPC.SETTINGS_CLEAR_KEY, (_e, providerId: unknown) => shellApp.settingsUpdates.run(async () => {
    if (typeof providerId !== "string" || !providerId || providerId.length > 64) throw new Error("无效的供应商 ID");
    await shellApp.settingsStore.clearApiKey(providerId);
    shellApp.publishSettingsChange();
    await shellApp.refreshAgentSettings();
  }));
  ipcMain.handle(IPC.SETTINGS_MODEL_CATALOG, perWindow(async (s) => ({ providers: await s.agent.modelCatalog() })));
  ipcMain.handle(IPC.SETTINGS_DISCOVER_MODELS, perWindow(async (s, request: unknown) =>
    s.agent.discoverModels(await resolveDiscoverRequest(request, {
      customProviders: shellApp.settings.customProviders,
      loadApiKey: (providerId) => shellApp.settingsStore.loadApiKey(providerId),
    }))));
  ipcMain.handle(IPC.SETTINGS_CLEAR_DATA, async () => {
    await session.fromPartition(MAIN_PARTITION).clearStorageData();
    await session.fromPartition(MAIN_PARTITION).clearCache();
  });
  ipcMain.handle(IPC.SETTINGS_PICK_DIR, perWindow(async (s) => {
    s.pickedWorkspaceDir = undefined;
    const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || !result.filePaths[0]) return null;
    s.pickedWorkspaceDir = result.filePaths[0];
    return s.pickedWorkspaceDir;
  }));
}
