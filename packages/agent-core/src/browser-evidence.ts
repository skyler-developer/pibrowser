import type { Page, Request } from "@pibrowser/browser-adapter";

export type BrowserIssueCode =
  | "NAVIGATION_FAILED"
  | "NAVIGATION_HTTP_ERROR"
  | "NAVIGATION_TIMEOUT"
  | "REQUEST_FAILED"
  | "REQUEST_HTTP_ERROR"
  | "SITE_RATE_LIMITED"
  | "AUTHENTICATION_REQUIRED"
  | "SITE_ACCESS_BLOCKED"
  | "PAGE_SCRIPT_ERROR"
  | "BLOCKING_DIALOG"
  | "RENDERER_CRASH"
  | "BROWSER_ERROR_PAGE"
  | "TARGET_NOT_READY"
  | "WAITING_FOR_USER"
  | "USER_ACTION"
  | "NAVIGATION_BLOCKED"
  | "PRINT_BLOCKED";

export type BrowserPageRole = "scratch" | "result" | "login-handoff" | "user-original";

export interface BrowserIssue {
  code: BrowserIssueCode;
  severity: "error" | "warning" | "info";
  operation?: string;
  origin?: string;
  recoverable: boolean;
  details?: string;
  timestamp: string;
  /** Sanitized URL of the page that owns the evidence; never includes query or fragment. */
  pageUrl?: string;
  /** Sanitized request URL for navigation/network evidence. */
  url?: string;
  method?: string;
  status?: number;
  resourceType?: string;
  retryAfterMs?: number;
  message?: string;
}

export interface BrowserPageRoleEntry {
  pageUrl: string;
  role: BrowserPageRole;
}

/** A page the prompt explicitly referenced, as the reply's citation row shows it (B-018/B-036). The
 * URL is sanitized like all durable browser evidence; the title is redacted like other
 * browser-originated text. */
export interface BrowserSource {
  url: string;
  title: string;
}

export interface BrowserOutcome {
  url: string;
  urlChanged: boolean;
  openedPages: string[];
  closedPages: string[];
  pageRoles: BrowserPageRoleEntry[];
}

export type BrowserCancellationSource = "stop" | "deadline" | "worker_exit" | "transport_closed" | "finish";

export interface BrowserRecovery {
  cancellation?: {
    source: BrowserCancellationSource;
    phase: "queued" | "running";
  };
  pageStillResponsive: boolean | null;
  retainedTabIds: string[];
}

export interface BrowserEvidence {
  issues: BrowserIssue[];
  outcome: BrowserOutcome;
  recovery: BrowserRecovery;
}

export interface BrowserTargetSnapshot {
  targetId: string;
  tabId: string;
  pageUrl: string;
  taskRole: BrowserPageRole;
  pageStillResponsive: boolean;
}

export function emptyBrowserEvidence(): BrowserEvidence {
  return {
    issues: [],
    outcome: { url: "", urlChanged: false, openedPages: [], closedPages: [], pageRoles: [] },
    recovery: { pageStillResponsive: null, retainedTabIds: [] },
  };
}

/** Removes credentials, query and fragment before a URL becomes durable browser evidence. */
export function safeBrowserUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "file:") return value === "about:blank" ? value : "";
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

/** Applies the same URL redaction to free-form browser and Playwright error messages. */
export function safeBrowserText(value: string): string {
  return value.replace(/https?:\/\/[^\s<>"'`]+/gi, (candidate) => safeBrowserUrl(candidate) || "[redacted URL]").slice(0, MAX_MESSAGE);
}

interface CallMark {
  sequence: number;
  url: string;
}

type EvidenceEvent =
  | { sequence: number; kind: "issue"; issue: BrowserIssue }
  | { sequence: number; kind: "open"; page: Page }
  | { sequence: number; kind: "close"; page: Page; url: string };

type EvidenceEventInput =
  | { kind: "issue"; issue: BrowserIssue }
  | { kind: "open"; page: Page }
  | { kind: "close"; page: Page; url: string };

type BrowserIssueInput = Omit<BrowserIssue, "severity" | "recoverable" | "timestamp" | "operation" | "origin" | "details"> & {
  operation?: string;
};

const MAX_EVENTS = 4000;
const MAX_MESSAGE = 500;
const wrappedNavigations = new WeakSet<Page>();

/** Emitted by the task-page print hook (ADR 0036): window.print is a no-op there, so the call
 * shows up as an issue instead of freezing the renderer behind a native print panel. */
export const PRINT_BLOCKED_MARKER = "__PI_BROWSER_PRINT_BLOCKED__";

/** Persistent page listeners with per-call sequence marks. Events between calls remain available to
 * the next receipt, while an immutable completed receipt is never rewritten. */
export class BrowserReceiptCollector {
  private sequence = 0;
  private deliveredSequence = 0;
  private events: EvidenceEvent[] = [];
  private readonly roles = new Map<Page, BrowserPageRole>();
  private readonly lastUrls = new Map<Page, string>();
  private readonly crashed = new Set<Page>();
  private readonly tracked = new WeakSet<Page>();
  private readonly assigned = new WeakSet<Page>();
  /** Claimed user tabs (ADR 0021): lending and handing them back closes their page object without
   * closing the tab, so receipts never report the user's tab as opened or closed. */
  private readonly claimed = new WeakSet<Page>();
  /** Claimed tabs the model itself closed. A claim makes the tab the task's to close (ADR 0021,
   * revised 2026-12-30), so that page's close event is a real close and belongs in the receipt,
   * while a claim the user took back still closes only the page object. */
  private readonly closedByModel = new WeakSet<Page>();
  /** Requests whose HTTP error is already an issue; their later body abort is not a second problem. */
  private readonly reportedHttp = new WeakSet<Request>();

  private readonly context: ReturnType<Page["context"]>;
  private readonly defaultRole: BrowserPageRole;

  constructor(context: ReturnType<Page["context"]>, defaultRole: BrowserPageRole) {
    this.context = context;
    this.defaultRole = defaultRole;
    for (const page of context.pages()) this.track(page);
    context.on("page", (page) => {
      this.track(page);
      this.push({ kind: "open", page });
    });
  }

  begin(page: Page | undefined): CallMark {
    return { sequence: this.deliveredSequence, url: page ? safeBrowserUrl(page.url()) : "" };
  }

  finish(mark: CallMark, selected: Page | undefined): BrowserEvidence {
    const events = this.events.filter((event) => event.sequence > mark.sequence);
    this.deliveredSequence = this.sequence;
    const issues = dedupeIssues(events.flatMap((event) => event.kind === "issue" ? [event.issue] : []));
    const openedPages = unique(events.flatMap((event) => event.kind === "open" && !this.claimed.has(event.page) ? [this.pageUrl(event.page)] : []));
    const closedPages = unique(events.flatMap((event) => event.kind === "close" && (!this.claimed.has(event.page) || this.closedByModel.has(event.page)) ? [event.url] : []));
    const url = selected && !selected.isClosed() ? safeBrowserUrl(selected.url()) : "";
    const pages = this.context.pages().filter((page) => !page.isClosed());
    return {
      issues,
      outcome: {
        url,
        urlChanged: url !== mark.url,
        openedPages,
        closedPages,
        pageRoles: pages.map((page) => ({ pageUrl: this.pageUrl(page), role: this.roles.get(page) ?? this.defaultRole })).filter((entry) => entry.pageUrl !== ""),
      },
      recovery: {
        pageStillResponsive: pages.length ? pages.some((page) => !this.crashed.has(page)) : null,
        retainedTabIds: [],
      },
    };
  }

  report(code: Extract<BrowserIssueCode, "AUTHENTICATION_REQUIRED" | "SITE_ACCESS_BLOCKED" | "BROWSER_ERROR_PAGE" | "TARGET_NOT_READY">, page: Page | undefined): void {
    if (page && code === "AUTHENTICATION_REQUIRED" && !this.claimed.has(page)) this.roles.set(page, "login-handoff");
    this.issue({ code, operation: "content check", ...(page ? { pageUrl: this.pageUrl(page) } : {}) });
  }

  /** A shell prompt the model cannot see (ADR 0036): an HTTP-auth form or permission dialog the
   * user's answer is holding up, or an external-protocol navigation the shell silently blocked.
   * The event arrives between calls and lands in the next receipt; the returned issue is also
   * streamed to the REPL host so running and deadline receipts carry it too. */
  reportHostEvent(input: { kind: "http-auth" | "permission" | "external-protocol"; state: "pending" | "resolved" | "blocked"; origin?: string; detail?: string }): BrowserIssue {
    if (input.kind === "external-protocol") {
      const target = input.detail ? safeBrowserUrl(input.detail) || safeBrowserText(input.detail) : undefined;
      return this.issue({ code: "NAVIGATION_BLOCKED", operation: "navigation", pageUrl: input.origin, message: `The shell blocked an external-protocol navigation${target ? ` to ${target}` : ""}: it would open outside the browser and the task cannot follow it.` });
    }
    // A permission event names the permission while it waits and the outcome once it ends; the shell's
    // outcome values for "no answer" must not read as the user's choice.
    const permissionDecisions: Record<string, string> = { "allow-once": "allowed this time", "allow-always": "allowed", deny: "blocked" };
    const permissionReasons: Record<string, string> = { ignored: "it expired without an answer", superseded: "it was replaced by a newer request", navigated: "the page navigated away", "page closed": "the tab was closed" };
    const answered = input.kind === "permission" ? input.detail !== undefined && input.detail in permissionDecisions : input.detail === "submitted" || input.detail === "cancelled";
    const label = input.kind === "http-auth" ? "HTTP authentication prompt" : input.state === "pending" ? `permission prompt (${input.detail ?? "unknown"})` : "permission prompt";
    if (input.state === "pending") {
      return this.issue({ code: "WAITING_FOR_USER", operation: "user prompt", pageUrl: input.origin, message: `The shell is asking the user to answer its ${label}. The action is waiting on the user's answer; report this to the user instead of retrying.` });
    }
    if (answered) {
      const answer = input.kind === "permission" ? permissionDecisions[input.detail ?? ""] : input.detail;
      return this.issue({ code: "USER_ACTION", operation: "user prompt", pageUrl: input.origin, message: `The user answered the shell's ${label}: ${answer ?? "responded"}.` });
    }
    const reason = input.kind === "permission" ? permissionReasons[input.detail ?? ""] : undefined;
    return this.issue({ code: "USER_ACTION", operation: "user prompt", pageUrl: input.origin, message: `The shell closed its ${label} without a user answer: ${reason ?? input.detail ?? "dismissed"}.` });
  }

  setRole(role: "scratch" | "result", page: Page): void {
    this.roles.set(page, role);
  }

  /** A claimed user tab is never a task page: its receipts keep the user's role, and a later
   * report cannot overwrite it (ADR 0021). */
  markClaimed(page: Page): void {
    this.roles.set(page, "user-original");
    this.claimed.add(page);
  }

  /** The model asked for this claimed tab to be closed, so its close is a closed page in the
   * receipt rather than the silent hand-back a claim ends with. */
  markClosing(page: Page): void {
    this.closedByModel.add(page);
  }

  /** Gives each page its starting role once: result for a page an earlier turn of this conversation
   * kept, otherwise the default. A later call never overwrites a role the model set. The caller
   * supplies how a page's address is read, because only it knows how the shell wrote the addresses. */
  restoreResults(urls: readonly string[], address: (page: Page) => string): void {
    for (const page of this.context.pages()) {
      if (this.assigned.has(page)) continue;
      this.assigned.add(page);
      if (urls.includes(address(page))) this.roles.set(page, "result");
    }
  }

  roleOf(page: Page): BrowserPageRole {
    return this.roles.get(page) ?? this.defaultRole;
  }

  private pageUrl(page: Page): string {
    if (!page.isClosed()) {
      const url = safeBrowserUrl(page.url());
      if (url) this.lastUrls.set(page, url);
    }
    // A freshly window.open()-ed target reports an empty address until the CDP attach completes;
    // an empty string would be filtered out of openedPages/pageRoles, so the agent's own receipt
    // would never mention the popup it just opened (c29 attribution, 2026-12-13).
    return this.lastUrls.get(page) ?? "about:blank";
  }

  private push(event: EvidenceEventInput): void {
    this.events.push({ ...event, sequence: ++this.sequence } as EvidenceEvent);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  private issue(input: BrowserIssueInput): BrowserIssue {
    const aborted = (input.code === "REQUEST_FAILED" || input.code === "NAVIGATION_FAILED") && /^net::ERR_ABORTED\b/.test(input.message ?? "");
    const navigation = input.code.startsWith("NAVIGATION_");
    // A page's own background GET that answers 4xx (a prefetch of something that is not there) is
    // not a failed action; a lost session (401/403), a server fault, or a failed state-changing
    // request still is. A request the page itself aborted is only noise when nothing was being
    // written: a navigation or a non-GET request that stops mid-flight stays visible as a warning.
    const backgroundRead = input.code === "REQUEST_HTTP_ERROR" && input.status !== undefined && input.status < 500
      && input.status !== 401 && input.status !== 403 && (input.method ?? "GET") === "GET";
    const backgroundAbort = aborted && !navigation && (input.method ?? "GET") === "GET";
    const warning = ["SITE_RATE_LIMITED", "AUTHENTICATION_REQUIRED", "SITE_ACCESS_BLOCKED", "BLOCKING_DIALOG", "BROWSER_ERROR_PAGE", "TARGET_NOT_READY", "WAITING_FOR_USER", "NAVIGATION_BLOCKED"].includes(input.code)
      || (input.code === "NAVIGATION_HTTP_ERROR" && input.status !== undefined && input.status < 500)
      || backgroundRead
      || aborted;
    const info = input.code === "USER_ACTION" || input.code === "PRINT_BLOCKED" || backgroundAbort;
    const recoverable = !["PAGE_SCRIPT_ERROR", "RENDERER_CRASH"].includes(input.code);
    const operation = input.operation ?? (input.code.startsWith("NAVIGATION_") || input.code === "AUTHENTICATION_REQUIRED" || input.code === "SITE_ACCESS_BLOCKED"
      ? "navigation"
      : input.code === "PAGE_SCRIPT_ERROR" ? "page script"
      : input.code === "BLOCKING_DIALOG" ? "dialog"
      : input.code === "RENDERER_CRASH" ? "renderer"
      : `${input.method ?? "GET"} ${input.resourceType ?? "request"}`);
    const source = input.url ?? input.pageUrl;
    let origin: string | undefined;
    if (source) {
      const parsed = URL.parse(source);
      if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) origin = parsed.origin;
    }
    const { message, ...fields } = input;
    const issue: BrowserIssue = {
      ...fields,
      severity: info ? "info" : warning ? "warning" : "error",
      operation,
      ...(origin ? { origin } : {}),
      recoverable,
      ...(message ? { details: safeBrowserText(message) } : {}),
      timestamp: new Date().toISOString(),
    };
    this.push({ kind: "issue", issue });
    return issue;
  }

  private track(page: Page): void {
    if (this.tracked.has(page)) return;
    this.tracked.add(page);
    this.roles.set(page, this.defaultRole);
    this.pageUrl(page);
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) this.pageUrl(page);
    });
    page.on("close", () => this.push({ kind: "close", page, url: this.pageUrl(page) }));
    page.on("crash", () => {
      this.crashed.add(page);
      this.issue({ code: "RENDERER_CRASH", pageUrl: this.pageUrl(page) });
    });
    page.on("pageerror", (error) => {
      this.issue({ code: "PAGE_SCRIPT_ERROR", pageUrl: this.pageUrl(page), message: safeBrowserText(error.message) });
    });
    page.on("dialog", (dialog) => {
      this.issue({ code: "BLOCKING_DIALOG", pageUrl: this.pageUrl(page), message: safeBrowserText(`${dialog.type()}: ${dialog.message()}`) });
      void dialog.dismiss().catch(() => {});
    });
    page.on("console", (message) => {
      if (message.text() === PRINT_BLOCKED_MARKER) {
        this.issue({ code: "PRINT_BLOCKED", operation: "print", pageUrl: this.pageUrl(page), message: "window.print() is unavailable on task pages; deliver reports as self-contained HTML instead." });
      }
    });
    page.on("requestfailed", (request) => {
      const type = request.resourceType();
      const method = request.method();
      const navigation = this.isMainDocument(page, request);
      const api = type === "fetch" || type === "xhr";
      if (!navigation && !api) return;
      const failure = request.failure()?.errorText ?? "Request failed";
      // The same request can answer 4xx/5xx and then abort its body (GitHub's fragment prefetch
      // does); its HTTP error is already reported, so the abort is not a second issue.
      if (failure === "net::ERR_ABORTED" && this.reportedHttp.has(request)) return;
      this.issue({
        code: navigation ? "NAVIGATION_FAILED" : "REQUEST_FAILED",
        pageUrl: this.pageUrl(page),
        url: safeBrowserUrl(request.url()),
        method,
        resourceType: type,
        message: safeBrowserText(failure),
      });
    });
    page.on("response", (response) => {
      const request = response.request();
      const type = request.resourceType();
      const navigation = this.isMainDocument(page, request);
      const api = type === "fetch" || type === "xhr";
      if (!navigation && !api) return;
      const status = response.status();
      if (status < 400) return;
      const method = request.method();
      const retryAfterMs = status === 429 || status === 503 ? retryAfter(response.headers()["retry-after"]) : undefined;
      let code: BrowserIssueCode;
      if (status === 429 || (status === 503 && retryAfterMs !== undefined)) code = "SITE_RATE_LIMITED";
      else if (navigation && status === 401) code = "AUTHENTICATION_REQUIRED";
      else if (navigation && status === 403) code = "SITE_ACCESS_BLOCKED";
      else if (navigation) code = "NAVIGATION_HTTP_ERROR";
      else {
        code = "REQUEST_HTTP_ERROR";
        this.reportedHttp.add(request);
      }
      this.issue({
        code,
        pageUrl: this.pageUrl(page),
        url: safeBrowserUrl(response.url()),
        method,
        status,
        resourceType: type,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      });
    });
    this.wrapNavigationTimeout(page);
  }

  private isMainDocument(page: Page, request: Request): boolean {
    try {
      return request.resourceType() === "document" && request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      return false;
    }
  }

  private wrapNavigationTimeout(page: Page): void {
    if (wrappedNavigations.has(page)) return;
    wrappedNavigations.add(page);
    this.wrapNavigation(page, "goto", page.goto.bind(page));
    this.wrapNavigation(page, "reload", page.reload.bind(page));
    this.wrapNavigation(page, "goBack", page.goBack.bind(page));
    this.wrapNavigation(page, "goForward", page.goForward.bind(page));
    this.wrapNavigation(page, "waitForNavigation", page.waitForNavigation.bind(page));
    this.wrapNavigation(page, "waitForURL", page.waitForURL.bind(page));
  }

  private wrapNavigation<Args extends unknown[], Result>(
    page: Page,
    operation: "goto" | "reload" | "goBack" | "goForward" | "waitForNavigation" | "waitForURL",
    original: (...args: Args) => Promise<Result>,
  ): void {
    Object.defineProperty(page, operation, {
      configurable: true,
      value: async (...args: Args): Promise<Result> => {
        try {
          return await original(...args);
        } catch (error) {
          if (error instanceof Error && error.name === "TimeoutError") {
            const target = (operation === "goto" || operation === "waitForURL") && typeof args[0] === "string" ? args[0] : page.url();
            this.issue({ code: "NAVIGATION_TIMEOUT", operation, pageUrl: this.pageUrl(page), url: safeBrowserUrl(target), method: "GET", resourceType: "document", message: safeBrowserText(error.message) });
          }
          throw error;
        }
      },
    });
  }
}

function retryAfter(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text) * 1000, 2_147_483_647);
  const at = Date.parse(text);
  if (!Number.isFinite(at)) return undefined;
  return Math.max(0, Math.min(at - Date.now(), 2_147_483_647));
}

function dedupeIssues(issues: BrowserIssue[]): BrowserIssue[] {
  const unique: BrowserIssue[] = [];
  for (const issue of issues) {
    if (!unique.some((other) => sameIssue(other, issue))) unique.push(issue);
    if (unique.length === 100) break;
  }
  return unique;
}

function sameIssue(left: BrowserIssue, right: BrowserIssue): boolean {
  return left.code === right.code
    && left.pageUrl === right.pageUrl
    && left.url === right.url
    && left.method === right.method
    && left.status === right.status
    && left.resourceType === right.resourceType
    && left.details === right.details;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].slice(0, 100);
}

/** Pages behind tabs the model claimed; they stay the user's and never take a task page's role. */
const claimedPages = new WeakSet<Page>();

/** Whether a page is the tab behind a claim the model already holds. */
export function isClaimedPage(page: Page): boolean {
  return claimedPages.has(page);
}

/** Marks a page as the tab behind a claim. Closing a claimed tab closes it for real (ADR 0021,
 * revised 2026-12-30), so a close the model asks for is recorded as a closed page; a claim the user
 * takes back ends the page object without closing the tab and stays out of the receipt. */
export function markClaimedPage(page: Page, receipts: BrowserReceiptCollector): void {
  if (claimedPages.has(page)) return;
  claimedPages.add(page);
  receipts.markClaimed(page);
  const close = page.close.bind(page);
  page.close = (async (options?: Parameters<Page["close"]>[0]) => {
    // A page object that already ended closes nothing: the model closed it before (already
    // recorded) or the user took the claim back and the tab stays open — Playwright resolves
    // close() without an error on an ended page, so the guard has to come before the call.
    if (page.isClosed()) return;
    // Recorded only once the close went through. A claim taken back while the close is in
    // flight still resolves without an error (Playwright swallows the target-closed error) and
    // is recorded — a narrow accepted race; the receipt may then name a tab the user navigated
    // away.
    await close(options);
    receipts.markClosing(page);
  }) as Page["close"];
}
