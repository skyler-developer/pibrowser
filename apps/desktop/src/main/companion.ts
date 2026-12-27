import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import {
  COMPANION_PATH, COMPANION_PORT, COMPANION_VERSION, MAX_CONVERSATIONS, MAX_PROMPT, MAX_REPLY, MAX_TURNS, REQUEST_LIFETIME_MS,
  companionEndpoint, deviceName, deviceToken, historyCursor, pairRequest, pairingLink, promptRequest, recordId, requestId, subscribeRequest,
  type CompanionActivityKind, type CompanionAttention, type CompanionConversation, type CompanionErrorCode, type CompanionEvent, type CompanionSummary, type CompanionTurn, type CompanionTurnPage,
  type PromptReceipt, type PromptRequest,
} from "@pibrowser/companion-protocol";
import type { CompanionSettingsView } from "../shared/companion";
import type { AgentEvent, TaskMeta, TaskOutcome } from "../shared/ipc";
import type { AgentProcess } from "./agent";
import { SerializedQueue } from "./serialized-queue";
import type { TaskStore } from "./task-store";
import { t } from "./ui-text";

const INVITE_MS = 3 * 60_000;
const MAX_DEVICES = 10;
const MAX_LOCAL_ADMISSIONS = 2000;
const MAX_SOCKETS = 24;
const MAX_BODY = 96 * 1024;
const MAX_BUFFERED = 5 * 1024 * 1024;
const DEV_ORIGINS = new Set(["http://localhost:8081", "http://127.0.0.1:8081"]);

// Strip the separate grants from earlier profiles while retaining their device credentials.
const deviceSchema = z.object({ id: z.uuid(), name: deviceName, hash: deviceToken });
const configSchema = z.strictObject({
  enabled: z.boolean(), endpoint: z.string(), devices: z.array(deviceSchema).max(MAX_DEVICES),
  localAdmissions: z.array(z.strictObject({ taskId: recordId, expiresAt: z.int().nonnegative() })).max(MAX_LOCAL_ADMISSIONS).optional(),
});
type Device = z.infer<typeof deviceSchema>;
type Config = z.infer<typeof configSchema>;
type PendingPair = { name: string; hash: string; comparison: string };
type Invitation = { code: string; expiresAt: number; pending?: PendingPair; paired?: Device };
const HISTORY_CHANGED = 4411;
/** The phone speaks a protocol version this host does not; it must stop reconnecting. */
const INCOMPATIBLE = 4426;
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

function remoteTaskId(deviceId: string, id: string): string {
  return "mobile-" + hash(JSON.stringify([deviceId, id]));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") throw new RequestError(415, "bad-request");
  if (Number(req.headers["content-length"]) > MAX_BODY) throw new RequestError(413, "bad-request");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RequestError(413, "bad-request");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks, size).toString("utf8")); }
  catch { throw new RequestError(400, "bad-request"); }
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

/** Older clients validate the original strict turn schema. Details are negotiated per subscription. */
function wireTurn(turn: CompanionTurn, details: boolean): CompanionTurn {
  if (details) return turn;
  const { id, prompt, reply, status } = turn;
  return { id, prompt, reply, status };
}

export class CompanionService {
  private readonly file: string;
  private readonly settings = new SerializedQueue();
  private config: Config = { enabled: false, endpoint: "", devices: [] };
  private inviteState?: Invitation;
  private inviteTimer?: NodeJS.Timeout;
  private server?: Server;
  private socketServer?: WebSocketServer;
  private heartbeat?: NodeJS.Timeout;
  private closed = false;
  private readonly subscriptions = new Map<WebSocket, { deviceId: string; conversationId: string; details: boolean; history: boolean }>();
  private readonly awaitingPong = new Set<WebSocket>();
  private readonly live = new Map<string, LiveTurn>();
  private readonly sending = new Map<string, { requestHash: string; result: Promise<PromptReceipt> }>();
  private readonly submittingConversations = new Set<string>();

  constructor(private readonly options: CompanionOptions) {
    this.file = join(options.userData, "companion.json");
    try {
      const config = configSchema.parse(JSON.parse(readFileSync(this.file, "utf8")));
      if (!config.endpoint || companionEndpoint(config.endpoint, options.development) === config.endpoint) this.config = config;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[companion] could not load device settings");
    }
  }

  view(): CompanionSettingsView {
    const invite = this.inviteState;
    return {
      enabled: Boolean(this.server?.listening), endpoint: this.config.endpoint, development: this.options.development,
      devices: this.config.devices.map(({ id, name }) => ({ id, name })),
      ...(invite && !invite.paired && invite.expiresAt > Date.now() ? {
        invitation: {
          link: pairingLink(this.config.endpoint, invite.code), expiresAt: invite.expiresAt,
          ...(invite.pending ? { pending: { name: invite.pending.name, comparison: invite.pending.comparison } } : {}),
        },
      } : {}),
    };
  }

  restore(): Promise<void> {
    return this.settings.run(async () => {
      if (this.config.enabled && this.config.endpoint) await this.listen();
    });
  }

  enable(input: unknown): Promise<CompanionSettingsView> {
    return this.settings.run(async () => {
      const endpoint = typeof input === "string" ? companionEndpoint(input, this.options.development) : null;
      if (!endpoint) throw new Error(t("请输入完整的 Tailscale HTTPS 地址。", "Enter the full Tailscale HTTPS address."));
      if (this.server?.listening && endpoint === this.config.endpoint) return this.view();
      const previous = this.config;
      const sameEndpoint = endpoint === previous.endpoint;
      if (this.server?.listening) {
        this.save({ ...previous, enabled: true, endpoint, devices: [] });
        this.cancelRemoteLocal();
        this.clearInvitation();
        for (const socket of this.socketServer?.clients ?? []) socket.terminate();
        return this.changed();
      }
      const devices = sameEndpoint ? previous.devices : [];
      try {
        await this.listen();
        this.save({ ...previous, enabled: true, endpoint, devices });
      } catch {
        this.stop();
        this.changed();
        throw new Error(t("无法启动手机连接，请检查本机端口是否可用。", "Mobile connection could not start. Check whether the local port is available."));
      }
      return this.changed();
    });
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
    if (!this.server?.listening) throw new Error(t("请先开启手机连接。", "Turn on mobile connection first."));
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
      for (const [socket, sub] of this.subscriptions) if (sub.deviceId === id) socket.close(4401);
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
    if (![...this.subscriptions.values()].some((sub) => sub.history)) return;
    const conversationId = this.options.tasks.companionConversationOfTask(taskId);
    if (conversationId) this.refreshReaders(conversationId);
  }

  refreshReaders(conversationId: string, removed = false): void {
    for (const [socket, sub] of this.subscriptions) {
      if (sub.conversationId === conversationId && (sub.history || removed)) socket.close(removed ? 4404 : HISTORY_CHANGED);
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
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    for (const socket of this.socketServer?.clients ?? []) socket.terminate();
    this.socketServer?.close();
    this.socketServer = undefined;
    this.subscriptions.clear();
    this.awaitingPong.clear();
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = undefined;
  }

  private async listen(): Promise<void> {
    if (this.closed) throw new Error("companion is closed");
    const server = createServer({ requestTimeout: 12_000, headersTimeout: 8_000, maxHeaderSize: 8192, connectionsCheckingInterval: 1000 }, (req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        req.resume();
        if (error instanceof RequestError) sendJson(res, error.status, { error: error.code });
        else sendJson(res, 500, { error: "failed" });
      });
    });
    server.maxConnections = 64;
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
    server.on("upgrade", (req, socket, head) => {
      if (!this.accepts(req) || req.url !== COMPANION_PATH + "/events" || sockets.clients.size >= MAX_SOCKETS) return socket.destroy();
      sockets.handleUpgrade(req, socket, head, (client) => this.subscribe(client));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(COMPANION_PORT, "127.0.0.1", () => { server.off("error", reject); resolve(); });
      });
    } catch (error) {
      sockets.close();
      throw error;
    }
    if (this.closed) { server.close(); sockets.close(); throw new Error("companion is closed"); }
    this.server = server;
    this.socketServer = sockets;
    this.heartbeat = setInterval(() => {
      for (const socket of sockets.clients) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        if (this.awaitingPong.has(socket)) socket.terminate();
        else { this.awaitingPong.add(socket); socket.ping(); }
      }
    }, 20_000);
    this.heartbeat.unref();
  }

  private accepts(req: IncomingMessage): boolean {
    if (!this.config.endpoint) return false;
    const origin = req.headers.origin;
    if (origin && origin !== this.config.endpoint && !(this.options.development && DEV_ORIGINS.has(origin))) return false;
    const endpointHost = new URL(this.config.endpoint).host;
    return req.headers.host === endpointHost || req.headers.host === "127.0.0.1:" + COMPANION_PORT;
  }

  private device(token: unknown): Device | undefined {
    const valid = deviceToken.safeParse(token);
    if (!valid.success) return undefined;
    const digest = hash(valid.data);
    return this.config.devices.find((device) => device.hash === digest);
  }

  private authenticate(req: IncomingMessage): Device {
    const device = this.device(req.headers.authorization?.match(/^Bearer ([0-9a-f]+)$/)?.[1]);
    if (!device) throw new RequestError(401, "unauthorized");
    return device;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.accepts(req)) throw new RequestError(403, "unauthorized");
    const origin = req.headers.origin;
    if (origin && this.options.development && DEV_ORIGINS.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
    }
    if (!this.server?.listening || !this.config.enabled) throw new RequestError(503, "offline");
    const path = req.url ?? "";
    if (!path.startsWith(COMPANION_PATH + "/")) throw new RequestError(404, "incompatible");
    const [, route, id, action, cursor, extra] = path.slice(COMPANION_PATH.length).split("/");
    if (extra !== undefined || (cursor !== undefined && action !== "before")) throw new RequestError(404, "not-found");
    if (req.method === "POST" && route === "pair" && id === undefined) {
      const body = parse(pairRequest, await readJson(req));
      const result = this.pair(body);
      return sendJson(res, result.status === "pending" ? 202 : 200, result);
    }
    const device = this.authenticate(req);
    if (req.method === "GET" && route === "capabilities" && id === undefined) return sendJson(res, 200, { localExecution: true });
    if (req.method === "GET" && route === "history" && id === undefined) {
      return sendJson(res, 200, { fullHistory: true, conversations: this.conversations(device.id, true) });
    }
    if (req.method === "GET" && route === "history" && id && action === "before" && cursor && /^\d{1,16}$/.test(cursor)) {
      const conversationId = parse(recordId, id);
      this.historyRecord(conversationId);
      return sendJson(res, 200, this.turnPage(conversationId, true, true, parse(historyCursor, Number(cursor))));
    }
    if (req.method === "GET" && route === "conversations" && id === undefined) return sendJson(res, 200, this.conversations(device.id));
    if (req.method === "GET" && route === "conversations" && id && action === undefined) {
      return sendJson(res, 200, this.conversation(device, parse(recordId, id), false));
    }
    if (req.method === "POST" && route === "prompts" && id === undefined) {
      const body = parse(promptRequest, await readJson(req));
      return sendJson(res, 200, await this.submit(device, body));
    }
    if (req.method === "GET" && route === "requests" && id && action === undefined) {
      const taskId = remoteTaskId(device.id, parse(requestId, id));
      const receipt = this.options.tasks.companionReceipt(taskId, device.id);
      if (!receipt) {
        if (this.sending.has(taskId)) throw new RequestError(409, "busy");
        if (this.hasLocalAdmission(taskId)) throw new RequestError(409, "uncertain");
        throw new RequestError(404, "not-found");
      }
      return sendJson(res, 200, { conversationId: receipt.conversationId, taskId });
    }
    if (req.method === "POST" && route === "conversations" && id && action === "stop") {
      const { taskId } = parse(z.strictObject({ taskId: recordId }), await readJson(req));
      if (!this.admitted(device)) throw new RequestError(401, "unauthorized");
      this.continuableRecord(parse(recordId, id));
      if (!this.options.tasks.companionTaskMatches(taskId, id)) throw new RequestError(404, "not-found");
      this.options.activeAgent(taskId)?.cancel(taskId);
      return sendJson(res, 200, { ok: true });
    }
    throw new RequestError(404, "not-found");
  }

  private pair(body: z.infer<typeof pairRequest>): { status: "pending"; comparison: string } | { status: "paired"; id: string } {
    const invite = this.inviteState;
    if (!invite || invite.code !== body.code || invite.expiresAt <= Date.now()) throw new RequestError(404, "invalid-invite");
    const proposedHash = hash(body.token);
    if (invite.paired) {
      if (invite.paired.hash === proposedHash) return { status: "paired", id: invite.paired.id };
      throw new RequestError(404, "invalid-invite");
    }
    if (invite.pending && invite.pending.hash !== proposedHash) throw new RequestError(409, "conflict");
    if (!invite.pending) {
      if (this.device(body.token)) throw new RequestError(409, "conflict");
      invite.pending = { name: body.name, hash: proposedHash, comparison: String(randomInt(1_000_000)).padStart(6, "0") };
      this.changed();
    }
    return { status: "pending", comparison: invite.pending.comparison };
  }

  private admitted(device: Device): boolean {
    return this.config.enabled && Boolean(this.server?.listening) && this.config.devices.some(({ id }) => id === device.id);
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

  private conversations(deviceId: string, fullHistory = false): CompanionSummary[] {
    const records = this.options.tasks.listConversations(false).flatMap((record): CompanionSummary[] => {
      if (!fullHistory && (!record.companion || !this.options.tasks.companionRecord(record.id, deviceId))) return [];
      return [{ id: record.id, title: record.title.slice(0, 500), updatedAt: record.updatedAt,
        status: record.running ? "running" : record.latestOutcome ?? (record.turnCount ? "interrupted" : "done"),
        ...(fullHistory && record.projectId && record.projectName ? { project: { id: record.projectId, name: record.projectName.slice(0, 256) } } : {}),
        ...(fullHistory && record.starred ? { starred: true as const } : {}),
        ...(fullHistory && !this.options.tasks.canContinueFromMobile(record) ? { readOnly: true as const } : {}),
      }];
    });
    return fullHistory ? records : records.slice(0, MAX_CONVERSATIONS);
  }

  private conversation(device: Device, id: string, details: boolean, history = false): CompanionConversation {
    if (!history) {
      const record = this.options.tasks.companionRecord(id, device.id);
      if (!record) throw new RequestError(404, "not-found");
      return { id, title: record.title.slice(0, 500), ...this.turnPage(id, details, false) };
    }
    const record = this.historyRecord(id);
    const { title, project } = record;
    return { id, title: title.slice(0, 500), ...this.turnPage(id, details, true),
      ...(!this.options.tasks.canContinueFromMobile(record) ? { readOnly: true as const } : {}),
      ...(project ? { project: { id: project.id, name: project.name.slice(0, 256) } } : {}),
    };
  }

  private turnPage(id: string, details: boolean, history: boolean, before?: number): CompanionTurnPage {
    const tasks = this.options.tasks.companionTurns(id, history ? MAX_TURNS + 1 : MAX_TURNS, before);
    const visible = tasks.slice(-MAX_TURNS);
    const olderThan = tasks.length > MAX_TURNS ? visible[0]?.sequence : undefined;
    const turns = visible.map((task): CompanionTurn => {
      const turn = this.live.get(task.id)?.turn;
      if (turn) return wireTurn(turn, details);
      const saved: CompanionTurn = { id: task.id, prompt: task.text.slice(0, MAX_PROMPT), reply: task.reply.slice(0, MAX_REPLY),
        status: task.outcome ?? (this.options.activeAgent(task.id) ? "running" : "interrupted") };
      if (!details) return saved;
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

  private subscribe(socket: WebSocket): void {
    const timeout = setTimeout(() => socket.terminate(), 5000);
    socket.on("error", () => socket.terminate());
    socket.on("pong", () => this.awaitingPong.delete(socket));
    socket.on("close", () => {
      clearTimeout(timeout);
      this.subscriptions.delete(socket);
      this.awaitingPong.delete(socket);
    });
    socket.once("message", (raw, isBinary) => {
      clearTimeout(timeout);
      try {
        if (isBinary) return socket.close(4400);
        const message: unknown = JSON.parse(raw.toString());
        // The phone and the desktop ship separately, so a version this host does not speak is named
        // as such: the phone stops instead of retrying a request that can never pass.
        const version = message && typeof message === "object" ? (message as { version?: unknown }).version : undefined;
        if (version !== COMPANION_VERSION) return socket.close(INCOMPATIBLE);
        const { token, conversationId, details = false, history = false } = parse(subscribeRequest, message);
        const device = this.device(token);
        if (!device || !this.admitted(device)) return socket.close(4401);
        const conversation = this.conversation(device, conversationId, details, history);
        this.subscriptions.set(socket, { deviceId: device.id, conversationId, details, history });
        this.send(socket, JSON.stringify({ type: "snapshot", conversation } satisfies CompanionEvent));
        socket.on("message", () => socket.close(4400));
      } catch (error) { socket.close(error instanceof RequestError && error.status === 404 ? 4404 : 4400); }
    });
  }

  private broadcast(conversationId: string, event: CompanionEvent): void {
    const sockets = [...this.subscriptions].filter(([, sub]) => sub.conversationId === conversationId);
    if (!sockets.length) return;
    const data = JSON.stringify(event);
    const summary = event.type === "turn" ? JSON.stringify({ ...event, turn: wireTurn(event.turn, false) }) : data;
    for (const [socket, sub] of sockets) this.send(socket, sub.details ? data : summary);
  }

  private send(socket: WebSocket, data: string): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED) socket.terminate();
    else socket.send(data, (error) => { if (error) socket.terminate(); });
  }
}
