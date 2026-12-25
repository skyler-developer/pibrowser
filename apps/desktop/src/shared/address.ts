// Address input resolution (matrix D1): decides whether omnibox or composer input is a URL or a
// search, following the subset of Chrome's rules that matters in practice. Pure logic shared by
// the main process (omnibox, tab navigation) and the renderer (new-tab composer).

import type { SearchEngine } from "./ipc";

/** Only HTTP(S) addresses on the explicit loopback hosts used by local development servers. */
export function isDevelopmentPage(address: string): boolean {
  const url = URL.parse(address);
  return !!url && (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
    && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

const ENGINE_SEARCH: Record<SearchEngine, (query: string) => string> = {
  google: (query) => `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  duckduckgo: (query) => `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
  bing: (query) => `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
};

export const ENGINE_LABEL: Record<SearchEngine, string> = {
  google: "Google",
  duckduckgo: "DuckDuckGo",
  bing: "Bing",
};

/** Forces a search even when the text looks like a URL (context-menu "Search for ..."). */
export function engineSearchUrl(engine: SearchEngine, text: string): string {
  return ENGINE_SEARCH[engine](text);
}

export interface ResolvedInput {
  kind: "url" | "search";
  url: string;
}

/** Chrome's practical rules: explicit schemes, valid hosts, IPv4/IPv6, localhost and host:port are
 * URLs with a scheme added; whitespace or a bare word is a search. */
export function resolveInput(input: string, engine: SearchEngine): ResolvedInput {
  const text = input.trim();
  if (isUrlInput(text)) return { kind: "url", url: hasExplicitScheme(text) ? text : `https://${text}` };
  return { kind: "search", url: ENGINE_SEARCH[engine](text) };
}

/** True when the omnibox treats `input` as an address rather than a search, the same test
 * `resolveInput` applies. The dropdown shows the typed text as a URL row in that case. */
export function isUrlInput(input: string): boolean {
  const text = input.trim();
  return Boolean(text) && (hasExplicitScheme(text) || (!/\s/.test(text) && looksLikeHost(text)));
}

/** Schemes Chrome sends to the network as typed. `localhost:3000` must not parse as a scheme: a
 * colon followed only by digits is a port, not `scheme:` (Chrome treats it as a URL either way). */
function hasExplicitScheme(text: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  const scheme = match?.[1]?.toLowerCase();
  if (!match || !scheme) return false;
  if (/^\d+$/.test(text.slice(match[0].length))) return false;
  return KNOWN_SCHEMES.has(scheme) || text.slice(match[0].length).startsWith("//");
}

const KNOWN_SCHEMES = new Set(["http", "https", "file", "ftp", "about", "data", "javascript", "chrome", "chrome-extension", "view-source", "mailto", "ws", "wss", "pibrowser"]);

/** Schemes a browser page can show itself; every other scheme (`mailto:`, `tel:`, app links) belongs
 * to another application, as in Chrome. chrome-extension serves extension pages (options, popups). */
const PAGE_SCHEMES = new Set(["http", "https", "file", "ftp", "about", "data", "blob", "javascript", "view-source", "chrome", "chrome-extension", "devtools", "ws", "wss", "pibrowser"]);

/** The scheme of `url` when another application should open it, else null. */
export function externalProtocolOf(url: string): string | null {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim())?.[1]?.toLowerCase();
  return scheme && !PAGE_SCHEMES.has(scheme) ? scheme : null;
}

/** decodeURIComponent that returns null instead of throwing on malformed sequences (e.g. a lone `%`). */
export function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** True for host[/path][:port] inputs Chrome treats as URLs (not searches). */
function looksLikeHost(text: string): boolean {
  // A path or query means the user meant a URL even for otherwise ambiguous hosts.
  const host = text.split(/[/?#]/, 1)[0];
  if (!host) return false;
  if (/^localhost(:\d+)?$/i.test(host)) return true;
  if (/^\[[0-9a-f:]+\](:\d+)?$/i.test(host)) return true; // [IPv6]
  if (/^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(host)) return true; // full IPv4 only, as in Chrome
  // host[:port] with a real TLD (letter-only suffix of 2+ chars, or punycode).
  return /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)(?::\d+)?$/i.test(host);
}
