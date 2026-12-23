// Chat mode's read tool guard: the per-tab network and console logs stay readable, and any path
// outside them (home expansion, relative to cwd, file URL, sibling prefix) is withheld. Run: pnpm test

import assert from "node:assert/strict";
import { homedir } from "node:os";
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

test("isInsideDirectory compares path segments, not string prefixes", () => {
  assert.equal(isInsideDirectory("/data/network/w-1", "/data/network/w-1"), true);
  assert.equal(isInsideDirectory("/data/network/w-1", "/data/network/w-1/tab-1/index.jsonl"), true);
  assert.equal(isInsideDirectory("/data/network/w-1", "/data/network/w-10/tab-1/index.jsonl"), false);
  assert.equal(isInsideDirectory("/data/network/w-1", resolve(join("/data/network/w-1", "..", "w-2"))), false);
});
