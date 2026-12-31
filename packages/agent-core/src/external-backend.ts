// The host side of an external Agent backend (ADR 0040): it maps the backend's narrow events onto the
// panel's AgentEvent, serves the six browser tools, and answers the backend's permission requests
// with PI 浏览器's mode policy. One file knows both vocabularies; nothing else in agent-core does.

import { BROWSER_TOOLS, type BackendEvent, type BackendHost, type PermissionRequest, type ToolCallRequest, type ToolResult } from "@pibrowser/external-agent";
import { extractPageContext, type BrowserAdapter } from "@pibrowser/browser-adapter";
import type { BrowserRepl, ReplReceipt } from "./browser-repl.js";
import type { AgentEvent } from "./protocol.js";
import { isBlockedHost } from "./site-blocklist.js";

export type ExternalPageRead =
  | { ok: true; title: string; url: string; markdown: string }
  | { ok: false; message: string };

export interface ExternalToolContext {
  promptId(): number | null;
  /** The task's browser REPL; null in chat mode, which never opens pages. */
  repl(): BrowserRepl | null;
  tabs(): { id: string; url: string; title: string; active: boolean }[];
  readPage(tabId: string | undefined, signal?: AbortSignal): Promise<ExternalPageRead>;
  emit(event: AgentEvent): void;
  policy: "read-only" | "workspace" | "full-access";
}

export interface ExternalHost extends BackendHost {
  /** Settles a reply the backend never closed (an interrupted or failed turn). */
  flush(phase: "final_answer" | "commentary"): void;
  /** The backend's own session id, or null before it reports one. */
  resumeCursor(): string | null;
}

const PAGE_READ_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

function receiptEvent(receipt: ReplReceipt): AgentEvent {
  return { kind: "browser-receipt", requestId: receipt.request_id, status: receipt.status, ...(receipt.effect ? { effect: receipt.effect } : {}), issues: receipt.issues, outcome: receipt.outcome, recovery: receipt.recovery };
}

/** Reads one tab as text with the same guards the reference resolver uses. */
export async function readTabPage(adapter: BrowserAdapter, tabId: string | undefined, options: { blockedSites: readonly string[]; signal?: AbortSignal; maxChars?: number }): Promise<ExternalPageRead> {
  const target = tabId ?? adapter.activeTab()?.id;
  if (!target) return { ok: false, message: "No tab is open to read." };
  // A read that was already cancelled must not wait for the timeout: the listener below would
  // never fire for a signal that has already aborted.
  if (options.signal?.aborted) return { ok: false, message: "The page read was cancelled." };
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<ExternalPageRead>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, message: "The page read timed out." }), PAGE_READ_TIMEOUT_MS);
    timer.unref();
    if (options.signal) {
      onAbort = () => resolve({ ok: false, message: "The page read was cancelled." });
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  const reading = (async (): Promise<ExternalPageRead> => {
    const page = await adapter.pageFor(target).catch(() => null);
    if (!page) return { ok: false, message: "The tab was closed or cannot be read." };
    // An extension page or a blocklisted site is refused before the read runs, not after its content
    // was already collected; the tab may have navigated since the tool call named it.
    const opened = URL.parse(page.url());
    if (opened?.protocol === "chrome-extension:") return { ok: false, message: "Extension pages are isolated from the agent." };
    if (opened?.hostname && isBlockedHost(opened.hostname, options.blockedSites)) return { ok: false, message: "The site is on the blocklist." };
    const context = await extractPageContext(page, options.maxChars === undefined ? {} : { maxChars: options.maxChars }).catch(() => null);
    if (!context) return { ok: false, message: "The page could not be read." };
    const url = URL.parse(context.url);
    if (url?.protocol === "chrome-extension:") return { ok: false, message: "Extension pages are isolated from the agent." };
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return { ok: false, message: "This page type cannot be read." };
    if (url.hostname && isBlockedHost(url.hostname, options.blockedSites)) return { ok: false, message: "The site is on the blocklist." };
    return { ok: true, title: context.title || target, url: context.url, markdown: context.recipe ? `${context.markdown}\n\n${context.recipe}` : context.markdown };
  })();
  try {
    return await Promise.race([reading, stopped]);
  } finally {
    if (timer) clearTimeout(timer);
    // A turn's signal outlives one read; a listener left behind would pile up with every page.
    if (onAbort) options.signal?.removeEventListener("abort", onAbort);
  }
}

export function createExternalHost(context: ExternalToolContext): ExternalHost {
  let pendingText: string | null = null;
  let lastSettled: string | null = null;
  let cursor: string | null = null;

  const emit = (event: AgentEvent) => context.emit(event);

  const settle = (phase: "final_answer" | "commentary") => {
    if (pendingText === null) return;
    const value = pendingText;
    pendingText = null;
    if (phase === "commentary") lastSettled = value;
    emit({ kind: "message", text: value, phase });
  };

  const onEvent = (event: BackendEvent) => {
    switch (event.type) {
      case "session":
        cursor = event.resumeCursor;
        return;
      case "text":
        settle("commentary");
        pendingText = event.text;
        return;
      case "turn-done": {
        const value = pendingText ?? event.text;
        const alreadySettled = pendingText === null && lastSettled === value;
        pendingText = null;
        lastSettled = null;
        if (value.trim() && !alreadySettled) emit({ kind: "message", text: value, phase: "final_answer" });
        return;
      }
      case "text-delta":
        settle("commentary");
        if (event.text) emit({ kind: "text_delta", delta: event.text });
        return;
      case "thinking-delta":
        settle("commentary");
        if (event.text) emit({ kind: "thinking_delta", delta: event.text });
        return;
      case "thinking":
        settle("commentary");
        if (event.text.trim()) emit({ kind: "thinking", text: event.text });
        return;
      case "tool-start":
        settle("commentary");
        emit({ kind: "tool", phase: "start", callId: event.callId, tool: event.tool, ...(event.input === undefined ? {} : { input: event.input }) });
        return;
      case "tool-end":
        emit({
          kind: "tool",
          phase: "end",
          callId: event.callId,
          tool: event.tool,
          ...(event.output === undefined ? {} : { output: event.output }),
          ...(event.isError === undefined ? {} : { isError: event.isError }),
          ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
          ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
        });
        return;
      case "usage":
        emit({ kind: "usage", input: event.input, output: event.output, cacheRead: event.cacheRead ?? 0, cacheWrite: event.cacheWrite ?? 0 });
        if (event.contextWindow) emit({ kind: "context-usage", usage: { tokens: event.input, contextWindow: event.contextWindow } });
        return;
      case "error":
        emit({ kind: "notice", text: event.message, tone: "warning" });
        return;
      case "log":
        emit({ kind: "notice", text: event.message, tone: "info" });
        return;
    }
  };

  const callTool = async (request: ToolCallRequest, signal?: AbortSignal): Promise<ToolResult> => {
    const args = isRecord(request.arguments) ? request.arguments : {};
    const repl = context.repl();
    try {
      switch (request.tool) {
        case BROWSER_TOOLS.tabs: {
          if (!repl) return text(JSON.stringify({ tabs: context.tabs() }));
          const inventory = await repl.inventory();
          return text(JSON.stringify(inventory.status === "ok" ? (inventory.value ?? { tabs: [] }) : { tabs: [], error: inventory.message }));
        }
        case BROWSER_TOOLS.readPage: {
          const read = await context.readPage(typeof args.tabId === "string" ? args.tabId : undefined, signal);
          return read.ok ? text(`# ${read.title}\n${read.url}\n\n${read.markdown}`) : text(read.message, true);
        }
        case BROWSER_TOOLS.run: {
          if (!repl) return text("browser_run is not available in this conversation's mode.", true);
          const code = typeof args.code === "string" ? args.code : "";
          const effect = args.effect === "mutate" ? "mutate" : "read";
          if (!code.trim()) return text("browser_run needs the JavaScript body to run.", true);
          if (effect === "mutate" && typeof args.requestId !== "string") return text("A mutate run needs a unique requestId so a retry never runs twice.", true);
          repl.setReceiptHandler((receipt) => emit(receiptEvent(receipt)));
          const receipt = await repl.run({
            code,
            effect,
            ...(typeof args.requestId === "string" ? { request_id: args.requestId } : {}),
            ...(args.scope === "source" ? { scope: "source" as const } : {}),
            ...(typeof args.waitMs === "number" ? { wait_ms: args.waitMs } : {}),
            ...(typeof args.deadlineMs === "number" ? { deadline_ms: args.deadlineMs } : {}),
          }, signal);
          const { image, ...rest } = receipt.status === "ok" ? receipt : { ...receipt, image: undefined };
          return {
            content: [
              { type: "text", text: JSON.stringify(rest) },
              ...(image ? [{ type: "image" as const, mimeType: image.mimeType, data: image.data }] : []),
            ],
            ...(receipt.status === "error" || receipt.status === "uncertain" ? { isError: true } : {}),
          };
        }
        case BROWSER_TOOLS.claim: {
          if (!repl) return text("browser_claim is not available in this conversation's mode.", true);
          const tabIds = Array.isArray(args.tabIds) ? args.tabIds.filter((id): id is string => typeof id === "string") : [];
          if (!tabIds.length) return text("browser_claim needs at least one tab id from browser_tabs.", true);
          repl.setReceiptHandler((receipt) => emit(receiptEvent(receipt)));
          const code = `const claimed = [];\nfor (const id of ${JSON.stringify(tabIds)}) {\n  try { claimed.push({ id, url: (await claimTab(id)).url() }); }\n  catch (error) { claimed.push({ id, error: String(error?.message ?? error) }); }\n}\nreturn claimed;`;
          const receipt = await repl.run({ code, effect: "read" }, signal);
          return text(JSON.stringify(receipt), receipt.status === "error" || receipt.status === "uncertain");
        }
        case BROWSER_TOOLS.receipt: {
          if (!repl) return text("browser_receipt is not available in this conversation's mode.", true);
          if (typeof args.requestId !== "string") return text("browser_receipt needs the requestId of an earlier run.", true);
          const receipt = await repl.query({ request_id: args.requestId, ...(typeof args.waitMs === "number" ? { wait_ms: args.waitMs } : {}) }, signal);
          return text(JSON.stringify(receipt));
        }
        case BROWSER_TOOLS.finish: {
          if (!repl) return text("browser_finish is not available in this conversation's mode.", true);
          await repl.finish();
          return text("Browser access released; tabs and receipts stay with the user.");
        }
        default:
          return text(`Unknown tool ${request.tool}.`, true);
      }
    } catch (error) {
      return text(error instanceof Error ? error.message : String(error), true);
    }
  };

  const requestPermission = async (request: PermissionRequest): Promise<string | null> => {
    const allow = request.options.find((option) => option.kind === "allow");
    const deny = request.options.find((option) => option.kind === "deny") ?? request.options.find((option) => option.kind === "cancel");
    if (context.policy === "read-only" || request.kind === "user-input") return deny?.id ?? null;
    return allow?.id ?? deny?.id ?? null;
  };

  return {
    onEvent,
    callTool,
    requestPermission,
    flush: settle,
    resumeCursor: () => cursor,
  };
}
