import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  COMPANION_PATH, MAX_PROMPT, MAX_REPLY, MAX_TURNS, REQUEST_LIFETIME_MS,
  deviceName, historyCursor, pairRequest, pairingLink, promptRequest, recordId, requestId, subscribeRequest,
  type CompanionActivityKind, type CompanionAttention, type CompanionConversation, type CompanionErrorCode, type CompanionEvent, type CompanionSummary, type CompanionTurn, type CompanionTurnPage,
  type PromptReceipt, type PromptRequest,
} from "@pibrowser/companion-protocol";
import { RELAY_BODY_LIMIT, RELAY_HISTORY_PAGE, RELAY_ID, RELAY_SECRET, RELAY_SIGNATURE, relayEndpoint } from "@pibrowser/companion-protocol/relay";
import { keyToHex, relayComparison, relayKeyPair } from "@pibrowser/companion-protocol/relay-crypto";
import type { CompanionSettingsView, CompanionRelayState } from "../shared/companion";
import type { AgentEvent, TaskMeta, TaskOutcome } from "../shared/ipc";
import type { AgentProcess } from "./agent";
import { CompanionRelay, newRelayIdentity, type RelayPeer } from "./companion-relay";
import { SerializedQueue } from "./serialized-queue";
import type { KeyEncryption } from "./settings";
import type { TaskStore } from "./task-store";
import { t } from "./ui-text";

const INVITE_MS = 3 * 60_000;
const MAX_DEVICES = 10;
const MAX_LOCAL_ADMISSIONS = 2000;
const MAX_SUBSCRIPTIONS = 24;
const MAX_BODY = 96 * 1024;

const deviceSchema = z.strictObject({ id: z.uuid(), name: deviceName, hash: z.string().regex(RELAY_SECRET) });
const relaySecrets = z.strictObject({ privateKey: z.string().regex(RELAY_SECRET), accessKey: z.string().regex(RELAY_SECRET) });
const configSchema = z.strictObject({
  enabled: z.boolean(), endpoint: z.string(), devices: z.array(deviceSchema).max(MAX_DEVICES),
  relay: z.strictObject({ desktopId: z.string().regex(RELAY_ID), publicKey: z.string().regex(RELAY_SECRET), encrypted: z.string().min(1).max(4096) }).optional(),
  localAdmissions: z.array(z.strictObject({ taskId: recordId, expiresAt: z.int().nonnegative() })).max(MAX_LOCAL_ADMISSIONS).optional(),
});
const relayRequest = z.strictObject({ kind: z.literal("request"), method: z.enum(["GET", "POST"]), path: z.string().min(1).max(256),
  deviceKey: z.string().regex(RELAY_SECRET), signature: z.string().regex(RELAY_SIGNATURE), body: z.unknown().optional() });
type Device = z.infer<typeof deviceSchema>;
type Config = z.infer<typeof configSchema>;
type PendingPair = { name: string; hash: string; comparison: string };
type Invitation = { code: string; expiresAt: number; pending?: PendingPair; paired?: Device };
type Subscriber = {
  deviceId: string;
  conversationId: string;
};
const HISTORY_CHANGED = 4411;
type LiveTurn = {
  deviceId: string;
  conversationId: string;
  remote: boolean;
  tools: Map<string, CompanionActivityKind>;
  turn: CompanionTurn;
};

interface CompanionOptions {
  userData: string;
  development: boolean;
  encryption: KeyEncryption;
  tasks: TaskStore;
  agentFor(sessionFile: string | undefined): AgentProcess | undefined;
  activeAgent(taskId: string): AgentProcess | undefined;
  onChange(view: CompanionSettingsView): void;
}

class RequestError extends Error {
  constructor(readonly status: number, readonly code: CompanionErrorCode) { super(code); }
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The invite code is the only secret a pairing request carries, and a relay makes pairing reachable
 * from anywhere: compare it without leaking its bytes through timing. */
function sameCode(expected: string, supplied: string): boolean {
  const known = Buffer.from(expected, "hex");
  const offered = Buffer.from(supplied, "hex");
  return known.length === offered.length && timingSafeEqual(known, offered);
}

function remoteTaskId(deviceId: string, id: string): string {
  return "mobile-" + hash(JSON.stringify([deviceId, id]));
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new RequestError(400, "bad-request");
  return result.data;
}

function activityKind(tool: string): CompanionActivityKind {
  if (tool === "browser_js") return "browser";
  if (tool === "bash" || tool === "powershell") return "command";
  if (["read", "write", "edit", "create_docx", "create_xlsx"].includes(tool)) return "file";
  return "other";
}

function receiptAttention(event: Extract<AgentEvent, { kind: "browser-receipt" }>, previous?: CompanionAttention): CompanionAttention | undefined {
  if (event.issues.some(({ code }) => code === "AUTHENTICATION_REQUIRED")) return "sign-in";
  if (event.issues.some(({ code }) => code === "SITE_ACCESS_BLOCKED")) return "blocked-site";
  const latestAction = event.issues.findLast(({ code }) => code === "WAITING_FOR_USER" || code === "USER_ACTION");
  if (latestAction?.code === "WAITING_FOR_USER") return "desktop-action";
  if (event.status === "uncertain" || event.issues.some(({ code }) => code === "TARGET_NOT_READY")) return "review";
  return latestAction?.code === "USER_ACTION" && previous === "desktop-action" ? undefined : previous;
}

function closeReader(peer: RelayPeer, code: number): void {
  peer.send({ kind: "close", code });
  peer.close();
}

export class CompanionService {
  private readonly file: string;
  private readonly settings = new SerializedQueue();
  private config: Config = { enabled: false, endpoint: "", devices: [] };
  private inviteState?: Invitation;
  private inviteTimer?: NodeJS.Timeout;
  private relay?: CompanionRelay;
  private relayState?: CompanionRelayState;
  private closed = false;
  private readonly subscriptions = new Map<RelayPeer, Subscriber>();
  private readonly live = new Map<string, LiveTurn>();
  private readonly sending = new Map<string, { requestHash: string; result: Promise<PromptReceipt> }>();
  private readonly submittingConversations = new Set<string>();

  constructor(private readonly options: CompanionOptions) {
    this.file = join(options.userData, "companion.json");
    try {
      const config = configSchema.parse(JSON.parse(readFileSync(this.file, "utf8")));
      if (config.relay && relayEndpoint(config.endpoint, options.development) === config.endpoint) this.config = config;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[companion] could not load device settings");
    }
  }

  view(): CompanionSettingsView {
    const invite = this.inviteState;
    const { relay, endpoint } = this.config;
    return {
      enabled: this.config.enabled, endpoint, development: this.options.development,
      relayState: this.relayState, relayKeySaved: Boolean(relay),
      devices: this.config.devices.map(({ id, name }) => ({ id, name })),
      ...(relay && this.relayState === "online" && invite && !invite.paired && invite.expiresAt > Date.now() ? {
        invitation: {
          link: pairingLink({ endpoint, desktopId: relay.desktopId, publicKey: relay.publicKey }, invite.code),
          expiresAt: invite.expiresAt,
          ...(invite.pending ? { pending: { name: invite.pending.name, comparison: invite.pending.comparison } } : {}),
        },
      } : {}),
    };
  }

  restore(): Promise<void> {
    return this.settings.run(async () => {
      const { relay, enabled } = this.config;
      if (!enabled || !relay) return;
      try { this.startRelay(await this.readRelaySecrets(relay)); }
      catch { this.relayState = "storage"; this.changed(); }
    });
  }

  enable(input: unknown, key?: unknown): Promise<CompanionSettingsView> {
    return this.settings.run(() => this.enableRelay(input, key));
  }

  private async readRelaySecrets(relay: NonNullable<Config["relay"]>): Promise<z.infer<typeof relaySecrets>> {
    const decrypted = await this.options.encryption.decrypt(Buffer.from(relay.encrypted, "base64"));
    const secrets = relaySecrets.parse(JSON.parse(decrypted));
    if (keyToHex(relayKeyPair(secrets.privateKey).publicKey) !== relay.publicKey) throw new Error("Invalid relay identity");
    return secrets;
  }

  private async enableRelay(input: unknown, key: unknown): Promise<CompanionSettingsView> {
    if (this.closed) throw new Error("Companion is closed");
    const endpoint = typeof input === "string" ? relayEndpoint(input, this.options.development) : null;
    if (!endpoint) throw new Error("Invalid relay address");
    if (this.config.enabled) throw new Error("Disable the current companion connection first");
    const previous = this.config;
    const saved = endpoint === previous.endpoint ? previous.relay : undefined;
    const suppliedKey = typeof key === "string" && key.trim() ? key.trim() : undefined;
    const existing = saved ? await this.readRelaySecrets(saved).catch((error: unknown) => {
      if (!suppliedKey) throw error;
      // The supplied key permits recovering from a lost OS credential store. The replacement
      // must receive a new identity and go through pairing again.
      return undefined;
    }) : undefined;
    const accessKey = suppliedKey ?? existing?.accessKey;
    if (!accessKey || !RELAY_SECRET.test(accessKey)) throw new Error("Invalid relay access key");
    let relay = saved;
    let privateKey = existing?.privateKey;
    if (!saved || accessKey !== existing?.accessKey) {
      const identity = saved && privateKey ? { ...saved, privateKey } : newRelayIdentity();
      if (!await this.options.encryption.isAvailable()) throw new Error("Secure storage is unavailable");
      const encrypted = await this.options.encryption.encrypt(JSON.stringify({ privateKey: identity.privateKey, accessKey }));
      relay = { desktopId: identity.desktopId, publicKey: identity.publicKey, encrypted: encrypted.toString("base64") };
      privateKey = identity.privateKey;
    }
    if (this.closed || !relay || !privateKey) throw new Error("Relay identity unavailable");
    this.save({ ...previous, relay, endpoint, enabled: true, devices: existing ? previous.devices : [] });
    this.startRelay({ privateKey, accessKey });
    return this.view();
  }

  private startRelay(secrets: z.infer<typeof relaySecrets>): void {
    const { relay, endpoint } = this.config;
    if (!relay || this.closed) return;
    this.relay = new CompanionRelay({
      ...secrets,
      target: { endpoint, desktopId: relay.desktopId, publicKey: relay.publicKey },
      onState: (state) => { this.relayState = state; this.changed(); },
      onMessage: (peer, message) => this.handleRelay(peer, message),
      onClose: (peer) => this.subscriptions.delete(peer),
    });
    this.relay.start();
  }

  disable(): Promise<CompanionSettingsView> {
    return this.settings.run(async () => {
      this.save({ ...this.config, enabled: false });
      this.cancelRemoteLocal();
      this.stop();
      return this.changed();
    });
  }

  invite(): CompanionSettingsView {
    if (this.relayState !== "online") {
      throw new Error(t("请先开启手机连接。", "Turn on mobile connection first."));
    }
    if (this.config.devices.length >= MAX_DEVICES) throw new Error(t("已达到配对上限，请先移除一台设备。", "Device limit reached. Remove a device first."));
    this.clearInvitation();
    this.inviteState = { code: randomBytes(24).toString("hex"), expiresAt: Date.now() + INVITE_MS };
    this.inviteTimer = setTimeout(() => { this.clearInvitation(); this.changed(); }, INVITE_MS);
    this.inviteTimer.unref();
    return this.changed();
  }

  copyInvitation(copy: (link: string) => void): void {
    const link = this.view().invitation?.link;
    if (!link) throw new Error(t("配对码已过期，请重新生成。", "The pairing code expired. Generate a new one."));
    copy(link);
  }

  decide(comparison: unknown, allow: unknown): Promise<CompanionSettingsView> {
    return this.settings.run(async () => {
      const invite = this.inviteState;
      if (!invite || invite.expiresAt <= Date.now() || !invite.pending || invite.paired || invite.pending.comparison !== comparison || typeof allow !== "boolean") {
        throw new Error(t("这次配对请求已失效。", "This pairing request has expired."));
      }
      if (allow) {
        const { name, hash } = invite.pending;
        const device = { id: randomUUID(), name, hash };
        this.save({ ...this.config, devices: [...this.config.devices, device] });
        invite.paired = device;
      } else this.clearInvitation();
      return this.changed();
    });
  }

  revoke(id: unknown): Promise<CompanionSettingsView> {
    return this.settings.run(async () => {
      if (!this.config.devices.some((device) => device.id === id)) return this.view();
      this.save({ ...this.config, devices: this.config.devices.filter((device) => device.id !== id) });
      if (typeof id === "string") this.cancelRemoteLocal(id);
      if (this.inviteState?.paired?.id === id) this.clearInvitation();
      for (const [peer, sub] of this.subscriptions) if (sub.deviceId === id) closeReader(peer, 4401);
      return this.changed();
    });
  }

  close(): void {
    this.closed = true;
    this.stop();
  }

  taskStarted(deviceId: string, conversationId: string, task: TaskMeta, remote: boolean): void {
    const turn: CompanionTurn = { id: task.id, prompt: task.text.slice(0, MAX_PROMPT), reply: "", status: "running", mode: task.mode,
      ...(task.mode === "local" ? { progress: { completed: 0 } } : {}) };
    const live = { deviceId, conversationId, remote, turn, tools: new Map<string, CompanionActivityKind>() };
    this.live.set(task.id, live);
    this.publishTurn(live);
  }

  taskEvent(taskId: string | null, event: AgentEvent): void {
    const live = taskId ? this.live.get(taskId) : undefined;
    if (!live) return;
    if (event.kind === "text_delta") {
      const text = event.delta.slice(0, MAX_REPLY - live.turn.reply.length);
      live.turn.reply += text;
      if (text) this.broadcast(live.conversationId, { type: "delta", conversationId: live.conversationId, taskId: live.turn.id, text });
      return;
    }
    if (event.kind === "message" || (event.kind === "done" && event.text)) live.turn.reply = event.text.slice(0, MAX_REPLY);
    else if (!live.turn.progress) return;
    else if (event.kind === "tool") {
      if (event.phase === "start") live.tools.set(event.callId, activityKind(event.tool));
      else {
        live.tools.delete(event.callId);
        live.turn.progress.completed++;
      }
      live.turn.progress.active = [...live.tools.values()].at(-1);
    } else if (event.kind === "blocked") live.turn.progress.attention = "blocked-site";
    else if (event.kind === "browser-receipt") {
      const attention = receiptAttention(event, live.turn.progress.attention);
      if (attention === live.turn.progress.attention) return;
      live.turn.progress.attention = attention;
    } else return;
    this.publishTurn(live);
  }

  taskFinished(taskId: string, outcome: TaskOutcome): void {
    const live = this.live.get(taskId);
    if (live) {
      this.live.delete(taskId);
      live.turn.status = outcome;
      if (live.turn.progress) live.turn.progress.active = undefined;
      this.publishTurn(live);
      return;
    }
    if (!this.subscriptions.size) return;
    const conversationId = this.options.tasks.companionConversationOfTask(taskId);
    if (conversationId) this.refreshReaders(conversationId);
  }

  refreshReaders(conversationId: string, removed = false): void {
    for (const [peer, sub] of this.subscriptions) {
      if (sub.conversationId === conversationId) closeReader(peer, removed ? 4404 : HISTORY_CHANGED);
    }
  }

  private publishTurn(live: LiveTurn): void {
    this.broadcast(live.conversationId, { type: "turn", conversationId: live.conversationId, turn: live.turn });
  }

  private cancelRemoteLocal(deviceId?: string): void {
    for (const live of this.live.values()) {
      if (live.remote && live.turn.mode === "local" && (deviceId === undefined || live.deviceId === deviceId)) {
        this.options.activeAgent(live.turn.id)?.cancel(live.turn.id);
      }
    }
  }

  private save(config: Config): void {
    const temp = this.file + ".tmp";
    try {
      writeFileSync(temp, JSON.stringify(configSchema.parse(config)), { mode: 0o600 });
      renameSync(temp, this.file);
      this.config = config;
    } catch (error) {
      try { rmSync(temp, { force: true }); } catch { /* keep original failure */ }
      throw error;
    }
  }

  private changed(): CompanionSettingsView {
    const view = this.view();
    this.options.onChange(view);
    return view;
  }

  private clearInvitation(): void {
    clearTimeout(this.inviteTimer);
    this.inviteTimer = undefined;
    this.inviteState = undefined;
  }

  private stop(): void {
    this.clearInvitation();
    this.relay?.stop();
    this.relay = undefined;
    this.relayState = undefined;
    this.subscriptions.clear();
  }

  private async handleRelay(peer: RelayPeer, message: unknown): Promise<boolean> {
    if (peer.closed) return false;
    try {
      if (!this.isServing()) throw new RequestError(503, "offline");
      const { deviceKey, signature, path, method, body } = parse(relayRequest, message);
      if (!peer.verifyDevice(deviceKey, signature)) { peer.close(); return false; }
      if (!path.startsWith(COMPANION_PATH + "/")) throw new RequestError(404, "incompatible");
      if (Buffer.byteLength(JSON.stringify(body ?? null)) > MAX_BODY) throw new RequestError(413, "bad-request");
      const route = path.slice(COMPANION_PATH.length);
      const deviceHash = hash(deviceKey);
      if (method === "POST" && route === "/pair") {
        const result = this.pair(parse(pairRequest, body), deviceKey, deviceHash);
        peer.send({ kind: "response", status: result.status === "pending" ? 202 : 200, body: result });
      } else {
        const device = this.config.devices.find((entry) => entry.hash === deviceHash);
        if (!device) throw new RequestError(401, "unauthorized");
        if (method === "POST" && route === "/events") {
          if (this.subscriptions.size >= MAX_SUBSCRIPTIONS) throw new RequestError(429, "limited");
          this.attachReader(peer, device.id, parse(subscribeRequest, body).conversationId);
          return true;
        }
        peer.send({ kind: "response", status: 200, body: await this.dispatch(device, method, route, body) });
      }
    } catch (error) {
      peer.send({ kind: "response", status: error instanceof RequestError ? error.status : 500,
        body: { error: error instanceof RequestError ? error.code : "failed" } });
    }
    peer.close();
    return false;
  }

  private async dispatch(device: Device, method: "GET" | "POST", path: string, body: unknown): Promise<unknown> {
    const [, route, id, action, cursor, extra] = path.split("/");
    if (extra !== undefined || (cursor !== undefined && action !== "before")) throw new RequestError(404, "not-found");
    if (method === "GET" && route === "history" && id === undefined) {
      return this.relayHistoryPage(this.conversations(), 0);
    }
    if (method === "GET" && route === "history" && id === "page" && action && !cursor) {
      const after = parse(recordId, action);
      const conversations = this.conversations();
      const start = conversations.findIndex((entry) => entry.id === after);
      if (start < 0) throw new RequestError(409, "busy");
      return this.relayHistoryPage(conversations, start + 1);
    }
    if (method === "GET" && route === "history" && id && action === "before" && cursor && /^\d{1,16}$/.test(cursor)) {
      const conversationId = parse(recordId, id);
      this.historyRecord(conversationId);
      return this.turnPage(conversationId, parse(historyCursor, Number(cursor)));
    }
    if (method === "POST" && route === "prompts" && id === undefined) {
      return this.submit(device, parse(promptRequest, body));
    }
    if (method === "GET" && route === "requests" && id && action === undefined) {
      const taskId = remoteTaskId(device.id, parse(requestId, id));
      const receipt = this.options.tasks.companionReceipt(taskId, device.id);
      if (!receipt) {
        if (this.sending.has(taskId)) throw new RequestError(409, "busy");
        if (this.hasLocalAdmission(taskId)) throw new RequestError(409, "uncertain");
        throw new RequestError(404, "not-found");
      }
      return { conversationId: receipt.conversationId, taskId };
    }
    if (method === "POST" && route === "conversations" && id && action === "stop") {
      const { taskId } = parse(z.strictObject({ taskId: recordId }), body);
      if (!this.admitted(device)) throw new RequestError(401, "unauthorized");
      this.continuableRecord(parse(recordId, id));
      if (!this.options.tasks.companionTaskMatches(taskId, id)) throw new RequestError(404, "not-found");
      this.options.activeAgent(taskId)?.cancel(taskId);
      return { ok: true };
    }
    throw new RequestError(404, "not-found");
  }

  private relayHistoryPage(records: CompanionSummary[], start: number) {
    const conversations = records.slice(start, start + RELAY_HISTORY_PAGE);
    const next = start + RELAY_HISTORY_PAGE < records.length ? conversations.at(-1)?.id : undefined;
    return { conversations, ...(next ? { next } : {}) };
  }

  private pair(body: z.infer<typeof pairRequest>, deviceKey: string, proposedHash: string): { status: "pending"; comparison: string } | { status: "paired"; id: string } {
    const invite = this.inviteState;
    const relay = this.config.relay;
    if (!relay || !invite || !sameCode(invite.code, body.code) || invite.expiresAt <= Date.now()) throw new RequestError(404, "invalid-invite");
    if (invite.paired) {
      if (invite.paired.hash === proposedHash) return { status: "paired", id: invite.paired.id };
      throw new RequestError(404, "invalid-invite");
    }
    if (invite.pending && invite.pending.hash !== proposedHash) throw new RequestError(409, "conflict");
    if (!invite.pending) {
      if (this.config.devices.some((device) => device.hash === proposedHash)) throw new RequestError(409, "conflict");
      const comparison = relayComparison(relay.desktopId, relay.publicKey, invite.code, deviceKey);
      invite.pending = { name: body.name, hash: proposedHash, comparison };
      this.changed();
    }
    return { status: "pending", comparison: invite.pending.comparison };
  }

  private admitted(device: Device): boolean {
    // A network disconnect must not revoke a device or cancel a task already in progress.
    return this.isServing() && this.config.devices.some(({ id }) => id === device.id);
  }

  private isServing(): boolean {
    return !this.closed && this.config.enabled && this.relay !== undefined;
  }

  private hasLocalAdmission(taskId: string): boolean {
    const now = Date.now();
    return this.config.localAdmissions?.some((entry) => entry.taskId === taskId && entry.expiresAt >= now) ?? false;
  }

  /** The marker outlives deleted history for the lifetime of the request ID. It contains no prompt or result. */
  private reserveLocalAdmission(taskId: string, requestAt: number): void {
    const now = Date.now();
    const expiresAt = requestAt + REQUEST_LIFETIME_MS;
    if (expiresAt < now) throw new RequestError(409, "expired");
    const live = (this.config.localAdmissions ?? []).filter((entry) => entry.expiresAt >= now);
    if (live.length >= MAX_LOCAL_ADMISSIONS) throw new RequestError(429, "limited");
    this.save({ ...this.config, localAdmissions: [...live, { taskId, expiresAt }] });
  }

  private historyRecord(id: string) {
    const record = this.options.tasks.companionHistoryRecord(id);
    if (!record) throw new RequestError(404, "not-found");
    return record;
  }

  private continuableRecord(id: string) {
    const record = this.historyRecord(id);
    if (!this.options.tasks.canContinueFromMobile(record)) throw new RequestError(404, "not-found");
    return record;
  }

  private conversations(): CompanionSummary[] {
    return this.options.tasks.listConversations(false).map((record) => ({
      id: record.id, title: record.title.slice(0, 500), updatedAt: record.updatedAt,
      status: record.running ? "running" : record.latestOutcome ?? (record.turnCount ? "interrupted" : "done"),
      ...(record.projectId && record.projectName ? { project: { id: record.projectId, name: record.projectName.slice(0, 256) } } : {}),
      ...(record.starred ? { starred: true } : {}),
      ...(!this.options.tasks.canContinueFromMobile(record) ? { readOnly: true } : {}),
    }));
  }

  private conversation(id: string): CompanionConversation {
    const record = this.historyRecord(id);
    const { title, project } = record;
    return { id, title: title.slice(0, 500), ...this.turnPage(id),
      ...(!this.options.tasks.canContinueFromMobile(record) ? { readOnly: true as const } : {}),
      ...(project ? { project: { id: project.id, name: project.name.slice(0, 256) } } : {}),
    };
  }

  private turnPage(id: string, before?: number): CompanionTurnPage {
    const tasks = this.options.tasks.companionTurns(id, MAX_TURNS + 1, before);
    const visible = tasks.slice(-MAX_TURNS);
    let olderThan = tasks.length > MAX_TURNS ? visible[0]?.sequence : undefined;
    const turns = visible.map((task): CompanionTurn => {
      const turn = this.live.get(task.id)?.turn;
      if (turn) return turn;
      const saved: CompanionTurn = { id: task.id, prompt: task.text.slice(0, MAX_PROMPT), reply: task.reply.slice(0, MAX_REPLY),
        status: task.outcome ?? (this.options.activeAgent(task.id) ? "running" : "interrupted") };
      saved.mode = task.mode;
      if (task.mode === "local") {
        let completed = 0;
        let attention: CompanionAttention | undefined;
        for (const event of task.events) {
          if (event.kind === "tool" && event.phase === "end") completed++;
          else if (event.kind === "browser-receipt") attention = receiptAttention(event, attention);
          else if (event.kind === "blocked") attention = "blocked-site";
        }
        saved.progress = { completed, ...(attention ? { attention } : {}) };
      }
      return saved;
    });
    // Keep the newest turns and leave room for the conversation title, project and event envelope.
    const budget = RELAY_BODY_LIMIT / 2 - 4096;
    let length = 0;
    let start = turns.length;
    while (start > 0) {
      length += JSON.stringify(turns[start - 1]).length + 1;
      if (length > budget) break;
      start--;
    }
    if (start > 0) {
      turns.splice(0, start);
      olderThan = visible[start]?.sequence;
    }
    return { turns, ...(olderThan === undefined ? {} : { olderThan }) };
  }

  private async submit(device: Device, body: PromptRequest): Promise<PromptReceipt> {
    if (!this.admitted(device)) throw new RequestError(401, "unauthorized");
    const taskId = remoteTaskId(device.id, body.requestId);
    const mode = body.mode ?? "chat";
    const requestHash = hash(JSON.stringify(mode === "local" ? [body.conversationId ?? null, body.text, mode] : [body.conversationId ?? null, body.text]));
    const saved = this.options.tasks.companionReceipt(taskId, device.id);
    if (saved) {
      if (saved.hash !== requestHash) throw new RequestError(409, "conflict");
      return { conversationId: saved.conversationId, taskId };
    }
    const pending = this.sending.get(taskId);
    if (pending) {
      if (pending.requestHash !== requestHash) throw new RequestError(409, "conflict");
      return pending.result;
    }
    if (this.hasLocalAdmission(taskId) || this.options.tasks.hasTaskDirectory(taskId)) throw new RequestError(409, "uncertain");
    const requestAt = Number(body.requestId.slice(0, 13));
    const age = Date.now() - requestAt;
    if (age > REQUEST_LIFETIME_MS || age < -60_000) throw new RequestError(409, "expired");
    if (this.sending.size >= 8 || this.live.size + this.sending.size >= 16) throw new RequestError(429, "limited");
    const conversationId = body.conversationId;
    const record = conversationId ? this.continuableRecord(conversationId) : null;
    if (conversationId && (this.submittingConversations.has(conversationId) || this.options.tasks.companionRunning(conversationId))) {
      throw new RequestError(409, "busy");
    }
    const sessionFile = record?.sessionFile;
    const agent = this.options.agentFor(sessionFile);
    if (!agent) throw new RequestError(503, "offline");
    if (conversationId) this.submittingConversations.add(conversationId);
    const result: Promise<PromptReceipt> = agent.companionPrompt(body.text, sessionFile, {
      deviceId: device.id, taskId, conversationId, requestHash, mode,
      admitted: () => this.admitted(device),
      ...(mode === "local" ? { reserve: () => this.reserveLocalAdmission(taskId, requestAt) } : {}),
    }).then(() => {
      const receipt = this.options.tasks.companionReceipt(taskId, device.id);
      if (!receipt) throw new RequestError(409, "uncertain");
      return { conversationId: receipt.conversationId, taskId };
    }).catch((error: unknown) => {
      if (error instanceof RequestError) throw error;
      if (!this.admitted(device)) throw new RequestError(401, "unauthorized");
      if (conversationId) {
        const latest = this.continuableRecord(conversationId);
        if (latest.sessionFile !== sessionFile || this.options.tasks.companionRunning(conversationId)) throw new RequestError(409, "busy");
      }
      if (sessionFile && agent.isRunningConversation(sessionFile)) throw new RequestError(409, "busy");
      throw new RequestError(409, "uncertain");
    }).finally(() => {
      if (conversationId) this.submittingConversations.delete(conversationId);
      this.sending.delete(taskId);
    });
    this.sending.set(taskId, { requestHash, result });
    return result;
  }

  private attachReader(peer: RelayPeer, deviceId: string, conversationId: string): void {
    const conversation = this.conversation(conversationId);
    this.subscriptions.set(peer, { deviceId, conversationId });
    peer.send({ kind: "event", data: { type: "snapshot", conversation } });
  }

  private broadcast(conversationId: string, event: CompanionEvent): void {
    for (const [peer, sub] of this.subscriptions) {
      if (sub.conversationId === conversationId) peer.send({ kind: "event", data: event });
    }
  }
}
