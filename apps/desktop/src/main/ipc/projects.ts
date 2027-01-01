// Local projects (ADR 0016): listing, selecting, picking a folder, registering it, pinning and removing.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, dialog } from "electron";
import { IPC } from "../../shared/ipc";
import { canonicalProjectDirectory } from "../project-store";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type ProjectsIpcHost = Pick<ShellApp, "projectPickerActive" | "projects" | "projectsView" | "publishProjects" | "shellFor">;

export function registerProjectsIpc(shellApp: ProjectsIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.PROJECTS_LIST, () => shellApp.projectsView());
  ipcMain.handle(IPC.PROJECTS_SELECT, async (_event, id: unknown) => {
    if (id !== null && typeof id !== "string") throw new Error("无效的项目 ID");
    await shellApp.projects.select(id);
    return shellApp.publishProjects();
  });
  ipcMain.handle(IPC.PROJECTS_PICK, perWindow(async (s) => {
    if (shellApp.projectPickerActive) throw new Error("正在等待选择项目文件夹，请先完成或取消当前选择。");
    shellApp.projectPickerActive = true;
    try {
      s.pickedProjectPath = undefined;
      const result = await dialog.showOpenDialog(s.win, { properties: ["openDirectory", "createDirectory"] });
      if (result.canceled || !result.filePaths[0]) return null;
      s.pickedProjectPath = await canonicalProjectDirectory(result.filePaths[0]);
      return s.pickedProjectPath;
    } finally {
      shellApp.projectPickerActive = false;
    }
  }));
  ipcMain.handle(IPC.PROJECTS_CREATE, perWindow(async (s, path: unknown) => {
    // Only the folder the native picker handed to this window may be registered; a renderer
    // message naming any other directory is refused rather than trusted as a project cwd.
    if (typeof path !== "string" || !path || path !== s.pickedProjectPath) throw new Error("请先通过目录选择器选择项目文件夹。");
    await shellApp.projects.open(path);
    // Consumed only once the folder is registered, so a failed attempt (folder removed between
    // pick and confirmation) can be retried from the trust dialog without picking again.
    s.pickedProjectPath = undefined;
    return shellApp.publishProjects();
  }));
  ipcMain.handle(IPC.PROJECTS_PIN, async (_event, id: unknown, pinned: unknown) => {
    if (typeof id !== "string" || !id) throw new Error("无效的项目 ID");
    await shellApp.projects.setPinned(id, pinned === true);
    return shellApp.publishProjects();
  });
  ipcMain.handle(IPC.PROJECTS_REMOVE, async (_event, id: unknown) => {
    if (typeof id !== "string" || !id) throw new Error("无效的项目 ID");
    await shellApp.projects.remove(id);
    return shellApp.publishProjects();
  });
  ipcMain.handle(IPC.PROJECTS_OPEN_MANAGER, perWindow((s, reuse: unknown) => s.tabs.openInternalPage("projects", { reuse: reuse === true })));
}
