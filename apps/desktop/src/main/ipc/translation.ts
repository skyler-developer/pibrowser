// Browser translation: the omnibox panel, the page blocks, the preferences and the standalone quick-translation tab.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, clipboard } from "electron";
import { IPC, internalPageForUrl } from "../../shared/ipc";
import { editTranslationList, isTranslationSection, TRANSLATION_LIMIT } from "../../shared/translation";
import { blockedTaskHost } from "../../shared/blocked-host";
import { t } from "../ui-text";
import { detectTranslationLanguage } from "../translate";
import { type Shell } from "../shell";
import { finitePoint } from "../shell-input";

import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type TranslationIpcHost = Pick<ShellApp, "dismissOmniboxPopup" | "settings" | "shellFor" | "shells" | "translationCache" | "updateTranslationPreferences">;

export function registerTranslationIpc(shellApp: TranslationIpcHost): void {
  const translationWindow = (event: Electron.IpcMainInvokeEvent) => {
    const owner = shellApp.shellFor(event.sender.id);
    if (event.senderFrame !== event.sender.mainFrame || !owner.translate) throw new Error("translation requires the shell's main frame");
    return { owner, translate: owner.translate };
  };
  const quickIsOpen = (owner: Shell, id: unknown): id is string =>
    typeof id === "string" && owner.tabs.list().some((tab) => tab.id === id && tab.internalPage === "quick-translate");
  ipcMain.handle(IPC.TRANSLATION_TOGGLE_PANEL, (event, tabId: unknown, right: unknown, top: unknown) => {
    const { owner, translate } = translationWindow(event);
    const anchor = finitePoint(right, top);
    if (typeof tabId !== "string" || !anchor || owner.tabs.activeTabId() !== tabId || blockedTaskHost(owner.tabs.urlForTab(tabId), shellApp.settings.blockedSites)) return;
    owner.browserMenu?.close();
    owner.siteInfo?.close();
    owner.tooltip?.hide();
    shellApp.dismissOmniboxPopup(owner);
    translate.togglePanel(tabId, anchor[0], anchor[1]);
  });
  ipcMain.handle(IPC.TRANSLATION_CLOSE_PANEL, (event) => translationWindow(event).translate.closePanel());
  ipcMain.handle(IPC.TRANSLATION_OPEN, (event, page: unknown) => {
    const { owner } = translationWindow(event);
    if (page !== "translation" && page !== "quick-translate") throw new Error("unknown translation page");
    return owner.tabs.openInternalPage(page);
  });
  ipcMain.handle(IPC.TRANSLATION_NAVIGATE, (event, tabId: unknown, section: unknown) => {
    const { owner } = translationWindow(event);
    if (typeof tabId !== "string" || !isTranslationSection(section)) return;
    return owner.tabs.navigateTranslation(tabId, section);
  });
  ipcMain.on(IPC.TRANSLATION_RECORD_SHORTCUT, (event, active: unknown) => {
    const owner = shellApp.shells.get(event.sender.id);
    if (!owner || event.senderFrame !== event.sender.mainFrame) return;
    const tabId = owner.tabs.activeTabId();
    owner.recordingTranslationShortcut = active === true && !!tabId && internalPageForUrl(owner.tabs.urlForTab(tabId)) === "translation";
  });
  ipcMain.handle(IPC.TRANSLATION_PREFERENCES, (event) => ({ ...shellApp.settings.translation, defaultTarget: translationWindow(event).translate.defaultTarget() }));
  ipcMain.handle(IPC.TRANSLATION_SAVE_PREFERENCES, (event, update: unknown) => {
    translationWindow(event);
    return shellApp.updateTranslationPreferences(() => update);
  });
  ipcMain.handle(IPC.TRANSLATION_EDIT_LIST, (event, change: unknown) => {
    translationWindow(event);
    return shellApp.updateTranslationPreferences((current) => editTranslationList(change, current));
  });
  ipcMain.handle(IPC.TRANSLATION_CLEAR_CACHE, (event) => {
    translationWindow(event);
    shellApp.translationCache.clear();
    for (const owner of shellApp.shells.values()) owner.translate?.clearCache();
  });
  ipcMain.handle(IPC.TRANSLATION_DETECT, (event, text: unknown) => {
    translationWindow(event);
    return typeof text === "string" ? detectTranslationLanguage(text) : null;
  });
  ipcMain.handle(IPC.TRANSLATION_QUICK, (event, tabId: unknown, request: unknown) => {
    const { owner, translate } = translationWindow(event);
    if (!quickIsOpen(owner, tabId)) return { ok: false, error: t("快速翻译页已关闭", "The quick translation tab has closed") };
    return translate.quickTranslate(tabId, request, (progress) => {
      if (!owner.win.isDestroyed()) owner.win.webContents.send(IPC.TRANSLATION_QUICK_PROGRESS, progress);
    });
  });
  ipcMain.handle(IPC.TRANSLATION_QUICK_CANCEL, (event, tabId: unknown, id: unknown) => {
    const { translate } = translationWindow(event);
    if (typeof tabId === "string") translate.cancelQuick(tabId, id);
  });
  ipcMain.handle(IPC.TRANSLATION_COPY, async (event, text: unknown) => {
    translationWindow(event);
    if (typeof text !== "string" || text.length > TRANSLATION_LIMIT * 6) throw new Error("invalid translation clipboard content");
    await clipboard.writeText(text);
  });
}
