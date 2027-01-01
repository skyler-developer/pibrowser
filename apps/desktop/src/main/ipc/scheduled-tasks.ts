// The scheduled-tasks workbench; only a regular window's main frame may manage schedules.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain } from "electron";
import { IPC } from "../../shared/ipc";
import { t } from "../ui-text";
import { regularWindow } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type ScheduledTasksIpcHost = Pick<ShellApp, "runScheduledTask" | "scheduledTasks" | "shellFor">;

export function registerScheduledTasksIpc(shellApp: ScheduledTasksIpcHost): void {
  const scheduleWindow = (event: Electron.IpcMainInvokeEvent) =>
    regularWindow(shellApp, event, t("请在普通窗口管理定时任务。", "Manage scheduled tasks in a regular window."));
  ipcMain.handle(IPC.SCHEDULED_TASKS_OPEN, (event) => scheduleWindow(event).tabs.openInternalPage("scheduled-tasks"));
  ipcMain.handle(IPC.SCHEDULED_TASKS_LIST, (event) => { scheduleWindow(event); return shellApp.scheduledTasks.list(); });
  ipcMain.handle(IPC.SCHEDULED_TASKS_SAVE, (event, id: unknown, draft: unknown) => { scheduleWindow(event); shellApp.scheduledTasks.save(id, draft); });
  ipcMain.handle(IPC.SCHEDULED_TASKS_PAUSE, (event, id: unknown, paused: unknown) => { scheduleWindow(event); shellApp.scheduledTasks.setPaused(id, paused); });
  ipcMain.handle(IPC.SCHEDULED_TASKS_REMOVE, (event, id: unknown) => { scheduleWindow(event); shellApp.scheduledTasks.remove(id); });
  ipcMain.handle(IPC.SCHEDULED_TASKS_RUN, (event, id: unknown) => {
    const owner = scheduleWindow(event);
    shellApp.scheduledTasks.runNow(id, (task) => shellApp.runScheduledTask(owner, task));
  });
  ipcMain.handle(IPC.SCHEDULED_TASKS_STOP, (event, id: unknown) => { scheduleWindow(event); shellApp.scheduledTasks.stop(id); });
}
