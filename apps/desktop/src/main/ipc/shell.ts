// The shell's own surfaces: local reference paths, the replay export, screen capture, the element picker, tooltips, native menus and the window layout.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, dialog, shell } from "electron";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { IPC, clampPanelWidth, parseShellTooltipState } from "../../shared/ipc";
import { clampHistoryColumnWidth } from "../../shared/history-column";
import { t } from "../ui-text";
import { isElementPickId } from "../prompt-references";
import { replayFileName, replayHtml } from "../replay-export-file";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type ShellIpcHost = Pick<ShellApp, "areaCapture" | "captureArea" | "floatingPanelTransfer" | "floatingPanels" | "hideTooltipFor" | "historyColumnWidthSaveTimer" | "layoutState" | "openFloatingPanel" | "panelMaxWidth" | "panelWidthSaveTimer" | "popupBrowserMenu" | "popupProductMenu" | "popupTabMenu" | "settleFloatingPanel" | "settings" | "settingsStore" | "settingsUpdates" | "shellFor" | "shells" | "showTooltipFor" | "togglePanel">;

export function registerShellIpc(shellApp: ShellIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.SHELL_PICK_REFERENCE_PATHS, perWindow(async (s, kind) => {
    if (kind !== "file" && kind !== "folder") throw new Error("无效的本地引用类型");
    const result = await dialog.showOpenDialog(s.win, {
      properties: kind === "file" ? ["openFile", "multiSelections"] : ["openDirectory"],
    });
    return result.canceled ? [] : result.filePaths;
  }));
  // The replay export (PRD §10 第 78 项): the renderer renders the conversation, the shell decides
  // where it lands. Name and document are validated before the dialog, so a bad export never asks.
  ipcMain.handle(IPC.SHELL_SAVE_REPLAY, perWindow(async (s, rawName, rawHtml) => {
    const replay = replayHtml(rawHtml);
    if (!replay.ok) throw new Error(replay.reason === "too-large"
      ? t("回放文件超过 64 MB，无法保存。", "The replay is over 64 MB and cannot be saved.")
      : t("回放文件不是有效的文本，无法保存。", "The replay is not valid text and cannot be saved."));
    const name = replayFileName(rawName, t("回放", "replay"));
    const { canceled, filePath } = await dialog.showSaveDialog(s.win, {
      title: t("导出回放", "Export replay"),
      defaultPath: join(shellApp.settings.workspaceDir, name),
      filters: [{ name: "HTML", extensions: ["html"] }],
    });
    if (canceled || !filePath) return { saved: false };
    writeFileSync(filePath, replay.html, { mode: 0o644 });
    shell.showItemInFolder(filePath);
    return { saved: true, path: filePath };
  }));
  ipcMain.handle(IPC.SHELL_CAPTURE_AREA, (event, tabId: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return { kind: "unavailable" };
    return shellApp.captureArea(shellApp.shellFor(event.sender.id), tabId, shellApp.floatingPanels.has(event.sender.id));
  });
  ipcMain.handle(IPC.SHELL_PICK_PAGE_ELEMENT, (event, tabId: unknown, requestId: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame || typeof tabId !== "string" || !isElementPickId(requestId)) return { kind: "unavailable" };
    const owner = shellApp.shellFor(event.sender.id);
    const floating = shellApp.floatingPanels.get(event.sender.id);
    const ownerHasFocus = owner.win.isFocused() || floating?.record.win.isFocused();
    if ((!owner.panelVisible && !floating) || !ownerHasFocus || shellApp.areaCapture.isOpen || !owner.elementPicker) return { kind: "unavailable" };
    owner.browserMenu?.close();
    owner.statusBubble?.hide();
    owner.tooltip?.hide();
    owner.translate?.dismissSelection();
    return owner.elementPicker.open(tabId, requestId);
  });
  ipcMain.on(IPC.SHELL_CANCEL_PAGE_ELEMENT_PICK, (event, requestId: unknown, restoreFocus: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame || !isElementPickId(requestId)) return;
    shellApp.shells.get(event.sender.id)?.elementPicker?.cancel(requestId, restoreFocus === true);
  });
  ipcMain.handle(IPC.SHELL_TOOLTIP_SHOW, (event, input) => {
    const state = parseShellTooltipState(input);
    if (!state) console.error("shell tooltip: invalid state from the shell renderer");
    return state ? shellApp.showTooltipFor(event.sender.id, state) : false;
  });
  ipcMain.on(IPC.SHELL_TOOLTIP_HIDE, (event) => { shellApp.hideTooltipFor(event.sender.id); });
  ipcMain.handle(IPC.SHELL_SET_TAB_TITLE, perWindow((s, tabId, title) => {
    if (typeof tabId === "string" && (typeof title === "string" || title === null)) s.tabs.setSessionTitle(tabId, title);
  }));

  ipcMain.handle(IPC.SHELL_POPUP_TAB_MENU, perWindow((s, id, items) => shellApp.popupTabMenu(s, String(id), items)));
  ipcMain.handle(IPC.SHELL_POPUP_PRODUCT_MENU, perWindow((s, request) => shellApp.popupProductMenu(s, request)));
  ipcMain.handle(IPC.SHELL_POPUP_BROWSER_MENU, perWindow((s, right, bottom, focusLast, canFindInPage, pointerOpen) => shellApp.popupBrowserMenu(s, right, bottom, focusLast, canFindInPage, pointerOpen)));
  ipcMain.handle(IPC.SHELL_DISMISS_BROWSER_MENU, perWindow((s, restore) => s.browserMenu?.close(restore === true ? "restore-focus" : null)));
  ipcMain.handle(IPC.SHELL_GET_LAYOUT, perWindow((s) => shellApp.layoutState(s)));
  ipcMain.handle(IPC.SHELL_SET_RAIL_COLLAPSED, perWindow((s, collapsed) => {
    s.railCollapsed = Boolean(collapsed);
    s.tabs.layout();
    s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, shellApp.layoutState(s));
  }));
  ipcMain.handle(IPC.SHELL_SET_PANEL_WIDTH, perWindow((s, width) => {
    if (typeof width !== "number" || !Number.isFinite(width)) return;
    // A drag during a show/hide transition wins: drop the transition so it cannot fight the drag.
    if (s.panelAnim) {
      clearInterval(s.panelAnim.timer);
      s.panelAnim = null;
    }
    const clamped = clampPanelWidth(width, shellApp.panelMaxWidth(s));
    if (clamped === shellApp.settings.panelWidth) {
      s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, shellApp.layoutState(s));
      return;
    }
    shellApp.settings.panelWidth = clamped;
    if (shellApp.panelWidthSaveTimer) clearTimeout(shellApp.panelWidthSaveTimer);
    // The timer saves whatever shellApp.settings holds when it fires, so a queued settings write
    // that snapshots the object in between still carries this width. The save itself joins the
    // settings queue, so it runs after the writes already submitted instead of beside them, and
    // a failed save is logged like the other fire-and-forget settings writes instead of escaping
    // the timer callback as an uncaught exception.
    shellApp.panelWidthSaveTimer = setTimeout(() => {
      void shellApp.settingsUpdates.run(async () => shellApp.settingsStore.save(shellApp.settings))
        .catch((error) => console.warn("[settings] failed to save the panel width:", error));
    }, 300);
    // The preference is shared, but each window clamps it to its own bounds.
    for (const shell of shellApp.shells.values()) {
      shell.tabs.layout();
      shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, shellApp.layoutState(shell));
    }
  }));
  ipcMain.handle(IPC.SHELL_TOGGLE_PANEL, perWindow((s, animate) => shellApp.togglePanel(s, animate !== false)));
  ipcMain.handle(IPC.SHELL_OPEN_FLOATING_PANEL, perWindow((s, transfer) => shellApp.openFloatingPanel(s, transfer)));
  ipcMain.handle(IPC.SHELL_FLOATING_PANEL_STATE, (event) => shellApp.floatingPanelTransfer(event.sender.id));
  ipcMain.handle(IPC.SHELL_ATTACH_FLOATING_PANEL, (event, transfer) => shellApp.settleFloatingPanel(event.sender.id, transfer, true));
  ipcMain.handle(IPC.SHELL_CLOSE_FLOATING_PANEL, (event, transfer) => shellApp.settleFloatingPanel(event.sender.id, transfer, false));
  ipcMain.handle(IPC.SHELL_SET_HISTORY_COLUMN_WIDTH, perWindow((_s, width) => {
    shellApp.settings.historyColumnWidth = clampHistoryColumnWidth(width);
    if (shellApp.historyColumnWidthSaveTimer) clearTimeout(shellApp.historyColumnWidthSaveTimer);
    // Debounced and queued like the panel width above.
    shellApp.historyColumnWidthSaveTimer = setTimeout(() => {
      void shellApp.settingsUpdates.run(async () => shellApp.settingsStore.save(shellApp.settings))
        .catch((error) => console.warn("[settings] failed to save the history column width:", error));
    }, 300);
  }));
  ipcMain.handle(IPC.SHELL_WINDOW_CONTROL, perWindow((s, action) => {
    const value = String(action);
    if (value === "close") s.win.close();
    else if (value === "minimize") s.win.minimize();
    else if (value === "toggleFullScreen") s.win.setFullScreen(!s.win.isFullScreen());
    else throw new Error(`unknown window control: ${value}`);
  }));
}
