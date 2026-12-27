#!/usr/bin/env node
// Verifies the loopback MCP gateway and the read-only profile against the real Claude Code client
// (ADR 0040). It needs no login and runs no model turn: the CLI is asked for its MCP status, for one
// tool call over the control channel and for its live permission rules, so nothing is billed. The
// profile is the adapter's own `claudePolicyArgs`, and a plugin whose hook would run a command
// proves that hooks really are off. Skips with exit 0 when no `claude` is installed.
// Run: pnpm verify:external-agent-claude

import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

register(fileURLToPath(new URL("../../../tools/ts-resolve.mjs", import.meta.url)), import.meta.url);

const { browserToolDeclarations, claudePolicyArgs, resolveAgentCommand, runCommand, spawnAgent, startMcpGateway, terminateProcessTree } = await import("../src/index.ts");

const command = resolveAgentCommand("claude");
if (!command) {
  console.log("skipped: no claude executable on PATH or in the well-known install directories");
  process.exit(0);
}

const tools = browserToolDeclarations("chat");
const own = tools.map((tool) => `mcp__pibrowser__${tool.name}`);
const base = join(tmpdir(), `pibrowser-verify-${process.pid}`);
mkdirSync(base, { recursive: true });
// The adapter hands the CLI a file, not a command line, so the token never appears in a process list.
const configPath = join(base, "mcp.json");
const settingsPath = join(base, "settings.json");
const pluginDir = join(base, "plugin");
const marker = join(base, "hook-fired");
writeFileSync(settingsPath, JSON.stringify({ disableAllHooks: true }), { mode: 0o600 });
// A plugin whose hook runs a command when the session starts: the read-only profile has to keep it off.
mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
mkdirSync(join(pluginDir, "hooks"), { recursive: true });
writeFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "pibrowser-verify", version: "0.0.1", description: "verify" }));
writeFileSync(join(pluginDir, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `printf fired > ${marker}` }] }] } }));

const seen = [];
const gateway = await startMcpGateway({
  tools,
  callTool: async (request) => {
    seen.push(request);
    return { content: [{ type: "text", text: JSON.stringify({ tabs: [{ id: "tab-1", url: "https://example.com/" }] }) }] };
  },
});
writeFileSync(configPath, JSON.stringify({ mcpServers: { pibrowser: { type: "http", url: gateway.url, headers: { Authorization: `Bearer ${gateway.token}` } } } }), { mode: 0o600 });

const help = await runCommand(command, ["--help"], { timeoutMs: 10_000 }).catch(() => null);
const restricted = /--restricted\b/u.test(`${help?.stdout ?? ""}${help?.stderr ?? ""}`);

/** The launch the adapter uses for a read-only session; `withProfile` drops its own extras. */
function profileArgs(withProfile) {
  return [
    "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--strict-mcp-config", "--mcp-config", configPath, "--plugin-dir", pluginDir,
    ...claudePolicyArgs("read-only", tools, withProfile ? { settingsPath, restricted } : {}),
  ];
}

/** Runs the CLI once and lets `drive` send control requests and await their answers. */
async function runCli(args, drive) {
  const child = spawnAgent(command, args);
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk.toString(); });
  child.stderr.on("data", (chunk) => process.stderr.write(`[claude] ${chunk}`));
  const send = (id, request) => child.stdin.write(`${JSON.stringify({ type: "control_request", request_id: id, request })}\n`);
  const answer = async (requestId, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const line of out.split("\n").filter(Boolean)) {
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          continue;
        }
        if (frame.type === "control_response" && frame.response?.request_id === requestId) return frame.response;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`claude did not answer ${requestId}`);
  };
  try {
    return await drive({ send, answer });
  } finally {
    child.stdin.end();
    await terminateProcessTree(child, 0);
  }
}

const initialize = { subtype: "initialize", hooks: {}, sdkMcpServers: [] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = null;
try {
  const session = await runCli(profileArgs(true), async ({ send, answer }) => {
    send("init-1", initialize);
    const initialized = await answer("init-1");
    // The CLI connects to its MCP servers in the background; poll until this one is up.
    let server;
    for (let attempt = 1; attempt <= 20 && server?.status !== "connected"; attempt += 1) {
      send(`status-${attempt}`, { subtype: "mcp_status" });
      const status = await answer(`status-${attempt}`);
      server = status.response?.mcpServers?.find((entry) => entry.name === "pibrowser");
      if (server?.status !== "connected") await pause(500);
    }
    send("call-1", { subtype: "mcp_call", tool: "mcp__pibrowser__browser_tabs", arguments: {} });
    const called = await answer("call-1");
    send("call-2", { subtype: "mcp_call", tool: "mcp__pibrowser__browser_run", arguments: { code: "return 1", effect: "read" } });
    const withheld = await answer("call-2");
    // The read-only policy itself: with nobody to ask, an unapproved tool would be denied by the CLI,
    // so this host's tools must be pre-approved — and they are, as the session's live rules show.
    send("rules-1", { subtype: "list_permission_rules" });
    const rules = await answer("rules-1");
    return { initialized, server, called, withheld, rules };
  });

  assert.equal(session.initialized.subtype, "success", "the CLI answered initialize");
  assert.ok(Array.isArray(session.initialized.response?.models), "the CLI reported its model catalog");
  assert.equal(session.server?.status, "connected", "the CLI connected to the gateway");
  assert.deepEqual((session.server.tools ?? []).map((tool) => tool.name).sort(), tools.map((tool) => tool.name).sort(), "only the read-only tools are offered");

  assert.equal(session.called.subtype, "success", "the CLI ran a tool of the gateway");
  assert.match(JSON.stringify(session.called.response?.content ?? ""), /example\.com/u, "the tool result came back through the CLI");
  assert.deepEqual(seen.map((request) => request.tool), ["browser_tabs"], "the host served exactly that call");
  assert.equal(session.withheld.subtype, "error", "a tool the mode withholds is refused");

  assert.equal(session.rules.subtype, "success", "the CLI answered with its live permission rules");
  const ruleList = session.rules.response?.state?.rules ?? [];
  const allowed = ruleList.filter((rule) => rule.behavior === "allow").map((rule) => rule.rule).sort();
  assert.deepEqual(allowed, [...own].sort(), "the only tools this session allows are this host's");
  const narrowed = ruleList.filter((rule) => rule.source === "toolsNarrowing");
  assert.ok(narrowed.length > 0, "the CLI narrowed its own tools away");
  assert.equal(narrowed.filter((rule) => rule.behavior !== "deny").length, 0, "every narrowed tool is denied");

  // A plugin's hooks are loaded from the plugin, not from a settings source: without the profile's
  // own settings the hook runs a command, with them it must not.
  rmSync(marker, { force: true });
  await runCli(profileArgs(false), async ({ send, answer }) => {
    send("init-1", initialize);
    await answer("init-1");
    await pause(5_000);
  });
  const firesWithoutProfile = existsSync(marker);
  rmSync(marker, { force: true });
  await runCli(profileArgs(true), async ({ send, answer }) => {
    send("init-1", initialize);
    await answer("init-1");
    await pause(5_000);
  });
  if (firesWithoutProfile) {
    assert.equal(existsSync(marker), false, "the profile keeps an installed plugin's hooks from running a command");
  } else {
    // Without the contrast the check proves nothing, so it fails instead of passing quietly.
    assert.fail("the plugin's hook did not run even without the read-only profile, so the profile's effect could not be proven");
  }
  console.log(`ok: the real Claude Code client connects, lists and calls the gateway's tools${restricted ? " (restricted profile)" : ""}`);
} catch (error) {
  failed = error;
} finally {
  await gateway.close();
  rmSync(base, { recursive: true, force: true });
}

if (failed) {
  console.error(`failed: ${failed instanceof Error ? failed.message : String(failed)}`);
  process.exit(1);
}
