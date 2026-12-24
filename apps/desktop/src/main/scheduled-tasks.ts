import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Cron } from "croner";
import { z } from "zod";
import type { TaskOutcome } from "../shared/ipc.js";
import {
  localScheduleDate, scheduleWindowDuration, SCHEDULE_COUNT_LIMIT, SCHEDULE_NAME_LIMIT, SCHEDULE_PROMPT_LIMIT, SCHEDULE_WINDOW_LIMIT,
  validScheduleWindows,
  type ScheduleDraft, type ScheduleFrequency, type ScheduleWindow, type ScheduledRun, type ScheduledTask,
} from "../shared/scheduled-tasks.js";

const MAX_SCHEDULES = 100;
const MAX_RUNS = 20;
const TICK_MS = 30_000;
const MINUTE_MS = 60_000;
/** A failed start keeps the shell's message for diagnosis, shortened to fit the run record. */
const FAILURE_LIMIT = 300;

const unique = (values: readonly unknown[]) => new Set(values).size === values.length;
const frequencySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily") }),
  z.object({ kind: z.literal("weekly"), days: z.array(z.number().int().min(1).max(7)).min(1).max(7).refine(unique) }),
  z.object({ kind: z.literal("monthly"), days: z.array(z.union([z.number().int().min(1).max(31), z.literal("last")])).min(1).max(32).refine(unique) }),
]);
const draftSchema = z.object({
  name: z.string().trim().min(1).max(SCHEDULE_NAME_LIMIT),
  prompt: z.string().trim().min(1).max(SCHEDULE_PROMPT_LIMIT),
  frequency: frequencySchema,
  windows: z.array(z.object({ start: z.string(), end: z.string() })).max(SCHEDULE_WINDOW_LIMIT).refine(validScheduleWindows),
  end: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("count"), count: z.number().int().min(1).max(SCHEDULE_COUNT_LIMIT) }),
    z.object({ kind: z.literal("date"), date: z.iso.date() }),
  ]),
});
const timestamp = z.number().int().min(0).max(8.64e15);
const runSchema = z.object({
  startedAt: timestamp,
  scheduledAt: timestamp.nullable(),
  outcome: z.enum(["running", "interrupted", "done", "done-warnings", "needs-handoff", "needs-review", "cancelled", "failed"]),
  taskId: z.string().optional(),
  error: z.string().max(FAILURE_LIMIT).optional(),
});
const recordSchema = draftSchema.extend({
  id: z.uuid(),
  createdAt: timestamp,
  /** A new or explicitly resumed schedule starts with its next window. */
  startsAfter: timestamp,
  paused: z.boolean(),
  runCount: z.number().int().nonnegative(),
  lastScheduledAt: timestamp.nullable(),
  runs: z.array(runSchema).max(MAX_RUNS),
});
const storeSchema = z.object({ version: z.literal(1), tasks: z.array(recordSchema).max(MAX_SCHEDULES) });
type StoredSchedule = z.infer<typeof recordSchema>;

interface ScheduleDependencies {
  /** Resolve an eligible browser window at dispatch time. */
  runner(): RunSchedule | undefined;
  cancel(taskId: string): void;
  taskOutcome(taskId: string): TaskOutcome | undefined;
  changed(): void;
  now?(): number;
}

type RunSchedule = (task: ScheduleDraft) => Promise<string>;

interface ActiveRun {
  id: string;
  taskId?: string;
  outcome?: TaskOutcome;
  error?: string;
  stopRequested?: boolean;
}

function cronPattern(frequency: ScheduleFrequency, { start }: ScheduleWindow): string {
  const [hour, minute] = start.split(":");
  const monthDays = frequency.kind === "monthly" ? frequency.days.map((day) => day === "last" ? "L" : day).join(",") : "*";
  const weekDays = frequency.kind === "weekly" ? frequency.days.join(",") : "*";
  return `${Number(minute)} ${Number(hour)} ${monthDays} * ${weekDays}`;
}

function hasEnded(task: StoredSchedule, now: number): boolean {
  return task.end.kind === "count" ? task.runCount >= task.end.count : localScheduleDate(new Date(now)) > task.end.date;
}

/** Like pi-schedule-prompt, use Croner for wall-clock recurrence and store progress outside the
 * agent session. A started occurrence is durable before a fresh local agent session is opened. */
function nextOccurrence(task: StoredSchedule, now: number, timezone: string, queuedThrough = 0): number | null {
  if (task.paused || (task.end.kind === "count" && hasEnded(task, now))) return null;
  const from = Math.max(task.startsAfter, task.lastScheduledAt ?? 0, queuedThrough);
  let next = Infinity;
  for (const slot of task.windows) {
    const cron = new Cron(cronPattern(task.frequency, slot), { timezone });
    const windowStart = now - scheduleWindowDuration(slot) * MINUTE_MS;
    const date = cron.nextRun(new Date(Math.max(from, windowStart)));
    if (date && (task.end.kind !== "date" || localScheduleDate(date) <= task.end.date)) next = Math.min(next, date.getTime());
  }
  return Number.isFinite(next) ? next : null;
}

/** One main-process scheduler for the profile. Writes are synchronous and atomic, so concurrent
 * windows and timer callbacks cannot lose each other's changes between read and commit. */
export class ScheduledTasks {
  private readonly file: string;
  private readonly deps: ScheduleDependencies;
  private records: StoredSchedule[] | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private active: ActiveRun | undefined;
  /** Due windows observed while a regular window is available, ordered per task by start time. */
  private readonly pending = new Map<string, number[]>();
  private lastView = "";
  private lastError = false;
  private revision = 0;

  constructor(userData: string, deps: ScheduleDependencies) {
    this.file = join(userData, "scheduled-tasks.json");
    this.deps = deps;
  }

  start(): void {
    this.running = true;
    this.wake();
  }

  dispose(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }

  list(): ScheduledTask[] {
    return this.snapshot(this.now());
  }

  save(id: unknown, input: unknown): void {
    const parsed = draftSchema.safeParse(input);
    if (!parsed.success) throw new Error("Invalid schedule. Check the task name, details, and timing.");
    const draft = parsed.data;
    const now = this.now();
    const previous = id === null ? undefined : this.get(id);
    const retainingEndDate = previous?.end.kind === "date" && draft.end.kind === "date" && previous.end.date === draft.end.date;
    if (draft.end.kind === "date" && !retainingEndDate && draft.end.date < localScheduleDate(new Date(now))) throw new Error("The end date has already passed.");
    if (previous) this.requireIdle(previous);
    else if (this.load().length >= MAX_SCHEDULES) throw new Error("The scheduled task limit has been reached.");
    const priorTiming = previous && [previous.frequency, previous.windows, previous.end];
    const timingChanged = JSON.stringify(priorTiming) !== JSON.stringify([draft.frequency, draft.windows, draft.end]);
    this.replace({
      id: randomUUID(), createdAt: now, paused: false, runCount: 0, lastScheduledAt: null, runs: [],
      ...previous, ...draft, startsAfter: !previous || timingChanged ? now : previous.startsAfter,
    });
    if (previous && timingChanged) this.pending.delete(previous.id);
    this.wake();
  }

  setPaused(id: unknown, paused: unknown): void {
    const task = this.get(id);
    if (typeof paused !== "boolean") throw new Error("Invalid pause state.");
    const now = this.now();
    if (!paused && hasEnded(task, now)) throw new Error("Edit the end condition before resuming this task.");
    if (task.paused === paused) return;
    this.replace({ ...task, paused, startsAfter: now });
    this.pending.delete(task.id);
    this.wake();
  }

  remove(id: unknown): void {
    const task = this.get(id);
    this.requireIdle(task);
    this.write(this.load().filter((candidate) => candidate.id !== task.id));
    this.pending.delete(task.id);
    this.wake();
  }

  runNow(id: unknown, run = this.deps.runner()): void {
    const task = this.get(id);
    if (!this.running) throw new Error("Scheduled tasks are not available right now.");
    if (this.active) throw new Error("Another scheduled task is running. Try again when it finishes.");
    if (!run) throw new Error("Open a regular browser window to run this task.");
    this.dispatch(task, null, this.now(), run);
    this.wake();
  }

  stop(id: unknown): void {
    const task = this.get(id);
    const active = this.active;
    if (!this.pending.get(task.id)?.length && active?.id !== task.id) return;
    // A stopped schedule resumes with its next future window: the windows that queued up while
    // the run was active go with it, and startsAfter lands after now so an occurrence whose window
    // is still open does not start as soon as the cancelled run settles.
    this.pending.delete(task.id);
    this.replace({ ...task, startsAfter: this.now() });
    this.wake();
    if (active?.id !== task.id || active.outcome || active.stopRequested) return;
    active.stopRequested = true;
    if (active.taskId) this.deps.cancel(active.taskId);
  }

  finish(taskId: string, outcome: TaskOutcome): void {
    if (taskId !== this.active?.taskId || this.active.outcome) return;
    this.active.outcome = outcome;
    this.wake();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Wake on changes, task settlement and system resume. Bound the sleep so clock and zone
   * adjustments are reflected even when the next occurrence is days away. */
  wake(): void {
    if (!this.running) return;
    clearTimeout(this.timer);
    let delay = TICK_MS;
    try {
      if (this.active) this.persistActive();
      const now = this.now();
      const run = this.deps.runner();
      if (run) {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        let first: { task: StoredSchedule; scheduledAt: number } | undefined;
        for (const task of this.load()) {
          const queue = this.pending.get(task.id) ?? [];
          while (task.end.kind !== "count" || task.runCount + queue.length < task.end.count) {
            const next = nextOccurrence(task, now, timezone, queue.at(-1));
            if (next === null) break;
            if (next > now) {
              delay = Math.min(delay, next - now);
              break;
            }
            queue.push(next);
          }
          const [scheduledAt] = queue;
          if (scheduledAt === undefined) continue;
          this.pending.set(task.id, queue);
          if (!first || scheduledAt < first.scheduledAt) first = { task, scheduledAt };
        }
        if (!this.active && first) {
          const { task, scheduledAt } = first;
          this.dispatch(task, scheduledAt, now, run);
          const queue = this.pending.get(task.id)!;
          queue.shift();
          if (!queue.length) this.pending.delete(task.id);
        }
      } else {
        this.pending.clear();
      }
      this.publish(this.snapshot(now));
      this.lastError = false;
    } catch (error) {
      if (!this.lastError) {
        console.warn("[scheduled-tasks] could not update schedules:", error);
        this.lastError = true;
      }
    }
    this.timer = setTimeout(() => this.wake(), delay);
    this.timer.unref();
  }

  private dispatch(task: StoredSchedule, scheduledAt: number | null, now: number, run: RunSchedule): void {
    const runRecord: ScheduledRun = { startedAt: now, scheduledAt, outcome: "running" };
    this.replace({
      ...task,
      ...(scheduledAt === null ? {} : { lastScheduledAt: scheduledAt, runCount: task.runCount + 1 }),
      runs: [runRecord, ...task.runs].slice(0, MAX_RUNS),
    });
    const active: ActiveRun = { id: task.id };
    this.active = active;
    void this.launch(active, () => run(task));
  }

  private async launch(active: ActiveRun, run: () => Promise<string>): Promise<void> {
    try {
      const taskId = await Promise.resolve().then(run);
      active.taskId = taskId;
      if (active.stopRequested) this.deps.cancel(taskId);
    } catch (error) {
      active.outcome = "failed";
      const message = (error instanceof Error ? error.message : String(error)).trim();
      if (message) active.error = message.slice(0, FAILURE_LIMIT);
      // The run record carries the shortened message; the log keeps the complete error.
      console.warn("[scheduled-tasks] could not start the scheduled task:", error);
    }
    this.wake();
  }

  private persistActive(): void {
    const active = this.active;
    if (!active || (!active.taskId && !active.outcome)) return;
    const task = this.get(active.id);
    const [latest, ...rest] = task.runs;
    if (latest && (latest.taskId !== active.taskId || active.outcome)) {
      this.replace({ ...task, runs: [{ ...latest, taskId: active.taskId, outcome: active.outcome ?? "running", ...(active.error ? { error: active.error } : {}) }, ...rest] });
    }
    if (active.outcome) this.active = undefined;
  }

  private snapshot(now: number): ScheduledTask[] {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return this.load().map(({ paused, startsAfter, lastScheduledAt, ...task }) => {
      const record = { ...task, paused, startsAfter, lastScheduledAt };
      const pendingAt = this.pending.get(task.id)?.[0];
      const nextAt = pendingAt ?? nextOccurrence(record, now, timezone);
      return {
        ...task, status: nextAt === null && hasEnded(record, now) ? "ended" : paused ? "paused" : "active",
        queued: pendingAt !== undefined, nextAt,
      };
    });
  }

  private publish(view: ScheduledTask[]): void {
    const signature = JSON.stringify([this.revision, ...view.map(({ status, nextAt, queued }) => [status, nextAt, queued])]);
    if (this.lastView === signature && !this.lastError) return;
    this.lastView = signature;
    this.deps.changed();
  }

  private requireIdle(task: StoredSchedule): void {
    if (this.active?.id === task.id) throw new Error("Stop the running task first.");
  }

  private get(id: unknown): StoredSchedule {
    const task = this.load().find((candidate) => candidate.id === id);
    if (!task) throw new Error("The scheduled task no longer exists.");
    return task;
  }

  private replace(task: StoredSchedule): void {
    const records = this.load();
    this.write(records.some(({ id }) => id === task.id) ? records.map((candidate) => candidate.id === task.id ? task : candidate) : [...records, task]);
  }

  private load(): StoredSchedule[] {
    if (this.records) return this.records;
    let saved: string;
    try { saved = readFileSync(this.file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return this.records = [];
    }
    let tasks: StoredSchedule[];
    try {
      tasks = storeSchema.parse(JSON.parse(saved)).tasks;
    } catch (error) {
      // A truncated or hand-edited store is moved aside like settings.json so it neither blocks
      // the scheduler nor gets overwritten by the next save; whatever a repair could still
      // recover stays on disk. A store that cannot be moved keeps failing loudly.
      try { renameSync(this.file, `${this.file}.corrupt`); } catch { throw error; }
      console.warn("[scheduled-tasks] unreadable store moved to scheduled-tasks.json.corrupt:", error);
      return this.records = [];
    }
    const recovered = tasks.map((task) => {
      if (!task.runs.some(({ outcome }) => outcome === "running")) return task;
      const runs = task.runs.map((run): ScheduledRun => {
        if (run.outcome !== "running") return run;
        const outcome = run.taskId ? this.deps.taskOutcome(run.taskId) : undefined;
        return { ...run, outcome: outcome ?? "interrupted" };
      });
      return { ...task, runs };
    });
    if (recovered.some((task, index) => task !== tasks[index])) this.write(recovered);
    else this.records = recovered;
    return recovered;
  }

  private write(tasks: StoredSchedule[]): void {
    const temporary = this.file + ".tmp";
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, tasks }), { mode: 0o600 });
      renameSync(temporary, this.file);
    } catch (error) {
      try { rmSync(temporary, { force: true }); } catch { /* keep the original write error */ }
      throw error;
    }
    this.records = tasks;
    this.revision++;
  }
}
