// Permission requests (E4) and HTTP authentication: answering, dismissing and placing the bubble.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain } from "electron";
import { IPC, type PermissionDecision } from "../../shared/ipc";
import { parsePermissionBubbleOpen } from "../shell-input";
import { PermissionPromptView } from "../permission-prompt-view";
import { decisionKeys } from "../permission-decision";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type PermissionsIpcHost = Pick<ShellApp, "closePermissionBubble" | "dropPermission" | "notifyTaskHostEvent" | "pendingAuth" | "pendingPermissions" | "permissionDecisions" | "shellFor">;

export function registerPermissionsIpc(shellApp: PermissionsIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.PERMISSION_RESPOND, (_e, id: number, decision: PermissionDecision) => {
    const pending = shellApp.pendingPermissions.get(Number(id));
    if (!pending || (decision !== "allow-once" && decision !== "allow-always" && decision !== "deny")) return;
    shellApp.pendingPermissions.delete(Number(id));
    if (decision !== "allow-once") for (const key of decisionKeys(pending.kinds, pending.permission)) shellApp.permissionDecisions.set(`${pending.origin}|${key}`, decision);
    pending.callback(decision !== "deny");
    shellApp.notifyTaskHostEvent(pending.webContentsId, { kind: "permission", state: "resolved", origin: pending.origin, detail: decision });
    // The bubble goes with its answer; the shell's chip then confirms the decision, as Chrome's does, and
    // the page gets the keyboard back.
    const shellRecord = shellApp.closePermissionBubble(pending.win, false);
    const page = shellRecord?.tabs.tab(pending.tabId)?.view.webContents;
    if (page && !page.isDestroyed() && shellRecord?.tabs.activeTabId() === pending.tabId) page.focus();
    if (!pending.win.isDestroyed()) pending.win.webContents.send(IPC.PERMISSION_BUBBLE_CLOSED, { id: Number(id), decision });
  });
  ipcMain.handle(IPC.PERMISSION_DISMISS, (_e, input: unknown) => {
    // The shell names the request and why it ended without an answer; a superseded request is not an expired one.
    const { id, reason } = (input ?? {}) as { id?: unknown; reason?: unknown };
    if (typeof id === "number" && Number.isInteger(id) && (reason === "ignored" || reason === "superseded")) shellApp.dropPermission(id, reason);
  });
  ipcMain.handle(IPC.PERMISSION_BUBBLE_OPEN, perWindow(async (s, input: unknown) => {
    const open = parsePermissionBubbleOpen(input);
    const pending = open ? shellApp.pendingPermissions.get(open.id) : undefined;
    if (!open || !pending || s.win.isDestroyed()) return false;
    // The bubble draws what the main process holds about the request, not what the shell sends.
    s.permissionPrompt ??= new PermissionPromptView({
      contentView: s.win.contentView,
      onClose: (id) => {
        if (s.win.isDestroyed()) return;
        // A bubble the user closed hands the keyboard back to the shell, whose chip stays reachable.
        s.win.webContents.send(IPC.PERMISSION_BUBBLE_CLOSED, { id });
        s.win.webContents.focus();
      },
    });
    await s.permissionPrompt.show({ id: open.id, host: pending.host, kinds: pending.kinds, permission: pending.permission }, open.x, open.y);
    return true;
  }));
  ipcMain.on(IPC.PERMISSION_BUBBLE_CLOSE, perWindow((s) => s.permissionPrompt?.close(false)));
  ipcMain.on(IPC.PERMISSION_BUBBLE_MOVE, perWindow((s, x: unknown, y: unknown) => {
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) s.permissionPrompt?.move(x, y);
  }));
  ipcMain.handle(IPC.AUTH_RESPOND, (event, id: unknown, credentials: unknown) => {
    // Only the window showing the form may answer it, with a username and a password or nothing.
    const valid = credentials === null || (Array.isArray(credentials) && credentials.length === 2 && credentials.every((entry) => typeof entry === "string"));
    const pending = typeof id === "number" ? shellApp.pendingAuth.get(id) : undefined;
    if (!pending || !valid || pending.win.webContents.id !== event.sender.id) return;
    shellApp.pendingAuth.delete(id as number);
    pending.answer(credentials as string[] | null);
    shellApp.notifyTaskHostEvent(pending.webContentsId, { kind: "http-auth", state: "resolved", detail: credentials === null ? "cancelled" : "submitted" });
  });
}
