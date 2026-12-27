// Endpoint file for the external Agent CLI control plane (ADR 0028): the Electron main process
// owns the userData directory, the browser pid and the token, so the endpoint.json contract
// lives here in the shell — the CLI reads the same file from its own package. Deliberately not
// in agent-core: desktop never imports agent-core values, only types (ADR 0003 boundary).

import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";

/** Endpoint metadata version; the CLI rejects any other version. */
export const ENDPOINT_VERSION = 1;
/** Directory holding endpoint.json, relative to the Electron userData directory. */
export const ENDPOINT_DIR = "LocalAgent";
/** File name inside ENDPOINT_DIR. */
export const ENDPOINT_FILE = "endpoint.json";
/** File name inside ENDPOINT_DIR describing whether the control-plane switch is on. */
export const CONTROL_STATE_FILE = "control-plane.json";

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

/** Address the control-plane listener binds and its cleanup once stopped. */
export interface ControlChannel {
  address: string;
  transport: CliTransport;
  close: () => void;
}

/** Creates the per-launch runtime directory (0700) that holds the control socket. */
export function createRuntimeDir(): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "pib-runtime-"));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Allocates this launch's control-plane address: a unix socket in a fresh 0700 temp directory, or
 * an unguessable per-launch named pipe on Windows (pipes have no filesystem entry to clean up).
 * The token and the random address carry access control on both platforms. */
export function createControlChannel(platform: NodeJS.Platform = process.platform): ControlChannel {
  if (platform === "win32") {
    return {
      address: `\\\\.\\pipe\\pibrowser-${randomBytes(16).toString("hex")}`,
      transport: "named_pipe",
      close: () => {},
    };
  }
  const runtimeDir = createRuntimeDir();
  return { address: join(runtimeDir.dir, "runtime.sock"), transport: "unix_socket", close: runtimeDir.remove };
}

/** Writes a file only the user can read: `mode` applies to creation only, so an existing file with
 * wider permissions is tightened explicitly (on Windows chmod only touches the read-only bit). */
function writeUserFile(path: string, text: string): void {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** Creates or tightens the endpoint directory to user-only (0700) and returns its path. */
function ensureEndpointDir(userData: string): string {
  const dir = join(userData, ENDPOINT_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** Writes endpoint.json with the control-channel address and a fresh token (0600 on POSIX). */
export function writeEndpoint(userData: string, address: string, browserPid: number, transport: CliTransport = "unix_socket"): CliEndpoint {
  const endpoint: CliEndpoint = {
    address,
    browserPid,
    generation: randomUUID().replace(/-/g, ""),
    token: randomBytes(32).toString("base64url"),
    transport,
    version: ENDPOINT_VERSION,
  };
  const dir = ensureEndpointDir(userData);
  writeUserFile(join(dir, ENDPOINT_FILE), JSON.stringify(endpoint) + "\n");
  return endpoint;
}

/** Removes endpoint.json; safe when it never existed (the browser exited before publishing). */
export function removeEndpoint(userData: string): void {
  try {
    rmSync(join(userData, ENDPOINT_DIR, ENDPOINT_FILE), { force: true });
  } catch {
    // Best-effort cleanup: any failure (a hand-created file where the endpoint directory belongs
    // gives ENOTDIR, a read-only directory EACCES) leaves nothing the caller can act on, and the
    // caller is usually already unwinding a failed start.
  }
}

/** Writes the control-plane switch state so the CLI can tell "switch off" from "not running". */
export function writeControlState(userData: string, enabled: boolean, browserPid: number): void {
  const dir = ensureEndpointDir(userData);
  const state: CliControlState = { enabled, browserPid };
  writeUserFile(join(dir, CONTROL_STATE_FILE), JSON.stringify(state) + "\n");
}

/** Removes the control-plane switch state; safe when absent. */
export function removeControlState(userData: string): void {
  try {
    rmSync(join(userData, ENDPOINT_DIR, CONTROL_STATE_FILE), { force: true });
  } catch {
    // Same best-effort cleanup as removeEndpoint: nothing actionable when the directory is gone.
  }
}
