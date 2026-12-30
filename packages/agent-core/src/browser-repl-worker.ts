import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizePathSegment } from "./path-utils.js";
import { start as startRepl } from "node:repl";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { constants as vmConstants, runInContext } from "node:vm";
import { parentPort, workerData } from "node:worker_threads";
import { BrowserAdapter, loadBrowserExpect, type ConnectOverCDPTransport, type Locator, type Page } from "@pibrowser/browser-adapter";
import type { ReplResult, ReplValue } from "./browser-repl.js";
import {
  BrowserReceiptCollector,
  emptyBrowserEvidence,
  PRINT_BLOCKED_MARKER,
  type BrowserIssueCode,
  type BrowserPageRole,
} from "./browser-evidence.js";
import { withBrowserErrorHint } from "./browser-error-hints.js";
import { describeFailedAction, rememberFailedAction, type FailedLocatorAction } from "./browser-element-facts.js";
import { tabTitle } from "./tab-title.js";
import { PageIdentity, type WireMessage } from "./page-identity.js";
import { fetchPageFromBrowser, parsePageFetchOptions } from "./page-fetch.js";
import { RECEIPT_VALUE_LIMIT, serializeReceiptValue, truncateReceiptText } from "./repl-value.js";
import { budgetScreenshots } from "./screenshot-budget.js";
import type { BrowserTrace, TaskBrowserScope } from "./protocol.js";

interface RunMessage {
  type: "run";
  code: string;
  requestId: string;
  /** The original tab as the shell described it when the turn was sent. */
  source?: { url: string; title: string } | null;
}
/** One tab as the tab inventory lists it. */
interface TabEntry {
  url: string;
  title: string;
  role: BrowserPageRole;
  /** True for the tab the user sent the turn from. */
  original: boolean;
  /** A tab outside this task that `claimTab` may lend it; `claimable` is false when `reason` says why. */
  tabId?: string;
  claimable?: boolean;
  reason?: string;
}

const { scope, taskDir } = workerData as { scope: TaskBrowserScope; taskDir: string };
const port = parentPort;
if (!port) throw new Error("The browser REPL entry must run in a worker thread.");
// A script may create an event promise it never awaits (for example a popup wait whose click
// failed). Its later rejection must not kill the worker and turn a known error into uncertain.
process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  console.error(`browser-repl: unhandled promise rejection: ${message.slice(0, 500)}`);
});
// Joins the shell's target ids to this connection's pages by watching the wire in both
// directions; see PageIdentity for how a page is asked for its session.
const identity = new PageIdentity();
let activeRequestId: string | undefined;
/** Pointer, keyboard, touch and text input commands the current run sent to pages (CDP `Input.*`). */
let inputCommands = 0;
const commandMeta = new Map<number, { method: string; requestId?: string }>();
const trace = (event: BrowserTrace) => {
  if (scope !== "source") return;
  try {
    port.postMessage({ type: "trace", event });
  } catch {
    // Diagnostics never interrupt the command channel they observe.
  }
};
const transport: ConnectOverCDPTransport = {
  send: (message) => {
    const command = message as { id?: unknown; method?: unknown };
    if (typeof command.id === "number" && typeof command.method === "string") {
      commandMeta.set(command.id, { method: command.method, requestId: activeRequestId });
      if (command.method.startsWith("Input.")) inputCommands += 1;
      trace({ stage: "cdp.send", phase: "start", commandId: command.id, method: command.method, requestId: activeRequestId });
      if (command.method.startsWith("Input.")) {
        const mouse = mouseLabels.getStore();
        if (mouse && mouse.requestId === activeRequestId) {
          // Every input command from a labelled mouse call carries the label, including intermediate moves.
          port.postMessage({ type: "cdp", message: { ...(message as object), cursor: { label: mouse.label } } });
          return;
        }
        if (pendingLabel !== undefined) {
          // For other input APIs, the shell holds the first command's label through the gesture.
          const label = pendingLabel;
          pendingLabel = undefined;
          sentGestureLabel = true;
          port.postMessage({ type: "cdp", message: { ...(message as object), cursor: { label, wholeGesture: true } } });
          return;
        }
      }
    }
    identity.observeCommand(message as WireMessage);
    port.postMessage({ type: "cdp", message });
  },
  close: () => {
    port.postMessage({ type: "cdp.close" });
    // A host-level command in flight can never be answered once the connection is gone; settle it
    // now instead of leaving claimTab / tabList / settleToOriginal waiting for the run deadline.
    for (const pending of hostCommands.values()) {
      pending.reject(new Error("The task's browser connection closed before the host answered this command."));
    }
    hostCommands.clear();
    transport.onclose?.();
  },
};
// Host-level commands travel beside Playwright's on the same transport. Their ids are negative, so
// they can never be mistaken for a reply to a command Playwright issued.
let nextHostCommand = -1;
const hostCommands = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
/** Synthetic CDP event the shell emits for prompts the model cannot see (ADR 0036). */
const HOST_EVENT_METHOD = "PI_BROWSER.hostEvent";
/** The label the model queued for the next input command (ADR 0038); sent with the command and cleared between runs. */
let pendingLabel: string | undefined;
let sentGestureLabel = false;
const mouseLabels = new AsyncLocalStorage<{ label: string; requestId: string }>();
function hostCommand(method: string, params: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = nextHostCommand--;
    hostCommands.set(id, { resolve, reject });
    transport.send({ id, method, params });
  });
}
let repl: ReturnType<typeof startRepl> | undefined;
let collector: BrowserReceiptCollector | undefined;
type HostEventParams = Parameters<BrowserReceiptCollector["reportHostEvent"]>[0];
/** Host events that arrive before the first collector exists are replayed on flush (ADR 0036). */
const pendingHostEvents: HostEventParams[] = [];

const emitHostEvent = (params: HostEventParams): void => {
  if (!collector) {
    if (pendingHostEvents.length < 20) pendingHostEvents.push(params);
    return;
  }
  const issue = collector.reportHostEvent(params);
  // Stream the issue to the REPL host as well, so running and deadline receipts carry it (P0 fix).
  port.postMessage({ type: "hostIssue", issue });
};

const flushHostEvents = (): void => {
  for (const params of pendingHostEvents.splice(0)) emitHostEvent(params);
};
let source: { url: string; title: string } | null = null;
/** Pages behind tabs the model claimed; they stay the user's and never take a task page's role. */
const claimedPages = new WeakSet<Page>();

/** Marks a page as the tab behind a claim. Closing a claimed tab closes it for real (ADR 0021,
 * revised 2026-12-30), so a close the model asks for is recorded as a closed page; a claim the user
 * takes back ends the page object without closing the tab and stays out of the receipt. */
function markClaimed(page: Page, receipts: BrowserReceiptCollector): void {
  if (claimedPages.has(page)) return;
  claimedPages.add(page);
  receipts.markClaimed(page);
  const close = page.close.bind(page);
  page.close = (async (options?: Parameters<Page["close"]>[0]) => {
    // Marked only once the close is accepted: a close that throws (the user took the claim back
    // meanwhile) must not turn that hand-back into a closed page in a later receipt.
    await close(options);
    receipts.markClosing(page);
  }) as Page["close"];
}

const artifactsDir = join(taskDir, "browser-artifacts");
const helpersDir = join(taskDir, "browser-helpers");
const REPORT_CODES = new Set(["AUTHENTICATION_REQUIRED", "SITE_ACCESS_BLOCKED", "BROWSER_ERROR_PAGE", "TARGET_NOT_READY"]);

const NAME_SEGMENT = /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,127}$/u;

/** Validates a relative path of name segments and joins it under `root`. */
function joinInside(root: string, name: string, expects: string): string {
  if (typeof name !== "string") throw new Error(`${expects} expects a file name or a relative subdirectory path.`);
  const segments = name.split("/");
  for (const segment of segments) {
    if (segment === "." || segment === ".." || !NAME_SEGMENT.test(segment)) {
      throw new Error(`${expects} expects a file name or a relative path of such names, without absolute paths or '..'.`);
    }
  }
  return join(root, ...segments.map((segment) => normalizePathSegment(segment)));
}

/** Resolves a file name or a relative subdirectory path inside the task's artifact directory. */
function artifactPath(name: string): string {
  return joinInside(artifactsDir, name, "artifactPath");
}

/** Writes one deliverable file inside the task's artifact directory and returns its path. */
function writeArtifact(name: string, data: string | Uint8Array, encoding: BufferEncoding = "utf8"): string {
  const path = artifactPath(name);
  if (typeof data !== "string" && !(data instanceof Uint8Array)) throw new Error("writeArtifact expects a string or binary data (Uint8Array or Buffer).");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (typeof data === "string") writeFileSync(path, data, encoding);
  else writeFileSync(path, data);
  return path;
}

/** Resolves a helper module name (a relative `.mjs` path) inside the task's helper directory. */
function helperPath(name: string): string {
  if (typeof name !== "string" || !name.endsWith(".mjs")) throw new Error("helperPath expects a relative .mjs module name.");
  return joinInside(helpersDir, name, "helperPath");
}

/** Writes one reusable ES module inside the task's helper directory and returns its path. */
function writeHelper(name: string, code: string): string {
  if (typeof code !== "string") throw new Error("writeHelper expects module source as a string.");
  const path = helperPath(name);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, code);
  return path;
}

/** Imports a helper module; the mtime-and-size query in the URL bypasses the module cache after a rewrite. */
async function loadHelper(name: string): Promise<{ [exported: string]: unknown }> {
  const path = helperPath(name);
  let file: { mtimeMs: number; size: number };
  try {
    file = statSync(path);
  } catch {
    throw new Error(`loadHelper expects an existing helper; helpers() lists them (none named ${JSON.stringify(name)}).`);
  }
  return import(`${pathToFileURL(path).href}?v=${file.mtimeMs}-${file.size}`);
}

/** Lists the task's saved helper modules as relative names with sizes and modification times. */
function helpers(): { name: string; bytes: number; modifiedMs: number }[] {
  const found: { name: string; bytes: number; modifiedMs: number }[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else if (entry.name.endsWith(".mjs")) {
        const { size, mtimeMs } = statSync(join(dir, entry.name));
        found.push({ name: `${prefix}${entry.name}`, bytes: size, modifiedMs: Math.round(mtimeMs) });
      }
    }
  };
  try {
    walk(helpersDir, "");
  } catch {
    // Nothing is saved yet: writeHelper creates the directory with the first module.
  }
  return found;
}

type WorkerResult =
  | { status: "ok"; value?: ReplValue; image?: { data: string; mimeType: "image/png" | "image/jpeg" } }
  | { status: "error"; message: string; inputEvents?: number };

/** A model-sent label (ADR 0038): whitespace collapsed and trimmed, cut like the shell cuts it; undefined for anything else. */
function cursorLabelOf(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  return text ? (text.length > 120 ? `${text.slice(0, 119)}…` : text) : undefined;
}

/** Gives the input commands of one mouse call the same label. Strips the option before invoking Playwright. */
function labelMouse(page: Page): void {
  const mouse = page.mouse;
  const call = (label: unknown, action: () => Promise<void>): Promise<void> => {
    const text = cursorLabelOf(label) ?? pendingLabel;
    if (text === undefined || activeRequestId === undefined) return action();
    pendingLabel = undefined;
    return mouseLabels.run({ label: text, requestId: activeRequestId }, action);
  };
  for (const name of ["click", "move", "down", "up"] as const) {
    const original = mouse[name].bind(mouse) as (...args: unknown[]) => Promise<void>;
    Object.defineProperty(mouse, name, {
      value: (...args: unknown[]) => {
        const options = args.at(-1);
        if (!options || typeof options !== "object" || !("label" in options)) return call(undefined, () => original(...args));
        const { label, ...rest } = options;
        args[args.length - 1] = rest;
        return call(label, () => original(...args));
      },
    });
  }
  const wheel = mouse.wheel.bind(mouse);
  Object.defineProperty(mouse, "wheel", {
    value: (deltaX: number, deltaY: number, options?: { label?: string }) => call(options?.label, () => wheel(deltaX, deltaY)),
  });
}

/** Locator actions of the current run that rejected with an actionability failure; a failing run then
 * describes the one it threw. */
let failedLocatorActions: FailedLocatorAction[] = [];
let locatorActionsTracked = false;
const LOCATOR_ACTIONS = ["click", "dblclick", "fill", "type", "press", "check", "uncheck", "setChecked", "selectOption", "hover", "tap", "focus", "blur", "dragTo", "setInputFiles"] as const;

/** Runs one locator action and remembers its rejection for a possible failure receipt. */
function applyTrackedAction(locator: Locator, original: unknown, args: unknown[]): unknown {
  const result = (original as (...args: unknown[]) => unknown).apply(locator, args);
  if (result instanceof Promise) result.then(undefined, (error: unknown) => rememberFailedAction(failedLocatorActions, locator, error));
  return result;
}

/** Wraps the locator action methods once per connection, so the worker knows which locator the failing
 * action targeted. Locators share one prototype; a method the installed Playwright lacks is skipped. */
function trackLocatorActions(page: Page): void {
  const prototype = Object.getPrototypeOf(page.locator("body")) as Record<string, unknown>;
  for (const action of LOCATOR_ACTIONS) {
    const original = prototype[action];
    if (typeof original !== "function") continue;
    prototype[action] = function (this: Locator, ...args: unknown[]): unknown {
      return applyTrackedAction(this, original, args);
    };
  }
  locatorActionsTracked = true;
}

/** Pixel dimensions of a PNG or JPEG buffer read from its header. */
function imageSize(buffer: Buffer): { width: number; height: number } {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  let offset = 2;
  while (offset + 9 <= buffer.length) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1] ?? 0;
    // SOF0..SOF15 carry the frame header, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    offset += 2 + buffer.readUInt16BE(offset + 2);
  }
  return { width: 0, height: 0 };
}

/** Pixel ratio and viewport of the task's current page, for mapping screenshot pixels to CSS pixels. */
async function pageMetrics(): Promise<{ devicePixelRatio: number; viewport: { width: number; height: number } } | undefined> {
  if (!repl) return undefined;
  const target = (repl.context.page as Page | undefined) ?? (repl.context.pages() as Page[])[0];
  if (!target) return undefined;
  try {
    return await target.evaluate(() => ({ devicePixelRatio: window.devicePixelRatio, viewport: { width: window.innerWidth, height: window.innerHeight } }));
  } catch {
    return undefined; // the page closed between the screenshot and this read
  }
}

/** Marks the pages behind tabs the host lent to this task. Claimed pages are named by target id
 * over the wire. Without a claim in force nothing needs identifying at all; the address match
 * stays as the fallback for a page the wire could not identify, minus any address another page
 * has already proven to be the task's own — the host's authoritative role refusal backs the
 * display either way. */
async function markHostClaimedPages(open: readonly Page[], receipts: BrowserReceiptCollector, claimedUrls: readonly string[], claimedTargets: readonly string[]): Promise<void> {
  if (claimedTargets.length === 0 && claimedUrls.length === 0) return;
  const knownTaskAddresses = new Set<string>();
  const targetIds = await Promise.all(open.map((candidate) => identity.targetIdOf(candidate)));
  for (const [index, candidate] of open.entries()) {
    const targetId = targetIds[index];
    if (targetId !== undefined && claimedTargets.includes(targetId)) {
      markClaimed(candidate, receipts);
    } else if (targetId !== undefined) {
      knownTaskAddresses.add(candidate.url());
    }
  }
  for (const candidate of open) {
    if (claimedPages.has(candidate) || !claimedUrls.includes(candidate.url()) || knownTaskAddresses.has(candidate.url())) continue;
    markClaimed(candidate, receipts);
  }
}

async function evaluate({ code, requestId, source: original }: RunMessage): Promise<ReplResult> {
  let mark: ReturnType<BrowserReceiptCollector["begin"]> | undefined;
  let result: WorkerResult;
  activeRequestId = requestId;
  // Per-run facts: which locator actions failed, and how much input the script sent, both start empty.
  failedLocatorActions = [];
  inputCommands = 0;
  try {
    source = original ?? null;
    if (!repl) {
      mkdirSync(artifactsDir, { recursive: true, mode: 0o700 });
      const adapter = await BrowserAdapter.connect({ transport, artifactsDir, onTrace: (phase, durationMs) => trace({ stage: "adapter.connect", phase, requestId, durationMs }) });
      const { browser, context, page, pages } = adapter.scopedReplHandles();
      const expect = await loadBrowserExpect();
      const server = startRepl({ input: new PassThrough(), output: new PassThrough(), terminal: false, useGlobal: false, prompt: "" });
      const receipts = new BrowserReceiptCollector(context, scope === "source" ? "user-original" : "scratch");
      collector = receipts;
      // window.print on a task page would freeze the renderer behind a native print panel the
      // model cannot see (ADR 0036). Hook task-owned pages only — the current document and every
      // future one — so the call becomes a PRINT_BLOCKED issue; user/source pages keep printing.
      if (scope === "task") {
        const hook = `window.print = () => console.warn(${JSON.stringify(PRINT_BLOCKED_MARKER)});`;
        const hookPrint = (hooked: Page) => {
          void hooked.addInitScript(hook).catch(() => {});
          void hooked.evaluate(hook).catch(() => {});
        };
        for (const hooked of context.pages()) hookPrint(hooked);
        context.on("page", hookPrint);
      }
      for (const held of context.pages()) labelMouse(held);
      context.on("page", labelMouse);
      // The capture budget belongs to the connection's page prototype, so registering it here covers
      // the pages a script opens itself, not only the ones that already exist.
      for (const held of context.pages()) budgetScreenshots(held);
      context.on("page", budgetScreenshots);
      flushHostEvents();
      // The shell takes kept result pages back while the connection opens, so their addresses are
      // asked for here rather than sent with the run.
      receipts.restoreResults(((await hostCommand("PI_BROWSER.results", {})) as { results: string[] }).results, (open) => open.url());
      // A task that opened on tabs the user already had (`--claim`) holds them from its first run:
      // they stay the user's, so a receipt must never report them as the task's own pages.
      if (scope === "task") {
        const { claimedUrls, claimedTargets } = await hostCommand("PI_BROWSER.claimableTabs", {}) as { claimedUrls: string[]; claimedTargets: string[] };
        await markHostClaimedPages(context.pages(), receipts, claimedUrls, claimedTargets);
      }
      const selectedPage = () => server.context.page as Page | undefined;
      const fetchPage = async (url: unknown, rawOptions?: unknown) => {
        const { options, page: requestedPage } = parsePageFetchOptions(rawOptions);
        const target = requestedPage === undefined ? selectedPage() : pages().find((open) => open === requestedPage);
        if (!target) throw new Error("fetchPage expects the current page or a Page returned by pages().");
        return fetchPageFromBrowser(target, url, options, artifactsDir);
      };
      Object.assign(server.context, {
        browser, context, page, pages, artifactPath, writeArtifact, fetchPage, assert, expect, writeHelper, loadHelper, helpers,
        usePage: (selected: Page) => {
          if (!pages().includes(selected)) throw new Error("usePage expects a Page returned by pages().");
          server.context.page = selected;
          return selected;
        },
        reportIssue: (code: BrowserIssueCode) => {
          if (!REPORT_CODES.has(code)) throw new Error("reportIssue only accepts AUTHENTICATION_REQUIRED, SITE_ACCESS_BLOCKED, BROWSER_ERROR_PAGE or TARGET_NOT_READY.");
          receipts.report(code as Parameters<BrowserReceiptCollector["report"]>[0], selectedPage());
        },
        setPageRole: (role: string, selected?: Page) => {
          if (role !== "scratch" && role !== "result") throw new Error("setPageRole only accepts scratch or result.");
          if (scope === "source") throw new Error("The original tab is kept anyway; setPageRole applies to task pages only.");
          const target = selected ?? selectedPage();
          if (!target || !pages().includes(target)) throw new Error("setPageRole expects the current page or a Page returned by pages().");
          if (claimedPages.has(target)) throw new Error("A claimed tab keeps the user's role; setPageRole applies to task pages only.");
          receipts.setRole(role, target);
          return target;
        },
        // On demand and in the task scope, the inventory also names every other tab of the window
        // that the model may claim (ADR 0021); the original tab keeps its own entry.
        tabList: async (): Promise<{ tabs: TabEntry[] }> => {
          if (scope === "source") {
            return { tabs: await Promise.all(pages().map(async (open): Promise<TabEntry> => ({
              url: open.url() || "about:blank",
              title: (await tabTitle(open)).slice(0, 200),
              role: receipts.roleOf(open),
              original: true,
            }))) };
          }
          const { tabs, claimedUrls, claimedTargets } = await hostCommand("PI_BROWSER.claimableTabs", {}) as { tabs: { tabId: string; url: string; title: string; claimable: boolean; reason?: string }[]; claimedUrls: string[]; claimedTargets: string[] };
          await markHostClaimedPages(pages(), receipts, claimedUrls, claimedTargets);
          return { tabs: [
            ...(source ? [{ url: source.url, title: source.title.slice(0, 200), role: "user-original" as const, original: true }] : []),
            ...await Promise.all(pages().map(async (open): Promise<TabEntry> => ({
              url: open.url() || "about:blank",
              title: (await tabTitle(open)).slice(0, 200),
              role: claimedPages.has(open) ? "user-original" : receipts.roleOf(open),
              original: false,
            }))),
            ...tabs.map((tab): TabEntry => ({ tabId: tab.tabId, url: tab.url, title: tab.title.slice(0, 200), role: "user-original", original: false, claimable: tab.claimable, ...(tab.reason ? { reason: tab.reason } : {}) })),
          ] };
        },
        claimTab: async (tabId: string): Promise<Page> => {
          if (scope !== "task") throw new Error("claimTab applies to the task scope.");
          if (typeof tabId !== "string" || !tabId) throw new Error("claimTab expects a tab id from tabList().");
          const before = new Set(pages());
          const { targetId, url, held } = await hostCommand("PI_BROWSER.claim", { tabId }) as { targetId: string; url: string; held?: boolean };
          // The shell names the tab by a CDP target id, which outlives any address drift while the
          // page joins (SPA hash routes, redirects, rewrites), so pages are identified over the wire
          // and the claim matches the id first. A page the wire cannot name falls back to the
          // address match: by fresh pages the claim brought in, join order when the address already
          // drifted, and for a tab this connection already held a single address match.
          const deadline = Date.now() + (held ? 0 : 5000);
          const asked = new WeakSet<Page>();
          const adopt = (page: Page) => { markClaimed(page, receipts); return page; };
          for (;;) {
            const open = pages();
            const byIdentity = open.find((candidate) => identity.cachedTargetId(candidate) === targetId);
            if (byIdentity) return adopt(byIdentity);
            // Identify the unknown pages; one pass is bounded by the probe timeout, and pages that
            // stay unknown do without a second ask in this claim.
            const probed = await Promise.all(open.filter((candidate) => !asked.has(candidate)).map(async (candidate): Promise<[Page, string | undefined]> => {
              asked.add(candidate);
              return [candidate, await identity.targetIdOf(candidate)];
            }));
            const identified = probed.find(([, candidateId]) => candidateId === targetId);
            if (identified) return adopt(identified[0]);
            const known = open.filter((candidate) => candidate.url() === url);
            const fresh = known.filter((candidate) => !before.has(candidate));
            const joined = open.filter((candidate) => !before.has(candidate));
            const page: Page | undefined = fresh[fresh.length - 1] ?? (held ? (known.length === 1 ? known[0] : undefined) : joined.length === 1 ? joined[0] : undefined);
            if (page) return adopt(page);
            if (Date.now() >= deadline) {
              if (held && known.length === 0) throw new Error("The tab is still claimed but no longer at its address; use its page from pages().");
              if (known.length > 1) throw new Error("Two pages share this tab's address; use the one to keep from pages().");
              throw new Error("The tab did not join this task; call tabList() and claim it again.");
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        },
        settleToOriginal: async (selected?: Page) => {
          if (scope === "source") throw new Error("The original tab is already open; reload page to refresh it.");
          const target = selected ?? selectedPage();
          if (!target || !pages().includes(target)) throw new Error("settleToOriginal expects the current page or a Page returned by pages().");
          await hostCommand("PI_BROWSER.settleToOriginal", { url: target.url() });
          return "closed; the original tab shows this address";
        },
        // Names the next pointer or keyboard action for the user: the shell shows the text beside the
        // agent cursor on the page the action lands on (ADR 0038). page.mouse actions take the same text as { label }.
        agentLabel: (text: string) => {
          const label = cursorLabelOf(text);
          if (label === undefined) throw new Error("agentLabel expects a short non-empty description of the next action.");
          pendingLabel = label;
          return label;
        },
      });
      repl = server;
    }
    const visiblePages = repl.context.pages() as Page[];
    if (!visiblePages.includes(repl.context.page as Page)) repl.context.page = visiblePages[0];
    if (!locatorActionsTracked) {
      const anyPage = (repl.context.page as Page | undefined) ?? visiblePages[0];
      if (anyPage) trackLocatorActions(anyPage);
    }
    mark = collector?.begin(repl.context.page as Page | undefined);
    const scriptStartedAt = Date.now();
    trace({ stage: "script", phase: "start", requestId });
    let value: unknown;
    try {
      value = await runInContext(`(async () => {\n${code}\n})()`, repl.context, { filename: "browser_js", importModuleDynamically: vmConstants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
      trace({ stage: "script", phase: "ok", requestId, durationMs: Date.now() - scriptStartedAt });
    } catch (error) {
      trace({ stage: "script", phase: "error", requestId, durationMs: Date.now() - scriptStartedAt });
      throw error;
    }
    if (Buffer.isBuffer(value)) {
      const png = value.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = value[0] === 255 && value[1] === 216 && value[2] === 255;
      if ((!png && !jpeg) || value.length > 2_000_000) throw new Error("Return a PNG/JPEG screenshot up to 2 MB or save it with artifactPath().");
      // The model maps a point seen in the image to CSS pixels with these numbers (image pixels are
      // CSS pixels times devicePixelRatio); without them coordinate clicks land off on Retina screens.
      const size = imageSize(value);
      const currentPage = await pageMetrics();
      result = {
        status: "ok",
        value: {
          screenshot: { width: size.width, height: size.height },
          ...(currentPage ? { currentPage } : {}),
          note: "Image pixels are CSS pixels times devicePixelRatio: click a point seen at image (x, y) with page.mouse.click(x / devicePixelRatio, y / devicePixelRatio).",
        },
        image: { data: value.toString("base64"), mimeType: png ? "image/png" : "image/jpeg" },
      };
    } else if (value === undefined) {
      result = { status: "ok" };
    } else {
      // A buffer nested in the returned value is replaced by its size: serialized as numbers it
      // would fill the receipt and the model's context with data no reader can use.
      const serialized = serializeReceiptValue(value);
      if (serialized === undefined) throw new Error("Return a JSON value, a string, or a screenshot buffer.");
      // Receipts keep JSON structure: objects, arrays, numbers, booleans and null stay JSON values
      // instead of being encoded into a string; oversized results fall back to cut text.
      result = serialized.length > RECEIPT_VALUE_LIMIT
        ? { status: "ok", value: truncateReceiptText(serialized) }
        : { status: "ok", value: JSON.parse(serialized) as ReplValue };
    }
  } catch (error) {
    const message = (error as Error | null)?.message ?? String(error);
    result = { status: "error", message: withBrowserErrorHint(await describeFailedAction(message, failedLocatorActions)), inputEvents: inputCommands };
  } finally {
    // A label no input consumed describes nothing that happened; the next run queues its own.
    pendingLabel = undefined;
    if (sentGestureLabel) {
      sentGestureLabel = false;
      void hostCommand("PI_BROWSER.cursor.clear", {}).catch(() => {});
    }
  }
  let evidence = emptyBrowserEvidence();
  try {
    if (mark && collector) evidence = collector.finish(mark, repl?.context.page as Page | undefined);
  } catch (error) {
    // The script already ran and its result is definitive; losing the evidence must not turn the
    // receipt into a missing result that the host only settles at its deadline.
    console.error(`browser-repl: could not collect page evidence: ${(error as Error | null)?.message ?? String(error)}`);
  }
  if (activeRequestId === requestId) activeRequestId = undefined;
  return { ...result, ...evidence } as ReplResult;
}

port.on("message", (message: RunMessage | { type: "cdp"; message: object }) => {
  if (message.type === "cdp") {
    const reply = message.message as { id?: unknown; result?: unknown; error?: { message: string } } | null;
    const id = reply?.id;
    if (typeof id === "number") {
      const meta = commandMeta.get(id);
      commandMeta.delete(id);
      trace({ stage: "cdp.receive", phase: reply?.error ? "error" : "ok", commandId: id, method: meta?.method, requestId: meta?.requestId });
    }
    const pending = typeof id === "number" ? hostCommands.get(id) : undefined;
    if (pending && typeof id === "number") {
      hostCommands.delete(id);
      if (reply?.error) pending.reject(new Error(reply.error.message));
      else pending.resolve(reply?.result);
      return;
    }
    identity.observeEvent(reply as WireMessage);
    // Shell prompt events (ADR 0036) ride the CDP transport as synthetic events; they feed the
    // receipt collector directly and never reach Playwright.
    const eventMethod = (reply as { method?: unknown } | null)?.method;
    if (eventMethod === HOST_EVENT_METHOD) {
      emitHostEvent(((reply as { params?: unknown } | null)?.params ?? {}) as HostEventParams);
      return;
    }
    transport.onmessage?.(message.message);
  } else {
    void evaluate(message).then(
      (result) => port.postMessage({ type: "result", result }),
      (error: unknown) => {
        // A rejected run must answer the host with an error result; otherwise the host waits for
        // its deadline and reports the script as uncertain even though it never produced a result.
        const text = (error as Error | null)?.message ?? String(error);
        port.postMessage({ type: "result", result: { status: "error", message: withBrowserErrorHint(text), ...emptyBrowserEvidence() } });
      },
    );
  }
});
