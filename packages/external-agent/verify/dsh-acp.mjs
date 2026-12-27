#!/usr/bin/env node
// Verifies the generic ACP adapter against the real DeepSeek Harness (`dsh --profile acp`): the
// probe, model discovery through a throwaway session, and a session created with this host's MCP
// gateway. No prompt is sent, so nothing is billed. Skips with exit 0 when dsh is not installed.
// Run: pnpm verify:external-agent-dsh

import assert from "node:assert/strict";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

register(fileURLToPath(new URL("../../../tools/ts-resolve.mjs", import.meta.url)), import.meta.url);

const { browserToolDeclarations, createDshAdapter } = await import("../src/index.ts");

const adapter = createDshAdapter();
const probe = await adapter.probe();
if (!probe.available) {
  console.log(`skipped: dsh is not installed (${probe.reason ?? "missing"})`);
  process.exit(0);
}
console.log(`probe: ${probe.path} ${probe.version ?? ""} versionSupported=${probe.versionSupported}`);
if (probe.versionSupported === false) {
  console.error(`failed: the installed version is too old (needs ${probe.requiredVersion ?? "a newer one"})`);
  process.exit(1);
}

let failed = null;
try {
  const capabilities = await adapter.capabilities();
  assert.ok(capabilities.models.length > 0, "the agent reported at least one model");
  console.log(`models: ${capabilities.models.map((model) => model.name ?? model.id).join(", ")}`);
  if (capabilities.efforts?.length) console.log(`efforts: ${capabilities.efforts.join(", ")}`);
  console.log(`capabilities: resume=${capabilities.supportsResume} images=${capabilities.supportsImages} injection=${capabilities.toolInjection}`);

  const events = [];
  const session = await adapter.start({
    cwd: tmpdir(),
    policy: "workspace",
    tools: browserToolDeclarations("local"),
    instructions: { developer: "You are running inside PI 浏览器." },
  }, {
    onEvent: (event) => events.push(event),
    callTool: async () => ({ content: [{ type: "text", text: "unused" }] }),
    requestPermission: async () => null,
  });
  try {
    assert.ok(session.resumeCursor(), "the agent returned a session id");
    assert.ok(events.some((event) => event.type === "session"), "the adapter announced the session");
    console.log(`session: ${session.resumeCursor()}`);
  } finally {
    await session.dispose();
  }

  // A resumed session must come back with this host's gateway: `session/resume` has to accept
  // mcpServers, or every browser tool of the continued conversation would fail.
  const resumedEvents = [];
  const resumed = await adapter.start({
    cwd: tmpdir(),
    policy: "workspace",
    tools: browserToolDeclarations("local"),
    resumeCursor: session.resumeCursor(),
  }, {
    onEvent: (event) => resumedEvents.push(event),
    callTool: async () => ({ content: [{ type: "text", text: "unused" }] }),
    requestPermission: async () => null,
  });
  try {
    assert.equal(resumed.resumeCursor(), session.resumeCursor(), "the agent resumed the session it was given");
    assert.equal(resumedEvents.some((event) => event.type === "log" && /无法恢复/u.test(event.message)), false, "the resume was not refused");
    console.log(`resume: ${resumed.resumeCursor()}`);
  } finally {
    await resumed.dispose();
  }

  // The agent advertises no session modes, so chat mode cannot be made read-only by protocol and
  // must be refused rather than run with the agent's own permissions.
  await assert.rejects(adapter.start({
    cwd: tmpdir(),
    policy: "read-only",
    tools: browserToolDeclarations("chat"),
  }, {
    onEvent: () => {},
    callTool: async () => ({ content: [{ type: "text", text: "unused" }] }),
    requestPermission: async () => null,
  }), /只读档位/u, "a read-only session is refused without a read-only mode");

  console.log("ok: the real DeepSeek Harness accepts a session with this host's MCP gateway");
} catch (error) {
  failed = error;
}

if (failed) {
  console.error(`failed: ${failed instanceof Error ? failed.message : String(failed)}`);
  process.exit(1);
}
