// Unit tests for the process helpers the external Agent adapters share (ADR 0040): the Windows
// command-line quoting that has to keep an empty argument alive, and the version gates.
// Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { compareVersions, createJsonRpcTransport, parseVersion, quoteForCmd, runCommand, spawnAgent, spawnFailure, versionAtLeast } = await import("../packages/external-agent/src/index.ts");

test("process: an empty argument survives a Windows shell", () => {
  // A shell start joins the arguments with spaces, so an empty string would vanish and `--tools ""`
  // would swallow the option after it — which is exactly how the read-only profile is spelled.
  assert.equal(quoteForCmd(""), '""');
});

test("process: only an argument that needs quoting gets quotes", () => {
  assert.equal(quoteForCmd("--tools"), "--tools");
  assert.equal(quoteForCmd("C:\\Users\\me\\bin"), "C:\\Users\\me\\bin");
  assert.equal(quoteForCmd("C:\\Program Files\\nodejs\\claude.cmd"), '"C:\\Program Files\\nodejs\\claude.cmd"');
  // Parentheses and the other command characters are literal inside quotes, so such a value is
  // quoted rather than refused: a user name may well contain them.
  assert.equal(quoteForCmd("C:\\Users\\John (admin)\\bin"), '"C:\\Users\\John (admin)\\bin"');
  assert.equal(quoteForCmd("a&b"), '"a&b"');
  assert.equal(quoteForCmd("a|b"), '"a|b"');
  assert.equal(quoteForCmd("a>b"), '"a>b"');
  assert.equal(quoteForCmd("a^b"), '"a^b"');
  // A trailing backslash would escape the closing quote in the child's own argument parsing.
  assert.equal(quoteForCmd("C:\\Program Files\\dir\\"), '"C:\\Program Files\\dir\\\\"');
});

test("process: an argument the shell would rewrite is refused, not rewritten", () => {
  for (const value of ["100%", 'say "hi"', "a!b", "line\nbreak", "line\rbreak"]) {
    assert.throws(() => quoteForCmd(value), /cannot be passed through a Windows shell/u, value);
  }
});

test("process: a version gate compares all three parts", () => {
  assert.equal(versionAtLeast("codex-cli 0.179.0", "0.179.0"), true);
  assert.equal(versionAtLeast("codex-cli 0.178.9", "0.179.0"), false);
  assert.equal(versionAtLeast("codex-cli 0.180.0", "0.179.0"), true);
  assert.equal(versionAtLeast("2.1.335 (Claude Code)", "2.1.0"), true);
  assert.equal(versionAtLeast("2.0.9 (Claude Code)", "2.1.0"), false);
  assert.equal(versionAtLeast("no version here", "2.1.0"), false);
  assert.deepEqual(parseVersion("v1.2.3"), { major: 1, minor: 2, patch: 3 });
  assert.equal(compareVersions({ major: 1, minor: 2, patch: 3 }, { major: 1, minor: 10, patch: 0 }) < 0, true);
});

test("process: a timed-out command settles even when a grandchild keeps the pipes", { timeout: 15_000 }, async () => {
  // The command exits at once, but a detached grandchild inherits stdout and holds it open, so the
  // child's `close` only fires when the grandchild leaves (8 s later). Without the fallback that
  // settles the promise after the kill, a probe on such a command hangs for the grandchild's whole
  // lifetime — or forever when nothing ever closes the pipe.
  const script = "const { spawn } = require('node:child_process');"
    + " spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'],"
    + " { stdio: ['ignore', 'inherit', 'inherit'], detached: true }).unref();";
  const startedAt = Date.now();
  const result = await runCommand(process.execPath, ["-e", script], { timeoutMs: 200 });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.code, null);
  assert.ok(elapsed < 6_000, `settled after ${elapsed} ms, before the grandchild released the pipe`);
});

test("process: a command's UTF-8 output survives a character split across chunks", async () => {
  // The lead bytes of 中 and the caret-ending byte leave the child in separate writes, so per-chunk
  // decoding would turn them into replacement characters.
  const script = "process.stdout.write(Buffer.from([0xe4, 0xb8])); setTimeout(() => process.stdout.write(Buffer.from([0xad])), 50);";
  const result = await runCommand(process.execPath, ["-e", script]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "中");
});

test("json-rpc transport skips a line that is not JSON instead of ending the session", async () => {
  const fromPeer = new PassThrough();
  const toPeer = new PassThrough();
  let closed = false;
  const transport = createJsonRpcTransport(fromPeer, toPeer, {
    onNotification() {},
    onRequest: async () => ({}),
    onClose() { closed = true; },
  });
  try {
    const pending = transport.request("initialize", {});
    fromPeer.write("warning: an agent printed this to stdout\n");
    fromPeer.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } })}\n`);
    assert.deepEqual(await pending, { ok: true });
    assert.equal(closed, false);
    assert.equal(transport.closed, false);
  } finally {
    transport.close();
    fromPeer.destroy();
    toPeer.destroy();
  }
});

test("process: a CLI that cannot be started fails its session instead of this process", async () => {
  // A CLI removed or replaced between the probe and the start, or one whose interpreter is gone,
  // reports that as an 'error' event on the child. Unhandled, Node turns it into an uncaught
  // exception, which would take the whole agent process down with every other session in it — so no
  // 'error' listener is attached here on purpose: reaching the assertions below is the proof.
  const missing = join(mkdtempSync(join(tmpdir(), "pib-process-")), "no-such-cli");
  const child = spawnAgent(missing, []);
  const closed = new Promise((resolve) => child.once("close", resolve));
  const transport = createJsonRpcTransport(child.stdout, child.stdin, {
    onNotification() {},
    onRequest: async () => { throw new Error("not supported"); },
    onClose() {},
  });
  // The pipes end at once, so the handshake fails immediately instead of waiting for its timeout.
  await assert.rejects(transport.request("initialize", {}, 10_000), /closed its output stream/u);
  await closed;
  assert.match(spawnFailure(child), /ENOENT/u);
});
