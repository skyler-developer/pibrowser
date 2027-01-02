// Chat mode's read tool guard: the per-tab network and console logs stay readable, and any path
// outside them (home expansion, relative to cwd, file URL, sibling prefix) is withheld. Run: pnpm test

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createChatReadGuard, isInsideDirectory } from "../packages/agent-core/src/chat-read-guard.ts";

function guard(cwd = "/tmp/chat-cwd") {
  let onToolCall;
  createChatReadGuard({ allowedDirs: () => ["/data/network/w-1", "/data/console/w-1"], cwd: () => cwd })({
    on: (event, handler) => {
      if (event === "tool_call") onToolCall = handler;
    },
  });
  return onToolCall;
}

test("chat read opens files under the window's network and console log directories", () => {
  const onToolCall = guard();
  for (const path of [
    "/data/network/w-1/tab-7/index.jsonl",
    "/data/network/w-1/tab-7/12.json",
    "/data/console/w-1/tab-7/index.jsonl",
  ]) {
    assert.equal(onToolCall({ toolName: "read", input: { path } }), undefined, path);
  }
});

test("chat read withholds local files outside the log directories", () => {
  const onToolCall = guard();
  for (const path of [
    "/Users/someone/.ssh/id_ed25519",
    `${homedir()}/.env`,
    "~/Library/Application Support/PI 浏览器/settings.json",
    "README.md",
    "../secret.txt",
    "/data/network/w-1-evil/index.jsonl",
    "/data/network/w-1/../w-2/tab-1/index.jsonl",
    "file:///etc/passwd",
    "@~/.zshrc",
  ]) {
    assert.equal(onToolCall({ toolName: "read", input: { path } })?.block, true, path);
  }
});

test("chat read withholds a path that is not a string, instead of relying on downstream validation", () => {
  const onToolCall = guard();
  assert.equal(onToolCall({ toolName: "read", input: { path: 42 } })?.block, true, "a number path");
  assert.equal(onToolCall({ toolName: "read", input: {} })?.block, true, "a missing path");
  assert.equal(onToolCall({ toolName: "read", input: { path: ["/data/network/w-1"] } })?.block, true, "an array path");
});

test("chat read guard ignores every other tool and resolves relative paths against the chat cwd", () => {
  const onToolCall = guard("/data/network/w-1");
  assert.equal(onToolCall({ toolName: "browser", input: { action: "read" } }), undefined);
  assert.equal(onToolCall({ toolName: "read", input: { path: "tab-3/index.jsonl" } }), undefined, "relative to the chat cwd inside the logs");
  assert.equal(onToolCall({ toolName: "read", input: { path: "/data/console/w-1/tab-3" } }), undefined);
});

test("chat read follows symlinks before deciding: a link inside a log directory cannot reach outside it", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pibrowser-chat-read-"));
  try {
    const logs = join(root, "network", "w-1");
    mkdirSync(join(logs, "tab-1"), { recursive: true });
    writeFileSync(join(logs, "tab-1", "index.jsonl"), "{}\n");
    writeFileSync(join(root, "secret.txt"), "secret\n");
    try {
      symlinkSync(join(root, "secret.txt"), join(logs, "tab-1", "secret-link"));
      symlinkSync(root, join(logs, "escape"), "junction");
    } catch (error) {
      if (error?.code === "EPERM" || error?.code === "EACCES" || error?.code === "ENOSYS") {
        t.skip("creating symlinks needs a privilege this platform session does not have");
        return;
      }
      throw error;
    }
    let onToolCall;
    createChatReadGuard({ allowedDirs: () => [logs], cwd: () => root })({
      on: (event, handler) => {
        if (event === "tool_call") onToolCall = handler;
      },
    });
    assert.equal(onToolCall({ toolName: "read", input: { path: join(logs, "tab-1", "index.jsonl") } }), undefined, "a log file under the directory is opened");
    assert.equal(onToolCall({ toolName: "read", input: { path: join(logs, "tab-1", "secret-link") } })?.block, true, "a link to a file outside the logs is withheld");
    assert.equal(onToolCall({ toolName: "read", input: { path: join(logs, "escape", "secret.txt") } })?.block, true, "a directory link out of the logs is withheld");
    assert.equal(onToolCall({ toolName: "read", input: { path: join(logs, "tab-1", "missing.jsonl") } }), undefined, "a log file not written yet stays reachable under the logs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("chat read withholds a log path whose location cannot be resolved", (t) => {
  if (process.platform === "win32") {
    t.skip("directory permission bits deny traversal only on POSIX");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "pibrowser-chat-read-denied-"));
  const logs = join(root, "network", "w-1");
  const locked = join(logs, "locked");
  mkdirSync(locked, { recursive: true });
  writeFileSync(join(locked, "index.jsonl"), "{}\n");
  chmodSync(locked, 0o000);
  try {
    let onToolCall;
    createChatReadGuard({ allowedDirs: () => [logs], cwd: () => root })({
      on: (event, handler) => {
        if (event === "tool_call") onToolCall = handler;
      },
    });
    assert.equal(onToolCall({ toolName: "read", input: { path: join(locked, "index.jsonl") } })?.block, true, "a realpath failure other than a missing name fails closed");
  } finally {
    chmodSync(locked, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test("isInsideDirectory compares path segments, not string prefixes", () => {
  assert.equal(isInsideDirectory("/data/network/w-1", "/data/network/w-1"), true);
  assert.equal(isInsideDirectory("/data/network/w-1", "/data/network/w-1/tab-1/index.jsonl"), true);
  assert.equal(isInsideDirectory("/data/network/w-1", "/data/network/w-10/tab-1/index.jsonl"), false);
  assert.equal(isInsideDirectory("/data/network/w-1", resolve(join("/data/network/w-1", "..", "w-2"))), false);
});
