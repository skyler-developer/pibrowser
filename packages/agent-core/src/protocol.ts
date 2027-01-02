// Messages between the shell (apps/desktop) and the agent utility process, over one MessagePort.
// Shapes only; the shell imports this file as types, never as code.

import type { TabInfo } from "@pibrowser/browser-adapter";
import type { BrowserEvidence, BrowserSource, BrowserTargetSnapshot } from "./browser-evidence.js";
import type { GoalEvent, GoalOutcome } from "./goal.js";
import type { UiLanguage } from "./ui-text.js";

/** chat: read-only (read pages, follow links, answer). local: everything (ADR 0005 / 0030). */
export type AgentMode = "chat" | "local";

/** Response protocol family a custom provider speaks; the only two first-class formats (ExecPlan 模型供应商目录). */
export type CustomApi = "openai-completions" | "anthropic-messages";

/** How an anthropic-messages custom endpoint authenticates: `x-api-key` (default) or `Authorization: Bearer`. */
export type CustomAuthStyle = "x-api-key" | "bearer";

/** One user-defined model of a custom provider. Unset fields fall back to defaults at registration. */
export interface CustomModelConfig {
  id: string;
  name?: string;
  /** Positive integer; defaults to 600,000 tokens. */
  contextWindow?: number;
  maxTokens?: number;
  /** Input modalities; defaults to `["text", "image"]`. */
  input?: ("text" | "image")[];
}

/** A user-defined provider; the persisted counterpart of pi's `registerProvider` input. */
export interface CustomProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  api: CustomApi;
  /** anthropic-messages only; openai-completions always uses Bearer. */
  authStyle?: CustomAuthStyle;
  models: CustomModelConfig[];
}

/** The slice of a custom provider the worker needs to register it with pi, plus the model list. */
export interface CustomProviderRuntime {
  baseUrl: string;
  api: CustomApi;
  authStyle?: CustomAuthStyle;
  models: readonly CustomModelConfig[];
}

export interface ModelProviderSettings {
  /** Provider id; a built-in pi provider (e.g. "deepseek") or a custom one with `baseUrl`. */
  id: string;
  name: string;
  /** Set for an OpenAI-compatible endpoint that is not built in. */
  baseUrl?: string;
  /** API family for a custom provider, e.g. "openai-completions". Defaults to openai-completions. */
  api?: string;
  /** Model id sent to the provider. */
  model: string;
  /** Present only for custom providers: everything the worker needs to register it with pi. */
  custom?: CustomProviderRuntime;
}

/** One chat model of the built-in catalog, mapped to a bounded, cloneable DTO. No price, auth or headers. */
export interface ModelCatalogModel {
  id: string;
  name: string;
  /** pi API family, e.g. "anthropic-messages"; informational only. */
  api: string;
  input: ("text" | "image")[];
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
}

/** Latest estimate of the conversation context and the window it was measured against. */
export interface ContextUsage {
  tokens: number;
  contextWindow: number;
}

/** One admissible built-in provider with its chat models. */
export interface ModelCatalogProvider {
  id: string;
  name: string;
  models: ModelCatalogModel[];
}

/** A model-list fetch against a custom endpoint. Only ever issued by an explicit user action. */
export interface DiscoverModelsRequest {
  api: CustomApi;
  baseUrl: string;
  /** Optional; local endpoints may run without one. */
  apiKey?: string;
  /** Existing custom provider whose stored key may be reused after the main process verifies that
   * the endpoint still matches its saved configuration. Never sent as a provider request field. */
  providerId?: string;
  /** anthropic-messages only: use Bearer instead of x-api-key. */
  authStyle?: CustomAuthStyle;
}

/** Result of a model-list fetch. `unsupported` is a normal outcome, not an error (many compatible
 * endpoints implement no list API). Messages never contain the key, auth headers or URL userinfo. */
export type DiscoverModelsResult =
  | { status: "ok"; models: string[] }
  | { status: "unsupported" | "unauthorized" | "invalid" | "network"; message: string };

/** Everything the agent needs from the shell's settings. Sent on init and whenever settings change. */
export interface AgentSettings {
  provider: ModelProviderSettings;
  apiKey: string;
  /** Directory for deliverables; also the fallback working directory of local mode without a project. */
  workspaceDir: string;
  /** Domains the agent may not touch (navigation and tool calls), matched by suffix. */
  blockedSites: string[];
}

export interface AgentInit {
  type: "init";
  /** Port of the shell's loopback remote debugging endpoint. */
  debuggingPort: number;
  settings: AgentSettings;
  /** Directory for pi's own state and for conversation files (persisted across launches). */
  agentDir: string;
  /** The shell window's network log directory, one sub-directory per tab (ADR 0008). */
  networkDir: string;
  /** The shell window's console log directory, one sub-directory per tab (ADR 0025). */
  consoleDir: string;
  /** Receipt directories of tasks whose agent process died with their REPL journal still open
   * (see settleOrphanedJournal); the worker settles them at boot, before anything reads them. */
  orphanReceiptDirs?: string[];
}

export interface AgentSettingsUpdate {
  type: "settings";
  settings: AgentSettings;
}

export interface AgentTabsUpdate {
  type: "tabs";
  tabs: readonly TabInfo[];
  activeTabId: string | null;
}

/** One image the user attached to a prompt (pasted into the composer); `data` is the base64 of the
 * original bytes. pi normalises the format and size when the message is sent. */
export interface AgentImage {
  name: string;
  mimeType: string;
  data: string;
}

/** A page the user referenced in the composer. The shell only names the tab; the worker reads the page
 * itself before the prompt runs, so page content reaches the model inline, never through a server. */
export type AgentPageReference =
  | { type: "webpage"; tabId: string; title: string; url: string }
  /** Text selected on a page. The page's own text is sent under the same reference. */
  | { type: "selection"; tabId: string; title: string; url: string; text: string };

export interface AgentElementReference {
  type: "element";
  tabId: string;
  /** Distinguishes the original tab from a reused tab id in another window or launch. */
  tabInstance: string;
  title: string;
  url: string;
  element: {
    tag: string;
    role: string;
    name: string;
    region: string;
    selector: string;
    match: "attribute" | "semantic" | "node";
    nodeId: string;
  };
}

export type AgentReference = AgentPageReference | AgentElementReference | { type: "file" | "folder"; path: string };

export type TaskBrowserScope = "task" | "source";
export type TaskCompletion = "done" | "done-warnings" | "needs-handoff" | "needs-review";

/** One entry in the host-backed tab inventory. Full page addresses and titles are exposed only
 * when the model explicitly asks for the inventory, as in the existing worker-backed list. */
export interface BrowserInventoryTab {
  url: string;
  title: string;
  role: "scratch" | "result" | "login-handoff" | "user-original";
  original: boolean;
  tabId?: string;
  claimable?: boolean;
  reason?: string;
}

export type BrowserInventoryResult =
  | { status: "ok"; tabs: BrowserInventoryTab[] }
  | { status: "error"; message: string };

/** Timing metadata for diagnosing source-page execution. It deliberately carries no script,
 * CDP parameters, response payload or URL; request and command ids provide the correlation. */
export interface BrowserTrace {
  stage: "source.open" | "source.policy" | "source.attach" | "adapter.connect" | "cdp.send" | "cdp.receive" | "host.command" | "script" | "deadline";
  phase: "start" | "ok" | "error";
  requestId?: string;
  commandId?: number;
  method?: string;
  durationMs?: number;
}

/** Opens a browser REPL for an external CLI task (ADR 0028): no model, no session file; the
 * host owns the task directory and the TaskBrowser, the worker owns the REPL worker thread.
 * `id` is host-assigned and never collides with prompt ids in the same process. Claiming a
 * user tab happens inside the script through claimTab, exactly as panel prompts do. */
export interface AgentCliTask {
  type: "cli.task";
  id: number;
  /** Host-assigned call id echoed on the result so concurrent frames on one task never cross. */
  callId: number;
  /** Host-owned task directory; the REPL persists its receipt journal here. */
  taskDir: string;
}

/** Runs one script on an open CLI task. Effect and request_id follow the same rules as the
 * panel's browser_js: mutating runs require a request id and replay is refused. */
export interface AgentCliRun {
  type: "cli.task.run";
  id: number;
  callId: number;
  requestId?: string;
  code: string;
  effect: "read" | "mutate";
  waitMs?: number;
  deadlineMs?: number;
}

/** Queries one receipt on an open CLI task without running code again. */
export interface AgentCliQuery {
  type: "cli.task.query";
  id: number;
  callId: number;
  requestId: string;
  waitMs?: number;
}

/** Lists the tabs a CLI task can see and claim (its own plus the window's other tabs). */
export interface AgentCliInventory {
  type: "cli.task.inventory";
  id: number;
  callId: number;
}

/** Finishes a CLI task: releases the REPL thread and its JS state; tabs and receipts stay. */
export interface AgentCliFinish {
  type: "cli.task.finish";
  id: number;
  callId: number;
}

/** Which external Agent backend runs a prompt, and the model it should use (ADR 0040). */
export interface AgentBackendSelection {
  id: string;
  model?: string;
  effort?: string;
}

/** One provider as the settings page and the panel list it. */
export interface BackendInfo {
  id: string;
  displayName: string;
  available: boolean;
  path?: string;
  version?: string;
  authenticated?: boolean;
  versionSupported?: boolean;
  /** Why an unusable backend is unusable; the UI turns it into its own language. */
  reason?: "missing" | "unreadable" | "too-old" | "signed-out";
  /** The version a too-old backend needs. */
  requiredVersion?: string;
  /** A diagnostic detail for the settings page, never a sentence the UI renders as copy. */
  detail?: string;
}

export interface BackendModel {
  id: string;
  name?: string;
}

export interface AgentPrompt {
  type: "prompt";
  id: number;
  /** Host-owned task directory; local runs persist receipts beside the task record. */
  taskDir?: string;
  /** User's original page at send time. Not a task browser target. */
  sourcePage?: Extract<AgentReference, { type: "webpage" }>;
  text: string;
  /** Images attached to this prompt, in display order. */
  images?: AgentImage[];
  /** Explicit composer context. The worker resolves pages and forwards selected local paths as data. */
  references?: AgentReference[];
  /** For saved references, only read a tab that still shows the recorded URL. */
  matchReferenceUrls?: boolean;
  /** The draft's structured form (reference chips keep their data-* attributes), for replay. */
  htmlContent?: string;
  /** The mode this prompt runs under; fixed when the prompt is sent. */
  mode: AgentMode;
  /** Text-only conversation; the worker opens the session with an empty tool allowlist. */
  textOnly?: true;
  /** Local execution for a paired conversation, with task pages supplied by the host. */
  companionLocal?: true;
  /** External Agent backend for this prompt (ADR 0040); omitted for the built-in pi session. */
  backend?: AgentBackendSelection;
  /** Session file of the conversation to continue. Omit for a brand-new conversation. */
  conversation?: string;
  /** True when continuing a conversation loaded from history: the prompt gets the continuation note. */
  continued?: boolean;
  /** Canonical project directory resolved by the shell; fixed for the lifetime of a session file. */
  projectPath?: string;
  /** Per-prompt provider override (regenerate with another model): the full provider settings, not
   * just ids, because the worker builds the session from them. Takes effect when this prompt opens
   * the conversation (a fresh fork); a conversation already in memory keeps its session. */
  provider?: ModelProviderSettings;
  /** Key for the overriding provider; empty when it runs without one (custom keyless endpoint). */
  apiKey?: string;
  /** Goal mode (ADR 0029), local mode only: the prompt is a goal and the task keeps running until
   *  the model reports it complete or blocked, or `maxTurns` model runs are over. */
  goal?: { maxTurns: number };
}

/** Adds a queued follow-up to the conversation's running prompt (立即追问). pi injects the message
 * after the current assistant turn finishes its tool calls, before the next model call; a stale
 * prompt id or a session that is no longer streaming is refused instead of starting a turn. */
export interface AgentSteer {
  type: "steer";
  requestId: number;
  /** The prompt currently running in the conversation; a stale id is refused. */
  promptId: number;
  /** Id of the queued follow-up the shell holds; echoed in the `steered` event. */
  queueId: string;
  /** Session file of the running conversation. */
  conversation: string;
  text: string;
  images?: AgentImage[];
  /** The draft's structured text form with each image as `@name` where it sat, kept for the replay. */
  markup?: string;
  /** The same explicit context carried by a normal prompt. */
  references?: AgentReference[];
  matchReferenceUrls?: boolean;
  /** User's original page at send time, for the same page-context block a prompt carries. */
  sourcePage?: Extract<AgentReference, { type: "webpage" }>;
  htmlContent?: string;
}

/** Answer to one `steer`. `ok` false when the prompt already ended or pi refused; the shell then
 * keeps the message in its queue and reports `error`. */
export interface AgentSteerResult {
  type: "steer.result";
  requestId: number;
  ok: boolean;
  error?: string;
}

/** Releases every conversation that is not running a prompt (ADR 0020). */
export interface AgentReset {
  type: "reset";
}

/** Disposes one idle conversation (the shell deletes its session file right after). Running ones are
 * left alone; the shell refuses to delete a conversation that still has an unfinished task. */
export interface AgentRelease {
  type: "release";
  sessionFile: string;
}

/** Asks the worker to create a fork of a saved conversation's session file. The source is never
 * modified; the fork resolves to the new session file path. */
export interface AgentFork {
  type: "fork";
  requestId: number;
  /** Session file of the conversation to fork. */
  sourceFile: string;
  /** Mode the forked conversation continues under; also picks the session directory. */
  mode: AgentMode;
  /** Canonical project directory of the source conversation, if it ran in one. */
  projectPath?: string;
  /** Last pi session entry to keep. Omit for a whole-file fork. */
  entryId?: string;
}

/** Aborts the prompt with this id; other conversations keep running. */
export interface AgentCancel {
  type: "cancel";
  id: number;
}

/** Stateless page translation: one model completion translates a batch of paragraphs (no session, no
 * tools, nothing persisted). Without `providerId`/`modelId` the request runs on the settings' default
 * model, the one conversations use. */
export interface AgentTranslateBatch {
  type: "translate.batch";
  requestId: string;
  /** Language of the shell surface that displays a failure; omitting it keeps the original Chinese copy. */
  uiLanguage?: UiLanguage;
  providerId?: string;
  modelId?: string;
  sourceLanguage?: string;
  targetLanguage: string;
  stream?: true;
  explanation?: { context: string };
  glossary?: Array<{ source: string; translation: string; note: string }>;
  /** The page the paragraphs come from; context for the model only. */
  page: { title: string; url: string };
  /** Paragraphs in document order. The result has exactly this many entries. */
  items: string[];
}

/** Aborts the translation batch with this request id. Cancelling an already answered batch is a no-op. */
export interface AgentTranslateCancel {
  type: "translate.cancel";
  requestId: string;
}

/** Answers one `translate.batch`. `translations` lines up with `items` by index; `error` is user-
 * readable and never contains a key, a header or a request body. */
export interface AgentTranslateBatchResult {
  type: "translate.batch.result";
  requestId: string;
  ok: boolean;
  translations?: string[];
  error?: string;
}

export interface AgentTranslateBatchProgress {
  type: "translate.batch.progress";
  requestId: string;
  translations: string[];
}

/** Asks the worker for the offline built-in catalog. The response is cached by the main process. */
export interface AgentCatalogList {
  type: "modelCatalog.list";
  requestId: number;
}

/** Asks the worker to fetch a custom endpoint's model list; supersedes any earlier discover request. */
export interface AgentCatalogDiscover {
  type: "modelCatalog.discover";
  requestId: number;
  request: DiscoverModelsRequest;
}

export type HostToAgent =
  | AgentInit
  | AgentSettingsUpdate
  | AgentTabsUpdate
  | AgentPrompt
  | AgentSteer
  | AgentReset
  | AgentRelease
  | AgentCancel
  | AgentTranslateBatch
  | AgentTranslateCancel
  | AgentFork
  | AgentCatalogList
  | AgentCatalogDiscover
  | AgentCliTask
  | AgentCliRun
  | AgentCliQuery
  | AgentCliInventory
  | AgentCliFinish
  | { type: "task.browser.response"; id: number; connection: number; message: object }
  | { type: "task.browser.targets"; id: number; targets: BrowserTargetSnapshot[] }
  | { type: "task.browser.sourceResult"; requestId: number; text: string; ok: boolean }
  | { type: "task.browser.inventoryResult"; requestId: number; result: BrowserInventoryResult }
  | { type: "backend.list"; requestId: number }
  | { type: "backend.models"; requestId: number; backendId: string };

export type AgentEvent =
  | {
    kind: "tool";
    phase: "start" | "end";
    callId: string;
    tool: string;
    /** The call's arguments as JSON, untruncated up to the display cap (the node shows the command). */
    input?: string;
    /** The tool's own output text, end events only; truncated to the display cap, never a JSON blob. */
    output?: string;
    isError?: boolean;
    durationMs?: number;
    /** Process exit code, end events only, for tools that report one (pi's shell tools). */
    exitCode?: number;
  }
  | ({ kind: "browser-receipt"; requestId: string; status: "queued" | "running" | "ok" | "error" | "uncertain";
    /** What the run declared, when the browser reported it: a failed read run is a failed observation,
     * which says nothing about what the task changed. Absent on receipts from older journals. */
    effect?: "read" | "mutate" } & BrowserEvidence)
  /** Diagnostic timing only; persisted with the task and intentionally produces no panel row. */
  | { kind: "browser-trace"; trace: BrowserTrace }
  /** The pages this prompt explicitly referenced, resolved and inlined into the model context
   *  before the prompt ran (citation-driven source row, B-018/B-036). Emitted once per prompt; the
   *  turn's reply renders them as its citation row. Pages the task merely navigated never appear
   *  here — they live in the receipt rows. */
  | { kind: "sources"; sources: BrowserSource[] }
  /** A settled assistant message. History created before phases were recorded omits phase. */
  | { kind: "message"; text: string; phase?: "commentary" | "final_answer" }
  /** The assistant turn's thinking (reasoning) text, extracted after the message completed and
   *  emitted before `message`; Tabbit-shaped, it renders as one 思考过程 disclosure node. It is
   *  the settlement of `thinking_delta`, but the pair is not guaranteed: an interrupted turn may
   *  stream without a final `thinking`, and the renderer closes the node on done/cancelled/error. */
  | { kind: "thinking"; text: string }
  /** Assistant reply text as it streams. An empty delta can mark the current text as commentary
   *  when a tool call starts streaming. Transient and superseded by the final `message`. */
  | { kind: "text_delta"; delta: string; phase?: "commentary" }
  /** Thinking text as it streams; transient (never persisted) and superseded by the final `thinking`. */
  | { kind: "thinking_delta"; delta: string }
  /** The current reasoning block stopped streaming; the assistant message may still be in progress. */
  | { kind: "thinking_end" }
  /** A backend's own diagnostic: a resume that fell back to a new session, a model switch that
   * failed, a tool surface that did not connect. Shown as a muted line so nothing happens silently. */
  | { kind: "notice"; text: string; tone: "info" | "warning" }
  /** A site in the user's blocklist was refused. */
  | { kind: "blocked"; callId: string; host: string }
  /** A file was produced for the user. */
  | { kind: "file"; path: string }
  /** Goal mode: the goal behind the prompt started, continued or ended; `active` is emitted when it
   *  starts, every other status once when it ends. */
  | GoalEvent
  /** Token usage of one assistant turn, for the panel's usage badge (A4). */
  | { kind: "usage"; input: number; output: number; cacheRead: number; cacheWrite: number }
  /** The current context estimate; null when pi cannot estimate it yet. */
  | { kind: "context-usage"; usage: ContextUsage | null }
  /** The model this task actually runs with; emitted by the shell once per prompt, before it
   * reaches the worker, so the panel can show the real model even before the first reply. */
  | { kind: "model"; providerId: string; providerName: string; modelId: string; modelName: string }
  /** The conversation file this task runs in, so the task record can point back to it. */
  | { kind: "session"; sessionFile: string; mode: AgentMode; sessionStartId?: string | null }
  | { kind: "done"; id: number; text: string; sessionFile: string; sessionEndId?: string; completion?: TaskCompletion; goal?: GoalOutcome }
  /** The user stopped this task before it finished. */
  | { kind: "cancelled"; id: number; sessionFile: string; sessionEndId?: string }
  /** The prompt failed. `provider` marks a model request failure from the built-in provider (the
   *  panel renders its message in the error block); external Agent backends and host failures
   *  omit it. */
  | { kind: "error"; id: number | null; message: string; sessionEndId?: string; provider?: true }
  /** Shell-synthetic, never sent by the worker: a prompt queued behind a running task just fired,
   * and this event attaches its new task id to the conversation owning the session file. `queueId`
   * names the queued follow-up that started, so the panel moves it from its queue into the log. */
  | { kind: "queued"; sessionFile: string; queueId: string }
  /** Emitted by the worker once pi accepted a queued follow-up into the running prompt (立即追问).
   * Persisted with the task so the mid-turn user message replays like it rendered live; `images` are
   * data URLs in attachment order. */
  | { kind: "steered"; queueId: string; text: string; images?: string[]; imageNames?: string[]; markup?: string; htmlContent?: string; references?: AgentElementReference[] }
  /** Shell-synthetic: the running task was cancelled, so its queued follow-up prompts are dropped
   * with it — the panels remove their first `count` queued items from that conversation. */
  | { kind: "queued-dropped"; sessionFile: string; count: number }
  | { kind: "queued-element-stale"; sessionFile: string; queueId: string; nodeIds: string[] };

/** Reports session files the worker just dropped from memory (idle release, settings change,
 * stale eviction, the shell's per-file release, or a reopen that dropped the old session and
 * failed to rebuild). The host lifts its one-conversation-one-window claim for each; a
 * mode-switch reopen is not reported, since the same file is built again at once. */
export interface AgentConversationsReleased {
  type: "conversations.released";
  sessionFiles: string[];
}

export type AgentToHost =
  | { type: "ready" }
  | { type: "tabs.request" }
  | { type: "task.browser.command"; id: number; connection: number; scope: TaskBrowserScope; message: unknown }
  | { type: "task.browser.readSource"; id: number; requestId: number }
  | { type: "task.browser.inventory"; id: number; requestId: number; scope: TaskBrowserScope }
  | { type: "task.browser.close"; id: number; connection: number }
  | { type: "task.browser.finish"; id: number }
  | { type: "cli.task.result"; id: number; callId: number; requestId?: string; receipt: object }
  | { type: "fork.result"; requestId: number; sessionFile: string }
  | { type: "fork.failure"; requestId: number; message: string }
  | { type: "modelCatalog.result"; requestId: number; providers: ModelCatalogProvider[] }
  | { type: "modelCatalog.failure"; requestId: number; message: string }
  | { type: "modelCatalog.discoverResult"; requestId: number; result: DiscoverModelsResult }
  | AgentSteerResult
  | AgentTranslateBatchResult
  | AgentTranslateBatchProgress
  | AgentConversationsReleased
  | { type: "backend.list.result"; requestId: number; backends: BackendInfo[] }
  | { type: "backend.list.failure"; requestId: number; message: string }
  | { type: "backend.models.result"; requestId: number; backendId: string; models: BackendModel[] }
  | { type: "backend.models.failure"; requestId: number; message: string }
  /** `id` is the prompt the event belongs to (ADR 0020); null only outside any prompt. */
  | { type: "event"; id: number | null; event: AgentEvent };
