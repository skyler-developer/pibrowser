// Owns one agent utility process per window: starts it, carries settings and the tab registry to it,
// relays prompts in and events out, records every task, and makes "stop" mean "kill the process"
// when the agent does not yield. Several conversations may run at once (ADR 0020): every event
// carries the prompt it belongs to, and this class maps prompts to task records.

import { MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { type AgentEvent, type AgentFork, type AgentMode, type AgentSettings, type AgentToHost, type BackendInfo, type BackendModel, type BrowserInventoryResult, type BrowserInventoryTab, type BrowserTrace, type HostToAgent, type DiscoverModelsRequest, type DiscoverModelsResult, type ModelCatalogProvider, type ModelProviderSettings, type TaskCompletion } from "@pibrowser/agent-core";
import { DEFAULT_AGENT_MODE, type AgentState, type ProjectRef, type PromptImage, type PromptReference, type TaskMeta, type TaskOutcome, type TranslateBatchOutcome, type TranslateBatchRequest, type TranslateBatchResult } from "../shared/ipc";
import type { TabManager } from "./tabs";
import type { TaskStore } from "./task-store";
import { blockedTaskHost } from "../shared/blocked-host";
import { CliCallRegistry } from "./cli-calls";
import { AgentCursor } from "./agent-cursor";
import { StaleElementReferenceError } from "./prompt-references";
import { TaskBrowser, type ClaimedTab, type RefusedClaim, type SourceTab } from "./task-browser";
import type { ConversationClaims } from "./conversation-claims";
import { t } from "./ui-text";

const require = createRequire(import.meta.url);
const WORKER_PATH = require.resolve("@pibrowser/agent-core/worker");
/** Grace period after a cancel before the process is killed outright. */
const CANCEL_GRACE_MS = 2_000;
/** The same grace for a prompt an external Agent backend answers: its adapter first asks the CLI to
 *  interrupt and settles the turn itself only after the adapter's own grace (10 s) passes, so the
 *  shell must wait longer before killing the whole agent process. */
const EXTERNAL_CANCEL_GRACE_MS = 12_000;
/** Most model runs one goal-mode task may take, the user's own prompt included (ADR 0029). One run
 *  is one pi agent run: it may hold many tool calls, and ends when the model stops. */
const GOAL_MAX_TURNS = 8;
/** Upper bound for one offline catalog build; without it a stuck worker leaves the settings page
 * loading forever (the renderer only gets an answer when the worker responds). */
const CATALOG_TIMEOUT_MS = 30_000;
/** Upper bound for one model discovery request; matches the worker's own discovery timeout so the
 * host never gives up on a worker that is still within its own bound. */
const DISCOVER_TIMEOUT_MS = 15_000;
/** Upper bound for probing the installed external Agent CLIs and for one backend's model list. */
const BACKEND_TIMEOUT_MS = 30_000;
/** Upper bound for a session-file fork; it is local file I/O, so anything longer is a stuck worker. */
const FORK_TIMEOUT_MS = 10_000;
/** Upper bound for adding a queued follow-up to the running prompt (立即追问); reading referenced
 * pages happens before pi queues the message, so a stuck worker is reported instead of hanging. */
const STEER_TIMEOUT_MS = 30_000;
/** Upper bound for one page-translation batch on the shell side, above the worker's own 60 s limit;
 * the host reports a timeout only when the worker is stuck past its own bound. */
const TRANSLATE_TIMEOUT_MS = 70_000;

export interface AgentProcessOptions {
  debuggingPort: number;
  temporary?: boolean;
  /** Directory for the agent's own state and conversation files. */
  agentDir: string;
  /** This window's network log directory (ADR 0008); the agent reads it with ordinary file tools. */
  networkDir: string;
  /** This window's console log directory (ADR 0025); the agent reads it with ordinary file tools. */
  consoleDir: string;
  /** Current agent-facing settings; re-read on every start and on `updateSettings`. */
  settings(): Promise<AgentSettings>;
  tabs: TabManager;
  tasks: TaskStore;
  verifyElementReferences(references: readonly PromptReference[], sourceDetached: boolean): Promise<PromptReference[]>;
  ownTaskPage(contents: WebContents, onBlocked: (host: string) => void): () => void;
  blockedSites(): readonly string[];
  isForkingSession(file: string): boolean;
  removeUnusedFork(file: string): void;
  /** Shared one-conversation-one-window registry (one entry per session file a window's agent
   * process holds in memory); `claimKey` identifies this window in it. */
  claims: ConversationClaims;
  claimKey: number;
  onEvent(taskId: string | null, event: AgentEvent): void;
  onCompanionTaskStarted?(deviceId: string, conversationId: string, task: TaskMeta, remote: boolean): void;
  onTaskFinished?(taskId: string, outcome: TaskOutcome): void;
  onState(state: AgentState): void;
  onMode(mode: AgentMode): void;
  /** The Agent backend the settings page saved (ADR 0040), read fresh for every prompt: a prompt
   * that names none while one is saved must not quietly run on the built-in agent. */
  savedBackend?(): { id: string; model: string };
}

interface PromptOptions {
  conversation?: string;
  companionId?: string;
  /** A caller-supplied title for a newly created conversation. */
  title?: string;
  /** Only grant task-created pages to prompts started without an interactive user. */
  taskPagesOnly?: boolean;
  continued?: boolean;
  project?: ProjectRef | null;
  images?: PromptImage[];
  markup?: string;
  references?: PromptReference[];
  matchReferenceUrls?: boolean;
  htmlContent?: string;
  modelOverride?: { provider: ModelProviderSettings; apiKey: string };
  /** External Agent backend for this prompt (ADR 0040); ids only, the worker owns the CLI process. */
  backend?: { id: string; model?: string; effort?: string };
  mode?: AgentMode;
  source?: SourceTab | null;
  /** True when the prompt revokes the implicit page grant (取消引用，B-020): main skips the
   * source-tab capture, so the worker gets no sourcePage metadata and a local task borrows no
   * user tab. */
  sourceDetached?: boolean;
  /** Goal mode (ADR 0029), local mode only: the prompt is a goal the task keeps running towards. */
  goal?: boolean;
  /** Renderer id of a queued follow-up, so `queued`/`steered` events name the item they move. */
  queueId?: string;
  /** A queued follow-up may run after this task settles, unless the user stopped it. */
  afterTaskId?: string;
  /** A caller that answers with the built-in agent by design (a scheduled task) is not held to the
   * backend the settings page saved. */
  builtinByDesign?: boolean;
}

interface CompanionPrompt {
  deviceId: string;
  conversationId?: string;
  taskId: string;
  requestHash: string;
  mode: AgentMode;
  admitted(): boolean;
  reserve?(): void;
}

/** One follow-up waiting behind a running task, keyed by the renderer's queueId. */
interface QueuedPrompt {
  id: string;
  text: string;
  options: Omit<PromptOptions, "conversation" | "queueId" | "afterTaskId">;
}

export class AgentProcess {
  private child: UtilityProcess | null = null;
  private port: MessagePortMain | null = null;
  private disposed = false;
  private state: AgentState = "stopped";
  private mode: AgentMode;
  private nextPromptId = 1;
  /** In-flight prompts: prompt id -> task record id, and the reverse for cancel. */
  private readonly tasksByPrompt = new Map<number, string>();
  private readonly promptsByTask = new Map<string, number>();
  /** In-flight prompt id -> the conversation file it runs in (known from the prompt options). */
  private readonly conversationsByPrompt = new Map<number, string | undefined>();
  private readonly uncommittedSessions = new Map<string, Extract<AgentEvent, { kind: "session" }>>();
  /** Prompts that claimed their conversation at accept time but whose worker has not confirmed
   * the file with a session event yet; if the prompt dies before that, the claim is lifted here. */
  private readonly pendingClaims = new Map<number, string>();
  private readonly cancelTimers = new Map<number, NodeJS.Timeout>();
  private readonly taskBrowsers = new Map<number, TaskBrowser>();
  private readonly taskProgress = new Map<number, { handoff: boolean; companion: boolean; waitingForUser: boolean; review: boolean; warnings: boolean; goalMissed: boolean }>();
  /** Queued follow-up prompts per session file (F5): sent while that file's task was running, they
   * fire when it ends unless the user withdraws them or adds one to the current turn (立即追问). A
   * queue is dropped when its task is cancelled, its session file is released or the app resets. */
  private readonly queued = new Map<string, QueuedPrompt[]>();
  /** Queued ids whose steer request is in flight; the drain skips them and they stay in the queue
   * until the worker accepts them, so a cancel meanwhile still counts them in `queued-dropped`. */
  private readonly steering = new Set<string>();
  /** Session files whose drain is starting a queued prompt; a concurrent drain waits for the next end. */
  private readonly draining = new Set<string>();
  /** In-flight start, so two quick prompts share one process launch. */
  private starting: Promise<void> | null = null;
  /** Pending modelCatalog/fork requests by requestId; resolved by the matching worker response,
   * rejected by a process exit so no caller is left waiting. */
  private readonly pendingRequests = new Map<number, { kind: "catalog" | "discover" | "fork" | "steer" | "backends" | "backendModels"; settle: (message: AgentToHost) => void }>();
  private nextRequestId = 1;
  /** Display names of external Agent backends, as the last probe reported them (ADR 0040). */
  private readonly backendNames = new Map<string, string>();
  /** Prompts answered by an external Agent backend (ADR 0040); their cancel grace is longer. */
  private readonly externalPrompts = new Set<number>();
  /** External CLI tasks (ADR 0028): task name -> CLI task state. Ids are negative so they never
   * collide with prompt ids in the worker's replays map. */
  private readonly cliTasks = new Map<string, { id: number; taskDir: string }>();
  /** CLI task names whose pages were grouped (B-075): live tasks and names kept past finish, so
   * the strips keep the group's title for the pages a finished task left behind. */
  private readonly groupedCliTasks = new Set<string>();
  /** Names whose openCliTask is between its check and its cliTasks.set(); reserves the name. */
  private readonly openingCliTasks = new Set<string>();
  private nextCliTaskId = -1;
  /** Pending CLI task frames keyed by call id: a late result from an interrupted or still-running
   * call can never settle a newer frame on the same task. */
  private readonly cliCalls = new CliCallRegistry();
  /** Offline catalog, cached for the process lifetime; a restart rebuilds it from pi's bundled data. */
  private catalogCache: ModelCatalogProvider[] | null = null;
  /** Receipt directories of tasks whose previous process died with their REPL journal open; the
   * next start hands them to the new worker, which settles the entries at boot. */
  private readonly orphanReceiptDirs = new Set<string>();
  /** Pending translate batches by requestId, settled by the worker's translate.batch.result or a
   * process exit. Keyed by the request's own string id, unlike the numeric ids above. */
  private readonly pendingTranslates = new Map<string, { settle: (result: TranslateBatchResult) => void; progress?: (translations: string[]) => void }>();

  constructor(private readonly options: AgentProcessOptions) {
    options.tabs.onChange(() => this.pushTabs());
    // Main applies the saved default right after construction; this names the mode until then.
    this.mode = DEFAULT_AGENT_MODE;
  }

  /** Starts the process if it is not running. Safe to call repeatedly. */
  start(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("agent window is closed"));
    if (this.child) return Promise.resolve();
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const settings = await this.options.settings();
      if (this.disposed) throw new Error("agent window is closed");
      const { port1, port2 } = new MessageChannelMain();
      const child = utilityProcess.fork(WORKER_PATH, [], { stdio: "pipe", serviceName: "pibrowser-agent" });
      child.stdout?.on("data", (d: Buffer) => process.stdout.write(`[agent] ${d}`));
      child.stderr?.on("data", (d: Buffer) => process.stderr.write(`[agent] ${d}`));
      child.on("exit", () => this.handleExit());
      port1.on("message", (event: Electron.MessageEvent) => {
        if (this.port === port1) this.handleMessage(event.data);
      });
      port1.start();
      child.postMessage({ type: "init", debuggingPort: this.options.debuggingPort, settings, agentDir: this.options.agentDir, networkDir: this.options.networkDir, consoleDir: this.options.consoleDir, orphanReceiptDirs: [...this.orphanReceiptDirs] }, [port2]);
      this.orphanReceiptDirs.clear();
      this.child = child;
      this.port = port1;
      this.setState("idle");
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  captureSourceTab(): SourceTab | null {
    const id = this.options.tabs.activeTabId();
    const tab = id ? this.options.tabs.tab(id) : undefined;
    const contents = tab?.view.webContents;
    if (!tab || !contents || contents.isDestroyed()) return null;
    const url = contents.getURL();
    if (!/^https?:\/\//i.test(url)) return null;
    return { tabId: tab.id, title: contents.getTitle(), url, navigationVersion: tab.navigationVersion };
  }

  /** Runs one prompt and resolves to its task record id, which the renderer routes events by.
   * `images` (already validated by the IPC handler) are stored with the task and sent to the agent.
   * `modelOverride` (regenerate with another model) replaces the configured provider for the task
   * and for the session this prompt opens; a conversation already in memory keeps its session.
   * `mode` is the conversation's sticky mode (F5); omitting it falls back to the global switch.
   * A prompt for a session file whose task is still running resolves to "queued" instead: the
   * prompt fires when that task ends, and a "queued" event then carries its new task id.
   * A prompt for a session file another window holds is refused: one conversation runs in one
   * window at a time, and each window's agent process is separate, so only the shared claim
   * registry can see across them. */
  prompt(text: string, options: PromptOptions = {}): Promise<string> {
    return this.submitPrompt(text, options);
  }

  companionPrompt(text: string, conversation: string | undefined, companion: CompanionPrompt): Promise<string> {
    return this.submitPrompt(text, { conversation, mode: companion.mode, source: null, sourceDetached: true }, undefined, companion);
  }

  private async submitPrompt(text: string, options: PromptOptions, draining?: QueuedPrompt, remote?: CompanionPrompt): Promise<string> {
    const { project: selectedProject = null, images, markup, references, matchReferenceUrls, htmlContent, modelOverride, mode, source = this.captureSourceTab(), sourceDetached = false, title, taskPagesOnly, goal, queueId, afterTaskId, companionId, builtinByDesign = false, ...resume } = options;
    let project = selectedProject;
    const elementReference = references?.find((reference) => reference.type === "element");
    const hasLocalReferences = references?.some((reference) => reference.type === "element" || "path" in reference);
    const existingCompanion = remote ? null : companionId ? this.options.tasks.findCompanionConversation(companionId)
      : resume.conversation ? this.options.tasks.companionForSession(resume.conversation) : null;
    if (companionId && (!existingCompanion || existingCompanion.sessionFile !== resume.conversation)) throw new Error(t("手机会话已更新，请从历史记录重新打开。", "The mobile chat has changed. Reopen it from history."));
    const companionTask = remote ?? (existingCompanion ? { deviceId: existingCompanion.deviceId, conversationId: existingCompanion.id } : undefined);
    if (companionTask && (project || images?.length || references?.length || goal)) throw new Error(t("手机会话请发送文本，任务所需的网页和文件可写在消息中。", "Send text in mobile chats. Describe the pages and files needed in your message."));
    const promptMode = companionTask ? mode ?? "chat" : mode ?? (hasLocalReferences ? this.mode : undefined);
    if (hasLocalReferences && promptMode !== "local") {
      throw new Error("请切换到本机模式后发送本地引用。");
    }
    // 取消引用 (B-020, Tabbit side-panel alignment): a detached prompt revokes the implicit page
    // grant — no sourcePage metadata in the model-visible prompt and no borrowed source tab for
    // the task browser. The queued replay carries the flag so a later fire stays detached.
    await this.start();
    if (!this.port) throw new Error("agent process unavailable");
    const settings = await this.options.settings();
    if (draining && (!resume.conversation || !this.queued.get(resume.conversation)?.includes(draining) || this.steering.has(draining.id))) return "queued";
    const verified = elementReference && references ? await this.options.verifyElementReferences(references, sourceDetached) : references;
    // A queued prompt may outlive a reload on the very same route. Use the version of the tab
    // verified for this send so TaskBrowser can still borrow it through the usual source grant.
    let effectiveSource = sourceDetached || companionTask ? null : source;
    if (elementReference) {
      const tab = this.options.tabs.tab(elementReference.tabId);
      const contents = tab?.view.webContents;
      if (!effectiveSource || effectiveSource.tabId !== elementReference.tabId || effectiveSource.url !== elementReference.url
        || !tab || !contents || tab.instanceId !== elementReference.tabInstance || contents.isDestroyed()
        || contents.getURL() !== elementReference.url) {
        throw new StaleElementReferenceError((references ?? []).flatMap((ref) => ref.type === "element" ? [ref.element.nodeId] : []));
      }
      effectiveSource = { ...effectiveSource, navigationVersion: tab.navigationVersion };
    }
    // The queue check, task registration and postMessage below run together after asynchronous reads.
    if (this.disposed || !this.port) throw new Error("agent process unavailable");
    if (companionTask?.conversationId) {
      const id = companionTask.conversationId;
      const history = remote ? this.options.tasks.companionHistoryRecord(id) : null;
      const latest = remote ? history : this.options.tasks.companionRecord(id, companionTask.deviceId);
      if (!latest || latest.sessionFile !== resume.conversation || (history && !this.options.tasks.canContinueFromMobile(history))) {
        throw new Error(t("手机会话已更新，请从历史记录重新打开。", "The mobile chat has changed. Reopen it from history."));
      }
      if (this.options.tasks.companionRunning(companionTask.conversationId)) throw new Error(t("该手机会话正在回复，请稍候。", "This mobile chat is replying. Try again shortly."));
      if (history) project = history.project ?? null;
    }
    if (remote && !remote.admitted()) throw new Error("mobile connection ended");
    if (draining && (!resume.conversation || !this.queued.get(resume.conversation)?.includes(draining) || this.steering.has(draining.id))) return "queued";
    if (afterTaskId && !this.maySendFollowUp(afterTaskId)) throw new Error("上一轮任务已停止，输入已保留。");
    // A prompt that names no backend while the settings page saved one must not quietly fall back to
    // the built-in agent (ADR 0040): the window may not have read the setting yet, or read it and
    // failed. A queued prompt keeps the backend it was accepted with, phone chats stay built-in, and
    // a caller that answers with the built-in agent by design says so.
    if (!builtinByDesign && !draining && !companionTask && !resume.backend && this.options.savedBackend?.().id) {
      throw new Error(t("设置页已选择外部 Agent 后端，但这条消息没有带上它；请在设置 → AI 与 Agent → Agent 后端确认后重试。", "Settings select an external agent backend, but this message does not carry it. Confirm it under Settings → AI and agent → Agent backends, then send again."));
    }
    // A conversation an external Agent answered is not the built-in agent's to continue (ADR 0040
    // decision 3): its transcript and resume cursor live in a session file pi cannot read back, so a
    // message that does not name that backend is refused here — before a running task could queue it.
    if (resume.conversation && !resume.backend && !companionTask && this.options.tasks.usesExternalBackendSession(resume.conversation)) {
      throw new Error(t("该会话由外部 Agent 回答过，请在设置 → AI 与 Agent → Agent 后端里切回对应后端后再发送。", "An external agent answered this conversation; switch back to that backend under Settings → AI and agent → Agent backends before sending."));
    }
    // A running task on the same session file keeps its turn: the follow-up queues behind it.
    const running = resume.conversation ? this.runningPromptFor(resume.conversation) : null;
    if (resume.conversation && running !== null) {
      const runningTaskId = this.tasksByPrompt.get(running);
      if (remote || (!queueId && runningTaskId && this.options.tasks.isRemoteCompanionTask(runningTaskId))) {
        throw new Error(t("该会话正在回复，请稍候。", "This conversation is replying. Try again shortly."));
      }
      if (draining) return "queued";
      const queue = this.queued.get(resume.conversation) ?? [];
      queue.push({ id: queueId ?? randomUUID(), text, options: { continued: resume.continued, project, images, markup, references: verified, matchReferenceUrls, htmlContent, modelOverride, backend: resume.backend, mode: promptMode, source: effectiveSource, sourceDetached, goal } });
      this.queued.set(resume.conversation, queue);
      return "queued";
    }
    if (resume.conversation && this.options.isForkingSession(resume.conversation)) throw new Error("会话正在分叉，请稍候再发送。");
    if (resume.conversation && !this.options.tasks.canResumeSession(resume.conversation)) throw new Error("会话文件已不存在，请重新打开历史或开始新对话。");
    // One conversation, one window: claim the file for this window before any task is created.
    // The claim lasts while this window's agent process keeps the conversation in memory, so a
    // second window never writes (or builds a stale in-memory session against) the same file.
    const claimState = resume.conversation ? this.options.claims.claim(resume.conversation, this.options.claimKey) : "new";
    if (claimState === "refused") {
      throw new Error("该会话已在另一个窗口中打开。请在那个窗口继续使用它；要在这里使用，请在那边关闭该窗口或删除该会话后再试。");
    }
    try {
      remote?.reserve?.();
      // A phone conversation runs on the built-in agent: the companion path has no external backend,
      // so a backend that slipped in with the options is dropped here rather than in the worker.
      const resumeForWorker = companionTask ? { ...resume, matchReferenceUrls, backend: undefined } : { ...resume, matchReferenceUrls };
      const taskId = this.beginPrompt(text, { port: this.port, claimState, project, images, markup, references: verified, htmlContent, modelOverride, promptMode, source: effectiveSource, sourceDetached: sourceDetached || Boolean(companionTask), resume: resumeForWorker, settings, title, taskPagesOnly: taskPagesOnly || Boolean(companionTask), goal, companion: companionTask });
      if (draining && resume.conversation) this.removeQueued(resume.conversation, draining.id);
      return taskId;
    } catch (error) {
      // Nothing was sent to the worker. Only a claim this prompt created is unwound; one the
      // window already held (its worker still holds the conversation) must outlive this prompt.
      if (claimState === "new" && resume.conversation) this.options.claims.release(resume.conversation, this.options.claimKey);
      throw error;
    }
  }

  /** The synchronous tail of `prompt`, from tab push to the worker message: everything between
   * the claim and a running task. It runs after the caller's last await, so claim, registration
   * and postMessage stay back to back with no interleaving point. */
  private beginPrompt(text: string, parts: {
    port: MessagePortMain;
    claimState: "new" | "held";
    project: ProjectRef | null;
    images?: PromptImage[];
    markup?: string;
    references?: PromptReference[];
    htmlContent?: string;
    modelOverride?: { provider: ModelProviderSettings; apiKey: string };
    promptMode: AgentMode | undefined;
    source: SourceTab | null;
    sourceDetached: boolean;
    title?: string;
    taskPagesOnly?: boolean;
    goal?: boolean;
    companion?: { deviceId: string; conversationId?: string; taskId?: string; requestHash?: string };
    resume: Pick<PromptOptions, "conversation" | "continued" | "matchReferenceUrls" | "backend">;
    settings: AgentSettings;
  }): string {
    const { port, claimState, project, images, markup, references, htmlContent, modelOverride, promptMode, source, sourceDetached, resume, settings, title, taskPagesOnly, goal, companion } = parts;
    this.pushTabs();
    // The model the task actually runs with is resolved once, from the settings in effect now;
    // saving settings mid-run never rewrites this record. An override wins over the settings.
    const provider = modelOverride?.provider ?? settings.provider;
    // An external backend (ADR 0040) answers with its own account and model, so the record names
    // that backend instead of a pi provider the task never calls.
    const backend = resume.backend;
    const model = backend
      ? { providerId: backend.id, providerName: this.backendDisplayName(backend.id), modelId: backend.model ?? "", modelName: backend.model ?? this.backendDisplayName(backend.id) }
      : {
        providerId: provider.id,
        providerName: this.providerDisplayName(provider),
        modelId: provider.model,
        modelName: this.modelName(provider),
      };
    const task = this.options.tasks.begin({
      text,
      title,
      temporary: this.options.temporary,
      mode: promptMode ?? this.mode,
      ...model,
      ...(backend ? { externalBackend: true as const } : {}),
      ...(companion ? { companion } : {}),
      ...(project ? { projectId: project.id, projectName: project.name, projectPath: project.path } : {}),
      ...(source ? { sourceUrl: source.url } : {}),
      ...(sourceDetached ? { sourceDetached: true as const } : {}),
      ...(images?.length ? { images, ...(markup ? { markup } : {}) } : {}),
      ...(references?.length ? { references } : {}),
      ...(htmlContent ? { htmlContent } : {}),
    });
    const promptId = this.nextPromptId++;
    this.tasksByPrompt.set(promptId, task.id);
    this.promptsByTask.set(task.id, promptId);
    if (backend) this.externalPrompts.add(promptId);
    this.conversationsByPrompt.set(promptId, resume.conversation);
    if (companion) this.options.onCompanionTaskStarted?.(companion.deviceId, task.conversationId, task, Boolean(companion.taskId));
    // Announce the resolved model with the task established but before the prompt reaches the
    // worker, so the panel and the task log can say which model is actually answering. An external
    // backend announces its own from the agent process, which knows the CLI's real model.
    if (!backend) {
      const modelEvent: AgentEvent = { kind: "model", ...model };
      this.options.onEvent(task.id, modelEvent);
      this.recordTaskEvent(task.id, modelEvent);
    }
    // Until the worker's session event names the file, a claim this prompt created has no holder
    // behind it; if the prompt dies that early, `finishPrompt` lifts it (the worker would never
    // report a release). A claim the window already held is tracked by its existing conversation.
    if (resume.conversation && claimState === "new") this.pendingClaims.set(promptId, resume.conversation);
    const mode = promptMode ?? this.mode;
    if (mode === "local") {
      this.taskProgress.set(promptId, { handoff: false, companion: Boolean(companion), waitingForUser: false, review: false, warnings: false, goalMissed: false });
      this.taskBrowsers.set(promptId, new TaskBrowser(this.options.tabs, source, () => this.options.blockedSites(), (contents) => this.options.ownTaskPage(contents, (host) => {
        if (!this.taskBrowsers.has(promptId)) return;
        const event: AgentEvent = { kind: "blocked", host, callId: "" };
        this.options.onEvent(task.id, event);
        this.recordTaskEvent(task.id, event);
      }), (targets) => {
        if (this.taskBrowsers.has(promptId)) port.postMessage({ type: "task.browser.targets", id: promptId, targets });
      }, resume.conversation, (trace) => this.recordTrace(task.id, trace), taskPagesOnly, new AgentCursor()));
    }
    const readableSource = source && !blockedTaskHost(source.url, this.options.blockedSites()) ? source : null;
    this.setState("running");
    const companionScope = companion ? (mode === "local" ? { companionLocal: true as const } : { textOnly: true as const }) : {};
    port.postMessage({ type: "prompt", id: promptId, text, mode, ...companionScope, ...(mode === "local" ? { taskDir: this.options.tasks.receiptDirectory(task.id), ...(readableSource ? { sourcePage: { type: "webpage", tabId: readableSource.tabId, title: readableSource.title, url: readableSource.url } } : {}), ...(goal ? { goal: { maxTurns: GOAL_MAX_TURNS } } : {}) } : {}), ...resume, ...(project ? { projectPath: project.path } : {}), ...(images?.length ? { images } : {}), ...(references?.length ? { references } : {}), ...(htmlContent ? { htmlContent } : {}), ...(modelOverride ? { provider: modelOverride.provider, apiKey: modelOverride.apiKey } : {}) });
    return task.id;
  }

  /** The prompt id of the task running against this session file, or null when none is. */
  private runningPromptFor(conversation: string): number | null {
    for (const [promptId, file] of this.conversationsByPrompt) {
      if (file === conversation && this.tasksByPrompt.has(promptId)) return promptId;
    }
    return null;
  }

  /** True when a task is running against this session file. */
  isRunningConversation(conversation: string): boolean {
    return this.runningPromptFor(conversation) !== null;
  }

  private maySendFollowUp(taskId: string): boolean {
    const promptId = this.promptsByTask.get(taskId);
    if (promptId !== undefined) return !this.cancelTimers.has(promptId);
    const outcome = this.options.tasks.outcome(taskId);
    return outcome !== undefined && outcome !== "cancelled";
  }

  /** Removes a queued follow-up by id from whichever queue holds it (a late-accepted steer after
   * the shell already gave up waiting). */
  private forgetQueued(queueId: string): void {
    for (const [conversation, queue] of this.queued) {
      const index = queue.findIndex((item) => item.id === queueId);
      if (index < 0) continue;
      queue.splice(index, 1);
      if (queue.length === 0) this.queued.delete(conversation);
      return;
    }
  }

  private removeQueued(conversation: string, queueId: string): boolean {
    const queue = this.queued.get(conversation);
    const index = queue?.findIndex((item) => item.id === queueId) ?? -1;
    if (!queue || index < 0) return false;
    queue.splice(index, 1);
    if (queue.length === 0) this.queued.delete(conversation);
    return true;
  }

  /** Reports whether a follow-up was withdrawn before the host sent it to the worker. */
  dequeue(conversation: string, queueId: string): boolean {
    return !this.steering.has(queueId) && this.removeQueued(conversation, queueId);
  }

  /** Adds one queued follow-up to the conversation's running prompt (立即追问): pi delivers it after
   * the current assistant turn finishes its tool calls, before the next model call. The item stays
   * in the queue until the worker accepts it, so a cancel meanwhile still drops it with its
   * neighbours; a refusal leaves it queued and rejects with the worker's reason. */
  async steerQueued(conversation: string, queueId: string): Promise<void> {
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const promptId = this.runningPromptFor(conversation);
    const item = this.queued.get(conversation)?.find((candidate) => candidate.id === queueId);
    if (promptId === null || this.cancelTimers.has(promptId) || !item) throw new Error("任务已结束，无法追加到当前轮次。");
    if (this.steering.has(queueId)) throw new Error("这条消息正在追加到当前轮次，请稍候。");
    this.steering.add(queueId);
    const requestId = this.nextRequestId++;
    let drainAfter = false;
    try {
      const sourceReferences = item.options.references;
      const references = sourceReferences?.some((reference) => reference.type === "element")
        ? await this.options.verifyElementReferences(sourceReferences, Boolean(item.options.sourceDetached)) : sourceReferences;
      if (this.port !== port || this.runningPromptFor(conversation) !== promptId || this.cancelTimers.has(promptId) || !this.queued.get(conversation)?.includes(item)) {
        throw new Error("任务已结束，无法追加到当前轮次。");
      }
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingRequests.delete(requestId);
          reject(new Error("立即追问请求超时"));
        }, STEER_TIMEOUT_MS);
        timer.unref();
        this.pendingRequests.set(requestId, {
          kind: "steer",
          settle: (message) => {
            clearTimeout(timer);
            if (message.type === "steer.result" && message.ok) resolve();
            else reject(new Error(message.type === "steer.result" ? message.error ?? "立即追问失败" : "立即追问失败"));
          },
        });
        const source = item.options.source;
        const sourcePage = source && !item.options.sourceDetached && !blockedTaskHost(source.url, this.options.blockedSites())
          ? { type: "webpage" as const, tabId: source.tabId, title: source.title, url: source.url }
          : undefined;
        port.postMessage({
          type: "steer",
          requestId,
          promptId,
          queueId,
          conversation,
          text: item.text,
          ...(item.options.images?.length ? { images: item.options.images, ...(item.options.markup ? { markup: item.options.markup } : {}) } : {}),
          ...(references?.length ? { references } : {}),
          ...(references?.some((reference) => reference.type === "element") && item.options.htmlContent ? { htmlContent: item.options.htmlContent } : {}),
          ...(item.options.matchReferenceUrls ? { matchReferenceUrls: true } : {}),
          ...(sourcePage ? { sourcePage } : {}),
        });
      });
      this.removeQueued(conversation, queueId);
    } catch (error) {
      if (error instanceof StaleElementReferenceError) this.returnStaleElementPrompt(conversation, queueId, error.nodeIds);
      // Other refusals leave the item queued, so it can become the next turn if the task ended.
      drainAfter = !this.isRunningConversation(conversation);
      throw error;
    } finally {
      this.steering.delete(queueId);
      if (drainAfter) void this.drainQueue(conversation);
    }
  }

  /** Best-effort display name: the cached catalog's model name, else the custom config's, else the id. */
  private modelName(provider: ModelProviderSettings): string {
    const custom = provider.custom?.models.find((model) => model.id === provider.model);
    const builtin = this.catalogCache?.find((entry) => entry.id === provider.id)?.models.find((model) => model.id === provider.model);
    return custom?.name ?? builtin?.name ?? provider.model;
  }

  /** Best-effort provider display name: the cached catalog's name, else the id. */
  private providerDisplayName(provider: ModelProviderSettings): string {
    return this.catalogCache?.find((entry) => entry.id === provider.id)?.name ?? provider.name ?? provider.id;
  }

  /** Best-effort display name of an external backend: what the last probe reported, else its id. */
  private backendDisplayName(id: string): string {
    return this.backendNames.get(id) ?? id;
  }

  /** Releases conversations that are not running; a prompt without a conversation file starts fresh. */
  reset(): void {
    this.port?.postMessage({ type: "reset" });
    this.queued.clear();
  }

  /** Releases one idle conversation so the shell can delete its session file. */
  releaseConversation(sessionFile: string): void {
    this.port?.postMessage({ type: "release", sessionFile });
    this.queued.delete(sessionFile);
  }

  /** The tasks in this window that still own their records and receipts. */
  runningTaskIds(): Set<string> {
    return new Set(this.tasksByPrompt.values());
  }

  /** Copies the saved session in the worker and returns the new file path. */
  async forkConversation(request: Omit<AgentFork, "type" | "requestId">): Promise<string> {
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`分叉会话请求超时（${FORK_TIMEOUT_MS / 1000} 秒）`));
      }, FORK_TIMEOUT_MS);
      timer.unref();
      this.pendingRequests.set(requestId, {
        kind: "fork",
        settle: (message) => {
          clearTimeout(timer);
          if (message.type === "fork.result") resolve(message.sessionFile);
          else if (message.type === "fork.failure") reject(new Error(message.message));
        },
      });
      port.postMessage({ type: "fork", requestId, ...request });
    });
  }

  /** Pushes the current settings; open conversations are dropped so the next prompt uses them. */
  async updateSettings(): Promise<void> {
    if (!this.port) return;
    this.port.postMessage({ type: "settings", settings: await this.options.settings() });
  }

  /** Aborts the prompt behind a task; other conversations keep running. Fallback: if the worker has
   * not yielded within the grace period (stuck event loop, hung model stream) the process is killed
   * outright, which also ends every other conversation running in it — all recorded as failed. A
   * prompt an external Agent backend answers gets the longer grace: its adapter waits out the CLI's
   * own interrupt grace before settling the turn, and the kill must not beat it to the process. */
  cancel(taskId: string): void {
    const promptId = this.promptsByTask.get(taskId);
    if (promptId === undefined) return;
    if (this.cancelTimers.has(promptId)) return;
    this.port?.postMessage({ type: "cancel", id: promptId });
    // Repeated Stop requests keep the first deadline, including a retry after a lost reply.
    const timer = setTimeout(() => this.kill(), this.externalPrompts.has(promptId) ? EXTERNAL_CANCEL_GRACE_MS : CANCEL_GRACE_MS);
    timer.unref();
    this.cancelTimers.set(promptId, timer);
  }

  /** The offline built-in catalog, answered by the agent process and cached per process lifetime.
   * A request that never gets a worker response rejects after CATALOG_TIMEOUT_MS instead of
   * leaving the settings page loading forever. */
  async modelCatalog(): Promise<ModelCatalogProvider[]> {
    if (this.catalogCache) return this.catalogCache;
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    const providers = await new Promise<ModelCatalogProvider[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`模型目录请求超时（${CATALOG_TIMEOUT_MS / 1000} 秒）`));
      }, CATALOG_TIMEOUT_MS);
      timer.unref();
      this.pendingRequests.set(requestId, {
        kind: "catalog",
        settle: (message) => {
          clearTimeout(timer);
          if (message.type === "modelCatalog.result") resolve(message.providers);
          else if (message.type === "modelCatalog.failure") reject(new Error(message.message));
        },
      });
      port.postMessage({ type: "modelCatalog.list", requestId });
    });
    this.catalogCache = providers;
    return providers;
  }

  /** Fetches a custom endpoint's model list through the agent process. Like the catalog request,
   * a worker that never answers is settled after DISCOVER_TIMEOUT_MS instead of left pending. */
  async discoverModels(request: DiscoverModelsRequest): Promise<DiscoverModelsResult> {
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    return new Promise<DiscoverModelsResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        resolve({ status: "network", message: `模型发现请求超时（${DISCOVER_TIMEOUT_MS / 1000} 秒）` });
      }, DISCOVER_TIMEOUT_MS);
      timer.unref();
      this.pendingRequests.set(requestId, {
        kind: "discover",
        settle: (message) => {
          clearTimeout(timer);
          if (message.type === "modelCatalog.discoverResult") resolve(message.result);
          else resolve({ status: "network", message: "agent process 已退出" });
        },
      });
      port.postMessage({ type: "modelCatalog.discover", requestId, request });
    });
  }

  /** The installed external Agent backends and their probe state (ADR 0040). */
  async listBackends(): Promise<BackendInfo[]> {
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    const backends = await new Promise<BackendInfo[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`Agent 后端列表请求超时（${BACKEND_TIMEOUT_MS / 1000} 秒）`));
      }, BACKEND_TIMEOUT_MS);
      timer.unref();
      this.pendingRequests.set(requestId, {
        kind: "backends",
        settle: (message) => {
          clearTimeout(timer);
          if (message.type === "backend.list.result") resolve(message.backends);
          else if (message.type === "backend.list.failure") reject(new Error(message.message));
        },
      });
      port.postMessage({ type: "backend.list", requestId });
    });
    // The display names a task record needs later; a prompt must not wait for another probe.
    for (const backend of backends) this.backendNames.set(backend.id, backend.displayName);
    return backends;
  }

  /** One backend's models, discovered by the agent process through that provider's own channel. */
  async listBackendModels(backendId: string): Promise<BackendModel[]> {
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    return await new Promise<BackendModel[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`Agent 后端模型列表请求超时（${BACKEND_TIMEOUT_MS / 1000} 秒）`));
      }, BACKEND_TIMEOUT_MS);
      timer.unref();
      this.pendingRequests.set(requestId, {
        kind: "backendModels",
        settle: (message) => {
          clearTimeout(timer);
          if (message.type === "backend.models.result") resolve(message.models);
          else if (message.type === "backend.models.failure") reject(new Error(message.message));
        },
      });
      port.postMessage({ type: "backend.models", requestId, backendId });
    });
  }

  /** Hard stop: the agent process is the only thing that dies; the browser keeps running. */
  kill(): void {
    this.child?.kill();
  }

  /** Keeps the closing window's tasks visible to retention until the worker has actually exited. */
  dispose(): Promise<void> {
    this.disposed = true;
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      child.once("exit", () => resolve());
      child.kill();
    });
  }

  /** Fans a shell prompt event (ADR 0036) out to every task browser; the one owning the page
   * forwards it to its worker's receipts. */
  notifyHostEvent(contentsId: number, params: { kind: string; state: string; origin?: string; detail?: string }): void {
    for (const browser of this.taskBrowsers.values()) browser.hostEventForContents(contentsId, params);
  }

  /** Opens an external CLI task (ADR 0028): the same task-browser machinery a local prompt gets,
  * minus the model and the session. The CLI task claims no source tab; pages it opens join the
  * task group keyed by the task name, like panel tasks (PRD §10 第 47 项), and result pages it
  * keeps are retained under that name, so a task reopened with the same name reuses them — the
  * task name plays the conversation's role (ADR 0019). `--claim tab:<id>` claims the user's
  * tabs before the implicit page exists, so a task that works in tabs the user already has open
  * leaves no blank tab behind; a script can still claim more with claimTab, exactly as panel
  * prompts do. */
  async openCliTask(task: string, claims: readonly string[] = []): Promise<{ claimed: ClaimedTab[]; refused: RefusedClaim[] }> {
    await this.start();
    if (!this.port) throw new Error("agent process unavailable");
    if (this.cliTasks.has(task) || this.openingCliTasks.has(task)) throw new Error("A CLI task with this name is already open; finish it or pick another name.");
    const port = this.port;
    this.openingCliTasks.add(task);
    try {
      const id = this.nextCliTaskId--;
      const taskDir = this.options.tasks.cliReceiptDirectory(task);
      const browser = new TaskBrowser(this.options.tabs, null, () => this.options.blockedSites(), (contents) => this.options.ownTaskPage(contents, () => { /* CLI tasks surface blocks through receipts, not panel events. */ }), (targets) => {
        if (this.port) this.port.postMessage({ type: "task.browser.targets", id, targets });
      }, task, undefined, false, new AgentCursor());
      this.taskBrowsers.set(id, browser);
      // The name is published only after the task's first pages (its claims, or the implicit page)
      // and the worker's REPL task both exist: until then the reservation makes a concurrent
      // request with the same name fail at this check instead of consuming this task's opening
      // receipt. A failure unwinds the entry so the name is not half-registered.
      let taskFrameSent = false;
      let claimed: ClaimedTab[] = [];
      try {
        // The claims come first: a tab this task may not take fails the command here, before any
        // page exists, instead of running the script against a blank page it never asked for.
        const result = claims.length > 0 ? await browser.claimTabs(claims) : { claimed: [], refused: [] };
        if (result.refused.length > 0) throw new Error(claimRefusal(result.refused));
        claimed = result.claimed;
        // A task that opened on the user's tabs needs no implicit page; the browser opens one only
        // if every claim fails when the worker connects.
        if (claims.length === 0) await browser.openInitialPage();
        taskFrameSent = this.port === port;
        const callId = this.cliCalls.allocate();
        const opened = (await this.cliWait(callId, { type: "cli.task", id, callId, taskDir })) as { status?: unknown; message?: unknown } | null;
        if (opened?.status === "error") throw new Error(typeof opened.message === "string" ? opened.message : "agent process could not open the CLI task");
        // A process death resolves the waiter with an error receipt after handleExit already
        // cleared cliTasks; publishing now would register a ghost entry against the dead process.
        if (this.port !== port) throw new Error("agent process stopped while opening the CLI task; retry.");
      } catch (error) {
        // The task never opened, so nothing would ever finish its browser: let the implicit task
        // page and the task-page policy go before the error reaches the caller.
        this.releaseTaskBrowser(id);
        if (taskFrameSent) this.orphanReceiptDirs.add(taskDir);
        throw error;
      }
      this.cliTasks.set(task, { id, taskDir });
      this.groupedCliTasks.add(task);
      return { claimed, refused: [] };
    } finally {
      this.openingCliTasks.delete(task);
    }
  }

  /** Claims tabs for a CLI task that is already open: a `--claim` on a later call takes the tabs
   * now instead of being ignored, and a tab the task may not take fails the command. */
  async claimCliTask(task: string, claims: readonly string[]): Promise<{ claimed: ClaimedTab[]; refused: RefusedClaim[] }> {
    const entry = this.cliTasks.get(task);
    const browser = entry ? this.taskBrowsers.get(entry.id) : undefined;
    if (!browser) return Promise.reject(new Error("No CLI task with this name is open; open it with nodejs first."));
    const result = await browser.claimTabs(claims);
    if (result.refused.length > 0) throw new Error(claimRefusal(result.refused));
    return result;
  }

  /** Registers a waiter for one call id and sends the frame; the matching cli.task.result is routed
   * by call id, so a stale waiter or a late result cannot swallow another frame's receipt. */
  private cliWait(callId: number, frame: HostToAgent): Promise<unknown> {
    const port = this.port;
    if (!port) return Promise.reject(new Error("agent process unavailable"));
    return this.cliCalls.wait(callId, () => port.postMessage(frame));
  }

  /** Runs one script on an open CLI task; resolves with the raw receipt JSON. */
  async runCliTask(task: string, input: { code: string; effect: "read" | "mutate"; requestId?: string; waitMs?: number; deadlineMs?: number }): Promise<unknown> {
    return this.cliRequest(task, (id, callId) => ({ type: "cli.task.run", id, callId, code: input.code, effect: input.effect, ...(input.requestId !== undefined ? { requestId: input.requestId } : {}), ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}), ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}) }));
  }

  /** Lists the tabs an open CLI task can see; resolves with the plain tab-list JSON. */
  cliInventory(task: string): Promise<unknown> {
    return this.cliRequest(task, (id, callId) => ({ type: "cli.task.inventory", id, callId }));
  }

  /** Tab inventory for CLI diagnose, read straight from the shell registry: no temporary task,
   * worker or blank page is opened. Each entry has the same claimability fields as tabList(). */
  cliTabList(): BrowserInventoryTab[] {
    const blockedSites = this.options.blockedSites();
    return this.options.tabs.listForAgent().map((tab) => {
      const reason = this.options.tabs.taskClaimBlock(tab.id, blockedSites);
      return { tabId: tab.id, url: tab.url, title: tab.title.slice(0, 200), role: "user-original", original: false, claimable: !reason, ...(reason ? { reason } : {}) };
    });
  }

  /** Queries one receipt on an open CLI task. */
  cliQuery(task: string, requestId: string, waitMs?: number): Promise<unknown> {
    return this.cliRequest(task, (id, callId) => ({ type: "cli.task.query", id, callId, requestId, ...(waitMs !== undefined ? { waitMs } : {}) }));
  }

  /** The worker sends task.browser.finish before replying, just as it does on idle expiry. */
  finishCliTask(task: string): Promise<unknown> {
    return this.cliRequest(task, (id, callId) => ({ type: "cli.task.finish", id, callId }));
  }

  /** The CLI task map for the bridge: names and liveness. */
  cliTaskNames(): string[] {
    return [...this.cliTasks.keys()];
  }

  /** Whether a task-group id names a CLI task this process grouped (B-075), live or finished. */
  cliGroupedTask(name: string): boolean {
    return this.groupedCliTasks.has(name);
  }

  private cliRequest(task: string, frame: (id: number, callId: number) => HostToAgent): Promise<unknown> {
    const entry = this.cliTasks.get(task);
    if (!entry) return Promise.reject(new Error("No CLI task with this name is open; open it with nodejs first."));
    const callId = this.cliCalls.allocate();
    return this.cliWait(callId, frame(entry.id, callId));
  }

  currentState(): AgentState {
    return this.state;
  }

  currentMode(): AgentMode {
    return this.mode;
  }

  /** Applies to prompts sent from now on; running conversations keep their mode (ADR 0020). */
  setMode(mode: AgentMode): void {
    this.mode = mode;
    this.options.onMode(mode);
  }

  /** Translates one page-translation batch (no session, nothing persisted) on the settings' default
   * model unless the request names another. Never throws: a failed batch resolves as
   * `{ ok: false, error }`, and a cancelled one's error contains "cancelled". */
  async translateBatch(request: TranslateBatchRequest, options?: { signal?: AbortSignal; progress?: (translations: string[]) => void }): Promise<TranslateBatchOutcome> {
    const signal = options?.signal;
    if (signal?.aborted) return { ok: false, error: "cancelled" };
    try { await this.start(); } catch { return { ok: false, error: "agent process unavailable" }; }
    if (signal?.aborted) return { ok: false, error: "cancelled" };
    const port = this.port;
    if (!port) return { ok: false, error: "agent process unavailable" };
    const requestId = request.requestId;
    return new Promise((resolve) => {
      const stop = (error: string) => {
        this.translateCancel(requestId);
        settle({ type: "translate.batch.result", requestId, ok: false, error });
      };
      const abort = () => stop("cancelled");
      const settle = (message: TranslateBatchResult) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        this.pendingTranslates.delete(requestId);
        if (message.ok && message.translations) resolve({ ok: true, translations: message.translations });
        else resolve({ ok: false, error: message.error ?? "翻译失败" });
      };
      const timer = setTimeout(() => stop(`翻译请求超时（${TRANSLATE_TIMEOUT_MS / 1000} 秒）`), TRANSLATE_TIMEOUT_MS);
      timer.unref();
      this.pendingTranslates.set(requestId, { settle, progress: options?.progress });
      signal?.addEventListener("abort", abort, { once: true });
      try { port.postMessage(request); } catch { settle({ type: "translate.batch.result", requestId, ok: false, error: "agent process unavailable" }); }
    });
  }

  /** Aborts the translate batch with this request id; a batch that already answered is a no-op. */
  private translateCancel(requestId: string): void {
    try { this.port?.postMessage({ type: "translate.cancel", requestId }); } catch { /* The worker has already stopped. */ }
  }

  private handleMessage(message: unknown): void {
    // translate.batch.result answers the shell-initiated batches and is settled before the
    // AgentToHost traffic below (the wire is the trust boundary here, so the fields are checked).
    if (isTranslateBatchResult(message)) {
      const pending = this.pendingTranslates.get(message.requestId);
      if (pending) {
        this.pendingTranslates.delete(message.requestId);
        pending.settle(message);
      }
      return;
    }
    const msg = message as AgentToHost;
    if (msg.type === "translate.batch.progress") {
      if (typeof msg.requestId === "string" && Array.isArray(msg.translations) && msg.translations.every((line) => typeof line === "string")) {
        this.pendingTranslates.get(msg.requestId)?.progress?.(msg.translations);
      }
    } else if (msg.type === "tabs.request") this.pushTabs();
    else if (msg.type === "task.browser.command") {
      const port = this.port;
      const send = (message: object) => { if (this.port === port) port?.postMessage({ type: "task.browser.response", id: msg.id, connection: msg.connection, message }); };
      const browser = this.taskBrowsers.get(msg.id);
      if (browser) void browser.receive(msg.connection, msg.scope, msg.message, send);
      else {
        const command = msg.message as { id?: number; sessionId?: string } | null;
        if (command && Number.isSafeInteger(command.id)) send({ id: command.id, sessionId: command.sessionId, error: { message: "No active local browser task" } });
      }
    } else if (msg.type === "task.browser.readSource") {
      const port = this.port;
      const browser = this.taskBrowsers.get(msg.id);
      const reply = (text: string, ok: boolean) => {
        if (port === this.port) port?.postMessage({ type: "task.browser.sourceResult", requestId: msg.requestId, text, ok });
      };
      if (browser) void browser.readSource().then((text) => reply(text, true), (error: Error) => reply(error.message, false));
      else reply("No active local browser task.", false);
    } else if (msg.type === "task.browser.inventory") {
      let result: BrowserInventoryResult;
      try {
        const browser = this.taskBrowsers.get(msg.id);
        result = browser
          ? { status: "ok", tabs: browser.inventory(msg.scope) }
          : { status: "error", message: "No active local browser task." };
      } catch (error) {
        result = { status: "error", message: (error as Error).message };
      }
      this.port?.postMessage({ type: "task.browser.inventoryResult", requestId: msg.requestId, result });
    } else if (msg.type === "task.browser.close") this.taskBrowsers.get(msg.id)?.closeConnection(msg.connection);
    else if (msg.type === "task.browser.finish") this.releaseTaskBrowser(msg.id);
    else if (msg.type === "conversations.released") {
      // The worker dropped idle sessions from memory. Files a prompt of ours still names are kept:
      // that prompt was accepted while the release was in flight and its worker is reopening the
      // file, so dropping the claim here would let another window hold the same file in parallel.
      const live = new Set([...this.conversationsByPrompt.values(), ...this.pendingClaims.values()]);
      for (const file of msg.sessionFiles) if (file && !live.has(file)) this.options.claims.release(file, this.options.claimKey);
    } else if (msg.type === "cli.task.result") {
      this.cliCalls.settle(msg.callId, msg.receipt);
    } else if (msg.type === "fork.result" || msg.type === "fork.failure" || msg.type === "modelCatalog.result" || msg.type === "modelCatalog.failure" || msg.type === "modelCatalog.discoverResult" || msg.type === "steer.result" || msg.type === "backend.list.result" || msg.type === "backend.list.failure" || msg.type === "backend.models.result" || msg.type === "backend.models.failure") {
      const pending = this.pendingRequests.get(msg.requestId);
      if (pending) {
        this.pendingRequests.delete(msg.requestId);
        pending.settle(msg);
      } else if (msg.type === "fork.result") {
        // A timed-out fork no longer has a caller to commit its task records.
        this.options.removeUnusedFork(msg.sessionFile);
      }
    } else if (msg.type === "event") {
      const promptId = msg.id;
      const taskId = promptId === null ? null : this.tasksByPrompt.get(promptId) ?? null;
      let event = msg.event;
      if (promptId !== null && event.kind === "browser-receipt") this.recordReceipt(promptId, event);
      if (promptId !== null && event.kind === "done") event = { ...event, completion: this.completion(promptId) };
      // A goal that ended any way but complete makes the task's outcome carry a warning.
      if (promptId !== null && event.kind === "goal" && event.status !== "active" && event.status !== "complete") this.progress(promptId).goalMissed = true;
      // Trace is log-only: no renderer snapshot work is needed for an event that renders no row.
      if (event.kind !== "browser-trace") this.options.onEvent(taskId, event);
      // A steer the worker accepted is no longer waiting in this window's queue, even when the
      // shell's request already timed out and a late answer may still arrive.
      if (event.kind === "steered") this.forgetQueued(event.queueId);
      // History replays the final message and any visible reasoning, not stream updates.
      if (taskId && event.kind !== "text_delta" && event.kind !== "thinking_delta" && event.kind !== "thinking_end" &&
          (event.kind !== "thinking" || event.text.trim())) this.recordTaskEvent(taskId, event);
      if (event.kind === "session" && taskId) {
        try {
          this.options.tasks.attachSession(taskId, event.sessionFile, event.sessionStartId);
        } catch (error) {
          this.uncommittedSessions.set(taskId, event);
          console.warn("[history] could not attach task to its session:", error);
        }
        // A conversation file is only known once the worker's session event arrives; record it
        // per prompt so a follow-up on the same conversation queues behind the right task (F5).
        if (promptId !== null) {
          this.conversationsByPrompt.set(promptId, event.sessionFile);
          // The claim taken at accept time (or missing, for a worker-created file) is now held by
          // a real in-memory conversation, so it lasts until the worker reports its release.
          this.pendingClaims.delete(promptId);
          if (this.options.claims.claim(event.sessionFile, this.options.claimKey) === "refused") {
            // Unreachable while the release guard keeps our own live files claimed; if it ever
            // fires, this window's worker is writing a file another window also holds, so say so.
            console.error(`[agent] conversation ${event.sessionFile} was claimed by another window while this one held it`);
          }
        }
        this.taskBrowsers.get(promptId ?? -1)?.bindConversation(event.sessionFile);
      }
      if (event.kind === "done" || event.kind === "cancelled" || event.kind === "error") {
        if (promptId !== null) this.finishPrompt(promptId, event.kind === "done" ? event.completion ?? "done" : event.kind === "cancelled" ? "cancelled" : "failed", {
          ...("sessionFile" in event && event.sessionFile ? { sessionFile: event.sessionFile } : {}),
          ...(event.sessionEndId ? { sessionEndId: event.sessionEndId } : {}),
        });
      }
    }
  }

  private releaseTaskBrowser(id: number): void {
    this.taskBrowsers.get(id)?.finish();
    this.taskBrowsers.delete(id);
    if (id >= 0) return;
    // An old task's finish must never remove a new task opened under the same name.
    for (const [task, entry] of this.cliTasks) {
      if (entry.id === id) {
        this.cliTasks.delete(task);
        break;
      }
    }
  }

  private progress(id: number) {
    let progress = this.taskProgress.get(id);
    if (!progress) {
      progress = { handoff: false, companion: false, waitingForUser: false, review: false, warnings: false, goalMissed: false };
      this.taskProgress.set(id, progress);
    }
    return progress;
  }

  private completion(id: number): TaskCompletion {
    const progress = this.progress(id);
    if (progress.handoff || progress.waitingForUser) return "needs-handoff";
    if (progress.review) return "needs-review";
    if (progress.warnings || progress.goalMissed) return "done-warnings";
    return "done";
  }

  private recordTrace(taskId: string, trace: BrowserTrace): void {
    this.recordTaskEvent(taskId, { kind: "browser-trace", trace });
  }

  private recordTaskEvent(taskId: string, event: AgentEvent): void {
    try { this.options.tasks.append(taskId, event); }
    catch (error) { console.warn("[history] could not append task event:", error); }
  }

  private recordTaskOutcome(taskId: string, outcome: TaskOutcome, extra?: { sessionFile?: string; sessionEndId?: string }): void {
    const session = this.uncommittedSessions.get(taskId);
    this.uncommittedSessions.delete(taskId);
    try {
      this.options.tasks.finish(taskId, outcome, session ? { ...extra, sessionFile: session.sessionFile, sessionStartId: session.sessionStartId } : extra);
    } catch (error) {
      console.warn("[history] could not save task outcome:", error);
      if (!session) return;
      // A durable pi context may be unwritable in history. Retain the separate task outcome if possible.
      try { this.options.tasks.finish(taskId, outcome); } catch { /* the failure is already logged */ }
    } finally {
      this.options.onTaskFinished?.(taskId, outcome);
    }
  }

  private recordReceipt(id: number, event: Extract<AgentEvent, { kind: "browser-receipt" }>): void {
    this.taskBrowsers.get(id)?.applyReceipt(event);
    const progress = this.progress(id);
    if (event.status === "uncertain") progress.review = true;
    if (event.status === "error") progress.warnings = true;
    const latestAction = event.issues.findLast(({ code }) => code === "WAITING_FOR_USER" || code === "USER_ACTION");
    if (latestAction && progress.companion) progress.waitingForUser = latestAction.code === "WAITING_FOR_USER";
    for (const issue of event.issues) {
      if (issue.code === "AUTHENTICATION_REQUIRED" || issue.code === "SITE_ACCESS_BLOCKED") progress.handoff = true;
      else if (issue.code === "TARGET_NOT_READY") progress.review = true;
      else progress.warnings = true;
    }
  }

  private pushTabs(): void {
    if (!this.port) return;
    this.port.postMessage({ type: "tabs", tabs: this.options.tabs.listForAgent(), activeTabId: this.options.tabs.activeTabId() });
  }

  /** Closes the task behind a prompt and returns to idle when nothing else is in flight. Queued
   * follow-ups for the prompt's conversation fire here: their task was running, it just ended. A
   * cancelled task takes its queued follow-ups with it — they were sent "after it finishes", and
   * it finished by being stopped, so the panels take their bubbles back (F5). */
  private finishPrompt(promptId: number, outcome: TaskOutcome, extra: { sessionFile?: string; sessionEndId?: string } = {}): void {
    this.releaseTaskBrowser(promptId);
    const timer = this.cancelTimers.get(promptId);
    if (timer) clearTimeout(timer);
    this.cancelTimers.delete(promptId);
    const taskId = this.tasksByPrompt.get(promptId);
    if (taskId) this.recordTaskOutcome(taskId, outcome, extra);
    this.tasksByPrompt.delete(promptId);
    if (taskId) this.promptsByTask.delete(taskId);
    this.externalPrompts.delete(promptId);
    const conversation = this.conversationsByPrompt.get(promptId) ?? extra.sessionFile;
    this.conversationsByPrompt.delete(promptId);
    this.taskProgress.delete(promptId);
    // A claim this prompt created but the worker never confirmed (no session event arrived: the
    // prompt died while opening the conversation) has no in-memory holder behind it, so it is
    // lifted here; a claim the window already held was never tracked here and outlives the prompt.
    const pending = this.pendingClaims.get(promptId);
    if (pending !== undefined) {
      this.pendingClaims.delete(promptId);
      this.options.claims.release(pending, this.options.claimKey);
    }
    if (conversation && outcome === "cancelled") {
      const queue = this.queued.get(conversation);
      this.queued.delete(conversation);
      if (queue?.length) this.options.onEvent(taskId ?? null, { kind: "queued-dropped", sessionFile: conversation, count: queue.length });
    } else if (conversation) {
      void this.drainQueue(conversation);
    }
    if (this.tasksByPrompt.size === 0) this.setState("idle");
  }

  /** Sends the queued follow-ups of a conversation that just finished a task. Queued prompts stop
   * at the first failure: the model call may be broken, and stacking more would just burn retries.
   * The task id of a fired follow-up reaches the renderer with a "queued" event keyed by the
   * session file — that is how the panel attaches the conversation it recorded the bubble in. */
  private async drainQueue(conversation: string): Promise<void> {
    if (this.draining.has(conversation) || this.isRunningConversation(conversation)) return;
    const next = this.queued.get(conversation)?.find((item) => !this.steering.has(item.id));
    if (!next) return;
    // Leave the item in the queue while the page is checked so that it can still be withdrawn.
    this.draining.add(conversation);
    try {
      const taskId = await this.submitPrompt(next.text, { conversation, ...next.options, queueId: next.id }, next);
      if (taskId !== "queued") this.options.onEvent(taskId, { kind: "queued", sessionFile: conversation, queueId: next.id });
    } catch (error) {
      if (!this.queued.get(conversation)?.includes(next) || this.steering.has(next.id)) return;
      if (error instanceof StaleElementReferenceError) {
        this.returnStaleElementPrompt(conversation, next.id, error.nodeIds);
        return;
      }
      console.warn("[agent] queued follow-up was not sent:", error instanceof Error ? error.message : error);
      // The failed follow-up and the ones still waiting behind it are dropped together.
      const count = this.queued.get(conversation)?.length ?? 0;
      this.queued.delete(conversation);
      this.options.onEvent(null, { kind: "queued-dropped", sessionFile: conversation, count });
    } finally {
      this.draining.delete(conversation);
      if (!this.isRunningConversation(conversation)) void this.drainQueue(conversation);
    }
  }

  private returnStaleElementPrompt(conversation: string, queueId: string, nodeIds: readonly string[]): void {
    if (this.removeQueued(conversation, queueId)) {
      this.options.onEvent(null, { kind: "queued-element-stale", sessionFile: conversation, queueId, nodeIds: [...nodeIds] });
    }
  }

  private handleExit(): void {
    this.child = null;
    this.port = null;
    this.catalogCache = null;
    // The process died with CLI tasks open: their REPL journals could not close out. They join
    // the orphan receipt dirs the next start settles, keyed by the name-sanitized directories.
    for (const entry of this.cliTasks.values()) this.orphanReceiptDirs.add(entry.taskDir);
    this.cliTasks.clear();
    this.cliCalls.settleAll({ status: "error", message: "agent process stopped" });
    for (const pending of this.pendingTranslates.values()) {
      pending.settle({ type: "translate.batch.result", requestId: "", ok: false, error: "agent process stopped" });
    }
    this.pendingTranslates.clear();
    for (const browser of this.taskBrowsers.values()) browser.finish();
    this.taskBrowsers.clear();
    for (const pending of this.pendingRequests.values()) {
      if (pending.kind === "catalog") pending.settle({ type: "modelCatalog.failure", requestId: 0, message: "agent process stopped" });
      else if (pending.kind === "fork") pending.settle({ type: "fork.failure", requestId: 0, message: "agent process stopped" });
      else if (pending.kind === "steer") pending.settle({ type: "steer.result", requestId: 0, ok: false, error: "agent process stopped" });
      else if (pending.kind === "backends") pending.settle({ type: "backend.list.failure", requestId: 0, message: "agent process stopped" });
      else if (pending.kind === "backendModels") pending.settle({ type: "backend.models.failure", requestId: 0, message: "agent process stopped" });
      else pending.settle({ type: "modelCatalog.discoverResult", requestId: 0, result: { status: "network", message: "agent process 已退出" } });
    }
    this.pendingRequests.clear();
    for (const taskId of this.tasksByPrompt.values()) {
      // The process died mid-task, so its REPL could not close out its own receipt journal. The
      // journal format lives in the worker, so the host only records the directory here; the next
      // start of this agent process settles those entries before anything reads them.
      this.orphanReceiptDirs.add(this.options.tasks.receiptDirectory(taskId));
      const event = { kind: "error", id: null, message: "agent process stopped" } as const;
      this.options.onEvent(taskId, event);
      this.recordTaskEvent(taskId, event);
      this.recordTaskOutcome(taskId, "failed");
    }
    for (const timer of this.cancelTimers.values()) clearTimeout(timer);
    this.tasksByPrompt.clear();
    this.promptsByTask.clear();
    this.cancelTimers.clear();
    this.conversationsByPrompt.clear();
    this.taskProgress.clear();
    this.externalPrompts.clear();
    // The process died, so every conversation it held is gone: other windows may open them again.
    this.pendingClaims.clear();
    this.options.claims.releaseWindow(this.options.claimKey);
    // Queued follow-ups die with the process the same way cancelled tasks drop theirs: without
    // this event the renderer keeps their bubbles forever with nothing left to run them.
    for (const [conversation, queue] of this.queued) {
      if (queue.length) this.options.onEvent(null, { kind: "queued-dropped", sessionFile: conversation, count: queue.length });
    }
    this.queued.clear();
    this.setState("stopped");
  }

  private setState(state: AgentState): void {
    this.state = state;
    this.options.onState(state);
  }
}

/** Narrows a worker frame to a translate batch result; the worker is a separate process, so the
 * wire fields are checked here instead of cast. */
function isTranslateBatchResult(message: unknown): message is TranslateBatchResult {
  if (!message || typeof message !== "object") return false;
  const candidate = message as Record<string, unknown>;
  if (candidate.type !== "translate.batch.result" || typeof candidate.requestId !== "string" || typeof candidate.ok !== "boolean") return false;
  if (candidate.translations !== undefined && (!Array.isArray(candidate.translations) || !candidate.translations.every((line) => typeof line === "string"))) return false;
  return candidate.error === undefined || typeof candidate.error === "string";
}

/** Why a `--claim` failed, with every refused tab and the reason the inventory gives. The command
 * is refused as a whole: a script must never run on a page the caller did not ask for. */
function claimRefusal(refused: readonly RefusedClaim[]): string {
  const reasons = refused.map((entry) => `${entry.claim} (${entry.reason})`).join("; ");
  return `--claim refused: ${reasons}. Run "pibrowser-cli diagnose" for the tabs this task may claim.`;
}
