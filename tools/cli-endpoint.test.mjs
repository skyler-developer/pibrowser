// Endpoint publication permissions (main/cli-endpoint.ts, Electron-free): endpoint.json and
// control-plane.json are readable by the user only, a pre-existing file with wider permissions is
// tightened when rewritten, and a fresh endpoint directory is created user-only (0700). POSIX mode
// bits only; Windows keeps the userData ACL. Run with: pnpm test

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { CONTROL_STATE_FILE, ENDPOINT_DIR, ENDPOINT_FILE, writeControlState, writeEndpoint } = await import("../apps/desktop/src/main/cli-endpoint.ts");

const POSIX_ONLY = { skip: process.platform === "win32" ? "POSIX permission bits" : false };

test("a fresh endpoint directory and its files are user-only", POSIX_ONLY, () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-endpoint-test-"));
  try {
    const endpoint = writeEndpoint(userData, "/tmp/pib-runtime-test/runtime.sock", 4321);
    writeControlState(userData, true, 4321);
    const dir = join(userData, ENDPOINT_DIR);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, ENDPOINT_FILE)).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, CONTROL_STATE_FILE)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(join(dir, ENDPOINT_FILE), "utf8")).token, endpoint.token);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("rewriting tightens an endpoint file that already had wider permissions", POSIX_ONLY, () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-endpoint-test-"));
  try {
    const dir = join(userData, ENDPOINT_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    chmodSync(dir, 0o755);
    writeFileSync(join(dir, ENDPOINT_FILE), "{}\n", { mode: 0o644 });
    writeFileSync(join(dir, CONTROL_STATE_FILE), "{}\n", { mode: 0o644 });
    // Set the wide bits explicitly so a strict umask cannot make the assertion pass vacuously.
    chmodSync(join(dir, ENDPOINT_FILE), 0o644);
    chmodSync(join(dir, CONTROL_STATE_FILE), 0o644);
    writeEndpoint(userData, "/tmp/pib-runtime-test/runtime.sock", 4321);
    writeControlState(userData, false, 4321);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, ENDPOINT_FILE)).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, CONTROL_STATE_FILE)).mode & 0o777, 0o600);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
