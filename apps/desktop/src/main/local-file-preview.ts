// One image from the agent's own files, read for the panel's preview. The path has to sit inside
// the roots the reveal action accepts, the bytes have to be an image by content, and the renderer
// never gets a file:// URL: it receives a data URL it can drop into an <img>.

import { open, stat, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { LocalFilePreview } from "../shared/ipc";
import { allowedRevealPath } from "./project-store";

/** The largest image the preview reads; a bigger file is reported, never truncated. */
export const PREVIEW_MAX_BYTES = 16 * 1024 * 1024;
/** The largest decoded bitmap the preview hands to the renderer: 32 megapixels is about 128 MB of
 * RGBA, which the panel can hold; a bigger picture would only risk the renderer's memory. The user
 * copy and the docs quote this number, so it is a round one. */
export const PREVIEW_MAX_PIXELS = 32_000_000;
/** No single side may exceed this, whatever the area. */
export const PREVIEW_MAX_SIDE = 16_384;
/** Enough bytes to recognise every supported image signature and to pass the declarations, comments
 * and doctype an SVG may put before its root element; a longer preamble reads as an unknown text. */
const HEADER_BYTES = 64 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type PreviewFailure = Extract<LocalFilePreview, { ok: false }>["reason"];

/** Reads `target` as an image; `roots` are the directories the shell lets the panel act in. */
export async function previewLocalImage(target: unknown, roots: readonly string[]): Promise<LocalFilePreview> {
  if (typeof target !== "string" || !target || hasControlCharacter(target)) return { ok: false, reason: "invalid" };
  // A share name would make Windows authenticate to a remote host; a relative path means nothing here.
  if (target.startsWith("\\\\") || target.startsWith("//") || !isAbsolute(target)) return { ok: false, reason: "outside" };
  const allowed = await allowedRevealPath(target, roots);
  if (!allowed) return { ok: false, reason: "outside" };
  // Refuse anything that is not a regular file before opening it: a directory cannot be opened on
  // every platform, and opening a FIFO or a device would block the handler.
  try {
    if (!(await stat(allowed)).isFile()) return { ok: false, reason: "not-file" };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
  let handle;
  try {
    handle = await open(allowed, "r");
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { ok: false, reason: "not-file" };
    if (info.size > PREVIEW_MAX_BYTES) return { ok: false, reason: "too-large" };
    const header = Buffer.alloc(Math.min(HEADER_BYTES, info.size));
    let sniffed = header;
    if (header.length) {
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      // A file that shrank between the stat and the read is sniffed on what was actually read.
      if (bytesRead < header.length) sniffed = header.subarray(0, bytesRead);
    }
    const mime = imageMime(sniffed, info.size);
    if (!mime) return { ok: false, reason: "not-image" };
    const body = await readBounded(handle, info.size);
    if (body.length > PREVIEW_MAX_BYTES) return { ok: false, reason: "too-large" };
    // The bytes may be small while the picture is not: a 16 MiB file can still decode to gigabytes.
    const size = imageSize(body, mime);
    if (size && (size.width > PREVIEW_MAX_SIDE || size.height > PREVIEW_MAX_SIDE || size.width * size.height > PREVIEW_MAX_PIXELS)) {
      return { ok: false, reason: "too-many-pixels" };
    }
    return { ok: true, path: allowed, name: basename(allowed), mime, bytes: body.length, dataUrl: `data:${mime};base64,${body.toString("base64")}` };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Reads the file to its end, never beyond PREVIEW_MAX_BYTES + 1 bytes: a file that grew after the
 * stat is followed to the cap instead of being cut at the old size, and one that already exceeds
 * the cap is refused without loading all of it into memory. */
async function readBounded(handle: FileHandle, size: number): Promise<Buffer> {
  let body = Buffer.allocUnsafe(Math.min(size + 1, PREVIEW_MAX_BYTES + 1));
  let filled = 0;
  for (;;) {
    while (filled < body.length) {
      const { bytesRead } = await handle.read(body, filled, body.length - filled, filled);
      if (bytesRead === 0) return body.subarray(0, filled);
      filled += bytesRead;
    }
    if (body.length > PREVIEW_MAX_BYTES) return body.subarray(0, filled);
    const grown = Buffer.allocUnsafe(Math.min(body.length * 2, PREVIEW_MAX_BYTES + 1));
    body.copy(grown, 0, 0, filled);
    body = grown;
  }
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function failureReason(error: unknown): PreviewFailure {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return "missing";
  // Windows and Linux refuse to open a directory at all; macOS opens it and the stat above refuses it.
  if (code === "EISDIR") return "not-file";
  if (code === "EACCES" || code === "EPERM") return "denied";
  return "unreadable";
}

/** The image type the first bytes announce, or null when they announce anything else. */
function imageMime(header: Buffer, size: number): string | null {
  if (header.length >= PNG.length && header.subarray(0, PNG.length).equals(PNG)) return "image/png";
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return "image/jpeg";
  const ascii = header.subarray(0, 12).toString("latin1");
  if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) return "image/gif";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return "image/webp";
  // "BM" alone is two bytes away from any text file: the header's reserved field has to be empty and
  // its pixel offset has to point inside the file.
  if (header.length >= 14 && header[0] === 0x42 && header[1] === 0x4d && header.readUInt32LE(6) === 0) {
    const offset = header.readUInt32LE(10);
    if (offset >= 26 && offset <= size) return "image/bmp";
  }
  if (isSvg(header)) return "image/svg+xml";
  return null;
}

/** The pixel size the bytes announce, or null when they announce none (an SVG, a truncated header,
 * or a layout this reader does not measure). Only a size it can read with certainty is returned, so
 * an unknown picture is never refused for its size. */
function imageSize(body: Buffer, mime: string): { width: number; height: number } | null {
  if (mime === "image/png") {
    // IHDR is the first chunk of a PNG; anything else at that offset is not a size to trust.
    if (body.length < 24 || body.subarray(12, 16).toString("latin1") !== "IHDR") return null;
    return { width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
  }
  if (mime === "image/gif") {
    if (body.length < 10) return null;
    return { width: body.readUInt16LE(6), height: body.readUInt16LE(8) };
  }
  if (mime === "image/bmp") {
    if (body.length < 26) return null;
    const header = body.readUInt32LE(14);
    // The 12-byte core header keeps 16-bit sizes; the 40-byte and larger headers keep 32-bit ones.
    if (header === 12) return { width: body.readUInt16LE(18), height: Math.abs(body.readInt16LE(20)) };
    if (header < 40) return null;
    // A top-down bitmap carries a negative height.
    return { width: Math.abs(body.readInt32LE(18)), height: Math.abs(body.readInt32LE(22)) };
  }
  if (mime === "image/webp") return webpSize(body);
  if (mime === "image/jpeg") return jpegSize(body);
  return null;
}

/** The canvas a WebP container announces: lossy (VP8 ), lossless (VP8L) or extended (VP8X). */
function webpSize(body: Buffer): { width: number; height: number } | null {
  const chunk = body.subarray(12, 16).toString("latin1");
  if (chunk === "VP8 ") {
    if (body.length < 30) return null;
    return { width: body.readUInt16LE(26) & 0x3fff, height: body.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (body.length < 25) return null;
    const bits = body.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    if (body.length < 30) return null;
    return { width: body.readUIntLE(24, 3) + 1, height: body.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/** The frame a JPEG announces in its first start-of-frame segment, or null when the segments do not
 * parse (an unusual file is then measured as unknown, never as a wrong size). */
function jpegSize(body: Buffer): { width: number; height: number } | null {
  let pos = 2;
  while (pos + 4 <= body.length) {
    if (body.readUInt8(pos) !== 0xff) return null;
    const marker = body.readUInt8(pos + 1);
    // 0xFF bytes may pad a marker; SOI, TEM and the restart markers carry no length.
    if (marker === 0xff) { pos += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
    const length = body.readUInt16BE(pos + 2);
    if (length < 2) return null;
    // SOF0..SOF15 announce the frame; DHT, JPG and DAC share the range without being frames.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (pos + 9 > body.length) return null;
      return { width: body.readUInt16BE(pos + 7), height: body.readUInt16BE(pos + 5) };
    }
    pos += 2 + length;
  }
  return null;
}

/** An SVG document: an optional declaration, comments and doctype, then <svg> as the root element. */
function isSvg(header: Buffer): boolean {
  let text = header.toString("utf8").replace(/^\uFEFF/, "").trimStart();
  for (;;) {
    if (text.startsWith("<?")) {
      const end = text.indexOf("?>");
      if (end === -1) return false;
      text = text.slice(end + 2).trimStart();
    } else if (text.startsWith("<!--")) {
      const end = text.indexOf("-->");
      if (end === -1) return false;
      text = text.slice(end + 3).trimStart();
    } else if (/^<!DOCTYPE/i.test(text)) {
      const end = text.indexOf(">");
      if (end === -1) return false;
      text = text.slice(end + 1).trimStart();
    } else {
      return /^<svg[\s>]/i.test(text);
    }
  }
}
