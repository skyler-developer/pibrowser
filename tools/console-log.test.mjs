import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { TabConsoleLog } = await import("../apps/desktop/src/main/console-log.ts");

/** A stand-in for the fields of Electron's 'console-message' event this log records. */
function message(overrides = {}) {
  return { message: "hello", level: "info", lineNumber: 1, sourceId: "https://example.com/app.js", frame: { url: "https://example.com/" }, ...overrides };
}

function logIn(root) {
  const tab = new TabConsoleLog(join(root, "tab-1"), { isDestroyed: () => false, on: () => {}, removeListener: () => {} });
  tab.start();
  return { tab, dir: join(root, "tab-1") };
}

const readIndex = (dir) => readFileSync(join(dir, "index.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

test("a short single-line message stays in the index only, with metadata", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-"));
  try {
    const { tab, dir } = logIn(root);
    tab.onConsole(message({ message: "Failed to load data" }));
    await tab.settle();
    const [entry] = readIndex(dir);
    assert.equal(entry.preview, "Failed to load data");
    assert.equal(entry.level, "info");
    assert.equal(entry.sourceId, "https://example.com/app.js");
    assert.equal(entry.lineNumber, 1);
    assert.equal(entry.frameUrl, "https://example.com/");
    assert.equal(entry.detail, undefined);
    assert.equal(readdirSync(dir).length, 1, "no detail file for a short single-line message");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a long or multiline message gets a detail file and a cut preview", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-"));
  try {
    const { tab, dir } = logIn(root);
    tab.onConsole(message({ level: "error", message: `TypeError: Cannot read properties of undefined\n    at loadUser (https://example.com/app.js:42:15)\n${"x".repeat(300)}` }));
    await tab.settle();
    const [entry] = readIndex(dir);
    assert.ok(entry.preview.startsWith("TypeError: Cannot read properties of undefined"));
    assert.ok(entry.preview.endsWith("…"));
    assert.equal(entry.detail, "1.json");
    const detail = JSON.parse(readFileSync(join(dir, "1.json"), "utf8"));
    assert.equal(detail.lines.length, 3);
    assert.ok(detail.lines[1].startsWith("    at loadUser"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("secret-looking key values are masked in preview and detail alike", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-"));
  try {
    const { tab, dir } = logIn(root);
    const secret = `login failed\n{ "token": "abcdef1234567890" }`;
    tab.onConsole(message({ message: secret }));
    await tab.settle();
    const [entry] = readIndex(dir);
    assert.ok(!entry.preview.includes("abcdef"), "the preview masks the token value");
    const detail = JSON.parse(readFileSync(join(dir, "1.json"), "utf8"));
    assert.ok(!JSON.stringify(detail).includes("abcdef"), "the detail masks it too");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a flooding page gets dropped markers instead of unbounded memory", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-"));
  try {
    const { tab, dir } = logIn(root);
    // Past the internal cap the writes are dropped and counted; write enough to overflow it.
    for (let i = 0; i < 1200; i++) tab.onConsole(message({ message: `noise ${i}` }));
    await tab.settle();
    const entries = readIndex(dir);
    const dropped = entries.filter((entry) => entry.kind === "dropped");
    assert.ok(dropped.length >= 1, "a dropped marker is written after the burst");
    assert.ok(dropped[0].count > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("close deletes the tab's directory; a silent page never creates one", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-"));
  try {
    const { tab, dir } = logIn(root);
    tab.onConsole(message({}));
    await tab.settle();
    assert.ok(existsSync(dir));
    tab.close();
    await tab.settle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(!existsSync(dir), "closing the tab removes its log directory");
    const silent = new TabConsoleLog(join(root, "tab-2"), { isDestroyed: () => false, on: () => {}, removeListener: () => {} });
    silent.start();
    await silent.settle();
    assert.ok(!existsSync(join(root, "tab-2")), "no directory without messages");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
