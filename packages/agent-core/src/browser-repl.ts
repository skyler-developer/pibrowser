import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { BrowserInventoryResult, BrowserTrace, TaskBrowserScope } from "./protocol.js";
import {
  emptyBrowserEvidence,
  type BrowserCancellationSource,
  type BrowserEvidence,
  type BrowserIssue,
  type BrowserTargetSnapshot,
} from "./browser-evidence.js";
import { MAX_WAIT_MS } from "./cli-protocol.js";

/** JSON value of a script's return, as carried in receipts. */
export type ReplValue = null | boolean | number | string | ReplValue[] | { [key: string]: ReplValue };

/** JSON form of a value that crossed the script boundary, without undefined object fields. */
export function toReplValue(value: unknown): ReplValue | undefined {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? undefined : (JSON.parse(serialized) as ReplValue);
}

export type ReplResult = BrowserEvidence & (
  | { status: "ok"; value?: ReplValue; image?: { data: string; mimeType: "image/png" | "image/jpeg" } }
  | { status: "error" | "uncertain"; message: string }
);

export type ReplReceipt = BrowserEvidence & { request_id: string; replayed?: true; /** What the run declared, so a failed observation is not read as a failed action. */ effect?: BrowserRun["effect"] } & (
  | { status: "ok"; value?: ReplValue; image?: { data: string; mimeType: "image/png" | "image/jpeg" } }
  | { status: "error" | "uncertain"; message: string }
  | { status: "queued" | "running" }
);

/** What the worker answers a run with: the receipt plus `inputEvents`, the number of pointer, keyboard, touch
 * and text input commands the run sent to pages. The host folds that number into a failed mutation's
 * message and never stores it. */
export type ReplWorkerResult = ReplResult & { inputEvents?: number };

interface JournalEntry {
  id: string;
  fingerprint: string;
  at: string;
  phase: "queued" | "running";
  effect?: BrowserRun["effect"];
  result?: ReplResult;
}

interface ReplOptions {
  taskDir: string;
  /** The original tab as the shell described it when the turn was sent; null when there is none. */
  source?(): { url: string; title: string } | null;
  taskTransport: {
    send(connection: number, scope: TaskBrowserScope, message: unknown): void;
    inventory(scope: TaskBrowserScope): Promise<BrowserInventoryResult>;
    close(connection: number): void;
  };
  signal?: AbortSignal;
  onTrace?(event: BrowserTrace): void;
  onFinish?(): void;
  /** External CLI tasks expire as a whole when idle. Panel prompts only recycle their worker. */
  finishOnIdle?: boolean;
}

export interface BrowserRun {
  code: string;
  effect: "read" | "mutate";
  request_id?: string;
  scope?: TaskBrowserScope;
  /** How long this tool call waits for a receipt. It never limits script execution. */
  wait_ms?: number;
  /** Execution deadline, started only when this call leaves the serial queue. */
  deadline_ms?: number;
}

export interface BrowserQuery {
  request_id: string;
  wait_ms?: number;
}

interface ActiveCall {
  id: string;
  phase: "queued" | "running";
  effect: BrowserRun["effect"];
  evidence: BrowserEvidence;
  result?: ReplResult;
  promise: Promise<ReplResult>;
}

const DEFAULT_WAIT_MS = 20_000;
const DEFAULT_DEADLINE_MS = 120_000;
const MAX_DEADLINE_MS = 600_000;
const IDLE_TIMEOUT_MS = 90_000;
const JOURNAL_FILE = "browser-receipts.jsonl";
/** Entries kept per task directory. On open, a larger journal compacts to the newest this many
 * entries: journals persist across finish and a same-name rebuild, so without a cap a long-lived
 * task directory would grow without bound and every open would parse ever more lines. */
const MAX_JOURNAL_ENTRIES = 500;
const REQUEST_ID = /^[a-zA-Z0-9._-]{1,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isJournalResult(value: unknown): value is ReplResult {
  if (!isRecord(value)) return false;
  const { status, message, outcome, recovery, issues } = value;
  if (status !== "ok" && !((status === "error" || status === "uncertain") && typeof message === "string")) return false;
  if (!Array.isArray(issues) || !issues.every((issue) => isRecord(issue) && typeof issue.code === "string" &&
    (issue.severity === "error" || issue.severity === "warning" || issue.severity === "info") &&
    typeof issue.recoverable === "boolean" && typeof issue.timestamp === "string")) return false;
  if (!isRecord(outcome) || typeof outcome.url !== "string" || typeof outcome.urlChanged !== "boolean" ||
    !isStringArray(outcome.openedPages) || !isStringArray(outcome.closedPages) || !Array.isArray(outcome.pageRoles) ||
    !outcome.pageRoles.every((page) => isRecord(page) && typeof page.pageUrl === "string" &&
      (page.role === "scratch" || page.role === "result" || page.role === "login-handoff" || page.role === "user-original"))) return false;
  if (!isRecord(recovery) || (recovery.pageStillResponsive !== null && typeof recovery.pageStillResponsive !== "boolean") ||
    !isStringArray(recovery.retainedTabIds)) return false;
  const cancellation = recovery.cancellation;
  if (cancellation !== undefined && (!isRecord(cancellation) ||
    (cancellation.phase !== "queued" && cancellation.phase !== "running") ||
    !["stop", "deadline", "worker_exit", "transport_closed", "finish"].some((source) => source === cancellation.source))) return false;
  return value.image === undefined;
}

function parseJournalEntry(line: string): JournalEntry {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    throw new Error("Invalid browser receipt journal");
  }
  if (!isRecord(entry) || typeof entry.id !== "string" || !REQUEST_ID.test(entry.id) ||
    typeof entry.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(entry.fingerprint) ||
    typeof entry.at !== "string" || !Number.isFinite(Date.parse(entry.at)) ||
    (entry.phase !== "queued" && entry.phase !== "running") ||
    (entry.effect !== undefined && entry.effect !== "read" && entry.effect !== "mutate") ||
    (entry.result !== undefined && !isJournalResult(entry.result))) {
    throw new Error("Invalid browser receipt journal");
  }
  const effect = entry.effect === "read" || entry.effect === "mutate" ? entry.effect : undefined;
  return {
    id: entry.id,
    fingerprint: entry.fingerprint,
    at: entry.at,
    phase: entry.phase,
    ...(effect === undefined ? {} : { effect }),
    ...(entry.result === undefined ? {} : { result: entry.result }),
  };
}

/** A journal entry's result without the screenshot: the receipt fields stay, the base64 image is not
 * persisted (one screenshot would add megabytes to the journal per run). */
function journalResult(result: ReplResult): ReplResult {
  if (result.status !== "ok" || result.image === undefined) return result;
  const rest = { ...result };
  delete rest.image;
  return rest;
}

function recoveredTransportResult(phase: JournalEntry["phase"]): ReplResult {
  return {
    ...emptyBrowserEvidence(),
    status: "uncertain",
    message: "The request was started but its final receipt is missing. Do not repeat a possible side effect; inspect the site or ask the user first.",
    recovery: {
      cancellation: { source: "transport_closed", phase },
      pageStillResponsive: null,
      retainedTabIds: [],
    },
  };
}

/** Appends a recovered transport result to every journal entry in `taskDir` that never reached one.
 * The REPL normalizes the journal on its next open, but a killed utility process never reopens its
 * task, so the shell calls this when it records the process death. Entries are deduplicated by id
 * with the last line winning, exactly like the REPL's own load, so a second pass is a no-op;
 * malformed lines are skipped: failing closed on them stays the next open's job. If a REPL worker
 * flushes a real result after this ran, its later line simply wins on load — nothing is lost. */
export function settleOrphanedJournal(taskDir: string): void {
  const file = join(taskDir, JOURNAL_FILE);
  let contents: string;
  try {
    contents = readFileSync(file, "utf8");
  } catch {
    return; // No journal, nothing to settle.
  }
  const entries = new Map<string, JournalEntry>();
  for (const line of contents.split("\n")) {
    if (!line) continue;
    try {
      const entry = parseJournalEntry(line);
      entries.set(entry.id, entry);
    } catch {
      continue;
    }
  }
  // A torn last line remains corrupt, but an appended recovery must start on a fresh line.
  let separator = contents.endsWith("\n") ? "" : "\n";
  for (const entry of entries.values()) {
    if (entry.result) continue;
    const settled = { ...entry, at: new Date().toISOString(), result: recoveredTransportResult(entry.phase) };
    try {
      appendFileSync(file, `${separator}${JSON.stringify(settled)}\n`, { mode: 0o600, flush: true });
      separator = "";
    } catch {
      return; // Disk trouble: leave the rest to the next open's normalization.
    }
  }
}

function validateWait(value: number | undefined): number {
  const wait = value ?? DEFAULT_WAIT_MS;
  if (!Number.isInteger(wait) || wait < 0 || wait > MAX_WAIT_MS) throw new Error(`wait_ms must be an integer from 0 to ${MAX_WAIT_MS}.`);
  return wait;
}

function validateDeadline(value: number | undefined): number {
  const deadline = value ?? DEFAULT_DEADLINE_MS;
  if (!Number.isInteger(deadline) || deadline < 1 || deadline > MAX_DEADLINE_MS) throw new Error(`deadline_ms must be an integer from 1 to ${MAX_DEADLINE_MS}.`);
  return deadline;
}

function validateRequestId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !REQUEST_ID.test(value)) throw new Error("Invalid request_id (use 1–128 letters, digits, dots, underscores or hyphens).");
}

/** The closing line of a failed mutation receipt. The worker's count settles whether any input reached a
 * page; what a script does without input (navigation, page.evaluate, fetchPage, request APIs) stays
 * unknown, so the line states the fact and its reach instead of declaring the page unchanged. */
function failedMutationWarning(inputEvents: number | undefined): string {
  if (inputEvents === 0) {
    return "No pointer, keyboard, touch or text input reached any page before this script failed, so nothing was clicked or typed up to that point. This does not cover navigation, page.evaluate, fetchPage, request calls, selectOption or setInputFiles, nor a promise the script left running (such as a click it did not await).";
  }
  if (inputEvents !== undefined) {
    return "Pointer, keyboard or text input was sent to a page during this script before it failed; the steps that already ran may have taken effect. Read the page's current state with a read-only script in the same task before retrying.";
  }
  return "A failed script may have applied some changes; read the page's current state with a read-only script in the same task before retrying.";
}

/** Owns one browser task's serial execution thread and on-disk idempotency journal. Waiting,
 * execution and idle cleanup are separate: an aborted wait or idle timer never interrupts a call. */
export class BrowserRepl {
  private readonly file: string;
  private readonly options: ReplOptions;
  private readonly journal = new Map<string, JournalEntry>();
  private journalNeedsNewline = false;
  private readonly active = new Map<string, ActiveCall>();
  private queue: Promise<unknown> = Promise.resolve();
  private worker?: Worker;
  private workerScope?: TaskBrowserScope;
  private idle?: NodeJS.Timeout;
  private closed = false;
  private finishing?: Promise<void>;
  private terminating?: Promise<void>;
  private connection = 0;
  private receiptHandler?: (receipt: ReplReceipt) => void;
  private targets: BrowserTargetSnapshot[] = [];

  receive(connection: number, message: object): void {
    if (connection === this.connection) this.worker?.postMessage({ type: "cdp", message });
  }

  constructor(options: ReplOptions) {
    this.options = options;
    this.file = join(options.taskDir, JOURNAL_FILE);
    try {
      const contents = readFileSync(this.file, "utf8");
      this.journalNeedsNewline = contents.length > 0 && !contents.endsWith("\n");
      for (const line of contents.split("\n")) {
        if (!line) continue;
        // Malformed/truncated journals fail closed instead of accidentally repeating an action.
        const entry = parseJournalEntry(line);
        this.journal.set(entry.id, entry);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    // A process can die between the start and final append. Normalize every such entry in memory and
    // on disk; no phase inference and no automatic replay are safe after a transport interruption.
    for (const entry of [...this.journal.values()]) {
      if (!entry.result) this.append({ ...entry, at: new Date().toISOString(), result: recoveredTransportResult(entry.phase) });
    }
    this.compactJournal();
    if (options.finishOnIdle) this.scheduleIdle();
  }

  /** Caps the journal on open. Past MAX_JOURNAL_ENTRIES the oldest entries (by their `at`
   * timestamp) are dropped and the file rewritten with a temp file + rename; a request id that
   * fell out of the window replays as a new request, which the contract's unique-id-per-action
   * rule already tolerates. */
  private compactJournal(): void {
    if (this.journal.size <= MAX_JOURNAL_ENTRIES) return;
    const keep = [...this.journal.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-MAX_JOURNAL_ENTRIES);
    const temp = `${this.file}.compact`;
    try {
      writeFileSync(temp, keep.map((entry) => `${JSON.stringify(entry)}\n`).join(""), { mode: 0o600 });
      renameSync(temp, this.file);
      this.journal.clear();
      for (const entry of keep) this.journal.set(entry.id, entry);
      this.journalNeedsNewline = false;
    } catch {
      // Disk trouble: keep the loaded journal and the untouched file; the next open retries. The
      // half-written temp file is removed so it does not linger in the task directory.
      try { unlinkSync(temp); } catch { /* nothing more to try */ }
    }
  }

  setReceiptHandler(handler: (receipt: ReplReceipt) => void): void {
    this.receiptHandler = handler;
  }

  updateTargets(targets: readonly BrowserTargetSnapshot[]): void {
    this.targets = [...targets];
  }

  run(input: BrowserRun, signal?: AbortSignal): Promise<ReplReceipt> {
    const { code, effect, request_id, scope = "task" } = input;
    const waitMs = validateWait(input.wait_ms);
    const deadlineMs = validateDeadline(input.deadline_ms);
    if (scope !== "task" && scope !== "source") throw new Error("Unknown browser scope.");
    if (effect !== "read" && effect !== "mutate") throw new Error("Declare effect as read or mutate.");
    if (effect === "mutate" && !request_id) throw new Error("Mutating scripts require an explicit request_id.");
    if (request_id !== undefined) validateRequestId(request_id);
    if (typeof code !== "string" || !code.trim() || code.length > 128_000) throw new Error("Provide a non-empty JavaScript script of at most 128,000 characters.");
    const id = request_id ?? randomUUID();
    const fingerprint = createHash("sha256").update((scope === "source" ? "source\0" : "") + effect + "\0" + code).digest("hex");
    const previous = this.journal.get(id);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error("This request_id already names a different script, effect or browser scope; use a new ID for new work.");
      const current = this.active.get(id);
      if (current) return this.wait(current, waitMs, signal);
      const receipt = { ...(previous.result ?? recoveredTransportResult(previous.phase)), request_id: id, replayed: true as const, ...(previous.effect ? { effect: previous.effect } : {}) };
      this.emit(receipt);
      return Promise.resolve(receipt);
    }
    if (this.closed || this.options.signal?.aborted) throw new Error("The browser task has finished or was stopped.");
    const start: JournalEntry = { id, fingerprint, at: new Date().toISOString(), phase: "queued", effect };
    this.append(start);
    clearTimeout(this.idle);
    const call = { id, phase: "queued", effect, evidence: emptyBrowserEvidence(), promise: undefined as unknown as Promise<ReplResult> } as ActiveCall;
    this.active.set(id, call);
    call.promise = this.queue.then(() => this.executeCall(call, start, code, effect, scope, deadlineMs));
    this.queue = call.promise.catch(() => {}).finally(() => {
      this.active.delete(id);
      this.scheduleIdle();
    });
    this.publish(call);
    return this.wait(call, waitMs, signal);
  }

  query(input: BrowserQuery, signal?: AbortSignal): Promise<ReplReceipt> {
    validateRequestId(input.request_id);
    const waitMs = validateWait(input.wait_ms);
    const call = this.active.get(input.request_id);
    if (call) return this.wait(call, waitMs, signal);
    const entry = this.journal.get(input.request_id);
    if (!entry) throw new Error("Unknown request_id for this browser task.");
    const receipt = { ...(entry.result ?? recoveredTransportResult(entry.phase)), request_id: input.request_id, replayed: true as const, ...(entry.effect ? { effect: entry.effect } : {}) };
    this.emit(receipt);
    return Promise.resolve(receipt);
  }

  /** Lists visible tabs from the host registry without waiting for the script queue. */
  async inventory(): Promise<ReplResult> {
    const inventory = await this.options.taskTransport.inventory(this.workerScope ?? "task");
    return inventory.status === "ok"
      ? { ...emptyBrowserEvidence(), status: "ok", value: toReplValue({ tabs: inventory.tabs }) ?? { tabs: [] } }
      : { ...emptyBrowserEvidence(), status: "error", message: inventory.message };
  }

  /** Releases the thread and all JS state, not user tabs or receipts. Existing IDs remain queryable. */
  finish(): Promise<void> {
    this.closed = true;
    clearTimeout(this.idle);
    return this.finishing ??= (async () => {
      try {
        await this.stopWorker();
        await this.queue;
      } finally {
        this.options.onFinish?.();
      }
    })();
  }

  private append(entry: JournalEntry): void {
    // Flush before dispatch and before replying. The journal contains results, not raw scripts, and
    // never a screenshot's bytes: it is the on-disk receipt log, capped on open by compactJournal.
    const record = entry.result ? { ...entry, result: journalResult(entry.result) } : entry;
    const separator = this.journalNeedsNewline ? "\n" : "";
    appendFileSync(this.file, separator + JSON.stringify(record) + "\n", { mode: 0o600, flush: true });
    this.journalNeedsNewline = false;
    this.journal.set(entry.id, record);
  }

  private scheduleIdle(): void {
    clearTimeout(this.idle);
    if (this.closed || this.active.size || (!this.worker && !this.options.finishOnIdle)) return;
    this.idle = setTimeout(() => {
      if (this.active.size || this.closed) return;
      const cleanup = this.options.finishOnIdle ? this.finish() : this.stopWorker();
      void cleanup?.catch((error: unknown) => console.warn("[browser-repl] Idle cleanup failed:", error));
    }, IDLE_TIMEOUT_MS).unref();
  }

  private publish(call: ActiveCall): void {
    this.emit(call.result
      ? { request_id: call.id, effect: call.effect, ...call.result }
      : { request_id: call.id, effect: call.effect, status: call.phase, ...call.evidence });
  }

  private emit(receipt: ReplReceipt): void {
    try {
      this.receiptHandler?.(receipt);
    } catch {
      // Event transport failures cannot change execution or prevent the durable final append.
    }
  }

  private trace(event: BrowserTrace): void {
    try {
      this.options.onTrace?.(event);
    } catch {
      // Diagnostics never affect execution, cancellation or the receipt channel.
    }
  }

  private async wait(call: ActiveCall, waitMs: number, signal?: AbortSignal): Promise<ReplReceipt> {
    const current = (): ReplReceipt => call.result
      ? { request_id: call.id, effect: call.effect, ...call.result }
      : { request_id: call.id, effect: call.effect, status: call.phase, ...call.evidence };
    if (call.result || waitMs === 0 || signal?.aborted) return current();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (receipt: ReplReceipt) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        resolve(receipt);
      };
      const aborted = () => finish(current());
      const timer = setTimeout(() => finish(current()), waitMs);
      timer.unref();
      signal?.addEventListener("abort", aborted, { once: true });
      void call.promise.then((result) => finish({ request_id: call.id, effect: call.effect, ...result }), () => finish(current()));
    });
  }

  private async executeCall(call: ActiveCall, start: JournalEntry, code: string, effect: BrowserRun["effect"], scope: TaskBrowserScope, deadlineMs: number): Promise<ReplResult> {
    if (this.closed || this.options.signal?.aborted) {
      return this.complete(call, start, {
        ...emptyBrowserEvidence(),
        status: "error",
        message: "Task was stopped before this script started.",
        recovery: {
          cancellation: { source: this.closed ? "finish" : "stop", phase: "queued" },
          pageStillResponsive: null,
          retainedTabIds: [],
        },
      });
    }
    call.phase = "running";
    this.append({ ...start, at: new Date().toISOString(), phase: "running" });
    this.publish(call);
    const execution = await this.execute(code, scope, deadlineMs, call.id, (issue) => {
      // Host prompt issues stream in while the script runs (ADR 0036 P0): a waiting call and a
      // deadline receipt must both carry them, not just a normally finished one.
      const duplicate = call.evidence.issues.some((existing) => existing.code === issue.code && existing.details === issue.details && existing.pageUrl === issue.pageUrl);
      if (!duplicate) call.evidence = { ...call.evidence, issues: [...call.evidence.issues, issue] };
    });
    const result = execution.status === "error" && effect === "mutate"
      ? { ...execution, message: `${execution.message}\n${failedMutationWarning(execution.inputEvents)}` }
      : execution;
    // The input count is a worker-to-host fact, not a receipt field: journals and callers never see it.
    const receipt = { ...result };
    delete receipt.inputEvents;
    return this.complete(call, start, receipt);
  }

  private complete(call: ActiveCall, start: JournalEntry, result: ReplResult): ReplResult {
    const retainedTabIds = this.targets.map((target) => target.tabId);
    const pageStillResponsive = result.recovery.cancellation
      ? null
      : result.recovery.pageStillResponsive === false
        ? false
        : this.targets.length
          ? this.targets.some((target) => target.pageStillResponsive)
          : result.recovery.pageStillResponsive;
    const final = { ...result, recovery: { ...result.recovery, pageStillResponsive, retainedTabIds } };
    call.result = final;
    call.evidence = { issues: final.issues, outcome: final.outcome, recovery: final.recovery };
    this.append({ ...start, at: new Date().toISOString(), phase: call.phase, result: final });
    this.publish(call);
    return final;
  }

  private async execute(code: string, scope: TaskBrowserScope, deadlineMs: number, requestId: string, onStreamedIssue: (issue: BrowserIssue) => void): Promise<ReplWorkerResult> {
    const taskSignal = this.options.signal;
    const startedAt = Date.now();
    clearTimeout(this.idle);
    try {
      if (this.worker && this.workerScope !== scope) this.stopWorker();
      await this.terminating;
      if (this.closed || taskSignal?.aborted) {
        return {
          ...emptyBrowserEvidence(),
          status: "error",
          message: "Task was stopped before this script started.",
          recovery: { cancellation: { source: this.closed ? "finish" : "stop", phase: "running" }, pageStillResponsive: null, retainedTabIds: [] },
        };
      }
      const worker = this.worker ??= this.startWorker(scope);
      return await new Promise<ReplWorkerResult>((resolve) => {
        const settle = (result: ReplResult) => {
          clearTimeout(timer);
          taskSignal?.removeEventListener("abort", abort);
          worker.off("message", completed);
          worker.off("error", failed);
          worker.off("exit", exited);
          resolve(result);
        };
        const streamedIssues: BrowserIssue[] = [];
        let stopReason: { message: string; source: BrowserCancellationSource } | undefined;
        const uncertain = (message: string, source: BrowserCancellationSource): ReplResult => ({
          ...emptyBrowserEvidence(),
          ...(streamedIssues.length ? { issues: [...streamedIssues] } : {}),
          status: "uncertain",
          message,
          recovery: { cancellation: { source, phase: "running" }, pageStillResponsive: null, retainedTabIds: [] },
        });
        const terminate = (message: string, source: BrowserCancellationSource) => {
          if (stopReason) return;
          stopReason = { message, source };
          void worker.terminate().catch(() => settle(uncertain(message, source)));
        };
        const abort = () => terminate("Browser script stopped; an already-issued action may have completed. Verify before retrying.", "stop");
        const timedOut = () => {
          if (scope === "source") this.trace({ stage: "deadline", phase: "error", requestId, durationMs: Date.now() - startedAt });
          terminate("Browser script exceeded its deadline; an already-issued action may have completed. Verify before retrying.", "deadline");
        };
        const failed = (error: Error) => terminate(`Browser worker failed (${error.message.slice(0, 500)}); verify page state before retrying.`, "worker_exit");
        const exited = () => settle(stopReason
          ? uncertain(stopReason.message, stopReason.source)
          : uncertain("Browser worker exited; verify page state before retrying.", this.closed ? "finish" : "worker_exit"));
        const timer = setTimeout(timedOut, deadlineMs);
        timer.unref();
        const completed = (message: { type: string; result?: ReplWorkerResult; issue?: BrowserIssue }) => {
          if (message.type === "hostIssue" && message.issue) {
            streamedIssues.push(message.issue);
            onStreamedIssue(message.issue);
            return;
          }
          if (!stopReason && message.type === "result" && message.result) settle(message.result);
        };
        worker.on("message", completed);
        worker.once("error", failed);
        worker.once("exit", exited);
        taskSignal?.addEventListener("abort", abort, { once: true });
        try {
          worker.postMessage({
            type: "run",
            code,
            requestId,
            source: this.options.source?.() ?? null,
          });
        } catch (error) {
          failed(error as Error);
        }
      });
    } catch (error) {
      return { ...emptyBrowserEvidence(), status: "error", message: error instanceof Error ? error.message : String(error) };
    }
  }

  private startWorker(scope: TaskBrowserScope): Worker {
    this.workerScope = scope;
    const connection = ++this.connection;
    const transport = this.options.taskTransport;
    const worker = new Worker(new URL("./browser-repl-worker.js", import.meta.url), {
      workerData: { scope, taskDir: this.options.taskDir },
    });
    worker.on("message", (message: { type: string; message: unknown; event?: BrowserTrace }) => {
      if (message.type === "cdp") transport.send(connection, scope, message.message);
      else if (message.type === "cdp.close") transport.close(connection);
      else if (message.type === "trace" && message.event) this.trace(message.event);
    });
    worker.once("exit", () => transport.close(connection));
    // A detached script callback can still fail while the worker is idle; do not crash its host.
    worker.on("error", () => {});
    worker.once("exit", () => { if (this.worker === worker) this.worker = undefined; });
    return worker;
  }

  private stopWorker(): Promise<void> | undefined {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    // An explicit finish can also interrupt a running worker. Its exit listener settles that call.
    if (worker) this.terminating = worker.terminate().then(() => {});
    return this.terminating;
  }
}
