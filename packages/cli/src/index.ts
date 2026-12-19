// pibrowser-cli: the external Agent entry point into PI 浏览器 (ADR 0028). JavaScript goes in
// on stdin, one JSON frame stream goes over a token-gated unix socket, JSON comes out on stdout.
// The CLI owns argument parsing, the endpoint discovery, the framing and the exit codes; every
// browser task runs in the browser's own task runtime — identical permissions to panel tasks.

import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_EXIT_BUSINESS,
  CLI_EXIT_OK,
  ENDPOINT_VERSION,
  exitCodeForError,
  readEndpoint,
  validateTaskName,
  type CliEndpoint,
  type CliFrame,
  type CliErrorName,
} from "@pibrowser/agent-core/cli";
import { installSkill, skillVersion, uninstallSkill } from "./skill-install.js";

/** Default user data directory: the same userData path Electron derives from the app name. */
export function defaultUserData(): string {
  return join(homedir(), "Library", "Application Support", "PI 浏览器");
}

export interface CliOptions {
  userData: string;
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  /** Unix socket address override (tests); read from endpoint.json when absent. */
  address?: string;
  /** Token override (tests); read from endpoint.json when absent. */
  token?: string;
  /** Skill install root override (tests); defaults to ~/.agents/skills. */
  skillRoot?: string;
}

export interface ParsedCommand {
  command: "diagnose" | "nodejs" | "claim" | "resume" | "receipt" | "finish" | "skill" | "help";
  task?: string;
  requestId?: string;
  claims: string[];
  timeoutMs?: number;
  waitMs?: number;
  discard: boolean;
  skillAction?: "install" | "uninstall";
}

/** Parses argv into one command. Throws a plain Error whose message is user-facing. */
export function parseArgs(argv: string[]): ParsedCommand {
  const [command, ...rest] = argv;
  const parsed: ParsedCommand = { command: (command ?? "help") as ParsedCommand["command"], claims: [], discard: false };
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
        parsed.requestId = next;
        index += 1;
        break;
      }
      case "--timeout-ms": {
        if (next === undefined) throw new Error("--timeout-ms expects a value.");
        parsed.timeoutMs = Number(next);
        if (!Number.isFinite(parsed.timeoutMs!) || parsed.timeoutMs! <= 0) throw new Error("--timeout-ms expects a positive number.");
        index += 1;
        break;
      }
      case "--wait-ms": {
        if (next === undefined) throw new Error("--wait-ms expects a value.");
        parsed.waitMs = Number(next);
        if (!Number.isFinite(parsed.waitMs!) || parsed.waitMs! < 0) throw new Error("--wait-ms expects a non-negative number.");
        index += 1;
        break;
      }
      case "--claim": {
        if (next === undefined) throw new Error("--claim expects a tab:<id> value; repeat the flag to claim several.");
        parsed.claims.push(next);
        index += 1;
        break;
      }
      case "--discard": {
        parsed.discard = true;
        break;
      }
      case "install":
      case "uninstall": {
        parsed.skillAction = flag;
        parsed.command = "skill";
        break;
      }
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }
  if (parsed.claims.some((claim) => !/^tab:\d+$/.test(claim))) throw new Error("Claims must be repeated tab:<id> values.");
  if (parsed.task !== undefined) validateTaskName(parsed.task);
  return parsed;
}

/** Connects, authenticates and sends one request frame; resolves with the CLI exit code. */
export function runCommand(endpoint: CliEndpoint, frame: CliFrame & { type: "request"; id: number }, options: Pick<CliOptions, "stdout" | "stderr">): Promise<number> {
  return new Promise((resolve) => {
    const socket = connect(endpoint.address);
    let buffer = "";
    let settled = false;
    const fail = (error: CliErrorName, message: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      options.stderr.write(JSON.stringify({ error, message }) + "\n");
      resolve(exitCodeForError(error));
    };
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
        const parsed = JSON.parse(line) as CliFrame;
        if (parsed.type === "hello.result") {
          if (!parsed.ok) return fail("CLI_UNAUTHORIZED", "Authentication rejected: start PI 浏览器 once so it can re-issue the endpoint token.");
          socket.write(JSON.stringify(frame) + "\n");
          return;
        }
        if (parsed.type === "response") {
          if (settled) return;
          // The close event that follows this deliberate end() is not a transport failure.
          settled = true;
          socket.end();
          options.stdout.write(JSON.stringify(parsed.ok ? parsed.result : { error: parsed.error, message: parsed.message }) + "\n");
          resolve(parsed.ok ? CLI_EXIT_OK : exitCodeForError(parsed.error));
          return;
        }
      }
    });
  });
}

/** Loads the endpoint from userData, mapping missing/stale files to the friendly CLI errors. */
export function loadEndpoint(userData: string, overrides: Pick<CliOptions, "address" | "token">): CliEndpoint {
  // Test seams with a full endpoint bypass discovery entirely.
  if (overrides.address && overrides.token) {
    return { address: overrides.address, token: overrides.token, browserPid: 0, generation: "", transport: "unix_socket", version: ENDPOINT_VERSION };
  }
  let endpoint: CliEndpoint;
  try {
    endpoint = readEndpoint(userData);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new EndpointError("CLI_ENDPOINT_MISSING", "PI 浏览器 is not running. Start it, then retry.");
    }
    throw new EndpointError("CLI_ENDPOINT_STALE", "Endpoint metadata is unreadable. Restart PI 浏览器, then retry.");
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
  if (parsed.command === "nodejs" && !parsed.task) {
    options.stderr.write("pibrowser-cli: nodejs requires --task NAME.\n");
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
  return await runCommand(endpoint, frame, options);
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
      return { type: "request", command: "nodejs", id, task: parsed.task!, requestId: parsed.requestId, claims: parsed.claims, code, timeoutMs: parsed.timeoutMs };
    case "claim":
      return { type: "request", command: "claim", id, task: parsed.task!, claims: parsed.claims };
    case "resume":
      return { type: "request", command: "resume", id, task: parsed.task! };
    case "receipt":
      return { type: "request", command: "receipt", id, task: parsed.task!, requestId: parsed.requestId!, waitMs: parsed.waitMs };
    case "finish":
      return { type: "request", command: "finish", id, task: parsed.task!, ...(parsed.discard ? { discard: true } : {}) };
    default:
      throw new Error(`Unsupported command: ${parsed.command}`);
  }
}

const USAGE = `usage: pibrowser-cli <command> [options]
  diagnose [--task NAME]
  nodejs --task NAME [--request-id ID] [--claim tab:ID]... [--timeout-ms MS]   (script on stdin)
  claim --task NAME --claim tab:ID
  resume --task NAME
  receipt --task NAME --request-id ID [--wait-ms MS]
  finish --task NAME [--discard]   (--discard is not implemented yet; the scene is always kept)
`;
