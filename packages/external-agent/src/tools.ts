// The browser tool surface an external agent gets (ADR 0040 decision 11). One declaration set, three
// transports; the host filters it by mode before an adapter sees it.

import type { ToolDeclaration } from "./contract.js";

export const BROWSER_TOOLS = {
  tabs: "browser_tabs",
  readPage: "browser_read_page",
  run: "browser_run",
  claim: "browser_claim",
  receipt: "browser_receipt",
  finish: "browser_finish",
} as const;

export type BrowserToolName = (typeof BROWSER_TOOLS)[keyof typeof BROWSER_TOOLS];

export type BrowserToolMode = "chat" | "local";

const TABS: ToolDeclaration = {
  name: BROWSER_TOOLS.tabs,
  description: "List the browser tabs of this window with their id, address, title and whether the task may claim them. Opens no page and runs no script.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  readOnly: true,
};

const READ_PAGE: ToolDeclaration = {
  name: BROWSER_TOOLS.readPage,
  description: "Read one tab as text without opening a page or running a script. Omit tabId for the active tab. Use this for questions about a page; use browser_run only when the page must be operated.",
  inputSchema: {
    type: "object",
    properties: { tabId: { type: "string", description: "Tab id from browser_tabs; defaults to the active tab." } },
    additionalProperties: false,
  },
  readOnly: true,
};

const RUN: ToolDeclaration = {
  name: BROWSER_TOOLS.run,
  description: "Run Playwright JavaScript in this task's scoped browser REPL. The code is an async function body using await and return. Injected: browser, context, page, pages(), usePage(page), claimTab(tabId), tabList() (returns { tabs: [{ url, title, role, original, tabId?, claimable?, reason? }] }; tabs outside this task carry tabId and whether claimTab may lend them), artifactPath(name), writeArtifact(name, data), fetchPage(url, options), agentLabel(text), assert, expect, reportIssue(code), setPageRole(role), settleToOriginal(page). A claimed tab is the task's while the claim holds: page.close() on it closes the tab, so close one only when the user asked for that tab to be closed. Declare effect=mutate for anything that may change state outside the page; mutate runs need a requestId so a retry never runs twice.",
  inputSchema: {
    type: "object",
    properties: {
      code: { type: "string", description: "Async function body with await and return." },
      effect: { type: "string", enum: ["read", "mutate"], description: "read for observation and ordinary browsing; mutate when the script may change external state." },
      requestId: { type: "string", description: "Required for mutate. Reusing an id with the same script returns the stored receipt without running it again." },
      scope: { type: "string", enum: ["task", "source"], description: "task (default) uses this task's own pages; source acts on the tab the user sent the request from." },
      waitMs: { type: "number", description: "How long this call waits for a receipt (0-200000, default 20000). A timeout returns queued or running; execution continues." },
      deadlineMs: { type: "number", description: "Execution deadline (1-600000, default 120000), independent of waitMs." },
    },
    required: ["code", "effect"],
    additionalProperties: false,
  },
  readOnly: false,
};

const CLAIM: ToolDeclaration = {
  name: BROWSER_TOOLS.claim,
  description: "Claim user tabs for this task so the task may read and operate them. A tab belongs to one task at a time; the user navigating a claimed tab returns it. A claimed tab is the task's to close: page.close() closes it, so close one only when the user asked for that tab to be closed.",
  inputSchema: {
    type: "object",
    properties: { tabIds: { type: "array", items: { type: "string" }, description: "Tab ids from browser_tabs." } },
    required: ["tabIds"],
    additionalProperties: false,
  },
  readOnly: false,
};

const RECEIPT: ToolDeclaration = {
  name: BROWSER_TOOLS.receipt,
  description: "Wait for the receipt of an earlier browser_run by its requestId without running code again.",
  inputSchema: {
    type: "object",
    properties: {
      requestId: { type: "string" },
      waitMs: { type: "number", description: "How long to wait (0-200000, default 20000)." },
    },
    required: ["requestId"],
    additionalProperties: false,
  },
  readOnly: true,
};

const FINISH: ToolDeclaration = {
  name: BROWSER_TOOLS.finish,
  description: "Release this task's browser access. Tabs and receipts stay with the user.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  readOnly: false,
};

const ALL: readonly ToolDeclaration[] = [TABS, READ_PAGE, RUN, CLAIM, RECEIPT, FINISH];

/** Chat gets the read-only pair; local mode gets the full surface. */
export function browserToolDeclarations(mode: BrowserToolMode): ToolDeclaration[] {
  return mode === "chat" ? ALL.filter((tool) => tool.readOnly && tool.name !== BROWSER_TOOLS.receipt) : [...ALL];
}

export function isBrowserToolName(name: string): name is BrowserToolName {
  return (Object.values(BROWSER_TOOLS) as string[]).includes(name);
}
