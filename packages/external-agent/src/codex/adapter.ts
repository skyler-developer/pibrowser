// Codex backend: drives `codex app-server` over JSON-RPC and hands the model this host's browser
// tools through `thread/start.dynamicTools`, so no MCP server, token or user config is involved
// (ADR 0040 decisions 4 and 11).

import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createJsonRpcTransport, type JsonRpcTransport } from "../jsonl.js";
import { isExecutableFile, parseVersion, resolveAgentCommand, runCommand, spawnAgent, spawnFailure, terminateProcessTree, versionAtLeast } from "../process.js";
import { asNumber, asString, clip, isRecord, summarise } from "../text.js";
import type {
  BackendEvent,
  BackendHost,
  BackendSession,
  PermissionOption,
  PermissionRequest,
  PromptInput,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderModel,
  ProviderProbe,
  StartOptions,
  ToolResult,
  TurnOutcome,
} from "../contract.js";
import type {
  CodexDynamicToolSpec,
  CodexItem,
  CodexThreadStartParams,
  CodexThreadStartResult,
  CodexTokenUsage,
  CodexToolCallParams,
  CodexTurn,
  CodexTurnStartParams,
  CodexTurnStartResult,
  CodexUserInput,
} from "./protocol.js";

export const CODEX_PROVIDER_ID = "codex";
/** `dynamicTools` and `isolatedDynamicTools` are the floor this adapter is written against. */
export const CODEX_MIN_VERSION = "0.179.0";

export interface CodexAdapterOptions {
  /** A configured binary path; PATH lookup is the default. */
  command?: string;
  env?: NodeJS.ProcessEnv;
  /** Arguments that start the app server; the default is `app-server`. */
  appServerArgs?: readonly string[];
  /** How long an interrupted turn waits for the app server before it is cut off (default 10s). */
  interruptGraceMs?: number;
}

const CLIENT_INFO = { name: "pibrowser", title: "PI 浏览器", version: "0.1.0" } as const;
/** A first start can spend a long time syncing plugin marketplaces before it answers. */
const INITIALIZE_TIMEOUT_MS = 60_000;
const THREAD_TIMEOUT_MS = 30_000;
const INTERRUPT_GRACE_MS = 10_000;
const TOOL_INPUT_LIMIT = 8_000;
const TOOL_OUTPUT_LIMIT = 20_000;
/** Open tool calls kept for matching completions; the oldest is dropped first, so a call that never
 * completes cannot grow the map for the life of the session. */
const MAX_OPEN_TOOL_CALLS = 256;
const STDERR_LIMIT = 4_000;

function textOf(result: ToolResult): string | undefined {
  const parts = result.content.filter((part): part is { type: "text"; text: string } => part.type === "text").map((part) => part.text);
  if (!parts.length) return result.content.some((part) => part.type === "image") ? "（返回图片）" : undefined;
  return clip(parts.join("\n"), TOOL_OUTPUT_LIMIT);
}

function toCodexToolResult(result: ToolResult): Record<string, unknown> {
  if (result.isError) {
    return { success: false, errorMessage: textOf(result) ?? "The tool call failed." };
  }
  if (result.structured !== undefined) return { success: true, structuredContent: result.structured };
  return {
    success: true,
    contentItems: result.content.map((part) => part.type === "text"
      ? { type: "inputText", text: part.text }
      : { type: "inputImage", imageUrl: `data:${part.mimeType};base64,${part.data}` }),
  };
}

function asTurn(value: unknown): CodexTurn | undefined {
  if (!isRecord(value)) return undefined;
  const id = asString(value.id);
  const status = asString(value.status);
  if (!id || !status) return undefined;
  const error = isRecord(value.error) ? { ...(asString(value.error.message) ? { message: asString(value.error.message) } : {}) } : null;
  return { id, status, error };
}

function policyParams(policy: StartOptions["policy"]): Pick<CodexThreadStartParams, "approvalPolicy" | "approvalsReviewer" | "sandbox" | "isolatedDynamicTools"> {
  if (policy === "read-only") {
    return { isolatedDynamicTools: true, approvalPolicy: "never", approvalsReviewer: "user", sandbox: "read-only" };
  }
  if (policy === "full-access") {
    return { approvalPolicy: "never", approvalsReviewer: "user", sandbox: "danger-full-access" };
  }
  return { approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "workspace-write" };
}

/** The same policy as a per-turn override: `thread/resume` cannot redeclare a thread's tools or
 * isolation, but every turn can state the sandbox and approval policy it runs under. */
function turnPolicyParams(policy: StartOptions["policy"]): Pick<CodexTurnStartParams, "approvalPolicy" | "sandboxPolicy"> {
  if (policy === "read-only") return { approvalPolicy: "never", sandboxPolicy: { type: "readOnly" } };
  if (policy === "full-access") return { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } };
  return { approvalPolicy: "on-request", sandboxPolicy: { type: "workspaceWrite" } };
}

function dynamicTools(options: StartOptions): CodexDynamicToolSpec[] {
  return options.tools.map((tool) => ({
    type: "function" as const,
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}

/** The app server's own arguments. A read-only conversation also starts it with the hooks feature
 * off: a hook of the user's configuration runs a command, which a conversation that may only read
 * must not do. `hooks/list` below proves it for the thread that was actually started. */
function serverArgs(base: readonly string[], policy?: StartOptions["policy"]): string[] {
  return policy === "read-only" ? [...base, "--disable", "hooks"] : [...base];
}

/** The params `thread/start` and `thread/resume` share; the resume request stops here because that
 * method does not accept `dynamicTools` — a resumed thread keeps the tools it was created with. */
function threadBaseParams(options: StartOptions): Omit<CodexThreadStartParams, "dynamicTools"> {
  return {
    cwd: options.cwd,
    ...policyParams(options.policy),
    ...(options.model ? { model: options.model } : {}),
    ...(options.instructions?.base ? { baseInstructions: options.instructions.base } : {}),
    ...(options.instructions?.developer ? { developerInstructions: options.instructions.developer } : {}),
  };
}

function threadParams(options: StartOptions): CodexThreadStartParams {
  return { ...threadBaseParams(options), dynamicTools: dynamicTools(options) };
}

interface ActiveTurn {
  id: string | null;
  text: string;
  error?: string;
  settled: boolean;
  /** The host stopped this turn; an app server that never ends it is cut off after a grace period. */
  interrupted: boolean;
  graceTimer?: NodeJS.Timeout;
  /** Aborted when the host cancels this turn; its tool calls stop with it. */
  signal?: AbortSignal;
  resolve(outcome: TurnOutcome): void;
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): ProviderAdapter {
  const env = options.env ?? process.env;
  const interruptGraceMs = options.interruptGraceMs ?? INTERRUPT_GRACE_MS;

  const resolveCommand = (): string | undefined => (options.command ? (isExecutableFile(options.command) ? options.command : undefined) : resolveAgentCommand("codex", env));

  async function probe(): Promise<ProviderProbe> {
    const path = resolveCommand();
    if (!path) return { available: false, reason: "missing" };
    const version = await runCommand(path, ["--version"], { timeoutMs: 8_000, env }).catch(() => null);
    if (!version || version.code !== 0) return { available: false, path, reason: "unreadable" };
    const versionText = `${version.stdout}${version.stderr}`;
    const supported = versionAtLeast(versionText, CODEX_MIN_VERSION);
    const login = await runCommand(path, ["login", "status"], { timeoutMs: 8_000, env }).catch(() => null);
    const loginText = login ? `${login.stdout}${login.stderr}` : "";
    const authenticated = login ? login.code === 0 && !/not logged in/iu.test(loginText) : undefined;
    const found = parseVersion(versionText);
    return {
      available: true,
      path,
      ...(found ? { version: `${found.major}.${found.minor}.${found.patch}` } : {}),
      ...(authenticated === undefined ? {} : { authenticated }),
      versionSupported: supported,
      ...(!supported
        ? { reason: "too-old" as const, requiredVersion: CODEX_MIN_VERSION }
        : authenticated === false
          ? { reason: "signed-out" as const, ...(loginText.trim() ? { detail: clip(loginText.trim(), 200) } : {}) }
          : {}),
    };
  }

  async function capabilities(): Promise<ProviderCapabilities> {
    return {
      models: await listModels(),
      supportsResume: true,
      supportsSteer: true,
      supportsImages: true,
      toolInjection: "dynamic-tools",
    };
  }

  /** Best effort: a short-lived app server answers `model/list`; an unauthenticated CLI answers none. */
  async function listModels(): Promise<ProviderModel[]> {
    const path = resolveCommand();
    if (!path) return [];
    const child = spawnAgent(path, serverArgs(options.appServerArgs ?? ["app-server"], "read-only"), { env });
    child.stderr?.resume();
    const transport = createJsonRpcTransport(child.stdout!, child.stdin!, {
      onNotification: () => {},
      onRequest: async () => { throw new Error("not supported"); },
      onClose: () => {},
    });
    try {
      await transport.request("initialize", { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } }, INITIALIZE_TIMEOUT_MS);
      const models: ProviderModel[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      // The list is paginated; a picker needs a few pages at most, and the bound keeps a broken or
      // hostile server from looping forever.
      for (let page = 0; page < 5; page += 1) {
        const result = await transport.request("model/list", cursor ? { cursor } : {}, 15_000);
        const entries = isRecord(result) ? (result.items ?? result.data ?? result.models) : result;
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            // Hidden models are off the default picker; a menu must not offer what the CLI hides.
            if (!isRecord(entry) || entry.hidden === true) continue;
            const id = asString(entry.id) ?? asString(entry.slug) ?? asString(entry.model);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const name = asString(entry.displayName) ?? asString(entry.name);
            models.push(name && name !== id ? { id, name } : { id });
          }
        }
        const next = isRecord(result) ? asString(result.nextCursor) : undefined;
        if (!next || next === cursor) break;
        cursor = next;
      }
      return models;
    } catch {
      return [];
    } finally {
      transport.close();
      await terminateProcessTree(child, 0);
    }
  }

  async function start(startOptions: StartOptions, host: BackendHost): Promise<BackendSession> {
    // The settings page only offers a backend its probe found usable; a queued follow-up or a session
    // reopened after a settings change must not slip past that gate onto an older CLI.
    const state = await probe();
    if (!state.available) throw new Error("未找到 codex 可执行文件。");
    if (state.versionSupported === false) throw new Error(`Codex CLI 版本过低（需要 ${CODEX_MIN_VERSION} 或更新）。`);
    const path = resolveCommand();
    if (!path) throw new Error("未找到 codex 可执行文件。");
    const child: ChildProcess = spawnAgent(path, serverArgs(options.appServerArgs ?? ["app-server"], startOptions.policy), { cwd: startOptions.cwd, env: { ...env, ...startOptions.env } });
    // The app server writes warnings to stderr; a pipe nobody reads fills up and blocks the process.
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => { stderrTail = clip(`${stderrTail}${chunk.toString("utf8")}`, STDERR_LIMIT); });
    let activeTurn: ActiveTurn | null = null;
    const currentTurn = (): ActiveTurn | null => activeTurn;
    let threadId: string | null = null;
    let closing = false;
    const startedTools = new Map<string, number>();

    const emit = (event: BackendEvent) => host.onEvent(event);

    const settle = (turn: CodexTurn | undefined, fallbackError?: string) => {
      const current = currentTurn();
      if (!current || current.settled) return;
      current.settled = true;
      activeTurn = null;
      if (current.graceTimer) clearTimeout(current.graceTimer);
      const status = turn?.status === "interrupted" || current.interrupted ? "interrupted" : turn?.status === "failed" || fallbackError ? "failed" : "completed";
      const error = turn?.error?.message ?? current.error ?? fallbackError;
      const text = current.text.trim();
      emit({ type: "turn-done", text });
      current.resolve({ status, text, ...(error ? { error } : {}) });
    };

    const toolStarted = (item: CodexItem, tool: string, input?: string) => {
      startedTools.delete(item.id);
      startedTools.set(item.id, Date.now());
      if (startedTools.size > MAX_OPEN_TOOL_CALLS) {
        const oldest = startedTools.keys().next();
        if (!oldest.done) startedTools.delete(oldest.value);
      }
      emit({ type: "tool-start", callId: item.id, tool, ...(input ? { input } : {}) });
    };

    const toolEnded = (item: CodexItem, tool: string, output?: string, isError?: boolean, exitCode?: number) => {
      const startedAt = startedTools.get(item.id);
      startedTools.delete(item.id);
      emit({
        type: "tool-end",
        callId: item.id,
        tool,
        ...(output ? { output: clip(output, TOOL_OUTPUT_LIMIT) } : {}),
        ...(isError === undefined ? {} : { isError }),
        ...(startedAt === undefined ? {} : { durationMs: Date.now() - startedAt }),
        ...(exitCode === undefined ? {} : { exitCode }),
      });
    };

    const onItemStarted = (item: CodexItem) => {
      switch (item.type) {
        case "commandExecution":
          toolStarted(item, "shell", asString(item.command));
          break;
        case "fileChange":
          toolStarted(item, "file_change", summarise(item.changes, TOOL_INPUT_LIMIT));
          break;
        case "mcpToolCall":
          toolStarted(item, `${asString(item.server) ?? "mcp"}.${asString(item.tool) ?? "tool"}`, summarise(item.arguments, TOOL_INPUT_LIMIT));
          break;
        case "webSearch":
          toolStarted(item, "web_search", asString(item.query));
          break;
        default:
          break;
      }
    };

    const onItemCompleted = (item: CodexItem) => {
      switch (item.type) {
        case "agentMessage": {
          const text = asString(item.text) ?? "";
          const active = currentTurn();
          // Several messages can end a turn; the last non-empty one is the answer.
          if (active && text) active.text = text;
          if (text) emit({ type: "text", text });
          break;
        }
        case "reasoning": {
          const parts = [item.content, item.summary]
            .flatMap((value) => (Array.isArray(value) ? value : []))
            .map((entry) => (isRecord(entry) ? asString(entry.text) : undefined))
            .filter((entry): entry is string => Boolean(entry));
          const text = parts.join("");
          if (text) emit({ type: "thinking", text });
          break;
        }
        case "plan": {
          const text = asString(item.text);
          if (text) emit({ type: "thinking", text });
          break;
        }
        case "commandExecution":
          toolEnded(item, "shell", asString(item.aggregatedOutput), item.status === "failed" ? true : undefined, asNumber(item.exitCode));
          break;
        case "fileChange":
          toolEnded(item, "file_change", summarise(item.changes, TOOL_OUTPUT_LIMIT), item.status === "failed" ? true : undefined);
          break;
        case "mcpToolCall": {
          const error = asString(isRecord(item.error) ? item.error.message : item.error);
          toolEnded(item, `${asString(item.server) ?? "mcp"}.${asString(item.tool) ?? "tool"}`, error ?? summarise(item.result, TOOL_OUTPUT_LIMIT), error ? true : undefined);
          break;
        }
        case "webSearch":
          toolEnded(item, "web_search", summarise(item.results, TOOL_OUTPUT_LIMIT));
          break;
        default:
          break;
      }
    };

    const onNotification = (method: string, params: unknown) => {
      const payload = isRecord(params) ? params : {};
      switch (method) {
        case "turn/started": {
          const turn = isRecord(payload.turn) ? payload.turn : undefined;
          const active = currentTurn();
          const turnId = asString(turn?.id);
          if (active && turnId) {
            // A start for an earlier turn must not rename the one that is running now.
            if (!active.id || active.id === turnId) active.id = turnId;
            else emit({ type: "log", message: `Codex 报告了另一轮（${turnId}）的开始，已忽略。` });
          }
          interruptIfPending();
          break;
        }
        case "item/started":
          if (isRecord(payload.item)) onItemStarted(payload.item as CodexItem);
          break;
        case "item/completed":
          if (isRecord(payload.item)) onItemCompleted(payload.item as CodexItem);
          break;
        case "item/agentMessage/delta": {
          const delta = asString(payload.delta);
          if (delta) emit({ type: "text-delta", text: delta });
          break;
        }
        case "item/reasoning/textDelta":
        case "item/reasoning/summaryTextDelta": {
          const delta = asString(payload.delta);
          if (delta) emit({ type: "thinking-delta", text: delta });
          break;
        }
        case "thread/tokenUsage/updated": {
          const usage = payload.tokenUsage as CodexTokenUsage | undefined;
          const last = isRecord(usage?.last) ? usage.last : undefined;
          if (!last) break;
          const input = asNumber(last.inputTokens) ?? 0;
          const output = asNumber(last.outputTokens) ?? 0;
          emit({
            type: "usage",
            input,
            output,
            ...(asNumber(last.cachedInputTokens) === undefined ? {} : { cacheRead: asNumber(last.cachedInputTokens) }),
            ...(asNumber(last.cacheWriteInputTokens) === undefined ? {} : { cacheWrite: asNumber(last.cacheWriteInputTokens) }),
            ...(asNumber(usage?.modelContextWindow) === undefined ? {} : { contextWindow: asNumber(usage?.modelContextWindow) }),
          });
          break;
        }
        case "turn/completed": {
          // A completion for an earlier turn must not settle the one that is running now.
          const turn = asTurn(payload.turn);
          const active = currentTurn();
          const id = asString(turn?.id);
          if (id && active?.id && id !== active.id) {
            emit({ type: "log", message: `Codex 报告了另一轮（${id}）的结束，已忽略。` });
            break;
          }
          settle(turn);
          break;
        }
        case "error": {
          const error = isRecord(payload.error) ? asString(payload.error.message) : undefined;
          const willRetry = payload.willRetry === true;
          if (error && !willRetry) {
            const active = currentTurn();
            if (active) active.error = error;
            else emit({ type: "error", message: error });
          }
          break;
        }
        case "warning":
        case "guardianWarning":
        case "deprecationNotice":
        case "configWarning": {
          const message = asString(payload.message) ?? asString(payload.detail);
          if (message) emit({ type: "log", message });
          break;
        }
        case "thread/compacted":
          emit({ type: "log", message: "Codex compacted this thread's context." });
          break;
        default:
          break;
      }
    };

    const decide = async (request: PermissionRequest): Promise<string | null> => host.requestPermission(request);

    /** Only a running, unstopped turn may ask for more: after a stop the host must not keep approving. */
    const approvalAllowed = (): boolean => {
      const current = currentTurn();
      return Boolean(current && !current.settled && !current.interrupted);
    };

    /** A stop that arrived before the turn id was known is sent as soon as it is. */
    const interruptIfPending = () => {
      const current = currentTurn();
      if (!current?.interrupted || !current.id || current.settled) return;
      void transport.request("turn/interrupt", { threadId, turnId: current.id }, 10_000).catch(() => {});
    };

    const onRequest = async (method: string, params: unknown): Promise<unknown> => {
      const payload = isRecord(params) ? params : {};
      switch (method) {
        case "item/tool/call": {
          const call = payload as unknown as CodexToolCallParams;
          const tool = asString(call.tool) ?? "tool";
          const callId = asString(call.callId) ?? asString(call.itemId) ?? randomUUID();
          const startedAt = Date.now();
          emit({ type: "tool-start", callId, tool, input: summarise(call.arguments, TOOL_INPUT_LIMIT) });
          try {
            const result = await host.callTool({ callId, tool, arguments: call.arguments ?? {} }, currentTurn()?.signal ?? startOptions.signal);
            emit({ type: "tool-end", callId, tool, ...(textOf(result) ? { output: textOf(result) } : {}), ...(result.isError ? { isError: true } : {}), durationMs: Date.now() - startedAt });
            return toCodexToolResult(result);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            emit({ type: "tool-end", callId, tool, output: clip(message, TOOL_OUTPUT_LIMIT), isError: true, durationMs: Date.now() - startedAt });
            return { success: false, errorMessage: message };
          }
        }
        case "item/commandExecution/requestApproval": {
          if (!approvalAllowed()) return { decision: "decline" };
          const options: PermissionOption[] = [
            { id: "accept", label: "允许本次", kind: "allow" },
            { id: "acceptForSession", label: "本会话内允许", kind: "allow-session" },
            { id: "decline", label: "拒绝", kind: "deny" },
          ];
          const choice = await decide({
            id: asString(payload.approvalId) ?? asString(payload.itemId) ?? randomUUID(),
            kind: "command",
            title: "Codex 请求运行命令",
            ...(asString(payload.command) ? { detail: asString(payload.command) } : {}),
            options,
            raw: payload,
          });
          return { decision: choice && options.some((option) => option.id === choice) ? choice : "decline" };
        }
        case "item/fileChange/requestApproval": {
          if (!approvalAllowed()) return { decision: "decline" };
          const options: PermissionOption[] = [
            { id: "accept", label: "允许本次", kind: "allow" },
            { id: "acceptForSession", label: "本会话内允许", kind: "allow-session" },
            { id: "decline", label: "拒绝", kind: "deny" },
          ];
          const choice = await decide({
            id: asString(payload.itemId) ?? randomUUID(),
            kind: "file-change",
            title: "Codex 请求修改文件",
            ...(asString(payload.grantRoot) ? { detail: asString(payload.grantRoot) } : {}),
            options,
            raw: payload,
          });
          return { decision: choice && options.some((option) => option.id === choice) ? choice : "decline" };
        }
        case "item/permissions/requestApproval": {
          if (!approvalAllowed()) return { permissions: { fileSystem: null, network: null } };
          const options: PermissionOption[] = [
            { id: "grant", label: "授予所请求的权限", kind: "allow" },
            { id: "deny", label: "拒绝", kind: "deny" },
          ];
          const choice = await decide({
            id: asString(payload.itemId) ?? randomUUID(),
            kind: "permissions",
            title: "Codex 请求额外权限",
            ...(asString(payload.reason) ? { detail: asString(payload.reason) } : {}),
            options,
            raw: payload,
          });
          return { permissions: choice === "grant" ? payload.permissions : { fileSystem: null, network: null } };
        }
        case "item/tool/requestUserInput": {
          // The panel has no surface for a question an agent asks mid-turn, and the host's policy
          // refuses user input anyway: the turn continues with no answers.
          emit({ type: "log", message: "Codex asked the user a question; this session answers with none." });
          return { answers: {} };
        }
        default:
          throw new Error(`The Codex request ${method} is not supported.`);
      }
    };

    const transport: JsonRpcTransport = createJsonRpcTransport(child.stdout!, child.stdin!, {
      onNotification,
      onRequest,
      onClose: (error) => {
        const message = error?.message ?? "Codex 连接已关闭。";
        if (currentTurn()) settle(undefined, message);
        // A close this session asked for is not news; an unexpected one is.
        else if (!closing) emit({ type: "log", message });
      },
    });

    // Nothing may outlive a failed handshake: the app server and its transport are closed here.
    try {
      await transport.request("initialize", { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } }, INITIALIZE_TIMEOUT_MS);
      transport.notify("initialized");
      if (startOptions.skillRoots?.length) {
        await transport.request("skills/extraRoots/set", { extraRoots: startOptions.skillRoots }, 10_000).catch((error: unknown) => {
          emit({ type: "log", message: `Codex 未能注册 Skill 根：${error instanceof Error ? error.message : String(error)}` });
        });
      }

      const params = threadParams(startOptions);
      const resume = startOptions.resumeCursor ?? null;
      let started: CodexThreadStartResult | undefined;
      // `thread/resume` accepts neither `dynamicTools` nor `isolatedDynamicTools`: a resumed thread
      // keeps the tools, instructions and MCP servers it was created with. A read-only conversation
      // must therefore start a fresh isolated thread rather than inherit a wider one.
      if (resume && startOptions.policy !== "read-only") {
        started = await transport.request("thread/resume", { ...threadBaseParams(startOptions), threadId: resume }, THREAD_TIMEOUT_MS).catch(() => undefined) as CodexThreadStartResult | undefined;
        if (!started) emit({ type: "log", message: "无法恢复先前的 Codex 会话，已开始新会话。" });
      } else if (resume) {
        emit({ type: "log", message: "对话模式不续写先前的 Codex 线程（它无法重新隔离工具与指令），已开始新的隔离线程。" });
      }
      if (!started) started = await transport.request("thread/start", params, THREAD_TIMEOUT_MS) as CodexThreadStartResult;
      threadId = asString(started?.thread?.id) ?? asString(started?.threadId) ?? resume;
      if (!threadId) throw new Error("Codex 没有返回会话 id。");
      if (startOptions.policy === "read-only") {
        // `isolatedDynamicTools` says nothing about hooks, and a thread's hooks come from the user's
        // own configuration. The feature is off for this app server; the thread's own list proves
        // it, and a session that cannot be proven hook-free is refused rather than run.
        const listed = await transport.request("hooks/list", { threadId }, THREAD_TIMEOUT_MS).catch(() => undefined) as { data?: { errors?: unknown[]; warnings?: unknown[]; hooks?: { enabled?: boolean }[] }[] } | undefined;
        const entries = listed && Array.isArray(listed.data) ? listed.data : undefined;
        if (!entries) throw new Error("Codex 没有回答 hooks/list，无法确认这一会话没有可执行的 hook；对话模式不可用，请改用本机模式或内置 Agent。");
        // An entry whose shape this adapter does not recognise is a list it cannot read, not an
        // empty one.
        const unreadable = entries.some((entry) => !Array.isArray(entry.hooks) || !Array.isArray(entry.errors));
        if (unreadable) throw new Error("Codex 没有完整列出这一会话的 hook，无法确认没有可执行的 hook；对话模式不可用，请改用本机模式或内置 Agent。");
        // Nothing short of a list that could be read, in which every hook states that it is off,
        // proves a hook-free session: an entry that reports an error, or a hook that does not say
        // `enabled: false`, counts as one that may still run a command. A warning is not a refusal
        // (a hook configuration that failed to load cannot run), it is reported and the list decides.
        const incomplete = entries.some((entry) => Array.isArray(entry.errors) && entry.errors.length > 0);
        if (incomplete) throw new Error("Codex 列出这一会话的 hook 时报错，无法确认没有可执行的 hook；对话模式不可用，请改用本机模式或内置 Agent。");
        const warnings = entries.flatMap((entry) => (Array.isArray(entry.warnings) ? entry.warnings.filter((warning): warning is string => typeof warning === "string") : []));
        if (warnings.length) emit({ type: "log", message: `Codex 列出 hook 时有警告：${clip(warnings[0] ?? "", 200)}` });
        const hooks = entries.flatMap((entry) => (Array.isArray(entry.hooks) ? entry.hooks : [])).filter((hook) => hook?.enabled !== false);
        if (hooks.length) throw new Error(`Codex 为这一会话加载了 ${hooks.length} 个已启用的 hook（未明确关闭的也算），对话模式不可用；请改用本机模式或内置 Agent。`);
      }
    } catch (error) {
      closing = true;
      transport.close();
      await terminateProcessTree(child, 0);
      const reason = spawnFailure(child);
      const detail = stderrTail.trim() ? ` ${clip(stderrTail.trim(), 500)}` : "";
      throw new Error(`${error instanceof Error ? error.message : String(error)}${reason ? `（无法启动：${reason}）` : ""}${detail}`);
    }
    emit({ type: "session", resumeCursor: threadId });

    const session: BackendSession = {
      providerId: CODEX_PROVIDER_ID,
      get alive(): boolean {
        return !transport.closed;
      },
      async prompt(input: PromptInput): Promise<TurnOutcome> {
        if (currentTurn()) throw new Error("Codex 正在执行上一轮，请等它结束。");
        if (transport.closed) throw new Error("Codex 连接已关闭。");
        const items: CodexUserInput[] = [
          { type: "text", text: input.text },
          ...(input.images ?? []).map((image) => ({ type: "localImage" as const, path: image.path, ...(image.detail ? { detail: image.detail } : {}) })),
        ];
        const outcome = new Promise<TurnOutcome>((resolve) => {
          activeTurn = { id: null, text: "", settled: false, interrupted: false, ...(input.signal ? { signal: input.signal } : {}), resolve };
        });
        try {
          // A turn may override the model and effort the thread started with; Codex keeps the
          // override for the turns that follow, so every turn states the current selection.
          const model = input.model ?? startOptions.model;
          const effort = input.effort ?? startOptions.effort;
          const result = await transport.request("turn/start", {
            threadId,
            input: items,
            ...turnPolicyParams(startOptions.policy),
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          }) as CodexTurnStartResult;
          const turnId = asString(result?.turn?.id) ?? asString(result?.turnId);
          const active = currentTurn();
          if (active && turnId) active.id = turnId;
          interruptIfPending();
        } catch (error) {
          settle(undefined, error instanceof Error ? error.message : String(error));
        }
        return outcome;
      },
      async steer(text: string): Promise<boolean> {
        const current = currentTurn();
        if (!current?.id || current.settled) return false;
        try {
          await transport.request("turn/steer", { threadId, expectedTurnId: current.id, input: [{ type: "text", text }] }, 10_000);
          return true;
        } catch {
          return false;
        }
      },
      async interrupt(): Promise<void> {
        const current = currentTurn();
        if (!current || current.settled) return;
        current.interrupted = true;
        // An app server that never ends the turn must not leave it hanging: settle it and stop the
        // process; the conversation resumes from the thread id Codex already persisted. The timer
        // settles only the turn it was armed for, and is armed before the request is sent so an app
        // server that never answers the interrupt does not stretch the wait by its own timeout.
        if (current.graceTimer) clearTimeout(current.graceTimer);
        current.graceTimer = setTimeout(() => {
          if (activeTurn !== current || current.settled) return;
          settle(undefined);
          closing = true;
          transport.close();
          void terminateProcessTree(child, 0);
        }, interruptGraceMs);
        current.graceTimer.unref();
        if (current.id) await transport.request("turn/interrupt", { threadId, turnId: current.id }, 10_000).catch(() => {});
      },
      resumeCursor(): string | null {
        return threadId;
      },
      async dispose(): Promise<void> {
        closing = true;
        transport.close();
        await terminateProcessTree(child);
      },
    };
    return session;
  }

  return { id: CODEX_PROVIDER_ID, displayName: "Codex", probe, capabilities, start };
}
