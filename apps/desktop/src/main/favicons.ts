// Page icons for the shell. A tab's favicon is fetched here, in the main process, with the tab's
// own session, and served to the shell from memory over a private scheme. The shell draws icons in
// its own views, which run on the default session and hold none of a tab's login state, so an <img>
// there cannot load an icon a site only serves to a signed-in browser: ONES answers an anonymous
// favicon request with JSON, and Chromium then leaves a broken-image placeholder in the tab.

import { createHash } from "node:crypto";
import type { Session } from "electron";
import { cleanBookmarkFavicon, isActiveSvg } from "./bookmarks";

/** The scheme the shell loads an icon from. It needs no privileged registration: an <img> in the
 * shell's own document loads it through the session's protocol handler, which also keeps the app
 * module loadable after the app is ready (a verify harness does exactly that). */
export const FAVICON_SCHEME = "pibrowser-icon";

/** An icon bigger than this is not a tab icon. The read stops there instead of buffering it. */
const MAX_BYTES = 1024 * 1024;
/** Icons kept in memory; the least recently shown goes first. */
const MAX_ENTRIES = 256;
/** Bytes kept in memory; the same order decides what goes, so a site that serves large icons
 * cannot grow the store without bound. */
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
/** A cached icon older than this is fetched again the next time a page announces it. */
const MAX_AGE_MS = 30 * 60 * 1000;
/** A URL that did not answer with an image is left alone for this long, so a site that never
 * serves one is not asked again on every page load. */
const RETRY_AFTER_MS = 5 * 60 * 1000;
/** Failed addresses remembered for RETRY_AFTER_MS; the oldest goes first, so a long-lived session
 * cannot grow the table with every address that never answered. */
const MAX_FAILURES = 256;
const FETCH_TIMEOUT_MS = 15_000;
/** A bookmark keeps its icon in its own file, so an icon too big for that is not stored. */
const MAX_BOOKMARK_BYTES = 256 * 1024;
/** What Chromium sends for an image, so a gateway that answers by content type sees an icon request. */
const IMAGE_ACCEPT = "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const ICO = [0x00, 0x00, 0x01, 0x00];
const CUR = [0x00, 0x00, 0x02, 0x00];
const BMP = [0x42, 0x4d];

interface Entry {
  /** The address the page announced. */
  url: string;
  bytes: Buffer;
  mime: string;
  fetchedAt: number;
  /** Changes with every fetch, so a refetched icon gets a new address and the shell loads it again. */
  version: number;
}

export interface FaviconRequest {
  /** The tab's own session: the icon is fetched with the page's login state. */
  session: Session;
  /** The session's partition; two windows can hold different logins for one address. */
  scope: string;
  url: string;
  /** The page that announced the icon; it becomes the Referer, and the partition's cookies are
   * sent, only when the icon is on the same origin as the page. */
  referer?: string;
}

function startsWith(bytes: Buffer, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte);
}

/** The image type the bytes are, or undefined when they are not an image the shell can show. The
 * answer does not trust the server's content type: a login wall answers a favicon request with
 * JSON or HTML, and a browser sniffs what it gets rather than believing the header. */
function imageTypeOf(bytes: Buffer): string | undefined {
  if (bytes.length < 4) return undefined;
  if (startsWith(bytes, PNG)) return "image/png";
  if (startsWith(bytes, JPEG)) return "image/jpeg";
  if (bytes.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (startsWith(bytes, ICO) || startsWith(bytes, CUR)) return "image/x-icon";
  if (startsWith(bytes, BMP)) return "image/bmp";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (bytes.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = bytes.subarray(8, 12).toString("latin1");
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  // SVG is the only text format a tab icon uses, with or without an XML declaration or a doctype.
  // Script, event-handler attributes and foreignObject are refused: the shell shows an icon as an
  // image today, and a document that never carries script stays harmless if a later consumer loads
  // it as a document.
  const head = bytes.subarray(0, Math.min(bytes.length, 4096)).toString("utf8").trimStart();
  const markup = head.startsWith("<svg") || /^<\?xml/i.test(head) || /^<!doctype\s+svg/i.test(head);
  if (markup && /<svg[\s>]/i.test(head)) {
    return isActiveSvg(bytes.toString("utf8")) ? undefined : "image/svg+xml";
  }
  return undefined;
}

function keyOf(scope: string, url: string): string {
  return createHash("sha1").update(`${scope}\n${url}`).digest("hex");
}

function addressOf(key: string, version: number): string {
  return `${FAVICON_SCHEME}://favicon/${key}?v=${version}`;
}

/** The response body, or null when it is larger than `limit`. A stream is read chunk by chunk, so a
 * server that sends more than it announced cannot make the shell buffer all of it. */
async function readAtMost(response: Response, limit: number): Promise<Buffer | null> {
  const body = response.body;
  if (!body) {
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > limit ? null : bytes;
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks, total);
}

export class FaviconStore {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<string | null>>();
  private readonly failures = new Map<string, number>();
  private bytes = 0;

  /** The address the shell can render right now, or null while the icon is not cached. */
  renderUrl(scope: string, url: string): string | null {
    const key = keyOf(scope, url);
    const entry = this.entries.get(key);
    if (!entry) return null;
    // Showing an icon is what keeps it: move it to the end, so the oldest unused entry goes first.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return addressOf(key, entry.version);
  }

  /** The bytes behind an address this store handed out. */
  read(address: string): Entry | undefined {
    const parsed = URL.parse(address);
    if (parsed?.protocol !== `${FAVICON_SCHEME}:`) return undefined;
    return this.entries.get(parsed.pathname.replace(/^\//, ""));
  }

  /** Fetches the icon with the tab's session and caches it; resolves to the address the shell
   * renders, or null when the address does not answer with an image. */
  resolve(request: FaviconRequest): Promise<string | null> {
    const key = keyOf(request.scope, request.url);
    const cached = this.entries.get(key);
    const known = cached ? addressOf(key, cached.version) : null;
    if (cached && Date.now() - cached.fetchedAt < MAX_AGE_MS) return Promise.resolve(known);
    const failedAt = this.failures.get(key);
    if (failedAt !== undefined) {
      if (Date.now() - failedAt < RETRY_AFTER_MS) return Promise.resolve(known);
      this.failures.delete(key);
    }
    const running = this.inflight.get(key);
    if (running) return running;
    const attempt = this.fetch(request).then((fetched) => {
      this.inflight.delete(key);
      if (!fetched) {
        this.markFailed(key);
        return known;
      }
      this.failures.delete(key);
      const version = Date.now();
      this.store(key, { url: request.url, ...fetched, fetchedAt: version, version });
      return addressOf(key, version);
    }).catch(() => {
      this.inflight.delete(key);
      this.markFailed(key);
      return known;
    });
    this.inflight.set(key, attempt);
    return attempt;
  }

  /** A bookmark's icon has to outlive the tab it came from, so it is kept as a data: URL that
   * holds the bytes. A data: URL the page declared is kept only when the bookmark store would keep
   * it (an image within the size limit); a web address stays a URL. Anything else, or an address
   * whose bytes are gone or too big, becomes null so the bar falls back on its own. */
  selfContained(address: string): string | null {
    if (!address.startsWith(`${FAVICON_SCHEME}:`)) return cleanBookmarkFavicon(address);
    const entry = this.read(address);
    if (!entry || entry.bytes.length > MAX_BOOKMARK_BYTES) return null;
    return `data:${entry.mime};base64,${entry.bytes.toString("base64")}`;
  }

  /** Records a failed fetch; the oldest entries go first so the table stays bounded. */
  private markFailed(key: string): void {
    this.failures.delete(key);
    this.failures.set(key, Date.now());
    while (this.failures.size > MAX_FAILURES) {
      const oldest = this.failures.keys().next();
      if (oldest.done) break;
      this.failures.delete(oldest.value);
    }
  }

  private store(key: string, entry: Entry): void {
    const previous = this.entries.get(key);
    if (previous) this.bytes -= previous.bytes.length;
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.bytes += entry.bytes.length;
    while (this.entries.size > MAX_ENTRIES || this.bytes > MAX_TOTAL_BYTES) {
      const oldest = this.entries.keys().next();
      if (oldest.done || oldest.value === key) break;
      const dropped = this.entries.get(oldest.value);
      if (dropped) this.bytes -= dropped.bytes.length;
      this.entries.delete(oldest.value);
    }
  }

  private async fetch({ session, url, referer }: FaviconRequest): Promise<{ bytes: Buffer; mime: string } | null> {
    const target = URL.parse(url);
    // Only web addresses serve an icon: a file:, data: or custom-scheme address named by a page
    // must not become a request from the main process.
    if (target?.protocol !== "http:" && target?.protocol !== "https:") return null;
    // The page's login state and address are for its own icons: a cross-origin icon URL (a CDN, or
    // a host the page merely names) is fetched without the partition's cookies and without a
    // Referer, so a page cannot make the main process send them to a host of its choosing.
    const sameOrigin = referer !== undefined && URL.parse(referer)?.origin === target.origin;
    let response: Response;
    try {
      response = await session.fetch(url, {
        credentials: sameOrigin ? "include" : "omit",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { Accept: IMAGE_ACCEPT, ...(sameOrigin && referer !== undefined ? { Referer: referer } : {}) },
      });
    } catch {
      return null;
    }
    if (!response.ok) return null;
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
    const bytes = await readAtMost(response, MAX_BYTES);
    if (!bytes) return null;
    const mime = imageTypeOf(bytes);
    return mime ? { bytes, mime } : null;
  }
}

/** The store the shell's icon scheme serves. */
export const favicons = new FaviconStore();

const attached = new WeakSet<Session>();

/** Serves cached icons to the shell. Only the default session gets the handler: the shell and its
 * own views are the one place that draws a tab's icon, and a page must not be able to ask whether
 * an address is cached, which would turn the store into a record of what the user has open. */
export function attachFaviconProtocol(target: Session): void {
  // A second registration of one scheme on one session throws, so the call is made once per session.
  if (attached.has(target)) return;
  attached.add(target);
  target.protocol.handle(FAVICON_SCHEME, (request) => {
    const entry = favicons.read(request.url);
    if (!entry) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(entry.bytes), {
      headers: {
        "Content-Type": entry.mime,
        "Content-Length": String(entry.bytes.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
