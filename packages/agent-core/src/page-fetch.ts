// Page-context fetch for REPL scripts: reads a URL with the page's cookies, CORS/CSP rules and
// origin, without relying on Playwright download events that this CDP connection does not emit.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Page } from "@pibrowser/browser-adapter";
import { normalizePathSegment } from "./path-utils.js";

/** Largest response fetchPage accepts, in bytes; callers may pass a smaller maxBytes. */
export const PAGE_FETCH_MAX_BYTES = 8 * 1024 * 1024;

export type PageFetchFormat = "text" | "json" | "file";

export interface PageFetchOptions {
  /** How to return the response body. Defaults to "text". */
  as?: PageFetchFormat;
  /** Required for as: "file"; an absolute path inside the task artifact directory (artifactPath(name)). */
  savePath?: string;
  /** Response size cap in bytes; defaults to PAGE_FETCH_MAX_BYTES. */
  maxBytes?: number;
}

export interface ParsedPageFetchOptions {
  options: PageFetchOptions;
  /** A candidate page supplied by the script; the caller still verifies it belongs to pages(). */
  page?: Page;
}

export interface PageFetchResult {
  ok: boolean;
  status: number;
  /** Final response URL after redirects. */
  url: string;
  contentType: string;
  bytes: number;
  headers: Record<string, string>;
  text?: string;
  json?: unknown;
  path?: string;
}

interface PageFetchRequest {
  url: string;
  maxBytes: number;
  binary: boolean;
}

interface PageFetchReply {
  ok: boolean;
  status: number;
  url: string;
  contentType: string;
  bytes: number;
  headers: Record<string, string>;
  text?: string;
  base64?: string;
}

/** Runs inside the page through page.evaluate; it must not reference module scope. */
async function runInPageFetch(request: PageFetchRequest): Promise<PageFetchReply> {
  const target = new URL(request.url, document.baseURI);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error(`fetchPage supports only http(s) URLs, got ${target.protocol}`);
  }
  const response = await fetch(target.href, { method: "GET", credentials: "include", redirect: "follow" });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > request.maxBytes) {
    throw new Error(`fetchPage response is ${declared} bytes, above maxBytes (${request.maxBytes}).`);
  }
  // Stream and count instead of arrayBuffer(): a response without content-length, or one that
  // lies about it, would otherwise be buffered in full before the size check ran. A 204, 205 or 304
  // has no body at all, which reads as zero bytes.
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > request.maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`fetchPage response passed ${request.maxBytes} bytes before it ended, above maxBytes (${request.maxBytes}).`);
      }
      chunks.push(value);
    }
  }
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const bytes = buffer;
  const reply: PageFetchReply = {
    ok: response.ok,
    status: response.status,
    url: response.url || target.href,
    contentType: response.headers.get("content-type") ?? "",
    bytes: bytes.length,
    headers,
  };
  if (request.binary) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      for (const byte of bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length))) {
        binary += String.fromCharCode(byte);
      }
    }
    reply.base64 = btoa(binary);
  } else {
    reply.text = new TextDecoder("utf-8").decode(bytes);
  }
  return reply;
}

function parseMaxBytes(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > PAGE_FETCH_MAX_BYTES) {
    throw new Error(`maxBytes must be an integer from 1 to ${PAGE_FETCH_MAX_BYTES}.`);
  }
  return value;
}

/** Validates model-supplied fetchPage options at the script boundary. */
export function parsePageFetchOptions(input: unknown): ParsedPageFetchOptions {
  if (input === undefined) return { options: {} };
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("fetchPage options must be an object.");
  }
  const record = input as Record<string, unknown>;
  const parsed: ParsedPageFetchOptions = { options: {} };
  if (record.as !== undefined) {
    if (record.as !== "text" && record.as !== "json" && record.as !== "file") {
      throw new Error("fetchPage as must be 'text', 'json' or 'file'.");
    }
    parsed.options.as = record.as;
  }
  if (record.savePath !== undefined) {
    if (typeof record.savePath !== "string" || !record.savePath.trim()) throw new Error("fetchPage savePath must be a non-empty string.");
    parsed.options.savePath = record.savePath;
  }
  const maxBytes = parseMaxBytes(record.maxBytes);
  if (maxBytes !== undefined) parsed.options.maxBytes = maxBytes;
  if (record.page !== undefined) {
    if (typeof record.page !== "object" || record.page === null) throw new Error("fetchPage page must be a Page returned by pages().");
    parsed.page = record.page as Page;
  }
  return parsed;
}

function prepareSavePath(raw: string | undefined, artifactsDir: string): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("fetchPage as 'file' requires savePath: artifactPath(name).");
  if (!isAbsolute(raw)) throw new Error("fetchPage savePath must be an absolute path from artifactPath(name).");
  const root = resolve(artifactsDir);
  const target = resolve(raw);
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("fetchPage savePath must stay inside the task artifact directory; use artifactPath(name).");
  }
  const safeTarget = join(root, ...rel.split(sep).map((segment) => normalizePathSegment(segment)));
  if (existsSync(safeTarget)) throw new Error(`fetchPage refuses to overwrite existing file ${raw}; use a fresh name.`);
  return safeTarget;
}

function baseResult(reply: PageFetchReply): PageFetchResult {
  return {
    ok: reply.ok,
    status: reply.status,
    url: reply.url,
    contentType: reply.contentType,
    bytes: reply.bytes,
    headers: reply.headers,
  };
}

/** Fetches a URL through the selected page and returns its response or writes it to savePath. */
export async function fetchPageFromBrowser(
  page: Page | undefined,
  url: unknown,
  options: PageFetchOptions,
  artifactsDir: string,
): Promise<PageFetchResult> {
  if (!page) throw new Error("No page is selected for fetchPage; open or select a page first.");
  if (typeof url !== "string" || !url.trim()) throw new Error("fetchPage expects a non-empty URL.");
  const format = options.as ?? "text";
  if (format !== "text" && format !== "json" && format !== "file") throw new Error("fetchPage as must be 'text', 'json' or 'file'.");
  if (format !== "file" && options.savePath !== undefined) throw new Error("fetchPage savePath is only valid with as: 'file'.");
  const maxBytes = parseMaxBytes(options.maxBytes) ?? PAGE_FETCH_MAX_BYTES;
  const requestUrl = url.trim();

  if (format === "file") {
    const savePath = prepareSavePath(options.savePath, artifactsDir);
    const reply = await page.evaluate(runInPageFetch, { url: requestUrl, maxBytes, binary: true });
    const result = baseResult(reply);
    if (!reply.ok) return result;
    if (typeof reply.base64 !== "string") throw new Error("fetchPage did not receive file bytes.");
    mkdirSync(dirname(savePath), { recursive: true, mode: 0o700 });
    writeFileSync(savePath, Buffer.from(reply.base64, "base64"), { flag: "wx", mode: 0o600 });
    return { ...result, path: savePath };
  }

  const reply = await page.evaluate(runInPageFetch, { url: requestUrl, maxBytes, binary: false });
  const result = baseResult(reply);
  const text = reply.text ?? "";
  if (format === "json" && reply.ok) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`fetchPage response is not valid JSON (${message}).`);
    }
    return { ...result, json };
  }
  return { ...result, text };
}
