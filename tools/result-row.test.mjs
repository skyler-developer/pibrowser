// Focused tests for the result row that closes a turn: three states only (完成, 已暂停生成, 失败), a
// turn that ended with warnings reads as 完成, a turn waiting for the user (hand-off, review) gets
// no row, and the line carries the wall-clock time alone in the <1s / 13s / 6m 05s forms.
// Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { entriesFor, formatElapsed, resultLabel } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");

const resultText = (event, startedAt) => entriesFor(event, { current: 0 }, { startedAt })[0]?.text;

test("a turn that ended with warnings reads as 完成, like a clean turn", () => {
  assert.equal(resultLabel("done-warnings"), "完成");
  assert.equal(resultLabel("done"), "完成");
  assert.match(resultText({ kind: "done", id: 1, text: "", sessionFile: "", completion: "done-warnings" }, Date.now() - 13_400), /^完成 · 13s$/);
});

test("a turn that ended waiting for the user gets no result row", () => {
  assert.equal(resultLabel("needs-handoff"), null);
  assert.equal(resultLabel("needs-review"), null);
  assert.deepEqual(entriesFor({ kind: "done", id: 1, text: "", sessionFile: "", completion: "needs-handoff" }, { current: 0 }, { startedAt: Date.now() }), []);
  assert.deepEqual(entriesFor({ kind: "done", id: 1, text: "", sessionFile: "", completion: "needs-review" }, { current: 0 }, { startedAt: Date.now() }), []);
});

test("stopping and failing keep their own state words", () => {
  assert.match(resultText({ kind: "cancelled" }, Date.now() - 2_000), /^已暂停生成 · 2s$/);
  const error = entriesFor({ kind: "error", message: "模型请求失败" }, { current: 0 }, { startedAt: Date.now() - 2_000 });
  assert.deepEqual(error.map((entry) => [entry.kind, entry.error]), [["agent", true], ["result", true]]);
  assert.equal(error[1].text, "失败 · 2s");
});

test("an event kind the protocol no longer has renders no row instead of failing the replay", async () => {
  const { replayEntries } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");
  // A pre-ADR 0037 task.jsonl still holds `handoff` lines; task-store reads lines as JSON without validation.
  const removed = { kind: "handoff", callId: "c1", category: "login", reason: "sign in", tabIds: [] };
  assert.deepEqual(entriesFor(removed, { current: 0 }, { startedAt: 0 }), []);
  const replayed = replayEntries({
    sessionFile: "/tmp/session.jsonl",
    turns: [{ id: "t0", startedAt: "2026-12-20T00:00:00.000Z", text: "历史任务", mode: "local", outcome: "done", events: [removed, { kind: "message", text: "回答" }] }],
  });
  assert.deepEqual(replayed.entries.map((entry) => entry.kind), ["user", "agent", "mode"]);
});

test("a prompt without a wall clock shows the state word alone", () => {
  assert.equal(resultText({ kind: "cancelled" }, 0), "已暂停生成");
});

test("elapsed time reads as <1s, whole seconds, then minutes and seconds", () => {
  assert.equal(formatElapsed(0), "<1s");
  assert.equal(formatElapsed(999), "<1s");
  assert.equal(formatElapsed(1_000), "1s");
  assert.equal(formatElapsed(59_600), "1m 00s");
  assert.equal(formatElapsed(60_000), "1m 00s");
  assert.equal(formatElapsed(383_700), "6m 24s");
});
