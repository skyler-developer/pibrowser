// External Agent CLI control plane (ADR 0028): one local socket per app lifetime (a unix socket,
// or a named pipe on Windows), token-gated, newline-delimited JSON frames. The service only
// authenticates, frames and routes — every browser task is answered by a delegate the owner
// injects, keeping the main process a thin orchestrator. No business logic lives here.

import { timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:net";
import type { Duplex } from "node:stream";
import { join } from "node:path";
import type { CliFrame } from "@pibrowser/agent-core/cli";
import { createControlChannel, ENDPOINT_DIR, ENDPOINT_FILE, removeEndpoint, writeEndpoint } from "./cli-endpoint";
import { WindowsCliPipe } from "./windows-cli-pipe";
import { validateClaims, validateEffect, validateTaskName } from "./cli-validate";

/** A frame longer than this is refused and its connection closed. Frames stay small except for
 * `nodejs` scripts, and an unbounded buffer would let any local socket client grow the shell's memory. */
const MAX_FRAME_CHARS = 1024 * 1024;

/** Delegate every command to the owner (app wiring); the service itself stays stateless apart
 * from the socket, the token and the open connections. */
export interface CliServiceDelegate {
  /** A framed, authenticated command; resolves with the JSON result or rejects with a plain
   * Error whose message becomes the CLI-facing error text. A rejection is an internal failure
   * (`CLI_INTERNAL_ERROR`), not an argument error. */
  handle(command: CliFrame & { type: "request" }): Promise<unknown>;
}

export interface CliServiceOptions {
  userData: string;
  browserPid: number;
  delegate: CliServiceDelegate;
  cliDir?: string;
  onFailure?: (error: Error) => void;
}

interface ConnectionState {
  socket: Duplex;
  buffer: string;
  authed: boolean;
}

export class CliService {
  private readonly options: CliServiceOptions;
  private readonly connections = new Set<ConnectionState>();
  private server?: Server | WindowsCliPipe;
  private closeChannel?: () => void;
  private starting?: Promise<void>;
  private cancelStart?: () => void;

  constructor(options: CliServiceOptions) {
    this.options = options;
  }

  get endpointFile(): string {
    return join(this.options.userData, ENDPOINT_DIR, ENDPOINT_FILE);
  }

  start(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.server) return Promise.resolve();
    const starting = this.listen().finally(() => {
      if (this.starting === starting) this.starting = undefined;
    });
    this.starting = starting;
    return starting;
  }

  private async listen(): Promise<void> {
    const channel = createControlChannel();
    this.closeChannel = channel.close;
    const accept = (socket: Duplex) => this.accept(socket);
    const server = channel.transport === "named_pipe" ? new WindowsCliPipe(accept, this.options.cliDir) : createServer(accept);
    this.server = server;
    try {
      let listening = false;
      await new Promise<void>((resolve, reject) => {
        this.cancelStart = () => reject(new Error("CLI control plane stopped before listening"));
        server.on("error", (error: Error) => {
          if (this.server !== server) return;
          // Before the listen callback settles the caller still awaits this promise; afterwards the
          // server owns an endpoint, so the failure is reported and the service stops.
          if (!listening) return reject(error);
          this.stop();
          this.options.onFailure?.(error);
        });
        server.listen(channel.address, () => {
          listening = true;
          resolve();
        });
      });
      if (this.server !== server) throw new Error("CLI control plane stopped before publishing its endpoint");
      this.token = writeEndpoint(this.options.userData, channel.address, this.options.browserPid, channel.transport).token;
    } catch (error) {
      // stop() may already have closed this server and a newer start may own the endpoint.
      if (this.server === server) this.stop();
      throw error;
    } finally {
      if (this.server === server) this.cancelStart = undefined;
    }
  }

  private token = "";

  private accept(socket: Duplex): void {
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
    let start = 0;
    let index: number;
    while ((index = state.buffer.indexOf("\n", start)) >= 0) {
      if (index - start > MAX_FRAME_CHARS) {
        this.rejectOversizedFrame(state);
        return;
      }
      const line = state.buffer.slice(start, index);
      // One offset for the whole chunk: dropping each frame with a fresh slice would copy the
      // rest of the buffer once per frame.
      start = index + 1;
      if (!line.trim()) continue;
      let frame: CliFrame;
      try {
        const parsed: unknown = JSON.parse(line);
        // A raw socket client can send any JSON value; a primitive or array is not a frame and
        // reading `.type` off null would throw out of the socket handler.
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a frame object");
        frame = parsed as CliFrame;
      } catch {
        this.write(state, { type: "response", id: -1, ok: false, error: "CLI_INVALID_ARGUMENT", message: "Malformed JSON frame." });
        continue;
      }
      this.dispatch(state, frame);
    }
    state.buffer = state.buffer.slice(start);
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
      // frame comes over the token-gated local control channel, so a missing task is refused
      // here rather than reaching the bridge as undefined.
      if (frame.command === "diagnose") {
        if ("task" in frame) validateTaskName(frame.task);
      } else validateTaskName(frame.task);
      if ("claims" in frame) validateClaims(frame.claims);
      if (frame.command === "nodejs") validateEffect(frame.effect, frame.requestId);
    } catch (error) {
      this.write(state, { type: "response", id: frame.id, ok: false, error: "CLI_INVALID_ARGUMENT", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    void this.options.delegate
      .handle(frame)
      .then((result) => this.write(state, { type: "response", id: frame.id, ok: true, result }))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.write(state, { type: "response", id: frame.id, ok: false, error: "CLI_INTERNAL_ERROR", message });
      });
  }

  private write(state: ConnectionState, frame: CliFrame): void {
    if (state.socket.destroyed) return;
    state.socket.write(JSON.stringify(frame) + "\n");
  }

  stop(): void {
    this.cancelStart?.();
    this.cancelStart = undefined;
    this.starting = undefined;
    for (const state of this.connections) this.drop(state);
    this.server?.close();
    this.server = undefined;
    this.token = "";
    const closeChannel = this.closeChannel;
    this.closeChannel = undefined;
    removeEndpoint(this.options.userData);
    closeChannel?.();
  }
}
