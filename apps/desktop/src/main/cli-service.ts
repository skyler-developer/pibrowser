// External Agent CLI control plane (ADR 0028): one unix socket per app lifetime, token-gated,
// newline-delimited JSON frames. The service only authenticates, frames and routes — every
// browser task is answered by a delegate the owner injects, keeping the main process a thin
// orchestrator. No business logic lives here.

import { timingSafeEqual } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { CliFrame } from "@pibrowser/agent-core/cli";
import { createRuntimeDir, ENDPOINT_DIR, ENDPOINT_FILE, removeEndpoint, writeEndpoint } from "./cli-endpoint";
import { validateClaims, validateEffect, validateTaskName } from "./cli-validate";

/** A frame longer than this is refused and its connection closed. Frames stay small except for
 * `nodejs` scripts, and an unbounded buffer would let any local socket client grow the shell's memory. */
const MAX_FRAME_CHARS = 1024 * 1024;

/** Delegate every command to the owner (app wiring); the service itself stays stateless apart
 * from the socket, the token and the open connections. */
export interface CliServiceDelegate {
  /** A framed, authenticated command; resolves with the JSON result or rejects with a plain
   * Error whose message becomes the CLI-facing error text. `CLI_INVALID_ARGUMENT` semantics. */
  handle(command: CliFrame & { type: "request" }): Promise<unknown>;
}

export interface CliServiceOptions {
  userData: string;
  browserPid: number;
  delegate: CliServiceDelegate;
}

interface ConnectionState {
  socket: Socket;
  buffer: string;
  authed: boolean;
}

export class CliService {
  private readonly options: CliServiceOptions;
  private readonly connections = new Set<ConnectionState>();
  private server?: Server;
  private runtimeDir?: { dir: string; remove: () => void };

  constructor(options: CliServiceOptions) {
    this.options = options;
  }

  get endpointFile(): string {
    return join(this.options.userData, ENDPOINT_DIR, ENDPOINT_FILE);
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.runtimeDir = createRuntimeDir();
    const runtimeDir = this.runtimeDir;
    const socketPath = join(runtimeDir.dir, "runtime.sock");
    let server: Server | undefined;
    try {
      const token = await new Promise<string>((resolve, reject) => {
        server = createServer((socket) => this.accept(socket));
        this.server = server;
        server.on("error", reject);
        server.listen(socketPath, () => resolve(socketPath));
      }).then((address) => writeEndpoint(this.options.userData, address, this.options.browserPid).token);
      // Serve with the freshly written token so a concurrent CLI run never races a stale one.
      this.token = token;
    } catch (error) {
      // A failed listen or endpoint write used to leave this.server set, so every retry returned
      // early while no socket existed. Drop the half-started state so the next start() can retry.
      // The server is closed through the local reference: control-flow analysis cannot see the
      // assignment made inside the promise executor.
      server?.close();
      this.server = undefined;
      runtimeDir.remove();
      this.runtimeDir = undefined;
      removeEndpoint(this.options.userData);
      throw error;
    }
  }

  private token = "";

  private accept(socket: Socket): void {
    const state: ConnectionState = { socket, buffer: "", authed: false };
    this.connections.add(state);
    socket.on("data", (chunk: string) => this.onData(state, chunk));
    socket.on("error", () => this.drop(state));
    socket.on("close", () => this.drop(state));
    socket.setEncoding("utf8");
  }

  private drop(state: ConnectionState): void {
    state.socket.destroy();
    this.connections.delete(state);
  }

  private onData(state: ConnectionState, chunk: string): void {
    state.buffer += chunk;
    if (state.buffer.length > MAX_FRAME_CHARS && state.buffer.indexOf("\n") < 0) {
      this.rejectOversizedFrame(state);
      return;
    }
    let index: number;
    while ((index = state.buffer.indexOf("\n")) >= 0) {
      if (index > MAX_FRAME_CHARS) {
        this.rejectOversizedFrame(state);
        return;
      }
      const line = state.buffer.slice(0, index);
      state.buffer = state.buffer.slice(index + 1);
      if (!line.trim()) continue;
      let frame: CliFrame;
      try {
        frame = JSON.parse(line) as CliFrame;
      } catch {
        this.write(state, { type: "response", id: -1, ok: false, error: "CLI_INVALID_ARGUMENT", message: "Malformed JSON frame." });
        continue;
      }
      this.dispatch(state, frame);
    }
    if (state.buffer.length > MAX_FRAME_CHARS) this.rejectOversizedFrame(state);
  }

  private rejectOversizedFrame(state: ConnectionState): void {
    state.buffer = "";
    state.socket.removeAllListeners("data");
    this.connections.delete(state);
    const line = JSON.stringify({ type: "response", id: -1, ok: false, error: "CLI_INVALID_ARGUMENT", message: "Frame exceeds the maximum size." }) + "\n";
    state.socket.end(line, () => state.socket.destroy());
  }

  /** Constant-time token comparison; different lengths are refused without comparing bytes. */
  private tokenMatches(candidate: unknown): boolean {
    if (typeof candidate !== "string" || !this.token) return false;
    const expected = Buffer.from(this.token, "utf8");
    const actual = Buffer.from(candidate, "utf8");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private dispatch(state: ConnectionState, frame: CliFrame): void {
    if (frame.type === "hello") {
      if (this.tokenMatches(frame.token)) {
        state.authed = true;
        this.write(state, { type: "hello.result", ok: true });
      } else this.write(state, { type: "hello.result", ok: false, error: "CLI_UNAUTHORIZED" });
      return;
    }
    if (!state.authed) {
      this.write(state, { type: "response", id: (frame as { id?: number }).id ?? -1, ok: false, error: "CLI_UNAUTHORIZED", message: "Authenticate with hello first." });
      return;
    }
    if (frame.type !== "request") {
      this.write(state, { type: "response", id: -1, ok: false, error: "CLI_INVALID_ARGUMENT", message: "Unknown frame type." });
      return;
    }
    if (frame.command === "nodejs") {
      if (typeof frame.code !== "string" || !frame.code.trim()) {
        this.write(state, { type: "response", id: frame.id, ok: false, error: "CLI_INVALID_ARGUMENT", message: "Provide a non-empty JavaScript script on stdin." });
        return;
      }
    }
    try {
      // Every command that names a task requires one; diagnose alone treats it as optional. The
      // frame comes from a unix socket, so a missing task is refused here rather than reaching the
      // bridge as undefined.
      if (frame.command === "diagnose") {
        if ("task" in frame) validateTaskName(frame.task);
      } else validateTaskName(frame.task);
      if ("claims" in frame) validateClaims(frame.claims);
      if (frame.command === "nodejs") validateEffect(frame.effect, frame.requestId);
    } catch (error) {
      this.write(state, { type: "response", id: frame.id, ok: false, error: "CLI_INVALID_ARGUMENT", message: (error as Error).message });
      return;
    }
    void this.options.delegate
      .handle(frame)
      .then((result) => this.write(state, { type: "response", id: frame.id, ok: true, result }))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.write(state, { type: "response", id: frame.id, ok: false, error: "CLI_INVALID_ARGUMENT", message });
      });
  }

  private write(state: ConnectionState, frame: CliFrame): void {
    if (state.socket.destroyed) return;
    state.socket.write(JSON.stringify(frame) + "\n");
  }

  stop(): void {
    for (const state of this.connections) this.drop(state);
    this.server?.close();
    this.server = undefined;
    removeEndpoint(this.options.userData);
    this.runtimeDir?.remove();
    this.runtimeDir = undefined;
  }
}
