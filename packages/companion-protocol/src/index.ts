import { z } from "zod";
import { RELAY_ID, RELAY_SECRET, relayEndpoint, type RelayTarget } from "./relay.js";

export const COMPANION_VERSION = 1;
export const COMPANION_PORT = 43176;
export const COMPANION_PATH = "/companion/v1";
export const MAX_PROMPT = 12_000;
export const MAX_REPLY = 32_000;
export const MAX_TURNS = 30;
export const MAX_CONVERSATIONS = 500;
export const REQUEST_LIFETIME_MS = 15 * 60_000;

export const recordId = z.string().regex(/^[A-Za-z0-9-]{1,200}$/);
export const requestId = z.string().regex(/^\d{13}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
export const deviceToken = z.string().regex(/^[0-9a-f]{64}$/);
const pairCode = z.string().regex(/^[0-9a-f]{48}$/);
// Control characters and the bidirectional formatting characters are refused: a device name is shown
// on the desktop's confirmation row, where they could reorder what the user is asked to approve.
export const deviceName = z.string().trim().min(1).max(60).regex(/^[^\u0000-\u001f\u007f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]*$/u);
export const pairRequest = z.strictObject({ code: pairCode, name: deviceName, token: deviceToken });
export const pairStatus = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending"), comparison: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ status: z.literal("paired"), id: z.uuid() }),
]);

export const companionMode = z.enum(["chat", "local"]);
export type CompanionMode = z.infer<typeof companionMode>;
export const companionCapabilities = z.strictObject({ localExecution: z.boolean() });

export const promptRequest = z.strictObject({
  requestId,
  conversationId: recordId.optional(),
  text: z.string().trim().min(1).max(MAX_PROMPT),
  mode: companionMode.optional(),
});
export type PromptRequest = z.infer<typeof promptRequest>;

export const promptReceipt = z.strictObject({ conversationId: recordId, taskId: recordId });
export type PromptReceipt = z.infer<typeof promptReceipt>;

const turnStatus = z.enum(["running", "done", "done-warnings", "needs-handoff", "needs-review", "cancelled", "failed", "interrupted"]);
const activityKind = z.enum(["browser", "command", "file", "other"]);
export type CompanionActivityKind = z.infer<typeof activityKind>;
const attention = z.enum(["sign-in", "desktop-action", "blocked-site", "review"]);
export type CompanionAttention = z.infer<typeof attention>;
const turn = z.strictObject({
  id: recordId,
  prompt: z.string().max(MAX_PROMPT),
  reply: z.string().max(MAX_REPLY),
  status: turnStatus,
  mode: companionMode.optional(),
  progress: z.strictObject({ active: activityKind.optional(), completed: z.int().nonnegative(), attention: attention.optional() }).optional(),
});
export type CompanionTurn = z.infer<typeof turn>;

const summary = z.strictObject({ id: recordId, title: z.string().max(500), updatedAt: z.iso.datetime(), status: turnStatus });
export const conversationList = z.array(summary).max(MAX_CONVERSATIONS);
const projectLabel = z.strictObject({ id: z.string().min(1).max(200), name: z.string().max(256) });
const historySummary = summary.extend({ project: projectLabel.optional(), starred: z.literal(true).optional(), readOnly: z.literal(true).optional() });
export const companionHistory = z.strictObject({ fullHistory: z.boolean(), conversations: z.array(historySummary) });
export const companionHistoryPage = companionHistory.extend({ next: recordId.optional() });
export type CompanionSummary = z.infer<typeof historySummary>;
export const historyCursor = z.int().nonnegative();
export const turnPage = z.strictObject({ turns: z.array(turn).max(MAX_TURNS), olderThan: historyCursor.optional() });
export const conversationSnapshot = turnPage.extend({ id: recordId, title: z.string().max(500), project: projectLabel.optional(), readOnly: z.literal(true).optional() });
export type CompanionConversation = z.infer<typeof conversationSnapshot>;
export type CompanionTurnPage = z.infer<typeof turnPage>;

export const subscribeRequest = z.strictObject({ version: z.literal(COMPANION_VERSION), token: deviceToken, conversationId: recordId, details: z.literal(true).optional(), history: z.literal(true).optional() });
export const serverEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("snapshot"), conversation: conversationSnapshot }),
  z.strictObject({ type: z.literal("turn"), conversationId: recordId, turn }),
  z.strictObject({ type: z.literal("delta"), conversationId: recordId, taskId: recordId, text: z.string().max(MAX_REPLY) }),
]);
export type CompanionEvent = z.infer<typeof serverEvent>;

export const errorCode = z.enum(["bad-request", "unauthorized", "local-disabled", "invalid-invite", "not-found", "busy", "offline", "uncertain", "conflict", "expired", "limited", "incompatible", "failed"]);
export type CompanionErrorCode = z.infer<typeof errorCode>;
export const errorResponse = z.strictObject({ error: errorCode });

export function companionEndpoint(input: string, development = false): string | null {
  if (input.length > 254) return null;
  try {
    const url = new URL(input.trim());
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    if (url.protocol === "https:" && /^[a-z\d][a-z\d.-]*\.ts\.net$/.test(url.hostname)) return url.origin;
    if (development && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port === String(COMPANION_PORT)) return url.origin;
  } catch { /* invalid URL */ }
  return null;
}

export function pairingLink(endpoint: string, code: string): string {
  return "pibrowser-companion://pair?v=" + COMPANION_VERSION + "&endpoint=" + encodeURIComponent(endpoint) + "&code=" + code;
}

export function relayPairingLink(target: RelayTarget, code: string): string {
  return "pibrowser-companion://pair?v=2&endpoint=" + encodeURIComponent(target.endpoint) +
    "&desktop=" + target.desktopId + "&key=" + target.publicKey + "&code=" + code;
}

export function readPairingLink(input: string, development = false): { endpoint: string; code: string; relay?: RelayTarget } | null {
  if (input.length > 600) return null;
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "pibrowser-companion:" || url.host !== "pair" || url.pathname || url.username || url.password || url.hash) return null;
    const version = url.searchParams.get("v");
    const code = pairCode.safeParse(url.searchParams.get("code"));
    if (!code.success) return null;
    const address = url.searchParams.get("endpoint") ?? "";
    if (version === String(COMPANION_VERSION)) {
      const endpoint = companionEndpoint(address, development);
      return endpoint ? { endpoint, code: code.data } : null;
    }
    if (version === "2") {
      const endpoint = relayEndpoint(address, development);
      const desktopId = url.searchParams.get("desktop") ?? "";
      const publicKey = url.searchParams.get("key") ?? "";
      if (endpoint && RELAY_ID.test(desktopId) && RELAY_SECRET.test(publicKey)) {
        return { endpoint, code: code.data, relay: { endpoint, desktopId, publicKey } };
      }
    }
  } catch { /* invalid pairing link */ }
  return null;
}
