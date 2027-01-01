// Stored conversations: listing, reading, starring, renaming, deleting and forking.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain } from "electron";
import { IPC } from "../../shared/ipc";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type ConversationsIpcHost = Pick<ShellApp, "companion" | "deleteConversation" | "forkConversation" | "shellFor" | "tasks">;

export function registerConversationsIpc(shellApp: ConversationsIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.HISTORY_LIST, (event) => {
    const { temporary } = shellApp.shellFor(event.sender.id);
    const items = shellApp.tasks.listConversations();
    return temporary ? items.filter(({ companion }) => !companion) : items;
  });
  ipcMain.handle(IPC.HISTORY_GET, (event, id: string) => {
    const detail = shellApp.tasks.readConversation(id);
    if (!detail) return null;
    const owner = shellApp.shellFor(event.sender.id);
    if (owner.temporary) return detail.companion ? null : detail;
    const running = owner.agent.runningTaskIds();
    const runningTaskId = detail.turns.findLast((task) => running.has(task.id) && (detail.companion || shellApp.tasks.isRemoteCompanionTask(task.id)))?.id;
    return runningTaskId ? { ...detail, runningTaskId } : detail;
  });
  ipcMain.handle(IPC.HISTORY_SET_STARRED, (_e, id: unknown, starred: unknown) => {
    shellApp.tasks.setStarred(String(id), starred === true);
  });
  ipcMain.handle(IPC.HISTORY_RENAME, (_e, id: unknown, title: unknown) => {
    if (typeof title !== "string") throw new Error("会话名称须为文本。");
    const conversationId = String(id);
    const renamed = shellApp.tasks.renameConversation(conversationId, title);
    shellApp.companion.refreshReaders(conversationId);
    return renamed;
  });
  ipcMain.handle(IPC.HISTORY_DELETE, perWindow((s, id) => shellApp.deleteConversation(String(id))));
  ipcMain.handle(IPC.HISTORY_FORK, perWindow((s, sessionFile, boundary) => {
    if (typeof sessionFile !== "string") throw new Error("无效的会话文件。");
    if (boundary === undefined) return shellApp.forkConversation(s.agent, sessionFile);
    const { taskId, before } = (boundary ?? {}) as Record<string, unknown>;
    if (typeof taskId !== "string" || !taskId || (before !== undefined && typeof before !== "boolean")) throw new Error("无效的分叉位置。");
    return shellApp.forkConversation(s.agent, sessionFile, { taskId, before });
  }));
}
