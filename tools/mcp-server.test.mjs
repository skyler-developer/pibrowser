import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PassThrough } from "node:stream";

register("./ts-resolve.mjs", import.meta.url);
const { createMcpServer, executeCli, runMcpServer } = await import("../packages/cli/src/mcp.ts");
const { cliMain } = await import("../packages/cli/src/index.ts");

async function withClient(execute, run) {
  const server = createMcpServer({ userData: "/unused", execute });
  const client = new Client({ name: "mcp-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try { await run(client); } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

test("an official client initializes and discovers the six task tools", async () => {
  await withClient(async () => { throw new Error("not called"); }, async (client) => {
    assert.equal(client.getServerVersion().name, "pibrowser");
    assert.match(client.getInstructions(), /query browser_receipt/);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), [
      "browser_diagnose", "browser_run", "browser_claim", "browser_resume", "browser_receipt", "browser_finish",
    ]);
    assert.equal(tools.find((tool) => tool.name === "browser_diagnose").annotations.readOnlyHint, true);
    assert.deepEqual(tools.find((tool) => tool.name === "browser_run").inputSchema.required, ["task", "code", "effect"]);
  });
});

test("tool calls preserve CLI arguments, code, structured JSON and endpoint selection", async () => {
  const calls = [];
  await withClient(async (argv, code, options) => {
    calls.push({ argv, code, options });
    const structured = { status: "ok", value: { title: "Fixture" } };
    return { text: JSON.stringify(structured), structured, isError: false };
  }, async (client) => {
    const result = await client.callTool({ name: "browser_run", arguments: {
      task: "Read fixture", code: "return { title: await page.title() };", effect: "mutate",
      requestId: "read-1", claims: ["tab:17", "tab:42"], timeoutMs: 30000,
    } });
    assert.equal(result.structuredContent.status, "ok");
    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].type, "text");
    await client.callTool({ name: "browser_diagnose", arguments: {} });
    await client.callTool({ name: "browser_claim", arguments: { task: "Read fixture", claims: ["tab:9"] } });
    await client.callTool({ name: "browser_resume", arguments: { task: "Read fixture" } });
    await client.callTool({ name: "browser_receipt", arguments: { task: "Read fixture", requestId: "read-1", waitMs: 0 } });
    await client.callTool({ name: "browser_finish", arguments: { task: "Read fixture" } });
  });
  assert.deepEqual({ ...calls[0], options: { ...calls[0].options, signal: undefined } }, {
    argv: ["nodejs", "--task", "Read fixture", "--effect", "mutate", "--request-id", "read-1", "--claim", "tab:17", "--claim", "tab:42", "--timeout-ms", "30000"],
    code: "return { title: await page.title() };",
    options: { userData: "/unused", signal: undefined },
  });
  assert.ok(calls.every((call) => call.options.signal instanceof AbortSignal), "every tool call passes the request's abort signal");
  assert.deepEqual(calls.slice(1).map((call) => call.argv), [
    ["diagnose"],
    ["claim", "--task", "Read fixture", "--claim", "tab:9"],
    ["resume", "--task", "Read fixture"],
    ["receipt", "--task", "Read fixture", "--request-id", "read-1", "--wait-ms", "0"],
    ["finish", "--task", "Read fixture"],
  ]);
});

test("invalid arguments and business failures are tool errors, never silent success", async () => {
  let calls = 0;
  await withClient(async () => {
    calls++;
    return { text: "fixture failed", structured: { error: "CLI_BUSINESS_ERROR", message: "fixture failed" }, isError: true };
  }, async (client) => {
    const missingId = await client.callTool({ name: "browser_run", arguments: { task: "Mutation", code: "click()", effect: "mutate" } });
    assert.equal(missingId.isError, true);
    assert.equal(missingId.structuredContent.error, "MCP_TOOL_ARGUMENT_ERROR");
    assert.match(missingId.content[0].text, /request id/i);
    const invalidClaims = await client.callTool({ name: "browser_claim", arguments: { task: "Mutation", claims: ["window:1"] } });
    assert.equal(invalidClaims.isError, true);
    assert.equal(calls, 0);
    const failure = await client.callTool({ name: "browser_diagnose", arguments: {} });
    assert.equal(failure.isError, true);
    assert.equal(failure.structuredContent.error, "CLI_BUSINESS_ERROR");
    assert.equal(calls, 1);
  });
});

test("executor failures stay distinct from argument errors and request receipt review", async () => {
  await withClient(async () => { throw new Error("socket lost"); }, async (client) => {
    const diagnose = await client.callTool({ name: "browser_diagnose", arguments: {} });
    assert.equal(diagnose.isError, true);
    assert.equal(diagnose.structuredContent.error, "MCP_TOOL_EXECUTION_ERROR");
    assert.match(diagnose.content[0].text, /browser_diagnose before retrying/);
    assert.doesNotMatch(diagnose.content[0].text, /browser_receipt/);
    const run = await client.callTool({ name: "browser_run", arguments: { task: "Mutation", effect: "mutate", requestId: "mutate-1", code: "return 1;" } });
    assert.match(run.content[0].text, /browser_receipt for this task and requestId/);
  });
});

test("the CLI adapter captures stdout and stderr instead of leaking frames into MCP stdout", async () => {
  let script = "";
  let hints;
  const result = await executeCli(async (_argv, options) => {
    hints = options.hints;
    for await (const chunk of options.stdin) script += chunk.toString();
    options.stdout.write(JSON.stringify({ status: "ok", attention: "error", issues: [{ severity: "error" }] }) + "\n");
    return 0;
  }, ["nodejs"], "return 42;", { userData: "/unused" });
  assert.equal(hints, "mcp");
  assert.equal(script, "return 42;");
  assert.equal(result.structured.attention, "error");
  assert.equal(result.isError, true);
  const failure = await executeCli(async (_argv, options) => {
    options.stderr.write(JSON.stringify({ error: "CLI_TRANSPORT_ERROR", message: "offline" }) + "\n");
    return 2;
  }, ["diagnose"], "", { userData: "/unused" });
  assert.equal(failure.structured.error, "CLI_TRANSPORT_ERROR");
  assert.equal(failure.isError, true);
});

test("stdin EOF closes the server and settles the stdio command", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = runMcpServer({ userData: "/unused", stdio: { input, output }, execute: async () => {
    throw new Error("not called");
  } });
  input.end();
  await Promise.race([
    done,
    new Promise((_, reject) => setTimeout(() => reject(new Error("MCP server did not close on stdin EOF")), 500)),
  ]);
});

test("stream close with or without an error also settles and removes listeners", async () => {
  for (const error of [undefined, new Error("client gone")]) {
    const input = new PassThrough();
    const output = new PassThrough();
    const done = runMcpServer({ userData: "/unused", stdio: { input, output }, execute: async () => {
      throw new Error("not called");
    } });
    input.destroy(error);
    await Promise.race([
      done,
      new Promise((_, reject) => setTimeout(() => reject(new Error("MCP server did not close on stream close")), 500)),
    ]);
    assert.equal(input.listenerCount("end"), 0);
    assert.equal(input.listenerCount("close"), 0);
  }
});

test("error and uncertain receipts keep isError even when the CLI received them successfully", async () => {
  for (const status of ["error", "uncertain"]) {
    const result = await executeCli(async (_argv, options) => {
      options.stdout.write(JSON.stringify({ status, message: "inspect before retrying" }) + "\n");
      return 0;
    }, ["receipt"], "", { userData: "/unused" });
    assert.equal(result.structured.status, status);
    assert.equal(result.isError, true);
  }
});

test("browser_diagnose forwards an optional task as the CLI --task flag", async () => {
  const calls = [];
  await withClient(async (argv) => {
    calls.push(argv);
    return { text: "{}", structured: { status: "ok" }, isError: false };
  }, async (client) => {
    await client.callTool({ name: "browser_diagnose", arguments: {} });
    await client.callTool({ name: "browser_diagnose", arguments: { task: "Research" } });
  });
  assert.deepEqual(calls, [["diagnose"], ["diagnose", "--task", "Research"]]);
});

test("out-of-range milliseconds are rejected as argument errors before any CLI call", async () => {
  let calls = 0;
  await withClient(async () => {
    calls++;
    return { text: "{}", structured: { status: "ok" }, isError: false };
  }, async (client) => {
    for (const args of [
      { task: "T", code: "return 1;", effect: "read", timeoutMs: 0 },
      { task: "T", code: "return 1;", effect: "read", timeoutMs: 200001 },
      { task: "T", code: "return 1;", effect: "read", timeoutMs: 1.5 },
    ]) {
      const result = await client.callTool({ name: "browser_run", arguments: args });
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent.error, "MCP_TOOL_ARGUMENT_ERROR");
    }
    const negativeWait = await client.callTool({ name: "browser_receipt", arguments: { task: "T", requestId: "r", waitMs: -1 } });
    assert.equal(negativeWait.structuredContent.error, "MCP_TOOL_ARGUMENT_ERROR");
    assert.equal(calls, 0);
  });
});

test("a cancelled call aborts the CLI wait through the signal passed to execute", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  let executeSignal;
  let releaseExecute;
  const executeSettled = new Promise((resolve) => { releaseExecute = resolve; });
  let observeAbort;
  const aborted = new Promise((resolve) => { observeAbort = resolve; });
  const server = createMcpServer({ userData: "/unused", execute: async (_argv, _code, options) => {
    executeSignal = options.signal;
    options.signal.addEventListener("abort", observeAbort, { once: true });
    await executeSettled;
    return { text: "{}", structured: { status: "ok" }, isError: false };
  } });
  const client = new Client({ name: "mcp-cancel-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const controller = new AbortController();
    const call = client.callTool({ name: "browser_diagnose", arguments: {} }, undefined, { signal: controller.signal }).catch((error) => error);
    const started = Date.now() + 500;
    while (!executeSignal) {
      if (Date.now() > started) assert.fail("execute was never called");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    controller.abort();
    await Promise.race([
      aborted,
      new Promise((_, reject) => setTimeout(() => reject(new Error("the execute signal was not aborted")), 500)),
    ]);
    assert.equal(executeSignal.aborted, true);
    releaseExecute();
    await call;
    const loggedDeadline = Date.now() + 500;
    while (logged.mock.callCount() === 0) {
      if (Date.now() > loggedDeadline) assert.fail("the cancelled call left no log line");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(logged.mock.callCount(), 1, "a cancelled call leaves one visible log line");
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
});

test("executeCli runs the real CLI and reports a missing endpoint with MCP wording", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-mcp-missing-"));
  try {
    const result = await executeCli(cliMain, ["diagnose"], "", { userData });
    assert.equal(result.isError, true);
    assert.equal(result.structured.error, "CLI_ENDPOINT_MISSING");
    assert.match(result.text, /Ask the user to start it/);
    assert.doesNotMatch(result.text, /pibrowser-cli/);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
