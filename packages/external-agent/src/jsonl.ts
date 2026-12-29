// JSON-RPC 2.0 over newline-delimited JSON, as the Codex app server and ACP agents speak it. Frames
// are bounded, writes respect backpressure, and every pending request is rejected when the peer goes
// away, so a crashed agent can never leave a turn hanging.

import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

export interface JsonRpcTransportOptions {
  maxFrameBytes?: number;
  requestTimeoutMs?: number;
  onNotification(method: string, params: unknown): void;
  /** Answers a request the peer sent to us; throwing answers with a JSON-RPC error. */
  onRequest(method: string, params: unknown): Promise<unknown>;
  onClose(error?: Error): void;
}

export interface JsonRpcTransport {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  close(): void;
  readonly closed: boolean;
}

interface Pending {
  method: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout | undefined;
}

const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createJsonRpcTransport(input: Readable, output: Writable, options: JsonRpcTransportOptions): JsonRpcTransport {
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const defaultTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const pending = new Map<number, Pending>();
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let nextId = 1;
  let closed = false;
  let flush: Promise<void> = Promise.resolve();

  const fail = (error: Error) => {
    if (closed) return;
    closed = true;
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
    options.onClose(error);
  };

  const writeFrame = (frame: unknown): Promise<void> => {
    const line = `${JSON.stringify(frame)}\n`;
    if (Buffer.byteLength(line, "utf8") > maxFrameBytes) {
      return Promise.reject(new Error(`The message exceeds the ${maxFrameBytes}-byte frame limit.`));
    }
    flush = flush.then(
      () => new Promise<void>((resolve) => {
        if (closed || output.destroyed) return resolve();
        output.write(line, () => resolve());
      }),
    );
    return flush;
  };

  const settle = (id: number, message: Record<string, unknown>) => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    if ("error" in message && isRecord(message.error)) {
      const error = message.error;
      entry.reject(new JsonRpcError(
        typeof error.code === "number" ? error.code : -32603,
        typeof error.message === "string" ? error.message : "The agent reported an error.",
        error.data,
      ));
      return;
    }
    entry.resolve(message.result);
  };

  const serve = (id: unknown, method: string, params: unknown) => {
    void options
      .onRequest(method, params)
      .then((result) => writeFrame({ jsonrpc: "2.0", id, result }))
      .catch((error: unknown) => writeFrame({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      }))
      .catch(() => {});
  };

  const handle = (line: string) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      // A stray line that is not JSON (a warning printed to stdout) is skipped, as in lines.ts: it
      // cannot be a frame, and one such line must not end the session. The frame-size cap still closes.
      return;
    }
    if (!isRecord(message)) return;
    const id = message.id;
    const method = message.method;
    if (typeof method === "string" && (typeof id === "number" || typeof id === "string")) {
      serve(id, method, message.params);
      return;
    }
    if (typeof method === "string") {
      options.onNotification(method, message.params);
      return;
    }
    if (typeof id === "number") settle(id, message);
  };

  input.on("data", (chunk: Buffer | string) => {
    if (closed) return;
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) handle(line);
      if (closed) return;
      newline = buffer.indexOf("\n");
    }
    if (Buffer.byteLength(buffer, "utf8") > maxFrameBytes) fail(new Error(`The agent sent a frame above the ${maxFrameBytes}-byte limit.`));
  });
  input.on("end", () => fail(new Error("The agent closed its output stream.")));
  input.on("error", (error: Error) => fail(error));
  output.on("error", (error: Error) => fail(error));

  return {
    get closed() {
      return closed;
    },
    request(method, params, timeoutMs) {
      if (closed) return Promise.reject(new Error("The agent connection is closed."));
      const id = nextId++;
      const waitMs = timeoutMs ?? defaultTimeoutMs;
      return new Promise<unknown>((resolve, reject) => {
        const timer = waitMs > 0
          ? setTimeout(() => {
            pending.delete(id);
            reject(new Error(`${method} timed out after ${waitMs} ms.`));
          }, waitMs)
          : undefined;
        timer?.unref();
        pending.set(id, { method, resolve, reject, timer });
        writeFrame({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }).catch((error: unknown) => {
          pending.delete(id);
          if (timer) clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
    },
    notify(method, params) {
      if (closed) return;
      void writeFrame({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }).catch(() => {});
    },
    close() {
      fail(new Error("The agent connection was closed."));
    },
  };
}
