// TaskStore tests for conversation identity, retention, disk validation and forked history.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { mkdtempSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { register, syncBuiltinESMExports } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { TaskStore } = await import("../apps/desktop/src/main/task-store.ts");

async function seedConversation(store, { turns, sessionFile, running = false }) {
  let oldestId;
  for (const [index, text] of turns.entries()) {
    const task = store.begin({ text, mode: "chat" });
    oldestId ??= task.id;
    store.append(task.id, { kind: "message", text: `回答${index + 1}` });
    if (sessionFile) store.attachSession(task.id, sessionFile);
    if (!running || index < turns.length - 1) store.finish(task.id, "done");
  }
  return oldestId;
}

function setStart(store, id, startedAt) {
  const file = join(store.receiptDirectory(id), "task.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), startedAt }));
}

function seedFinishedTasks(userData, count, startedAt) {
  // Seed at disk boundaries to reach the cap in one pruning pass.
  for (let i = 0; i < count; i++) {
    const id = "finished-" + i;
    const dir = join(userData, "tasks", id);
    mkdirSync(dir);
    writeFileSync(join(dir, "task.json"), JSON.stringify({
      id, conversationId: id, sequence: 0, text: "finished", mode: "local",
      startedAt, endedAt: startedAt, outcome: "done",
    }));
  }
}

test("mobile receipts follow the sender and older receipts still follow the creator", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-mobile-receipts-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const creator = randomUUID();
  const sender = randomUUID();
  const requestHash = "a".repeat(64);
  const store = new TaskStore(userData);
  const first = store.begin({ text: "First turn", mode: "chat", companion: { deviceId: creator, taskId: "mobile-first", requestHash } });
  const oldTaskPath = join(store.receiptDirectory(first.id), "task.json");
  const oldTask = JSON.parse(readFileSync(oldTaskPath, "utf8"));
  delete oldTask.companionRequestDeviceId;
  writeFileSync(oldTaskPath, JSON.stringify(oldTask));
  const next = store.begin({ text: "Follow-up", mode: "chat", companion: { deviceId: sender, conversationId: first.conversationId, taskId: "mobile-next", requestHash } });

  const restarted = new TaskStore(userData);
  assert.equal(restarted.companionRecord(first.conversationId, creator)?.id, first.conversationId);
  assert.equal(restarted.companionRecord(first.conversationId, sender), null);
  assert.deepEqual(restarted.companionReceipt(first.id, creator), { conversationId: first.conversationId, hash: requestHash });
  assert.deepEqual(restarted.companionReceipt(next.id, sender), { conversationId: first.conversationId, hash: requestHash });
  assert.equal(restarted.companionReceipt(next.id, creator), null);
});

test("a regular chat containing a temporary turn keeps that context on the desktop", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-mobile-temporary-turn-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const store = new TaskStore(userData);
  const sessions = join(userData, "agent", "sessions", "chat");
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, "shared.jsonl");
  writeFileSync(file, "fixture session");
  const ordinary = store.begin({ text: "Regular turn", mode: "chat" });
  store.attachSession(ordinary.id, file);
  assert.equal(store.canContinueFromMobile(store.companionHistoryRecord(ordinary.conversationId)), true);

  const temporary = store.begin({ text: "Temporary turn", mode: "chat", temporary: true });
  store.attachSession(temporary.id, file);
  for (const record of [store.companionHistoryRecord(ordinary.conversationId), store.listConversations(false)[0]]) {
    assert.equal(store.canContinueFromMobile(record), false);
  }
  assert.deepEqual(store.companionTurns(ordinary.conversationId, 10).map(({ id }) => id), [ordinary.id]);
  rmSync(store.receiptDirectory(temporary.id), { recursive: true });
  assert.equal(store.canContinueFromMobile(store.companionHistoryRecord(ordinary.conversationId)), false);
});

test("setStarred updates only the conversation record", async () => {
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
    assert.ok(store.readConversation(id).turns.every((turn) => !Object.hasOwn(turn, "starred")));

    store.setStarred(id, false);
    assert.ok(!store.listConversations().find((c) => c.id === id)?.starred, "un-starring clears the flag");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("renameConversation updates a single record and forks keep its title", async () => {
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
    assert.equal(store.readConversation(id).title, "周报");
    assert.ok(store.readConversation(id).turns.every((turn) => !Object.hasOwn(turn, "title")));

    // Saving the title it already has is not a rename: a newer conversation stays above it.
    await delay(2);
    const newer = store.begin({ text: "更晚的任务", mode: "chat" });
    store.finish(newer.id, "done");
    assert.equal(store.listConversations()[0].id, newer.id, "a newer turn leads the list");
    store.renameConversation(id, "周报");
    assert.equal(store.listConversations()[0].id, newer.id, "saving the same title keeps the conversation in place");
    await delay(2);
    store.renameConversation(id, "周报复盘");
    assert.equal(store.listConversations()[0].id, id, "a changed title moves the conversation back to the top");
    store.renameConversation(id, "周报");

    // A later turn joins the same conversation record.
    await delay(2);
    const next = store.begin({ text: "三", mode: "chat" });
    store.attachSession(next.id, sessionFile);
    assert.equal(store.readConversation(id).title, "周报");
    assert.equal(store.readConversation(id).turns.at(-1).id, next.id);
    store.setStarred(id, true);

    const forkId = store.forkCopy(sessionFile, join(userData, "sessions", "chat", "b.jsonl"));
    assert.equal(store.listConversations().find((c) => c.id === forkId)?.title, "周报", "a fork keeps the title");
    assert.equal(store.listConversations().find((c) => c.id === forkId)?.starred, false, "a fork starts unpinned");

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
    const running = new Set();
    const store = new TaskStore(userData, () => running);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const id = await seedConversation(store, { turns: ["一"], sessionFile, running: true });
    running.add(id);

    assert.throws(() => store.deleteConversation(id), /在执行/);
    // A task without an outcome that nothing is executing is a crash leftover: deleting is the way out.
    const leftover = new TaskStore(userData).deleteConversation(id);
    assert.deepEqual(leftover, { sessionFile });
    assert.equal(store.listConversations().length, 0, "the conversation's records are gone");
    assert.equal(store.deleteConversation(id), null, "deleting again finds nothing");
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
    const sourceId = await seedConversation(store, { turns: ["一", "二", "三"], sessionFile });
    const sourceTurns = store.readConversation(sourceId).turns;

    const whole = store.forkCopy(sessionFile, forkedFile);
    assert.ok(whole);
    assert.equal(store.readConversation(whole)?.turns.length, 3, "a whole fork copies every turn");
    assert.equal(store.readConversation(whole)?.sessionFile, forkedFile);
    assert.equal(store.listConversations().length, 2, "source and fork are separate conversations");

    const partialId = store.forkCopy(sessionFile, `${forkedFile}.2`, { taskId: sourceTurns[1].id });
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
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("forks preserve numeric order, session boundaries and original times across restart", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-task-order-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const store = new TaskStore(userData);
  const sessionFile = "source.jsonl";
  const forkedFile = "branch.jsonl";
  const turnTexts = Array.from({ length: 12 }, (_, i) => String(i + 1));
  const id = await seedConversation(store, { turns: turnTexts, sessionFile });
  const [, second] = store.readConversation(id).turns;
  store.attachSession(second.id, sessionFile, "pi-first-reply");
  store.append(second.id, { kind: "session", sessionFile, mode: "chat", sessionStartId: "pi-first-reply" });
  const forkId = store.forkCopy(sessionFile, forkedFile);
  const restored = new TaskStore(userData);
  assert.equal(restored.conversationBySession(forkedFile).id, forkId);
  const detail = restored.readConversation(forkId);
  assert.deepEqual(detail.turns.map((task) => task.text), turnTexts);
  assert.deepEqual(detail.turns.map((task) => task.startedAt), store.readConversation(id).turns.map((task) => task.startedAt));
  assert.equal(detail.turns[1].sessionStartId, "pi-first-reply");
  assert.equal(detail.turns[1].events.find((event) => event.kind === "session").sessionFile, forkedFile);
  const continued = restored.begin({ text: "13", mode: "local" });
  restored.attachSession(continued.id, forkedFile, "pi-twelfth-reply");
  restored.finish(continued.id, "done", { sessionEndId: "pi-thirteenth-reply" });
  assert.equal(restored.readConversation(forkId).turns.at(-1).sessionEndId, "pi-thirteenth-reply");
});

test("a fork before the oldest visible task can resume pi context with zero copied turns", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-empty-branch-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const store = new TaskStore(userData);
  const original = store.begin({ text: "原会话", mode: "local", projectId: "project-a", projectName: "A", projectPath: "/projects/a" });
  store.attachSession(original.id, "source.jsonl", "pi-pruned-reply");
  store.finish(original.id, "done", { sessionEndId: "pi-current-reply" });
  assert.throws(() => store.forkCopy("source.jsonl", "bad-branch.jsonl", { taskId: "missing" }), /已不可用/);
  assert.equal(store.conversationBySession("bad-branch.jsonl"), null);
  const forkId = store.forkCopy("source.jsonl", "branch.jsonl", { taskId: original.id, before: true });
  assert.deepEqual(store.readConversation(forkId), {
    id: forkId, title: "原会话", mode: "local", project: { id: "project-a", name: "A", path: "/projects/a" },
    sessionFile: "branch.jsonl", turns: [],
  });
  const listed = store.listConversations().find((item) => item.id === forkId);
  assert.equal(listed?.turnCount, 0, "the context-only branch is listed instead of staying invisible");
  assert.equal(listed?.title, "原会话");
  assert.equal(listed?.mode, "local");
  assert.equal(listed?.sessionFile, "branch.jsonl");
  assert.equal(listed?.projectId, "project-a");
  const next = store.begin({ text: "重试", mode: "local", projectId: "project-a", projectName: "A", projectPath: "/projects/a" });
  store.attachSession(next.id, "branch.jsonl", "pi-pruned-reply");
  assert.equal(store.readConversation(forkId).turns[0].id, next.id);
  assert.equal(store.listConversations().find((item) => item.id === forkId)?.turnCount, 1, "the branch lists its first turn once saved");
  assert.equal(store.listConversations().filter((item) => item.id === forkId).length, 1, "the branch is not listed twice");
  assert.deepEqual(store.deleteConversation(forkId), { sessionFile: "branch.jsonl" });
  assert.equal(store.readConversation(forkId), null);
});

test("a conversation whose turns all aged out of retention stays out of the history list", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-aged-out-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const store = new TaskStore(userData);
  const task = store.begin({ text: "旧会话", mode: "local" });
  store.attachSession(task.id, "aged.jsonl");
  store.finish(task.id, "done");
  // Retention removes a task directory; a conversation record with a session file survives it.
  rmSync(store.receiptDirectory(task.id), { recursive: true, force: true });
  assert.equal(store.listConversations().length, 0, "an unmarked record with no turns is not listed");
});

for (const name of ["attachment-1.png", "task.jsonl"]) {
  test("an unreadable " + name + " rolls back staged turns and leaves the source readable", async (t) => {
    const userData = mkdtempSync(join(tmpdir(), "pibrowser-fork-rollback-"));
    t.after(() => rmSync(userData, { recursive: true, force: true }));
    const store = new TaskStore(userData);
    const sessionFile = "source.jsonl";
    const sourceId = await seedConversation(store, { turns: ["一", "二"], sessionFile });
    const second = store.readConversation(sourceId).turns[1];
    const dir = store.receiptDirectory(second.id);
    if (name === "attachment-1.png") {
      const record = join(dir, "task.json");
      const meta = JSON.parse(readFileSync(record, "utf8"));
      writeFileSync(record, JSON.stringify({ ...meta, attachments: [{ file: name, name: "image.png", mimeType: "image/png" }] }));
    } else rmSync(join(dir, name));
    // Reading/copying a directory as a transcript or image is an I/O error, even as root.
    mkdirSync(join(dir, name));
    const existing = readdirSync(join(userData, "tasks"));
    assert.throws(() => store.forkCopy(sessionFile, "branch.jsonl"));
    assert.deepEqual(readdirSync(join(userData, "tasks")), existing);
    assert.equal(store.conversationBySession("branch.jsonl"), null);
    assert.deepEqual(store.readConversation(sourceId).turns.map((task) => task.text), ["一", "二"]);
  });
}

test("forked tasks retain explicit references and whether the implicit source was detached", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-task-references-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const store = new TaskStore(userData);
  const references = [{ type: "selection", tabId: "tab:2", title: "Explicit page", url: "https://example.test/", text: "Quoted words" }];
  const task = store.begin({ text: "总结选区", mode: "local", sourceDetached: true, references });
  store.attachSession(task.id, "source.jsonl", null);
  store.finish(task.id, "done", { sessionEndId: "finished-entry" });
  const clone = store.forkCopy("source.jsonl", "branch.jsonl", { taskId: task.id });
  const reloaded = new TaskStore(userData);
  const turn = reloaded.readConversation(clone).turns[0];
  assert.deepEqual(turn.references, references);
  assert.equal(turn.sourceDetached, true);
  assert.equal(turn.sourceUrl, undefined);
  assert.equal(reloaded.listConversations().find((item) => item.id === clone).sourceUrls, undefined);
});

test("retention protects live tasks and keeps a conversation id, title and pin after the first turn is pruned", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-task-retention-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const running = new Set();
  const store = new TaskStore(userData, () => running);
  const active = store.begin({ text: "运行中", mode: "local" });
  running.add(active.id);
  const original = store.begin({ text: "原名", mode: "chat" });
  const sessionFile = "keep-identity.jsonl";
  store.attachSession(original.id, sessionFile, null);
  store.finish(original.id, "done", { sessionEndId: "old-leaf" });
  store.renameConversation(original.id, "新名字");
  store.setStarred(original.id, true);
  const next = store.begin({ text: "第二轮", mode: "local" });
  store.attachSession(next.id, sessionFile, "old-leaf");
  store.finish(next.id, "done", { sessionEndId: "new-leaf" });

  setStart(store, active.id, "2025-11-01T00:00:00.000Z");
  setStart(store, original.id, "2025-11-02T00:00:00.000Z");
  setStart(store, next.id, "2025-11-04T00:00:00.000Z");
  seedFinishedTasks(userData, 498, "2025-11-03T00:00:00.000Z");
  store.prune();
  assert.equal(readdirSync(join(userData, "tasks")).length, 500);
  assert.ok(existsSync(store.receiptDirectory(active.id)), "an older running task survives");
  assert.equal(existsSync(store.receiptDirectory(original.id)), false, "the oldest eligible task is removed");
  const restarted = new TaskStore(userData);
  const summary = restarted.listConversations().find((item) => item.id === original.id);
  assert.equal(summary.title, "新名字");
  assert.equal(summary.starred, true);
  assert.equal(summary.turnCount, 1);
  assert.equal(restarted.readConversation(original.id).turns[0].id, next.id);
});

test("forking enforces the retention cap and preserves live turns and the new copies", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-fork-retention-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const running = new Set();
  const store = new TaskStore(userData, () => running);
  const active = store.begin({ text: "Active in another window", mode: "local" });
  running.add(active.id);
  setStart(store, active.id, "2000-01-01T00:00:00.000Z");
  const sessionFile = "source.jsonl";
  const source = await seedConversation(store, { turns: ["一", "二"], sessionFile });
  // Straddle the new copy's clock time: a clock correction must not age a new fork out.
  const current = store.readConversation(source);
  setStart(store, current.turns[0].id, "2100-01-01T00:00:00.000Z");
  setStart(store, current.turns[1].id, "2100-01-02T00:00:00.000Z");
  seedFinishedTasks(userData, 497, "2099-01-01T00:00:00.000Z");
  const fork = store.forkCopy(sessionFile, "branch.jsonl");
  assert.equal(readdirSync(join(userData, "tasks")).length, 500);
  assert.ok(existsSync(store.receiptDirectory(active.id)));
  assert.deepEqual(store.readConversation(source).turns.map((turn) => turn.text), ["一", "二"]);
  assert.deepEqual(store.readConversation(fork).turns.map((turn) => turn.text), ["一", "二"]);
});

test("a retention I/O failure after publishing a fork leaves the fork committed", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-fork-prune-failure-"));
  const store = new TaskStore(userData);
  const sessionFile = "source.jsonl";
  const turn = store.begin({ text: "Fork source", mode: "chat" });
  store.attachSession(turn.id, sessionFile);
  store.finish(turn.id, "done");
  seedFinishedTasks(userData, 499, "2000-01-01T00:00:00.000Z");

  const originalRemove = fs.rmSync;
  const blocked = join(userData, "tasks", "finished-0");
  const removal = t.mock.method(fs, "rmSync", (file, options) => {
    if (file === blocked) throw Object.assign(new Error("Cannot remove old history"), { code: "EIO" });
    return originalRemove(file, options);
  });
  syncBuiltinESMExports();
  t.after(() => {
    removal.mock.restore();
    syncBuiltinESMExports();
    rmSync(userData, { recursive: true, force: true });
  });
  const warn = t.mock.method(console, "warn", () => {});
  const fork = store.forkCopy(sessionFile, "branch.jsonl");
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(new TaskStore(userData).readConversation(fork).turns.map((task) => task.text), ["Fork source"]);
  assert.ok(existsSync(blocked), "unremoved stale turn can be retried later");
});

test("conversation lookup takes the conversation id and task lookup takes a retained task id", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const id = await seedConversation(store, { turns: ["一", "二"], sessionFile });
    const tasks = store.readConversation(id).turns;
    assert.equal(store.conversationSessionFile(id), sessionFile);
    assert.equal(store.conversationSessionFile(tasks.at(-1).id), null, "individual turn ids cannot manage a conversation");
    assert.equal(store.taskForSession(sessionFile, tasks.at(-1).id).text, "二");
    assert.equal(store.taskForSession("other-session.jsonl", tasks.at(-1).id), null);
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

test("valid JSON with the wrong task or event shape is rejected at the disk boundary", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-task-schema-"));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const store = new TaskStore(userData);
  const good = store.begin({ text: "正常任务", mode: "local" });
  const bad = store.begin({ text: "有坏记录", mode: "local" });
  const badFile = join(userData, "tasks", bad.id, "task.json");
  const { startedAt, ...missingStartedAt } = JSON.parse(readFileSync(badFile, "utf8"));
  writeFileSync(badFile, JSON.stringify(missingStartedAt));
  const eventsFile = join(userData, "tasks", good.id, "task.jsonl");
  store.append(good.id, { kind: "message", text: "好消息" });
  for (const event of [null, { kind: "message", at: startedAt, text: 42 }, { kind: "handoff", at: startedAt }, { kind: "sources", at: startedAt, sources: [null] }]) {
    appendFileSync(eventsFile, JSON.stringify(event) + "\n");
  }
  store.append(good.id, { kind: "message", text: "另一条好消息" });
  assert.deepEqual(store.listConversations().map((item) => item.id), [good.id]);
  assert.ok(existsSync(badFile + ".corrupt"));
  assert.deepEqual(store.readConversation(good.id).turns[0].events.map((event) => event.text), ["好消息", "另一条好消息"]);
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
    assert.deepEqual(readdirSync(join(userData, "conversations")), [task.id + ".json"], "the conversation write leaves no temp file");
    assert.equal(store.readConversation(task.id).title, "新名字");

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
    const windowsCon = store.cliReceiptDirectory("CON", "win32");
    assert.match(windowsCon.slice(root.length + 1), /^_CON-[0-9a-f]{8}$/, "Windows never uses a reserved device name as the directory");
    assert.match(store.cliReceiptDirectory("con.txt", "win32").slice(root.length + 1), /^_con\.txt-[0-9a-f]{8}$/,
      "a reserved stem with an extension needs a safe prefix");
    assert.notEqual(store.cliReceiptDirectory("Research", "win32"), store.cliReceiptDirectory("research", "win32"), "Windows paths do not collide by letter case");
    assert.equal(store.cliReceiptDirectory("research", "win32"), join(root, "research"), "an ordinary Windows task keeps the path used by existing journals");
    assert.notEqual(store.cliReceiptDirectory("Research", "darwin"), store.cliReceiptDirectory("research", "darwin"), "macOS default filesystems do not collide by letter case");
    assert.equal(store.cliReceiptDirectory("research", "darwin"), join(root, "research"), "a lower-case macOS task keeps the readable path");
    assert.equal(store.cliReceiptDirectory("research", "linux"), join(root, "research"), "other platforms keep the readable safe path");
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
