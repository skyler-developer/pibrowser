// External Agent CLI protocol (ADR 0028): the frame types shared by the desktop control plane
// and pibrowser-cli, plus the endpoint.json reading the CLI does. Electron-free; the desktop
// side owns writing endpoint.json (apps/desktop/src/main/cli-endpoint.ts — same contract, no
// cross-package value import), the CLI side owns the framing.

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Endpoint metadata version; bumped on any field rename or semantic change. */
export const ENDPOINT_VERSION = 1;
/** Directory holding endpoint.json, relative to the user data directory. */
export const ENDPOINT_DIR = "LocalAgent";
/** File name inside ENDPOINT_DIR. */
export const ENDPOINT_FILE = "endpoint.json";
/** File name inside ENDPOINT_DIR telling the CLI whether the control-plane switch is on. */
export const CONTROL_STATE_FILE = "control-plane.json";
/** Upper bound for wait_ms / --wait-ms / --timeout-ms / MCP timeoutMs / waitMs, shared by the task REPL and the CLI. */
export const MAX_WAIT_MS = 200_000;

export interface CliControlState {
  enabled: boolean;
  browserPid: number;
}

/** Local transport carrying the control plane: a unix socket on macOS/Linux, a Windows named pipe. */
export type CliTransport = "unix_socket" | "named_pipe";

export interface CliEndpoint {
  address: string;
  browserPid: number;
  generation: string;
  token: string;
  transport: CliTransport;
  version: number;
}

/** What a `nodejs` run declares it does: read-only, or a mutation that needs a request id. */
export type CliRunEffect = "read" | "mutate";

export type CliFrame =
  | { type: "hello"; token: string }
  | { type: "hello.result"; ok: true }
  | { type: "hello.result"; ok: false; error: string }
  | { type: "request"; command: "diagnose"; id: number; task?: string }
  | { type: "request"; command: "nodejs"; id: number; task: string; requestId?: string; effect: CliRunEffect; claims?: string[]; code: string; timeoutMs?: number }
  | { type: "request"; command: "claim"; id: number; task: string; claims: string[] }
  | { type: "request"; command: "resume"; id: number; task: string }
  | { type: "request"; command: "receipt"; id: number; task: string; requestId: string; waitMs?: number }
  | { type: "request"; command: "finish"; id: number; task: string }
  | { type: "response"; id: number; ok: true; result: unknown }
  | { type: "response"; id: number; ok: false; error: CliErrorName; message: string };

export type CliErrorName =
  | "CLI_ENDPOINT_MISSING"
  | "CLI_ENDPOINT_STALE"
  | "CLI_CONTROL_PLANE_OFF"
  | "CLI_APP_NOT_INSTALLED"
  | "CLI_UNAUTHORIZED"
  | "CLI_INVALID_ARGUMENT"
  | "CLI_INTERNAL_ERROR"
  | "CLI_TRANSPORT_ERROR";

/** CLI exit codes: 0 business success (including error receipts), 1 business refusal, 2 transport. */
export const CLI_EXIT_OK = 0;
export const CLI_EXIT_BUSINESS = 1;
export const CLI_EXIT_TRANSPORT = 2;

export function exitCodeForError(error: CliErrorName): number {
  return error === "CLI_ENDPOINT_MISSING" || error === "CLI_ENDPOINT_STALE" || error === "CLI_CONTROL_PLANE_OFF" || error === "CLI_APP_NOT_INSTALLED" || error === "CLI_UNAUTHORIZED" || error === "CLI_TRANSPORT_ERROR"
    ? CLI_EXIT_TRANSPORT
    : CLI_EXIT_BUSINESS;
}

/** Repeated tab:<id> claim values, e.g. ["tab:17", "tab:42"]. */
export function validateClaims(claims: unknown): string[] {
  if (claims === undefined) return [];
  if (!Array.isArray(claims) || !claims.every((claim) => typeof claim === "string" && /^tab:\d+$/.test(claim))) {
    throw new Error("Claims must be repeated tab:<id> values.");
  }
  return claims as string[];
}

/** Task name: non-empty, at most 200 characters, and never a bare `.` or `..` path segment. */
export function validateTaskName(task: unknown): string {
  if (typeof task !== "string" || !task.trim() || task.length > 200) throw new Error("Provide a task name of at most 200 characters.");
  if (task === "." || task === "..") throw new Error("A task name cannot be '.' or '..'.");
  return task;
}

/** Checks a `nodejs` frame's declared effect: every run declares read or mutate explicitly, and a
 * mutation must carry a request id, the same rule BrowserRepl.run enforces. */
export function validateEffect(effect: unknown, requestId: unknown): void {
  if (effect !== "read" && effect !== "mutate") throw new Error("Declare effect as read or mutate.");
  if (effect === "mutate" && (typeof requestId !== "string" || requestId.length === 0)) {
    throw new Error("Mutating runs require an explicit request id (--request-id).");
  }
}

/** Reads endpoint.json; throws ENOENT (browser not running) or a protocol-mismatch error. */
export function readEndpoint(userData: string): CliEndpoint {
  const file = join(userData, ENDPOINT_DIR, ENDPOINT_FILE);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as CliEndpoint;
  if (typeof parsed.address !== "string" || typeof parsed.token !== "string" || parsed.version !== ENDPOINT_VERSION ||
    (parsed.transport !== "unix_socket" && parsed.transport !== "named_pipe")) {
    throw new Error("Endpoint metadata protocol mismatch.");
  }
  return parsed;
}

/** Reads the control-plane switch state written by the browser; null when absent or malformed. */
export function readControlState(userData: string): CliControlState | null {
  try {
    const parsed = JSON.parse(readFileSync(join(userData, ENDPOINT_DIR, CONTROL_STATE_FILE), "utf8")) as Partial<CliControlState>;
    if (typeof parsed.enabled !== "boolean" || typeof parsed.browserPid !== "number") return null;
    return { enabled: parsed.enabled, browserPid: parsed.browserPid };
  } catch {
    return null;
  }
}
