// Conversation store (ADR 0020): one snapshot per conversation, updated by a pure reducer from
// agent events routed by task id. It lives at module level so it survives panel unmounts and keeps
// recording background conversations while the panel is hidden or another one is active.
// Each tab shows its own conversation (ADR 0020): switching tabs swaps the conversation on screen,
// and a tab that never sent one starts on a fresh draft instead of another tab's conversation.
import type { AgentEvent, AgentMode, ConversationDetail, ProjectRef, SequencedAgentEvent, TaskMeta, TaskOutcome } from "../../shared/ipc";
import type { BrowserSource, ContextUsage } from "@pibrowser/agent-core";
import { applyBrowserReceipt, entriesFor, finishToolEntry, replayEntries, settleEntry, type BrowserReceiptStatus, type Entry, type TaskClock, type TaskModelInfo } from "./agent-entries";

export type Outcome = TaskOutcome;

/** One follow-up waiting behind the conversation's running task (Tabbit's 待发送消息). It lives
 * outside the log until it starts or is added to the current turn (立即追问). */
export interface QueuedPrompt {
  id: string;
  text: string;
  /** Data URLs of the pasted images, in attachment order. */
  images?: string[];
  imageNames?: string[];
  /** The draft's text form with each image as `@name` where it sat; absent when unknown. */
  markup?: string;
  prompt?: Entry["prompt"];
  capsuleMarkup?: string;
  /** True until the host admits the follow-up. Row actions become available after that reply. */
  submitting?: boolean;
  at: number;
  /** True while the 立即追问 request is in flight; the row's buttons disable until it settles. */
  steering?: boolean;
}

export interface Snapshot {
  entries: Entry[];
  /** Last shell-wide main-process event sequence reduced into this snapshot. */
  eventCursor: number;
  /** Entry keys are unique within a conversation. */
  lastKey: number;
  /** Key of the running tool row for each open call id, so the end event updates it in place. */
  pendingStarts: Map<string, number>;
  /** Key of the agent row that streamed text is accumulating into, or null before the first delta. */
  streamingKey: number | null;
  /** Key of the 思考过程 row that streamed thinking is accumulating into, or null before the first delta. */
  thinkingKey: number | null;
  /** Browser request phases for this prompt only; reset before every new user task. */
  browserReceipts: Map<string, BrowserReceiptStatus>;
  /** The prompt's citation sources (the `sources` event), attached to the turn's reply when it
   *  arrives; reset before every new user task so a reply-less turn cannot leak them forward. */
  pendingSources: BrowserSource[];
  task: TaskClock;
  usage: { input: number; output: number };
  contextUsage: ContextUsage | null;
  sessionFile: string | null;
  companionId?: string;
  taskId: string | null;
  running: boolean;
  outcome: Outcome | null;
  title: string;
  /** Model the current or last task actually ran with, once the task has announced it. */
  model: TaskModelInfo | null;
  /** Project fixed to this conversation; null preserves the mode-specific fallback cwd. */
  project: ProjectRef | null;
  /** False until the persisted default resolves; submitting early would silently drop that default. */
  projectReady: boolean;
  /** Explicit/history selections survive default changes from other tabs and windows. */
  projectExplicit: boolean;
  /** Resumed from a task that saved no conversation file: the next prompt starts a new conversation. */
  fromHistory: boolean;
  /** The next prompt continues a conversation loaded from history and carries the continuation note. */
  continued: boolean;
  /** The conversation's sticky mode (ADR 0020 决策 2 修订): recorded with its first prompt and
   * updated in place whenever the user switches modes for this conversation; null until the first
   * prompt (the global switch is the fallback). */
  mode: AgentMode | null;
  /** Follow-ups queued behind the running task, oldest first; empty when idle. */
  queue: QueuedPrompt[];
}

/** Upper bound on events buffered for a task whose id the panel has not learned yet. */
const UNROUTED_LIMIT = 2_000;

const fresh = (project: ProjectRef | null = null, projectReady = false, projectExplicit = false): Snapshot => ({
  entries: [],
  eventCursor: 0,
  lastKey: 0,
  pendingStarts: new Map(),
  streamingKey: null,
  thinkingKey: null,
  browserReceipts: new Map(),
  pendingSources: [],
  task: { startedAt: 0 },
  usage: { input: 0, output: 0 },
  contextUsage: null,
  sessionFile: null,
  taskId: null,
  running: false,
  outcome: null,
  title: "",
  model: null,
  project,
  projectReady,
  projectExplicit,
  fromHistory: false,
  continued: false,
  mode: null,
  queue: [],
});

/** Snapshots are replaced, never mutated: React compares the snapshot to decide what to re-render. */
function revise(snapshot: Snapshot): Snapshot {
  return { ...snapshot, task: { ...snapshot.task }, pendingStarts: new Map(snapshot.pendingStarts), browserReceipts: new Map(snapshot.browserReceipts), queue: [...snapshot.queue] };
}

/** Applies one agent event to a conversation and returns the revised snapshot, mirroring what the
 * live panel used to do inline. */
function reduce(current: Snapshot, event: AgentEvent): Snapshot {
  const snapshot = revise(current);
  const key = { current: snapshot.lastKey };
  switch (event.kind) {
    case "text_delta": {
      const openKey = snapshot.streamingKey;
      if (openKey === null) {
        if (!event.delta) break;
        snapshot.streamingKey = ++key.current;
        snapshot.entries = [...snapshot.entries, {
          key: snapshot.streamingKey,
          kind: "agent",
          text: event.delta,
          phase: event.phase,
          streaming: true,
          at: Date.now(),
          ...(snapshot.model ? { model: snapshot.model } : {}),
          ...(snapshot.pendingSources.length ? { sources: snapshot.pendingSources } : {}),
        }];
      } else {
        snapshot.entries = snapshot.entries.map((entry) => entry.key === openKey ? { ...entry, text: entry.text + event.delta, phase: event.phase ?? entry.phase } : entry);
      }
      break;
    }
    case "thinking_delta": {
      const openKey = snapshot.thinkingKey;
      if (openKey === null) {
        if (!event.delta.trim()) break;
        snapshot.thinkingKey = ++key.current;
        snapshot.entries = [...snapshot.entries, { key: snapshot.thinkingKey, kind: "thinking", text: event.delta, streaming: true, at: Date.now() }];
      } else {
        snapshot.entries = snapshot.entries.map((entry) => entry.key === openKey ? { ...entry, text: entry.text + event.delta, streaming: true } : entry);
      }
      break;
    }
    case "thinking_end": {
      const openKey = snapshot.thinkingKey;
      // Keep the key for the final message or any later reasoning blocks in the same message.
      if (openKey !== null) snapshot.entries = snapshot.entries.map((entry) => entry.key === openKey ? { ...entry, streaming: false } : entry);
      break;
    }
    case "thinking": {
      const openKey = snapshot.thinkingKey;
      snapshot.thinkingKey = null;
      if (openKey !== null) {
        // The streamed node keeps the text it started at; the final event replaces it whole.
        snapshot.entries = snapshot.entries.map((entry) => entry.key === openKey ? { ...entry, text: event.text.trim() ? event.text : entry.text, streaming: false } : entry);
        break;
      }
      snapshot.entries = [...snapshot.entries, ...entriesFor(event, key, snapshot.task)];
      break;
    }
    case "message": {
      const openKey = snapshot.streamingKey;
      snapshot.streamingKey = null;
      if (openKey !== null) {
        // A streamed reply keeps the time it started at; a message that never streamed gets one here.
        snapshot.entries = snapshot.entries.map((entry) => entry.key === openKey ? { ...entry, text: event.text.trim(), phase: event.phase, streaming: false, at: entry.at ?? Date.now(), ...(snapshot.pendingSources.length && !entry.sources?.length ? { sources: snapshot.pendingSources } : {}) } : entry);
        snapshot.pendingSources = [];
        break;
      }
      snapshot.entries = [
        ...snapshot.entries,
        ...entriesFor(event, key, snapshot.task).map((entry) => entry.kind === "agent" ? { ...entry, ...(snapshot.model ? { model: snapshot.model } : {}), ...(snapshot.pendingSources.length ? { sources: snapshot.pendingSources } : {}) } : entry),
      ];
      snapshot.pendingSources = [];
      break;
    }
    case "sources":
      // Each turn's references replace the previous ones; the turn's reply consumes them.
      snapshot.pendingSources = event.sources;
      break;
    case "usage":
      snapshot.usage = { input: snapshot.usage.input + event.input, output: snapshot.usage.output + event.output };
      break;
    case "context-usage":
      snapshot.contextUsage = event.usage;
      break;
    case "session":
      snapshot.sessionFile = event.sessionFile;
      updatePrompt(snapshot, { sessionStartId: event.sessionStartId, mode: event.mode });
      snapshot.fromHistory = false;
      snapshot.continued = false;
      break;
    case "model":
      // The model is metadata, not a message: it feeds the footer without adding an entry.
      snapshot.model = { providerId: event.providerId, providerName: event.providerName, modelId: event.modelId, modelName: event.modelName };
      break;
    case "tool":
      if (event.phase === "end") {
        const startKey = snapshot.pendingStarts.get(event.callId);
        snapshot.pendingStarts.delete(event.callId);
        if (startKey !== undefined) {
          // Replace the "running" row in place so each call is one line; keep the start's detail.
          const ended = entriesFor(event, { current: 0 }, { startedAt: 0 })[0]!;
          snapshot.entries = snapshot.entries.map((entry) => entry.key === startKey ? finishToolEntry(entry, ended) : entry);
          break;
        }
      }
      snapshot.entries = [...snapshot.entries, ...entriesFor(event, key, snapshot.task)];
      if (event.phase === "start") snapshot.pendingStarts.set(event.callId, key.current);
      break;
    case "browser-receipt":
      // One row per request id, updated in place; the terminal done/cancelled/error cases below
      // then mark any still-running row incomplete, like they do for tool rows.
      snapshot.browserReceipts.set(event.requestId, event.status);
      snapshot.entries = applyBrowserReceipt(snapshot.entries, event, key);
      break;
    case "done":
    case "cancelled":
    case "error": {
      snapshot.outcome = event.kind === "done" ? (event.completion ?? "done") : event.kind === "cancelled" ? "cancelled" : "failed";
      updatePrompt(snapshot, {
        ...(event.sessionEndId ? { sessionEndId: event.sessionEndId } : {}),
        outcome: snapshot.outcome,
        endedAt: new Date().toISOString(),
      });
      snapshot.running = false;
      snapshot.taskId = null;
      snapshot.pendingStarts.clear();
      snapshot.pendingSources = [];
      snapshot.streamingKey = null;
      snapshot.thinkingKey = null;
      snapshot.entries = [
        ...snapshot.entries.map(settleEntry),
        ...entriesFor(event, key, snapshot.task),
      ];
      break;
    }
    case "queued":
      // Routing-only: the store moves the started item out of the queue before this event reaches
      // a snapshot (`startQueuedPrompt`); it changes nothing here.
      break;
    case "steered": {
      // A queued follow-up joined the running turn (立即追问): it leaves the queue and its user row
      // lands in the log where the model receives it, without ending the running task. A late
      // notice after the task was stopped adds no row, matching the "not sent" error shown.
      snapshot.queue = snapshot.queue.filter((item) => item.id !== event.queueId);
      if (snapshot.running) {
        // Pi can accept a steer while the current assistant is still streaming. Keep that
        // message attached to the part of the timeline before the steer.
        if (!snapshot.title) snapshot.title = event.text;
        snapshot.entries = [...snapshot.entries, ...entriesFor(event, key, snapshot.task)];
      }
      break;
    }
    case "queued-dropped":
      // The queue is oldest-first and the shell drops from the front, so the first `count` items
      // go; the executing task's own log rows stay untouched.
      snapshot.queue = snapshot.queue.slice(event.count);
      snapshot.running = false;
      snapshot.taskId = null;
      snapshot.pendingStarts.clear();
      snapshot.streamingKey = null;
      snapshot.thinkingKey = null;
      break;
    default:
      snapshot.entries = [
        ...snapshot.entries,
        ...entriesFor(event, key, snapshot.task).map((entry) => entry.kind === "agent" && snapshot.model ? { ...entry, model: snapshot.model } : entry),
      ];
  }
  snapshot.lastKey = key.current;
  return snapshot;
}

function updatePrompt(snapshot: Snapshot, fields: Partial<NonNullable<Entry["prompt"]>>): void {
  if (!snapshot.taskId) return;
  snapshot.entries = snapshot.entries.map((entry) => entry.prompt?.taskId === snapshot.taskId
    ? { ...entry, prompt: { ...entry.prompt, ...fields } }
    : entry);
}

export class ConversationStore {
  private readonly snapshots = new Map<string, Snapshot>();
  /** task id -> conversation id. */
  private readonly routes = new Map<string, string>();
  private readonly unrouted = new Map<string, Array<[string | null, AgentEvent, number | undefined]>>();
  private eventCursor = 0;
  private readonly unseenMobileTasks = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private current: string;
  /** tab id -> the conversation shown while that tab is active. */
  private readonly tabs = new Map<string, string>();
  /** New tabs prepared by another surface before the shell binds their draft (project manager). */
  private readonly preparedTabs = new Map<string, { project: ProjectRef; mode: AgentMode }>();
  /** The main-process default applies only to pristine drafts and future conversations. */
  private defaultProject: ProjectRef | null = null;
  private defaultProjectReady = false;
  /** The tab whose conversation is on screen; null before the tab list arrives. */
  private activeTabId: string | null = null;

  constructor() {
    this.current = "draft";
    this.snapshots.set(this.current, fresh());
    // The renderer bundle also boots in surfaces without the preload (the site information popup).
    const agent = (window as unknown as { piBrowser?: { agent?: { onEvent(listener: (taskId: string | null, event: AgentEvent, sequence?: number) => void): () => void } } }).piBrowser?.agent;
    agent?.onEvent((taskId, event, sequence) => this.apply(taskId, event, sequence));
    if (typeof window !== "undefined") window.piBrowser?.history?.onCompanionTask?.((id, task, remote) => {
      if (remote) this.startCompanionPrompt(id, task);
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  activeId = (): string => this.current;
  active = (): Snapshot => this.snapshots.get(this.current)!;
  get = (id: string): Snapshot | undefined => this.snapshots.get(id);
  transferSnapshot = (id = this.current): { snapshot: Snapshot; eventCursor: number } => ({
    snapshot: this.snapshots.get(id)!,
    eventCursor: this.eventCursor,
  });
  /** Session file of the conversation on screen, for the sidebar's 项目 group: the project holding
   * it opens by itself. A primitive, so useSyncExternalStore sees a stable snapshot. */
  activeSessionFile = (): string | null => this.active().sessionFile;

  titleForTab(tabId: string): string | undefined {
    const bound = this.tabs.get(tabId);
    return bound === undefined ? undefined : this.snapshots.get(bound)?.title;
  }

  private runningCache: Array<{ id: string; title: string; active: boolean; mode: AgentMode }> | null = null;

  /** Running conversations for the history list, cached between notifications so
   * useSyncExternalStore sees a stable snapshot. */
  running = (): Array<{ id: string; title: string; active: boolean; mode: AgentMode }> => {
    this.runningCache ??= [...this.snapshots].filter(([, snapshot]) => snapshot.running).map(([id, snapshot]) => ({ id, title: snapshot.title, active: id === this.current, mode: snapshot.mode ?? "chat" }));
    return this.runningCache;
  };

  /** Switches to the conversation on screen and binds it to the active tab. */
  private show(id: string): void {
    this.current = id;
    if (this.activeTabId !== null) this.tabs.set(this.activeTabId, id);
  }

  /** Switches to the tab's conversation; a tab that has never sent one starts on a fresh draft,
   * so a blank tab keeps its default state instead of showing another tab's conversation. */
  switchTab = (tabId: string): void => {
    if (this.activeTabId === tabId) return;
    const bound = this.tabs.get(tabId);
    const boot = this.active();
    if (bound === undefined && this.activeTabId === null && this.current === "draft" &&
        boot.entries.length === 0 && !boot.running && !boot.sessionFile) {
      // The first tab adopts the boot draft, so anything typed before the tab list arrived is kept.
      this.activeTabId = tabId;
      this.tabs.set(tabId, this.current);
      return;
    }
    this.activeTabId = tabId;
    if (bound !== undefined) this.current = bound;
    else {
      const id = `c${this.snapshots.size + 1}-${Date.now().toString(36)}`;
      const prepared = this.preparedTabs.get(tabId);
      this.preparedTabs.delete(tabId);
      const draft = fresh(prepared?.project ?? this.defaultProject, prepared ? true : this.defaultProjectReady);
      if (prepared) {
        draft.mode = prepared.mode;
        draft.projectExplicit = true;
      }
      this.snapshots.set(id, draft);
      this.current = id;
      this.tabs.set(tabId, id);
    }
    this.emit();
  };

  /** New-tab handoff (the project manager's 打开项目 / 新建本地任务): the tab's own draft starts with
   * this project and sticky mode without changing the window's default mode. Called right after
   * tabs.create; when the shell already bound the tab's draft, that pristine draft is re-pointed. */
  prepareTab = (tabId: string, project: ProjectRef, mode: AgentMode): void => {
    const bound = this.tabs.get(tabId);
    if (bound === undefined) {
      this.preparedTabs.set(tabId, { project, mode });
      return;
    }
    const snapshot = this.snapshots.get(bound);
    if (!snapshot || snapshot.entries.length > 0 || snapshot.running || snapshot.sessionFile) return;
    this.snapshots.set(bound, { ...snapshot, project, projectReady: true, projectExplicit: true, mode });
    this.emit();
  };

  /** Releases a closed tab's binding; the conversation itself stays reachable from history. */
  forgetTab = (tabId: string): void => {
    this.tabs.delete(tabId);
    this.preparedTabs.delete(tabId);
  };

  /** Drops every snapshot running in a deleted session file: the records and file are gone, so a
   * next prompt must never target them. The view falls back to a fresh draft. */
  dropSession = (sessionFile: string): void => {
    const doomed = [...this.snapshots].filter(([, snapshot]) => snapshot.sessionFile === sessionFile).map(([id]) => id);
    if (doomed.length === 0) return;
    for (const id of doomed) this.snapshots.delete(id);
    for (const [tabId, bound] of this.tabs) if (doomed.includes(bound)) this.tabs.delete(tabId);
    if (doomed.includes(this.current)) this.startDraft();
    else this.emit();
  };

  /** Switches to a new, empty conversation; anything still running keeps going in the background. */
  startDraft = (project: ProjectRef | null = this.defaultProject): string => {
    const id = `c${this.snapshots.size + 1}-${Date.now().toString(36)}`;
    this.snapshots.set(id, fresh(project, this.defaultProjectReady));
    this.show(id);
    this.emit();
    return id;
  };

  /** Applies a cross-window default change only to empty drafts; existing sessions stay fixed. */
  setDefaultProject = (project: ProjectRef | null): void => {
    this.defaultProject = project;
    this.defaultProjectReady = true;
    for (const [id, snapshot] of this.snapshots) {
      if (snapshot.entries.length === 0 && !snapshot.running && !snapshot.sessionFile && !snapshot.fromHistory && !snapshot.projectExplicit) {
        this.snapshots.set(id, { ...snapshot, project, projectReady: true });
      }
    }
    this.emit();
  };

  /** Selects a project in place for an empty draft, or opens a new draft beside an existing task. */
  selectProject = (project: ProjectRef | null): void => {
    this.defaultProject = project;
    this.defaultProjectReady = true;
    const current = this.active();
    if (current.project?.id === project?.id) {
      if (!current.projectReady || !current.projectExplicit) this.snapshots.set(this.current, { ...current, projectReady: true, projectExplicit: true });
      this.emit();
      return;
    }
    if (current.entries.length === 0 && !current.running && !current.sessionFile && !current.fromHistory) {
      this.snapshots.set(this.current, { ...current, project, projectReady: true, projectExplicit: true });
    } else {
      const id = `c${this.snapshots.size + 1}-${Date.now().toString(36)}`;
      this.snapshots.set(id, fresh(project, true, true));
      this.show(id);
    }
    this.emit();
  };

  /** Shows a conversation that is already in memory (typically one still running). */
  activate = (id: string): void => {
    if (!this.snapshots.has(id)) return;
    this.show(id);
    this.emit();
  };

  /** Imports the active snapshot from the other surface of the same shell. Both renderers continue
   * receiving agent events; routing the running task here lets the newly shown surface reduce them
   * without replaying or resubmitting the prompt. */
  importTransfer = (input: unknown, tabId?: string, conversationId?: string, eventsAfterCursor: SequencedAgentEvent[] = []): string => {
    const source = input as Snapshot;
    const snapshot: Snapshot = {
      ...source,
      entries: Array.isArray(source.entries) ? source.entries : [],
      eventCursor: typeof source.eventCursor === "number" ? source.eventCursor : 0,
      pendingStarts: new Map(source.pendingStarts ?? []),
      browserReceipts: new Map(source.browserReceipts ?? []),
      queue: Array.isArray(source.queue) ? source.queue : [],
    };
    // The other surface is another rendering of this same conversation, not a new session. Reuse
    // its id so running history, sessionRunningElsewhere and later transfers never fork a second
    // running snapshot for one task. Fallback matching also covers older transfers without an id.
    const routedId = snapshot.taskId
      ? [...this.snapshots].find(([, candidate]) => candidate.taskId === snapshot.taskId)?.[0]
      : snapshot.sessionFile
        ? [...this.snapshots].find(([, candidate]) => candidate.sessionFile === snapshot.sessionFile)?.[0]
        : undefined;
    const id = routedId ?? conversationId ?? `t${this.snapshots.size + 1}-${Date.now().toString(36)}`;
    // `loadFromHistory` may have assigned a different local id to the same session on the other
    // surface. The authoritative incoming snapshot replaces every alias, never a second running one.
    for (const [otherId, candidate] of this.snapshots) {
      if (otherId === id) continue;
      const duplicate = snapshot.taskId ? candidate.taskId === snapshot.taskId : snapshot.sessionFile && candidate.sessionFile === snapshot.sessionFile;
      if (!duplicate) continue;
      this.snapshots.delete(otherId);
      for (const [tab, bound] of this.tabs) if (bound === otherId) this.tabs.set(tab, id);
    }
    const live = this.snapshots.get(id);
    const sameTask = live?.taskId && live.taskId === snapshot.taskId;
    const sameSession = live?.sessionFile && live.sessionFile === snapshot.sessionFile;
    if (live && (sameTask || sameSession) && live.eventCursor >= snapshot.eventCursor) {
      const queue = snapshot.queue;
      const mode = snapshot.mode;
      const project = snapshot.project;
      const projectReady = snapshot.projectReady;
      const projectExplicit = snapshot.projectExplicit;
      Object.assign(snapshot, live, { queue, mode, project, projectReady, projectExplicit });
    }
    this.snapshots.set(id, snapshot);
    const transferredTasks = new Set<string>();
    if (snapshot.taskId) transferredTasks.add(snapshot.taskId);
    for (const entry of snapshot.entries) if (entry.prompt?.taskId) transferredTasks.add(entry.prompt.taskId);
    for (const taskId of transferredTasks) this.routes.set(taskId, id);
    if (tabId) {
      this.activeTabId = tabId;
      this.tabs.set(tabId, id);
    }
    this.show(id);
    const pending: Array<{ sequence?: number; taskId: string | null; event: AgentEvent }> = eventsAfterCursor.filter(({ taskId }) => taskId !== null && transferredTasks.has(taskId));
    for (const taskId of transferredTasks) {
      const buffered = this.unrouted.get(taskId) ?? [];
      this.unrouted.delete(taskId);
      for (const [bufferedTaskId, event, sequence] of buffered) {
        if (sequence !== undefined && pending.some((candidate) => candidate.sequence === sequence)) continue;
        pending.push({ sequence, taskId: bufferedTaskId, event });
      }
    }
    pending.sort((left, right) => (left.sequence ?? Number.MAX_SAFE_INTEGER) - (right.sequence ?? Number.MAX_SAFE_INTEGER));
    for (const { taskId, event, sequence } of pending) this.apply(taskId, event, sequence);
    this.emit();
    return id;
  };

  /** Replays a saved conversation and makes it current; the next prompt continues its file. */
  loadFromHistory = (conversation: ConversationDetail, tabId?: string): string => {
    const live = conversation.runningTaskId && [...this.snapshots].find(([, snapshot]) => snapshot.taskId === conversation.runningTaskId && snapshot.running);
    if (live) {
      const [id] = live;
      if (tabId !== undefined) this.tabs.set(tabId, id);
      if (tabId === undefined || this.activeTabId === tabId) this.show(id);
      this.emit();
      return id;
    }
    const replayed = replayEntries(conversation);
    const id = `h${this.snapshots.size + 1}-${Date.now().toString(36)}`;
    const snapshot = fresh();
    Object.assign(snapshot, {
      entries: replayed.entries,
      lastKey: replayed.lastKey,
      usage: replayed.usage,
      contextUsage: replayed.contextUsage,
      sessionFile: conversation.sessionFile || null,
      ...(conversation.companion ? { companionId: conversation.id } : {}),
      ...(conversation.runningTaskId ? { task: { startedAt: Date.parse(conversation.turns.at(-1)?.startedAt ?? "") || Date.now() } } : {}),
      fromHistory: !conversation.sessionFile,
      continued: Boolean(conversation.sessionFile),
      title: conversation.title,
      model: replayed.model,
      mode: conversation.mode,
      project: conversation.project ?? null,
      projectReady: true,
      projectExplicit: true,
    });
    this.snapshots.set(id, snapshot);
    if (conversation.runningTaskId) this.attach(id, conversation.runningTaskId);
    if (tabId !== undefined) {
      this.tabs.set(tabId, id);
      if (this.activeTabId === tabId) this.show(id);
    } else {
      this.show(id);
    }
    this.emit();
    return id;
  };

  private startCompanionPrompt(companionId: string, task: TaskMeta): void {
    const open = [...this.snapshots].filter(([, snapshot]) => (!snapshot.running || !snapshot.taskId) &&
      (snapshot.companionId === companionId || (task.sessionFile && snapshot.sessionFile === task.sessionFile)));
    const found = open.find(([id]) => id === this.current) ?? open.at(-1);
    if (!found) {
      this.unseenMobileTasks.add(task.id);
      return;
    }
    const [id, current] = found;
    const snapshot = revise(current);
    if (snapshot.running && !snapshot.taskId && snapshot.entries.at(-1)?.kind === "user") {
      // The remote turn won admission while the desktop was submitting. The rejected desktop
      // request restores its draft; remove its optimistic row before attaching the accepted turn.
      snapshot.entries = snapshot.entries.slice(0, -1);
    }
    snapshot.entries = [...snapshot.entries, {
      key: ++snapshot.lastKey, kind: "user", text: task.text, at: Date.parse(task.startedAt),
      prompt: { taskId: task.id, mode: task.mode, sourceDetached: true },
    }];
    snapshot.task = { startedAt: Date.parse(task.startedAt) };
    snapshot.mode = task.mode;
    snapshot.pendingStarts.clear();
    snapshot.streamingKey = null;
    snapshot.thinkingKey = null;
    snapshot.browserReceipts.clear();
    snapshot.pendingSources = [];
    snapshot.model = null;
    this.snapshots.set(id, snapshot);
    this.attach(id, task.id);
  }

  /** Re-points a conversation's sticky mode (ADR 0020 决策 2 修订): the next prompt in that
   * conversation runs with it, and the worker reloads the session file with the other mode's
   * tool set. The panel passes the conversation id it showed when the switch started, so an IPC
   * round-trip cannot land the change on a conversation the user switched to meanwhile. A
   * conversation with no first prompt keeps following the window switch, so it returns
   * unchanged; the panel refuses to call this while the conversation's task is running. */
  switchMode = (conversationId: string, mode: AgentMode): void => {
    const snapshot = this.snapshots.get(conversationId);
    if (!snapshot || snapshot.mode === null || snapshot.mode === mode) return;
    this.snapshots.set(conversationId, { ...snapshot, mode });
    this.emit();
  };

  /** Applies a title the user set in the history list to every in-memory snapshot of that session
   * file, so the tab title and the running list show it without reopening the conversation. A
   * conversation without a session file has no shared key and keeps its in-memory title. */
  retitle = (sessionFile: string | null | undefined, title: string): void => {
    if (!sessionFile) return;
    let changed = false;
    for (const [id, snapshot] of this.snapshots) {
      if (snapshot.sessionFile !== sessionFile || snapshot.title === title) continue;
      this.snapshots.set(id, { ...snapshot, title });
      changed = true;
    }
    if (changed) this.emit();
  };

  /** Records the user's message and marks the conversation running before the prompt is sent.
   * Returns the conversation's id: the task id arrives later, possibly after the user moved on.
   * `images` are the data URLs of the pasted images; `markup` says where each stood in the text;
   * `capsuleMarkup` (without images) carries a suggestion capsule's chips for the user row.
   * `mode` is the prompt's mode; recorded here it becomes the conversation's sticky mode. */
  beginPrompt = (text: string, images: { src: string; name: string }[] = [], markup?: string, mode?: AgentMode, capsuleMarkup?: string, prompt: NonNullable<Entry["prompt"]> = {}): string => {
    const snapshot = revise(this.active());
    snapshot.entries = [...snapshot.entries, {
      key: ++snapshot.lastKey,
      kind: "user",
      text,
      prompt: { ...prompt, mode },
      at: Date.now(),
      ...(images.length || markup ? { ...(images.length ? { images: images.map((image) => image.src), imageNames: images.map((image) => image.name) } : {}), ...(markup ? { markup } : {}) } : {}),
      ...(capsuleMarkup ? { capsuleMarkup } : {}),
    }];
    snapshot.title ||= text;
    snapshot.task = { startedAt: Date.now() };
    snapshot.pendingStarts.clear();
    snapshot.streamingKey = null;
    snapshot.thinkingKey = null;
    snapshot.browserReceipts.clear();
    snapshot.pendingSources = [];
    snapshot.outcome = null;
    snapshot.running = true;
    snapshot.taskId = null;
    // The next task announces its own model; until then the footer falls back to the default.
    snapshot.model = null;
    if (mode) snapshot.mode = mode;
    this.snapshots.set(this.current, snapshot);
    this.emit();
    return this.current;
  };

  /** Adds a follow-up to the active conversation's queue while its task runs (Tabbit's 待发送消息).
   * The item stays outside the log until its task starts or the user adds it to the current turn.
   * Returns the conversation's id so the caller can address it after an await. */
  enqueuePrompt = (queueId: string, text: string, images: { src: string; name: string }[] = [], markup?: string, mode?: AgentMode, capsuleMarkup?: string, prompt?: Entry["prompt"], submitting = false): string => {
    const snapshot = revise(this.active());
    snapshot.queue = [...snapshot.queue, {
      id: queueId,
      text,
      at: Date.now(),
      capsuleMarkup,
      ...(submitting ? { submitting } : {}),
      prompt: { ...prompt, mode },
      ...(images.length ? { images: images.map((image) => image.src), imageNames: images.map((image) => image.name), ...(markup ? { markup } : {}) } : {}),
    }];
    if (mode) snapshot.mode = mode;
    this.snapshots.set(this.current, snapshot);
    this.emit();
    return this.current;
  };

  /** Withdraws one queued follow-up (delete button or a refused send). */
  dropQueueItem = (conversationId: string, queueId: string): void => {
    const current = this.snapshots.get(conversationId);
    if (!current || !current.queue.some((item) => item.id === queueId)) return;
    this.snapshots.set(conversationId, { ...current, queue: current.queue.filter((item) => item.id !== queueId) });
    this.emit();
  };

  finishQueueSubmission = (conversationId: string, queueId: string): void => {
    const current = this.snapshots.get(conversationId);
    if (!current || !current.queue.some((item) => item.id === queueId && item.submitting)) return;
    this.snapshots.set(conversationId, { ...current, queue: current.queue.map((item) => item.id === queueId ? { ...item, submitting: false } : item) });
    this.emit();
  };

  /** Marks one queued follow-up as being added to the current turn (立即追问) or clears the mark
   * when the request is refused. */
  setQueueSteering = (conversationId: string, queueId: string, steering: boolean): void => {
    const current = this.snapshots.get(conversationId);
    if (!current || !current.queue.some((item) => item.id === queueId && Boolean(item.steering) !== steering)) return;
    this.snapshots.set(conversationId, { ...current, queue: current.queue.map((item) => item.id === queueId ? { ...item, steering } : item) });
    this.emit();
  };

  /** Moves a queued follow-up into the log as the task that just started (`queued` event): removes
   * it from the queue by id, records its user row and routes the new task id to the conversation. */
  startQueuedPrompt = (conversationId: string, queueId: string, taskId: string): void => {
    this.routes.set(taskId, conversationId);
    const current = this.snapshots.get(conversationId);
    if (current) {
      const item = current.queue.find((candidate) => candidate.id === queueId);
      const snapshot = revise(current);
      snapshot.queue = snapshot.queue.filter((candidate) => candidate.id !== queueId);
      if (item) {
        snapshot.entries = [...snapshot.entries, {
          key: ++snapshot.lastKey,
          kind: "user",
          text: item.text,
          prompt: { ...item.prompt, taskId },
          capsuleMarkup: item.capsuleMarkup,
          at: Date.now(),
          ...(item.images?.length ? { images: item.images, ...(item.imageNames?.length ? { imageNames: item.imageNames } : {}), ...(item.markup ? { markup: item.markup } : {}) } : {}),
        }];
        snapshot.title ||= item.text;
      }
      snapshot.task = { startedAt: Date.now() };
      snapshot.pendingStarts.clear();
      snapshot.streamingKey = null;
      snapshot.thinkingKey = null;
      snapshot.browserReceipts.clear();
      snapshot.pendingSources = [];
      snapshot.outcome = null;
      snapshot.running = true;
      snapshot.taskId = taskId;
      // The next task announces its own model; until then the footer falls back to the default.
      snapshot.model = null;
      this.snapshots.set(conversationId, snapshot);
    }
    const buffered = this.unrouted.get(taskId) ?? [];
    this.unrouted.delete(taskId);
    for (const [id, event] of buffered) this.apply(id, event);
    this.emit();
  };

  /** Learns the task id of a prompt sent from a conversation; events that beat it are replayed. */
  attach = (conversationId: string, taskId: string): void => {
    this.unseenMobileTasks.delete(taskId);
    this.routes.set(taskId, conversationId);
    const snapshot = this.snapshots.get(conversationId);
    if (snapshot) {
      const last = snapshot.entries.at(-1);
      const entries = last?.prompt && !last.prompt.taskId
        ? [...snapshot.entries.slice(0, -1), { ...last, prompt: { ...last.prompt, taskId } }]
        : snapshot.entries;
      this.snapshots.set(conversationId, { ...snapshot, entries, taskId, running: true, outcome: null });
    }
    const buffered = this.unrouted.get(taskId) ?? [];
    this.unrouted.delete(taskId);
    for (const [id, event] of buffered) this.apply(id, event);
    this.emit();
  };

  /** Undoes `beginPrompt` when the prompt could not be sent. */
  failPrompt = (conversationId: string): void => {
    const current = this.snapshots.get(conversationId);
    if (!current?.running || current.taskId) return;
    const snapshot = revise(current);
    if (snapshot.entries.at(-1)?.kind === "user") snapshot.entries = snapshot.entries.slice(0, -1);
    snapshot.running = false;
    snapshot.taskId = null;
    this.snapshots.set(conversationId, snapshot);
    this.emit();
  };

  /** True when the task runs in the conversation on screen. */
  owns = (taskId: string | null): boolean => taskId !== null && this.routes.get(taskId) === this.current;

  /** Prevents two tab-local snapshots from submitting into the same running pi session file. The
   * worker still enforces this at its trust boundary; this check keeps the input and gives a clear
   * error before a second task record is created. */
  sessionRunningElsewhere = (sessionFile: string | null): boolean => {
    if (!sessionFile) return false;
    return [...this.snapshots].some(([id, snapshot]) => id !== this.current && snapshot.sessionFile === sessionFile && snapshot.running);
  };

  private apply(taskId: string | null, event: AgentEvent, sequence?: number): void {
    if (sequence !== undefined) this.eventCursor = Math.max(this.eventCursor, sequence);
    if (event.kind === "queued-element-stale") {
      const owner = [...this.snapshots].find(([, snapshot]) => snapshot.sessionFile === event.sessionFile && snapshot.queue.some((item) => item.id === event.queueId))?.[0];
      if (owner) this.dropQueueItem(owner, event.queueId);
      return;
    }
    // A queued follow-up that dies with the agent process never becomes a task: its drop notice
    // arrives with no task id and is routed by session file like "queued", not to the tab that
    // happens to be on screen. Cancellation keeps its task id and takes the normal route below.
    if (event.kind === "queued-dropped" && taskId === null) {
      const owner = [...this.snapshots].find(([, snapshot]) => snapshot.sessionFile === event.sessionFile && snapshot.queue.length > 0)?.[0];
      if (owner) {
        this.snapshots.set(owner, reduce(this.snapshots.get(owner)!, event));
        this.emit();
      }
      return;
    }
    // Events raised outside any prompt belong to the conversation on screen.
    if (taskId === null) {
      const current = this.snapshots.get(this.current)!;
      if (sequence !== undefined && sequence <= current.eventCursor) return;
      const snapshot = reduce(current, event);
      if (sequence !== undefined) snapshot.eventCursor = sequence;
      this.snapshots.set(this.current, snapshot);
      this.emit();
      return;
    }
    // A queued follow-up just fired: start it in the conversation that owns its session file, so
    // its user row and the new task's events land where it was queued (F5).
    if (event.kind === "queued") {
      const owner = [...this.snapshots].find(([, snapshot]) => snapshot.sessionFile === event.sessionFile && snapshot.queue.some((item) => item.id === event.queueId))?.[0];
      if (owner) this.startQueuedPrompt(owner, event.queueId, taskId);
      return;
    }
    const id = this.routes.get(taskId);
    if (id === undefined) {
      if (this.unseenMobileTasks.has(taskId)) {
        if (event.kind === "done" || event.kind === "cancelled" || event.kind === "error") this.unseenMobileTasks.delete(taskId);
        return;
      }
      const buffered = this.unrouted.get(taskId) ?? [];
      if (buffered.length < UNROUTED_LIMIT) buffered.push([taskId, event, sequence]);
      this.unrouted.set(taskId, buffered);
      return;
    }
    const current = this.snapshots.get(id)!;
    if (sequence !== undefined && sequence <= current.eventCursor) return;
    const snapshot = reduce(current, event);
    if (sequence !== undefined) snapshot.eventCursor = sequence;
    this.snapshots.set(id, snapshot);
    this.emit();
  }

  private emit(): void {
    this.runningCache = null;
    for (const listener of this.listeners) listener();
  }
}

export const conversations = new ConversationStore();
