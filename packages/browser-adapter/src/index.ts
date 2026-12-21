// Browser access layer. The agent core only sees this module; Playwright stays behind it.

import { chromium, type Browser, type BrowserContext, type CDPSession, type ConnectOverCDPTransport, type FrameLocator, type Locator, type Page, type Request } from "playwright";

// Re-exported so the agent core can type its tools without importing Playwright itself.
export type { ConnectOverCDPTransport, FrameLocator, Locator, Page, Request };
export async function loadBrowserExpect() {
  return (await import("playwright/test")).expect;
}

// Page context extraction (generic DOM -> markdown plus per-site recipes) for inlining into prompts.
export { extractPageContext, siteRecipeFor, SITE_RECIPES, DEFAULT_MAX_CHARS, RECIPE_MAX_LINES } from "./page-context.js";
export type { PageContext, SiteRecipe } from "./page-context.js";

/** A tab as the shell sees it. `targetId` is the CDP target id of the tab's WebContents. */
export interface TabInfo {
  id: string;
  targetId: string;
  url: string;
  title: string;
}

export type ConnectOptions = ({ debuggingPort: number; transport?: never } | { transport: ConnectOverCDPTransport; debuggingPort?: never }) & {
  /** Prevents abandoned temporary CDP directories when a task worker is terminated. */
  artifactsDir?: string;
  /** Source-task diagnostics: phase and elapsed time only, never protocol payloads. */
  onTrace?: (phase: "start" | "ok" | "error", durationMs?: number) => void;
};

export class BrowserAdapter {
  private readonly pagesByTargetId = new Map<string, Page>();
  private readonly focusSessions = new Map<Page, CDPSession>();
  private tabsById = new Map<string, TabInfo>();
  private activeTabId: string | null = null;
  /** In-flight reindex, so concurrent pageFor calls share one pass instead of racing on the index. */
  private reindexing?: Promise<void>;

  private constructor(private readonly browser: Browser) {}

  /** Connects to the shell over CDP and indexes every existing page by target id. */
  static async connect({ debuggingPort, artifactsDir, transport, onTrace }: ConnectOptions): Promise<BrowserAdapter> {
    const startedAt = Date.now();
    const trace = (phase: "start" | "ok" | "error"): void => {
      try {
        onTrace?.(phase, Date.now() - startedAt);
      } catch {
        // Diagnostics never decide whether the browser connection succeeds.
      }
    };
    trace("start");
    // noDefaults: every page of the shell shares the default context, so Playwright's media emulation
    // (prefers-color-scheme: light, reduced motion, forced colors) would otherwise restyle the shell UI
    // and every tab as soon as the agent connects.
    let browser: Browser;
    try {
      browser = transport
        ? await chromium.connectOverCDP(transport, { noDefaults: true, artifactsDir })
        : await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${debuggingPort}`, noDefaults: true, artifactsDir });
    } catch (error) {
      trace("error");
      throw error;
    }
    const adapter = new BrowserAdapter(browser);
    /** These Playwright HTTP clients run in Node, outside the host's per-page request policy. */
    const denyRequest = (context: BrowserContext) => {
      const deny = () => { throw new Error("Use page.evaluate with fetch for task page requests"); };
      for (const method of ["fetch", "get", "head", "post", "put", "patch", "delete", "storageState"]) {
        Object.defineProperty(context.request, method, { value: deny });
      }
    };
    // Task scripts fail fast: a wrong selector must surface in seconds, not after
    // Playwright's 30s default, so the model's probe-correct-retry loop stays cheap. 10s leaves
    // room for slowly rendered dialogs (confirmation popups on heavy pages) that the model waits
    // for without an explicit timeout.
    // Context-level defaults propagate to every page in the context, including new ones;
    // contexts the script opens via browser.newContext() get the same defaults below.
    for (const context of browser.contexts()) {
      context.setDefaultTimeout(10_000);
      context.setDefaultNavigationTimeout(15_000);
    }
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...args: Parameters<typeof newContext>) => {
      const opened = await newContext(...args);
      opened.setDefaultTimeout(10_000);
      opened.setDefaultNavigationTimeout(15_000);
      if (transport) denyRequest(opened);
      return opened;
    };
    if (transport) {
      for (const context of browser.contexts()) denyRequest(context);
    } else {
      for (const context of browser.contexts()) context.on("page", (page) => { void adapter.keepFocusable(page).catch(() => {}); });
      await adapter.reindex();
    }
    trace("ok");
    return adapter;
  }

  /** Replaces the tab registry with the shell's current view of its tabs. */
  setTabs(tabs: readonly TabInfo[], activeTabId: string | null): void {
    this.tabsById = new Map(tabs.map((tab) => [tab.id, tab]));
    this.activeTabId = activeTabId;
  }

  tabs(): TabInfo[] {
    return [...this.tabsById.values()];
  }

  activeTab(): TabInfo | null {
    const id = this.activeTabId ?? [...this.tabsById.keys()][0];
    return (id && this.tabsById.get(id)) || null;
  }

  /** Resolves a shell tab to the Playwright page behind it, re-indexing once if it is unknown. */
  async pageFor(tabId: string): Promise<Page | null> {
    const tab = this.tabsById.get(tabId);
    if (!tab) return null;
    const known = this.pagesByTargetId.get(tab.targetId);
    if (known) return known;
    await this.reindex();
    return this.pagesByTargetId.get(tab.targetId) ?? null;
  }

  /** noDefaults also skips Playwright's focus emulation, which background tabs need for the rAF-driven
   * actionability checks behind click/fill. The override lives on this session for the page's life. */
  private async keepFocusable(page: Page): Promise<void> {
    if (this.focusSessions.has(page)) return;
    const session = await page.context().newCDPSession(page);
    this.focusSessions.set(page, session);
    page.on("close", () => {
      this.focusSessions.delete(page);
      void session.detach().catch(() => {});
    });
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  /** Rebuilds the target id -> Page index from the browser's current pages. Concurrent calls share
   * one pass: overlapping rebuilds would clear the index under each other and hide known pages. */
  reindex(): Promise<void> {
    return (this.reindexing ??= this.reindexNow().finally(() => { this.reindexing = undefined; }));
  }

  private async reindexNow(): Promise<void> {
    const index = new Map<string, Page>();
    for (const context of this.browser.contexts()) {
      for (const page of context.pages()) {
        await this.keepFocusable(page);
        const session = await context.newCDPSession(page);
        try {
          const { targetInfo } = await session.send("Target.getTargetInfo");
          index.set(targetInfo.targetId, page);
        } finally {
          await session.detach().catch(() => {});
        }
      }
    }
    // Swap the rebuilt index in only after the whole pass succeeds: a page that closed mid-pass
    // must not leave the adapter with an empty or half-built index.
    this.pagesByTargetId.clear();
    for (const [targetId, page] of index) this.pagesByTargetId.set(targetId, page);
  }

  /** The REPL thread owns its own CDP connection; these handles never cross a thread boundary. */
  async replHandles(): Promise<{ browser: Browser; context: ReturnType<Page["context"]>; page: Page; pages: () => Page[] }> {
    const tab = this.activeTab();
    const page = tab ? await this.pageFor(tab.id) : null;
    if (!page || page.isClosed() || /^chrome-extension:/i.test(page.url())) throw new Error("No active browser tab is available for this task.");
    const context = page.context();
    const pages = () => {
      const targetIds = new Set(this.tabs().map((tab) => tab.targetId));
      const registeredPages = new Set([...targetIds].map((id) => this.pagesByTargetId.get(id)));
      return context.pages().filter((candidate) => registeredPages.has(candidate) && !/^chrome-extension:/i.test(candidate.url()));
    };
    return { browser: this.browser, context, page, pages };
  }

  /** This connection was already scoped to the task in the Electron host. `page` is undefined until
   * the task has a page: task scope starts with none. */
  scopedReplHandles(): { browser: Browser; context: ReturnType<Page["context"]>; page: Page | undefined; pages: () => Page[] } {
    const context = this.browser.contexts()[0];
    if (!context) throw new Error("No task browser context is available");
    return { browser: this.browser, context, page: context.pages()[0], pages: () => context.pages() };
  }

  /** Drops the connection. The shell keeps running. */
  async close(): Promise<void> {
    await this.browser.close().catch(() => {});
  }
}
