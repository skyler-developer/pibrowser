// Focused tests for TaskStore conversation actions (ExecPlan 2026-12-06): starring flags every turn
// of one conversation, delete refuses a running conversation and removes records plus the recorded
// session file, and forkCopy replays a prefix of turns onto the forked session file. Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { TaskStore } = await import("../apps/desktop/src/main/task-store.ts");

async function seedConversation(store, { turns, sessionFile, running = false }) {
  let oldestId;
  for (const [index, text] of turns.entries()) {
    // Task ids carry a millisecond timestamp; begins in the same millisecond would collide.
    if (index > 0) await delay(2);
    const task = store.begin({ text, mode: "chat" });
    oldestId ??= task.id;
    store.append(task.id, { kind: "message", text: `回答${index + 1}` });
    if (sessionFile) store.attachSession(task.id, sessionFile);
    if (!running || index < turns.length - 1) store.finish(task.id, "done");
  }
  return oldestId;
}

test("setStarred flags every turn of one conversation and listConversations surfaces it", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const id = await seedConversation(store, { turns: ["一", "二"], sessionFile });
    const plain = store.begin({ text: "独立任务", mode: "chat" });
    store.finish(plain.id, "done");

    store.setStarred(id, true);
    assert.ok(store.listConversations().find((c) => c.id === id)?.starred, "the conversation is starred");
    assert.ok(!store.listConversations().find((c) => c.id === plain.id)?.starred, "other conversations are untouched");

    store.setStarred(id, false);
    assert.ok(!store.listConversations().find((c) => c.id === id)?.starred, "un-starring clears the flag");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("renameConversation titles every turn, is inherited by later turns and kept by forks", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const id = await seedConversation(store, { turns: ["一", "二"], sessionFile });
    const plain = store.begin({ text: "独立任务", mode: "chat" });
    store.finish(plain.id, "done");

    await delay(2);
    assert.equal(store.renameConversation(id, "  周报  "), "周报", "the title is trimmed and returned");
    const listed = store.listConversations();
    assert.equal(listed[0].id, id, "a real rename moves the conversation to the top, as in Tabbit");
    assert.equal(listed.find((c) => c.id === id)?.title, "周报", "the conversation lists under the new title");
    assert.equal(listed.find((c) => c.id === plain.id)?.title, "独立任务", "other conversations keep their prompt title");
    assert.deepEqual(store.readConversation(id).turns.map((turn) => turn.title), ["周报", "周报"], "every turn carries the title");

    // Saving the title it already has is not a rename: a newer conversation stays above it.
    const newer = store.begin({ text: "更晚的任务", mode: "chat" });
    store.finish(newer.id, "done");
    assert.equal(store.listConversations()[0].id, newer.id, "a newer turn leads the list");
    store.renameConversation(id, "周报");
    assert.equal(store.listConversations()[0].id, newer.id, "saving the same title keeps the conversation in place");
    await delay(2);
    store.renameConversation(id, "周报复盘");
    assert.equal(store.listConversations()[0].id, id, "a changed title moves the conversation back to the top");
    store.renameConversation(id, "周报");

    // A turn that starts after the rename joins the conversation and inherits the title.
    await delay(2);
    const next = store.begin({ text: "三", mode: "chat" });
    store.attachSession(next.id, sessionFile);
    assert.equal(store.readConversation(id).turns.at(-1).title, "周报", "a later turn inherits the title");

    const forkId = store.forkCopy(sessionFile, join(userData, "sessions", "chat", "b.jsonl"));
    assert.equal(store.listConversations().find((c) => c.id === forkId)?.title, "周报", "a fork keeps the title");

    assert.throws(() => store.renameConversation(id, "   "), /会话名称/, "a blank title is refused");
    assert.equal(store.renameConversation(plain.id, "长".repeat(500)).length, 500, "a title at the limit is accepted");
    assert.throws(() => store.renameConversation(id, "长".repeat(501)), /会话名称/, "an over-long title is refused");
    assert.equal(store.renameConversation("missing", "任意"), "任意", "an unknown conversation is a no-op");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("deleteConversation refuses a running conversation and reports the session file", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const id = await seedConversation(store, { turns: ["一"], sessionFile, running: true });
    const inFlight = store.list().find((task) => !task.outcome);

    assert.throws(() => store.deleteConversation(id, new Set([inFlight.id])), /在执行/);
    // A task without an outcome that nothing is executing is a crash leftover: deleting is the way out.
    const leftover = store.deleteConversation(id, new Set());
    assert.deepEqual(leftover, { sessionFile });
    assert.equal(store.listConversations().length, 0, "the conversation's records are gone");
    assert.equal(store.deleteConversation(id, new Set()), null, "deleting again finds nothing");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("forkCopy replays the prefix turns onto the forked session file", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const forkedFile = join(userData, "sessions", "chat", "b.jsonl");
    await seedConversation(store, { turns: ["一", "二", "三"], sessionFile });

    const whole = store.forkCopy(sessionFile, forkedFile);
    assert.ok(whole);
    assert.equal(store.readConversation(whole)?.turns.length, 3, "a whole fork copies every turn");
    assert.equal(store.readConversation(whole)?.sessionFile, forkedFile);
    assert.equal(store.listConversations().length, 2, "source and fork are separate conversations");

    const partialId = store.forkCopy(sessionFile, `${forkedFile}.2`, 2);
    assert.notEqual(partialId, null);
    const partial = store.readConversation(partialId);
    assert.equal(partial.turns.length, 2, "a turn-limited fork copies the prefix only");
    assert.deepEqual(partial.turns.map((turn) => turn.text), ["一", "二"]);
    assert.equal(partial.sessionFile, `${forkedFile}.2`);
    assert.ok(existsSync(join(userData, "tasks", partialId, "task.jsonl")), "events are copied along");
    // Two forks within the same millisecond must not overwrite each other: ids carry a random UUID.
    const firstFork = store.forkCopy(sessionFile, `${forkedFile}.3`);
    const secondFork = store.forkCopy(sessionFile, `${forkedFile}.4`);
    assert.notEqual(firstFork, secondFork);
    assert.equal(store.readConversation(firstFork)?.turns.length, 3);
    assert.equal(store.readConversation(secondFork)?.turns.length, 3);
    const sourceConversation = store.listConversations().find((c) => c.sessionFile === sessionFile);
    assert.equal(store.conversationBySession(sessionFile).id, sourceConversation.id, "the source conversation keeps its identity");
    assert.equal(store.conversationBySession(sessionFile).turnCount, 3, "the retained turn count feeds the fork alignment check");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("conversationSessionFile finds the session of any retained turn", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const id = await seedConversation(store, { turns: ["一", "二"], sessionFile });
    const tasks = store.readConversation(id).turns;
    assert.equal(store.conversationSessionFile(tasks[tasks.length - 1].id), sessionFile, "the newest turn also resolves the conversation");
    assert.equal(store.conversationSessionFile("missing"), null);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("a corrupt task.json is quarantined instead of breaking history, finish and prune", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const good = store.begin({ text: "正常任务", mode: "local" });
    store.finish(good.id, "done");
    const foreign = join(userData, "tasks", "broken-task");
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, "task.json"), "{");

    assert.deepEqual(store.listConversations().map((item) => item.id), [good.id], "a corrupt record is skipped; the other tasks still list");
    assert.ok(existsSync(join(foreign, "task.json.corrupt")), "the corrupt file is moved aside, not deleted");
    assert.equal(existsSync(join(foreign, "task.json")), false);

    const next = store.begin({ text: "下一轮", mode: "local" });
    store.finish(next.id, "done");
    assert.equal(store.listConversations().length, 2, "finish and its prune run with the corrupt record present");

    const damaged = store.begin({ text: "本轮损坏", mode: "local" });
    writeFileSync(join(userData, "tasks", damaged.id, "task.json"), "not json");
    assert.doesNotThrow(() => store.finish(damaged.id, "failed"), "finishing a task whose own record is corrupt does not throw");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("a tampered task.json id is quarantined and never reaches a filesystem path", () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const good = store.begin({ text: "正常任务", mode: "local" });
    store.finish(good.id, "done");
    // A record whose id escapes the tasks directory: pruning or deleting the conversation would
    // otherwise rmSync outside userData.
    const evil = join(userData, "tasks", "evil-task");
    mkdirSync(evil, { recursive: true });
    writeFileSync(join(evil, "task.json"), JSON.stringify({ id: "../..", startedAt: "2026-01-01T00-00-00-000Z", text: "恶意", mode: "chat" }));

    assert.deepEqual(store.listConversations().map((item) => item.id), [good.id], "the foreign-shaped record is skipped");
    assert.ok(existsSync(join(evil, "task.json.corrupt")), "the record is quarantined like a parse failure");
    assert.equal(existsSync(join(evil, "task.json")), false);

    // finish() prunes with the tampered record present; nothing outside userData is touched.
    const next = store.begin({ text: "下一轮", mode: "local" });
    store.finish(next.id, "done");
    assert.ok(existsSync(join(userData, "tasks", good.id, "task.json")), "the good record survives prune");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("task.json writes go through a temp file, and an unreadable record is skipped, not quarantined", () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const task = store.begin({ text: "原子写", mode: "local" });
    store.attachSession(task.id, "session-atomic.jsonl");
    store.finish(task.id, "done");
    store.renameConversation(task.id, "新名字");
    assert.deepEqual(readdirSync(join(userData, "tasks", task.id)).sort(), ["task.json"], "no temp file is left behind");
    assert.equal(JSON.parse(readFileSync(join(userData, "tasks", task.id, "task.json"), "utf8")).title, "新名字");

    // An I/O error says nothing about the record: a directory where task.json belongs is skipped
    // for this read and stays where it is (a parse failure, by contrast, is quarantined above).
    const unreadable = join(userData, "tasks", "unreadable-task");
    mkdirSync(join(unreadable, "task.json"), { recursive: true });
    assert.deepEqual(store.listConversations().map((item) => item.id), [task.id]);
    assert.equal(existsSync(join(unreadable, "task.json.corrupt")), false, "an unreadable path is not renamed away");
    assert.equal(existsSync(join(unreadable, "task.json")), true);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("a CLI task name always becomes one directory directly under cli-tasks", () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-cli-dirs-"));
  try {
    const store = new TaskStore(userData);
    const root = join(userData, "cli-tasks");
    for (const name of ["..", ".", "...", "../escape", "Read example", "a/b", "任务"]) {
      const directory = store.cliReceiptDirectory(name);
      assert.equal(join(directory, ".."), root, `${name} resolves to a direct child of cli-tasks`);
      assert.match(directory.slice(root.length + 1), /^[A-Za-z0-9_][\w.-]*$/, `${name} is one safe path segment`);
    }
    assert.equal(store.cliReceiptDirectory("research"), join(root, "research"), "an already safe name is kept as is");
    const rewritten = store.cliReceiptDirectory("Read example").slice(root.length + 1);
    assert.match(rewritten, /^Read-example-[0-9a-f]{8}$/, "a rewritten name gains a digest of the original");
    assert.notEqual(store.cliReceiptDirectory("a b"), store.cliReceiptDirectory("a/b"), "distinct names that sanitise alike get distinct directories");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("a truncated task.jsonl line skips without losing the conversation's earlier events", () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const task = store.begin({ text: "多事件任务", mode: "local" });
    store.append(task.id, { kind: "message", text: "第一条" });
    store.append(task.id, { kind: "message", text: "第二条" });
    // Simulate a crash mid-append: a final line without its closing JSON.
    appendFileSync(join(userData, "tasks", task.id, "task.jsonl"), '{"kind":"message","text":"截断');
    store.finish(task.id, "done");

    const detail = store.readConversation(task.id);
    assert.ok(detail, "the conversation still reads");
    assert.equal(detail.turns.length, 1);
    const events = detail.turns[0].events;
    assert.equal(events.length, 2, "the truncated last line is skipped; earlier events survive");
    assert.equal(events[1].text, "第二条");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
