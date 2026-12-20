// Per-tab network log (ADR 0008). The main process attaches a CDP Network session to every page view and
// writes the tab's API traffic (XHR, fetch, EventSource, WebSocket) under userData/network/<window>/<tab>/:
// index.jsonl (one metadata line per request, kept in seq order once requests complete), <seq>.json (the request
// and response bodies of request `seq`) and <seq>.jsonl (WebSocket frames or EventSource messages).
// Headers are never recorded and secret-looking values are masked. The directory lives as long as the tab
// and the agent reads it with ordinary file tools, so every file is written to be line-oriented.

import { appendFile, mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WebContents } from "electron";
import { MASK, isSensitive, redactText, redactUrl, redactValue } from "./redact";

/** Bodies are cut at this many UTF-8 bytes; `truncated` says whether a body was. */
const MAX_BODY_BYTES = 64 * 1024;
/** Lines of non-JSON text bodies are split here, for the same reason. */
const MAX_LINE_CHARS = 4 * 1024;
/** The index keeps at most this many lines; past it, the oldest go together with their detail files. */
const MAX_INDEX_ENTRIES = 2000;
const KEPT_INDEX_ENTRIES = 1500;
/** Frame / message files stop growing here. */
const MAX_STREAM_BYTES = 20 * 1024 * 1024;
/** How long a finished line waits for an earlier request still in flight (a stream can stay open for hours). */
const INDEX_HOLD_MS = 2_000;
/** Bodies up to this size stay retrievable through CDP; larger ones are only sized. */
const MAX_BUFFERED_RESOURCE_BYTES = 5 * 1024 * 1024;
const INDEX_FILE = "index.jsonl";
const REQUEST_TYPES = new Set(["XHR", "Fetch", "EventSource"]);

type EntryType = "xhr" | "fetch" | "eventsource";

/** A body as stored in a detail file: `body` for JSON (or form) values, `lines` for other text. */
interface StoredBody {
  mime: string;
  /** UTF-8 size of the body before truncation. */
  size: number;
  truncated: boolean;
  body?: unknown;
  lines?: string[];
}

interface Entry {
  seq: number;
  t: string;
  /** CDP timestamp of the request start, in seconds; the finish timestamp gives the duration. */
  t0: number;
  /** Set when the request was redirected: the url the page asked for originally. */
  redirectedFrom?: string;
  type: EntryType;
  method: string;
  url: string;
  request?: StoredBody;
  status?: number;
  mime?: string;
  /** True once the index line was written (streaming protocols are indexed when they open). */
  indexed?: boolean;
}

interface Stream {
  seq: number;
  file: string;
  url?: string;
  /** WebSocket streams are indexed at their handshake. */
  indexed: boolean;
  bytes: number;
  frames: number;
  /** Set after the final "truncated" line; nothing more is appended. */
  full: boolean;
}

// CDP `Network.*` payloads, only the fields used here. They arrive over the debugger wire, so every
// field is optional and checked where it is read.
interface CdpRequest {
  method?: string;
  url?: string;
  postData?: string;
  headers?: Record<string, string>;
}
interface RequestWillBeSent {
  requestId: string;
  request?: CdpRequest;
  type?: string;
  wallTime?: number;
  timestamp?: number;
}
interface ResponseReceived {
  requestId: string;
  response?: { status?: number; mimeType?: string };
}
interface LoadingFinished {
  requestId: string;
  timestamp?: number;
  encodedDataLength?: number;
}
interface LoadingFailed {
  requestId: string;
  timestamp?: number;
  errorText?: string;
  canceled?: boolean;
}
interface WebSocketCreated {
  requestId: string;
  url: string;
}
interface WebSocketHandshake {
  requestId: string;
  response?: { status?: number };
}
interface WebSocketFrame {
  requestId: string;
  response?: { opcode?: number; payloadData?: string };
}
interface EventSourceMessage {
  requestId: string;
  eventName?: string;
  data?: string;
}
interface TargetInfo {
  targetInfo: { targetId: string };
}
interface ResponseBody {
  body?: string;
  base64Encoded?: boolean;
}

/** One window's share of the log: every tab of that window writes under its own sub-directory. */
export class NetworkLog {
  constructor(readonly root: string) {}

  /** Removes everything the previous run left behind; logs are not meant to outlive their tabs. */
  static async purge(userData: string): Promise<void> {
    await rm(join(userData, "network"), { recursive: true, force: true });
  }

  attach(webContents: WebContents, tabId: string): TabNetworkLog {
    return new TabNetworkLog(join(this.root, tabId), webContents);
  }
}

/** The log of one page view. Creates its directory lazily: a tab without API calls leaves nothing behind. */
export class TabNetworkLog {
  private seq = 0;
  private readonly entries = new Map<string, Entry>();
  private readonly streams = new Map<string, Stream>();
  /** Writes run one at a time per tab so lines keep their order without blocking the main process. */
  private queue: Promise<void> = Promise.resolve();
  private indexCount = 0;
  /** Finished index lines waiting for an earlier request to finish, so the file stays in seq order. */
  private held: Record<string, unknown>[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  /** Set when logging stops (debugger detached or tab closing); later writes are dropped. */
  private stopped = false;
  private warned = false;
  private readonly onMessage = (_event: unknown, method: string, params: unknown) => {
    if (this.stopped) return;
    try {
      this.handle(method, params);
    } catch (error) {
      this.warn(error);
    }
  };
  private readonly onDetach = () => {
    this.stopped = true;
  };

  constructor(
    private readonly dir: string,
    private readonly webContents: WebContents,
  ) {}

  /** Attaches the debugger and starts recording. Never throws: a tab that cannot be attached is simply not logged. */
  start(): void {
    const dbg = this.webContents.debugger;
    try {
      dbg.attach("1.3");
    } catch (error) {
      this.warn(error);
      this.stopped = true;
      return;
    }
    dbg.on("message", this.onMessage);
    dbg.on("detach", this.onDetach);
    dbg
      .sendCommand("Network.enable", { maxTotalBufferSize: 50 * 1024 * 1024, maxResourceBufferSize: MAX_BUFFERED_RESOURCE_BYTES })
      .catch((error: unknown) => this.warn(error));
  }

  /** The page's CDP target id, read over the recording session (one debugger per page). */
  targetId(): Promise<string> {
    return this.webContents.debugger.sendCommand("Target.getTargetInfo").then((result) => (result as TargetInfo).targetInfo.targetId);
  }

  /** Stops recording and deletes the directory once queued writes are through. Safe inside the webContents 'destroyed' event. */
  close(): void {
    this.stopped = true;
    this.entries.clear();
    this.streams.clear();
    this.held = [];
    if (this.flushTimer) clearTimeout(this.flushTimer);
    void this.queue.then(() => rm(this.dir, { recursive: true, force: true })).catch((error: unknown) => this.warn(error));
    // Past 'destroyed' the debugger object is gone; the session dies with the page anyway.
    if (this.webContents.isDestroyed()) return;
    const dbg = this.webContents.debugger;
    dbg.removeListener("message", this.onMessage);
    dbg.removeListener("detach", this.onDetach);
    if (dbg.isAttached()) dbg.detach();
  }

  private handle(method: string, params: unknown): void {
    switch (method) {
      case "Network.requestWillBeSent":
        this.onRequest(params as RequestWillBeSent);
        break;
      case "Network.responseReceived":
        this.onResponse(params as ResponseReceived);
        break;
      case "Network.loadingFinished": {
        const p = params as LoadingFinished;
        void this.finish(p.requestId, p.timestamp, p.encodedDataLength);
        break;
      }
      case "Network.loadingFailed": {
        const p = params as LoadingFailed;
        void this.finish(p.requestId, p.timestamp, undefined, p.canceled ? "canceled" : p.errorText);
        break;
      }
      case "Network.webSocketCreated":
        this.onWebSocketCreated(params as WebSocketCreated);
        break;
      case "Network.webSocketHandshakeResponseReceived":
        this.onWebSocketHandshake(params as WebSocketHandshake);
        break;
      case "Network.webSocketFrameSent":
      case "Network.webSocketFrameReceived": {
        const p = params as WebSocketFrame;
        this.appendFrame(p.requestId, method === "Network.webSocketFrameSent" ? "sent" : "recv", p.response);
        break;
      }
      case "Network.webSocketClosed": {
        const { requestId } = params as { requestId: string };
        this.onWebSocketClosed(requestId);
        break;
      }
      case "Network.eventSourceMessageReceived": {
        const p = params as EventSourceMessage;
        this.appendMessage(p.requestId, p.eventName, p.data);
        break;
      }
    }
  }

  private onRequest(params: RequestWillBeSent): void {
    const { requestId, request } = params;
    if (!requestId || !request) return;
    const existing = this.entries.get(requestId);
    // A redirect reuses the request id: one entry, whose url and status are those of the final hop.
    if (existing) {
      existing.redirectedFrom ??= existing.url;
      if (request.method) existing.method = request.method;
      if (request.url) existing.url = redactUrl(request.url);
      return;
    }
    if (!REQUEST_TYPES.has(params.type ?? "")) return;
    const type: EntryType = params.type === "XHR" ? "xhr" : params.type === "EventSource" ? "eventsource" : "fetch";
    const entry: Entry = {
      seq: ++this.seq,
      t: new Date((params.wallTime ?? 0) * 1000).toISOString(),
      t0: params.timestamp ?? 0,
      type,
      method: request.method ?? "GET",
      url: redactUrl(request.url ?? ""),
    };
    const body = requestBody(request.postData, request.headers?.["content-type"] ?? request.headers?.["Content-Type"]);
    if (body) entry.request = body;
    this.entries.set(requestId, entry);
  }

  private onResponse(params: ResponseReceived): void {
    const entry = this.entries.get(params.requestId);
    if (!entry) return;
    entry.status = params.response?.status;
    entry.mime = params.response?.mimeType;
    // An EventSource stays open until the page drops it, so it is indexed when it opens.
    if (entry.type === "eventsource" && !entry.indexed) {
      entry.indexed = true;
      const file = `${entry.seq}.jsonl`;
      this.streams.set(params.requestId, { seq: entry.seq, file, indexed: true, bytes: 0, frames: 0, full: false });
      this.appendIndex({ seq: entry.seq, t: entry.t, type: entry.type, method: entry.method, url: entry.url, status: entry.status, mime: entry.mime, reqBytes: entry.request?.size, detail: file });
    }
  }

  /** Fetches the response body, then writes the detail file and the index line of a finished request. */
  private async finish(requestId: string, timestamp: number | undefined, encodedBytes: number | undefined, error?: string): Promise<void> {
    const entry = this.entries.get(requestId);
    if (!entry) return;
    if (entry.type === "eventsource") {
      this.entries.delete(requestId);
      const stream = this.streams.get(requestId);
      this.streams.delete(requestId);
      if (entry.indexed) this.appendIndex({ seq: entry.seq, t: new Date().toISOString(), type: "eventsource-close", frames: stream?.frames });
      return;
    }
    let response: StoredBody | undefined;
    try {
      const result = await this.webContents.debugger.sendCommand("Network.getResponseBody", { requestId }) as ResponseBody;
      response = responseBody(result, entry.mime);
    } catch {
      // Bodies the browser no longer holds (evicted, or a failed load) are only sized.
    }
    // Removed only now: until its line is queued, this entry keeps later lines waiting (seq order).
    this.entries.delete(requestId);
    const line: Record<string, unknown> = { seq: entry.seq, t: entry.t, type: entry.type, method: entry.method, url: entry.url };
    if (entry.status !== undefined) line.status = entry.status;
    if (entry.redirectedFrom) line.redirectedFrom = entry.redirectedFrom;
    if (entry.mime) line.mime = entry.mime;
    if (timestamp !== undefined && entry.t0) line.ms = Math.max(0, Math.round((timestamp - entry.t0) * 1000));
    if (entry.request) line.reqBytes = entry.request.size;
    const resBytes = response?.size ?? encodedBytes;
    if (resBytes !== undefined) line.resBytes = resBytes;
    if (error) line.error = error;
    if (entry.request || response) {
      const detail: Record<string, unknown> = { seq: entry.seq, url: entry.url };
      if (entry.request) detail.request = entry.request;
      if (response) detail.response = { status: entry.status, ...response };
      const file = `${entry.seq}.json`;
      line.detail = file;
      const path = join(this.dir, file);
      this.enqueue(async () => {
        if (this.stopped) return;
        await mkdir(this.dir, { recursive: true });
        await writeFile(path, `${JSON.stringify(detail, null, 2)}\n`);
      });
    }
    this.appendIndex(line);
  }

  private onWebSocketCreated(params: WebSocketCreated): void {
    if (!params.requestId) return;
    const seq = ++this.seq;
    this.streams.set(params.requestId, { seq, file: `${seq}.jsonl`, url: redactUrl(params.url), indexed: false, bytes: 0, frames: 0, full: false });
  }

  private onWebSocketHandshake(params: WebSocketHandshake): void {
    const stream = this.streams.get(params.requestId);
    if (!stream || stream.indexed) return;
    stream.indexed = true;
    this.appendIndex({ seq: stream.seq, t: new Date().toISOString(), type: "ws", url: stream.url, status: params.response?.status, detail: stream.file });
  }

  private onWebSocketClosed(requestId: string): void {
    const stream = this.streams.get(requestId);
    if (!stream) return;
    this.streams.delete(requestId);
    // A socket that closed before its handshake was answered still gets an index line, with the close facts merged in.
    this.appendIndex({
      seq: stream.seq,
      t: new Date().toISOString(),
      type: stream.indexed ? "ws-close" : "ws",
      ...(stream.indexed ? {} : { url: stream.url, detail: stream.file }),
      frames: stream.frames,
      ...(stream.full ? { truncated: true } : {}),
    });
  }

  private appendFrame(requestId: string, direction: "sent" | "recv", frame: WebSocketFrame["response"]): void {
    const stream = this.streams.get(requestId);
    if (!stream || !frame) return;
    const t = new Date().toISOString();
    if (frame.opcode === 2) {
      // Binary frames arrive base64-encoded; only their size is kept.
      this.appendStream(stream, { t, dir: direction, binaryBytes: frame.payloadData ? Buffer.byteLength(frame.payloadData, "base64") : 0 });
      return;
    }
    if (frame.opcode !== 1) return;
    const body = textBody(frame.payloadData ?? "", "text/plain");
    this.appendStream(stream, { t, dir: direction, ...(body.truncated ? { truncated: true, size: body.size } : {}), ...bodyOf(body) });
  }

  private appendMessage(requestId: string, eventName: string | undefined, data: string | undefined): void {
    const stream = this.streams.get(requestId);
    if (!stream) return;
    const body = textBody(data ?? "", "text/plain");
    this.appendStream(stream, { t: new Date().toISOString(), ...(eventName ? { event: eventName } : {}), ...(body.truncated ? { truncated: true, size: body.size } : {}), ...bodyOf(body) });
  }

  private appendStream(stream: Stream, record: Record<string, unknown>): void {
    if (stream.full) return;
    const line = `${JSON.stringify(record)}\n`;
    stream.frames += 1;
    stream.bytes += Buffer.byteLength(line);
    this.enqueue(async () => {
      if (this.stopped) return;
      await mkdir(this.dir, { recursive: true });
      const path = join(this.dir, stream.file);
      await appendFile(path, line);
      if (stream.bytes > MAX_STREAM_BYTES) {
        stream.full = true;
        await appendFile(path, `${JSON.stringify({ note: "truncated", size: stream.bytes })}\n`);
      }
    });
  }

  /** Queues an index line; it reaches the file once no earlier request is still in flight (see release). */
  private appendIndex(line: Record<string, unknown>): void {
    const seq = line.seq as number;
    const position = this.held.findIndex((other) => (other.seq as number) > seq);
    if (position < 0) this.held.push(line);
    else this.held.splice(position, 0, line);
    this.release();
  }

  /** Writes held lines in seq order until one is blocked by an earlier request; a held line is flushed after INDEX_HOLD_MS. */
  private release(): void {
    const blocked = this.held.findIndex((line) => this.blockedByEarlier(line.seq as number));
    const ready = blocked < 0 ? this.held.splice(0) : this.held.splice(0, blocked);
    for (const line of ready) this.writeIndexLine(line);
    if (this.held.length && !this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        for (const line of this.held.splice(0)) this.writeIndexLine(line);
      }, INDEX_HOLD_MS);
      this.flushTimer.unref();
    }
  }

  /** An earlier request that has not produced its index line yet (streams are indexed when they open). */
  private blockedByEarlier(seq: number): boolean {
    for (const entry of this.entries.values()) {
      if (!entry.indexed && entry.seq < seq) return true;
    }
    return false;
  }

  private writeIndexLine(line: Record<string, unknown>): void {
    const text = JSON.stringify(line);
    this.enqueue(async () => {
      if (this.stopped) return;
      await mkdir(this.dir, { recursive: true });
      await appendFile(join(this.dir, INDEX_FILE), `${text}\n`);
      // Counted here, after the write: queued lines must not count, or a compaction reset would lose them.
      this.indexCount += 1;
      if (this.indexCount >= MAX_INDEX_ENTRIES) await this.compact();
    });
  }

  /** Cuts the index back to the newest KEPT_INDEX_ENTRIES requests (by seq, close lines follow their request) and drops the detail / frame files of the removed ones. */
  private async compact(): Promise<void> {
    const path = join(this.dir, INDEX_FILE);
    // An unparseable line (truncated write, hand edit) is dropped here instead of failing the
    // compaction: failing would leave indexCount at the cap and retry on every later write.
    const parsed = (await readFile(path, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((text) => ({ text, seq: seqOf(text), close: /"type":"[a-z]+-close"/.test(text) }))
      .filter((line): line is { text: string; seq: number; close: boolean } => line.seq !== undefined);
    const requestSeqs = parsed.filter((p) => !p.close).map((p) => p.seq).sort((a, b) => a - b);
    const threshold = requestSeqs[Math.max(0, requestSeqs.length - KEPT_INDEX_ENTRIES)] ?? 0;
    const kept = parsed.filter((p) => p.seq >= threshold);
    await writeFile(path, `${kept.map((p) => p.text).join("\n")}\n`);
    this.indexCount = kept.length;
    for (const name of await readdir(this.dir)) {
      const seq = Number.parseInt(name, 10);
      if (seq && seq < threshold) await unlink(join(this.dir, name)).catch(() => undefined);
    }
  }

  private enqueue(write: () => Promise<void>): void {
    this.queue = this.queue.then(write).catch((error: unknown) => this.warn(error));
  }

  private warn(error: unknown): void {
    if (this.warned) return;
    this.warned = true;
    console.warn("[network-log]", error instanceof Error ? error.message : error);
  }
}

function seqOf(line: string | undefined): number | undefined {
  if (!line) return undefined;
  try {
    const seq: unknown = JSON.parse(line).seq;
    return typeof seq === "number" ? seq : undefined;
  } catch {
    return undefined;
  }
}

/** The stored form of a body for a JSONL line: the `body` / `lines` key alone, without the bookkeeping fields. */
function bodyOf(body: StoredBody): Pick<StoredBody, "body" | "lines"> {
  return body.body !== undefined ? { body: body.body } : { lines: body.lines ?? [] };
}

/** Parses a text body into what the detail file stores: JSON (or form) as `body`, other text as `lines`. */
function parseBody(text: string, mime: string): Pick<StoredBody, "body" | "lines"> {
  if (/json/i.test(mime) || /^\s*[[{]/.test(text)) {
    try {
      return { body: redactValue(JSON.parse(text)) };
    } catch {
      // Not JSON after all; fall through to text.
    }
  }
  if (/urlencoded/i.test(mime)) {
    const form: Record<string, unknown> = {};
    for (const [key, value] of new URLSearchParams(text)) form[key] = isSensitive(key) ? MASK : value;
    return { body: form };
  }
  const lines: string[] = [];
  for (const line of redactText(text).split("\n")) {
    for (let i = 0; i < line.length || i === 0; i += MAX_LINE_CHARS) lines.push(line.slice(i, i + MAX_LINE_CHARS));
  }
  return { lines };
}

/** Cuts a body to MAX_BODY_BYTES of UTF-8 (never splitting a character, since one char is at least one byte). */
function textBody(text: string, mime: string): StoredBody {
  const size = Buffer.byteLength(text);
  let cut = text;
  let truncated = false;
  if (size > MAX_BODY_BYTES) {
    truncated = true;
    let chars = MAX_BODY_BYTES;
    while (Buffer.byteLength(cut.slice(0, chars)) > MAX_BODY_BYTES) chars = Math.floor(chars * 0.9);
    cut = text.slice(0, chars);
  }
  return { mime, size, truncated, ...parseBody(cut, mime) };
}

function requestBody(postData: string | undefined, mime: string | undefined): StoredBody | undefined {
  if (!postData) return undefined;
  if (/multipart\//i.test(mime ?? "")) return { mime: mime ?? "", size: Buffer.byteLength(postData), truncated: false, lines: ["[multipart body not recorded]"] };
  return textBody(postData, mime ?? "");
}

function responseBody(result: ResponseBody, mime: string | undefined): StoredBody | undefined {
  if (result.base64Encoded || !result.body) return undefined;
  const type = mime || (/^\s*[[{]/.test(result.body) ? "application/json" : "text/plain");
  if (!isText(type)) return undefined;
  return textBody(result.body, type);
}

function isText(mime: string): boolean {
  return /^text\//i.test(mime) || /json|xml|javascript|ecmascript|urlencoded|graphql|csv/i.test(mime);
}
