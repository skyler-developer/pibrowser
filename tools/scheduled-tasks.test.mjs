import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as settle } from "node:timers/promises";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { ScheduledTasks } = await import("../apps/desktop/src/main/scheduled-tasks.ts");
process.env.TZ = "America/New_York";

const schedule = {
  name: "Review the local report",
  prompt: "Summarize today's local report",
  frequency: { kind: "daily" },
  windows: [{ start: "10:00", end: "10:30" }],
  end: { kind: "count", count: 2 },
};
const time = (local) => new Date(local).getTime();

function fixture(t, at = "2027-01-04T09:00") {
  const dir = mkdtempSync(join(tmpdir(), "pib-scheduler-"));
  const file = join(dir, "scheduled-tasks.json");
  let now = time(at);
  const started = [];
  const cancelled = [];
  const deps = {
    now: () => now,
    runner: () => async ({ name }) => { started.push(name); return "run-" + started.length; },
    cancel: (taskId) => cancelled.push(taskId),
    taskOutcome: () => undefined,
    changed: () => {},
  };
  const instances = [];
  const open = (overrides = {}) => {
    const tasks = new ScheduledTasks(dir, { ...deps, ...overrides });
    instances.push(tasks);
    return tasks;
  };
  t.after(() => {
    for (const tasks of instances) tasks.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  return { open, file, clock: (local) => { now = time(local); }, started, cancelled };
}

test("coincident schedules run serially, including a run queued before its window closed", async (t) => {
  const { open, clock, started } = fixture(t);
  const tasks = open();
  tasks.start();
  tasks.save(null, schedule);
  tasks.save(null, { ...schedule, name: "Later in queue", end: { kind: "count", count: 1 } });
  clock("2027-01-04T10:00");
  tasks.wake();
  await settle();
  assert.deepEqual(started, [schedule.name]);
  assert.equal(tasks.list()[1].queued, true);

  clock("2027-01-04T10:40");
  tasks.finish("run-1", "done");
  await settle();
  assert.deepEqual(started, [schedule.name, "Later in queue"]);
  tasks.finish("run-2", "needs-review");
  tasks.wake();
  const [first, second] = tasks.list();
  assert.equal(first.runCount, 1);
  assert.equal(first.nextAt, time("2027-01-05T10:00"));
  assert.equal(second.status, "ended");
  assert.equal(second.runs[0].outcome, "needs-review");
  assert.equal(second.runs[0].scheduledAt, time("2027-01-04T10:00"));
});

test("pause withdraws queued runs; manual runs leave the next schedule and count intact", async (t) => {
  const { open, clock, started } = fixture(t);
  const tasks = open();
  tasks.start();
  tasks.save(null, schedule);
  tasks.save(null, { ...schedule, name: "Other" });
  clock("2027-01-04T10:02");
  tasks.wake();
  await settle();
  const id = tasks.list()[1].id;
  assert.throws(() => tasks.runNow(id), /Another scheduled task/);
  tasks.setPaused(id, true);
  tasks.finish("run-1", "done");
  assert.deepEqual(started, [schedule.name]);
  assert.equal(tasks.list()[1].queued, false);
  tasks.runNow(id);
  await settle();
  tasks.finish("run-2", "done");
  assert.equal(tasks.list()[1].runCount, 0);
  assert.equal(tasks.list()[1].runs[0].scheduledAt, null);
  tasks.setPaused(id, false);
  assert.equal(tasks.list()[1].nextAt, time("2027-01-05T10:00"));
});

test("several windows of one running schedule queue in order up to its run limit", async (t) => {
  const { open, clock, started } = fixture(t);
  const tasks = open();
  tasks.start();
  tasks.save(null, {
    ...schedule,
    end: { kind: "count", count: 3 },
    windows: ["10:00", "10:10", "10:20", "10:30"].map((start) => ({ start, end: start.slice(0, -1) + "5" })),
  });
  for (const at of ["10:00", "10:10", "10:20", "10:21", "10:30"]) {
    clock("2027-01-04T" + at);
    tasks.wake();
    await settle();
    assert.deepEqual(started, [schedule.name]);
  }

  clock("2027-01-04T10:40");
  for (const run of [1, 2, 3]) {
    tasks.finish("run-" + run, "done");
    await settle();
  }
  const [task] = tasks.list();
  assert.equal(started.length, 3);
  assert.equal(task.status, "ended");
  assert.equal(task.queued, false);
  assert.deepEqual(task.runs.map(({ scheduledAt }) => scheduledAt), [
    time("2027-01-04T10:20"), time("2027-01-04T10:10"), time("2027-01-04T10:00"),
  ]);
});

test("restart recovers a durably completed turn and never repeats a reserved occurrence", async (t) => {
  const { open, clock, started } = fixture(t);
  const tasks = open();
  tasks.start();
  tasks.save(null, schedule);
  clock("2027-01-04T10:01");
  tasks.wake();
  await settle();
  tasks.dispose();
  const restarted = open({ taskOutcome: () => "done" });
  restarted.start();
  assert.equal(restarted.list()[0].runs[0].outcome, "done");
  assert.equal(restarted.list()[0].runCount, 1);
  assert.deepEqual(started, [schedule.name]);
  restarted.dispose();
});

test("restart inside a window runs the occurrence; restart after the window skips it", async (t) => {
  const { open, clock, started } = fixture(t);
  open().save(null, schedule);
  clock("2027-01-04T10:30");
  const late = open();
  late.start();
  assert.equal(late.list()[0].nextAt, time("2027-01-05T10:00"));
  late.dispose();
  clock("2027-01-05T10:29");
  const beforeClose = open();
  beforeClose.start();
  await settle();
  assert.deepEqual(started, [schedule.name]);
  beforeClose.dispose();
  const interrupted = open();
  interrupted.start();
  assert.equal(interrupted.list()[0].runs[0].outcome, "interrupted");
  assert.deepEqual(started, [schedule.name]);
});

test("monthly last day, separate windows, and an inclusive end date follow local time", async (t) => {
  const { open, clock } = fixture(t, "2027-02-01T09:00");
  const tasks = open();
  tasks.start();
  tasks.save(null, {
    ...schedule, frequency: { kind: "monthly", days: ["last"] },
    windows: [...schedule.windows, { start: "17:00", end: "17:15" }],
    end: { kind: "date", date: "2027-02-28" },
  });
  assert.equal(tasks.list()[0].nextAt, time("2027-02-28T10:00"));
  clock("2027-02-28T10:00");
  tasks.wake();
  await settle();
  tasks.finish("run-1", "done");
  assert.equal(tasks.list()[0].nextAt, time("2027-02-28T17:00"));
  clock("2027-03-01T00:00");
  tasks.wake();
  assert.equal(tasks.list()[0].status, "ended");
  assert.equal(tasks.list()[0].nextAt, null);
  const task = tasks.list()[0];
  tasks.save(task.id, { ...task, name: "Updated after expiry" });
  assert.equal(tasks.list()[0].name, "Updated after expiry");
  assert.equal(tasks.list()[0].status, "ended");
});

test("the final allowed window can resume across midnight and expires at its end", async (t) => {
  const { open, clock, started } = fixture(t);
  open().save(null, {
    ...schedule, windows: [{ start: "23:50", end: "00:15" }], end: { kind: "date", date: "2027-01-04" },
  });
  clock("2027-01-05T00:10");
  const tasks = open();
  tasks.start();
  await settle();
  assert.deepEqual(started, [schedule.name]);
  tasks.finish("run-1", "done");
  assert.equal(tasks.list()[0].status, "ended");
  assert.equal(tasks.list()[0].runs[0].scheduledAt, time("2027-01-04T23:50"));
});

test("a stop requested while the task is starting is delivered once its id is known", async (t) => {
  const { open, cancelled } = fixture(t);
  const launch = Promise.withResolvers();
  const tasks = open({ runner: () => () => launch.promise });
  tasks.start();
  tasks.save(null, schedule);
  const id = tasks.list()[0].id;
  tasks.runNow(id);
  tasks.stop(id);
  launch.resolve("task-id");
  await settle();
  assert.deepEqual(cancelled, ["task-id"]);
  tasks.finish("task-id", "cancelled");
  assert.equal(tasks.list()[0].runs[0].outcome, "cancelled");
});

test("stopping a running schedule drops the windows that queued behind it", async (t) => {
  const { open, clock, started, cancelled } = fixture(t);
  const tasks = open();
  tasks.start();
  tasks.save(null, {
    ...schedule,
    end: { kind: "count", count: 3 },
    windows: ["10:00", "10:10", "10:20"].map((start) => ({ start, end: start.slice(0, -1) + "5" })),
  });
  for (const at of ["10:00", "10:10", "10:20", "10:21"]) {
    clock("2027-01-04T" + at);
    tasks.wake();
    await settle();
    assert.deepEqual(started, [schedule.name]);
  }
  const [queued] = tasks.list();
  assert.equal(queued.queued, true, "the 10:20 window is waiting behind the 10:00 run");
  tasks.stop(queued.id);
  assert.deepEqual(cancelled, ["run-1"]);
  // Settling the cancelled run inside the 10:20 window must not start the window it waited in.
  tasks.finish("run-1", "cancelled");
  await settle();
  assert.deepEqual(started, [schedule.name], "no queued window starts after the stop");
  const [stopped] = tasks.list();
  assert.equal(stopped.queued, false);
  assert.equal(stopped.status, "active");
  assert.equal(stopped.nextAt, time("2027-01-05T10:00"), "the schedule resumes at its next future window");
});

test("invalid input never replaces saved tasks; an unreadable store is moved aside", (t) => {
  const { open, file } = fixture(t);
  const tasks = open();
  tasks.save(null, schedule);
  const id = tasks.list()[0].id;
  const original = readFileSync(file, "utf8");
  for (const draft of [
    { ...schedule, name: "  " },
    { ...schedule, frequency: { kind: "weekly", days: [1, 1] } },
    { ...schedule, windows: [...schedule.windows, ...schedule.windows] },
    { ...schedule, windows: [{ start: "10:00", end: "11:05" }] },
    { ...schedule, end: { kind: "date", date: "2027-02-31" } },
  ]) assert.throws(() => tasks.save(id, draft), /Invalid schedule/);
  assert.equal(readFileSync(file, "utf8"), original);
  writeFileSync(file, "invalid JSON");
  const recovered = open();
  assert.deepEqual(recovered.list(), []);
  assert.equal(readFileSync(file + ".corrupt", "utf8"), "invalid JSON", "the unreadable store is preserved, not overwritten");
  recovered.save(null, schedule);
  assert.equal(recovered.list().length, 1);
  const edited = JSON.stringify({ version: 1, tasks: [{ id: "not-a-uuid" }] });
  writeFileSync(file, edited);
  const reset = open();
  assert.deepEqual(reset.list(), []);
  assert.equal(readFileSync(file + ".corrupt", "utf8"), edited, "a store failing the schema is moved aside too");
});

test("a run that cannot start keeps the shell's failure message on its record", async (t) => {
  const { open } = fixture(t);
  const tasks = open({ runner: () => async () => { throw new Error("agent process unavailable"); } });
  tasks.start();
  tasks.save(null, schedule);
  tasks.runNow(tasks.list()[0].id);
  await settle();
  const [task] = tasks.list();
  assert.equal(task.runs[0].outcome, "failed");
  assert.equal(task.runs[0].error, "agent process unavailable");
  assert.equal(task.runCount, 0);
  assert.equal(open().list()[0].runs[0].error, "agent process unavailable");
});
