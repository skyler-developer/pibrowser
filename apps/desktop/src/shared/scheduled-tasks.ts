import type { TaskOutcome } from "./ipc";

export const SCHEDULE_NAME_LIMIT = 50;
export const SCHEDULE_PROMPT_LIMIT = 5000;
export const SCHEDULE_WINDOW_LIMIT = 8;
export const SCHEDULE_COUNT_LIMIT = 999;
export const SCHEDULE_WINDOW_MINUTES = 60;

export type ScheduleFrequency =
  | { kind: "daily" }
  | { kind: "weekly"; days: number[] }
  | { kind: "monthly"; days: (number | "last")[] };

export type ScheduleEnd = { kind: "count"; count: number } | { kind: "date"; date: string };

export interface ScheduleWindow {
  start: string;
  end: string;
}

export interface ScheduleDraft {
  name: string;
  prompt: string;
  frequency: ScheduleFrequency;
  windows: ScheduleWindow[];
  end: ScheduleEnd;
}

export interface ScheduledRun {
  startedAt: number;
  scheduledAt: number | null;
  outcome: TaskOutcome | "running" | "interrupted";
  taskId?: string;
  /** Why the run failed to start, when the shell reported a reason. */
  error?: string;
}

export interface ScheduledTask extends ScheduleDraft {
  id: string;
  createdAt: number;
  status: "active" | "paused" | "ended";
  runCount: number;
  queued: boolean;
  nextAt: number | null;
  runs: ScheduledRun[];
}

export interface ScheduledTasksApi {
  open(): Promise<string>;
  list(): Promise<ScheduledTask[]>;
  save(id: string | null, draft: ScheduleDraft): Promise<void>;
  setPaused(id: string, paused: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  runNow(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  onChanged(listener: () => void): () => void;
}

export function localScheduleDate(date: Date): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

function minuteOfDay(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return (hour ?? NaN) * 60 + (minute ?? NaN);
}

export function scheduleWindowDuration({ start, end }: ScheduleWindow): number {
  return (minuteOfDay(end) - minuteOfDay(start) + 1440) % 1440;
}

export function validScheduleWindows(windows: readonly ScheduleWindow[]): boolean {
  if (!windows.length || windows.length > SCHEDULE_WINDOW_LIMIT) return false;
  const starts = new Set<string>();
  for (const slot of windows) {
    if (![slot.start, slot.end].every((time) => /^(?:[01][0-9]|2[0-3]):[0-5][05]$/.test(time))) return false;
    const minutes = scheduleWindowDuration(slot);
    if (minutes < 5 || minutes > SCHEDULE_WINDOW_MINUTES || starts.has(slot.start)) return false;
    starts.add(slot.start);
  }
  return true;
}
