// Entry point of the agent utility process. Started by the shell with utilityProcess.fork(); it never
// imports Electron, it only uses the `process.parentPort` global that utility processes expose.
//
// Protocol: see ./protocol.ts. The process owns one BrowserAdapter (CDP connection to the shell) and
// one conversation per mode. Conversations are file-backed under the shell's agent directory, so they
// survive restarts and can be resumed from the task history.

import { existsSync, mkdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { SessionManager, createCodemodeExtension, type AgentSession } from "@earendil-works/pi-coding-agent";
import { BrowserAdapter } from "@pibrowser/browser-adapter";
import { killTrackedChildren, registerDefaultProviders } from "@pibrowser/external-agent";
import {
  CHAT_PROMPT,
  CHAT_BROWSER_TOOL,
  LOCAL_PROMPT,
  createBrowserAgentSession,
  createChatBrowserTool,
  createChatReadGuard,
  createSiteBlocklist,
  createDeliverableTools,
  createGoalMode,
  discoverModels,
  GOAL_TOOL,
  goalPromptNote,
  listModelCatalog,
  loadProjectRuleFiles,
  salvageInterruptedReply,
  withAgentDir,
  withLogSections,
} from "./index.js";
import { assertConversationProject, conversationCwd } from "./working-directory.js";
import { installBundledSkills } from "./bundled-skills.js";
import { BROWSER_JS_TOOL, createBrowserJsTool } from "./browser-js-tool.js";
import { BrowserRepl, settleOrphanedJournal } from "./browser-repl.js";
import type { GoalMode } from "./goal.js";
import { forkSessionFile, sessionBoundary, sessionDirFor } from "./fork-session.js";
import { renderLocalReferences, renderReferences, resolveReferences, referenceSources, type ResolvedReference } from "./references.js";
import { translateBatch } from "./translate.js";
import { t } from "./ui-text.js";
import { createExternalSessionRunner } from "./external-session.js";
import type { AgentEvent, AgentFork, AgentMode, AgentPrompt, AgentSettings, AgentSteer, AgentToHost, AgentTranslateBatch, BrowserInventoryResult, DiscoverModelsRequest, HostToAgent, ModelProviderSettings, TaskBrowserScope } from "./protocol.js";

/** The `cli.task.*` requests `answerCli` serves: each carries the task's prompt-space id and the
 * host-side call id the answer is routed by. */
type CliTaskMessage = Extract<HostToAgent, { type: "cli.task.inventory" | "cli.task.run" | "cli.task.query" | "cli.task.finish" }>;

/** The subset of Electron's MessagePortMain / parentPort that this worker relies on, declared structurally. */
export interface PortLike {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  postMessage(data: unknown): void;
  start(): void;
}

export interface ParentPortLike {
  on(event: "message", listener: (event: { data: unknown; ports: PortLike[] }) => void): unknown;
}

interface PortMessageEvent {
  data: unknown;
  ports: PortLike[];
}

export function startAgentWorker(parentPort: ParentPortLike): void {
  parentPort.on("message", (event: PortMessageEvent) => {
    const init = event.data as HostToAgent;
    if (init.type !== "init") return;
    const port = event.ports[0];
    if (!port) return;
    // Receipt journals the previous process left open are settled before anything can read them;
    // the host cannot do this itself (the journal format lives here) and the old process is gone.
    for (const dir of init.orphanReceiptDirs ?? []) settleOrphanedJournal(dir);
    void run(port, init.debuggingPort, init.settings, init.agentDir, init.networkDir, init.consoleDir);
  });
}

/** Everything the worker's handlers share: the port they answer on, the browser adapter, the
 * directories the shell gave it, and the state one prompt at a time mutates. */
interface WorkerContext {
  readonly port: PortLike;
  readonly adapter: BrowserAdapter;
  readonly agentDir: string;
  readonly networkDir: string;
  readonly consoleDir: string;
  settings: AgentSettings;
  configVersion: number;
  tabsWaiters: TabsWaiter[];
  nextSourceRead: number;
  nextInventory: number;
  readonly conversations: Map<string, Conversation>;
  readonly sessionStarts: Map<string, number>;
  readonly starts: Map<string, unknown>;
  readonly cancelled: Set<number>;
  readonly replays: Map<number, BrowserRepl>;
  readonly localTaskDirs: Map<number, string>;
  readonly sourceTabs: Map<number, { url: string; title: string }>;
  readonly pendingSourceReads: Map<number, (result: OriginalPageResult) => void>;
  readonly pendingInventories: Map<number, (result: BrowserInventoryResult) => void>;
  readonly cancelSignals: Map<number, AbortController>;
  readonly pendingDiscovers: Map<number, AbortController>;
  readonly pendingTranslations: Map<string, AbortController>;
  readonly openingByFile: Map<string, Promise<Conversation>>;
  external: ReturnType<typeof createExternalSessionRunner>;
}

function send(ctx: WorkerContext, message: AgentToHost) {
  return ctx.port.postMessage(message);
}

// One conversation = one file-backed pi session, kept in memory while in use (ADR 0020). Every
// event a session raises is tagged with the prompt that is running in it, so the shell can route it.
interface Conversation {
  session: AgentSession;
  sessionManager: SessionManager;
  sessionFile: string;
  mode: AgentMode;
  textOnly: boolean;
  companionLocal: boolean;
  /** Absolute working root captured when the session file is opened. */
  cwd: string;
  /** Null for a session without a project; a selected project cannot change within one file. */
  projectPath: string | null;
  promptId: number | null;
  /** First pi message makes a new session file durable, then it can be used for follow-ups. */
  announceSession?: () => void;
  lastUsed: number;
  /** Settings revision the session was created under; a change releases the conversation when idle. */
  configVersion: number;
  /** Per-prompt provider override this conversation was opened with (regenerate with another
   * model): the forked conversation keeps answering with it until settings change and dispose it. */
  providerOverride: { provider: ModelProviderSettings; apiKey: string } | null;
  /** Batched streaming channels: reply text (`text_delta`) and thinking text (`thinking_delta`). */
  deltas: Record<"text" | "thinking", { buffer: string; timer: NodeJS.Timeout | null }>;
  /** The active assistant message has started streaming a tool call. */
  textPhase?: "commentary";
  /** Goal mode (ADR 0029), local conversations only; null in chat mode. */
  goal: GoalMode | null;
  /** The next inline reference number in the current goal, including steered messages. */
  goalReferenceNumber: number;
}

type OriginalPageResult = { text: string; ok: boolean };

// The shell pushes the tab registry on every change; a tool that needs it can also ask for a fresh copy.
// Every caller waiting for that copy shares the response: one arrival settles all of them. Each
// waiter has its own deadline and abort, so a stopped prompt or a silent shell cannot hang it.
interface TabsWaiter {
  resolve(): void;
  fail(message: string): void;
}

const TABS_WAIT_MS = 5_000;

function requestTabs(ctx: WorkerContext, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("The tab list request was cancelled."));
      const waiter: TabsWaiter = {
        resolve: () => { cleanup(); resolve(); },
        fail: (message) => { cleanup(); reject(new Error(message)); },
      };
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        const index = ctx.tabsWaiters.indexOf(waiter);
        if (index >= 0) ctx.tabsWaiters.splice(index, 1);
      };
      const aborted = () => waiter.fail("The tab list request was cancelled.");
      const timer = setTimeout(() => waiter.fail("The browser window did not send its tab list."), TABS_WAIT_MS);
      timer.unref();
      signal?.addEventListener("abort", aborted, { once: true });
      ctx.tabsWaiters.push(waiter);
      if (ctx.tabsWaiters.length === 1) send(ctx, { type: "tabs.request" });
    });
}

function event(ctx: WorkerContext, e: AgentEvent, promptId: number | null = null) {
  return send(ctx, { type: "event", id: promptId, event: e });
}

function extensions(ctx: WorkerContext, mode: AgentMode, cwd: string, emit: (e: AgentEvent) => void, promptId: () => number | null, goal: GoalMode | null) {
  const blocklist = createSiteBlocklist({ blockedSites: () => ctx.settings.blockedSites, onBlocked: ({ host }) => emit({ kind: "blocked", callId: "", host }) });
  // Chat's read tool opens the per-tab logs only: pi's built-in read has no path boundary, and
  // the chat contract is read-only browsing, not local file access (ADR 0005, ADR 0024).
  if (mode === "chat") return [createChatBrowserTool({ adapter: ctx.adapter, refreshTabs: (signal?: AbortSignal) => requestTabs(ctx, signal), blockedSites: () => ctx.settings.blockedSites }), blocklist, createChatReadGuard({ allowedDirs: () => [ctx.networkDir, ctx.consoleDir], cwd: () => cwd })];
  const goalMode = goal as GoalMode;
  return [
    createBrowserJsTool(() => {
      const id = promptId();
      const taskDir = id === null ? undefined : ctx.localTaskDirs.get(id);
      if (id === null || !taskDir || ctx.cancelled.has(id)) throw new Error("No active local browser task");
      let repl = ctx.replays.get(id);
      if (!repl) {
        repl = new BrowserRepl({ taskDir, source: () => ctx.sourceTabs.get(id) ?? null, signal: ctx.cancelSignals.get(id)?.signal, onTrace: (trace) => emit({ kind: "browser-trace", trace }), onFinish: () => send(ctx, { type: "task.browser.finish", id }), taskTransport: {
          send: (connection, scope, message) => send(ctx, { type: "task.browser.command", id, connection, scope, message }),
          inventory: (scope) => requestInventory(ctx, id, scope),
          close: (connection) => send(ctx, { type: "task.browser.close", id, connection }),
        } });
        ctx.replays.set(id, repl);
      }
      return repl;
    }, async (signal) => {
      const id = promptId();
      if (id === null || ctx.cancelled.has(id)) return { text: "No original web page is available for this task.", ok: false };
      const taskSignal = ctx.cancelSignals.get(id)?.signal;
      const readSignal = taskSignal && signal ? AbortSignal.any([taskSignal, signal]) : taskSignal ?? signal;
      return readOriginal(ctx, id, readSignal);
    }, (receipt) => {
      emit({ kind: "browser-receipt", requestId: receipt.request_id, status: receipt.status, ...(receipt.effect ? { effect: receipt.effect } : {}), issues: receipt.issues, outcome: receipt.outcome, recovery: receipt.recovery });
      goalMode.recordBrowserReceipt(receipt);
      // A page that needs the user (login, blocked site) pauses the goal: the model cannot get past it alone.
      if (receipt.issues.some((issue) => issue.code === "AUTHENTICATION_REQUIRED" || issue.code === "SITE_ACCESS_BLOCKED")) goalMode.handoff("A page needs the user to sign in or the site is blocked.");
    }),
    createDeliverableTools({ workspaceDir: cwd, onFile: (path) => { goalMode.recordFile(path); emit({ kind: "file", path }); } }),
    goalMode.extension,
    createCodemodeExtension({ mode: "on" }),
  ];
}

function readOriginal(ctx: WorkerContext, id: number, signal?: AbortSignal): Promise<OriginalPageResult> {
  if (signal?.aborted) return Promise.resolve({ text: "Original page read cancelled.", ok: false });
  return new Promise((resolve) => {
    const requestId = ctx.nextSourceRead++;
    const finish = (result: OriginalPageResult) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      ctx.pendingSourceReads.delete(requestId);
      resolve(result);
    };
    const abort = () => finish({ text: "Original page read cancelled.", ok: false });
    const timer = setTimeout(() => finish({ text: "Original page read timed out.", ok: false }), 10_000);
    ctx.pendingSourceReads.set(requestId, finish);
    signal?.addEventListener("abort", abort, { once: true });
    send(ctx, { type: "task.browser.readSource", id, requestId });
  });
}

function requestInventory(ctx: WorkerContext, id: number, scope: TaskBrowserScope): Promise<BrowserInventoryResult> {
  return new Promise((resolve) => {
    const requestId = ctx.nextInventory++;
    const timer = setTimeout(() => {
      ctx.pendingInventories.delete(requestId);
      resolve({ status: "error", message: "Tab inventory timed out." });
    }, 5_000);
    timer.unref();
    ctx.pendingInventories.set(requestId, (result) => {
      clearTimeout(timer);
      ctx.pendingInventories.delete(requestId);
      resolve(result);
    });
    send(ctx, { type: "task.browser.inventory", id, requestId, scope });
  });
}

// Chat keeps a fixed read-only allowlist. Local omits `tools` instead: the session factory selects
// the platform shell and pi enables every registered tool, including discovered extensions (ADR 0032).
const CHAT_TOOLS = [CHAT_BROWSER_TOOL, "read"];

const COMPANION_LOCAL_TOOLS = [BROWSER_JS_TOOL, process.platform === "win32" ? "powershell" : "bash", "read", "write", "edit", "create_docx", "create_xlsx"];

/** Drops one in-memory session. The mode-switch reopen in `open` uses this directly: it
 *  disposes and immediately rebuilds the same file, so the host's claim on it must stay. */
function disposeMemory(ctx: WorkerContext, conversation: Conversation) {
  for (const channel of Object.values(conversation.deltas)) if (channel.timer) clearTimeout(channel.timer);
  conversation.session.dispose();
  ctx.conversations.delete(conversation.sessionFile);
}

/** Drops one in-memory session and lifts the host's one-conversation-one-window claim on its
 * file: nothing in this process holds it any more, so another window may open it. */
function dispose(ctx: WorkerContext, conversation: Conversation) {
  disposeMemory(ctx, conversation);
  if (conversation.sessionFile) send(ctx, { type: "conversations.released", sessionFiles: [conversation.sessionFile] });
}

/** Ends every conversation that is not running a prompt; in-flight ones keep their configuration. */
function releaseIdleConversations(ctx: WorkerContext) {
  for (const conversation of [...ctx.conversations.values()]) if (conversation.promptId === null) dispose(ctx, conversation);
}

// Deltas are forwarded in ~30 Hz batches, one channel for the reply text and one for the thinking
// text: one MessagePort message and one re-render per token would be wasteful, and the final
// `message`/`thinking` events still carry the authoritative text.
function flushDeltas(ctx: WorkerContext, conversation: Conversation, kind: "text" | "thinking") {
  const channel = conversation.deltas[kind];
  if (channel.timer) clearTimeout(channel.timer);
  channel.timer = null;
  if (!channel.buffer) return;
  event(ctx, kind === "text" ? { kind: "text_delta", delta: channel.buffer, phase: conversation.textPhase }
    : { kind: "thinking_delta", delta: channel.buffer }, conversation.promptId);
  channel.buffer = "";
}

function queueDelta(ctx: WorkerContext, conversation: Conversation, kind: "text" | "thinking", delta: string) {
  const channel = conversation.deltas[kind];
  channel.buffer += delta;
  if (!channel.timer) channel.timer = setTimeout(() => flushDeltas(ctx, conversation, kind), 33);
}

/** Opens a conversation by session file, or creates one. Reuses the in-memory session when the
 * mode matches; a different mode reloads the same file with that mode's tools. A conversation that
 * is currently running a prompt refuses a second one: reusing it would overwrite `promptId` and
 * reroute the running task's events to the new prompt. Opens of the same file are serialized: during
 * the session-creation window the conversation is not in the map yet, and two concurrent opens
 * would each build a session writing the same file. */
async function open(ctx: WorkerContext, mode: AgentMode, conversationFile: string | undefined, projectPath: string | undefined, providerOverride: { provider: ModelProviderSettings; apiKey: string } | null, textOnly: boolean, companionLocal: boolean): Promise<Conversation> {
  // A prompt arriving for the same file during the creation window waits for the first open to
  // finish; the first caller's continuation sets its promptId before this one resumes, so the
  // running-task check below rejects it instead of racing a second session onto the file.
  const pending = conversationFile ? ctx.openingByFile.get(conversationFile) : undefined;
  if (pending) await pending.catch(() => {});
  if (conversationFile && !existsSync(conversationFile)) {
    const existing = ctx.conversations.get(conversationFile);
    if (existing?.promptId === null) disposeMemory(ctx, existing);
    throw new Error("会话文件已不存在，请从历史打开其他会话或开始新对话。");
  }
  const cwd = conversationCwd(mode, projectPath, ctx.settings.workspaceDir, ctx.agentDir);
  const existing = conversationFile ? ctx.conversations.get(conversationFile) : undefined;
  if (existing && existing.promptId !== null) {
    throw new Error("该会话正在执行上一个任务，请等它结束或先停止后再发送");
  }
  if (existing) assertConversationProject(existing.projectPath, projectPath);
  if (existing && existing.mode === mode && existing.textOnly === textOnly && existing.companionLocal === companionLocal) {
    existing.lastUsed = Date.now();
    return existing;
  }
  if (existing) disposeMemory(ctx, existing);
  if (projectPath) {
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error("项目目录不存在或不可用，请重新选择。");
  } else mkdirSync(cwd, { recursive: true });
  const sessionDir = sessionDirFor(ctx.agentDir, mode);
  mkdirSync(sessionDir, { recursive: true });
  const sessionManager = conversationFile ? SessionManager.open(conversationFile, sessionDir, cwd) : SessionManager.create(cwd, sessionDir);
  const conversation = {
    session: null as unknown as AgentSession,
    sessionManager,
    sessionFile: sessionManager.getSessionFile() || conversationFile || "",
    mode,
    textOnly,
    companionLocal,
    cwd,
    projectPath: projectPath ?? null,
    promptId: null,
    lastUsed: Date.now(),
    configVersion: ctx.configVersion,
    providerOverride,
    deltas: { text: { buffer: "", timer: null }, thinking: { buffer: "", timer: null } },
    goal: null,
    goalReferenceNumber: 1,
  } as Conversation;
  const emit = (e: AgentEvent) => event(ctx, e, conversation.promptId);
  let streamedThinkingIndex: number | undefined;
  const emitContextUsage = (compactedTokens?: number) => {
    if (conversation.promptId === null) return;
    let context: ReturnType<AgentSession["getContextUsage"]>;
    try {
      context = conversation.session.getContextUsage();
    } catch {
      // Context reporting is optional and must never interrupt a prompt.
      context = undefined;
    }
    const tokens = context?.tokens ?? compactedTokens;
    const usage = context && Number.isFinite(context.contextWindow) && tokens !== undefined && Number.isFinite(tokens) && tokens >= 0
      ? { tokens, contextWindow: context.contextWindow }
      : null;
    emit({ kind: "context-usage", usage });
  };
  const goal = mode === "local" ? createGoalMode({ cwd, onEvent: emit }) : null;
  conversation.goal = goal;
  const openSession = async () => {
    // Project rule files ride along only for local-mode conversations with a selected project;
    // chat mode keeps its read-only persona, and no-project conversations keep the old behavior
    // (ADR 0031). Loaded here so a conversation reloaded from its file picks up current rules.
    const projectRuleFiles = mode === "local" && projectPath ? loadProjectRuleFiles(projectPath, ctx.agentDir) : null;
    conversation.session = await createBrowserAgentSession({
      cwd,
      agentDir: ctx.agentDir,
      provider: conversation.providerOverride?.provider ?? ctx.settings.provider,
      apiKey: conversation.providerOverride?.apiKey ?? ctx.settings.apiKey,
      systemPrompt: textOnly ? "You are the PI Browser assistant. Answer the user's questions directly in their language. This conversation is text-only and has no access to web pages, tools, or local files."
        : withAgentDir(withLogSections(mode === "local" ? LOCAL_PROMPT : CHAT_PROMPT, ctx.networkDir, ctx.consoleDir), ctx.agentDir) + (companionLocal
          ? "\n\nThis turn belongs to a paired mobile conversation. It has no original tab and may use only task pages and retained result pages in this conversation. If the user asks about a desktop tab, ask for the page address. Login, verification, payment and other handoffs happen on the desktop."
          : ""),
      extensions: textOnly ? [] : extensions(ctx, mode, cwd, emit, () => conversation.promptId, goal),
      discoverExtensionsAndSkills: mode === "local" && !companionLocal,
      // Only a selected project is trusted for project-level .pi/ and .agents/skills discovery
      // (ADR 0032): a project-less local conversation's cwd is the shared deliverables directory.
      projectTrusted: mode === "local" && projectPath !== undefined,
      ...(mode === "chat" ? { tools: textOnly ? [] : CHAT_TOOLS } : companionLocal ? { tools: COMPANION_LOCAL_TOOLS } : {}),
      sessionManager,
      ...(projectRuleFiles && projectRuleFiles.length > 0 ? { projectContextFiles: projectRuleFiles } : {}),
    });
    // A local conversation keeps update_goal off until a goal prompt activates it. The baseline is
    // read back from the session (not a static list) so tools from discovered extensions stay on.
    if (goal) conversation.session.setActiveToolsByName(conversation.session.getActiveToolNames().filter((name) => name !== GOAL_TOOL));
    conversation.session.subscribe((e) => {
      if (e.type === "tool_execution_start" && e.toolCallId && e.toolName) {
        ctx.sessionStarts.set(e.toolCallId, Date.now());
        const started = e as { args?: unknown };
        emit({ kind: "tool", phase: "start", callId: e.toolCallId, tool: e.toolName, input: summarise(started.args, TOOL_INPUT_LIMIT) });
        if (e.toolName === "write") ctx.starts.set(e.toolCallId, started.args);
      } else if (e.type === "tool_execution_end" && e.toolCallId && e.toolName) {
        const startedAt = ctx.sessionStarts.get(e.toolCallId);
        const result = (e as { result?: unknown }).result;
        const exitCode = toolExitCode(result);
        emit({
          kind: "tool",
          phase: "end",
          callId: e.toolCallId,
          tool: e.toolName,
          output: toolOutputText(result),
          isError: Boolean(e.isError),
          durationMs: startedAt ? Date.now() - startedAt : undefined,
          ...(exitCode === undefined ? {} : { exitCode }),
        });
        // pi's built-in write tool is how markdown and HTML deliverables get produced.
        const writeArgs = ctx.starts.get(e.toolCallId) as { path?: unknown } | undefined;
        ctx.sessionStarts.delete(e.toolCallId);
        ctx.starts.delete(e.toolCallId);
        if (e.toolName === "write" && !e.isError && typeof writeArgs?.path === "string") {
          emit({ kind: "file", path: resolve(conversation.cwd, writeArgs.path) });
        }
      } else if (e.type === "message_start" && e.message.role === "assistant") {
        streamedThinkingIndex = undefined;
        conversation.textPhase = undefined;
      } else if (e.type === "message_update") {
        const stream = e.assistantMessageEvent;
        if (stream?.type === "text_delta" && stream.delta) queueDelta(ctx, conversation, "text", stream.delta);
        else if (stream?.type === "toolcall_start" && !conversation.textPhase) {
          conversation.textPhase = "commentary";
          if (conversation.deltas.text.buffer) flushDeltas(ctx, conversation, "text");
          else emit({ kind: "text_delta", delta: "", phase: "commentary" });
        } else if (stream?.type === "thinking_delta" && stream.delta && (stream.contentIndex === streamedThinkingIndex || stream.delta.trim())) {
          streamedThinkingIndex = stream.contentIndex;
          queueDelta(ctx, conversation, "thinking", stream.delta);
        } else if (stream?.type === "thinking_end" && stream.contentIndex === streamedThinkingIndex) {
          flushDeltas(ctx, conversation, "thinking");
          emit({ kind: "thinking_end" });
        }
      } else if (e.type === "message_end" && e.message.role === "user") {
        // pi appends synchronously after calling subscribers. Announce on the other side of it.
        if (conversation.announceSession) queueMicrotask(conversation.announceSession);
      } else if (e.type === "message_end" && e.message.role === "assistant") {
        flushDeltas(ctx, conversation, "text");
        flushDeltas(ctx, conversation, "thinking");
        const blocks = e.message.content;
        // Thinking precedes the reply in the stream, so its node is emitted before the message event.
        const thinking = blocks.filter((c) => c.type === "thinking").map((c) => c.thinking).join("");
        if (streamedThinkingIndex !== undefined || thinking?.trim()) emit({ kind: "thinking", text: thinking ?? "" });
        const text = blocks.filter((c) => c.type === "text").map((c) => c.text).join("");
        if (text) {
          const { stopReason } = e.message;
          const finished = stopReason === "stop" || stopReason === "length";
          const phase = finished && !blocks.some((block) => block.type === "toolCall") ? "final_answer" : "commentary";
          emit({ kind: "message", text, phase });
        }
        // Assistant messages carry the provider's token counts; the panel shows a running total (A4).
        const usage = e.message.usage;
        if (usage) {
          emit({ kind: "usage", input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite });
        }
        // Read the context after pi saves the reply, before any tools run.
        queueMicrotask(emitContextUsage);
      } else if (e.type === "turn_end" && e.toolResults.length) {
        // Tool results add to the context for the next model request.
        emitContextUsage();
      } else if (e.type === "compaction_end" && e.result) {
        // Until the next model response, pi reports the post-compaction estimate on this event.
        emitContextUsage(e.result.estimatedTokensAfter);
      }
    });
    ctx.conversations.set(conversation.sessionFile, conversation);
    return conversation;
  };
  if (!conversationFile) return openSession();
  const opened = openSession();
  ctx.openingByFile.set(conversationFile, opened);
  try {
    return await opened;
  } finally {
    ctx.openingByFile.delete(conversationFile);
  }
}

function releaseStaleConversations(ctx: WorkerContext) {
  const cutoff = Date.now() - 30 * 60_000;
  for (const conversation of [...ctx.conversations.values()]) if (conversation.promptId === null && conversation.lastUsed < cutoff) dispose(ctx, conversation);
  // An external backend holds a CLI process and a loopback port; the same window applies.
  ctx.external.sweepIdle(cutoff);
}

/** Answers a fork request: the forked session file is written from the source file on disk only,
 * never from in-memory state, so the source conversation (open or not) is untouched. A
 * conversation running a prompt right now is refused — its newest turns are not on disk yet. */
function forkConversation(ctx: WorkerContext, request: AgentFork): void {
  const { requestId, sourceFile, mode, projectPath, entryId } = request;
  try {
    const live = ctx.conversations.get(sourceFile);
    if (live && live.promptId !== null) throw new Error("该会话正在执行任务，请等它结束或先停止再分叉。");
    const cwd = conversationCwd(mode, projectPath, ctx.settings.workspaceDir, ctx.agentDir);
    if (projectPath) {
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error("项目目录不存在或不可用，无法分叉。");
    } else mkdirSync(cwd, { recursive: true });
    const sessionFile = forkSessionFile({ sourceFile, sessionDir: sessionDirFor(ctx.agentDir, mode), cwd, entryId });
    // A fork must not inherit the source's external backend session: two conversations would
    // otherwise drive the same CLI session at once.
    ctx.external.markForked(sessionFile, mode);
    send(ctx, { type: "fork.result", requestId, sessionFile });
  } catch (error) {
    send(ctx, { type: "fork.failure", requestId, message: String((error as Error)?.message ?? error) });
  }
}

/** Runs one prompt: on the external backend it forwards it, otherwise it opens the
 * conversation, inlines the referenced pages, runs the turn and settles the task with its
 * terminal event. */
function answerPrompt(ctx: WorkerContext, msg: Extract<HostToAgent, { type: "prompt" }>): void {
  if (msg.backend) {

    const cancelSignal = new AbortController();
    ctx.cancelSignals.set(msg.id, cancelSignal);
    if (msg.mode === "local" && msg.taskDir) ctx.localTaskDirs.set(msg.id, msg.taskDir);
    if (msg.mode === "local" && msg.sourcePage) ctx.sourceTabs.set(msg.id, { url: msg.sourcePage.url, title: msg.sourcePage.title });
    void ctx.external.prompt(msg).finally(() => {
      ctx.cancelled.delete(msg.id);
      ctx.cancelSignals.delete(msg.id);
      ctx.localTaskDirs.delete(msg.id);
      ctx.sourceTabs.delete(msg.id);
    });
    return;
  }

    const textOnly = msg.textOnly === true;
    const mode = textOnly ? "chat" : msg.mode;
    const companionLocal = mode === "local" && msg.companionLocal === true;
    const cancelSignal = new AbortController();
    ctx.cancelSignals.set(msg.id, cancelSignal);
    if (mode === "local" && msg.taskDir) ctx.localTaskDirs.set(msg.id, msg.taskDir);
    if (mode === "local" && msg.sourcePage) ctx.sourceTabs.set(msg.id, { url: msg.sourcePage.url, title: msg.sourcePage.title });
    void (async () => {
      let conversation: Conversation | null = null;
      let startLeaf: string | null = null;
      let terminal: Extract<AgentEvent, { kind: "done" | "cancelled" | "error" }>;
      let announced = false;
      // Goal mode (ADR 0029): set once the goal prompt has started its goal in the conversation.
      let goal: GoalMode | null = null;
      let baseTools: string[] | null = null;
      try {
        conversation = await open(ctx, mode, msg.conversation, msg.projectPath, msg.provider ? { provider: msg.provider, apiKey: msg.apiKey ?? "" } : null, textOnly, companionLocal);
        conversation.promptId = msg.id;
        conversation.sessionFile ||= conversation.sessionManager.getSessionFile() || "";
        // Record the preceding context before pi can append this task's messages. A fresh
        // session may have setup entries in memory but no file and no prior conversation yet.
        startLeaf = sessionBoundary(conversation.sessionManager);
        const sessionFile = conversation.sessionFile;
        const sessionStartId = msg.conversation ? startLeaf : null;
        conversation.announceSession = () => {
          if (announced || !sessionFile || !existsSync(sessionFile)) return;
          announced = true;
          event(ctx, { kind: "session", sessionFile, mode, sessionStartId }, msg.id);
        };
        conversation.announceSession();
        // pi drops stopped replies from the next request's context; put the partial text back.
        await salvageInterruptedReply(conversation.session);
        const continuation = mode === "chat" ? "Page state may have changed; call browser with action list_tabs before acting on a tab." : "This turn has its own task browser. Check the site before repeating earlier mutations.";
        const promptText = msg.continued ? `${msg.text}\n\n(Note: this continues an earlier conversation. ${continuation})` : msg.text;
        // Goal mode (ADR 0029): the prompt is the goal. The tool is activated for this prompt only,
        // so a conversation without a goal never offers it.
        if (msg.goal && mode === "local") {
          goal = conversation.goal;
          conversation.goalReferenceNumber = 1;
          baseTools = conversation.session.getActiveToolNames();
          conversation.session.setActiveToolsByName([...baseTools, GOAL_TOOL]);
          goal?.start(msg.text, msg.goal.maxTurns, msg.taskDir);
        }
        const goalText = goal && msg.goal ? goalPromptNote(msg.goal.maxTurns) : "";
        // Referenced pages are read here and inlined, so the model has their content without a tool call.
        const pages = textOnly ? undefined : msg.references?.filter((reference) => "tabId" in reference);
        const references = pages?.length ? await resolveReferences(ctx.adapter, pages, { blockedSites: ctx.settings.blockedSites, signal: cancelSignal.signal, matchUrl: msg.matchReferenceUrls }) : [];
        if (ctx.cancelled.has(msg.id)) {
          terminal = { kind: "cancelled", id: msg.id, sessionFile: conversation.sessionFile };
        } else {
          const { referenceBlock, sourceBlock } = contextBlocks(textOnly ? undefined : msg.sourcePage, references);
          if (goal) {
            recordGoalReferences(goal, references, 1);
            conversation.goalReferenceNumber += references.length;
          }
          // The citation row rides its own logged event, ahead of the reply it annotates.
          event(ctx, { kind: "sources", sources: referenceSources(references) }, msg.id);
          const localBlock = mode === "local" ? renderLocalReferences(msg.references ?? []) : "";
          const fullText = [promptText + goalText, sourceBlock, referenceBlock, localBlock].filter(Boolean).join("\n\n");
          // pi converts unsupported formats, downscales oversized images and appends the size note to the text.
          const images = textOnly ? undefined : msg.images?.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType }));
          await conversation.session.prompt(textOnly ? msg.text : fullText, images?.length ? { images } : undefined);
          // pi resolves prompt() even when the model call failed; surface that instead of an empty "done".
          const last = conversation.session.messages.findLast((m) => m.role === "assistant");
          const failure = last && last.stopReason === "error" ? last.errorMessage || "model request failed" : null;
          if (ctx.cancelled.has(msg.id)) terminal = { kind: "cancelled", id: msg.id, sessionFile: conversation.sessionFile };
          else if (failure) terminal = { kind: "error", id: msg.id, message: failure, provider: true };
          else {
            const goalOutcome = goal?.outcome();
            terminal = { kind: "done", id: msg.id, text: (conversation.session.getLastAssistantText() ?? "").trim(), sessionFile: conversation.sessionFile, ...(goalOutcome ? { goal: goalOutcome } : {}) };
          }
        }
        // Finish the browser before settlement so its final receipts reach the task log first.
        await ctx.replays.get(msg.id)?.finish();
      } catch (error) {
        await ctx.replays.get(msg.id)?.finish().catch(() => {});
        terminal = { kind: "error", id: msg.id, message: String((error as Error)?.message ?? error) };
      } finally {
        // A goal still active here was stopped or failed before the model reported; it ends with the
        // task so the next prompt never inherits it. The tool set goes back to the conversation's own.
        if (goal) {
          goal.stop("The task stopped before the goal was reported.");
          if (baseTools && conversation) conversation.session.setActiveToolsByName(baseTools);
        }
        ctx.replays.delete(msg.id);
        ctx.localTaskDirs.delete(msg.id);
        ctx.sourceTabs.delete(msg.id);
        ctx.cancelSignals.delete(msg.id);
        if (conversation) {
          flushDeltas(ctx, conversation, "text");
          flushDeltas(ctx, conversation, "thinking");
          conversation.announceSession?.();
          conversation.announceSession = undefined;
          conversation.promptId = null;
          conversation.lastUsed = Date.now();
        }
      }
      const wasCancelled = ctx.cancelled.delete(msg.id);
      // A Stop pressed after the model already finished, while the browser was closing, must not
      // turn the completed answer into a cancelled task: its text, completion and goal outcome stay.
      if (wasCancelled && terminal.kind !== "done") terminal = { kind: "cancelled", id: msg.id, sessionFile: conversation?.sessionFile ?? "" };
      if (terminal.kind !== "error" && !announced) terminal.sessionFile = "";
      const endLeaf = conversation && sessionBoundary(conversation.sessionManager);
      const sessionEndId = announced && endLeaf && endLeaf !== startLeaf ? endLeaf : undefined;
      event(ctx, { ...terminal, ...(sessionEndId ? { sessionEndId } : {}) }, msg.id);
      // If opening failed, release a previously held file after the host has settled its task.
      if (msg.conversation && !ctx.conversations.has(msg.conversation)) send(ctx, { type: "conversations.released", sessionFiles: [msg.conversation] });
      // The prompt ran on its own config snapshot. Reopen with current settings next time.
      if (conversation && conversation.configVersion !== ctx.configVersion) dispose(ctx, conversation);
    })();
}

/** Queues one follow-up into the conversation's running prompt (立即追问). pi delivers it after the
 * assistant turn in flight finishes its tool calls, before the next model call, so the message
 * needs the exact prompt that is still streaming; a stale prompt id or a settled session is
 * refused instead of starting another turn. */
function answerSteer(ctx: WorkerContext, request: AgentSteer): void {
  const reject = (error: string) => send(ctx, { type: "steer.result", requestId: request.requestId, ok: false, error });
  const live = () => {
    const conversation = ctx.conversations.get(request.conversation);
    return conversation && conversation.promptId === request.promptId && !ctx.cancelled.has(request.promptId) && conversation.session.isStreaming ? conversation : null;
  };
  const conversation = live();
  if (!conversation || conversation.textOnly || conversation.companionLocal) {
    reject("任务已结束，无法追加到当前轮次。");
    return;
  }
  void (async () => {
    try {
      const pages = request.references?.filter((reference) => "tabId" in reference);
      const references = pages?.length
        ? await resolveReferences(ctx.adapter, pages, { blockedSites: ctx.settings.blockedSites, signal: ctx.cancelSignals.get(request.promptId)?.signal, matchUrl: request.matchReferenceUrls })
        : [];
      // Resolving references yields; the run may have settled or been cancelled meanwhile.
      if (!live()) {
        reject("任务已结束，无法追加到当前轮次。");
        return;
      }
      const goal = conversation.goal?.active() ? conversation.goal : null;
      const firstReference = goal ? conversation.goalReferenceNumber : 1;
      // Reserve indices before the await so concurrent steers cannot reuse them. A refused
      // steer may leave a gap, and only an accepted steer supplies usable evidence.
      if (goal) conversation.goalReferenceNumber += references.length;
      const { referenceBlock, sourceBlock } = contextBlocks(request.sourcePage, references, firstReference);
      const localBlock = conversation.mode === "local" ? renderLocalReferences(request.references ?? []) : "";
      const fullText = [request.text, sourceBlock, referenceBlock, localBlock].filter(Boolean).join("\n\n");
      const images = request.images?.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType }));
      const result = await conversation.session.steer(fullText, images?.length ? images : undefined);
      if (result !== "queued") throw new Error("这条消息没有加入当前轮次");
      if (goal && conversation.promptId === request.promptId) recordGoalReferences(goal, references, firstReference);
      // The citation row joins the log only once pi accepted the message.
      if (references.length) event(ctx, { kind: "sources", sources: referenceSources(references) }, request.promptId);
      // Logged so the mid-turn user row replays from the task record like it rendered live.
      const elementReferences = request.references?.filter((reference) => reference.type === "element")
        .filter((reference) => references.some((resolved) => resolved.kind === "element" && resolved.element.nodeId === reference.element.nodeId));
      event(ctx, {
        kind: "steered",
        queueId: request.queueId,
        text: request.text,
        ...(request.htmlContent ? { htmlContent: request.htmlContent } : {}),
        ...(elementReferences?.length ? { references: elementReferences } : {}),
        ...(request.images?.length
          ? { images: request.images.map((image) => `data:${image.mimeType};base64,${image.data}`), imageNames: request.images.map((image) => image.name), ...(request.markup ? { markup: request.markup } : {}) }
          : {}),
      }, request.promptId);
      send(ctx, { type: "steer.result", requestId: request.requestId, ok: true });
    } catch (error) {
      reject(String((error as Error)?.message ?? error));
    }
  })();
}

/** Answers one `cli.task.*` REPL request: the operation sends its own success receipt, and this
 * helper answers the missing-task refusal plus sync and async errors, so every request gets
 * exactly one `cli.task.result` (a REPL method's validation can throw synchronously). */
function answerCli(ctx: WorkerContext, request: CliTaskMessage, operation: (repl: BrowserRepl) => void | Promise<void>): void {
  const errorReceipt = (error: unknown) => send(ctx, { type: "cli.task.result", id: request.id, callId: request.callId, receipt: { status: "error", message: String((error as Error)?.message ?? error) } });
  const repl = ctx.replays.get(request.id);
  if (!repl) {
    send(ctx, { type: "cli.task.result", id: request.id, callId: request.callId, receipt: { status: "error", message: "No CLI task with this name is open; open it with nodejs first." } });
    return;
  }
  try {
    void Promise.resolve(operation(repl)).catch((error: unknown) => errorReceipt(error));
  } catch (error) {
    errorReceipt(error);
  }
}

/** Fetches a custom endpoint's model list. Every request is answered, including superseded ones
 * (their fetch is aborted and reported as cancelled), so no requester is left waiting. */
function answerDiscover(ctx: WorkerContext, requestId: number, request: DiscoverModelsRequest): void {
  for (const controller of ctx.pendingDiscovers.values()) controller.abort();
  const controller = new AbortController();
  ctx.pendingDiscovers.set(requestId, controller);
  void discoverModels(request, { signal: controller.signal })
    .then((result) => send(ctx, { type: "modelCatalog.discoverResult", requestId, result }))
    .catch((error) => send(ctx, { type: "modelCatalog.discoverResult", requestId, result: { status: "network", message: String((error as Error)?.message ?? error) } }))
    .finally(() => ctx.pendingDiscovers.delete(requestId));
}

/** Answers one translation batch on the current settings. A request id that is still running is
 *  refused rather than answered twice; the controller goes when the result is posted, so a cancel
 *  that arrives afterwards finds nothing to abort. */
function answerTranslate(ctx: WorkerContext, request: AgentTranslateBatch): void {
  if (ctx.pendingTranslations.has(request.requestId)) {
    send(ctx, { type: "translate.batch.result", requestId: request.requestId, ok: false, error: t(request.uiLanguage ?? "zh", "该翻译请求正在处理中", "This translation request is already running") });
    return;
  }
  const controller = new AbortController();
  ctx.pendingTranslations.set(request.requestId, controller);
  void translateBatch(request, {
    settings: ctx.settings,
    signal: controller.signal,
    onProgress: request.stream ? (translations) => send(ctx, { type: "translate.batch.progress", requestId: request.requestId, translations }) : undefined,
  })
    .then((message) => send(ctx, message))
    .finally(() => ctx.pendingTranslations.delete(request.requestId));
}

function handleMessage(ctx: WorkerContext, msg: HostToAgent): void {
if (msg.type === "task.browser.response") {
      ctx.replays.get(msg.id)?.receive(msg.connection, msg.message);
    } else if (msg.type === "task.browser.targets") {
      ctx.replays.get(msg.id)?.updateTargets(msg.targets);
    } else if (msg.type === "task.browser.sourceResult") {
      ctx.pendingSourceReads.get(msg.requestId)?.({ text: msg.text, ok: msg.ok });
    } else if (msg.type === "task.browser.inventoryResult") {
      ctx.pendingInventories.get(msg.requestId)?.(msg.result);
    } else if (msg.type === "tabs") {
      ctx.adapter.setTabs(msg.tabs, msg.activeTabId);
      const waiters = ctx.tabsWaiters;
      ctx.tabsWaiters = [];
      for (const waiter of waiters) waiter.resolve();
    } else if (msg.type === "settings") {
      ctx.settings = msg.settings;
      ctx.configVersion++;
      releaseIdleConversations(ctx);
      ctx.external.releaseIdle();
    } else if (msg.type === "reset") {
      releaseIdleConversations(ctx);
      ctx.external.releaseIdle();
    } else if (msg.type === "release") {
      const conversation = ctx.conversations.get(msg.sessionFile);
      // A running conversation is never released: the shell refuses to delete one with an unfinished
      // task, so this only drops an idle in-memory session that would otherwise recreate its file.
      if (conversation && conversation.promptId === null) dispose(ctx, conversation);
      ctx.external.release(msg.sessionFile);
    } else if (msg.type === "fork") {
      forkConversation(ctx, msg);
    } else if (msg.type === "cancel") {
      ctx.cancelled.add(msg.id);
      ctx.cancelSignals.get(msg.id)?.abort();
      for (const conversation of ctx.conversations.values()) if (conversation.promptId === msg.id) void conversation.session.abort();
      ctx.external.cancel(msg.id);
    } else if (msg.type === "modelCatalog.list") {
      void listModelCatalog()
        .then((providers) => send(ctx, { type: "modelCatalog.result", requestId: msg.requestId, providers }))
        .catch((error) => send(ctx, { type: "modelCatalog.failure", requestId: msg.requestId, message: String((error as Error)?.message ?? error) }));
    } else if (msg.type === "modelCatalog.discover") {
      answerDiscover(ctx, msg.requestId, msg.request);
    } else if (msg.type === "steer") {
      if (!ctx.external.steer(msg)) answerSteer(ctx, msg);
    } else if (msg.type === "translate.batch") {
      answerTranslate(ctx, msg);
    } else if (msg.type === "translate.cancel") {
      ctx.pendingTranslations.get(msg.requestId)?.abort();
    } else if (msg.type === "cli.task") {
      // External CLI task (ADR 0028): a REPL without a model or a session. Ids are host-assigned
      // from a separate negative space so they never collide with prompt ids in the replays map.
      try {
        mkdirSync(msg.taskDir, { recursive: true });
        const repl = new BrowserRepl({
          taskDir: msg.taskDir,
          finishOnIdle: true,
          onFinish: () => {
            ctx.replays.delete(msg.id);
            send(ctx, { type: "task.browser.finish", id: msg.id });
          },
          taskTransport: {
            send: (connection, scope, message) => send(ctx, { type: "task.browser.command", id: msg.id, connection, scope, message }),
            inventory: (scope) => requestInventory(ctx, msg.id, scope),
            close: (connection) => send(ctx, { type: "task.browser.close", id: msg.id, connection }),
          },
        });
        ctx.replays.set(msg.id, repl);
        send(ctx, { type: "cli.task.result", id: msg.id, callId: msg.callId, receipt: { status: "ok", value: "task-opened" } });
      } catch (error) {
        send(ctx, { type: "cli.task.result", id: msg.id, callId: msg.callId, receipt: { status: "error", message: String((error as Error)?.message ?? error) } });
      }
    } else if (msg.type === "cli.task.inventory") {
      // A REPL operation answers exactly one cli.task.result: the operation sends its success
      // receipt, and answerCli covers the missing-task refusal plus sync and async errors.
      answerCli(ctx, msg, (repl) => repl.inventory().then((result) => {
        send(ctx, { type: "cli.task.result", id: msg.id, callId: msg.callId, receipt: result });
      }));
    } else if (msg.type === "cli.task.run") {
      // repl.run validates synchronously; a bad request id, wait value or script size must come back
      // as an error receipt rather than escaping the message handler and killing the agent process.
      answerCli(ctx, msg, (repl) => repl.run({ code: msg.code, effect: msg.effect, request_id: msg.requestId, wait_ms: msg.waitMs, deadline_ms: msg.deadlineMs }).then((receipt) => {
        send(ctx, { type: "cli.task.result", id: msg.id, callId: msg.callId, requestId: receipt.request_id, receipt });
      }));
    } else if (msg.type === "cli.task.query") {
      answerCli(ctx, msg, (repl) => repl.query({ request_id: msg.requestId, wait_ms: msg.waitMs }).then((receipt) => {
        send(ctx, { type: "cli.task.result", id: msg.id, callId: msg.callId, requestId: receipt.request_id, receipt });
      }));
    } else if (msg.type === "cli.task.finish") {
      answerCli(ctx, msg, (repl) => repl.finish().then(() => {
        send(ctx, { type: "cli.task.result", id: msg.id, callId: msg.callId, receipt: { status: "ok", value: "task-finished" } });
      }));
    } else if (msg.type === "backend.list") {
      void ctx.external.list(msg.requestId);
    } else if (msg.type === "backend.models") {
      void ctx.external.models(msg.requestId, msg.backendId);
    } else if (msg.type === "prompt") {
      answerPrompt(ctx, msg);
    }
}

async function run(port: PortLike, debuggingPort: number, initialSettings: AgentSettings, agentDir: string, networkDir: string, consoleDir: string): Promise<void> {
  const adapter = await BrowserAdapter.connect({ debuggingPort });
  mkdirSync(agentDir, { recursive: true });
  installBundledSkills(agentDir);
  registerDefaultProviders();
  // A CLI an external backend started outlives this process unless it is ended here: nothing can
  // be awaited in an exit handler, so the package kills the tracked process trees at once. A
  // signal ends this process without running the exit hook, so the common ones are handled too.
  process.on("exit", killTrackedChildren);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => {
      killTrackedChildren();
      process.exit(0);
    });
  }
  const settings = initialSettings;
  const conversations = new Map<string, Conversation>();
  const sessionStarts = new Map<string, number>();
  // Args of tool calls by call id, for the file events of the write tool. Both maps drop each id
  // when its call ends: they only ever hold in-flight calls, never the whole conversation history.
  const starts = new Map<string, unknown>();
  const cancelled = new Set<number>();
  const replays = new Map<number, BrowserRepl>();
  const localTaskDirs = new Map<number, string>();
  const sourceTabs = new Map<number, { url: string; title: string }>();
  const pendingSourceReads = new Map<number, (result: OriginalPageResult) => void>();
  const pendingInventories = new Map<number, (result: BrowserInventoryResult) => void>();
  const nextSourceRead = 1;
  const nextInventory = 1;
  const cancelSignals = new Map<number, AbortController>();
  // Bumped on every settings push; running prompts keep their snapshot, the next prompt uses the new one.
  const configVersion = 0;
  // Catalog/discover requests are answered independently of prompts; a new discover aborts the previous one.
  const pendingDiscovers = new Map<number, AbortController>();
  // Translation batches are stateless; each one only owns its abort controller, dropped once answered.
  const pendingTranslations = new Map<string, AbortController>();
  const tabsWaiters: TabsWaiter[] = [];
  const openingByFile = new Map<string, Promise<Conversation>>();
  const ctx: WorkerContext = {
    port, adapter, agentDir, networkDir, consoleDir,
    settings, configVersion, tabsWaiters, nextSourceRead, nextInventory,
    conversations, sessionStarts, starts, cancelled, replays, localTaskDirs, sourceTabs,
    pendingSourceReads, pendingInventories, cancelSignals, pendingDiscovers, pendingTranslations, openingByFile,
    external: undefined as unknown as WorkerContext["external"],
  };
  // Idle sessions are released after half an hour; a conversation reopened later reloads from its file.
  setInterval(() => releaseStaleConversations(ctx), 10 * 60_000).unref();
  // External Agent backends (ADR 0040) keep their own conversations next to the pi ones above.
  ctx.external = createExternalSessionRunner({
    send: (message: AgentToHost) => send(ctx, message),
    emit: (e, id = null) => event(ctx, e, id),
    adapter,
    settings: () => ctx.settings,
    agentDir,
    configVersion: () => ctx.configVersion,
    refreshTabs: (signal?: AbortSignal) => requestTabs(ctx, signal),
    requestInventory: (id: number, scope: TaskBrowserScope) => requestInventory(ctx, id, scope),
    taskDir: (id) => ctx.localTaskDirs.get(id),
    sourceTab: (id) => ctx.sourceTabs.get(id) ?? null,
    cancelSignal: (id) => ctx.cancelSignals.get(id)?.signal,
    registerRepl: (id, repl) => { ctx.replays.set(id, repl); },
    unregisterRepl: (id) => { ctx.replays.delete(id); },
    isCancelled: (id) => ctx.cancelled.has(id),
  });

  port.on("message", (message: { data: unknown }) => handleMessage(ctx, message.data as HostToAgent));
  port.start();
  send(ctx, { type: "ready" });
}

/** Page-context blocks appended to one user message: the source tab's metadata and the resolved
 * referenced pages. Shared by prompts and steered follow-ups so both carry the same context. */
function contextBlocks(sourcePage: AgentPrompt["sourcePage"], references: readonly ResolvedReference[], firstReference?: number): { referenceBlock: string; sourceBlock: string } {
  const referenceBlock = renderReferences(references, firstReference);
  const sourceBlock = sourcePage
    ? `Original tab for this turn (metadata): ${JSON.stringify({ title: sourcePage.title, url: sourcePage.url })}. The user's wording like 当前页面 or 'this page' names this tab, never a page the task opened; when this tab can serve the request instead of a task page, do it in this tab.`
    : "";
  return { referenceBlock, sourceBlock };
}

function recordGoalReferences(goal: GoalMode, references: readonly ResolvedReference[], firstReference: number): void {
  references.forEach((reference, index) => {
    if (reference.kind !== "unavailable") goal.recordReference(firstReference + index);
  });
}

/** Display caps for one execution node: the panel shows the command and the tool's own output in
 * fixed-height scroll boxes, so a node never needs more than this, and session files stay small. */
const TOOL_INPUT_LIMIT = 8_000;
const TOOL_OUTPUT_LIMIT = 20_000;

/** Tool results can embed base64 screenshots; keep the node readable by replacing long data blobs.
 * The text is the tool's own output (never a JSON dump of the result), so the node can show it as
 * the command's return; a shell tool's structured output is preferred because the model-facing text
 * may already be cut down to its last lines. */
function toolOutputText(result: unknown): string | undefined {
  if (result === undefined) return undefined;
  const { content, structuredContent } = result as { content?: unknown; structuredContent?: unknown };
  const structured = (structuredContent as { output?: unknown } | undefined)?.output;
  const text = typeof structured === "string" && structured ? structured : contentText(content);
  if (!text) return undefined;
  // codemode returns child tool output as an escaped string, so scrub long base64 runs in the text too.
  const scrubbed = text.replace(/[A-Za-z0-9+/]{120,}={0,2}/g, "[binary data]");
  if (scrubbed.length <= TOOL_OUTPUT_LIMIT) return scrubbed;
  // The tail carries the outcome (errors, exit status), so a clipped node keeps the end, as pi does.
  return `…（仅显示最后 ${TOOL_OUTPUT_LIMIT} 个字符，共 ${scrubbed.length} 个）\n${scrubbed.slice(-TOOL_OUTPUT_LIMIT)}`;
}

/** The text parts of a pi tool result, joined; an image-only result (a screenshot) still says so,
 * instead of reading as a call that returned nothing. */
function contentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  let images = 0;
  for (const part of content) {
    const item = part as { type?: unknown; text?: unknown } | null;
    if (item?.type === "text" && typeof item.text === "string") parts.push(item.text);
    else if (item?.type === "image") images += 1;
  }
  if (images) parts.push(`（返回 ${images} 张图片）`);
  return parts.length ? parts.join("\n") : undefined;
}

/** The process exit code a tool reported (pi's shell tools), when it reported one. */
function toolExitCode(result: unknown): number | undefined {
  const code = (result as { structuredContent?: { exit_code?: unknown } } | null | undefined)?.structuredContent?.exit_code;
  return typeof code === "number" && Number.isFinite(code) ? code : undefined;
}

function summarise(args: unknown, max = 200): string | undefined {
  if (args === undefined) return undefined;
  let text: string;
  try {
    text = typeof args === "string" ? args : JSON.stringify(args);
  } catch {
    text = String(args);
  }
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// Entry side effect when started as a utility process.
const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
if (parentPort) startAgentWorker(parentPort);
