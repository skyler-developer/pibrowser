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
