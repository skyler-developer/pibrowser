// pibrowser-cli: the external Agent entry point into PI 浏览器 (ADR 0028). JavaScript goes in
// on stdin, one JSON frame stream goes over a token-gated local socket (unix socket, or a
// Windows named pipe), JSON comes out on stdout. The CLI owns argument parsing, the endpoint
// discovery, the framing and the exit codes; every browser task runs in the browser's own task
// runtime — identical permissions to panel tasks.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_EXIT_BUSINESS,
  CLI_EXIT_OK,
  ENDPOINT_VERSION,
  exitCodeForError,
  MAX_WAIT_MS,
  readControlState,
  readEndpoint,
  validateEffect,
  validateTaskName,
  type CliEndpoint,
  type CliFrame,
  type CliErrorName,
  type CliRunEffect,
} from "@pibrowser/agent-core/cli";
import { installSkill, skillVersion, uninstallSkill } from "./skill-install.js";
import { runMcpServer } from "./mcp.js";

/** Default user data directory: the same userData path Electron derives from the app name. */
export function defaultUserData(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "PI 浏览器");
  if (platform === "darwin") return join(home, "Library", "Application Support", "PI 浏览器");
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "PI 浏览器");
}

function defaultTransport(): CliEndpoint["transport"] {
  return process.platform === "win32" ? "named_pipe" : "unix_socket";
}

export interface CliOptions {
  userData: string;
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  /** Local socket address override (tests); read from endpoint.json when absent. */
  address?: string;
  /** Token override (tests); read from endpoint.json when absent. */
  token?: string;
  /** Skill install root override (tests); defaults to ~/.agents/skills. */
  skillRoot?: string;
  /** Client wait override (tests); otherwise derived from the command's wait budget plus grace. */
  responseTimeoutMs?: number;
  /** Who reads failure hints: the shell CLI (`pibrowser-cli ...` commands) by default, or the MCP server (`browser_*` tools). */
  hints?: "cli" | "mcp";
  /** Aborts the wait for an answer (MCP client cancellation); the browser task may keep running. */
  signal?: AbortSignal;
}

export interface ParsedCommand {
  command: "diagnose" | "nodejs" | "claim" | "resume" | "receipt" | "finish" | "skill" | "help" | "ensure-running" | "mcp";
  task?: string;
  requestId?: string;
  claims: string[];
  timeoutMs?: number;
  waitMs?: number;
  /** `nodejs` only: the required read/mutate declaration; a mutation needs a request id. */
  effect?: CliRunEffect;
  skillAction?: "install" | "uninstall";
}

const COMMANDS: readonly ParsedCommand["command"][] = ["diagnose", "nodejs", "claim", "resume", "receipt", "finish", "skill", "help", "ensure-running", "mcp"];

/** Parses argv into one command. Throws a plain Error whose message is user-facing. */
export function parseArgs(argv: string[]): ParsedCommand {
  const [command, ...rest] = argv;
  // `--help`/`-h` are the usual first thing an Agent tries; all three spellings print usage.
  if (command === "--help" || command === "-h") return { command: "help", claims: [] };
  const parsed: ParsedCommand = { command: (command ?? "help") as ParsedCommand["command"], claims: [] };
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index];
    const next = rest[index + 1];
    switch (flag) {
      case "--task": {
        if (next === undefined) throw new Error("--task expects a value.");
        parsed.task = next;
        index += 1;
        break;
      }
      case "--request-id": {
        if (next === undefined) throw new Error("--request-id expects a value.");
        if (!/^[a-zA-Z0-9._-]{1,128}$/.test(next)) throw new Error("Invalid --request-id (use 1-128 letters, digits, dots, underscores or hyphens).");
        parsed.requestId = next;
        index += 1;
        break;
      }
      case "--timeout-ms": {
        if (next === undefined) throw new Error("--timeout-ms expects a value.");
        parsed.timeoutMs = Number(next);
        if (!Number.isInteger(parsed.timeoutMs) || parsed.timeoutMs <= 0 || parsed.timeoutMs > MAX_WAIT_MS) throw new Error(`--timeout-ms expects a positive number (integer from 1 to ${MAX_WAIT_MS}).`);
        index += 1;
        break;
      }
      case "--wait-ms": {
        if (next === undefined) throw new Error("--wait-ms expects a value.");
        parsed.waitMs = Number(next);
        if (!Number.isInteger(parsed.waitMs) || parsed.waitMs < 0 || parsed.waitMs > MAX_WAIT_MS) throw new Error(`--wait-ms expects a non-negative integer from 0 to ${MAX_WAIT_MS}.`);
        index += 1;
        break;
      }
      case "--effect": {
        if (next === undefined) throw new Error("--effect expects a value.");
        if (next !== "read" && next !== "mutate") throw new Error("--effect expects read or mutate.");
        parsed.effect = next;
        index += 1;
        break;
      }
      case "--claim": {
        if (next === undefined) throw new Error("--claim expects a tab:<id> value; repeat the flag to claim several.");
        parsed.claims.push(next);
        index += 1;
        break;
      }
      case "install":
      case "uninstall": {
        parsed.skillAction = flag;
        parsed.command = "skill";
        break;
      }
      case "--help":
      case "-h":
        return { command: "help", claims: [] };
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }
  if (parsed.claims.some((claim) => !/^tab:\d+$/.test(claim))) throw new Error("Claims must be repeated tab:<id> values.");
  if (parsed.task !== undefined) validateTaskName(parsed.task);
  if (!COMMANDS.includes(parsed.command)) throw new Error(`Unknown command: ${parsed.command}. Run "pibrowser-cli help" for usage.`);
  if (parsed.effect !== undefined && parsed.command !== "nodejs") throw new Error("--effect is only valid for nodejs.");
  if (parsed.effect !== undefined) validateEffect(parsed.effect, parsed.requestId);
  return parsed;
}

const DEFAULT_RECEIPT_WAIT_MS = 20_000;
const DEFAULT_ENSURE_RUNNING_TIMEOUT_MS = 20_000;
const ENSURE_POLL_INTERVAL_MS = 150;
const CLIENT_RESPONSE_GRACE_MS = 15_000;
const COMMAND_RESPONSE_TIMEOUT_MS = 30_000;
const FINISH_RESPONSE_TIMEOUT_MS = 120_000;

/** Client-side wait budget: the server's receipt wait plus room for framing, or a fixed bound for
 * commands that answer from the shell. It keeps a frozen browser from hanging the CLI forever. */
function clientTimeoutFor(parsed: ParsedCommand): number {
  if (parsed.command === "nodejs") return (parsed.timeoutMs ?? DEFAULT_RECEIPT_WAIT_MS) + CLIENT_RESPONSE_GRACE_MS;
  if (parsed.command === "receipt") return (parsed.waitMs ?? DEFAULT_RECEIPT_WAIT_MS) + CLIENT_RESPONSE_GRACE_MS;
  if (parsed.command === "finish") return FINISH_RESPONSE_TIMEOUT_MS;
  return COMMAND_RESPONSE_TIMEOUT_MS;
}

function timeoutMessage(frame: CliFrame & { type: "request"; id: number }, timeoutMs: number, hints: "cli" | "mcp" = "cli"): string {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  // MCP clients have no shell: name the MCP tools instead of pibrowser-cli commands they cannot run.
  if (hints === "mcp") {
    if (frame.command === "nodejs") {
      const next = frame.requestId !== undefined
        ? `call browser_receipt with task "${frame.task}" and requestId "${frame.requestId}"`
        : "call browser_diagnose and inspect the page";
      return `PI 浏览器 did not answer within ${seconds}s. The script may still be running; ${next} before retrying. If browser_diagnose also times out, ask the user to restart PI 浏览器.`;
    }
    if (frame.command === "receipt") {
      return `PI 浏览器 did not answer within ${seconds}s. The request may still be running; call browser_receipt again later, and ask the user to restart PI 浏览器 if browser_diagnose also times out.`;
    }
    if (frame.command === "finish") {
      return `PI 浏览器 did not answer within ${seconds}s. The task may still be stopping a running script; retry browser_finish shortly, and ask the user to restart PI 浏览器 if browser_diagnose also times out.`;
    }
    return `PI 浏览器 did not answer within ${seconds}s. It may be busy or frozen; call browser_diagnose again and ask the user to restart PI 浏览器 if it also times out.`;
  }
  if (frame.command === "nodejs") {
    const next = frame.requestId !== undefined
      ? `query its receipt with "pibrowser-cli receipt --task ${frame.task} --request-id ${frame.requestId}"`
      : `run "pibrowser-cli diagnose" and inspect the page`;
    return `PI 浏览器 did not answer within ${seconds}s. The script may still be running; ${next} before retrying. If diagnose also times out, restart PI 浏览器.`;
  }
  if (frame.command === "receipt") {
    return `PI 浏览器 did not answer within ${seconds}s. The request may still be running; retry the receipt later, and restart PI 浏览器 if "pibrowser-cli diagnose" also times out.`;
  }
  if (frame.command === "finish") {
    return `PI 浏览器 did not answer within ${seconds}s. The task may still be stopping a running script; retry finish shortly, and restart PI 浏览器 if "pibrowser-cli diagnose" also times out.`;
  }
  return `PI 浏览器 did not answer within ${seconds}s. It may be busy or frozen; run "pibrowser-cli diagnose" and restart PI 浏览器 if it also times out.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Adds `attention: "error"` to a successful nodejs/receipt response that carries error issues, so
 * callers can spot failed script outcomes without treating the CLI call itself as failed. */
function withReceiptAttention(command: string, result: unknown): unknown {
  if (command !== "nodejs" && command !== "receipt") return result;
  if (!isRecord(result) || result.status !== "ok" || !Array.isArray(result.issues)) return result;
  const hasError = result.issues.some((issue) => isRecord(issue) && issue.severity === "error");
  return hasError ? { ...result, attention: "error" } : result;
}

/** Connects, authenticates and sends one request frame; resolves with the CLI exit code. */
export function runCommand(
  endpoint: CliEndpoint,
  frame: CliFrame & { type: "request"; id: number },
  options: Pick<CliOptions, "stdout" | "stderr" | "hints" | "signal"> & { timeoutMs?: number },
): Promise<number> {
  return new Promise((resolve) => {
    const socket = connect(endpoint.address);
    const timeoutMs = options.timeoutMs ?? COMMAND_RESPONSE_TIMEOUT_MS;
    let buffer = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    const fail = (error: CliErrorName, message: string) => {
      if (settled) return;
      settled = true;
      clearTimer();
      options.signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      options.stderr.write(JSON.stringify({ error, message }) + "\n");
      resolve(exitCodeForError(error));
    };
    const onAbort = () => fail("CLI_TRANSPORT_ERROR", options.hints === "mcp"
      ? "The MCP client cancelled the call before PI 浏览器 answered; the script may still run. Do not repeat mutations; call browser_receipt or browser_diagnose to check the outcome."
      : "The call was cancelled before PI 浏览器 answered; the outcome is unknown — check the receipt or diagnose before retrying.");
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => fail("CLI_TRANSPORT_ERROR", timeoutMessage(frame, timeoutMs, options.hints)), timeoutMs);
    timer.unref();
    socket.on("error", () => fail("CLI_TRANSPORT_ERROR", "Cannot reach PI 浏览器. Is the browser running?"));
    // A clean close before the response (browser quit, or the control-plane switch turned off)
    // must fail the command, never resolve it: an unanswered request is an unknown outcome.
    socket.on("close", () => fail("CLI_TRANSPORT_ERROR", "PI 浏览器 closed the connection before answering; the outcome is unknown — do not blindly repeat mutations."));
    socket.on("connect", () => socket.write(JSON.stringify({ type: "hello", token: endpoint.token }) + "\n"));
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        let parsed: CliFrame;
        try {
          parsed = JSON.parse(line) as CliFrame;
        } catch (error) {
          // A malformed frame is a transport failure, not a silent skip.
          void error;
          return fail("CLI_TRANSPORT_ERROR", "PI 浏览器 sent an unreadable response; the outcome is unknown — do not blindly repeat mutations.");
        }
        if (parsed.type === "hello.result") {
          if (!parsed.ok) return fail("CLI_UNAUTHORIZED", options.hints === "mcp"
            ? "Authentication rejected: ask the user to restart PI 浏览器 so it can re-issue the endpoint token, then retry."
            : "Authentication rejected: start PI 浏览器 once so it can re-issue the endpoint token.");
          socket.write(JSON.stringify(frame) + "\n");
          return;
        }
        if (parsed.type === "response") {
          if (settled) return;
          // The close event that follows this deliberate end() is not a transport failure.
          settled = true;
          clearTimer();
          options.signal?.removeEventListener("abort", onAbort);
          socket.end();
          options.stdout.write(JSON.stringify(parsed.ok ? withReceiptAttention(frame.command, parsed.result) : { error: parsed.error, message: parsed.message }) + "\n");
          resolve(parsed.ok ? CLI_EXIT_OK : exitCodeForError(parsed.error));
          return;
        }
      }
    });
  });
}

/** Loads the endpoint from userData, mapping missing/stale files to the friendly CLI errors. */
export function loadEndpoint(userData: string, overrides: Pick<CliOptions, "address" | "token" | "hints">): CliEndpoint {
  // Test seams with a full endpoint bypass discovery entirely.
  if (overrides.address && overrides.token) {
    return { address: overrides.address, token: overrides.token, browserPid: 0, generation: "", transport: defaultTransport(), version: ENDPOINT_VERSION };
  }
  let endpoint: CliEndpoint;
  try {
    endpoint = readEndpoint(userData);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const state = readControlState(userData);
      const running = state !== null && processAlive(state.browserPid);
      if (running && state.enabled === false) {
        throw new EndpointError("CLI_CONTROL_PLANE_OFF", overrides.hints === "mcp"
          ? "PI 浏览器 is running, but the external Agent CLI switch is off. Ask the user to turn it on in Settings → AI and Agent → External agent CLI, then retry."
          : "PI 浏览器 is running, but the external Agent CLI switch is off. Turn it on in Settings → AI and Agent → External agent CLI, then retry.");
      }
      if (running && state.enabled === true) {
        throw new EndpointError("CLI_ENDPOINT_MISSING", overrides.hints === "mcp"
          ? "PI 浏览器 is running but has not published its CLI endpoint yet. Ask the user to wait a moment or restart PI 浏览器, then retry."
          : "PI 浏览器 is running but has not published its CLI endpoint yet. Wait a moment or restart PI 浏览器, then retry.");
      }
      if (overrides.hints === "mcp") {
        throw new EndpointError("CLI_ENDPOINT_MISSING", "PI 浏览器 is not running. Ask the user to start it with the external Agent CLI switch on in Settings → AI and Agent → External agent CLI, then retry.");
      }
      throw new EndpointError("CLI_ENDPOINT_MISSING", "PI 浏览器 is not running. Start it (pibrowser-cli ensure-running starts it and waits), then retry. If PI_BROWSER_USER_DATA is set, confirm it matches the running browser's data folder.");
    }
    throw new EndpointError("CLI_ENDPOINT_STALE", overrides.hints === "mcp"
      ? "Endpoint metadata is unreadable. Ask the user to restart PI 浏览器, then retry."
      : "Endpoint metadata is unreadable. Restart PI 浏览器, then retry.");
  }
  if (overrides.address) return { ...endpoint, address: overrides.address };
  if (overrides.token) return { ...endpoint, token: overrides.token };
  return endpoint;
}

export class EndpointError extends Error {
  readonly code: CliErrorName;

  constructor(code: CliErrorName, message: string) {
    super(message);
    this.code = code;
  }
}

/** Whether the recorded browser pid is still alive (EPERM means it exists but belongs to someone else). */
function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Full CLI main: parse args, load the endpoint, dispatch one command. Returns the exit code. */
export async function cliMain(argv: string[], options: CliOptions): Promise<number> {
  let parsed: ParsedCommand;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    options.stderr.write(`pibrowser-cli: ${(error as Error).message}\n`);
    return CLI_EXIT_BUSINESS;
  }
  if (parsed.command === "help") {
    options.stdout.write(USAGE);
    return CLI_EXIT_OK;
  }
  if (parsed.command === "mcp") {
    await runMcpServer(options, cliMain);
    return CLI_EXIT_OK;
  }
  if (parsed.command === "skill") {
    const source = join(dirname(fileURLToPath(import.meta.url)), "../skill");
    const root = options.skillRoot;
    if (parsed.skillAction === "install") {
      const destination = installSkill({ source, ...(root ? { root } : {}) });
      options.stdout.write(JSON.stringify({ installed: destination, version: skillVersion(source) }) + "\n");
      return CLI_EXIT_OK;
    }
    const removed = uninstallSkill(root);
    options.stdout.write(JSON.stringify({ removed }) + "\n");
    return CLI_EXIT_OK;
  }
  if (parsed.command === "ensure-running") {
    return ensureRunning(parsed, options);
  }
  if (parsed.command === "nodejs" && !parsed.task) {
    options.stderr.write("pibrowser-cli: nodejs requires --task NAME.\n");
    return CLI_EXIT_BUSINESS;
  }
  if (parsed.command === "nodejs" && parsed.effect === undefined) {
    options.stderr.write("pibrowser-cli: nodejs requires --effect read or mutate.\n");
    return CLI_EXIT_BUSINESS;
  }
  if (parsed.command === "receipt" && !parsed.requestId) {
    options.stderr.write("pibrowser-cli: receipt requires --request-id ID.\n");
    return CLI_EXIT_BUSINESS;
  }
  if (["claim", "resume", "receipt", "finish"].includes(parsed.command) && !parsed.task) {
    options.stderr.write(`pibrowser-cli: ${parsed.command} requires --task NAME.\n`);
    return CLI_EXIT_BUSINESS;
  }
  let endpoint: CliEndpoint;
  try {
    endpoint = loadEndpoint(options.userData, options);
  } catch (error) {
    if (error instanceof EndpointError) {
      options.stderr.write(JSON.stringify({ error: error.code, message: error.message }) + "\n");
      return exitCodeForError(error.code);
    }
    throw error;
  }
  const frame = frameFor(parsed, await readStdin(options.stdin, parsed.command));
  return await runCommand(endpoint, frame, {
    stdout: options.stdout,
    stderr: options.stderr,
    ...(options.hints ? { hints: options.hints } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    timeoutMs: options.responseTimeoutMs ?? clientTimeoutFor(parsed),
  });
}

/** Starts PI 浏览器 through the launcher's app target and waits until its CLI endpoint is live. */
async function ensureRunning(parsed: ParsedCommand, options: CliOptions): Promise<number> {
  const timeoutMs = parsed.timeoutMs ?? DEFAULT_ENSURE_RUNNING_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const fail = (error: EndpointError) => {
    options.stderr.write(JSON.stringify({ error: error.code, message: error.message }) + "\n");
    return exitCodeForError(error.code);
  };
  const ready = (endpoint: CliEndpoint, started: boolean) => {
    options.stdout.write(JSON.stringify({ ready: true, started, browserPid: endpoint.browserPid }) + "\n");
    return CLI_EXIT_OK;
  };
  // A stale endpoint file left by a dead browser counts as absent; only a live browser pid is ready.
  const liveEndpoint = (): CliEndpoint | null => {
    if (options.address && options.token) {
      return { address: options.address, token: options.token, browserPid: 0, generation: "", transport: defaultTransport(), version: ENDPOINT_VERSION };
    }
    let endpoint: CliEndpoint;
    try {
      endpoint = readEndpoint(options.userData);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new EndpointError("CLI_ENDPOINT_STALE", "Endpoint metadata is unreadable. Restart PI 浏览器, then retry.");
    }
    return processAlive(endpoint.browserPid) ? endpoint : null;
  };
  const controlOff = (message: string) => new EndpointError("CLI_CONTROL_PLANE_OFF", message);
  try {
    const existing = liveEndpoint();
    if (existing) return ready(existing, false);
    const state = readControlState(options.userData);
    const stateAlive = state !== null && processAlive(state.browserPid);
    if (stateAlive && state.enabled === false) {
      throw controlOff("PI 浏览器 is running, but the external Agent CLI switch is off. Turn it on in Settings → AI and Agent → External agent CLI, then retry.");
    }
    if (!(stateAlive && state.enabled === true)) {
      await launchApp();
    }
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, ENSURE_POLL_INTERVAL_MS));
      const current = readControlState(options.userData);
      if (current !== null && processAlive(current.browserPid) && current.enabled === false) {
        throw controlOff("PI 浏览器 started, but the external Agent CLI switch is off. Turn it on in Settings → AI and Agent → External agent CLI, then retry.");
      }
      const endpoint = liveEndpoint();
      if (endpoint) return ready(endpoint, true);
    }
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    throw new EndpointError("CLI_ENDPOINT_MISSING", `PI 浏览器 did not publish its CLI endpoint within ${seconds}s. Check that the app opened and the external Agent CLI switch is on, then retry.`);
  } catch (error) {
    if (error instanceof EndpointError) return fail(error);
    throw error;
  }
}

/** Launches the app the installed launcher points at; the launcher exports its executable and, in development, its app directory. */
async function launchApp(): Promise<void> {
  const executable = process.env.PI_BROWSER_APP_EXECUTABLE;
  if (!executable) {
    throw new EndpointError("CLI_APP_NOT_INSTALLED", "Cannot find the PI 浏览器 application to start it. Start PI 浏览器 manually, or run this command through the pibrowser-cli launcher the app installs (Settings → AI and Agent → External agent CLI).");
  }
  if (!existsSync(executable)) {
    throw new EndpointError("CLI_APP_NOT_INSTALLED", `PI 浏览器 executable not found at ${executable}. Reinstall PI 浏览器, or turn the external Agent CLI switch off and on to refresh the launcher.`);
  }
  const appPath = process.env.PI_BROWSER_APP_PATH;
  if (appPath !== undefined && !existsSync(appPath)) {
    throw new EndpointError("CLI_APP_NOT_INSTALLED", `PI 浏览器 app directory not found at ${appPath}. Turn the external Agent CLI switch off and on to refresh the launcher.`);
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = appPath !== undefined ? [appPath] : [];
  try {
    const child = spawn(executable, args, { detached: true, stdio: "ignore", env });
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", () => resolve());
    });
    child.unref();
  } catch (error) {
    throw new EndpointError("CLI_APP_NOT_INSTALLED", `Cannot start PI 浏览器: ${(error as Error).message}`);
  }
}

/** Reads the whole stdin for nodejs; other commands never consume stdin. */
async function readStdin(stdin: NodeJS.ReadableStream, command: ParsedCommand["command"]): Promise<string> {
  if (command !== "nodejs") return "";
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

let nextFrameId = 1;

function frameFor(parsed: ParsedCommand, code: string): CliFrame & { type: "request"; id: number } {
  const id = nextFrameId++;
  switch (parsed.command) {
    case "diagnose":
      return { type: "request", command: "diagnose", id, ...(parsed.task ? { task: parsed.task } : {}) };
    case "nodejs":
      return { type: "request", command: "nodejs", id, task: parsed.task!, requestId: parsed.requestId, effect: parsed.effect!, claims: parsed.claims, code, timeoutMs: parsed.timeoutMs };
    case "claim":
      return { type: "request", command: "claim", id, task: parsed.task!, claims: parsed.claims };
    case "resume":
      return { type: "request", command: "resume", id, task: parsed.task! };
    case "receipt":
      return { type: "request", command: "receipt", id, task: parsed.task!, requestId: parsed.requestId!, waitMs: parsed.waitMs };
    case "finish":
      return { type: "request", command: "finish", id, task: parsed.task! };
    default:
      throw new Error(`Unsupported command: ${parsed.command}`);
  }
}

const USAGE = `usage: pibrowser-cli <command> [options]
  ensure-running [--timeout-ms MS]
  diagnose [--task NAME]
  nodejs --task NAME --effect read|mutate [--request-id ID] [--claim tab:ID]... [--timeout-ms MS]   (script on stdin)
  claim --task NAME --claim tab:ID
  resume --task NAME
  receipt --task NAME --request-id ID [--wait-ms MS]
  finish --task NAME
  skill install | uninstall
  mcp
  help | --help | -h

Standard MCP clients can connect with command \`pibrowser-cli mcp\` (stdio transport). The server
offers browser_diagnose, browser_run, browser_claim, browser_resume, browser_receipt and
browser_finish over the same authenticated control plane; it opens no HTTP or debugging port.

Quick start. A script is Playwright JavaScript read from stdin; one JSON receipt is written to stdout:

pibrowser-cli nodejs --task "Read example" --effect read <<'JS'
await page.goto("https://example.com/", { waitUntil: "domcontentloaded" });
return { title: await page.title(), url: page.url() };
JS

The first script of a task starts with one blank task page as \`page\`; pass --claim tab:ID (the
number diagnose prints as tab-17) to start it in a tab the user already has open instead, which
claims that tab first and opens no blank page. \`page\`, the other injected values and properties
set on \`globalThis\` survive between the task's calls; plain variables do not.
Injected in every script: browser, context, page, pages(), usePage(page), tabList(), claimTab(tabId),
artifactPath(name), writeArtifact(name, data), fetchPage(url, options), assert, expect,
reportIssue(code), agentLabel(text), setPageRole(role, optionalPage), settleToOriginal(optionalPage).
\`await tabList()\` returns \`{ tabs: [{ url, title, role, original, tabId?, claimable?, reason? }] }\`;
tabs outside the task carry tabId and whether claimTab may lend them. A claimed tab is the task's
while the claim holds: \`page.close()\` on it closes the tab, so close one only when the user asked
for that tab to be closed.

A script that clicks, fills or submits runs with --effect mutate --request-id ID; sending the same
ID again returns the stored receipt instead of running again. Exit 0 means a receipt arrived: read
its status, attention, issues and value before treating the run as successful.

A task page that never showed anything — the blank page a task starts with, or a page whose first
navigation never committed — is closed when the task ends; every page that committed a document
stays in the window.

The full guide (receipt fields, recovery, examples) ships as a skill: run \`pibrowser-cli skill
install\`, then read SKILL.md in the directory it prints. Automation goes through this CLI only; the
browser's debugging port is not an automation entry.
`;
