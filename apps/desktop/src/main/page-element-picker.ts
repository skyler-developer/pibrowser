import type { BrowserWindow, Input, MouseInputEvent, WebContents } from "electron";
import { isDevelopmentPage } from "../shared/address";
import { blockedTaskHost } from "../shared/blocked-host";
import { ELEMENT_REFERENCE_DETACHED, type PageElementPickResult, type PageElementReference, type PromptReference } from "../shared/ipc";
import { parseElementTarget, StaleElementReferenceError } from "./prompt-references";
import type { TabManager } from "./tabs";
import PAGE_SCRIPT from "./page-element-script.js?raw";

const ELEMENT_WORLD = 1005;
const PAGE_OPERATION_TIMEOUT = 2000;
type Source = { tabId: string; tabInstance: string; url: string; version: number; contents: WebContents };
type Pick = Source & { id: string; ready: boolean; committing: boolean; resolve(result: PageElementPickResult): void };

async function inPage(contents: WebContents, operation: string, payload: unknown): Promise<unknown> {
  const code = operation === "stop"
    ? 'window.__piPageElements?.("stop", ' + JSON.stringify(payload) + ')'
    : '(' + PAGE_SCRIPT + ')(' + JSON.stringify(operation) + ', ' + JSON.stringify(payload) + ')';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      contents.executeJavaScriptInIsolatedWorld(ELEMENT_WORLD, [{ code }]),
      new Promise<null>((resolve) => { timer = setTimeout(resolve, PAGE_OPERATION_TIMEOUT, null); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One user gesture at a time in the current window. Native input is intercepted before it can
 * run a control's DOM handlers, including controls inside page-owned frames. */
export class PageElementPicker {
  private current?: Pick;
  private readonly mousePresses = new Map<MouseInputEvent["button"], Pick>();
  private readonly interceptedKeys = new Map<string, string>();

  constructor(private readonly win: BrowserWindow, private readonly tabs: TabManager, private readonly blockedSites: () => readonly string[]) {}

  private source(tabId: string): Source | null {
    const tab = this.tabs.tab(tabId);
    const contents = tab?.view.webContents;
    if (!tab || !contents || contents.isDestroyed() || tab.navigationError || tab.pendingUrl || contents.isLoadingMainFrame()) return null;
    const url = contents.getURL();
    if (url.length > 2000 || !isDevelopmentPage(url) || blockedTaskHost(url, this.blockedSites())) return null;
    return { tabId, tabInstance: tab.instanceId, url, version: tab.navigationVersion, contents };
  }

  private canPick(source: Source): boolean {
    const live = this.source(source.tabId);
    const tab = this.tabs.tab(source.tabId);
    return live?.version === source.version && live.url === source.url && live.tabInstance === source.tabInstance
      && this.tabs.pageViewPaints(source.tabId) && !tab?.releaseTask && !tab?.borrowedForTask;
  }

  open(tabId: string, id: string): Promise<PageElementPickResult> {
    const source = this.source(tabId);
    if (this.current || !source || !this.canPick(source)) return Promise.resolve({ kind: "unavailable" });
    return new Promise((resolve) => {
      const pick: Pick = { ...source, id, ready: false, committing: false, resolve };
      this.current = pick;
      void inPage(source.contents, "start", { id, url: source.url }).then((result) => {
        if (this.current !== pick) return;
        if (result !== true || !this.canPick(pick)) {
          this.finish(pick, { kind: "unavailable" });
          return;
        }
        pick.ready = true;
        source.contents.focus();
      });
    });
  }

  activeFor(tabId: string): boolean { return this.current?.tabId === tabId; }

  cancel(requestId?: string, restoreFocus = false): void {
    const pick = this.current;
    if (!pick || (requestId !== undefined && pick.id !== requestId)) return;
    this.finish(pick, restoreFocus ? { kind: "cancelled", restoreFocus: true } : { kind: "cancelled" });
  }

  update(): void {
    if (this.current && !this.canPick(this.current)) this.cancel();
  }

  private finish(pick: Pick, result: PageElementPickResult): void {
    if (this.current !== pick) return;
    this.current = undefined;
    if (!pick.contents.isDestroyed()) void inPage(pick.contents, "stop", { id: pick.id });
    if ((result.kind !== "cancelled" || result.restoreFocus)
      && !this.win.isDestroyed() && this.win.isFocused() && this.tabs.activeTabId() === pick.tabId) this.win.webContents.focus();
    pick.resolve(result);
  }

  handleMouse(tabId: string, input: MouseInputEvent): boolean {
    const pick = this.current?.tabId === tabId ? this.current : undefined;
    if (input.type === "mouseDown") {
      if (pick) this.mousePresses.set(input.button, pick);
      else this.mousePresses.delete(input.button);
      return !!pick;
    }
    if (input.type === "mouseUp") {
      const press = this.mousePresses.get(input.button);
      this.mousePresses.delete(input.button);
      if (press?.tabId === tabId) {
        if (pick === press && input.button === "left" && !pick.contents.isDestroyed()) {
          const scale = pick.contents.getZoomFactor();
          void this.commit(pick, { x: input.x / scale, y: input.y / scale });
        }
        return true;
      }
    }
    return !!pick && (input.type === "mouseUp" || input.type === "contextMenu");
  }

  handleKey(tabId: string, input: Input): boolean {
    if (input.type === "keyUp") return this.interceptedKeys.get(input.code) === tabId && this.interceptedKeys.delete(input.code);
    const pick = this.current?.tabId === tabId ? this.current : undefined;
    if (!input.isAutoRepeat) this.interceptedKeys.delete(input.code);
    if (input.isAutoRepeat && this.interceptedKeys.get(input.code) === tabId && (!pick || input.key === "Enter" || input.key === " ")) return true;
    if (!pick || input.isComposing || input.alt || input.control || input.meta || input.shift) return false;
    if (input.key === "Escape") this.cancel(pick.id, true);
    else if (input.key === "Enter" || input.key === " ") { if (!input.isAutoRepeat) void this.commit(pick); }
    else if (input.key === "ArrowUp" || input.key === "ArrowDown") {
      if (pick.ready && !pick.committing) void inPage(pick.contents, "step", { id: pick.id, url: pick.url, direction: input.key === "ArrowUp" ? 1 : -1 });
    } else return false;
    this.interceptedKeys.set(input.code, tabId);
    return true;
  }

  private async commit(pick: Pick, point?: { x: number; y: number }): Promise<void> {
    if (!pick.ready || pick.committing) return;
    if (!this.canPick(pick)) { this.cancel(pick.id); return; }
    pick.committing = true;
    const result = await inPage(pick.contents, "pick", { id: pick.id, url: pick.url, point });
    if (this.current !== pick) return;
    if (!this.canPick(pick)) { this.cancel(pick.id); return; }
    if (result === false) { pick.committing = false; return; }
    const element = parseElementTarget(result);
    if (!element) { this.finish(pick, { kind: "unavailable" }); return; }
    const reference: PageElementReference = {
      type: "element", tabId: pick.tabId, tabInstance: pick.tabInstance, url: pick.url,
      title: element.name || element.role || element.tag, element,
    };
    this.finish(pick, { kind: "element", reference });
  }

  /** Rebuilds the element evidence before a prompt goes to the worker, including queued sends. */
  async verifyReferences(references: readonly PromptReference[], sourceDetached: boolean): Promise<PromptReference[]> {
    const elements = references.filter((reference) => reference.type === "element");
    const first = elements[0];
    if (!first) return [...references];
    if (sourceDetached) throw new Error(ELEMENT_REFERENCE_DETACHED);
    const stale = () => new StaleElementReferenceError(elements.map((ref) => ref.element.nodeId));
    const source = this.source(first.tabId);
    if (!source || elements.some((ref) => ref.tabId !== source.tabId || ref.tabInstance !== source.tabInstance || ref.url !== source.url)) throw stale();
    const result = await inPage(source.contents, "verify", { url: source.url, elements: elements.map((ref) => ref.element) });
    const current = this.source(first.tabId);
    if (!current || current.version !== source.version || current.url !== source.url || current.tabInstance !== source.tabInstance
      || !Array.isArray(result) || result.length !== elements.length) throw stale();
    const verified = result.map(parseElementTarget);
    const staleIds = elements.flatMap((ref, index) => verified[index] ? [] : [ref.element.nodeId]);
    if (staleIds.length) throw new StaleElementReferenceError(staleIds);
    let index = 0;
    return references.map((reference) => {
      if (reference.type !== "element") return reference;
      const element = verified[index++];
      if (!element) throw stale();
      return { ...reference, element };
    });
  }
}
