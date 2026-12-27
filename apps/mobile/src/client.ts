import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import {
  COMPANION_PATH, COMPANION_VERSION, companionCapabilities, companionEndpoint, companionHistory, conversationList, deviceToken, errorResponse, pairStatus,
  promptReceipt, requestId, serverEvent, turnPage, type CompanionErrorCode, type CompanionEvent, type PromptRequest,
} from "@pibrowser/companion-protocol";

export const localPreview = __DEV__ && Platform.OS === "web";
export interface Connection { endpoint: string; token: string }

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
  const endpoint = typeof value?.endpoint === "string" ? companionEndpoint(value.endpoint, localPreview) : null;
  const token = deviceToken.safeParse(value?.token);
  return endpoint && token.success ? { endpoint, token: token.data } : null;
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

async function json(endpoint: string, path: string, token?: string, body?: unknown): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(endpoint + COMPANION_PATH + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      credentials: "omit", redirect: "error", signal: controller.signal,
    });
    const value: unknown = await response.json().catch(() => null);
    if (response.ok) return value;
    const failure = errorResponse.safeParse(value);
    throw new CompanionError(failure.success ? failure.data.error : "failed");
  } finally { clearTimeout(timeout); }
}

export async function pair(connection: Connection, code: string, name: string) {
  return pairStatus.parse(await json(connection.endpoint, "/pair", undefined, { code, name, token: connection.token }));
}

export async function list(connection: Connection) {
  try {
    const history = companionHistory.parse(await json(connection.endpoint, "/history", connection.token));
    return { conversations: history.conversations, history: history.fullHistory };
  } catch (error) {
    if (!(error instanceof CompanionError) || error.code !== "not-found") throw error;
    const conversations = conversationList.parse(await json(connection.endpoint, "/conversations", connection.token));
    return { conversations, history: false };
  }
}

export async function olderTurns(connection: Connection, conversationId: string, before: number) {
  return turnPage.parse(await json(connection.endpoint, "/history/" + conversationId + "/before/" + before, connection.token));
}

export async function capabilities(connection: Connection) {
  try {
    const parsed = companionCapabilities.parse(await json(connection.endpoint, "/capabilities", connection.token));
    return { localExecution: parsed.localExecution, details: true };
  } catch (error) {
    if (error instanceof CompanionError && error.code === "not-found") return { localExecution: false, details: false };
    throw error;
  }
}

export async function send(connection: Connection, body: PromptRequest) {
  return promptReceipt.parse(await json(connection.endpoint, "/prompts", connection.token, body));
}

export async function receipt(connection: Connection, id: string) {
  return promptReceipt.parse(await json(connection.endpoint, "/requests/" + id, connection.token));
}

export async function stop(connection: Connection, conversationId: string, taskId: string): Promise<void> {
  await json(connection.endpoint, "/conversations/" + conversationId + "/stop", connection.token, { taskId });
}

export function subscribe(connection: Connection, conversationId: string, options: { details: boolean; history: boolean }, onEvent: (event: CompanionEvent) => void, onClose: (code: number) => void): () => void {
  const url = connection.endpoint.replace(/^http/, "ws") + COMPANION_PATH + "/events";
  const socket = new WebSocket(url);
  const timeout = setTimeout(() => socket.close(), 10_000);
  let incompatible = false;
  socket.onopen = () => socket.send(JSON.stringify({ version: COMPANION_VERSION, token: connection.token, conversationId,
    ...(options.details ? { details: true } : {}), ...(options.history ? { history: true } : {}) }));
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
