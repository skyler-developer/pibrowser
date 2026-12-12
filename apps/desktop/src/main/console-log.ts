// Per-tab console log, two levels like the network log (ADR 0025): index.jsonl (one metadata line
// per console message, with a short preview) and <seq>.json (the full text of a long or multiline
// message, as `lines`). Recorded through webContents' 'console-message' event — never a second CDP
// debugger, which would collide with the network log's. Navigation keeps the log; closing the tab
// removes the directory. Secret-looking key values are masked and URL query parameters redacted;
// console text may still hold raw secrets, so it is recorded locally only.

import { appendFile, mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WebContents, WebFrameMain } from "electron";
import { redactText, redactUrl } from "./redact";

/** Preview in an index line; a longer or multiline message also gets a detail file. */
const PREVIEW_CHARS = 240;
/** A detail file stops here, marked `truncated`. */
const MAX_DETAIL_BYTES = 64 * 1024;
/** Physical lines of a detail file are split here, so a line-oriented `read` sees whole lines. */
const MAX_LINE_CHARS = 4 * 1024;
/** The index keeps at most this many lines; past it, the oldest go together with their detail files. */
const MAX_INDEX_ENTRIES = 2000;
const KEPT_INDEX_ENTRIES = 1500;
/** Messages waiting in memory once the write queue is this deep are dropped and counted in the index. */
const MAX_PENDING = 1000;
const INDEX_FILE = "index.jsonl";

/** The fields of Electron's 'console-message' event that this log records. */
interface ConsoleFields {
  message: string;
  level: "info" | "warning" | "error" | "debug";
  lineNumber: number;
  sourceId: string;
  frame?: WebFrameMain | null;
}

export class ConsoleLog {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** Removes everything the previous run left behind; logs are not meant to outlive their tabs. */
  static async purge(userData: string): Promise<void> {
    await rm(join(userData, "console"), { recursive: true, force: true });
  }

  attach(webContents: WebContents, tabId: string): TabConsoleLog {
    return new TabConsoleLog(join(this.root, tabId), webContents);
  }
}

/** The console log of one tab. Creates its directory lazily: a silent page leaves nothing behind. */
export class TabConsoleLog {
  private seq = 0;
  /** Writes run one at a time per tab so lines keep their order without blocking the main process. */
  private queue: Promise<void> = Promise.resolve();
  private indexCount = 0;
  /** Entries queued but not written yet; past MAX_PENDING they are dropped and counted. */
  private pending = 0;
  private dropped = 0;
  /** True while a dropped marker write sits in the queue; one at a time is enough. */
  private markerQueued = false;
  private stopped = false;
  private warned = false;

  private readonly dir: string;
  private readonly webContents: WebContents;

  constructor(
    dir: string,
    webContents: WebContents,
  ) {
    this.dir = dir;
    this.webContents = webContents;
  }

  /** Starts recording the page's console. Call before the first load, so startup messages are kept. */
  start(): void {
    this.webContents.on("console-message", this.onConsole);
  }

  /** Stops recording and deletes the directory once queued writes are through. Safe inside the webContents 'destroyed' event. */
  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (!this.webContents.isDestroyed()) this.webContents.removeListener("console-message", this.onConsole);
    void this.queue.then(() => rm(this.dir, { recursive: true, force: true })).catch((error: unknown) => this.warn(error));
  }

  /** Resolves once every queued write is done; lets a caller observe the files before close(). */
  settle(): Promise<void> {
    return this.queue;
  }

  private readonly onConsole = (event: ConsoleFields) => {
    if (this.stopped) return;
    this.record(event);
  };

  private record(event: ConsoleFields): void {
    if (this.pending >= MAX_PENDING) {
      this.dropped += 1;
      // One marker write at a time, queued at the first drop of a burst: it executes behind the
      // queued writes, counts what was dropped until then, and the next drop queues a fresh one.
      // A flood that ends without a following message still leaves its marker behind.
      if (!this.markerQueued) {
        this.markerQueued = true;
        const seq = ++this.seq;
        const t = new Date().toISOString();
        this.enqueue(async () => {
          const count = this.dropped;
          this.dropped = 0;
          this.markerQueued = false;
          if (count <= 0) return;
          await appendFile(join(this.dir, INDEX_FILE), `${JSON.stringify({ seq, t, kind: "dropped", count })}\n`);
          this.indexCount += 1;
          if (this.indexCount >= MAX_INDEX_ENTRIES) await this.compact();
        });
      }
      return;
    }
    const seq = ++this.seq;
    const t = new Date().toISOString();
    // Redacted once, so preview and detail carry the same result.
    const message = redactText(event.message ?? "");
    const sourceId = event.sourceId ? redactUrl(event.sourceId) : undefined;
    const frameUrl = event.frame?.url ? redactUrl(event.frame.url) : undefined;
    const messageBytes = Buffer.byteLength(event.message ?? "");
    const entry: Record<string, unknown> = { seq, t, level: event.level, preview: previewOf(message), messageBytes };
    if (sourceId) entry.sourceId = sourceId;
    if (event.lineNumber) entry.lineNumber = event.lineNumber;
    if (frameUrl) entry.frameUrl = frameUrl;
    const detail = detailOf(message);
    if (detail) {
      const file = `${seq}.json`;
      entry.detail = file;
      const record = { seq, level: event.level, size: messageBytes, truncated: detail.truncated, lines: detail.lines };
      this.enqueue(async () => {
        await writeFile(join(this.dir, file), `${JSON.stringify(record, null, 2)}\n`);
      });
    }
    this.writeEntry(entry);
  }

  private writeEntry(line: Record<string, unknown>): void {
    const text = JSON.stringify(line);
    this.enqueue(async () => {
      await appendFile(join(this.dir, INDEX_FILE), `${text}\n`);
      // Counted here, after the write: queued lines must not count, or a compaction reset would lose them.
      this.indexCount += 1;
      if (this.indexCount >= MAX_INDEX_ENTRIES) await this.compact();
    });
  }

  /** Cuts the index back to the newest KEPT_INDEX_ENTRIES entries (by seq) and drops their detail files. */
  private async compact(): Promise<void> {
    const path = join(this.dir, INDEX_FILE);
    // An unparseable line (truncated write, hand edit) is dropped here instead of failing the
    // compaction: failing would leave indexCount at the cap and retry on every later write.
    const parsed = (await readFile(path, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((text) => ({ text, seq: seqOf(text) }))
      .filter((line): line is { text: string; seq: number } => line.seq !== undefined);
    const seqs = parsed.map((line) => line.seq).sort((a, b) => a - b);
    const threshold = seqs[Math.max(0, seqs.length - KEPT_INDEX_ENTRIES)] ?? 0;
    const kept = parsed.filter((line) => line.seq >= threshold);
    await writeFile(path, `${kept.map((line) => line.text).join("\n")}\n`);
    this.indexCount = kept.length;
    for (const name of await readdir(this.dir)) {
      const seq = Number.parseInt(name, 10);
      if (seq && seq < threshold) await unlink(join(this.dir, name)).catch(() => undefined);
    }
  }

  private enqueue(write: () => Promise<void>): void {
    this.pending += 1;
    this.queue = this.queue
      .then(async () => {
        if (this.stopped) {
          this.pending -= 1;
          return;
        }
        try {
          await mkdir(this.dir, { recursive: true });
          await write();
        } finally {
          this.pending -= 1;
        }
      })
      .catch((error: unknown) => this.warn(error));
  }

  private warn(error: unknown): void {
    if (this.warned) return;
    this.warned = true;
    console.warn("[console-log]", error instanceof Error ? error.message : error);
  }
}

/** The index preview: a short message in full, a longer one its first line, cut at PREVIEW_CHARS. */
function previewOf(message: string): string {
  if (message.length <= PREVIEW_CHARS) return message;
  const firstLine = message.split("\n", 1)[0] ?? "";
  return `${firstLine.slice(0, PREVIEW_CHARS)}…`;
}

/** The detail of a message worth a file: a short single-line message has none. */
function detailOf(message: string): { lines: string[]; truncated: boolean } | null {
  if (message.length <= PREVIEW_CHARS && !message.includes("\n")) return null;
  let truncated = false;
  let cut = message;
  if (Buffer.byteLength(cut) > MAX_DETAIL_BYTES) {
    truncated = true;
    let chars = MAX_DETAIL_BYTES;
    while (Buffer.byteLength(cut.slice(0, chars)) > MAX_DETAIL_BYTES) chars = Math.floor(chars * 0.9);
    cut = cut.slice(0, chars);
  }
  const lines: string[] = [];
  for (const line of cut.split("\n")) {
    for (let i = 0; i < line.length || i === 0; i += MAX_LINE_CHARS) lines.push(line.slice(i, i + MAX_LINE_CHARS));
  }
  return { lines, truncated };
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
