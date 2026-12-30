export const RELAY_PATH = "/companion/relay/v1";
// Route and slot IDs are 192 random bits. The route locates a desktop; the end-to-end key is separate.
export const RELAY_ID = /^[0-9a-f]{48}$/;
export const RELAY_SECRET = /^[0-9a-f]{64}$/;
export const RELAY_SIGNATURE = /^[0-9a-f]{128}$/;
export const RELAY_BODY_LIMIT = 4 * 1024 * 1024;
/** The largest frame seal emits: unpadded base64url of the UTF-16LE body plus secretbox's 16-byte
 * tag. ceil(4n/3) is the exact unpadded base64 length (ceil(n/3)*4 would be the padded one). */
export const RELAY_FRAME_LIMIT = Math.ceil((RELAY_BODY_LIMIT + 16) * 4 / 3);
export const RELAY_REQUEST_LIMIT = 256 * 1024;
export const RELAY_TIMEOUT_MS = 15_000;
/** A slot that never delivers its first request is a squatter or a stalled phone: it gets this long, not the request budget. */
export const RELAY_HANDSHAKE_MS = 5_000;
/** Phones the relay routes to one desktop. */
export const RELAY_MAX_PEERS = 32;
/** Desktop slots above the relay's cap, so a real phone is admitted while an evicted slot's close is still in flight. */
export const RELAY_PEER_HEADROOM = 8;
export const RELAY_HEARTBEAT_MS = 20_000;
export const RELAY_HISTORY_PAGE = 250;

export interface RelayTarget {
  endpoint: string;
  desktopId: string;
  publicKey: string;
}

/** Request payload before the phone adds its device key and handshake signature. */
export interface RelayRequest {
  kind: "request";
  path: string;
  method: "GET" | "POST";
  body?: unknown;
}

export type RelayMessage =
  | { kind: "response"; status: number; body: unknown }
  | { kind: "event"; data: import("./index.js").CompanionEvent }
  | { kind: "heartbeat" }
  | { kind: "close"; code: number };

export function relayEndpoint(input: string, development = false): string | null {
  if (input.length > 254) return null;
  try {
    const url = new URL(input.trim());
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    if (url.protocol === "https:") return url.origin;
    if (development && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port) return url.origin;
  } catch { /* invalid URL */ }
  return null;
}

export function relaySocketUrl(endpoint: string, role: "desktop" | "phone", desktopId: string): string {
  return endpoint.replace(/^http/, "ws") + RELAY_PATH + "/" + role + "/" + desktopId;
}
