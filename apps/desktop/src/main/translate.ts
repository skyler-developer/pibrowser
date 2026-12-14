// Page translation orchestrator (ExecPlan 2026-12-14 P1): per-tab state machine over the page DOM
// script (translate-page-script.js), the agent's translate.batch and the translate bubble. The main
// process owns everything; the renderer only displays the state the bubble view receives.
//
// One tab's run: extract the paragraphs, split them into batches (at most 10 paragraphs or 2000
// characters at a time), send the batches in order (one at a time, so a page never has two model
// calls for the same run) and insert each batch's translations as they return, keeping the progress
// current. A cancelled run keeps what it inserted and ends as a partial translation; a failed batch
// fails the page with an error, and the retry starts the run over. A main-frame navigation to a new
// document or the tab closing resets the tab to idle.

import type { WebContents } from "electron";
import type { TranslateBatchRequest, TranslateState } from "../shared/ipc";
import type { AgentProcess } from "./agent";
import { isWebUrl } from "./page-menu";
import type { TabManager } from "./tabs";
import PAGE_SCRIPT from "./translate-page-script.js?raw";

/** A run's paragraph cap and batching limits (the plan's stage B numbers). */
const BATCH_PARAGRAPHS = 10;
const BATCH_CHARACTERS = 2000;

/** One tab's in-flight or settled translation. */
interface TranslationEntry {
  /** Run id: navigation/cancel/reset bumps the guard so a stale reply is dropped by comparing. */
  run: number;
  phase: "extracting" | "translating" | "translated" | "failed";
  done: number;
  total: number;
  error?: string;
  /** Set once the user cancelled: no further batch is sent; the in-flight one is answered by the
   * worker with "cancelled" and the run ends as a partial translation. */
  cancelled: boolean;
  /** The request id of the batch in flight, to cancel it. */
  inflight: string | undefined;
}

export interface TranslateManagerOptions {
  agent: AgentProcess;
  tabs: TabManager;
  /** The UI locale, translated from for the menu label and the model request. */
  locale: () => string;
  /** Receives the active tab's state (null: no translation activity to show). */
  publish: (state: TranslateState | null) => void;
}

/** The target language name for a UI locale: 中文 for zh*, English for en*, the language's own name
 * otherwise (what the model is asked for and what the menu label shows). */
export function targetLanguageFor(locale: string): string {
  const lower = locale.toLowerCase();
  if (lower.startsWith("zh")) return "中文";
  if (lower.startsWith("en")) return "English";
  const base = /^[a-z]{2,3}/.exec(lower)?.[0];
  if (!base) return locale;
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(base) ?? locale;
  } catch {
    return locale;
  }
}

/** A page's language tag and the UI locale name the same language (matched on the first two
 * characters, per the plan's coarse rule): translating would produce what the page already says. */
export function pageMatchesTarget(pageLang: string, locale: string): boolean {
  if (!pageLang || pageLang.length < 2 || locale.length < 2) return false;
  return pageLang.slice(0, 2).toLowerCase() === locale.slice(0, 2).toLowerCase();
}

/** Runs one op of the page script in the page. `payload` is JSON-encoded into the call; the script
 * returns its op's value. executeJavaScript has devtools semantics, so the page's CSP does not apply. */
async function runPage<T>(wc: WebContents, op: "extract" | "insert" | "restore", payload: unknown): Promise<T> {
  return wc.executeJavaScript(`(${PAGE_SCRIPT})(${JSON.stringify(op)}, ${JSON.stringify(payload)})`, true);
}

/** Splits the paragraphs into batches: each batch accumulates in order while it stays within both
 * limits; a single paragraph longer than the character limit is a batch of its own. */
function buildBatches(items: Array<{ i: number; text: string }>): Array<Array<{ i: number; text: string }>> {
  const batches: Array<Array<{ i: number; text: string }>> = [];
  let current: Array<{ i: number; text: string }> = [];
  let characters = 0;
  for (const item of items) {
    if (current.length && (current.length >= BATCH_PARAGRAPHS || characters + item.text.length > BATCH_CHARACTERS)) {
      batches.push(current);
      current = [];
      characters = 0;
    }
    current.push(item);
    characters += item.text.length;
  }
  if (current.length) batches.push(current);
  return batches;
}

export class TranslateManager {
  private readonly entries = new Map<string, TranslationEntry>();
  /** The tab's page language tag, refreshed on every dom-ready so the page menu stays synchronous;
   * absent means unknown (the check then treats the page as translatable). */
  private readonly pageLangs = new Map<string, string>();
  private seq = 0;

  constructor(private readonly options: TranslateManagerOptions) {
    // The bubble follows the active tab: recompute what to show whenever the tab set changes
    // (an activation is one of those changes).
    options.tabs.onChange(() => this.publishState());
  }

  /** The locale's language name, for the menu label. */
  targetLanguage(): string {
    return targetLanguageFor(this.options.locale());
  }

  /** The tab's cached page language tag, "" when it has not been read (or could not be). */
  pageLangOf(tabId: string): string {
    return this.pageLangs.get(tabId) ?? "";
  }

  /** A document became ready in the tab: refresh its cached language tag, fire-and-forget. */
  noteDocumentReady(tabId: string): void {
    const tab = this.options.tabs.tab(tabId);
    if (!tab) return;
    void tab.view.webContents
      .executeJavaScript("document.documentElement.lang || ''", true)
      .then((lang) => this.pageLangs.set(tabId, typeof lang === "string" ? lang : ""))
      .catch(() => this.pageLangs.delete(tabId));
  }

  /** The tab's translation state, undefined when it is idle. */
  stateOf(tabId: string): TranslateState | undefined {
    const entry = this.entries.get(tabId);
    return entry && { phase: entry.phase, done: entry.done, total: entry.total, ...(entry.error !== undefined ? { error: entry.error } : {}) };
  }

  /** A main-frame navigation to a new document started: the tab goes back to idle, and the run's
   * in-flight batch is cancelled (what it returns is dropped by the run guard). */
  navigated(tabId: string): void {
    this.reset(tabId);
  }

  /** The tab closed: same reset, plus the cancelled in-flight batch and the language cache. */
  closed(tabId: string): void {
    this.reset(tabId);
    this.pageLangs.delete(tabId);
  }

  /** Starts a translation run for the tab (the menu's 翻译为… item). Only an idle or failed tab can
   * start; a translating or translated one is left alone. */
  async start(tabId: string): Promise<void> {
    const tab = this.options.tabs.tab(tabId);
    if (!tab) return;
    const existing = this.entries.get(tabId);
    if (existing && existing.phase !== "failed") return;
    const wc = tab.view.webContents;
    if (!isWebUrl(wc.getURL())) return;
    const entry: TranslationEntry = { run: ++this.seq, phase: "extracting", done: 0, total: 0, cancelled: false, inflight: undefined };
    this.entries.set(tabId, entry);
    this.publishState();
    try {
      const items = await runPage<Array<{ i: number; text: string }>>(wc, "extract", null);
      if (this.entries.get(tabId) !== entry) return;
      if (!items.length) {
        entry.phase = "failed";
        entry.error = "页面没有可翻译的段落";
        this.publishState();
        return;
      }
      entry.phase = "translating";
      entry.total = items.length;
      this.publishState();
      const batches = buildBatches(items);
      for (let index = 0; index < batches.length; index++) {
        if (this.entries.get(tabId) !== entry || entry.cancelled) break;
        const batch = batches[index]!;
        const requestId = `translate-${entry.run}-${index}`;
        entry.inflight = requestId;
        const request: TranslateBatchRequest = {
          type: "translate.batch",
          requestId,
          targetLanguage: this.targetLanguage(),
          page: { title: wc.getTitle(), url: wc.getURL() },
          items: batch.map((item) => item.text),
        };
        const outcome = await this.options.agent.translateBatch(request);
        entry.inflight = undefined;
        if (this.entries.get(tabId) !== entry) return;
        if (outcome.ok) {
          await runPage(wc, "insert", { results: batch.map((item, position) => ({ i: item.i, text: outcome.translations[position] ?? "", source: item.text })) });
          if (this.entries.get(tabId) !== entry) return;
          entry.done += batch.length;
          this.publishState();
        } else if (outcome.error.includes("cancelled")) {
          break;
        } else {
          entry.phase = "failed";
          entry.error = outcome.error;
          this.publishState();
          return;
        }
      }
      if (this.entries.get(tabId) !== entry) return;
      entry.phase = "translated";
      this.publishState();
    } catch (error) {
      if (this.entries.get(tabId) !== entry) return;
      entry.phase = "failed";
      entry.error = error instanceof Error ? error.message : String(error);
      this.publishState();
    }
  }

  /** Cancels a translating tab: the in-flight batch is aborted, no further batch is sent, and what
   * was inserted stays (the run ends as a partial translation). Cancelling an extraction resets the
   * tab: nothing is inserted yet. */
  cancel(tabId: string): void {
    const entry = this.entries.get(tabId);
    if (!entry) return;
    if (entry.phase === "extracting") {
      this.reset(tabId);
      return;
    }
    if (entry.phase !== "translating") return;
    entry.cancelled = true;
    if (entry.inflight) this.options.agent.translateCancel(entry.inflight);
    this.publishState();
  }

  /** Removes the translation blocks and returns the tab to idle (the menu's 显示原文 item). */
  restore(tabId: string): void {
    const tab = this.options.tabs.tab(tabId);
    if (!tab || !this.entries.has(tabId)) return;
    this.entries.delete(tabId);
    this.publishState();
    const wc = tab.view.webContents;
    void runPage(wc, "restore", null).catch(() => {});
  }

  /** Restarts a failed translation from scratch (the menu's 翻译失败，重试 item): the partial blocks
   * are removed first, then the run starts over. */
  retry(tabId: string): Promise<void> {
    const tab = this.options.tabs.tab(tabId);
    if (!tab || !this.entries.has(tabId)) return Promise.resolve();
    this.entries.delete(tabId);
    this.publishState();
    const wc = tab.view.webContents;
    return runPage(wc, "restore", null)
      .catch(() => {})
      .then(() => this.start(tabId));
  }

  /** The bubble's buttons act on the tab the bubble shows: the active one. */
  bubbleAction(kind: "cancel" | "restore" | "retry"): void {
    const tabId = this.options.tabs.activeTabId();
    if (!tabId) return;
    if (kind === "cancel") this.cancel(tabId);
    else if (kind === "restore") this.restore(tabId);
    else void this.retry(tabId);
  }

  private reset(tabId: string): void {
    const entry = this.entries.get(tabId);
    if (!entry) return;
    this.entries.delete(tabId);
    if (entry.inflight) this.options.agent.translateCancel(entry.inflight);
    this.publishState();
  }

  private publishState(): void {
    const active = this.options.tabs.activeTabId();
    this.options.publish(active ? this.stateOf(active) ?? null : null);
  }
}
