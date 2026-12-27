// Newline-delimited JSON reader for provider streams that are not JSON-RPC (Claude Code's
// stream-json). One value per line, a frame cap, and a single onClose when the stream ends.

import { StringDecoder } from "node:string_decoder";
import type { Readable } from "node:stream";

export interface JsonLinesOptions {
  maxLineBytes?: number;
  onMessage(value: unknown): void;
  /** Called once when the stream ends, fails or exceeds the frame cap. */
  onClose(error?: Error): void;
}

export interface JsonLinesReader {
  close(): void;
}

/** A line that is not JSON is skipped: a stray warning must not end a session. */
export function readJsonLines(input: Readable, options: JsonLinesOptions): JsonLinesReader {
  const maxLineBytes = options.maxLineBytes ?? 32 * 1024 * 1024;
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let closed = false;

  const onData = (chunk: Buffer | string) => {
    if (closed) return;
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        try {
          options.onMessage(JSON.parse(line));
        } catch {
          // Not a frame; nothing to answer.
        }
      }
      if (closed) return;
      newline = buffer.indexOf("\n");
    }
    if (Buffer.byteLength(buffer, "utf8") > maxLineBytes) fail(new Error(`The agent sent a line above the ${maxLineBytes}-byte limit.`));
  };
  const onEnd = () => fail(new Error("The agent closed its output stream."));
  const onError = (error: Error) => fail(error);

  function fail(error?: Error) {
    if (closed) return;
    closed = true;
    input.off("data", onData);
    input.off("end", onEnd);
    input.off("error", onError);
    options.onClose(error);
  }

  input.on("data", onData);
  input.on("end", onEnd);
  input.on("error", onError);

  return { close: () => fail() };
}
