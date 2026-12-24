/** What the shell accepts from the renderer when it saves a replay export (replay-export.ts): a file
 * name it normalizes and the HTML it writes. The renderer is the trust boundary here, so neither is
 * trusted: the name loses path separators and control characters, the document is a string under a
 * size cap. Electron-free so tools/replay-export.test.mjs covers it; the shell turns a refusal into
 * the message the renderer shows. */

import { safeFileName } from "./file-name";

/** A replay with pasted images inlined can be tens of megabytes; beyond this the export is refused. */
export const REPLAY_HTML_MAX = 64 * 1024 * 1024;
/** The stem's cap in UTF-8 bytes: 200 CJK characters would be 600 bytes, past the 255 bytes macOS
 * allows a file name, so the cap counts bytes and never splits a character. */
const NAME_MAX_BYTES = 200;

/** The document the renderer handed over, or why the shell refuses it. */
export type ReplayHtml = { ok: true; html: string } | { ok: false; reason: "not-text" | "too-large" };

function cutToBytes(text: string, max: number): string {
  let end = 0;
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes > max) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** The file name the save dialog proposes: path separators, control characters and the characters
 * macOS and Windows refuse in names become "-", runs of blanks collapse, the stem is cut to
 * NAME_MAX_BYTES, and the name always ends in `.html`. A name with nothing left reads
 * `<fallback>.html`. */
export function replayFileName(raw: unknown, fallback: string): string {
  const base = typeof raw === "string" ? raw : "";
  const cleaned = base.normalize("NFC").replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, "-").replace(/\s+/g, " ").trim().replace(/^[-.\s]+/, "");
  const stem = safeFileName(cutToBytes(cleaned.replace(/\.html$/i, "").trim() || fallback, NAME_MAX_BYTES).trim(), fallback);
  return `${stem}.html`;
}

/** Validates the document before any dialog opens: it must be a string under REPLAY_HTML_MAX. */
export function replayHtml(raw: unknown): ReplayHtml {
  if (typeof raw !== "string") return { ok: false, reason: "not-text" };
  if (Buffer.byteLength(raw, "utf8") > REPLAY_HTML_MAX) return { ok: false, reason: "too-large" };
  return { ok: true, html: raw };
}
