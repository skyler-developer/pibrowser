// The chat-mode browser tool as a pi extension: one tool whose `action` enum is the whitelist
// itself (ADR 0024, superseding ADR 0005's atomic page_* tools). The model cannot express a write
// operation because no action exists for it: reading, navigating and following links only.
// Everything goes through the BrowserAdapter; this module never imports Playwright.

import { DEFAULT_MAX_CHARS, extractPageContext, type BrowserAdapter, type FrameLocator, type Locator, type Page } from "@pibrowser/browser-adapter";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { isBlockedHost } from "./site-blocklist.js";

export interface BrowserToolsHost {
  /** The adapter that owns the CDP connection to the shell. */
  adapter: BrowserAdapter;
  /** Re-reads the tab registry from the shell (tab list plus which tab is active); the optional
   * signal lets a stopped prompt end the wait. */
  refreshTabs(signal?: AbortSignal): Promise<void>;
  /** User-declared off-limits domains; read on every call so settings changes apply immediately. */
  blockedSites(): readonly string[];
}

/** pi's built-in computer tools, enabled only in local mode. */
export const COMPUTER_TOOL_NAMES = ["bash", "powershell", "read", "write", "edit"] as const;

/** The single browser tool of chat mode (ADR 0024). */
export const CHAT_BROWSER_TOOL = "browser";

/** The read-and-browse action set: the whitelist that defines what chat mode can do. */
const ACTIONS = ["list_tabs", "goto", "click_link", "scroll", "scroll_into_view", "inner_text", "read", "markdown", "wait_for", "screenshot"] as const;
type Action = (typeof ACTIONS)[number];

const TAB_PARAM = { type: "string", description: "Tab id from list_tabs. Defaults to the active tab." };
// Nested iframes: one selector per level, outermost first.
const FRAME_PARAM = {
  type: "array",
  items: { type: "string" },
  description: "CSS selectors of nested iframes to act inside, outermost first, e.g. ['#outer', '#inner']. Omit for the top document.",
};

// The ceiling for one read: it bounds what a single call may return to the model and, through the
// maxChars the adapter receives, how much text a page read pulls out of the browser.
const MAX_READ_CHARS = 200_000;
// read's own default; markdown keeps the adapter's default (DEFAULT_MAX_CHARS).
const READ_DEFAULT_CHARS = 8_000;

function schema(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required };
}

interface Target {
  page: Page;
  /** Top document (the page) or a chain of iframes. Both offer `locator()`. */
  scope: Page | FrameLocator;
}

interface ToolInput {
  tab?: string;
  frame?: string[];
}

interface ChatBrowserInput extends ToolInput {
  action: Action;
  url?: string;
  selector?: string;
  maxChars?: number;
  x?: number;
  y?: number;
  left?: number;
  top?: number;
  state?: "visible" | "hidden" | "attached" | "detached";
}

/** Resolves the target page and scope. `needsFocus` grants a background tab focus emulation for
 * the actions whose Playwright actionability checks wait on rAF; reads never need it, and a read
 * must leave the page reporting its real focus. */
async function resolveTarget(host: BrowserToolsHost, input: ToolInput, signal: AbortSignal | undefined, needsFocus = false): Promise<Target> {
  const tabId = input.tab ?? host.adapter.activeTab()?.id;
  if (!tabId) throw new Error("no tab available; call list_tabs");
  const page = needsFocus ? await host.adapter.pageForAction(tabId) : await host.adapter.pageFor(tabId);
  if (!page) throw new Error(`tab ${tabId} is not reachable`);
  // Resolving has no signal of its own (it may reindex the browser); do not act on a stopped prompt.
  throwIfAborted(signal);
  assertAllowedUrl(host, page.url());
  let scope: Page | FrameLocator = page;
  for (const selector of input.frame ?? []) {
    scope = scope.frameLocator(selector);
    // A frame is a document of its own: the isolation and blocklist rules apply to it, not only
    // to the page around it.
    const href = await scope.locator(":root").evaluate((element) => element.ownerDocument.location?.href ?? "", undefined, { signal });
    assertAllowedUrl(host, href);
  }
  return { page, scope };
}

const locator = (target: Target, selector: string): Locator => target.scope.locator(selector);

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });

function requireSelector(input: ChatBrowserInput, action: Action): string {
  if (!input.selector) throw new Error(`action ${action} requires a selector`);
  return input.selector;
}

/** A stopped prompt must not start or continue an action: reject instead of running on. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}

/** Resolves maxChars for a truncatable read: undefined keeps the action's default, a non-finite or
 * negative value is an input error the model can correct on retry, and larger values are clamped
 * to MAX_READ_CHARS. */
function readLimit(input: ChatBrowserInput, fallback: number): number {
  const maxChars = input.maxChars;
  if (maxChars === undefined) return fallback;
  if (!Number.isFinite(maxChars) || maxChars < 0) throw new Error("maxChars expects a non-negative number");
  return Math.min(maxChars, MAX_READ_CHARS);
}

/** Registers the chat-mode browser tool: one entry point, action-selected, read-and-browse only. */
export function createChatBrowserTool(host: BrowserToolsHost): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: CHAT_BROWSER_TOOL,
      label: "Browser",
      description: "The single read-and-browse browser tool of chat mode: pass `action` to pick the operation — list_tabs (the shell's tabs with ids, urls and titles; call it first), goto (navigate the tab), click_link (follow an anchor selected by CSS), scroll and scroll_into_view, inner_text (one element's visible text), read (the page's visible text), markdown (the page as markdown), wait_for (wait for an element's state), screenshot (PNG of the tab's viewport). Reading and navigation only: it cannot fill, press keys, click non-links or run page scripts; a link that opens a new tab is checked and reported instead of silently opening one; if a request needs more, tell the user to switch to local mode.",
      parameters: schema(
        {
          action: { type: "string", enum: [...ACTIONS], description: "The operation to run; the set of actions is everything chat mode may do." },
          tab: TAB_PARAM,
          frame: FRAME_PARAM,
          url: { type: "string", description: "For goto: the absolute URL to navigate to." },
          selector: { type: "string", description: "For selector-based actions: CSS selector of the target element." },
          x: { type: "number", description: "For scroll: horizontal delta in pixels." },
          y: { type: "number", description: "For scroll: vertical delta in pixels." },
          left: { type: "number", description: "For scroll: absolute scrollLeft; overrides x." },
          top: { type: "number", description: "For scroll: absolute scrollTop; overrides y." },
          maxChars: { type: "number", description: "For read (default 8000) and markdown (default 20000): truncate the returned text. Values above 200000 are capped at 200000." },
          state: { type: "string", enum: ["visible", "hidden", "attached", "detached"], description: "For wait_for: the element state to wait for. Defaults to visible." },
        },
        ["action"],
      ),
      async execute(_id, input: ChatBrowserInput, signal?: AbortSignal) {
        if (!input.action) throw new Error("browser requires an action");
        throwIfAborted(signal);
        switch (input.action) {
          case "list_tabs": {
            await host.refreshTabs(signal);
            const tabs = host.adapter.tabs();
            const active = host.adapter.activeTab()?.id;
            const output = tabs.map((t) => ({ ...t, active: t.id === active }));
            return text(JSON.stringify(output));
          }
          case "goto": {
            if (!input.url) throw new Error("action goto requires url");
            assertAllowedUrl(host, input.url);
            assertNavigableUrl(input.url);
            const { page } = await resolveTarget(host, input, signal);
            await page.goto(input.url, { waitUntil: "load", signal });
            const url = page.url();
            assertAllowedUrl(host, url);
            assertNavigableUrl(url);
            return text(`navigated to ${url}`);
          }
          case "click_link": {
            const selector = requireSelector(input, "click_link");
            const target = await resolveTarget(host, input, signal, true);
            const link = locator(target, selector).first();
            const anchor = await link.evaluate((element) => {
              const a = element.closest<HTMLAnchorElement>("a[href]");
              if (!a) return null;
              const baseTarget = document.querySelector("base[target]")?.getAttribute("target") ?? "";
              return { href: a.href, target: a.getAttribute("target") ?? baseTarget };
            }, undefined, { signal });
            if (!anchor) throw new Error(`${selector} is not inside a link; click_link only follows anchors`);
            assertAllowedUrl(host, anchor.href);
            assertNavigableUrl(anchor.href);
            // A link can open a new document (target=_blank, a named target, or a window.open in its
            // handler). The popup is navigation this tool caused, so the blocklist and scheme rules
            // apply to it too; a violating popup is closed again instead of left loaded.
            const opensNewDocument = anchor.target !== "" && !/^_(self|parent|top)$/i.test(anchor.target);
            const popupPromise = target.page.waitForEvent("popup", { timeout: opensNewDocument ? 5_000 : 400, signal }).catch(() => null);
            await link.click({ signal });
            const url = target.page.url();
            assertAllowedUrl(host, url);
            assertNavigableUrl(url);
            const popup = await popupPromise;
            if (popup) {
              let popupUrl = popup.url();
              if (popupUrl === "about:blank") {
                popupUrl = await popup.waitForLoadState("domcontentloaded", { timeout: 5_000, signal }).then(() => popup.url()).catch(() => popup.url());
              }
              try {
                assertAllowedUrl(host, popupUrl);
                assertNavigableUrl(popupUrl);
              } catch (error) {
                await popup.close().catch(() => {});
                throw error;
              }
              return text(`followed link ${anchor.href}; it opened a new tab at ${popupUrl} — call list_tabs and pass that tab id to read it`);
            }
            return text(`followed link ${anchor.href}`);
          }
          case "scroll": {
            const target = await resolveTarget(host, input, signal);
            const args = { x: input.x ?? 0, y: input.y ?? 0, left: input.left ?? null, top: input.top ?? null };
            const position = await target.scope.locator("body").evaluate((_, p: { selector?: string; args: typeof args }) => {
              const root = document.scrollingElement ?? document.body;
              const el = p.selector ? document.querySelector(p.selector) : root;
              if (!el) throw new Error(`no element matches ${p.selector}`);
              const isWindow = el === root || el === document.body;
              if (p.args.left !== null || p.args.top !== null) {
                if (isWindow) window.scrollTo(p.args.left ?? window.scrollX, p.args.top ?? window.scrollY);
                else el.scrollTo(p.args.left ?? el.scrollLeft, p.args.top ?? el.scrollTop);
              } else if (isWindow) window.scrollBy(p.args.x, p.args.y);
              else el.scrollBy(p.args.x, p.args.y);
              return { left: isWindow ? window.scrollX : el.scrollLeft, top: isWindow ? window.scrollY : el.scrollTop };
            }, { selector: input.selector, args }, { signal });
            return text(`scrolled to left=${Math.round(position.left)} top=${Math.round(position.top)}`);
          }
          case "scroll_into_view": {
            const selector = requireSelector(input, "scroll_into_view");
            const target = await resolveTarget(host, input, signal, true);
            await locator(target, selector).first().scrollIntoViewIfNeeded({ signal });
            return text(`scrolled ${selector} into view`);
          }
          case "inner_text": {
            const selector = requireSelector(input, "inner_text");
            const target = await resolveTarget(host, input, signal);
            return text(await locator(target, selector).first().innerText({ signal }));
          }
          case "read": {
            // Validate before touching the page: an unusable maxChars must not read anything.
            const limit = readLimit(input, READ_DEFAULT_CHARS);
            const target = await resolveTarget(host, input, signal);
            const body = (await locator(target, input.selector ?? "body").first().innerText({ signal })).trim();
            return text(body.length > limit ? `${body.slice(0, limit)}\n… [truncated, ${body.length - limit} more chars]` : body);
          }
          case "markdown": {
            // Same pre-validation as read, before any page access.
            const limit = readLimit(input, DEFAULT_MAX_CHARS);
            const { page } = await resolveTarget(host, input, signal);
            // extractPageContext takes no signal (page.title/page.evaluate have none); do not start
            // a page read on a stopped prompt.
            throwIfAborted(signal);
            const context = await extractPageContext(page, { maxChars: limit });
            return text(`${context.title}\n${context.url}\n\n${context.markdown}`);
          }
          case "wait_for": {
            const selector = requireSelector(input, "wait_for");
            const target = await resolveTarget(host, input, signal, true);
            await locator(target, selector).first().waitFor({ state: input.state ?? "visible", signal });
            return text(`${selector} is ${input.state ?? "visible"}`);
          }
          case "screenshot": {
            const { page } = await resolveTarget(host, input, signal);
            const png = await page.screenshot({ type: "png", signal });
            return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }], details: {} };
          }
          default:
            throw new Error(`unknown action ${String((input as { action?: string }).action)}`);
        }
      },
    });
  };
}

const EXTENSION_ISOLATION_ERROR = "Chrome extension pages are isolated from Agent tools";

// Every target and every URL the tool is about to reach or has just reached: extension documents
// stay isolated, and a site the user put on the blocklist is refused wherever it appears.
function assertAllowedUrl(host: BrowserToolsHost, url: string): void {
  const parsed = URL.parse(url);
  if (parsed?.protocol === "chrome-extension:") throw new Error(EXTENSION_ISOLATION_ERROR);
  if (parsed?.hostname && isBlockedHost(parsed.hostname, host.blockedSites())) {
    throw new Error(`${parsed.hostname} is on the user's list of sites the agent may not access. Tell the user and stop.`);
  }
}

// Where a chat-mode action may navigate: web pages and the shell's blank new-tab document. A
// read-only tool does not navigate to local files (file:), page scripts (javascript:), opaque
// documents (data:, blob:) or browser pages (pibrowser:, chrome:). A file: page the user already
// has open stays readable, so this guards navigation targets only, not resolveTarget's page check.
function assertNavigableUrl(url: string): void {
  const parsed = URL.parse(url);
  const scheme = parsed?.protocol;
  if (scheme === "http:" || scheme === "https:" || (scheme === "about:" && parsed?.href === "about:blank")) return;
  throw new Error(`${url} is not a web page address; the browser tool navigates only to http(s) pages. Tell the user and stop.`);
}
