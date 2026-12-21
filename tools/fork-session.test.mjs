// Whole-file and entry-anchored forks both preserve the source file and pi entry ids.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { register } from "node:module";

// agent-core sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { forkSessionFile, sessionBoundary, SessionManager } = await import("../packages/agent-core/src/fork-session.ts");

/** A session file with `turns` user/assistant round trips, each reply one message. */
function seedSession(dir, turns) {
  const cwd = dir;
  const manager = SessionManager.create(cwd, dir);
  const replyIds = [];
  for (const [user, reply] of turns) {
    manager.appendMessage({ role: "user", content: [{ type: "text", text: user }] });
    replyIds.push(manager.appendMessage({ role: "assistant", content: [{ type: "text", text: reply }] }));
  }
  return { file: manager.getSessionFile(), cwd, manager, replyIds };
}

const readLines = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).length;

test("a whole-file fork copies every entry and reopens as a session", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd } = seedSession(dir, [["一", "答一"], ["二", "答二"]]);
    const before = readLines(file);
    const forked = forkSessionFile({ sourceFile: file, sessionDir: dir, cwd });
    assert.notEqual(forked, file, "the fork is a new file");
    assert.equal(readLines(forked), before, "header + every entry are copied");
    const reopened = SessionManager.open(forked, dir, cwd);
    assert.equal(reopened.buildSessionContext().messages.length, 4, "the fork carries both turns of context");
    assert.equal(readLines(file), before, "the source file is unchanged");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("forking at a saved entry keeps its prefix, including any immediate follow-up", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd, replyIds } = seedSession(dir, [["任务", "第一段回答"], ["立即追问", "最终回答"], ["下一任务", "下一回答"]]);
    const forked = forkSessionFile({ sourceFile: file, sessionDir: dir, cwd, entryId: replyIds[1] });
    const reopened = SessionManager.open(forked, dir, cwd);
    const texts = reopened.buildSessionContext().messages.map((m) => m.content?.[0]?.text);
    assert.deepEqual(texts, ["任务", "第一段回答", "立即追问", "最终回答"]);
    assert.equal(reopened.getLeafId(), replyIds[1], "a fork can itself be forked by the same entry id");
    assert.equal(SessionManager.open(file, dir, cwd).buildSessionContext().messages.length, 6, "the source keeps all three turns");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reply on an inactive branch cannot anchor a fork of the current conversation", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd, manager, replyIds } = seedSession(dir, [["一", "答一"], ["二", "答二"]]);
    manager.branch(replyIds[0]);
    manager.appendMessage({ role: "user", content: [{ type: "text", text: "另一个问题" }] });
    assert.throws(() => forkSessionFile({ sourceFile: file, sessionDir: dir, cwd, entryId: replyIds[1] }), /不在当前会话分支/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a trailing pi label does not make the task boundary unusable in its fork", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { file, cwd, manager, replyIds } = seedSession(dir, [["问题", "回答"]]);
  manager.appendLabelChange(replyIds[0], "answer");
  const boundary = sessionBoundary(manager);
  assert.equal(boundary, replyIds[0]);
  const forked = forkSessionFile({ sourceFile: file, sessionDir: dir, cwd, entryId: boundary });
  assert.equal(sessionBoundary(SessionManager.open(forked, dir, cwd)), boundary);
  assert.doesNotThrow(() => forkSessionFile({ sourceFile: forked, sessionDir: dir, cwd, entryId: boundary }));
});

test("an unknown entry and a missing source fail with actionable messages", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd } = seedSession(dir, [["一", "答一"]]);
    assert.throws(() => forkSessionFile({ sourceFile: file, sessionDir: dir, cwd, entryId: "unknown" }), /不在当前会话分支/);
    assert.throws(() => forkSessionFile({ sourceFile: join(dir, "missing.jsonl"), sessionDir: dir, cwd }), /已不存在/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
