// Lifecycle tests for external CLI tasks (ADR 0028) with a stub scoped transport.
// verify:external-cli exercises the same sequences against a real task browser.
// Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { BrowserRepl } = await import("../packages/agent-core/src/browser-repl.ts");
const { emptyBrowserEvidence } = await import("../packages/agent-core/src/browser-evidence.ts");
const taskTransport = { send: () => {}, close: () => {}, inventory: async () => ({ status: "ok", tabs: [] }) };

test("a CLI task lifecycle: open (implicit), run a read, query the receipt, finish keeps ids queryable", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pib-cli-task-"));
  try {
    const repl = new BrowserRepl({ taskDir, taskTransport });
    // A read run needs no request id; a zero wait returns as soon as the request is accepted.
    const waiting = repl.run({ code: "return 1", effect: "read", wait_ms: 0 });
    const receipt = await waiting;
    assert.equal(receipt.status, "queued");
    await repl.finish();
    // After finish, existing ids stay queryable: the receipt query path CLI receipt uses.
    const settled = await repl.query({ request_id: receipt.request_id });
    assert.ok(settled.status === "error" || settled.status === "uncertain");
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("CLI mutating runs require a request id and refuse replay of a different script", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pib-cli-mut-"));
  try {
    const repl = new BrowserRepl({ taskDir, taskTransport });
    assert.throws(() => repl.run({ code: "return 1", effect: "mutate", wait_ms: 0 }), /explicit request_id/);
    assert.throws(() => repl.run({ code: "return 1", effect: "read", request_id: "x".repeat(200) + "!", wait_ms: 0 }), /request_id/);
    const receipt = await repl.run({ code: "click()", effect: "mutate", request_id: "buy-1", wait_ms: 0 });
    assert.ok(["queued", "running", "uncertain"].includes(receipt.status), `settled: ${receipt.status}`);
    // The same id with the same code replays the settled receipt instead of executing again.
    const again = await repl.run({ code: "click()", effect: "mutate", request_id: "buy-1", wait_ms: 0 });
    assert.ok(["queued", "running", "uncertain"].includes(again.status), `replayed: ${again.status}`);
    assert.throws(() => repl.run({ code: "click2()", effect: "mutate", request_id: "buy-1", wait_ms: 0 }), /different script/);
    await repl.finish();
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("the CLI journal lands in the name-keyed directory the shell assigns", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pib-cli-journal-"));
  try {
    const repl = new BrowserRepl({ taskDir, taskTransport });
    await repl.run({ code: "return 1", effect: "read", wait_ms: 0 });
    const file = join(taskDir, "browser-receipts.jsonl");
    const entries = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
    assert.ok(entries.length >= 1);
    assert.equal(typeof entries[0].id, "string");
    await repl.finish();
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a CLI task with no scripts expires 90 seconds after opening", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const taskDir = mkdtempSync(join(tmpdir(), "pib-cli-no-script-"));
  const finished = t.mock.fn();
  const repl = new BrowserRepl({ taskDir, taskTransport, finishOnIdle: true, onFinish: finished });
  try {
    t.mock.timers.tick(89_999);
    assert.equal(finished.mock.callCount(), 0);
    await repl.inventory();
    t.mock.timers.tick(1);
    assert.throws(() => repl.run({ code: "return 1", effect: "read" }), /task has finished/);
    await repl.finish();
    assert.equal(finished.mock.callCount(), 1);
  } finally {
    await repl.finish();
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a CLI task expires only after its running and queued scripts settle", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const taskDir = mkdtempSync(join(tmpdir(), "pib-cli-idle-"));
  const finished = t.mock.fn();
  const repl = new BrowserRepl({ taskDir, taskTransport, finishOnIdle: true, onFinish: finished });
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const secondStarted = Promise.withResolvers();
  // Hold script execution while the real serial queue, receipts and idle timer run.
  t.mock.method(repl, "execute", (_code, _scope, _deadline, id) => {
    if (id === "first") return first.promise;
    secondStarted.resolve();
    return second.promise;
  });
  const result = { ...emptyBrowserEvidence(), status: "ok", value: 42 };
  try {
    t.mock.timers.tick(89_999);
    const firstRun = { code: "return 42", effect: "mutate", request_id: "first", wait_ms: 0 };
    const secondRun = { code: "return 42", effect: "read", request_id: "second", wait_ms: 0 };
    await repl.run(firstRun);
    await repl.run(secondRun);
    t.mock.timers.tick(90_000);
    assert.equal((await repl.query({ request_id: "first", wait_ms: 0 })).status, "running");
    assert.equal((await repl.query({ request_id: "second", wait_ms: 0 })).status, "queued");
    assert.equal(finished.mock.callCount(), 0);

    first.resolve(result);
    await secondStarted.promise;
    t.mock.timers.tick(90_000);
    assert.equal((await repl.query({ request_id: "second", wait_ms: 0 })).status, "running");
    assert.equal(finished.mock.callCount(), 0);

    second.resolve(result);
    await repl.query({ request_id: "second" });
    await repl.queue;
    t.mock.timers.tick(89_999);
    assert.equal((await repl.query({ request_id: "second", wait_ms: 0 })).status, "ok");
    assert.equal(finished.mock.callCount(), 0);
    t.mock.timers.tick(1);
    assert.throws(() => repl.run({ code: "return 3", effect: "read" }), /task has finished/);
    await repl.finish();
    assert.equal(finished.mock.callCount(), 1);

    const reopened = new BrowserRepl({ taskDir, taskTransport });
    assert.deepEqual(await reopened.run(firstRun), { ...result, request_id: "first", replayed: true, effect: "mutate" });
    await reopened.finish();
  } finally {
    first.resolve(result);
    second.resolve(result);
    await repl.finish();
    rmSync(taskDir, { recursive: true, force: true });
  }
});
