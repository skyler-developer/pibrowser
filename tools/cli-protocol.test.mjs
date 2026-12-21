// Protocol-level tests for the external Agent CLI endpoint reading and argument validation
// (ADR 0028). The write side lives in apps/desktop (cli-endpoint.ts) and is covered by the
// cli-service tests. Run: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { ENDPOINT_VERSION, readControlState, readEndpoint, validateClaims, validateEffect, validateTaskName } = await import("../packages/agent-core/src/cli-protocol.ts");
const { CliCallRegistry } = await import("../apps/desktop/src/main/cli-calls.ts");
const { createRuntimeDir, removeControlState, removeEndpoint, writeControlState, writeEndpoint } = await import("../apps/desktop/src/main/cli-endpoint.ts");

function tempUserData() {
  return mkdtempSync(join(tmpdir(), "pib-cli-proto-"));
}

test("writeEndpoint writes a rotating, owner-only file readable back", (t) => {
  const userData = tempUserData();
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const first = writeEndpoint(userData, "/tmp/pib-runtime-aaa/runtime.sock", 4242);
  assert.equal(first.transport, "unix_socket");
  assert.equal(first.version, ENDPOINT_VERSION);
  assert.equal(first.browserPid, 4242);
  const file = join(userData, "LocalAgent", "endpoint.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readEndpoint(userData), first);
  // A second write rotates the token and generation; the address is the caller's to keep current.
  const second = writeEndpoint(userData, "/tmp/pib-runtime-bbb/runtime.sock", 4242);
  assert.notEqual(second.token, first.token);
  assert.notEqual(second.generation, first.generation);
  assert.deepEqual(readEndpoint(userData), second);
});

test("readEndpoint on a missing file throws; removeEndpoint is safe when absent", (t) => {
  const userData = tempUserData();
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  assert.throws(() => readEndpoint(userData), { code: "ENOENT" });
  removeEndpoint(userData);
  assert.equal(existsSync(join(userData, "LocalAgent", "endpoint.json")), false);
});

test("control-plane state round-trips, is removed safely, and malformed files read as null", (t) => {
  const userData = tempUserData();
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  assert.equal(readControlState(userData), null);
  writeControlState(userData, false, 4242);
  assert.deepEqual(readControlState(userData), { enabled: false, browserPid: 4242 });
  writeControlState(userData, true, 4242);
  assert.deepEqual(readControlState(userData), { enabled: true, browserPid: 4242 });
  writeFileSync(join(userData, "LocalAgent", "control-plane.json"), "{not json");
  assert.equal(readControlState(userData), null);
  removeControlState(userData);
  assert.equal(existsSync(join(userData, "LocalAgent", "control-plane.json")), false);
  removeControlState(userData);
});

test("readEndpoint rejects a protocol-mismatched version", (t) => {
  const userData = tempUserData();
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  writeEndpoint(userData, "/tmp/x.sock", 1);
  const file = join(userData, "LocalAgent", "endpoint.json");
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  parsed.version = 999;
  writeFileSync(file, JSON.stringify(parsed), { mode: 0o600 });
  assert.throws(() => readEndpoint(userData), /protocol mismatch/);
});

test("validateTaskName and validateClaims accept and reject", () => {
  assert.equal(validateTaskName("research"), "research");
  assert.throws(() => validateTaskName(""));
  assert.throws(() => validateTaskName(42));
  assert.throws(() => validateTaskName("x".repeat(201)));
  assert.throws(() => validateTaskName("."), /\.' or '\.\.'/);
  assert.throws(() => validateTaskName(".."), /\.' or '\.\.'/);
  assert.deepEqual(validateClaims(undefined), []);
  assert.deepEqual(validateClaims(["tab:1", "tab:42"]), ["tab:1", "tab:42"]);
  assert.throws(() => validateClaims(["window:3"]));
  assert.throws(() => validateClaims(["tab:abc"]));
  assert.throws(() => validateClaims("tab:1"));
});

test("every run declares an effect; a mutating run needs a request id", () => {
  assert.throws(() => validateEffect(undefined, undefined), /read or mutate/);
  assert.throws(() => validateEffect(undefined, "r-1"), /read or mutate/);
  assert.doesNotThrow(() => validateEffect("read", undefined));
  assert.doesNotThrow(() => validateEffect("read", "r-1"));
  assert.doesNotThrow(() => validateEffect("mutate", "buy-1"));
  assert.throws(() => validateEffect("mutate", undefined), /explicit request id/);
  assert.throws(() => validateEffect("mutate", ""), /explicit request id/);
  assert.throws(() => validateEffect("write", "buy-1"), /read or mutate/);
});

test("CliCallRegistry routes each result by call id and ignores late or already failed calls", async () => {
  const registry = new CliCallRegistry();
  const sent = [];
  const firstId = registry.allocate();
  const secondId = registry.allocate();
  const first = registry.wait(firstId, () => sent.push(firstId));
  const second = registry.wait(secondId, () => sent.push(secondId));
  assert.deepEqual(sent, [firstId, secondId]);
  // A late result from the first call must not settle the newer second call.
  assert.equal(registry.settle(secondId, "second"), true);
  assert.equal(await second, "second");
  assert.equal(registry.settle(firstId, "first"), true);
  assert.equal(await first, "first");
  assert.equal(registry.settle(firstId, "duplicate"), false);
  assert.equal(registry.settle(999_999, "unknown"), false);

  const failingId = registry.allocate();
  await assert.rejects(registry.wait(failingId, () => { throw new Error("port closed"); }), /port closed/);
  assert.equal(registry.settle(failingId, "late"), false, "a failed send leaves no waiter behind");

  const pending = registry.wait(registry.allocate(), () => {});
  registry.settleAll({ status: "error", message: "agent process stopped" });
  assert.deepEqual(await pending, { status: "error", message: "agent process stopped" });
});

test("createRuntimeDir makes a 0700 temp directory and remove() deletes it", () => {
  const { dir, remove } = createRuntimeDir();
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  remove();
  assert.equal(existsSync(dir), false);
});
