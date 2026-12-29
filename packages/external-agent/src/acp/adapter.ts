// The generic ACP backend (ADR 0040 decision 13): one adapter for every agent that serves the Agent
// Client Protocol on stdio, driven by a small descriptor. Browser tools reach the agent through the
// loopback MCP gateway (`session/new.mcpServers`), the agent's own session updates drive the panel,
// and its permission requests are answered with PI 浏览器's mode policy.

import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname } from "node:path";
import { createJsonRpcTransport, type JsonRpcTransport } from "../jsonl.js";
import { startMcpGateway, type McpGateway } from "../mcp/gateway.js";
import { firstExecutable, parseVersion, resolveAgentCommand, runCommand, spawnAgent, spawnFailure, terminateProcessTree, versionAtLeast } from "../process.js";
import { combineSignals } from "../signals.js";
import { asString, clip, isRecord, summarise } from "../text.js";
import type {
  BackendEvent,
  BackendHost,
  BackendSession,
  PermissionRequest,
  PromptInput,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderModel,
  ProviderProbe,
  StartOptions,
  TurnOutcome,
} from "../contract.js";
import {
  ACP_PROTOCOL_VERSION,
  type AcpAgentCapabilities,
  type AcpConfigChoice,
  type AcpConfigOption,
  type AcpInitializeResult,
  type AcpPermissionOption,
  type AcpSessionResult,
  type AcpStopReason,
} from "./protocol.js";

/** What one ACP agent needs to be driven: how to find it, start it and read its state. */
export interface AcpProviderDescriptor {
  id: string;
  displayName: string;
  /** The executable to resolve on PATH and in the well-known install directories. */
  command: string;
  /** Extra absolute paths to try, for an agent that ships inside an application bundle. */
  candidatePaths?: readonly string[];
  /** Arguments that serve ACP on stdio. */
  args: readonly string[];
  /** Extra environment for the agent process. */
  env?: Readonly<Record<string, string>>;
  /** Arguments that print the version (default `--version`). */
  versionArgs?: readonly string[];
  /** The lowest supported version; without one, any version that answers is accepted. */
  minVersion?: string;
  /** A command that reports whether the agent is signed in. */
  authProbe?: { args: readonly string[]; loggedIn(output: string, code: number | null): boolean | undefined };
}

export interface AcpAdapterOptions {
  /** How long an interrupted turn waits for the agent before it is cut off (default 10s). */
  interruptGraceMs?: number;
}

const CLIENT_CAPABILITIES = { fs: { readTextFile: false, writeTextFile: false }, terminal: false } as const;
const MCP_SERVER_NAME = "pibrowser";
const INITIALIZE_TIMEOUT_MS = 30_000;
const SESSION_TIMEOUT_MS = 60_000;
const CONTROL_TIMEOUT_MS = 15_000;
const INTERRUPT_GRACE_MS = 10_000;
/** How long a read-only session waits for the agent to confirm the mode it was pinned to. */
const MODE_CONFIRM_MS = 2_000;
const TOOL_INPUT_LIMIT = 8_000;
const TOOL_OUTPUT_LIMIT = 20_000;
/** Tool calls kept for matching updates; the oldest is dropped first, so a call that never
 * completes cannot grow the map for the life of the session. */
const MAX_OPEN_TOOL_CALLS = 256;
const STDERR_LIMIT = 4_000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

interface ActiveTurn {
  text: string;
  thinking: string;
  /** What the agent reported mid-turn that must fail it (it left the pinned read-only mode). */
  error?: string;
  interrupted: boolean;
  settled: boolean;
  /** The interrupt's fallback timer; cleared when the turn settles, so it can never touch a later turn. */
  graceTimer?: NodeJS.Timeout;
  resolve(outcome: TurnOutcome): void;
}

function blockText(content: unknown): string {
  if (!isRecord(content) || content.type !== "text" || typeof content.text !== "string") return "";
  return content.text;
}

function choices(option: AcpConfigOption): { value: string; name: string }[] {
  const list: { value: string; name: string }[] = [];
  const walk = (entries: AcpConfigChoice[] | undefined) => {
    for (const entry of entries ?? []) {
      if (typeof entry.value === "string" && entry.value) list.push({ value: entry.value, name: entry.name ?? entry.value });
      if (Array.isArray(entry.options)) walk(entry.options);
    }
  };
  walk(option.options);
  return list;
}

function findOption(options: AcpConfigOption[] | undefined, category: string, fallbackId: string): AcpConfigOption | undefined {
  return options?.find((option) => option.category === category) ?? options?.find((option) => option.id === fallbackId);
}

function toolOutput(update: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  for (const entry of Array.isArray(update.content) ? update.content : []) {
    if (!isRecord(entry)) continue;
    if (entry.type === "content") {
      const text = blockText(entry.content);
      if (text) parts.push(text);
    } else if (entry.type === "diff") {
      parts.push(`${asString(entry.path) ?? "file"}: ${clip(asString(entry.newText) ?? "", 2_000)}`);
    }
  }
  if (!parts.length && update.rawOutput !== undefined) {
    const raw = summarise(update.rawOutput, TOOL_OUTPUT_LIMIT);
    if (raw) parts.push(raw);
  }
  return parts.length ? clip(parts.join("\n"), TOOL_OUTPUT_LIMIT) : undefined;
}

function stopReasonText(reason: AcpStopReason): string {
  if (reason === "max_tokens") return "Agent 达到了输出上限。";
  if (reason === "max_turn_requests") return "Agent 达到了本轮请求上限。";
  if (reason === "refusal") return "Agent 拒绝继续这一轮。";
  return `Agent 以 ${reason} 结束了这一轮。`;
}

function permissionKind(kind: string | undefined): PermissionRequest["kind"] {
  if (kind === "execute") return "command";
  if (kind === "edit" || kind === "delete" || kind === "move") return "file-change";
  return "other";
}

/** The agent's own read-only mode, when it advertises one chat mode can be pinned to. */
function readOnlyModeId(modes: AcpSessionResult["modes"]): string | undefined {
  // The id or the name must START with an explicit read-only word (or be a plan mode): "no-read-only"
  // and a description that merely mentions planning must never pass for one.
  const startsReadOnly = /^(?:read[-_ ]?only|readonly|plan|只读|规划)(?:[^a-z]|$)/iu;
  for (const mode of modes?.availableModes ?? []) {
    if (startsReadOnly.test(mode.id.trim()) || startsReadOnly.test((mode.name ?? "").trim())) return mode.id;
  }
  return undefined;
}

function optionKind(kind: string): PermissionRequest["options"][number]["kind"] {
  if (kind === "allow_once") return "allow";
  if (kind === "allow_always") return "allow-session";
  if (kind === "reject_once" || kind === "reject_always") return "deny";
  return "cancel";
}

function imageBlock(path: string): unknown {
  const mediaType = IMAGE_TYPES.get(extname(path).toLowerCase());
  if (!mediaType) return null;
  try {
    const data = readFileSync(path);
    if (data.byteLength > MAX_IMAGE_BYTES) return null;
    return { type: "image", mimeType: mediaType, data: data.toString("base64") };
  } catch {
    return null;
  }
}

export function createAcpAdapter(descriptor: AcpProviderDescriptor, options: AcpAdapterOptions = {}): ProviderAdapter {
  const interruptGraceMs = options.interruptGraceMs ?? INTERRUPT_GRACE_MS;
  const env = process.env;
  const resolveCommand = (): string | undefined => resolveAgentCommand(descriptor.command, env) ?? firstExecutable(descriptor.candidatePaths ?? []);
  const agentEnv = (extra?: Record<string, string | undefined>): NodeJS.ProcessEnv => ({ ...env, ...descriptor.env, ...extra });

  async function probe(): Promise<ProviderProbe> {
    const path = resolveCommand();
    if (!path) return { available: false, reason: "missing" };
    const version = await runCommand(path, descriptor.versionArgs ?? ["--version"], { timeoutMs: 8_000, env }).catch(() => null);
    if (!version || version.code !== 0) return { available: false, path, reason: "unreadable" };
    const versionText = `${version.stdout}${version.stderr}`;
    const supported = descriptor.minVersion ? versionAtLeast(versionText, descriptor.minVersion) : true;
    let authenticated: boolean | undefined;
    if (descriptor.authProbe) {
      const status = await runCommand(path, descriptor.authProbe.args, { timeoutMs: 8_000, env }).catch(() => null);
      if (status) authenticated = descriptor.authProbe.loggedIn(`${status.stdout}${status.stderr}`, status.code);
    }
    const found = parseVersion(versionText);
    return {
      available: true,
      path,
      ...(found ? { version: `${found.major}.${found.minor}.${found.patch}` } : {}),
      ...(authenticated === undefined ? {} : { authenticated }),
      versionSupported: supported,
      ...(!supported
        ? { reason: "too-old" as const, ...(descriptor.minVersion ? { requiredVersion: descriptor.minVersion } : {}) }
        : authenticated === false
          ? { reason: "signed-out" as const }
          : {}),
    };
  }

  function modelsOf(session: AcpSessionResult): { models: ProviderModel[]; modelOption?: AcpConfigOption; effortOption?: AcpConfigOption } {
    const options = Array.isArray(session.configOptions) ? session.configOptions : [];
    const modelOption = findOption(options, "model", "model");
    const effortOption = findOption(options, "thought_level", "reasoning_effort");
    const models = modelOption
      ? choices(modelOption).map((choice) => ({ id: choice.value, name: choice.name }))
      : (session.models?.availableModels ?? []).map((model) => ({ id: model.modelId, name: model.name }));
    return { models, ...(modelOption ? { modelOption } : {}), ...(effortOption ? { effortOption } : {}) };
  }

  /** A throwaway session reads what the agent offers; the models come from the session itself. */
  async function capabilities(): Promise<ProviderCapabilities> {
    const empty: ProviderCapabilities = { models: [], supportsResume: false, supportsSteer: false, supportsImages: false, toolInjection: "acp-mcp-http" };
    const path = resolveCommand();
    if (!path) return empty;
    const child = spawnAgent(path, [...descriptor.args], { cwd: tmpdir(), env: agentEnv() });
    child.stderr?.resume();
    const transport = createJsonRpcTransport(child.stdout!, child.stdin!, {
      onNotification: () => {},
      onRequest: async () => { throw new Error("not supported"); },
      onClose: () => {},
    });
    try {
      const initialized = await transport.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: CLIENT_CAPABILITIES }, INITIALIZE_TIMEOUT_MS) as AcpInitializeResult;
      const agent: AcpAgentCapabilities = initialized.agentCapabilities ?? {};
      const session = await transport.request("session/new", { cwd: tmpdir(), mcpServers: [] }, SESSION_TIMEOUT_MS) as AcpSessionResult;
      const { models, effortOption } = modelsOf(session);
      const efforts = effortOption ? choices(effortOption).map((choice) => choice.value) : [];
      if (session.sessionId && agent.sessionCapabilities?.close !== undefined) {
        await transport.request("session/close", { sessionId: session.sessionId }, CONTROL_TIMEOUT_MS).catch(() => undefined);
      }
      return {
        models,
        ...(efforts.length ? { efforts } : {}),
        supportsResume: agent.loadSession === true || agent.sessionCapabilities?.resume !== undefined,
        supportsSteer: false,
        supportsImages: agent.promptCapabilities?.image === true,
        toolInjection: "acp-mcp-http",
      };
    } catch {
      return empty;
    } finally {
      transport.close();
      await terminateProcessTree(child, 0);
    }
  }

  async function openSession(gateway: McpGateway, startOptions: StartOptions, host: BackendHost, resumeCursor: string | undefined, turnState: { signal?: AbortSignal }, abandon: () => void): Promise<BackendSession> {
    // The settings page only offers a backend its probe found usable; a queued follow-up or a session
    // reopened after a settings change must not slip past that gate onto an older agent.
    const state = await probe();
    if (!state.available) throw new Error(`未找到 ${descriptor.command} 可执行文件。`);
    if (state.versionSupported === false) throw new Error(`${descriptor.displayName} 版本过低。`);
    const path = resolveCommand();
    if (!path) throw new Error(`未找到 ${descriptor.command} 可执行文件。`);
    const emit = (event: BackendEvent) => host.onEvent(event);
    const child: ChildProcess = spawnAgent(path, [...descriptor.args], { cwd: startOptions.cwd, env: agentEnv(startOptions.env) });
    // An agent that writes to stderr would block once the pipe fills up; the tail also explains a
    // handshake that failed.
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => { stderrTail = clip(`${stderrTail}${chunk.toString("utf8")}`, STDERR_LIMIT); });

    let activeTurn: ActiveTurn | null = null;
    /** Set from a stop until the next prompt: a late permission ask is refused and late output dropped. */
    let cancelled = false;
    let replaying = false;
    /** The mode the agent reported while a resumed session was still replaying. */
    let replayedModeId: string | undefined;
    let sessionId = resumeCursor ?? "";
    let currentModel: string | undefined;
    let currentEffort: string | undefined;
    let modelOption: AcpConfigOption | undefined;
    let effortOption: AcpConfigOption | undefined;
    let classicModels = false;
    let supportsImages = false;
    /** The read-only mode a chat session is pinned to; a later change away from it fails the turn. */
    let pinnedModeId: string | undefined;
    /** True while the pin is still waiting for the agent's own confirmation; the handshake decides. */
    let awaitingMode = false;
    /** The agent confirmed the pin and then left it again inside the confirmation window. */
    let pinViolation = false;
    /** The mode the agent confirmed while the pin was being checked. */
    let confirmedMode: string | undefined;
    /** Set by `stop`: a close this session asked for must not settle a running turn as a failure. */
    let closing = false;
    let modeListener: ((modeId: string) => void) | undefined;
    const toolCalls = new Map<string, { tool: string; startedAt: number }>();
    /** Calls dropped by the size cap, remembered within the same bound: their completion must not be
     * mistaken for a call that never announced itself. */
    const evictedTools = new Set<string>();

    const forgetTool = (id: string) => {
      evictedTools.delete(id);
      evictedTools.add(id);
      if (evictedTools.size > MAX_OPEN_TOOL_CALLS) {
        const oldest = evictedTools.values().next();
        if (!oldest.done) evictedTools.delete(oldest.value);
      }
    };

    const endTool = (id: string, update: Record<string, unknown>) => {
      let entry = toolCalls.get(id);
      if (!entry) {
        // The open calls end with their turn, so a late update after settling names no live call. A
        // call that never announced itself still belongs in the timeline while a turn runs; one
        // dropped by the size cap already reported its start and only gets its completion.
        if (!activeTurn) return;
        const tool = asString(update.title) ?? asString(update.kind) ?? "tool";
        if (!evictedTools.delete(id)) emit({ type: "tool-start", callId: id, tool, input: summarise(update.rawInput, TOOL_INPUT_LIMIT) });
        entry = { tool, startedAt: Date.now() };
      } else {
        toolCalls.delete(id);
      }
      const output = toolOutput(update);
      emit({
        type: "tool-end",
        callId: id,
        tool: entry.tool,
        ...(output ? { output } : {}),
        ...(update.status === "failed" ? { isError: true } : {}),
        durationMs: Date.now() - entry.startedAt,
      });
    };

    const onUpdate = (params: unknown) => {
      if (!isRecord(params)) return;
      const update = isRecord(params.update) ? params.update : {};
      // A mode change is never dropped, not even after a stop or while a resumed session is still
      // replaying: it decides whether this session may still be used at all.
      if (update.sessionUpdate === "current_mode_update") {
        const modeId = asString(update.currentModeId);
        if (!modeId) return;
        if (replaying) {
          // The resume result's own mode is stale once the agent has reported another one.
          replayedModeId = modeId;
          return;
        }
        modeListener?.(modeId);
        if (!pinnedModeId || modeId === pinnedModeId) return;
        if (awaitingMode) {
          // A second report inside the window that decides the pin: it was confirmed and released
          // again, which no confirmation can prove safe.
          if (confirmedMode !== undefined && modeId !== pinnedModeId) pinViolation = true;
          return;
        }
        // The agent left the mode chat mode pinned it to. The session is over either way: a turn
        // that keeps running would answer with whatever the new mode allows, and the next message
        // must not reuse a session whose read-only mode is gone.
        const message = `${descriptor.displayName} 离开了只读档位（${modeId}），这一轮已停止。`;
        const turn = activeTurn;
        if (turn) {
          turn.error = message;
          cancelled = true;
          transport.notify("session/cancel", { sessionId });
          finishTurn(undefined, message);
        } else {
          emit({ type: "error", message });
        }
        abandon();
        void stop();
        return;
      }
      if (replaying) return;
      if (cancelled) return;
      const turn = activeTurn;
      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          const text = blockText(update.content);
          if (!text) break;
          if (turn) turn.text += text;
          emit({ type: "text-delta", text });
          break;
        }
        case "agent_thought_chunk": {
          const text = blockText(update.content);
          if (!text) break;
          if (turn) turn.thinking += text;
          emit({ type: "thinking-delta", text });
          break;
        }
        case "tool_call": {
          const id = asString(update.toolCallId);
          if (!id) break;
          const tool = asString(update.title) ?? asString(update.kind) ?? "tool";
          evictedTools.delete(id);
          toolCalls.delete(id);
          toolCalls.set(id, { tool, startedAt: Date.now() });
          if (toolCalls.size > MAX_OPEN_TOOL_CALLS) {
            const oldest = toolCalls.keys().next();
            if (!oldest.done) {
              toolCalls.delete(oldest.value);
              forgetTool(oldest.value);
            }
          }
          emit({ type: "tool-start", callId: id, tool, input: summarise(update.rawInput, TOOL_INPUT_LIMIT) });
          if (update.status === "completed" || update.status === "failed") endTool(id, update);
          break;
        }
        case "tool_call_update": {
          const id = asString(update.toolCallId);
          if (!id) break;
          if (update.status === "completed" || update.status === "failed") endTool(id, update);
          break;
        }
        default:
          // plan, available_commands_update and user_message_chunk carry no panel state of their own.
          break;
      }
    };

    const onRequest = async (method: string, params: unknown): Promise<unknown> => {
      if (method !== "session/request_permission") throw new Error(`The ACP request ${method} is not supported.`);
      const payload = isRecord(params) ? params : {};
      // Only a running, unstopped turn may ask for more: after a stop the host must not keep
      // approving what the agent still wants to run.
      const asking = activeTurn;
      if (cancelled || !asking || asking.interrupted) return { outcome: { outcome: "cancelled" } };
      const toolCall = isRecord(payload.toolCall) ? payload.toolCall : {};
      const options = (Array.isArray(payload.options) ? payload.options.filter(isRecord) : []) as unknown as AcpPermissionOption[];
      const mapped = options.map((option) => ({
        id: String(option.optionId),
        label: String(option.name ?? option.optionId),
        kind: optionKind(String(option.kind ?? "")),
      }));
      const choice = await host.requestPermission({
        id: asString(toolCall.toolCallId) ?? randomUUID(),
        kind: permissionKind(asString(toolCall.kind)),
        title: asString(toolCall.title) ?? `${descriptor.displayName} 请求执行工具`,
        detail: summarise(toolCall.rawInput, TOOL_INPUT_LIMIT),
        options: mapped,
        raw: payload,
      });
      if (!choice || !mapped.some((option) => option.id === choice)) return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId: choice } };
    };

    const finishTurn = (stopReason: AcpStopReason | undefined, failure?: string) => {
      const turn = activeTurn;
      if (!turn || turn.settled) return;
      turn.settled = true;
      activeTurn = null;
      turnState.signal = undefined;
      if (turn.graceTimer) clearTimeout(turn.graceTimer);
      // Open calls end with their turn: a late update must not be mistaken for a live call.
      toolCalls.clear();
      evictedTools.clear();
      if (turn.thinking) emit({ type: "thinking", text: turn.thinking });
      if (turn.text) emit({ type: "text", text: turn.text });
      const interrupted = turn.interrupted || stopReason === "cancelled";
      const limited = !interrupted && stopReason !== undefined && stopReason !== "end_turn";
      const error = failure ?? turn.error ?? (limited && stopReason ? stopReasonText(stopReason) : undefined);
      emit({ type: "turn-done", text: turn.text });
      // A turn the host stopped settles as interrupted; one that failed for its own reason (it left
      // the pinned read-only mode, the agent reported an error) settles as failed even when the
      // adapter had to cancel it to make it stop.
      turn.resolve({ status: error ? "failed" : interrupted ? "interrupted" : "completed", text: turn.text, ...(error ? { error } : {}) });
    };

    const transport: JsonRpcTransport = createJsonRpcTransport(child.stdout!, child.stdin!, {
      onNotification: (method, params) => {
        if (method === "session/update") onUpdate(params);
      },
      onRequest,
      onClose: (error) => {
        // A close this session asked for settles the turn in `stop`, not as a failure here.
        if (closing) return;
        const turn = activeTurn;
        if (!turn || turn.settled) return;
        finishTurn(undefined, error?.message ?? `${descriptor.displayName} 连接已关闭。`);
      },
    });

    // Nothing may outlive a failed handshake: a spawned agent and its transport are closed here.
    const fail = (error: unknown): never => {
      transport.close();
      void terminateProcessTree(child, 0);
      const reason = spawnFailure(child);
      const detail = stderrTail.trim() ? ` ${clip(stderrTail.trim(), 500)}` : "";
      throw new Error(`${error instanceof Error ? error.message : String(error)}${reason ? `（无法启动：${reason}）` : ""}${detail}`);
    };

    /** Ends this session's agent; what it started dies with it, and the gateway closes with it. */
    const stop = async (): Promise<void> => {
      closing = true;
      transport.close();
      const turn = activeTurn;
      if (turn && !turn.settled) {
        turn.settled = true;
        activeTurn = null;
        turn.resolve({ status: "interrupted", text: turn.text });
      }
      await terminateProcessTree(child);
    };

    try {
      const initialized = await transport.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: CLIENT_CAPABILITIES }, INITIALIZE_TIMEOUT_MS) as AcpInitializeResult;
      if (initialized.protocolVersion !== ACP_PROTOCOL_VERSION) {
        return fail(new Error(`${descriptor.displayName} 使用 ACP 协议版本 ${String(initialized.protocolVersion)}，本浏览器只支持版本 ${ACP_PROTOCOL_VERSION}。`));
      }
      const agent = initialized.agentCapabilities ?? {};
      if (agent.mcpCapabilities?.http !== true) {
        return fail(new Error(`${descriptor.displayName} 不支持通过 MCP 接收工具（需要 mcpCapabilities.http）。`));
      }
      supportsImages = agent.promptCapabilities?.image === true;

      const mcpServers = [{ type: "http", name: MCP_SERVER_NAME, url: gateway.url, headers: [{ name: "Authorization", value: `Bearer ${gateway.token}` }] }];
      let session: AcpSessionResult | undefined;
      if (resumeCursor) {
        // Newer agents resume in place; older ones load the session and replay it. Either way the
        // replayed history must not reach the panel as this conversation's output.
        replaying = true;
        try {
          if (agent.sessionCapabilities?.resume !== undefined) {
            session = await transport.request("session/resume", { sessionId: resumeCursor, cwd: startOptions.cwd, mcpServers }, SESSION_TIMEOUT_MS) as AcpSessionResult;
          } else if (agent.loadSession === true) {
            session = await transport.request("session/load", { sessionId: resumeCursor, cwd: startOptions.cwd, mcpServers }, SESSION_TIMEOUT_MS) as AcpSessionResult;
          }
        } catch {
          // A session the agent can no longer resume must not end the conversation: start a new one.
          emit({ type: "log", message: `无法恢复先前的 ${descriptor.displayName} 会话，已开始新会话。` });
        } finally {
          replaying = false;
        }
      }
      if (!session) {
        // A session the agent could not resume says nothing about the new one's mode.
        replayedModeId = undefined;
        session = await transport.request("session/new", { cwd: startOptions.cwd, mcpServers }, SESSION_TIMEOUT_MS) as AcpSessionResult;
      }
      sessionId = asString(session.sessionId) ?? resumeCursor ?? "";
      if (!sessionId) return fail(new Error(`${descriptor.displayName} 没有返回会话 id。`));
      // Chat mode must be read-only by protocol, not by hope: an agent whose own tools we cannot
      // pin to a read-only mode is refused here instead of running with its own permissions.
      if (startOptions.policy === "read-only") {
        const modeId = readOnlyModeId(session.modes);
        if (!modeId) {
          return fail(new Error(`${descriptor.displayName} 没有可验证的只读档位，对话模式不可用；请改用本机模式或内置 Agent。`));
        }
        pinnedModeId = modeId;
        // A session the agent already reports as read-only needs no switch. Otherwise `session/set_mode`
        // answers with nothing, so the agent's own `current_mode_update` is the only confirmation: one
        // that names another mode, or none at all, means the pin cannot be proven, and the session is
        // refused instead of run with the agent's own permissions.
        // The resume result's own mode and any mode the agent reported while replaying must both
        // agree with the pin; when they do not, neither can be trusted over the other, so the pin is
        // set and the agent has to confirm it itself.
        const agrees = session.modes?.currentModeId === modeId && (replayedModeId === undefined || replayedModeId === modeId);
        if (!agrees) {
          awaitingMode = true;
          const confirmed = new Promise<string | undefined>((resolve) => {
            const timer = setTimeout(() => { modeListener = undefined; resolve(undefined); }, MODE_CONFIRM_MS);
            timer.unref();
            modeListener = (reported) => { clearTimeout(timer); modeListener = undefined; confirmedMode = reported; resolve(reported); };
          });
          await transport.request("session/set_mode", { sessionId, modeId }, CONTROL_TIMEOUT_MS);
          const reported = await confirmed;
          awaitingMode = false;
          if (reported !== modeId) {
            return fail(new Error(reported === undefined
              ? `${descriptor.displayName} 没有确认切到只读档位，对话模式不可用；请改用本机模式或内置 Agent。`
              : `${descriptor.displayName} 没有切到只读档位（当前为 ${reported}），对话模式不可用。`));
          }
          if (pinViolation) {
            return fail(new Error(`${descriptor.displayName} 在确认只读档位后又切走了，对话模式不可用。`));
          }
        }
      }
      const discovered = modelsOf(session);
      modelOption = discovered.modelOption;
      effortOption = discovered.effortOption;
      classicModels = !modelOption && Array.isArray(session.models?.availableModels);
    } catch (error) {
      return fail(error);
    }
    emit({ type: "session", resumeCursor: sessionId });

    const applySelection = async (input: PromptInput) => {
      const model = input.model ?? startOptions.model;
      if (model !== undefined && model !== currentModel && (modelOption || classicModels)) {
        const request = modelOption
          ? transport.request("session/set_config_option", { sessionId, configId: modelOption.id, value: model }, CONTROL_TIMEOUT_MS)
          : transport.request("session/set_model", { sessionId, modelId: model }, CONTROL_TIMEOUT_MS);
        await request.catch((error: unknown) => emit({ type: "log", message: `${descriptor.displayName} 未能切换模型：${error instanceof Error ? error.message : String(error)}` }));
        currentModel = model;
      }
      const effort = input.effort ?? startOptions.effort;
      if (effort !== undefined && effort !== currentEffort && effortOption) {
        await transport.request("session/set_config_option", { sessionId, configId: effortOption.id, value: effort }, CONTROL_TIMEOUT_MS)
          .catch((error: unknown) => emit({ type: "log", message: `${descriptor.displayName} 未能切换推理档位：${error instanceof Error ? error.message : String(error)}` }));
        currentEffort = effort;
      }
    };

    return {
      providerId: descriptor.id,
      get alive(): boolean {
        return !transport.closed;
      },
      async prompt(input: PromptInput): Promise<TurnOutcome> {
        if (activeTurn) throw new Error(`${descriptor.displayName} 正在执行上一轮，请等它结束。`);
        if (transport.closed) throw new Error(`${descriptor.displayName} 连接已关闭。`);
        // The turn exists before anything is awaited: a stop that arrives while the model or the
        // reasoning effort is being set must find a turn to cancel instead of being dropped.
        let turn!: ActiveTurn;
        const outcome = new Promise<TurnOutcome>((resolve) => {
          turn = { text: "", thinking: "", interrupted: false, settled: false, resolve };
        });
        activeTurn = turn;
        cancelled = false;
        turnState.signal = input.signal;
        try {
          await applySelection(input);
          if (cancelled || turn.interrupted) {
            finishTurn("cancelled");
            return outcome;
          }
          const blocks: unknown[] = [{ type: "text", text: input.text }];
          if (supportsImages) {
            for (const image of input.images ?? []) {
              const block = imageBlock(image.path);
              if (block) blocks.push(block);
            }
          }
          // A turn has no deadline: the agent may run for as long as the task needs.
          const result = await transport.request("session/prompt", { sessionId, prompt: blocks }, 0);
          finishTurn(isRecord(result) ? asString(result.stopReason) as AcpStopReason | undefined : undefined);
        } catch (error) {
          finishTurn(undefined, error instanceof Error ? error.message : String(error));
        }
        return outcome;
      },
      async steer(): Promise<boolean> {
        // ACP has no way to add to a running turn; the host keeps the message queued instead.
        return false;
      },
      async interrupt(): Promise<void> {
        const turn = activeTurn;
        if (!turn || turn.settled) return;
        turn.interrupted = true;
        cancelled = true;
        transport.notify("session/cancel", { sessionId });
        // An agent that never answers the cancel must not leave the turn hanging: the timer settles
        // only the turn it was armed for, and the session is abandoned so nothing keeps running.
        if (turn.graceTimer) clearTimeout(turn.graceTimer);
        turn.graceTimer = setTimeout(() => {
          if (activeTurn !== turn || turn.settled) return;
          finishTurn("cancelled");
          abandon();
          void stop();
        }, interruptGraceMs);
        turn.graceTimer.unref();
      },
      resumeCursor(): string | null {
        return sessionId || null;
      },
      dispose: stop,
    };
  }

  async function start(startOptions: StartOptions, host: BackendHost): Promise<BackendSession> {
    /** The running turn's cancellation, shared with the gateway that serves its tool calls. */
    const turnState: { signal?: AbortSignal } = {};
    const gateway = await startMcpGateway({
      tools: startOptions.tools,
      // The agent reports its own tool calls (session/update), so the gateway only serves them.
      callTool: (request, requestSignal) => host.callTool(request, combineSignals(requestSignal, turnState.signal)),
    });
    // The gateway belongs to this session and closes once: with it, with a failed handshake, or
    // when an interrupt had to abandon the agent.
    let gatewayClosed = false;
    const closeGateway = () => {
      if (gatewayClosed) return;
      gatewayClosed = true;
      void gateway.close();
    };
    try {
      const session = await openSession(gateway, startOptions, host, startOptions.resumeCursor ?? undefined, turnState, closeGateway);
      const dispose = session.dispose;
      // `alive` is a getter over the transport: spreading the session would freeze it at the value
      // it had when the session was created, so it is forwarded instead of copied.
      return { ...session, get alive(): boolean { return session.alive; }, dispose: async () => { await dispose(); closeGateway(); } };
    } catch (error) {
      closeGateway();
      throw error;
    }
  }

  return { id: descriptor.id, displayName: descriptor.displayName, probe, capabilities, start };
}
