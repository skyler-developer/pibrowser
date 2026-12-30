import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import {
  COMPANION_PATH, companionHistoryPage, errorResponse, pairStatus,
  promptReceipt, requestId, serverEvent, turnPage, type CompanionErrorCode, type CompanionEvent, type PromptRequest,
} from "@pibrowser/companion-protocol";
import { RELAY_ID, RELAY_SECRET, relayEndpoint, type RelayTarget } from "@pibrowser/companion-protocol/relay";
import { relayComparison, relayDevicePublicKey } from "@pibrowser/companion-protocol/relay-crypto";
import { openRelay } from "./relay";

export const localPreview = __DEV__ && Platform.OS === "web";
export interface Connection extends RelayTarget { signingSeed: string }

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
  if (!value) return null;
  const { desktopId, publicKey, signingSeed } = value;
  const endpoint = typeof value.endpoint === "string" ? relayEndpoint(value.endpoint, localPreview) : null;
  if (!endpoint || typeof desktopId !== "string" || !RELAY_ID.test(desktopId) || typeof publicKey !== "string" ||
      !RELAY_SECRET.test(publicKey) || typeof signingSeed !== "string" || !RELAY_SECRET.test(signingSeed)) return null;
  return { endpoint, desktopId, publicKey, signingSeed };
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

export async function makeSigningSeed(): Promise<string> {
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

function request(connection: Connection, path: string, body?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const close = openRelay(connection, connection.signingSeed, {
      kind: "request", path: COMPANION_PATH + path, method: body === undefined ? "GET" : "POST", body,
    }, (value) => {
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

export async function pair(connection: Connection, code: string, name: string) {
  const result = pairStatus.parse(await request(connection, "/pair", { code, name }));
  if (result.status === "pending") {
    const deviceKey = relayDevicePublicKey(connection.signingSeed);
    if (result.comparison !== relayComparison(connection.desktopId, connection.publicKey, code, deviceKey)) throw new CompanionError("invalid-invite");
  }
  return result;
}

export async function list(connection: Connection) {
  const history = companionHistoryPage.parse(await request(connection, "/history"));
  const entries = new Map(history.conversations.map((entry) => [entry.id, entry]));
  const cursors = new Set<string>();
  let cursor = history.next;
  while (cursor) {
    if (cursors.has(cursor)) throw new CompanionError("busy");
    cursors.add(cursor);
    const next = companionHistoryPage.parse(await request(connection, "/history/page/" + cursor));
    for (const entry of next.conversations) entries.set(entry.id, entry);
    cursor = next.next;
  }
  return [...entries.values()];
}

export async function olderTurns(connection: Connection, conversationId: string, before: number) {
  return turnPage.parse(await request(connection, "/history/" + conversationId + "/before/" + before));
}

export async function send(connection: Connection, body: PromptRequest) {
  return promptReceipt.parse(await request(connection, "/prompts", body));
}

export async function receipt(connection: Connection, id: string) {
  return promptReceipt.parse(await request(connection, "/requests/" + id));
}

export async function stop(connection: Connection, conversationId: string, taskId: string): Promise<void> {
  await request(connection, "/conversations/" + conversationId + "/stop", { taskId });
}

export function subscribe(connection: Connection, conversationId: string, onEvent: (event: CompanionEvent) => void, onClose: (code: number) => void): () => void {
  const closeWith = (code: number) => { close(); onClose(code); };
  const close = openRelay(connection, connection.signingSeed, {
    kind: "request", method: "POST", path: COMPANION_PATH + "/events", body: { conversationId },
  }, (value) => {
    if (!value || typeof value !== "object" || !("kind" in value)) return closeWith(4426);
    if (value.kind === "heartbeat") return;
    if (value.kind === "close" && "code" in value && typeof value.code === "number") return closeWith(value.code);
    if (value.kind === "response" && "status" in value && typeof value.status === "number") {
      const failure = errorResponse.safeParse("body" in value ? value.body : null);
      if (failure.success && failure.data.error === "not-found") return closeWith(4404);
      if (failure.success && failure.data.error === "unauthorized") return closeWith(4401);
      return closeWith(value.status === 429 ? 1013 : value.status >= 500 ? 1011 : 4426);
    }
    if (value.kind !== "event" || !("data" in value)) return closeWith(4426);
    const event = serverEvent.safeParse(value.data);
    if (!event.success) return closeWith(4426);
    onEvent(event.data);
  }, () => onClose(1006));
  return close;
}
