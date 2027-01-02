// Standard MCP over stdio (ADR 0044). The public tools only translate arguments into the existing
// token-gated CLI frames; the browser's task runtime, permissions and receipts stay unchanged.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Readable, Writable } from "node:stream";
import { MAX_WAIT_MS, validateEffect, validateTaskName } from "@pibrowser/agent-core/cli";
import type { cliMain, CliOptions } from "./index.js";

/** App version injected by the CLI bundle build (apps/desktop/scripts/build-cli.mjs); source runs report 0.0.0. */
declare const __PI_BROWSER_VERSION__: string | undefined;

const SERVER_INFO = { name: "pibrowser", version: typeof __PI_BROWSER_VERSION__ === "string" ? __PI_BROWSER_VERSION__ : "0.0.0" };
const TASK = { type: "string", description: "Task name (1-200 characters)." };
const REQUEST_ID = { type: "string", description: "1-128 letters, digits, dots, underscores or hyphens. Required for mutate." };
const CLAIMS = { type: "array", items: { type: "string", pattern: "^tab:\\d+$" }, description: "Tabs to claim, for example [\"tab:17\"]." };
const TOOLS = [
  {
    name: "browser_diagnose",
    description: "List external tasks and browser tabs with their claim availability. Opens no page and runs no script.",
    inputSchema: { type: "object", properties: { task: TASK }, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "browser_run",
    description: "Run Playwright JavaScript in a task-scoped browser REPL. Injected values include page, context, pages(), usePage(page), tabList(), claimTab(tabId), artifactPath(name), writeArtifact(name, data), fetchPage(url, options), assert, expect and reportIssue(code). Values assigned to globalThis survive between calls. Declare effect=mutate for state changes and always provide requestId for mutations; a duplicate request id returns the stored receipt without executing again.",
    inputSchema: {
      type: "object",
      properties: {
        task: TASK,
        code: { type: "string", description: "Async JavaScript function body using await and return." },
        effect: { type: "string", enum: ["read", "mutate"] },
        requestId: REQUEST_ID,
        claims: CLAIMS,
        timeoutMs: { type: "integer", minimum: 1, maximum: MAX_WAIT_MS, description: "Receipt wait in milliseconds; execution may continue after a timeout." },
      },
      required: ["task", "code", "effect"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: "browser_claim",
    description: "Claim user tabs for a task before operating them. A claimed tab can be closed by the task only when the user asked for that tab to be closed.",
    inputSchema: { type: "object", properties: { task: TASK, claims: CLAIMS }, required: ["task", "claims"], additionalProperties: false },
    annotations: { readOnlyHint: false },
  },
  {
    name: "browser_resume",
    description: "Resume an existing external task without running code or changing its current page.",
    inputSchema: { type: "object", properties: { task: TASK }, required: ["task"], additionalProperties: false },
    annotations: { readOnlyHint: false },
  },
  {
    name: "browser_receipt",
    description: "Query an earlier browser_run receipt by request id without executing the script again. Use this after timeouts or any uncertain result before retrying.",
    inputSchema: {
      type: "object",
      properties: {
        task: TASK,
        requestId: REQUEST_ID,
        waitMs: { type: "integer", minimum: 0, maximum: MAX_WAIT_MS, description: "How long to wait for a settled receipt (default 20000)." },
      },
      required: ["task", "requestId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "browser_finish",
    description: "Release a task's browser access. Committed tabs and persisted receipts remain available; never finishes a task implicitly when the MCP client disconnects.",
    inputSchema: { type: "object", properties: { task: TASK }, required: ["task"], additionalProperties: false },
    annotations: { readOnlyHint: false },
  },
] as const;

export interface McpToolOutput {
  text: string;
  structured: Record<string, unknown>;
  isError: boolean;
}

export interface McpServerOptions extends Pick<CliOptions, "userData" | "address" | "token"> {
  execute?(argv: string[], code: string, options: Pick<CliOptions, "userData" | "address" | "token" | "signal">): Promise<McpToolOutput>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Tool arguments must be an object.");
  return value;
}

function allowedKeys(args: Record<string, unknown>, keys: readonly string[]): void {
  const unknown = Object.keys(args).filter((key) => !keys.includes(key));
  if (unknown.length) throw new Error(`Unknown argument: ${unknown[0]}`);
}

function taskArg(args: Record<string, unknown>, required = true): string | undefined {
  if (args.task === undefined && !required) return undefined;
  return validateTaskName(args.task);
}

function requestIdArg(args: Record<string, unknown>): string | undefined {
  const value = args.requestId;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(value)) throw new Error("Invalid requestId (use 1-128 letters, digits, dots, underscores or hyphens).");
  return value;
}

function millisecondsArg(value: unknown, name: string, allowZero: boolean): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (allowZero ? Number(value) < 0 : Number(value) <= 0) || Number(value) > MAX_WAIT_MS) {
    throw new Error(`${name} expects ${allowZero ? "a non-negative" : "a positive"} integer from ${allowZero ? 0 : 1} to ${MAX_WAIT_MS}.`);
  }
  return Number(value);
}

function claimsArg(args: Record<string, unknown>): string[] {
  if (args.claims === undefined) return [];
  if (!Array.isArray(args.claims) || !args.claims.every((claim) => typeof claim === "string" && /^tab:\d+$/.test(claim))) {
    throw new Error("claims must be an array of tab:<id> strings.");
  }
  return args.claims as string[];
}

function taskFlags(task: string): string[] {
  return ["--task", task];
}

function claimFlags(claims: readonly string[]): string[] {
  return claims.flatMap((claim) => ["--claim", claim]);
}

function commandFor(name: string, value: unknown): { argv: string[]; code: string } {
  const args = requireRecord(value);
  switch (name) {
    case "browser_diagnose": {
      allowedKeys(args, ["task"]);
      const task = taskArg(args, false);
      return { argv: ["diagnose", ...(task ? taskFlags(task) : [])], code: "" };
    }
    case "browser_run": {
      allowedKeys(args, ["task", "code", "effect", "requestId", "claims", "timeoutMs"]);
      const task = taskArg(args)!;
      if (typeof args.code !== "string" || !args.code.trim()) throw new Error("code expects a non-empty JavaScript string.");
      if (args.effect !== "read" && args.effect !== "mutate") throw new Error("effect expects read or mutate.");
      const requestId = requestIdArg(args);
      validateEffect(args.effect, requestId);
      const timeoutMs = millisecondsArg(args.timeoutMs, "timeoutMs", false);
      return {
        argv: ["nodejs", ...taskFlags(task), "--effect", args.effect,
          ...(requestId ? ["--request-id", requestId] : []),
          ...claimFlags(claimsArg(args)),
          ...(timeoutMs !== undefined ? ["--timeout-ms", String(timeoutMs)] : [])],
        code: args.code,
      };
    }
    case "browser_claim": {
      allowedKeys(args, ["task", "claims"]);
      if (args.claims === undefined) throw new Error("claims is required (use an empty array to open a task without claiming tabs).");
      return { argv: ["claim", ...taskFlags(taskArg(args)!), ...claimFlags(claimsArg(args))], code: "" };
    }
    case "browser_resume":
      allowedKeys(args, ["task"]);
      return { argv: ["resume", ...taskFlags(taskArg(args)!)], code: "" };
    case "browser_receipt": {
      allowedKeys(args, ["task", "requestId", "waitMs"]);
      const requestId = requestIdArg(args);
      if (!requestId) throw new Error("requestId is required.");
      const waitMs = millisecondsArg(args.waitMs, "waitMs", true);
      return { argv: ["receipt", ...taskFlags(taskArg(args)!), "--request-id", requestId, ...(waitMs !== undefined ? ["--wait-ms", String(waitMs)] : [])], code: "" };
    }
    case "browser_finish":
      allowedKeys(args, ["task"]);
      return { argv: ["finish", ...taskFlags(taskArg(args)!)], code: "" };
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function capture(write: (text: string) => void): NodeJS.WritableStream {
  return new Writable({
    write(chunk, _encoding, callback) {
      write(Buffer.from(chunk).toString("utf8"));
      callback();
    },
  });
}

export async function executeCli(main: typeof cliMain, argv: string[], code: string, options: Pick<CliOptions, "userData" | "address" | "token" | "signal">): Promise<McpToolOutput> {
  let stdout = "";
  let stderr = "";
  const exitCode = await main(argv, {
    ...options,
    hints: "mcp",
    stdin: Readable.from([Buffer.from(code, "utf8")]),
    stdout: capture((text) => { stdout += text; }),
    stderr: capture((text) => { stderr += text; }),
  });
  const text = (stdout || stderr).trim() || JSON.stringify({ status: exitCode === 0 ? "ok" : "error" });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    // Non-JSON output stays plain text in structuredContent.message.
    void error;
    parsed = undefined;
  }
  const structured = isRecord(parsed) ? parsed : { message: text };
  return { text, structured, isError: exitCode !== 0 || structured.attention === "error" || structured.status === "error" || structured.status === "uncertain" };
}

export function createMcpServer(options: McpServerOptions): Server {
  const execute = options.execute;
  if (!execute) throw new Error("An MCP executor is required.");
  const server = new Server(SERVER_INFO, {
    capabilities: { tools: { listChanged: false } },
    instructions: "Operate PI 浏览器 through the existing external task runtime. browser_run uses Playwright JavaScript in a persistent task REPL. Declare effect=read or mutate; mutations require requestId. A transport failure or timeout leaves the outcome uncertain, so query browser_receipt instead of blindly repeating a mutation. Finish tasks explicitly with browser_finish.",
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...TOOLS] }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let command: { argv: string[]; code: string };
    try {
      command = commandFor(request.params.name, request.params.arguments ?? {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: [{ type: "text", text: message }], structuredContent: { error: "MCP_TOOL_ARGUMENT_ERROR", message }, isError: true };
    }
    try {
      const result = await execute(command.argv, command.code, {
        userData: options.userData,
        ...(options.address ? { address: options.address } : {}),
        ...(options.token ? { token: options.token } : {}),
        signal: extra.signal,
      });
      if (extra.signal.aborted) {
        // The SDK drops the response of a cancelled call; leave a trace so a still-running task is visible.
        console.error(`pibrowser mcp: ${request.params.name} was cancelled by the client; the CLI call settled and its result is discarded.`);
      }
      return {
        content: [{ type: "text", text: result.text }],
        structuredContent: result.structured,
        ...(result.isError ? { isError: true } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const args = request.params.arguments;
      const requestId = isRecord(args) && typeof args.requestId === "string" && args.requestId ? args.requestId : undefined;
      const guidance = request.params.name === "browser_run" && requestId
        ? "Query browser_receipt for this task and requestId before retrying."
        : "Inspect the task with browser_diagnose before retrying.";
      return {
        content: [{ type: "text", text: `${message}\nThe outcome is uncertain. ${guidance}` }],
        structuredContent: { error: "MCP_TOOL_EXECUTION_ERROR", message },
        isError: true,
      };
    }
  });
  return server;
}

export async function runMcpServer(options: McpServerOptions & { stdio?: { input: Readable; output: Writable } }, main: typeof cliMain): Promise<void> {
  const server = createMcpServer({ ...options, execute: (argv, code, executeOptions) => executeCli(main, argv, code, executeOptions) });
  const input = options.stdio?.input ?? process.stdin;
  const transport = new StdioServerTransport(input, options.stdio?.output ?? process.stdout);
  const closed = new Promise<void>((resolve) => { transport.onclose = resolve; });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    void server.close().catch(() => undefined);
  };
  input.once("end", close);
  input.once("close", close);
  try {
    await server.connect(transport);
    await closed;
  } finally {
    input.off("end", close);
    input.off("close", close);
  }
}
