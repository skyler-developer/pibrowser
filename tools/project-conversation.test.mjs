// Project-to-conversation behavior: the worker cwd fallback, immutable project selection for an
// existing conversation, background-task preservation, task metadata and history restoration.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const listeners = [];
globalThis.window = { piBrowser: { agent: { onEvent: (listener) => { listeners.push(listener); return () => {}; } } } };

const { assertConversationProject, conversationCwd } = await import("../packages/agent-core/src/working-directory.ts");
const { ConversationStore } = await import("../apps/desktop/src/renderer/src/conversations.ts");
const { TaskStore } = await import("../apps/desktop/src/main/task-store.ts");

const A = { id: "project-a", name: "Alpha", path: "/tmp/alpha" };
const B = { id: "project-b", name: "Beta", path: "/tmp/beta" };

test("conversationCwd uses a project for either mode and preserves legacy fallbacks", () => {
  assert.equal(conversationCwd("local", A.path, "/tmp/deliverables", "/tmp/agent"), A.path);
  assert.equal(conversationCwd("chat", A.path, "/tmp/deliverables", "/tmp/agent"), A.path);
  assert.equal(conversationCwd("local", undefined, "/tmp/deliverables", "/tmp/agent"), "/tmp/deliverables");
  assert.equal(conversationCwd("chat", undefined, "/tmp/deliverables", "/tmp/agent"), join("/tmp/agent", "chat-cwd"));
  assert.throws(() => conversationCwd("local", "relative/project", "/tmp/deliverables", "/tmp/agent"), /Invalid project working directory/u);
  assert.doesNotThrow(() => assertConversationProject(A.path, A.path));
  assert.doesNotThrow(() => assertConversationProject(null, undefined));
  assert.throws(() => assertConversationProject(A.path, B.path), /同一会话不能切换项目/u);
  assert.throws(() => assertConversationProject(A.path, undefined), /同一会话不能切换项目/u);
});

test("changing the default does not rewrite an existing conversation", () => {
  const store = new ConversationStore();
  assert.equal(store.active().projectReady, false, "submit stays disabled until the persisted default resolves");
  store.setDefaultProject(A);
  assert.equal(store.active().projectReady, true);
  const original = store.activeId();
  assert.equal(store.active().project, A);
  store.beginPrompt("在 Alpha 中执行");
  store.setDefaultProject(B);
  assert.equal(store.activeId(), original);
  assert.equal(store.active().project, A);
  assert.equal(store.active().running, true);
});

test("selecting another project opens a new draft and leaves the old task running", () => {
  const store = new ConversationStore();
  store.setDefaultProject(A);
  const original = store.beginPrompt("后台任务");
  store.selectProject(B);
  const next = store.activeId();
  assert.notEqual(next, original);
  assert.equal(store.get(original).project, A);
  assert.equal(store.get(original).running, true);
  assert.equal(store.get(next).project, B);
  assert.equal(store.get(next).entries.length, 0);

  store.selectProject(B);
  assert.equal(store.activeId(), next, "reselecting the current project is a no-op");
  store.selectProject(null);
  assert.equal(store.activeId(), next, "an empty draft clears its project in place");
  assert.equal(store.active().project, null);
});

test("an empty draft changes project in place and future drafts use the default", () => {
  const store = new ConversationStore();
  const draft = store.activeId();
  store.selectProject(A);
  assert.equal(store.activeId(), draft);
  assert.equal(store.active().project, A);
  const next = store.startDraft();
  assert.equal(store.get(next).project, A);
});

test("an explicit empty-draft selection survives later default changes", () => {
  const store = new ConversationStore();
  const explicit = store.activeId();
  store.selectProject(A);
  const follower = store.startDraft();
  store.setDefaultProject(B);
  assert.equal(store.get(explicit).project, A, "another tab's default does not overwrite an explicit choice");
  assert.equal(store.get(follower).project, B, "untouched drafts still follow the default");
});

test("history restores the conversation's project snapshot when one exists", () => {
  const store = new ConversationStore();
  const detail = {
    id: "project-chat", title: "第一轮", mode: "local", project: A,
    sessionFile: "session.jsonl",
    turns: [
      { id: "t1", startedAt: "2026-12-06T09:00:00.000Z", text: "第一轮", mode: "local", outcome: "done", projectId: A.id, projectName: A.name, projectPath: A.path, events: [] },
      { id: "t2", startedAt: "2026-12-06T10:00:00.000Z", text: "第二轮", mode: "local", outcome: "done", projectId: A.id, projectName: A.name, projectPath: A.path, events: [] },
    ],
  };
  const id = store.loadFromHistory(detail);
  assert.deepEqual(store.get(id).project, A);
  const unassociated = store.loadFromHistory({ id: "plain", title: "任务", mode: "chat", sessionFile: "plain.jsonl", turns: [{ id: "plain", startedAt: "2026-11-01T00:00:00.000Z", text: "任务", mode: "chat", events: [] }] });
  assert.equal(store.get(unassociated).project, null);
});

test("task history persists project metadata and exposes it on conversation summaries", () => {
  const tasks = new TaskStore(mkdtempSync(join(tmpdir(), "pibrowser-project-tasks-")));
  const task = tasks.begin({ text: "生成项目报告", mode: "local", projectId: A.id, projectName: A.name, projectPath: A.path });
  tasks.attachSession(task.id, "project-session.jsonl");
  tasks.finish(task.id, "done", { sessionFile: "project-session.jsonl" });
  const summary = tasks.listConversations()[0];
  assert.equal(summary.projectId, A.id);
  assert.equal(summary.projectName, A.name);
  assert.equal(summary.projectPath, A.path);
  const detail = tasks.readConversation(task.id);
  assert.equal(detail.turns[0].projectId, A.id);
  assert.equal(detail.turns[0].projectPath, A.path);
  assert.deepEqual(tasks.projectForSession("project-session.jsonl", A.id), A);
  assert.equal(tasks.projectForSession("project-session.jsonl", "wrong-project"), null);
  assert.equal(tasks.projectForSession("wrong-session.jsonl", A.id), null);
});
