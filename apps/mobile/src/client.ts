import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import {
  COMPANION_PATH, COMPANION_VERSION, companionCapabilities, companionEndpoint, companionHistoryPage, conversationList, deviceToken, errorResponse, pairStatus,
  promptReceipt, requestId, serverEvent, turnPage, type CompanionErrorCode, type CompanionEvent, type PromptRequest,
} from "@pibrowser/companion-protocol";
import { RELAY_ID, RELAY_SECRET, relayEndpoint, type RelayRequest, type RelayTarget } from "@pibrowser/companion-protocol/relay";
import { relayComparison, relayDevicePublicKey } from "@pibrowser/companion-protocol/relay-crypto";
import { openRelay } from "./relay";

export const localPreview = __DEV__ && Platform.OS === "web";
// The credential is a bearer token for Tailscale or a signing seed for the relay.
export interface Connection { endpoint: string; token: string; relay?: RelayTarget }

const credentialKey = "pibrowser-companion-connection";
const pendingKey = "pibrowser-companion-request";
const keychain = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

async function read(key: string): Promise<string | null> {
  if (Platform.OS !== "web") return SecureStore.getItemAsync(key, keychain);
  return localPreview ? globalThis.sessionStorage.getItem(key) : null;
}

async function write(key: string, value: string | null): Promise<void> {
  if (Platform.OS !== "web") {
    if (value !== null) await SecureStore.setItemAsync(key, value, keychain);
    else await SecureStore.deleteItemAsync(key, keychain);
  } else if (localPreview) {
    if (value !== null) globalThis.sessionStorage.setItem(key, value);
    else globalThis.sessionStorage.removeItem(key);
  }
}

export async function loadConnection(): Promise<Connection | null> {
  const saved = await read(credentialKey);
  if (!saved) return null;
  let value: Partial<Connection> | null = null;
  try {
    value = JSON.parse(saved) as Partial<Connection> | null;
  } catch {
    // A stored value that is not JSON is no connection at all; it must not block the app's start.
    return null;
  }
  const token = deviceToken.safeParse(value?.token);
  if (!token.success || typeof value?.endpoint !== "string") return null;
  if (value.relay !== undefined) {
    const endpoint = relayEndpoint(value.endpoint, localPreview);
    const relay = value.relay;
    if (!endpoint || !relay || typeof relay.desktopId !== "string" || typeof relay.publicKey !== "string" ||
        !RELAY_ID.test(relay.desktopId) || !RELAY_SECRET.test(relay.publicKey)) return null;
    return { endpoint, token: token.data, relay: { endpoint, desktopId: relay.desktopId, publicKey: relay.publicKey } };
  }
  const endpoint = companionEndpoint(value.endpoint, localPreview);
  return endpoint ? { endpoint, token: token.data } : null;
}

export async function saveConnection(connection: Connection | null): Promise<void> {
  await write(credentialKey, connection ? JSON.stringify(connection) : null);
  // The credentials are what pairing is for; a pending request that cannot be cleared must not
  // fail it and leave the phone believing it never paired.
  await write(pendingKey, null).catch(() => undefined);
}

export async function loadPending(): Promise<string | null> {
  const value = requestId.safeParse(await read(pendingKey));
  return value.success ? value.data : null;
}

export const savePending = (id: string | null) => write(pendingKey, id);

export async function makeToken(): Promise<string> {
  return Array.from(await Crypto.getRandomBytesAsync(32), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function makeRequestId(): string {
  return String(Date.now()) + "-" + Crypto.randomUUID();
}

export class CompanionError extends Error {
  constructor(readonly code: CompanionErrorCode) { super(code); }
}

function responseBody(status: number, value: unknown): unknown {
  if (status >= 200 && status < 300) return value;
  const failure = errorResponse.safeParse(value);
  throw new CompanionError(failure.success ? failure.data.error : "failed");
}

function relayRequest(target: RelayTarget, seed: string, request: RelayRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const close = openRelay(target, seed, request, (value) => {
      close();
      if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "response" ||
          !("status" in value) || typeof value.status !== "number" || !("body" in value)) {
        reject(new Error("Invalid relay response"));
        return;
      }
      try { resolve(responseBody(value.status, value.body)); }
      catch (error) { reject(error); }
    }, () => reject(new Error("Relay disconnected")));
  });
}

async function json(connection: Connection, path: string, body?: unknown, authorize = true): Promise<unknown> {
  const method = body === undefined ? "GET" : "POST";
  if (connection.relay) return relayRequest(connection.relay, connection.token, {
    kind: "request", path: COMPANION_PATH + path, method, token: relayDevicePublicKey(connection.token), body,
  });
  const token = authorize ? connection.token : undefined;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(connection.endpoint + COMPANION_PATH + path, {
      method,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      credentials: "omit", redirect: "error", signal: controller.signal,
    });
    const value: unknown = await response.json().catch(() => null);
    return responseBody(response.status, value);
  } finally { clearTimeout(timeout); }
}

export async function pair(connection: Connection, code: string, name: string) {
  const { relay } = connection;
  const token = relay ? relayDevicePublicKey(connection.token) : connection.token;
  const result = pairStatus.parse(await json(connection, "/pair", { code, name, token }, false));
  if (relay && result.status === "pending" && result.comparison !== relayComparison(relay.desktopId, relay.publicKey, code, token)) {
    throw new CompanionError("invalid-invite");
  }
  return result;
}

export async function list(connection: Connection) {
  try {
    const history = companionHistoryPage.parse(await json(connection, "/history"));
    if (!connection.relay || !history.next) return { conversations: history.conversations, history: history.fullHistory };
    const entries = new Map(history.conversations.map((entry) => [entry.id, entry]));
    const cursors = new Set<string>();
    let cursor: string | undefined = history.next;
    while (cursor) {
      if (cursors.has(cursor)) throw new CompanionError("busy");
      cursors.add(cursor);
      const next = companionHistoryPage.parse(await json(connection, "/history/page/" + cursor));
      for (const entry of next.conversations) entries.set(entry.id, entry);
      cursor = next.next;
    }
    return { conversations: [...entries.values()], history: history.fullHistory };
  } catch (error) {
    if (!(error instanceof CompanionError) || error.code !== "not-found") throw error;
    const conversations = conversationList.parse(await json(connection, "/conversations"));
    return { conversations, history: false };
  }
}

export async function olderTurns(connection: Connection, conversationId: string, before: number) {
  return turnPage.parse(await json(connection, "/history/" + conversationId + "/before/" + before));
}

export async function capabilities(connection: Connection) {
  try {
    const parsed = companionCapabilities.parse(await json(connection, "/capabilities"));
    return { localExecution: parsed.localExecution, details: true };
  } catch (error) {
    if (error instanceof CompanionError && error.code === "not-found") return { localExecution: false, details: false };
    throw error;
  }
}

export async function send(connection: Connection, body: PromptRequest) {
  return promptReceipt.parse(await json(connection, "/prompts", body));
}

export async function receipt(connection: Connection, id: string) {
  return promptReceipt.parse(await json(connection, "/requests/" + id));
}

export async function stop(connection: Connection, conversationId: string, taskId: string): Promise<void> {
  await json(connection, "/conversations/" + conversationId + "/stop", { taskId });
}

export function subscribe(connection: Connection, conversationId: string, options: { details: boolean; history: boolean }, onEvent: (event: CompanionEvent) => void, onClose: (code: number) => void): () => void {
  const token = connection.relay ? relayDevicePublicKey(connection.token) : connection.token;
  const body = { version: COMPANION_VERSION, token, conversationId,
    ...(options.details ? { details: true } : {}), ...(options.history ? { history: true } : {}) };
  if (connection.relay) {
    const closeWith = (code: number) => { close(); onClose(code); };
    const close = openRelay(connection.relay, connection.token, { kind: "request", method: "POST", path: COMPANION_PATH + "/events", token, body }, (value) => {
      if (!value || typeof value !== "object" || !("kind" in value)) return closeWith(4426);
      if (value.kind === "heartbeat") return;
      if (value.kind === "close" && "code" in value && typeof value.code === "number") return closeWith(value.code);
      if (value.kind === "response" && "status" in value && typeof value.status === "number") {
        // A busy desktop or a request that failed on its side is worth retrying; a request it will never accept is not.
        return closeWith(value.status === 429 ? 1013 : value.status >= 500 ? 1011 : 4426);
      }
      if (value.kind !== "event" || !("data" in value)) return closeWith(4426);
      const event = serverEvent.safeParse(value.data);
      if (!event.success) return closeWith(4426);
      onEvent(event.data);
    }, () => onClose(1006));
    return close;
  }
  const url = connection.endpoint.replace(/^http/, "ws") + COMPANION_PATH + "/events";
  const socket = new WebSocket(url);
  const timeout = setTimeout(() => socket.close(), 10_000);
  let incompatible = false;
  socket.onopen = () => socket.send(JSON.stringify(body));
  socket.onmessage = ({ data }) => {
    try {
      // A frame this app cannot read is a protocol mismatch, not a hiccup: reconnecting would only
      // repeat it, so the close says so.
      if (typeof data !== "string") { incompatible = true; socket.close(); return; }
      const event = serverEvent.parse(JSON.parse(data));
      if (event.type === "snapshot") clearTimeout(timeout);
      onEvent(event);
    } catch { incompatible = true; socket.close(); }
  };
  socket.onclose = (event) => { clearTimeout(timeout); onClose(incompatible ? 4426 : event.code); };
  socket.onerror = () => socket.close();
  return () => {
    clearTimeout(timeout);
    socket.onclose = null;
    socket.onmessage = null;
    socket.close();
  };
}
