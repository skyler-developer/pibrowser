// What every provider adapter has to bound the same way: how much of a tool call's input and output
// a panel row may carry, how many tool calls stay open for matching results, how much of the agent's
// stderr is kept to explain a failure, and which prompt images this host forwards. Each protocol's
// own shapes stay in its adapter; only what cannot differ between them lives here, so a limit
// raised for one backend cannot silently leave the others behind.

import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { clip } from "./text.js";
import type { ToolResult } from "./contract.js";

export const TOOL_INPUT_LIMIT = 8_000;
export const TOOL_OUTPUT_LIMIT = 20_000;
/** Open tool calls kept for matching results; the oldest is dropped first, so an agent that never
 * reports a completion cannot grow the map for the life of the session. */
export const MAX_OPEN_TOOL_CALLS = 256;
/** How much of the agent's stderr is kept to explain a failure. */
export const STDERR_LIMIT = 4_000;
/** How long an interrupted turn waits for the agent before it is cut off (the adapters' default). */
export const INTERRUPT_GRACE_MS = 10_000;
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

/** The text of a tool result this host got back, clipped for a panel row; undefined when the result
 * carried no text at all. */
export function toolResultText(result: ToolResult): string | undefined {
  const parts = result.content.filter((part): part is { type: "text"; text: string } => part.type === "text").map((part) => part.text);
  if (!parts.length) return result.content.some((part) => part.type === "image") ? "（返回图片）" : undefined;
  return clip(parts.join("\n"), TOOL_OUTPUT_LIMIT);
}

/** The prompt image at `path` as base64 with its media type; undefined when it is not an image this
 * host forwards, is larger than MAX_IMAGE_BYTES, or cannot be read. Each adapter wraps the result in
 * its protocol's own content block. */
export function readPromptImage(path: string): { mediaType: string; data: string } | undefined {
  const mediaType = IMAGE_TYPES.get(extname(path).toLowerCase());
  if (!mediaType) return undefined;
  try {
    const data = readFileSync(path);
    if (data.byteLength > MAX_IMAGE_BYTES) return undefined;
    return { mediaType, data: data.toString("base64") };
  } catch {
    return undefined;
  }
}
