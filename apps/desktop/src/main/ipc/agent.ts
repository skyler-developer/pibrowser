// The agent process: prompting, the follow-up queue, cancelling, revealing a deliverable and opening a temporary window.
//
// Each group names the ShellApp members it reaches through its own host type, so a channel group
// cannot quietly depend on the rest of the shell.

import { ipcMain, shell } from "electron";
import { resolve } from "node:path";
import { IPC, type ModelProviderSettings, type AgentMode } from "../../shared/ipc";
import { t } from "../ui-text";
import { resolveAgentProvider, type AppSettings } from "../settings";
import { allowedRevealPath } from "../project-store";
import { previewLocalImage } from "../local-file-preview";
import { parsePromptImages, parsePromptMarkup } from "../prompt-images";
import { parsePromptHtmlContent, parsePromptReferences } from "../prompt-references";
import { perWindowFor } from "./window";
import type { ShellApp } from "../index";

/** What this channel group needs from the shell. */
export type AgentIpcHost = Pick<ShellApp, "openWindow" | "projects" | "resolvePromptProject" | "settings" | "settingsStore" | "shellFor" | "tasks" | "temporaryPartition">;

export function registerAgentIpc(shellApp: AgentIpcHost): void {
  const perWindow = perWindowFor(shellApp);
  ipcMain.handle(IPC.AGENT_STATE, perWindow((s) => s.agent.currentState()));
  ipcMain.handle(IPC.AGENT_MODE, perWindow((s) => s.agent.currentMode()));
  ipcMain.handle(IPC.AGENT_SET_MODE, perWindow((s, mode) => {
    if (mode !== "chat" && mode !== "local") throw new Error("无效的模式");
    s.agent.setMode(mode);
  }));
  ipcMain.handle(IPC.AGENT_RESET, perWindow((s) => s.agent.reset()));
  ipcMain.handle(IPC.AGENT_BACKENDS, perWindow((s) => s.agent.listBackends()));
  ipcMain.handle(IPC.AGENT_BACKEND_MODELS, perWindow((s, backendId) => {
    if (typeof backendId !== "string" || !backendId) throw new Error("无效的 Agent 后端");
    return s.agent.listBackendModels(backendId);
  }));
  ipcMain.handle(IPC.AGENT_PROMPT, async (event, text, options) => {
    const { agent, elementPicker, temporary } = shellApp.shellFor(event.sender.id);
    elementPicker?.cancel();
    if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options))) throw new Error("无效的任务选项");
    const raw = (options ?? {}) as Record<string, unknown>;
    if (raw.sourceDetached !== undefined && typeof raw.sourceDetached !== "boolean") throw new Error("无效的页面引用状态");
    const sourceDetached = raw.sourceDetached === true;
    const source = sourceDetached ? null : agent.captureSourceTab();
    if (raw.projectId !== undefined && raw.projectId !== null && typeof raw.projectId !== "string") throw new Error("无效的项目 ID");
    const conversation = typeof raw.conversation === "string" && raw.conversation ? resolve(raw.conversation) : undefined;
    if (raw.companionId !== undefined && typeof raw.companionId !== "string") throw new Error("无效的手机会话 ID");
    const companionId = typeof raw.companionId === "string" && raw.companionId ? raw.companionId : undefined;
    if (temporary && (companionId || (conversation && shellApp.tasks.companionForSession(conversation)))) {
      throw new Error(t("请在普通窗口继续手机会话。", "Continue mobile chats in a regular window."));
    }
    const project = typeof raw.projectId === "string" ? await shellApp.resolvePromptProject(raw.projectId, conversation) : null;
    const images = parsePromptImages(raw.images);
    const markup = parsePromptMarkup(raw.markup);
    const references = parsePromptReferences(raw.references);
    const htmlContent = parsePromptHtmlContent(raw.htmlContent);
    // The conversation's sticky mode (F5); validated like every other field at the boundary.
    const promptMode: AgentMode | undefined = raw.mode === "chat" || raw.mode === "local" ? raw.mode : undefined;
    // External Agent backend (ADR 0040): ids only; the agent process owns the CLI and its account.
    let backend: { id: string; model?: string; effort?: string } | undefined;
    const rawBackend = raw.backend as { id?: unknown; model?: unknown; effort?: unknown } | undefined;
    if (rawBackend !== undefined && rawBackend !== null) {
      if (typeof rawBackend !== "object" || Array.isArray(rawBackend)) throw new Error("无效的 Agent 后端");
      const id = typeof rawBackend.id === "string" && rawBackend.id ? rawBackend.id : undefined;
      if (!id) throw new Error("无效的 Agent 后端");
      const model = typeof rawBackend.model === "string" && rawBackend.model ? rawBackend.model : undefined;
      const effort = typeof rawBackend.effort === "string" && rawBackend.effort ? rawBackend.effort : undefined;
      backend = { id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    }
    // Only provider/model ids cross the IPC boundary; the full provider settings and the key are
    // resolved here, from the trusted settings store, never from the renderer.
    let modelOverride: { provider: ModelProviderSettings; apiKey: string } | undefined;
    const selection = raw.model as { providerId?: unknown; modelId?: unknown } | undefined;
    if (selection !== undefined && selection !== null) {
      const providerId = typeof selection.providerId === "string" ? selection.providerId : undefined;
      const modelId = typeof selection.modelId === "string" ? selection.modelId : undefined;
      if (!providerId || !modelId) throw new Error("无效的模型选择");
      const candidate: AppSettings = { ...shellApp.settings, selectedModel: { providerId, modelId } };
      const provider = resolveAgentProvider(candidate);
      const apiKey = (await shellApp.settingsStore.loadApiKey(provider.id)) ?? "";
      modelOverride = { provider, apiKey };
    }
    if (typeof text !== "string") throw new Error("任务内容须为文本");
    const typed = text;
    if (!typed.trim() && !images.length && !references.length) throw new Error("请输入任务或粘贴一张图片");
    const promptText = !typed.trim() && images.length ? images.map(({ name }) => `@${name}`).join("") : typed;
    const promptOptions = {
      ...(conversation ? { conversation } : {}),
      ...(companionId ? { companionId } : {}),
      ...(raw.continued === true ? { continued: true } : {}),
      project,
      ...(images.length ? { images, ...(markup ? { markup } : {}) } : {}),
      ...(references.length ? { references } : {}),
      ...(raw.matchReferenceUrls === true ? { matchReferenceUrls: true } : {}),
      ...(htmlContent ? { htmlContent } : {}),
      ...(modelOverride ? { modelOverride } : {}),
      ...(backend ? { backend } : {}),
      // The conversation's sticky mode (F5), validated above.
      ...(promptMode ? { mode: promptMode } : {}),
      // Goal mode (ADR 0029) is a local-mode feature; in chat mode the flag is dropped here.
      ...(raw.goal === true && promptMode === "local" ? { goal: true } : {}),
      // Renderer id of a queued follow-up; opaque and only echoed back on its events.
      ...(typeof raw.queueId === "string" && raw.queueId ? { queueId: raw.queueId } : {}),
      ...(typeof raw.afterTaskId === "string" && raw.afterTaskId ? { afterTaskId: raw.afterTaskId } : {}),
    };
    return agent.prompt(promptText, { ...promptOptions, source, sourceDetached });
  });
  ipcMain.handle(IPC.AGENT_DEQUEUE, perWindow((s, conversation, queueId) => s.agent.dequeue(String(conversation), String(queueId))));
  ipcMain.handle(IPC.AGENT_STEER, perWindow((s, conversation, queueId) => s.agent.steerQueued(String(conversation), String(queueId))));
  ipcMain.handle(IPC.AGENT_CANCEL, perWindow((s, taskId) => s.agent.cancel(String(taskId))));
  ipcMain.handle(IPC.AGENT_REVEAL, perWindow(async (s, requested) => {
    const roots = [shellApp.settings.workspaceDir, ...shellApp.projects.directories()];
    const allowed = await allowedRevealPath(String(requested), roots);
    if (!allowed) throw new Error("refusing to reveal a path outside the deliverables or project directories");
    shell.showItemInFolder(allowed);
  }));
  // The preview reads one image behind the same roots as reveal, and answers with a reason
  // instead of throwing, so the panel can say why a file has no preview.
  ipcMain.handle(IPC.AGENT_PREVIEW_FILE, perWindow((_s, requested) => {
    const roots = [shellApp.settings.workspaceDir, ...shellApp.projects.directories()];
    return previewLocalImage(requested, roots);
  }));

  // The handler result crosses IPC, so only plain data may be returned (never the shell record).
  ipcMain.handle(IPC.SHELL_NEW_TEMP_WINDOW, async () => {
    await shellApp.openWindow({ partition: shellApp.temporaryPartition() });
  });
}
