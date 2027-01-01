// Conversation lifecycle for external Agent backends (ADR 0040). One conversation is one backend
// session plus a pi session file used as the transcript record: the backend owns the real context and
// resume cursor, the file keeps history, fork anchors and the host's per-conversation claim working
// unchanged.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { browserToolDeclarations, getProvider, listProviders, type BackendSession, type ProviderAdapter, type ProviderProbe } from "@pibrowser/external-agent";
import type { BrowserAdapter } from "@pibrowser/browser-adapter";
import { BrowserRepl } from "./browser-repl.js";
import { createExternalHost, readTabPage, type ExternalHost } from "./external-backend.js";
import { browserStateBlock, externalInstructions } from "./external-prompt.js";
import { sessionBoundary, sessionDirFor } from "./fork-session.js";
import { renderLocalReferences, renderReferences, resolveReferences, referenceSources, type ResolvedReference } from "./references.js";
import { assertConversationProject, conversationCwd } from "./working-directory.js";
import type { AgentElementReference, AgentEvent, AgentMode, AgentPageReference, AgentPrompt, AgentSettings, AgentSteer, AgentToHost, BrowserInventoryResult, TaskBrowserScope } from "./protocol.js";

export interface ExternalSessionDeps {
  send(message: AgentToHost): void;
  emit(event: AgentEvent, promptId?: number | null): void;
  adapter: BrowserAdapter;
  settings(): AgentSettings;
  agentDir: string;
  configVersion(): number;
  refreshTabs(signal?: AbortSignal): Promise<void>;
  requestInventory(promptId: number, scope: TaskBrowserScope): Promise<BrowserInventoryResult>;
  taskDir(promptId: number): string | undefined;
  sourceTab(promptId: number): { url: string; title: string } | null;
  cancelSignal(promptId: number): AbortSignal | undefined;
  registerRepl(promptId: number, repl: BrowserRepl): void;
  unregisterRepl(promptId: number): void;
  isCancelled(promptId: number): boolean;
}

export interface ExternalSessionRunner {
  prompt(message: AgentPrompt): Promise<void>;
  /** True when this runner owns the conversation and answered the request. */
  steer(request: AgentSteer): boolean;
  cancel(promptId: number): void;
  releaseIdle(): void;
  /** Drops sessions idle since before `cutoff` (epoch ms); each holds a CLI process and a port. */
  sweepIdle(cutoff: number): void;
  release(sessionFile: string): void;
  /** Marks a forked conversation file so it starts a backend session of its own. */
  markForked(sessionFile: string, mode: AgentMode): void;
  list(requestId: number): Promise<void>;
  models(requestId: number, backendId: string): Promise<void>;
  dispose(): Promise<void>;
}

interface ExternalConversation {
  backendId: string;
  adapter: ProviderAdapter;
  session: BackendSession;
  host: ExternalHost;
  sessionManager: SessionManager;
  sessionFile: string;
  mode: AgentMode;
  cwd: string;
  projectPath: string | null;
  promptId: number | null;
  lastUsed: number;
  configVersion: number;
  repl: BrowserRepl | null;
  /** The session file was continued but holds no resume cursor for this backend: another agent
   * answered it, or it is a fork, so this turn starts without the conversation's context. */
  startsWithoutContext: boolean;
}

const CURSOR_ENTRY = "pibrowser.external-agent.session";
const FORK_ENTRY = "pibrowser.external-agent.forked";
const REPLY_ENTRY = "pibrowser.external-agent.reply";
type TranscriptMessage = Parameters<SessionManager["appendMessage"]>[0];

/** The backend's own session could not be started at all (its CLI is missing or too old, spawn or
 * handshake failed). The panel has no Agent control to fix that from, so the message says where the
 * connection is checked and where another agent is chosen. */
class BackendStartError extends Error {}

/** Where the user checks a backend's connection and picks another agent; the panel's composer has
 * no Agent control (2026-12-28). */
const BACKEND_SETTINGS_HINT = "若这个 Agent 已不可用，可在设置 → AI 与 Agent → Agent 后端 里检查连接或切回内置 Agent";

/** A backend-side failure carries the way to its settings row; the panel cannot offer one itself. */
function withSettingsHint(reason: string): string {
  return `${reason}（${BACKEND_SETTINGS_HINT}）`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readResumeCursor(sessionManager: SessionManager, backendId: string): string | null {
  const entries = sessionManager.getEntries();
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
    // A fork copies the source's entries; its own backend session must start fresh, or two
    // conversations would drive the same CLI session.
    if (entry?.type === "custom" && entry.customType === FORK_ENTRY) return null;
    if (entry?.type !== "custom" || entry.customType !== CURSOR_ENTRY || !isRecord(entry.data)) continue;
    if (entry.data.backend !== backendId || typeof entry.data.resumeCursor !== "string") continue;
    return entry.data.resumeCursor;
  }
  return null;
}

function contextBlocks(sourcePage: AgentPrompt["sourcePage"], references: readonly ResolvedReference[]): { referenceBlock: string; sourceBlock: string } {
  const referenceBlock = renderReferences(references);
  const sourceBlock = sourcePage
    ? `Original tab for this turn (metadata): ${JSON.stringify({ title: sourcePage.title, url: sourcePage.url })}. The user's wording like 当前页面 or 'this page' names this tab, never a page the task opened.`
    : "";
  return { referenceBlock, sourceBlock };
}

function imageExtension(mimeType: string): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "png";
}

export function createExternalSessionRunner(deps: ExternalSessionDeps): ExternalSessionRunner {
  const conversations = new Map<string, ExternalConversation>();

  const disposeConversation = async (conversation: ExternalConversation, notify: boolean) => {
    conversations.delete(conversation.sessionFile);
    await conversation.session.dispose().catch(() => {});
    if (!notify || !conversation.sessionFile) return;
    try {
      deps.send({ type: "conversations.released", sessionFiles: [conversation.sessionFile] });
    } catch {
      // The host is gone: the release notice has nowhere to go.
      console.warn("[external-session] could not announce the released conversation: the host is gone");
    }
  };

  const open = async (backendId: string, mode: AgentMode, conversationFile: string | undefined, projectPath: string | undefined, model?: string, effort?: string): Promise<ExternalConversation> => {
    const existing = conversationFile ? conversations.get(conversationFile) : undefined;
    if (existing && existing.promptId !== null) throw new Error("该会话正在执行上一个任务，请等它结束或先停止后再发送");
    if (existing) assertConversationProject(existing.projectPath, projectPath);
    // A session whose process or transport is gone (a hard stop, a crashed CLI) cannot take another
    // prompt: it is dropped here so this message opens a fresh one from the recorded cursor.
    if (existing && existing.mode === mode && existing.backendId === backendId && existing.session.alive) {
      existing.lastUsed = Date.now();
      return existing;
    }
    if (existing) await disposeConversation(existing, false);
    const adapter = getProvider(backendId);
    if (!adapter) throw new Error(`未找到外部 Agent 后端 ${backendId}。`);
    const settings = deps.settings();
    const cwd = conversationCwd(mode, projectPath, settings.workspaceDir, deps.agentDir);
    if (projectPath) {
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error("项目目录不存在或不可用，请重新选择。");
    } else mkdirSync(cwd, { recursive: true });
    const sessionDir = sessionDirFor(deps.agentDir, mode);
    mkdirSync(sessionDir, { recursive: true });
    const sessionManager = conversationFile ? SessionManager.open(conversationFile, sessionDir, cwd) : SessionManager.create(cwd, sessionDir);
    const conversation: ExternalConversation = {
      backendId,
      adapter,
      session: null as unknown as BackendSession,
      host: null as unknown as ExternalHost,
      sessionManager,
      sessionFile: sessionManager.getSessionFile() || conversationFile || "",
      mode,
      cwd,
      projectPath: projectPath ?? null,
      promptId: null,
      lastUsed: Date.now(),
      configVersion: deps.configVersion(),
      repl: null,
      startsWithoutContext: false,
    };
    conversation.host = createExternalHost({
      promptId: () => conversation.promptId,
      repl: () => conversation.repl,
      tabs: () => {
        const active = deps.adapter.activeTab()?.id ?? null;
        return deps.adapter.tabs().map((tab) => ({ id: tab.id, url: tab.url, title: tab.title, active: tab.id === active }));
      },
      readPage: (tabId, signal) => readTabPage(deps.adapter, tabId, { blockedSites: deps.settings().blockedSites, ...(signal ? { signal } : {}) }),
      emit: (event) => deps.emit(event, conversation.promptId),
      policy: mode === "local" ? "workspace" : "read-only",
    });
    const cursor = readResumeCursor(sessionManager, backendId);
    conversation.startsWithoutContext = Boolean(conversationFile) && !cursor;
    try {
      conversation.session = await adapter.start({
        cwd,
        policy: mode === "local" ? "workspace" : "read-only",
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(cursor ? { resumeCursor: cursor } : {}),
        instructions: { developer: externalInstructions(mode, settings.blockedSites) },
        tools: browserToolDeclarations(mode),
      }, conversation.host);
    } catch (error) {
      throw new BackendStartError(String((error as Error)?.message ?? error));
    }
    conversations.set(conversation.sessionFile, conversation);
    return conversation;
  };

  const prompt = async (message: AgentPrompt): Promise<void> => {
    const backend = message.backend;
    if (!backend) throw new Error("外部 Agent 提示缺少后端信息。");
    const promptId = message.id;
    let conversation: ExternalConversation | null = null;
    let terminal: Extract<AgentEvent, { kind: "done" | "cancelled" | "error" }>;
    let announced = false;
    let startLeaf: string | null = null;
    /** The failure came from the backend itself (its turn failed), not from the host. */
    let backendTurnFailure = false;
    try {
      conversation = await open(backend.id, message.mode, message.conversation, message.projectPath, backend.model, backend.effort);
      conversation.promptId = promptId;
      if (conversation.startsWithoutContext) {
        // The transcript in this file belongs to another agent, or to a fork whose backend session
        // must not be shared: say that the turn starts fresh instead of letting the user believe
        // the history carried over.
        deps.emit({ kind: "notice", text: `${conversation.adapter.displayName} 在这段对话里没有可续写的上下文，本次从新会话开始。`, tone: "warning" }, promptId);
        // Said once: the session this turn opened is the context the next turn continues.
        conversation.startsWithoutContext = false;
      }
      await deps.refreshTabs(deps.cancelSignal(promptId)).catch(() => {});

      if (message.mode === "local") {
        const taskDir = deps.taskDir(promptId);
        if (taskDir) {
          mkdirSync(taskDir, { recursive: true });
          const repl = new BrowserRepl({
            taskDir,
            source: () => deps.sourceTab(promptId),
            ...(deps.cancelSignal(promptId) ? { signal: deps.cancelSignal(promptId) } : {}),
            onTrace: (trace) => deps.emit({ kind: "browser-trace", trace }, promptId),
            onFinish: () => deps.send({ type: "task.browser.finish", id: promptId }),
            taskTransport: {
              send: (connection, scope, payload) => deps.send({ type: "task.browser.command", id: promptId, connection, scope, message: payload }),
              inventory: (scope) => deps.requestInventory(promptId, scope),
              close: (connection) => deps.send({ type: "task.browser.close", id: promptId, connection }),
            },
          });
          conversation.repl = repl;
          deps.registerRepl(promptId, repl);
        }
      }

      const signal = deps.cancelSignal(promptId);
      const pages = message.references?.filter((reference): reference is AgentPageReference | AgentElementReference => reference.type !== "file" && reference.type !== "folder");
      const references = pages?.length
        ? await resolveReferences(deps.adapter, pages, { blockedSites: deps.settings().blockedSites, ...(signal ? { signal } : {}) })
        : [];
      const { referenceBlock, sourceBlock } = contextBlocks(message.sourcePage, references);
      deps.emit({ kind: "sources", sources: referenceSources(references) }, promptId);
      const localBlock = message.mode === "local" ? renderLocalReferences(message.references ?? []) : "";
      const continuation = message.continued ? "\n\n(Note: this continues an earlier conversation.)" : "";
      const active = deps.adapter.activeTab()?.id ?? null;
      const state = browserStateBlock(deps.adapter.tabs().map((tab) => ({ id: tab.id, url: tab.url, title: tab.title, active: tab.id === active })));

      const images: { path: string; detail: "auto" }[] = [];
      let imageNote = "";
      const taskDir = deps.taskDir(promptId);
      if (message.images?.length) {
        if (taskDir) {
          message.images.forEach((image, index) => {
            const path = join(taskDir, `prompt-image-${index + 1}.${imageExtension(image.mimeType)}`);
            writeFileSync(path, Buffer.from(image.data, "base64"));
            images.push({ path, detail: "auto" });
          });
        } else imageNote = `\n\n(Note: ${message.images.length} attached image(s) could not be passed to this agent.)`;
      }

      const fullText = [message.text + continuation + imageNote, sourceBlock, referenceBlock, localBlock, state].filter(Boolean).join("\n\n");
      startLeaf = sessionBoundary(conversation.sessionManager);
      conversation.sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: fullText }], timestamp: Date.now() } as unknown as TranscriptMessage);
      if (conversation.sessionFile && existsSync(conversation.sessionFile)) {
        announced = true;
        deps.emit({ kind: "session", sessionFile: conversation.sessionFile, mode: message.mode, sessionStartId: message.conversation ? startLeaf : null }, promptId);
      }
      const model = backend.model ?? "";
      deps.emit({ kind: "model", providerId: backend.id, providerName: conversation.adapter.displayName, modelId: model || "default", modelName: model || conversation.adapter.displayName }, promptId);

      // The selection may change between turns of one conversation; every turn carries the current
      // one so a reused session never keeps an older model.
      let outcome: Awaited<ReturnType<BackendSession["prompt"]>>;
      try {
        if (deps.isCancelled(promptId)) {
          // A Stop pressed while the backend was still opening its session must not start a turn
          // nobody asked for.
          outcome = { status: "interrupted", text: "" };
        } else {
          outcome = await conversation.session.prompt({
            text: fullText,
            ...(images.length ? { images } : {}),
            ...(model ? { model } : {}),
            ...(backend.effort ? { effort: backend.effort } : {}),
            ...(signal ? { signal } : {}),
          });
        }
      } catch (error) {
        // A backend that refused the prompt (its process is gone, the turn could not start) is
        // broken: drop it so the next message opens a fresh session from the recorded cursor
        // instead of reusing a dead one.
        await disposeConversation(conversation, false);
        backendTurnFailure = true;
        throw error;
      }
      try {
        conversation.host.flush("final_answer");
      } catch {
        // The host is gone with its window: the answer cannot be delivered, but the reply and the
        // resume cursor below are still recorded for the next turn.
        console.warn("[external-session] could not deliver the final answer: the host is gone");
      }
      if (outcome.text.trim()) {
        conversation.sessionManager.appendMessage({
          role: "custom",
          customType: REPLY_ENTRY,
          content: [{ type: "text", text: outcome.text }],
          display: true,
          timestamp: Date.now(),
          details: { backend: backend.id, ...(model ? { model } : {}), status: outcome.status },
        } as unknown as TranscriptMessage);
      }
      const cursor = conversation.session.resumeCursor();
      if (cursor) conversation.sessionManager.appendCustomEntry(CURSOR_ENTRY, { backend: backend.id, resumeCursor: cursor });

      if (deps.isCancelled(promptId)) terminal = { kind: "cancelled", id: promptId, sessionFile: conversation.sessionFile };
      else if (outcome.status === "failed") terminal = { kind: "error", id: promptId, message: withSettingsHint(outcome.error ?? "外部 Agent 未能完成这一轮。") };
      else terminal = { kind: "done", id: promptId, text: outcome.text, sessionFile: conversation.sessionFile };
    } catch (error) {
      const reason = String((error as Error)?.message ?? error);
      // Assigned before the flush: the host is closed with the window, its send throws, and the
      // terminal event read below must name the failure that ended the turn instead of a ReferenceError.
      terminal = { kind: "error", id: promptId, message: error instanceof BackendStartError || backendTurnFailure ? withSettingsHint(reason) : reason };
      try {
        conversation?.host.flush("commentary");
      } catch {
        // The host is gone: nothing can receive what the turn had already said.
        console.warn("[external-session] could not flush commentary: the host is gone");
      }
    } finally {
      const repl = conversation?.repl ?? null;
      if (conversation && repl) {
        conversation.repl = null;
        await repl.finish().catch(() => {});
        deps.unregisterRepl(promptId);
      }
      if (conversation) {
        conversation.promptId = null;
        conversation.lastUsed = Date.now();
      }
    }
    if (terminal.kind !== "error" && !announced) terminal.sessionFile = "";
    const endLeaf = conversation ? sessionBoundary(conversation.sessionManager) : null;
    const sessionEndId = announced && endLeaf && endLeaf !== startLeaf ? endLeaf : undefined;
    try {
      deps.emit({ ...terminal, ...(sessionEndId ? { sessionEndId } : {}) }, promptId);
      if (message.conversation && !conversations.has(message.conversation)) deps.send({ type: "conversations.released", sessionFiles: [message.conversation] });
    } catch {
      // The host is gone: the terminal event and the release notice have nowhere to go.
      console.warn("[external-session] could not deliver the terminal event: the host is gone");
    }
    if (conversation && conversation.configVersion !== deps.configVersion()) void disposeConversation(conversation, true);
  };

  const steer = (request: AgentSteer): boolean => {
    const conversation = conversations.get(request.conversation);
    if (!conversation) return false;
    if (conversation.promptId !== request.promptId || deps.isCancelled(request.promptId)) {
      try {
        deps.send({ type: "steer.result", requestId: request.requestId, ok: false, error: "任务已结束，无法追加到当前轮次。" });
      } catch (error) {
        // The host is gone: the refusal has nowhere to go.
        console.warn("[external-session] could not deliver the steer refusal:", error);
      }
      return true;
    }
    void (async () => {
      let accepted: boolean;
      try {
        accepted = await conversation.session.steer(request.text);
      } catch (error) {
        console.warn("[external-session] the backend refused the follow-up:", error);
        accepted = false;
      }
      try {
        if (!accepted) {
          deps.send({ type: "steer.result", requestId: request.requestId, ok: false, error: "这条消息没有加入当前轮次" });
          return;
        }
        deps.emit({ kind: "steered", queueId: request.queueId, text: request.text, ...(request.htmlContent ? { htmlContent: request.htmlContent } : {}) }, request.promptId);
        deps.send({ type: "steer.result", requestId: request.requestId, ok: true });
      } catch (error) {
        // The host is gone: its emit or send throws, and neither a result nor a refusal has
        // anywhere to go. No refusal is sent in place of an accepted steer.
        console.warn("[external-session] could not deliver the steer result:", error);
      }
    })();
    return true;
  };

  return {
    prompt,
    steer,
    cancel(promptId) {
      for (const conversation of conversations.values()) {
        if (conversation.promptId === promptId) {
          void conversation.session.interrupt().catch((error: unknown) => console.warn("[external-session] could not interrupt the turn:", error));
        }
      }
    },
    releaseIdle() {
      for (const conversation of [...conversations.values()]) {
        if (conversation.promptId === null) void disposeConversation(conversation, true);
      }
    },
    sweepIdle(cutoff) {
      for (const conversation of [...conversations.values()]) {
        if (conversation.promptId === null && conversation.lastUsed < cutoff) void disposeConversation(conversation, true);
      }
    },
    release(sessionFile) {
      const conversation = conversations.get(sessionFile);
      if (conversation && conversation.promptId === null) void disposeConversation(conversation, true);
    },
    markForked(sessionFile, mode) {
      const sessionDir = sessionDirFor(deps.agentDir, mode);
      mkdirSync(sessionDir, { recursive: true });
      const manager = SessionManager.open(sessionFile, sessionDir, tmpdir());
      // Only a conversation that carries a backend cursor needs the mark: a fork without one starts
      // fresh anyway, and a fork that cannot be marked would drive the source's CLI session with it,
      // so a failure here is reported instead of swallowed.
      const carriesCursor = manager.getEntries().some((entry) => {
        const candidate = entry as { type?: unknown; customType?: unknown } | undefined;
        return candidate?.type === "custom" && candidate.customType === CURSOR_ENTRY;
      });
      if (carriesCursor) manager.appendCustomEntry(FORK_ENTRY, { at: Date.now() });
    },
    async list(requestId) {
      try {
        const backends = await Promise.all(listProviders().map(async (adapter) => {
          // One provider whose probe throws must not hide the others; it is listed as unusable.
          const probe = await adapter.probe().catch((error: unknown): ProviderProbe => ({
            available: false,
            reason: "unreadable",
            detail: String((error as Error)?.message ?? error),
          }));
          return {
            id: adapter.id,
            displayName: adapter.displayName,
            available: probe.available,
            ...(probe.path ? { path: probe.path } : {}),
            ...(probe.version ? { version: probe.version } : {}),
            ...(probe.authenticated === undefined ? {} : { authenticated: probe.authenticated }),
            ...(probe.versionSupported === undefined ? {} : { versionSupported: probe.versionSupported }),
            ...(probe.reason ? { reason: probe.reason } : {}),
            ...(probe.requiredVersion ? { requiredVersion: probe.requiredVersion } : {}),
            ...(probe.detail ? { detail: probe.detail } : {}),
          };
        }));
        deps.send({ type: "backend.list.result", requestId, backends });
      } catch (error) {
        deps.send({ type: "backend.list.failure", requestId, message: String((error as Error)?.message ?? error) });
      }
    },
    async models(requestId, backendId) {
      const adapter = getProvider(backendId);
      if (!adapter) {
        deps.send({ type: "backend.models.failure", requestId, message: `未找到外部 Agent 后端 ${backendId}。` });
        return;
      }
      try {
        const capabilities = await adapter.capabilities();
        deps.send({ type: "backend.models.result", requestId, backendId, models: capabilities.models });
      } catch (error) {
        deps.send({ type: "backend.models.failure", requestId, message: String((error as Error)?.message ?? error) });
      }
    },
    async dispose() {
      for (const conversation of [...conversations.values()]) await disposeConversation(conversation, false);
    },
  };
}
