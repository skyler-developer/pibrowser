// Claude Code backend: drives the user's own `claude` CLI over its stream-json protocol and hands
// the model this host's browser tools through a loopback MCP gateway (ADR 0040 decisions 4 and 11).
// The CLI is the user's own installation and account: nothing is installed, bundled or configured.

import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { readJsonLines, type JsonLinesReader } from "../lines.js";
import { startMcpGateway, type McpGateway } from "../mcp/gateway.js";
import { isExecutableFile, parseVersion, resolveAgentCommand, runCommand, spawnAgent, spawnFailure, terminateProcessTree, versionAtLeast } from "../process.js";
import { combineSignals } from "../signals.js";
import { asNumber, asString, clip, isRecord, summarise } from "../text.js";
import type {
  BackendEvent,
  BackendHost,
  BackendSession,
  PermissionPolicy,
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
import type { ClaudeContentBlock, ClaudeInitializeResult, ClaudeUserInput } from "./protocol.js";

export const CLAUDE_PROVIDER_ID = "claude";
/** Stream-json input, partial messages, `--tools` and the control protocol this adapter is written against. */
export const CLAUDE_MIN_VERSION = "2.1.0";

const MCP_SERVER_NAME = "pibrowser";
/** How the CLI names a tool of this host's MCP server. */
const TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;
const INITIALIZE_TIMEOUT_MS = 30_000;
const CONTROL_TIMEOUT_MS = 15_000;
const INTERRUPT_GRACE_MS = 10_000;
/** How often, and for how long, a session asks the CLI whether this host's MCP server is up. */
const TOOLS_STATUS_ATTEMPTS = 20;
const TOOLS_STATUS_INTERVAL_MS = 500;
const TOOL_INPUT_LIMIT = 8_000;
const TOOL_OUTPUT_LIMIT = 20_000;
/** Open tool calls kept for matching results; the oldest is dropped first, so a CLI that never
 * reports a completion cannot grow the map for the life of the session. */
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

export interface ClaudeAdapterOptions {
  /** A configured binary path; PATH and the well-known install directories are the default. */
  command?: string;
  /** Arguments placed before the adapter's own, for a stand-in CLI (tests). */
  commandArgs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  /** Extra arguments appended after the adapter's own (tests). */
  cliArgs?: readonly string[];
  /** How long an interrupted turn waits for the CLI before it is cut off (default 10s). */
  interruptGraceMs?: number;
  /** How often, and how long, a session asks the CLI whether this host's MCP server is up. */
  toolsStatusAttempts?: number;
  toolsStatusIntervalMs?: number;
}

interface ActiveTurn {
  text: string;
  error?: string;
  interrupted: boolean;
  settled: boolean;
  sawPartial: boolean;
  /** The interrupt's fallback timer; cleared when the turn settles, so it can never touch a later turn. */
  graceTimer?: NodeJS.Timeout;
  resolve(outcome: TurnOutcome): void;
}

function textOf(result: ToolResult): string | undefined {
  const parts = result.content.filter((part): part is { type: "text"; text: string } => part.type === "text").map((part) => part.text);
  if (!parts.length) return result.content.some((part) => part.type === "image") ? "（返回图片）" : undefined;
  return clip(parts.join("\n"), TOOL_OUTPUT_LIMIT);
}

function messageContent(message: unknown): unknown[] {
  if (!isRecord(message)) return [];
  const content = message.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content : [];
}

function toolResultText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content
    .filter(isRecord)
    .map((block) => block.type === "text" && typeof block.text === "string" ? block.text : block.type === "image" ? "（返回图片）" : "")
    .filter(Boolean);
  return parts.length ? clip(parts.join("\n"), TOOL_OUTPUT_LIMIT) : undefined;
}

/** The CLI's own switches for what the model may do outside the browser tools. The read-only
 * profile is exported so a verification against the real CLI cannot drift from the adapter's. */
export function claudePolicyArgs(
  policy: PermissionPolicy,
  tools: readonly { name: string }[],
  options: { settingsPath?: string; restricted?: boolean } = {},
): string[] {
  // This host's tools are pre-approved, so the CLI never has to ask about them (with nobody to ask
  // in chat mode, an unapproved tool is simply refused).
  const own = tools.map((tool) => `${TOOL_PREFIX}${tool.name}`).join(",");
  const allowed = own ? ["--allowedTools", own] : [];
  if (policy === "read-only") {
    // No built-in tools at all, no user settings (their permission rules and other MCP servers), and
    // nobody to ask for a permission this session should never need. The model's whole surface is
    // this host's read-only tools; no `--permission-mode` is passed, because the CLI's modes all
    // describe permissions it will never be asked about here. `--setting-sources` covers settings
    // only: an installed plugin's hooks are loaded from the plugin itself and would still run a
    // command, so the settings that disable hooks and the restricted switch go with it.
    return [
      "--tools", "", "--permission-prompts", "none", "--setting-sources", "",
      ...allowed,
      ...(options.settingsPath ? ["--settings", options.settingsPath] : []),
      ...(options.restricted ? ["--restricted"] : []),
    ];
  }
  if (policy === "full-access") {
    return ["--permission-mode", "bypassPermissions", "--allow-dangerously-skip-permissions", "--permission-prompts", "none", ...allowed];
  }
  // Local mode: the CLI's own tools stay, edits are accepted, and every ask is routed to this host
  // over the control channel, which answers with PI 浏览器's mode policy.
  return ["--permission-mode", "acceptEdits", "--permission-prompts", "host", ...allowed];
}

/** Settings that keep a session to this host's own surface. `--setting-sources ""` drops the user's
 * settings, but an installed plugin's hooks are loaded from the plugin itself and would still run a
 * command while the model is only allowed to read; `disableAllHooks` turns them off as well. */
const NO_HOOKS_SETTINGS = { disableAllHooks: true };

/** Writes those settings to a file of their own, so no argument carries text the shell must quote. */
function writeSettingsFile(): string {
  const path = join(tmpdir(), `pibrowser-settings-${randomUUID()}.json`);
  writeFileSync(path, JSON.stringify(NO_HOOKS_SETTINGS), { mode: 0o600 });
  return path;
}

/** Arguments of a throwaway session that only answers `initialize` (the model catalog). */
function catalogArgs(settingsPath: string): string[] {
  return ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--tools", "", "--permission-prompts", "none", "--setting-sources", "", "--settings", settingsPath];
}

function catalogModels(payload: ClaudeInitializeResult): ProviderModel[] {
  const seen = new Set<string>();
  const models: ProviderModel[] = [];
  for (const model of payload.models ?? []) {
    // The CLI's own "default" row is the panel's empty choice; offering it twice says nothing.
    if (!model || typeof model.value !== "string" || !model.value || model.value === "default" || seen.has(model.value)) continue;
    seen.add(model.value);
    const name = typeof model.displayName === "string" && model.displayName ? model.displayName : undefined;
    models.push(name ? { id: model.value, name } : { id: model.value });
  }
  return models;
}

function imageBlock(path: string): ClaudeContentBlock | undefined {
  const mediaType = IMAGE_TYPES.get(extname(path).toLowerCase());
  if (!mediaType) return undefined;
  try {
    const data = readFileSync(path);
    if (data.byteLength > MAX_IMAGE_BYTES) return undefined;
    return { type: "image", source: { type: "base64", media_type: mediaType, data: data.toString("base64") } };
  } catch {
    return undefined;
  }
}

function authMessage(error: unknown): string | undefined {
  if (error === "authentication_failed") return "Claude Code 尚未登录，请先在终端运行 claude /login。";
  if (error === "oauth_org_not_allowed" || error === "account_on_hold" || error === "verification_required" || error === "billing_error") {
    return "Claude Code 的账号当前无法使用（登录状态或额度问题），请在终端运行 claude /login 检查。";
  }
  return undefined;
}

function permissionKind(tool: string): PermissionRequest["kind"] {
  if (tool === "Bash" || tool === "Shell" || tool === "PowerShell") return "command";
  if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/u.test(tool)) return "file-change";
  return "other";
}

export function createClaudeAdapter(options: ClaudeAdapterOptions = {}): ProviderAdapter {
  const env = options.env ?? process.env;
  const commandArgs = options.commandArgs ?? [];
  const interruptGraceMs = options.interruptGraceMs ?? INTERRUPT_GRACE_MS;
  const toolsStatusAttempts = options.toolsStatusAttempts ?? TOOLS_STATUS_ATTEMPTS;
  const toolsStatusIntervalMs = options.toolsStatusIntervalMs ?? TOOLS_STATUS_INTERVAL_MS;
  const resolveCommand = (): string | undefined => (options.command ? (isExecutableFile(options.command) ? options.command : undefined) : resolveAgentCommand("claude", env));
  /** `--restricted` narrows more than `--tools ""` alone (no code-running tool at all, file tools
   * confined to the working directory, no plugin language server); a CLI that does not know the
   * switch must not fail the session, so it is only passed when the installed CLI lists it as an
   * option of its own. */
  const restrictedSupport = new Map<string, Promise<boolean>>();
  function supportsRestricted(path: string): Promise<boolean> {
    let known = restrictedSupport.get(path);
    if (!known) {
      // The switch has to start its own help line; a mention inside another option's description
      // would pass for support and then fail every read-only session.
      known = runCommand(path, [...commandArgs, "--help"], { timeoutMs: 8_000, env })
        .then((result) => /^\s*--restricted\b/mu.test(`${result.stdout}${result.stderr}`))
        .catch(() => false);
      restrictedSupport.set(path, known);
    }
    return known;
  }

  async function probe(): Promise<ProviderProbe> {
    const path = resolveCommand();
    if (!path) return { available: false, reason: "missing" };
    const version = await runCommand(path, [...commandArgs, "--version"], { timeoutMs: 8_000, env }).catch(() => null);
    if (!version || version.code !== 0) return { available: false, path, reason: "unreadable" };
    const versionText = `${version.stdout}${version.stderr}`;
    const supported = versionAtLeast(versionText, CLAUDE_MIN_VERSION);
    const status = await runCommand(path, [...commandArgs, "auth", "status", "--json"], { timeoutMs: 8_000, env }).catch(() => null);
    let authenticated: boolean | undefined;
    if (status?.code === 0) {
      try {
        const parsed: unknown = JSON.parse(status.stdout);
        if (isRecord(parsed) && typeof parsed.loggedIn === "boolean") authenticated = parsed.loggedIn;
      } catch {
        // A CLI that does not answer with JSON leaves the login state unknown.
      }
    }
    const found = parseVersion(versionText);
    return {
      available: true,
      path,
      ...(found ? { version: `${found.major}.${found.minor}.${found.patch}` } : {}),
      ...(authenticated === undefined ? {} : { authenticated }),
      versionSupported: supported,
      ...(!supported
        ? { reason: "too-old" as const, requiredVersion: CLAUDE_MIN_VERSION }
        : authenticated === false
          ? { reason: "signed-out" as const }
          : {}),
    };
  }

  /** The CLI answers its model catalog to an `initialize` control request; no login is needed. */
  async function listModels(): Promise<ProviderModel[]> {
    const path = resolveCommand();
    if (!path) return [];
    const settingsPath = writeSettingsFile();
    try {
      const child = spawnAgent(path, [...commandArgs, ...catalogArgs(settingsPath), ...(options.cliArgs ?? [])], { env });
      child.stderr?.resume();
      const stdin = child.stdin;
      const requestId = randomUUID();
      let settle: (models: ProviderModel[]) => void = () => {};
      const answered = new Promise<ProviderModel[]>((resolve) => { settle = resolve; });
      const reader = readJsonLines(child.stdout!, {
        onMessage(value) {
          const response = isRecord(value) && value.type === "control_response" && isRecord(value.response) ? value.response : null;
          if (!response || response.request_id !== requestId) return;
          const payload = response.subtype === "success" && isRecord(response.response) ? response.response : {};
          settle(catalogModels(payload as ClaudeInitializeResult));
        },
        onClose() { settle([]); },
      });
      stdin?.write(`${JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "initialize", hooks: {}, sdkMcpServers: [] } })}\n`);
      const timer = setTimeout(() => settle([]), INITIALIZE_TIMEOUT_MS);
      timer.unref();
      const models = await answered;
      clearTimeout(timer);
      reader.close();
      stdin?.end();
      await terminateProcessTree(child, 0);
      return models;
    } finally {
      // The catalog was already read; a settings file another process still holds must not turn it
      // into a failed model list.
      try { rmSync(settingsPath, { force: true }); } catch { /* the temp file is left to the OS */ }
    }
  }

  async function capabilities(): Promise<ProviderCapabilities> {
    return {
      models: await listModels(),
      supportsResume: true,
      supportsSteer: true,
      supportsImages: true,
      toolInjection: "mcp-http",
    };
  }

  async function openSession(gateway: McpGateway, startOptions: StartOptions, host: BackendHost, resumeCursor: string | undefined, abandon: () => void, turnState: { signal?: AbortSignal }): Promise<BackendSession> {
    // The settings page only offers a backend its probe found usable; a queued follow-up or a session
    // reopened after a settings change must not slip past that gate onto an older CLI.
    const state = await probe();
    if (!state.available) throw new Error("未找到 claude 可执行文件。");
    if (state.versionSupported === false) throw new Error(`Claude Code 版本过低（需要 ${CLAUDE_MIN_VERSION} 或更新）。`);
    const path = resolveCommand();
    if (!path) throw new Error("未找到 claude 可执行文件。");
    const emit = (event: BackendEvent) => host.onEvent(event);
    // The MCP configuration goes into a file of its own: the bearer token never reaches a process
    // command line, and every argument stays free of spaces for the Windows shell start.
    const configPath = join(tmpdir(), `pibrowser-mcp-${randomUUID()}.json`);
    writeFileSync(configPath, JSON.stringify({
      mcpServers: { [MCP_SERVER_NAME]: { type: "http", url: gateway.url, headers: { Authorization: `Bearer ${gateway.token}` } } },
    }), { mode: 0o600 });
    const readOnly = startOptions.policy === "read-only";
    let settingsPath: string | null = null;
    try {
      settingsPath = readOnly ? writeSettingsFile() : null;
    } catch (error) {
      // The configuration file already carries this session's token: it goes with the failure.
      try { rmSync(configPath, { force: true }); } catch { /* the original failure is what matters */ }
      throw error;
    }
    /** Both files carry this session's token or its read-only profile; they go when the session does. */
    const cleanupFiles = () => {
      // A file another process still holds (an antivirus scan, a Windows handle) must not turn a
      // closed session into an uncaught exception that takes the agent process down with it.
      try { rmSync(configPath, { force: true }); } catch { /* the session's own failure is what matters */ }
      if (settingsPath) {
        try { rmSync(settingsPath, { force: true }); } catch { /* the session's own failure is what matters */ }
      }
    };
    const restricted = readOnly && (await supportsRestricted(path));
    const args = [
      ...commandArgs,
      "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
      "--strict-mcp-config",
      "--mcp-config", configPath,
      ...claudePolicyArgs(startOptions.policy, startOptions.tools, { ...(settingsPath ? { settingsPath } : {}), restricted }),
      ...(startOptions.model ? ["--model", startOptions.model] : []),
      ...(resumeCursor ? ["--resume", resumeCursor] : []),
      ...(options.cliArgs ?? []),
    ];
    let child: ChildProcess;
    try {
      child = spawnAgent(path, args, { cwd: startOptions.cwd, env: { ...env, ...startOptions.env } });
    } catch (error) {
      cleanupFiles();
      throw error;
    }

    let sessionId: string | null = resumeCursor ?? null;
    let currentModel: string | undefined = startOptions.model;
    let activeTurn: ActiveTurn | null = null;
    let closed = false;
    let stderrTail = "";
    const pendingControl = new Map<string, { resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
    const startedTools = new Map<string, { tool: string; startedAt: number }>();
    const blocks = new Map<number, { kind: "text" | "thinking"; text: string }>();

    child.stderr?.on("data", (chunk: Buffer) => { stderrTail = clip(`${stderrTail}${chunk.toString("utf8")}`, STDERR_LIMIT); });

    const stdin = child.stdin;
    /** Writes one frame; false means the CLI's input is gone and nothing was sent. */
    const write = (frame: unknown): boolean => {
      if (closed || !stdin || stdin.destroyed || !stdin.writable) return false;
      stdin.write(`${JSON.stringify(frame)}\n`);
      return true;
    };

    const controlRequest = (request: Record<string, unknown>, timeoutMs = CONTROL_TIMEOUT_MS): Promise<Record<string, unknown>> => {
      const requestId = randomUUID();
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        if (closed) {
          reject(new Error("Claude Code 连接已关闭。"));
          return;
        }
        const timer = setTimeout(() => {
          pendingControl.delete(requestId);
          reject(new Error(`Claude Code 没有在 ${timeoutMs} 毫秒内回答 ${String(request.subtype)}。`));
        }, timeoutMs);
        timer.unref();
        pendingControl.set(requestId, { resolve, reject, timer });
        if (!write({ type: "control_request", request_id: requestId, request })) {
          clearTimeout(timer);
          pendingControl.delete(requestId);
          reject(new Error("Claude Code 连接已关闭。"));
        }
      });
    };

    const settleTurn = (outcome: TurnOutcome, doneText: string) => {
      const turn = activeTurn;
      if (!turn || turn.settled) return;
      turn.settled = true;
      activeTurn = null;
      turnState.signal = undefined;
      if (turn.graceTimer) clearTimeout(turn.graceTimer);
      emit({ type: "turn-done", text: doneText });
      turn.resolve(outcome);
    };

    const onStreamEvent = (event: Record<string, unknown>) => {
      const turn = activeTurn;
      if (turn) turn.sawPartial = true;
      const index = asNumber(event.index) ?? -1;
      switch (event.type) {
        case "content_block_start": {
          const block = isRecord(event.content_block) ? event.content_block : {};
          if (block.type === "text" || block.type === "thinking") blocks.set(index, { kind: block.type, text: "" });
          break;
        }
        case "content_block_delta": {
          const entry = blocks.get(index);
          const delta = isRecord(event.delta) ? event.delta : {};
          if (!entry) break;
          if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
            entry.text += delta.text;
            emit({ type: "text-delta", text: delta.text });
          } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
            entry.text += delta.thinking;
            emit({ type: "thinking-delta", text: delta.thinking });
          }
          break;
        }
        case "content_block_stop": {
          const entry = blocks.get(index);
          blocks.delete(index);
          if (!entry?.text) break;
          // The block is complete: it becomes the turn's answer so far, or its commentary.
          if (entry.kind === "text") {
            if (turn) turn.text = entry.text;
            emit({ type: "text", text: entry.text });
          } else emit({ type: "thinking", text: entry.text });
          break;
        }
        default:
          break;
      }
    };

    const onAssistant = (value: Record<string, unknown>) => {
      const turn = activeTurn;
      if (value.error !== undefined || value.is_api_error_message === true) {
        const text = messageContent(value.message)
          .filter(isRecord)
          .map((block) => block.type === "text" && typeof block.text === "string" ? block.text : "")
          .filter(Boolean)
          .join("\n");
        const message = authMessage(value.error) ?? (text || "Claude Code 报告了一个错误。");
        if (turn) turn.error = message;
        else emit({ type: "error", message });
        return;
      }
      for (const block of messageContent(value.message)) {
        if (!isRecord(block)) continue;
        if (block.type === "text" && typeof block.text === "string" && block.text) {
          // Streamed blocks already arrived as deltas; without partials the frame is the only source.
          if (turn?.sawPartial) continue;
          if (turn) turn.text = block.text;
          emit({ type: "text", text: block.text });
        } else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking) {
          if (turn?.sawPartial) continue;
          emit({ type: "thinking", text: block.thinking });
        } else if (block.type === "tool_use") {
          const name = asString(block.name) ?? "tool";
          // This host's own tools are reported by the gateway, with their real call and result.
          if (name.startsWith(TOOL_PREFIX)) continue;
          const id = asString(block.id) ?? randomUUID();
          startedTools.delete(id);
          startedTools.set(id, { tool: name, startedAt: Date.now() });
          if (startedTools.size > MAX_OPEN_TOOL_CALLS) {
            const oldest = startedTools.keys().next();
            if (!oldest.done) startedTools.delete(oldest.value);
          }
          emit({ type: "tool-start", callId: id, tool: name, input: summarise(block.input, TOOL_INPUT_LIMIT) });
        }
      }
    };

    const onUser = (value: Record<string, unknown>) => {
      for (const block of messageContent(value.message)) {
        if (!isRecord(block) || block.type !== "tool_result") continue;
        const id = asString(block.tool_use_id);
        const started = id ? startedTools.get(id) : undefined;
        if (!id || !started) continue;
        startedTools.delete(id);
        const output = toolResultText(block.content);
        emit({
          type: "tool-end",
          callId: id,
          tool: started.tool,
          ...(output ? { output } : {}),
          ...(block.is_error === true ? { isError: true } : {}),
          durationMs: Date.now() - started.startedAt,
        });
      }
    };

    /** Why this session cannot reach the browser, once the CLI's own live status confirms it. */
    let toolsUnavailable: string | undefined;
    /** The check an init frame started; a turn that ends while it runs waits for its answer. */
    let toolsCheck: Promise<void> | undefined;

    /** One live answer from the CLI about this host's server; undefined when the CLI does not answer. */
    const toolsStatusOnce = async (): Promise<boolean | undefined> => {
      const status = await controlRequest({ subtype: "mcp_status" }, CONTROL_TIMEOUT_MS).catch(() => undefined);
      if (!status) return undefined;
      const servers = Array.isArray(status.mcpServers) ? status.mcpServers.filter(isRecord) : [];
      return servers.some((server) => server.name === MCP_SERVER_NAME && server.status === "connected");
    };

    /** The CLI connects its MCP servers in the background, so its answer is polled for a while. */
    const toolsConnected = async (): Promise<boolean> => {
      for (let attempt = 0; attempt < toolsStatusAttempts; attempt += 1) {
        const connected = await toolsStatusOnce();
        // A CLI that does not answer proves nothing, so the session is not trusted with a turn.
        if (connected === undefined) return false;
        if (connected) return true;
        await new Promise<void>((resolve) => { setTimeout(resolve, toolsStatusIntervalMs).unref(); });
      }
      return false;
    };

    const condemnTools = (message: string) => {
      toolsUnavailable = message;
      const turn = activeTurn;
      if (turn) turn.error = message;
      emit({ type: "error", message });
    };

    const onResult = async (value: Record<string, unknown>) => {
      // A turn that ends while the tools are still being checked waits for the answer: it must not
      // be presented as one that could reach the browser when it could not.
      if (toolsCheck) await toolsCheck;
      const usage = isRecord(value.usage) ? value.usage : {};
      const cacheRead = asNumber(usage.cache_read_input_tokens);
      const cacheWrite = asNumber(usage.cache_creation_input_tokens);
      emit({
        type: "usage",
        input: asNumber(usage.input_tokens) ?? 0,
        output: asNumber(usage.output_tokens) ?? 0,
        ...(cacheRead === undefined ? {} : { cacheRead }),
        ...(cacheWrite === undefined ? {} : { cacheWrite }),
      });
      const text = asString(value.result) ?? "";
      const turn = activeTurn;
      if (!turn) {
        if (text) emit({ type: "log", message: text });
        return;
      }
      const subtype = asString(value.subtype);
      const failed = turn.error !== undefined || toolsUnavailable !== undefined || value.is_error === true || (subtype !== undefined && subtype !== "success");
      const errors = Array.isArray(value.errors) ? value.errors.filter((entry): entry is string => typeof entry === "string") : [];
      const error = failed ? (turn.error ?? toolsUnavailable ?? (errors.join("; ") || text || "Claude Code 未能完成这一轮。")) : undefined;
      const answer = turn.text.trim() || text;
      settleTurn({ status: turn.interrupted ? "interrupted" : failed ? "failed" : "completed", text: answer, ...(error ? { error } : {}) }, answer);
    };

    const onControlRequest = async (value: Record<string, unknown>) => {
      const requestId = asString(value.request_id) ?? "";
      const request = isRecord(value.request) ? value.request : {};
      const respond = (payload: Record<string, unknown>) => write({ type: "control_response", response: { subtype: "success", request_id: requestId, response: payload } });
      if (request.subtype === "can_use_tool") {
        const tool = asString(request.tool_name) ?? "tool";
        const input = isRecord(request.input) ? request.input : {};
        // Only a running, unstopped turn may ask for more: after a stop the host must not keep
        // approving what the agent still wants to run.
        const asking = activeTurn;
        if (!asking || asking.settled || asking.interrupted) {
          respond({ behavior: "deny", message: "这一轮已结束，PI 浏览器拒绝了这次调用。", interrupt: false });
          return;
        }
        const choice = await host.requestPermission({
          id: requestId || randomUUID(),
          kind: permissionKind(tool),
          title: `Claude 请求使用 ${tool}`,
          detail: summarise(input, TOOL_INPUT_LIMIT),
          options: [{ id: "allow", label: "允许", kind: "allow" }, { id: "deny", label: "拒绝", kind: "deny" }],
          raw: request,
        });
        if (choice === "allow") respond({ behavior: "allow", updatedInput: input });
        else respond({ behavior: "deny", message: "PI 浏览器在当前模式下拒绝了这次调用。", interrupt: false });
        return;
      }
      // Anything else (dialogs, hook callbacks, MCP relays this host never registered) is answered
      // as unsupported: an error is the documented way to say so, and it leaves nothing waiting.
      write({ type: "control_response", response: { subtype: "error", request_id: requestId, error: `PI 浏览器不支持 Claude 的 ${String(request.subtype)} 请求。` } });
    };

    const onControlResponse = (value: Record<string, unknown>) => {
      const response = isRecord(value.response) ? value.response : {};
      const requestId = asString(response.request_id);
      const pending = requestId ? pendingControl.get(requestId) : undefined;
      if (!requestId || !pending) return;
      pendingControl.delete(requestId);
      clearTimeout(pending.timer);
      if (response.subtype === "error") pending.reject(new Error(asString(response.error) ?? "Claude Code 拒绝了这次请求。"));
      else pending.resolve(isRecord(response.response) ? response.response : {});
    };

    const onSystem = (value: Record<string, unknown>) => {
      if (value.subtype !== "init") return;
      const servers = Array.isArray(value.mcp_servers) ? value.mcp_servers.filter(isRecord) : [];
      const own = servers.find((server) => server.name === MCP_SERVER_NAME);
      if (own?.status === "connected") {
        toolsUnavailable = undefined;
        return;
      }
      // Without this host's tools the model cannot touch the browser at all; a turn that keeps
      // running would answer as if it could.
      const message = own
        ? `Claude Code 未能连接本浏览器的工具面（${String(own.status)}）。`
        : "Claude Code 没有加载本浏览器的工具面。";
      // A status that can only mean a failure is taken at its word. Anything else — a connection
      // still being made, a frame that lists no server at all — is checked against the CLI's own
      // live status first, and the answer holds for the whole session: a later turn must not run
      // without the tools this one was started for.
      if (own && /^(?:failed|error|needs[-_ ]?auth|disabled)$/iu.test(String(own.status))) {
        condemnTools(message);
        return;
      }
      const check = (async () => {
        if (await toolsConnected()) {
          // The CLI's own live answer outranks an earlier frame: a connection that came up late
          // heals a session this frame had already condemned.
          toolsUnavailable = undefined;
          return;
        }
        if (closed) return;
        condemnTools(message);
      })();
      toolsCheck = check;
      void check.finally(() => { if (toolsCheck === check) toolsCheck = undefined; }).catch(() => {});
    };

    const reader: JsonLinesReader = readJsonLines(child.stdout!, {
      onMessage(value) {
        if (!isRecord(value) || typeof value.type !== "string") return;
        const id = asString(value.session_id);
        if (id) sessionId = id;
        switch (value.type) {
          case "system":
            onSystem(value);
            break;
          case "stream_event":
            if (isRecord(value.event)) onStreamEvent(value.event);
            break;
          case "assistant":
            onAssistant(value);
            break;
          case "user":
            onUser(value);
            break;
          case "result":
            void onResult(value).catch(() => {});
            break;
          case "control_request":
            void onControlRequest(value);
            break;
          case "control_response":
            onControlResponse(value);
            break;
          default:
            // keep_alive, control_cancel_request, hook and status frames carry nothing to answer.
            break;
        }
      },
      onClose(error) {
        if (closed) return;
        closed = true;
        cleanupFiles();
        const detail = stderrTail.trim() ? ` ${clip(stderrTail.trim(), 500)}` : "";
        const message = `${error?.message ?? "Claude Code 连接已关闭。"}${detail}`;
        for (const entry of pendingControl.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(message));
        }
        pendingControl.clear();
        const turn = activeTurn;
        if (turn && !turn.settled) {
          turn.error ??= message;
          settleTurn({ status: turn.interrupted ? "interrupted" : "failed", text: turn.text, ...(turn.error ? { error: turn.error } : {}) }, turn.text);
        }
      },
    });

    const stop = async (): Promise<void> => {
      closed = true;
      cleanupFiles();
      reader.close();
      for (const entry of pendingControl.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Claude Code 连接已关闭。"));
      }
      pendingControl.clear();
      const turn = activeTurn;
      if (turn && !turn.settled) {
        turn.settled = true;
        activeTurn = null;
        turn.resolve({ status: "interrupted", text: turn.text });
      }
      if (stdin && !stdin.destroyed) stdin.end();
      await terminateProcessTree(child);
    };

    try {
      await controlRequest({
        subtype: "initialize",
        hooks: {},
        sdkMcpServers: [],
        ...(startOptions.instructions?.developer ? { appendSystemPrompt: startOptions.instructions.developer } : {}),
      }, INITIALIZE_TIMEOUT_MS);
      // A CLI that reports its tools before the handshake ends decides the session here.
      if (toolsCheck) await toolsCheck;
      if (toolsUnavailable) throw new Error(toolsUnavailable);
    } catch (error) {
      await stop();
      const detail = stderrTail.trim() ? ` ${clip(stderrTail.trim(), 500)}` : "";
      const reason = spawnFailure(child);
      throw new Error(`${error instanceof Error ? error.message : String(error)}${reason ? `（无法启动：${reason}）` : ""}${detail}`);
    }

    return {
      providerId: CLAUDE_PROVIDER_ID,
      get alive(): boolean {
        return !closed;
      },
      async prompt(input: PromptInput): Promise<TurnOutcome> {
        if (activeTurn) throw new Error("Claude Code 正在执行上一轮，请等它结束。");
        if (closed) throw new Error("Claude Code 连接已关闭。");
        // The turn exists before anything is awaited: a stop that arrives while the model is being
        // set must find a turn to interrupt instead of being dropped.
        let turn!: ActiveTurn;
        const outcome = new Promise<TurnOutcome>((resolve) => {
          turn = { text: "", interrupted: false, settled: false, sawPartial: false, resolve };
        });
        activeTurn = turn;
        turnState.signal = input.signal;
        if (toolsUnavailable) {
          // One live re-check per prompt: a connection that came up late heals the session, one that
          // is still down keeps it closed.
          if (await toolsStatusOnce()) toolsUnavailable = undefined;
          if (turn.interrupted || turn.settled) {
            settleTurn({ status: "interrupted", text: turn.text }, turn.text);
            return outcome;
          }
        }
        if (toolsUnavailable) {
          // The tools this session was started for never connected: nothing may run without them.
          settleTurn({ status: "failed", text: "", error: toolsUnavailable }, "");
          return outcome;
        }
        const model = input.model ?? startOptions.model;
        if (model !== currentModel) {
          // The turn states the current selection; the CLI keeps it for the turns that follow.
          await controlRequest({ subtype: "set_model", model: model || null }).catch(() => undefined);
          currentModel = model;
        }
        if (turn.interrupted || turn.settled) {
          // A stop that arrived while the model was being set: nothing is sent to the CLI.
          settleTurn({ status: "interrupted", text: turn.text }, turn.text);
          return outcome;
        }
        const content: ClaudeContentBlock[] = [{ type: "text", text: input.text }];
        for (const image of input.images ?? []) {
          const block = imageBlock(image.path);
          if (block) content.push(block);
        }
        const frame: ClaudeUserInput = {
          type: "user",
          message: { role: "user", content },
          parent_tool_use_id: null,
          ...(sessionId ? { session_id: sessionId } : {}),
        };
        // A turn whose prompt never reached the CLI must not wait for a result that cannot come.
        if (!write(frame)) settleTurn({ status: "failed", text: "", error: "Claude Code 连接已关闭。" }, "");
        return outcome;
      },
      async steer(text: string): Promise<boolean> {
        const turn = activeTurn;
        if (!turn || turn.settled || closed) return false;
        // A message that arrives mid-turn is folded into the running turn by the CLI.
        return write({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null } satisfies ClaudeUserInput);
      },
      async interrupt(): Promise<void> {
        const turn = activeTurn;
        if (!turn || turn.settled) return;
        turn.interrupted = true;
        // A CLI that never ends the turn must not leave it hanging: end it here and stop the
        // process and its gateway; the conversation resumes from the session id the CLI persisted.
        // The timer settles only the turn it was armed for, and is armed before the request is sent
        // so a CLI that never answers the interrupt does not stretch the wait by its own timeout.
        if (turn.graceTimer) clearTimeout(turn.graceTimer);
        turn.graceTimer = setTimeout(() => {
          if (activeTurn !== turn || turn.settled) return;
          settleTurn({ status: "interrupted", text: turn.text }, turn.text);
          abandon();
          void stop();
        }, interruptGraceMs);
        turn.graceTimer.unref();
        await controlRequest({ subtype: "interrupt" }).catch(() => {});
      },
      resumeCursor(): string | null {
        return sessionId;
      },
      dispose: stop,
    };
  }

  async function start(startOptions: StartOptions, host: BackendHost): Promise<BackendSession> {
    /** The running turn's cancellation, shared with the gateway that serves its tool calls. */
    const turnState: { signal?: AbortSignal } = {};
    const gateway = await startMcpGateway({
      tools: startOptions.tools,
      callTool: async (request, requestSignal) => {
        const startedAt = Date.now();
        host.onEvent({ type: "tool-start", callId: request.callId, tool: request.tool, input: summarise(request.arguments, TOOL_INPUT_LIMIT) });
        try {
          const result = await host.callTool(request, combineSignals(requestSignal, turnState.signal));
          const output = textOf(result);
          host.onEvent({
            type: "tool-end",
            callId: request.callId,
            tool: request.tool,
            ...(output ? { output } : {}),
            ...(result.isError ? { isError: true } : {}),
            durationMs: Date.now() - startedAt,
          });
          return result;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          host.onEvent({ type: "tool-end", callId: request.callId, tool: request.tool, output: clip(message, TOOL_OUTPUT_LIMIT), isError: true, durationMs: Date.now() - startedAt });
          return { content: [{ type: "text", text: message }], isError: true };
        }
      },
    });
    // The gateway belongs to this session and closes once: with it, with a failed handshake, or
    // when an interrupt had to abandon the process.
    let gatewayClosed = false;
    const closeGateway = () => {
      if (gatewayClosed) return;
      gatewayClosed = true;
      void gateway.close();
    };
    try {
      // The gate runs once here, so a retry below can only be about the session itself.
      const state = await probe();
      if (!state.available) throw new Error("未找到 claude 可执行文件。");
      if (state.versionSupported === false) throw new Error(`Claude Code 版本过低（需要 ${CLAUDE_MIN_VERSION} 或更新）。`);
      let session: BackendSession;
      if (startOptions.resumeCursor) {
        try {
          session = await openSession(gateway, startOptions, host, startOptions.resumeCursor, closeGateway, turnState);
        } catch {
          // A session the CLI can no longer resume must not end the conversation: start a new one,
          // and say so — the old session's context is gone.
          host.onEvent({ type: "log", message: "无法恢复先前的 Claude Code 会话，已开始新会话。" });
          session = await openSession(gateway, startOptions, host, undefined, closeGateway, turnState);
        }
      } else {
        session = await openSession(gateway, startOptions, host, undefined, closeGateway, turnState);
      }
      const dispose = session.dispose;
      // `alive` is a getter over the connection: spreading the session would freeze it at the value
      // it had when the session was created, so it is forwarded instead of copied.
      return { ...session, get alive(): boolean { return session.alive; }, dispose: async () => { await dispose(); closeGateway(); } };
    } catch (error) {
      closeGateway();
      throw error;
    }
  }

  return { id: CLAUDE_PROVIDER_ID, displayName: "Claude Code", probe, capabilities, start };
}
