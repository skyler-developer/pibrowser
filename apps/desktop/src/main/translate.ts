// Owns translation requests for one browser window. Model calls use the Agent's default provider,
// while page reads and reversible DOM updates stay in a browser-owned isolated world.
import type { Rectangle, WebContents } from "electron";
import { setTimeout as delay } from "node:timers/promises";
import { eld } from "eld/extrasmall";
import type { TranslateBatchOutcome } from "../shared/ipc";
import {
  isTranslationDisplay, isTranslationHoverKey, isTranslationLanguage, isTranslationSource, isTranslationSiteRule, TRANSLATION_LIMIT,
  translationLanguageForLocale, translationLanguageName, translationSegments, translationMatchesSite, translationSiteRule, parseTranslationExplanation,
  type PageTranslationOptions, type TranslationPreferences, type TranslationLanguage, type TranslationOverlayState,
  type TranslationTextProgress, type TranslationTextRequest, type TranslationPage,
  type TranslateState, type TranslationSiteRule,
} from "../shared/translation";
import type { AgentProcess } from "./agent";
import { blockedTaskHost } from "../shared/blocked-host";
import { isWebUrl } from "./page-menu";
import type { PageContextMenu, TabManager } from "./tabs";
import { t, uiLanguage } from "./ui-text";
import PAGE_SCRIPT from "./translate-page-script.js?raw";

const TRANSLATION_WORLD = 1004;
const LANGUAGE_SAMPLE_TIMEOUT_MS = 80;
const MIN_LANGUAGE_LETTERS = 20;
const HOVER_DWELL_MS = 240;
const HOVER_MODIFIERS = { Control: ["control", "ctrl"], Alt: ["alt", "option"], Shift: ["shift"], Backquote: [], Meta: ["meta", "command", "cmd"] };
const VIEWPORT_RECHECK_MS = 300;
const CACHE_LIMIT = 1200;

type TextItem = { i: number; text: string };
interface TranslationEntry extends TranslateState {
  run: number;
  controller: AbortController;
  working: boolean;
}

interface PageOptions extends PageTranslationOptions {
  detected: TranslationLanguage | null;
  languageChange?: { values: Partial<Pick<PageTranslationOptions, "source" | "target">>; rerun: boolean };
}
export interface TranslationAnchor { right: number; top: number; above?: number; left?: number; }
interface SelectionSnapshot { text: string; x: number; top: number; bottom: number; editable: boolean; }
interface SelectionEntry {
  tabId: string;
  token: number;
  snapshot: SelectionSnapshot;
  target: TranslationLanguage;
  phase: "tool" | "translating" | "translated" | "failed";
  translation: string;
  sourceLanguage: TranslationLanguage | null;
  view: "translation" | "context";
  results: Partial<Record<"translation" | "context", string>>;
  error?: string;
  controller?: AbortController;
  host: WebContents;
  document: number;
  manual: boolean;
  originUrl: string;
}

export interface TranslateManagerOptions {
  agent: AgentProcess;
  tabs: TabManager;
  locale: () => string;
  preferences: () => TranslationPreferences;
  savePreferences: (update: (current: TranslationPreferences) => Partial<TranslationPreferences>) => Promise<TranslationPreferences>;
  blockedSites: () => readonly string[];
  bounds: () => Rectangle;
  publish: (state: TranslationOverlayState | null, anchor?: TranslationAnchor) => void;
  panelChanged: (tabId: string | null, focusTrigger: boolean) => void;
  open: (page: TranslationPage) => Promise<unknown>;
  copy: (text: string) => Promise<void>;
  modelKey: () => string;
  cache: Map<string, string>;
}

/** The page has no IPC or access to the translation runtime. Only the browser calls these ops. */
async function runPage<T>(wc: WebContents, op: string, payload: unknown = null): Promise<T> {
  return wc.executeJavaScriptInIsolatedWorld(TRANSLATION_WORLD, [{ code: `(${PAGE_SCRIPT})(${JSON.stringify(op)}, ${JSON.stringify(payload)})` }]);
}

function buildBatches<T extends { text: string }>(items: readonly T[], maxItems = 10, maxCharacters = 2000): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let characters = 0;
  for (const item of items) {
    if (current.length && (current.length >= maxItems || characters + item.text.length > maxCharacters)) {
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

const wordSegments = new Intl.Segmenter(undefined, { granularity: "word" });

function eligibleParagraph(text: string, preferences: TranslationPreferences): boolean {
  if (preferences.minimumLength > 0) {
    let length = 0;
    for (const { segment, isWordLike } of wordSegments.segment(text)) {
      if (!isWordLike) continue;
      length += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(segment) ? [...segment].length : 1;
      if (length >= preferences.minimumLength) break;
    }
    if (length < preferences.minimumLength) return false;
  }
  const detected = preferences.neverLanguages.length ? detectTranslationLanguage(text) : null;
  return !detected || !preferences.neverLanguages.includes(detected);
}

export function detectTranslationLanguage(text: string): TranslationLanguage | null {
  const sample = text.slice(0, 1000);
  if ((sample.match(/\p{L}/gu)?.length ?? 0) < 3) return null;
  const result = eld.detect(sample);
  if (!result.isReliable()) return null;
  if (result.language === "zh") return "zh-CN";
  if (result.language === "tl") return "fil";
  return isTranslationLanguage(result.language) ? result.language : null;
}

function shortcutMatches(input: Electron.Input, shortcut: string): boolean {
  if (!shortcut || input.type !== "keyDown" || input.isComposing || input.isAutoRepeat) return false;
  const keys = shortcut.split("+");
  return keys.at(-1) === input.code && input.meta === keys.includes("Meta") && input.control === keys.includes("Control") &&
    input.alt === keys.includes("Alt") && input.shift === keys.includes("Shift");
}

export class TranslateManager {
  private readonly entries = new Map<string, TranslationEntry>();
  private readonly pageOptions = new Map<string, PageOptions>();
  private readonly hoverJobs = new Map<string, AbortController>();
  private readonly hoverResults = new Set<string>();
  private readonly quick = new Map<string, { id: number; controller: AbortController }>();
  private panel?: { tabId: string; token: number; anchor?: TranslationAnchor };
  private selection?: SelectionEntry;
  private selectionVersion = 0;
  private selectionTimer?: NodeJS.Timeout;
  private hoverTimer?: NodeJS.Timeout;
  private pointer?: { x: number; y: number; tabId: string };
  private backquoteHeld = false;
  private viewportTimer?: NodeJS.Timeout;
  private readonly readied = new Map<string, { document: string }>();
  private active: string | null = null;
  private appliedPreferences: TranslationPreferences;
  private cacheVersion = 0;
  private seq = 0;

  constructor(private readonly options: TranslateManagerOptions) {
    this.appliedPreferences = options.preferences();
    options.tabs.onChange(() => {
      const active = options.tabs.activeTabId();
      if (active === this.active) return;
      this.active = active;
      this.pointer = undefined;
      this.backquoteHeld = false;
      this.clearHoverTimer();
      for (const controller of this.hoverJobs.values()) controller.abort();
      this.dismissSelection();
      this.closePanel();
      this.scheduleViewport();
    });
  }

  defaultTarget(): TranslationLanguage {
    return translationLanguageForLocale(this.options.locale());
  }

  private settings(tabId: string): PageOptions {
    const prefs = this.options.preferences();
    return this.pageOptions.get(tabId) ?? { source: "auto", target: prefs.target ?? this.defaultTarget(), display: prefs.display, detected: null };
  }

  private pageHadTranslation(tabId: string): boolean {
    return this.entries.has(tabId) || this.hoverResults.has(tabId);
  }

  targetLanguage(tabId: string): string {
    const value = this.settings(tabId).target;
    return value === "zh-CN" ? t("中文", "Simplified Chinese") : translationLanguageName(value, uiLanguage());
  }

  selectionTargetLanguage(): string {
    const target = this.options.preferences().target ?? this.defaultTarget();
    if (target === "zh-CN") return t("简体中文", "Simplified Chinese");
    if (target === "zh-TW") return t("繁体中文", "Traditional Chinese");
    return translationLanguageName(target, uiLanguage());
  }

  canTranslate(contents: WebContents): boolean {
    return !contents.isDestroyed() && this.canTranslateUrl(contents.getURL());
  }

  private canTranslateUrl(url: string): boolean {
    return isWebUrl(url) && !blockedTaskHost(url, this.options.blockedSites()) && translationSiteRule(url, this.options.preferences()) !== "disabled";
  }

  /** True while a main-frame navigation has started and not committed: the document on screen is
   * about to be replaced, so nothing is spent on it. Starting here used to translate the outgoing
   * page and leave a translation state behind for a page that never showed it. It reads the tab's
   * pending address, which a commit or a stopped navigation clears; an aborted navigation that never
   * reports a stop would keep the command held back with it. */
  private navigating(tabId: string): boolean {
    return Boolean(this.options.tabs.tab(tabId)?.pendingUrl);
  }

  private visualSettings(tabId: string) {
    const { preset, customStyle, styleText } = this.options.preferences();
    return { display: this.settings(tabId).display, preset, customStyle, styleText };
  }

  /** Once per loaded document. No model request is made until a user-configured rule matches. */
  async documentReady(tabId: string): Promise<void> {
    const tab = this.options.tabs.tab(tabId);
    if (!tab || tab.navigationError || this.options.tabs.activeTabId() !== tabId) return;
    // A document that is about to be replaced must not be recorded as readied: a navigation that is
    // stopped afterwards leaves the same key, and the rule would never be evaluated again.
    if (this.navigating(tabId)) return;
    const wc = tab.view.webContents;
    if (!wc || !this.canTranslate(wc)) return;
    const prefs = this.options.preferences();
    const url = wc.getURL();
    const rule = translationSiteRule(url, prefs);
    if (this.entries.has(tabId)) return;
    if (!prefs.autoTranslate || rule === "never" || (rule !== "always" && !prefs.alwaysLanguages.length)) return;
    const document = tab.navigationVersion + ":" + url;
    if (this.readied.get(tabId)?.document === document) return;
    const check = { document };
    this.readied.set(tabId, check);
    const sample = await this.sample(wc);
    if (wc.isDestroyed() || wc.getURL() !== url || this.readied.get(tabId) !== check) return;
    if (this.options.tabs.activeTabId() !== tabId) {
      this.readied.delete(tabId);
      return;
    }
    const language = Array.isArray(sample) ? detectTranslationLanguage(sample.join(" ")) : null;
    if (language && prefs.neverLanguages.includes(language)) return;
    if (rule === "always" || (language && prefs.alwaysLanguages.includes(language))) void this.start(tabId, false);
  }

  private sample(contents: WebContents): Promise<string[] | null> {
    return Promise.race([
      runPage<string[]>(contents, "languageSample").catch(() => null),
      delay(LANGUAGE_SAMPLE_TIMEOUT_MS, null, { ref: false }),
    ]);
  }

  /** Mixed or uncertain samples leave Translate enabled. A page's lang tag may describe only the UI. */
  async pageMatchesTarget(contents: WebContents, tabId: string): Promise<boolean> {
    if (!this.canTranslate(contents)) return false;
    const options = this.settings(tabId);
    if (options.source !== "auto") return options.source === options.target;
    // Chinese script variants cannot be distinguished by ELD. A deliberate switch to Traditional
    // Chinese must still be available even when the sample is confidently Chinese.
    const target = options.target;
    if (target === "zh-TW" || (target === "zh-CN" && translationLanguageForLocale(this.options.locale()) === "zh-TW")) return false;
    const sample = await this.sample(contents);
    if (!Array.isArray(sample)) return false;
    let hasEnoughText = false;
    for (const line of sample) {
      if (typeof line !== "string") return false;
      const letters = line.match(/\p{L}/gu)?.length ?? 0;
      if (letters === 0) continue;
      if (detectTranslationLanguage(line) !== target) return false;
      if (letters >= MIN_LANGUAGE_LETTERS) hasEnoughText = true;
    }
    return hasEnoughText;
  }

  stateOf(tabId: string): TranslateState | undefined {
    const entry = this.entries.get(tabId);
    if (!entry) return undefined;
    const { phase, done, error } = entry;
    return { phase, done, error };
  }

  togglePanel(tabId: string, right: number, top: number): void {
    if (this.panel?.tabId === tabId) this.closePanel(true);
    else this.openPanel(tabId, { right, top });
  }

  handleShortcut(tabId: string, input: Electron.Input): boolean {
    const tab = this.options.tabs.tab(tabId);
    const contents = tab?.view.webContents;
    if (!tab || !contents || !shortcutMatches(input, this.options.preferences().shortcut) || !this.canTranslate(contents)) return false;
    // The command is held back while a navigation is pending; the panel says why instead of the key
    // doing nothing at all.
    if (this.navigating(tabId)) { this.openPanel(tabId); return true; }
    if (this.entries.get(tabId)?.phase === "failed") void this.retry(tabId);
    else if (this.pageHadTranslation(tabId)) void this.restore(tabId);
    else void this.start(tabId);
    return true;
  }

  clearCache(): void { this.cacheVersion++; this.options.cache.clear(); }

  openPanel(tabId: string, anchor?: TranslationAnchor): void {
    const tab = this.options.tabs.tab(tabId);
    const contents = tab?.view.webContents;
    if (!tab || !contents || this.options.tabs.activeTabId() !== tabId || contents.isDestroyed()) return;
    const settings = this.settings(tabId);
    this.pageOptions.set(tabId, settings);
    this.dismissSelection();
    this.panel = { tabId, token: ++this.seq, anchor };
    const panel = this.panel;
    this.options.panelChanged(tabId, false);
    this.publish();
    if (!this.options.tabs.pageViewPaints(tabId) || !this.canTranslate(contents)) return;
    void this.sample(contents).then((sample) => {
      if (this.panel !== panel || !Array.isArray(sample)) return;
      settings.detected = detectTranslationLanguage(sample.filter((line) => typeof line === "string").join(" "));
      this.publish();
    });
  }

  closePanel(focusTrigger = false): void {
    if (!this.panel) return;
    this.panel = undefined;
    this.options.panelChanged(null, focusTrigger);
    this.publish();
  }

  preferencesChanged(): void {
    const current = this.options.preferences();
    const previous = this.appliedPreferences;
    this.appliedPreferences = current;
    const { hover } = current;
    if (this.selection && !this.selectionCurrent(this.selection)) this.dismissSelection();
    const panel = this.panel && this.options.tabs.tab(this.panel.tabId);
    if (panel && !panel.view.webContents.isDestroyed() && blockedTaskHost(panel.view.webContents.getURL(), this.options.blockedSites())) this.closePanel();
    for (const id of new Set([...this.entries.keys(), ...this.hoverResults, ...this.hoverJobs.keys()])) {
      const contents = this.options.tabs.tab(id)?.view.webContents;
      if (contents && !this.canTranslate(contents)) void this.restore(id);
    }
    if (!hover || previous.hoverKey !== current.hoverKey) this.clearHoverTimer();
    for (const [id, controller] of this.hoverJobs) {
      const contents = this.options.tabs.tab(id)?.view.webContents;
      if (!hover || previous.hoverKey !== current.hoverKey || !contents || !this.canTranslate(contents)) controller.abort();
    }
    for (const [tabId, options] of this.pageOptions) {
      // Existing translations retain their target until explicitly changed in their own panel.
      if (previous.target !== current.target && !options.languageChange && !this.pageHadTranslation(tabId)) {
        this.hoverJobs.get(tabId)?.abort();
        options.target = current.target ?? this.defaultTarget();
      }
      if (previous.display !== current.display || previous.preset !== current.preset || previous.customStyle !== current.customStyle || previous.styleText !== current.styleText) {
        options.display = current.display;
        const contents = this.options.tabs.tab(tabId)?.view.webContents;
        if (contents && !contents.isDestroyed() && this.pageHadTranslation(tabId)) {
          void runPage(contents, "display", this.visualSettings(tabId)).catch(() => undefined);
        }
      }
    }
    this.scheduleViewport();
    if (previous.autoTranslate !== current.autoTranslate || previous.alwaysSites !== current.alwaysSites || previous.neverSites !== current.neverSites ||
        previous.alwaysLanguages !== current.alwaysLanguages || previous.neverLanguages !== current.neverLanguages || previous.excludedSites !== current.excludedSites) {
      this.readied.clear();
      const active = this.options.tabs.activeTabId();
      if (active && current.autoTranslate) void this.documentReady(active);
    }
    this.publish();
  }

  navigated(tabId: string): void {
    this.readied.delete(tabId);
    this.entries.get(tabId)?.controller.abort();
    this.hoverJobs.get(tabId)?.abort();
    this.quick.get(tabId)?.controller.abort();
    this.entries.delete(tabId);
    this.hoverJobs.delete(tabId);
    this.quick.delete(tabId);
    this.pageOptions.delete(tabId);
    this.hoverResults.delete(tabId);
    if (this.pointer?.tabId === tabId) {
      this.pointer = undefined;
      this.clearHoverTimer();
    }
    if (this.selection?.tabId === tabId || this.active === tabId) this.dismissSelection();
    if (this.panel?.tabId === tabId) this.closePanel();
  }

  closed(tabId: string): void { this.navigated(tabId); }

  /** A new document committed. What a pending navigation left behind (a panel opened meanwhile, a
   * job that raced the commit) belongs to a page that no longer exists. */
  committed(tabId: string): void { this.navigated(tabId); }

  /** A pending navigation ended without committing (Esc, stop): the overlay's loading state is stale. */
  refresh(tabId?: string): void {
    if (tabId && this.panel?.tabId !== tabId && this.selection?.tabId !== tabId) return;
    this.publish();
  }

  urlChanged(tabId: string): void {
    this.readied.delete(tabId);
    const contents = this.options.tabs.tab(tabId)?.view.webContents;
    if (!contents || contents.isDestroyed()) return;
    if (this.selection?.tabId === tabId) this.dismissSelection();
    if (!this.canTranslate(contents)) {
      if (this.pageHadTranslation(tabId) || this.hoverJobs.has(tabId)) void this.restore(tabId);
      else if (this.panel?.tabId === tabId) this.publish();
      return;
    }
    if (this.panel?.tabId === tabId) this.publish();
    void this.documentReady(tabId);
  }

  async start(tabId: string, showPanel = true): Promise<void> {
    const tab = this.options.tabs.tab(tabId);
    const contents = tab?.view.webContents;
    const previous = this.entries.get(tabId);
    if (!tab || !contents || tab.navigationError || this.navigating(tabId) || !this.canTranslate(contents) || (previous && previous.phase !== "failed")) return;
    if (showPanel && this.panel?.tabId !== tabId) this.openPanel(tabId);
    const settings = this.settings(tabId);
    if (settings.source === settings.target) return;
    this.pageOptions.set(tabId, settings);
    const { source, target } = settings;
    const entry: TranslationEntry = { run: ++this.seq, phase: "extracting", done: 0, controller: new AbortController(), working: false };
    this.entries.set(tabId, entry);
    this.hoverJobs.get(tabId)?.abort();
    this.hoverResults.delete(tabId);
    this.publish();
    const wc = contents;
    const signal = entry.controller.signal;
    const current = () => this.entries.get(tabId) === entry && !signal.aborted;
    try {
      await runPage(wc, "restore");
      if (!current()) return;
      const prefs = this.options.preferences();
      const count = await runPage<number>(wc, "extract", { run: entry.run, scope: prefs.scope });
      if (!current()) return;
      if (!count) {
        entry.phase = "failed";
        entry.error = t("页面没有可翻译的段落", "This page has no translatable paragraphs");
        this.publish();
        return;
      }
      entry.phase = "translating";
      await this.translateVisible(tabId, entry, { source, target });
    } catch {
      if (!current()) return;
      entry.phase = "failed";
      entry.error = t("页面翻译失败，请重试", "This page could not be translated. Try again.");
      this.publish();
    }
  }

  scheduleViewport(): void {
    clearTimeout(this.viewportTimer);
    this.viewportTimer = undefined;
    const tabId = this.options.tabs.activeTabId();
    const entry = tabId && this.entries.get(tabId);
    if (!tabId || !entry || entry.phase === "failed" || entry.controller.signal.aborted) return;
    this.viewportTimer = setTimeout(() => void this.translateVisible(tabId, entry, this.settings(tabId)), VIEWPORT_RECHECK_MS);
  }

  private async translateVisible(tabId: string, entry: TranslationEntry, language: Pick<PageTranslationOptions, "source" | "target">): Promise<void> {
    const wc = this.options.tabs.tab(tabId)?.view.webContents;
    if (!wc || !this.canTranslate(wc) || this.entries.get(tabId) !== entry || entry.working || entry.controller.signal.aborted) return;
    const prefs = this.options.preferences();
    const { preloadDistance, visibilityThreshold, scope } = prefs;
    const filterKey = JSON.stringify([prefs.minimumLength, prefs.neverLanguages, scope]);
    const current = () => this.entries.get(tabId) === entry && !entry.controller.signal.aborted && this.canTranslate(wc);
    entry.working = true;
    try {
      const viewport = await runPage<{ items: TextItem[]; inserted: number }>(wc, "visible", {
        run: entry.run, distance: preloadDistance, threshold: visibilityThreshold, scope, filterKey,
      });
      if (!current()) return;
      const items = viewport.items.filter(({ text }) => eligibleParagraph(text, prefs));
      const kept = new Set(items.map(({ i }) => i));
      if (kept.size < viewport.items.length) await runPage(wc, "skip", { run: entry.run, items: viewport.items.filter(({ i }) => !kept.has(i)).map(({ i }) => i) });
      if (!current()) return;
      entry.done = viewport.inserted;
      const batches = buildBatches(items);
      if (batches.length) {
        entry.phase = "translating";
        this.publish();
      }
      for (const batch of batches) {
        if (!current()) return;
        const outcome = await this.request(batch.map(({ text }) => text), language, { title: wc.getTitle(), url: wc.getURL() }, entry.controller.signal);
        if (!current()) return;
        if (!outcome.ok) {
          entry.phase = "failed";
          entry.error = outcome.error;
          return;
        }
        const results = batch.map(({ i }, index) => ({ i, text: outcome.translations[index] }));
        const inserted = await runPage<number>(wc, "insert", { run: entry.run, ...this.visualSettings(tabId), scope, target: language.target, results });
        if (!current()) return;
        entry.done += inserted;
        this.publish();
      }
      entry.phase = "translated";
    } catch {
      if (!current()) return;
      entry.phase = "failed";
      entry.error = t("页面翻译失败，请重试", "This page could not be translated. Try again.");
    } finally {
      entry.working = false;
      if (current()) this.publish();
      if (current() && entry.phase !== "failed" && this.options.tabs.activeTabId() === tabId) this.scheduleViewport();
    }
  }

  async cancel(tabId: string): Promise<void> {
    const entry = this.entries.get(tabId);
    if (!entry || entry.controller.signal.aborted || (entry.phase !== "extracting" && entry.phase !== "translating")) return;
    entry.controller.abort();
    const wc = this.options.tabs.tab(tabId)?.view.webContents;
    if (wc && !wc.isDestroyed()) entry.done = await runPage<number>(wc, "finish", entry.run).catch(() => entry.done);
    if (this.entries.get(tabId) !== entry) return;
    if (entry.done === 0) this.entries.delete(tabId);
    else entry.phase = "translated";
    this.publish();
  }

  async restore(tabId: string): Promise<void> {
    const tab = this.options.tabs.tab(tabId);
    const contents = tab?.view.webContents;
    if (!tab || !contents) return;
    this.entries.get(tabId)?.controller.abort();
    this.hoverJobs.get(tabId)?.abort();
    this.hoverResults.delete(tabId);
    this.entries.delete(tabId);
    if (this.options.tabs.activeTabId() === tabId) this.scheduleViewport();
    this.publish();
    await runPage(contents, "restore").catch(() => undefined);
    this.publish();
  }

  retry(tabId: string): Promise<void> { return this.start(tabId); }

  hasHover(tabId: string): boolean { return this.hoverResults.has(tabId); }

  private async changePageLanguage(tabId: string, change: Partial<Pick<PageTranslationOptions, "source" | "target">>): Promise<void> {
    const settings = this.settings(tabId);
    const pending = {
      values: { ...settings.languageChange?.values, ...change },
      rerun: settings.languageChange?.rerun || this.entries.has(tabId),
    };
    settings.languageChange = pending;
    try {
      const target = pending.values.target;
      if (target !== undefined) await this.options.savePreferences(() => ({ target }));
      if (this.pageOptions.get(tabId) !== settings || settings.languageChange !== pending) return;
      Object.assign(settings, pending.values);
      this.hoverJobs.get(tabId)?.abort();
      if (pending.rerun || this.hoverResults.has(tabId)) await this.restore(tabId);
      if (this.pageOptions.get(tabId) !== settings || settings.languageChange !== pending) return;
      this.publish();
      if (pending.rerun) void this.start(tabId, false);
    } finally {
      if (settings.languageChange === pending) delete settings.languageChange;
    }
  }

  /** All commands belong to the overlay instance that was actually displayed. */
  async overlayAction(token: unknown, action: unknown, value: unknown): Promise<void> {
    const panel = this.panel;
    if (panel && panel.token === token) {
      const { tabId } = panel;
      const tab = this.options.tabs.tab(tabId);
      const contents = tab?.view.webContents;
      if (!tab || !contents || this.options.tabs.activeTabId() !== tabId || contents.isDestroyed()) return;
      if (action === "close") this.closePanel(true);
      else if (action === "start" || action === "retry") void this.start(tabId, false);
      else if (action === "cancel") await this.cancel(tabId);
      else if (action === "restore") await this.restore(tabId);
      else if (action === "translation" || action === "quick-translate") {
        this.closePanel();
        await this.options.open(action);
      } else if (action === "hover" && typeof value === "boolean") {
        await this.options.savePreferences(() => ({ hover: value }));
      } else if (action === "hover-key" && isTranslationHoverKey(value)) {
        await this.options.savePreferences(() => ({ hoverKey: value }));
      } else if (action === "auto-translate" && typeof value === "boolean") {
        await this.options.savePreferences(() => ({ autoTranslate: value }));
      } else if (action === "site-rule" && isTranslationSiteRule(value)) {
        await this.setSiteRule(tabId, contents.getURL(), value);
      } else if (action === "display" && isTranslationDisplay(value)) {
        await this.options.savePreferences(() => ({ display: value }));
      } else if (action === "source" && isTranslationSource(value)) {
        await this.changePageLanguage(tabId, { source: value });
      } else if (action === "target" && isTranslationLanguage(value)) {
        await this.changePageLanguage(tabId, { target: value });
      }
      return;
    }
    const selection = this.selection;
    if (!selection || selection.token !== token || !this.selectionCurrent(selection)) return;
    if (action === "close") this.dismissSelection(true);
    else if (action === "disable-selection-toolbar" && selection.phase === "tool") {
      if (value === "all") await this.options.savePreferences(() => ({ selectionToolbar: false }));
      else if (value === "site") {
        const host = URL.parse(selection.host.getURL())?.hostname;
        if (host) await this.options.savePreferences((prefs) => ({ selectionExcludedSites: [host, ...prefs.selectionExcludedSites] }));
      }
    }
    else if (action === "selection" || action === "retry") void this.translateSelection(selection, action === "retry");
    else if (action === "selection-view" && (value === "translation" || value === "context") && value !== selection.view) {
      selection.view = value;
      void this.translateSelection(selection);
    }
    else if (action === "target" && isTranslationLanguage(value) && value !== selection.target) {
      selection.target = value;
      selection.results = {};
      void this.translateSelection(selection);
    } else if (action === "copy" && selection.phase === "translated") {
      const explanation = selection.view === "context" ? parseTranslationExplanation(selection.translation) : null;
      await this.options.copy(explanation?.translation ?? selection.translation);
    }
  }

  private async setSiteRule(tabId: string, url: string, rule: TranslationSiteRule): Promise<void> {
    const host = URL.parse(url)?.hostname;
    if (!isWebUrl(url) || !host || blockedTaskHost(url, this.options.blockedSites())) return;
    const update = (patterns: string[], active: boolean) => [...patterns.filter((pattern) => pattern.toLowerCase() !== host), ...(active ? [host] : [])];
    await this.options.savePreferences(({ alwaysSites, neverSites, excludedSites }) => ({
      alwaysSites: update(alwaysSites, rule === "always"), neverSites: update(neverSites, rule === "never"), excludedSites: update(excludedSites, rule === "disabled"),
    }));
    const contents = this.options.tabs.tab(tabId)?.view.webContents;
    if (!contents || contents.isDestroyed() || contents.getURL() !== url) return;
    if (rule === "disabled") await this.restore(tabId);
    this.publish();
  }

  selectionAllowed(contents: WebContents, automatic = true): boolean {
    const prefs = this.options.preferences();
    return this.canTranslate(contents) && (!automatic || (prefs.selectionToolbar &&
      !prefs.selectionExcludedSites.some((pattern) => translationMatchesSite(contents.getURL(), pattern))));
  }

  canTranslateSelection(contents: WebContents, context: PageContextMenu): boolean {
    if (context.isEditable || !context.selectionText.trim() || !this.selectionAllowed(contents, false)) return false;
    const frame = context.raw.frame;
    return !frame || frame === contents.mainFrame || this.canTranslateUrl(frame.url);
  }

  /** Recheck after the page has processed mouseup, including sites that clear the selection themselves. */
  selectionGesture(tabId: string): void {
    clearTimeout(this.selectionTimer);
    const contents = this.options.tabs.tab(tabId)?.view.webContents;
    if (!contents || this.navigating(tabId) || !this.selectionAllowed(contents)) return;
    this.selectionTimer = setTimeout(() => void this.readSelection(tabId), 50);
  }

  pageScrolled(): void {
    if (!this.selection || this.selection.phase === "tool") this.dismissSelection();
  }

  async readSelection(tabId: string, manual?: PageContextMenu): Promise<void> {
    clearTimeout(this.selectionTimer);
    const tab = this.options.tabs.tab(tabId);
    if (!tab || this.navigating(tabId) || !this.options.tabs.pageViewPaints(tabId)) return;
    const contents = tab.view.webContents;
    if (!contents || !this.selectionAllowed(contents, !manual)) return;
    if (this.panel && !manual) return;
    if (manual) this.closePanel();
    const version = ++this.selectionVersion;
    const document = tab.navigationVersion;
    const frame = manual?.raw.frame;
    if (manual && !this.canTranslateSelection(contents, manual)) return;
    const snapshot = await runPage<SelectionSnapshot | null>(contents, "selection").catch(() => null);
    if (version !== this.selectionVersion || tab.navigationVersion !== document || !this.options.tabs.pageViewPaints(tabId) || !this.selectionAllowed(contents, !manual)) return;
    // Electron reports coordinates even for a selection inside a subframe. Password fields are
    // excluded by the DOM reader and editable context-menu fallbacks are intentionally ignored.
    const scale = contents.getZoomFactor();
    const fallback = manual && frame && frame !== contents.mainFrame && !manual.isEditable && manual.selectionText.trim()
      ? { text: manual.selectionText.trim().slice(0, TRANSLATION_LIMIT), x: manual.x / scale, top: manual.y / scale, bottom: manual.y / scale, editable: false } : null;
    const chosen = fallback ?? snapshot;
    if (!chosen || typeof chosen.text !== "string" || ![chosen.x, chosen.top, chosen.bottom].every(Number.isFinite)) {
      this.dismissSelection();
      return;
    }
    if (this.selection?.tabId === tabId && this.selection.snapshot.text === chosen.text &&
        this.selection.snapshot.x === chosen.x && this.selection.snapshot.bottom === chosen.bottom) {
      if (manual && this.selection.phase === "tool") {
        this.selection.manual = true;
        void this.translateSelection(this.selection);
      }
      return;
    }
    this.dismissSelection();
    const selection: SelectionEntry = {
      tabId, token: ++this.seq, snapshot: chosen, target: this.options.preferences().target ?? this.defaultTarget(),
      phase: "tool", translation: "", host: contents, document,
      manual: Boolean(manual), sourceLanguage: null, originUrl: fallback && frame ? frame.url : contents.getURL(), view: "translation", results: {},
    };
    this.selection = selection;
    if (manual || (!chosen.editable && this.options.preferences().automaticSelection)) void this.translateSelection(selection);
    else this.publish();
  }

  dismissSelection(focusPage = false): void {
    clearTimeout(this.selectionTimer);
    this.selectionVersion++;
    const selection = this.selection;
    if (!selection) return;
    this.selection = undefined;
    selection.controller?.abort();
    this.publish();
    if (focusPage && !selection.host.isDestroyed() && this.options.tabs.pageViewPaints(selection.tabId)) selection.host.focus();
  }

  private selectionCurrent(selection: SelectionEntry): boolean {
    return this.selection === selection && this.options.tabs.pageViewPaints(selection.tabId) &&
      this.options.tabs.tab(selection.tabId)?.navigationVersion === selection.document && this.selectionAllowed(selection.host, !selection.manual) &&
      this.canTranslateUrl(selection.originUrl);
  }

  private async translateSelection(selection: SelectionEntry, regenerate = false): Promise<void> {
    selection.controller?.abort();
    const view = selection.view;
    const cached = selection.results[view];
    if (cached && !regenerate) {
      selection.phase = "translated";
      selection.translation = cached;
      this.publish();
      return;
    }
    const controller = new AbortController();
    selection.controller = controller;
    selection.phase = "translating";
    selection.sourceLanguage ??= detectTranslationLanguage(selection.snapshot.text);
    selection.translation = "";
    selection.error = undefined;
    this.publish();
    const context = view === "context" && selection.originUrl === selection.host.getURL() && !selection.snapshot.editable
      ? await runPage<string>(selection.host, "selection-context").catch(() => "") : "";
    if (controller.signal.aborted || !this.selectionCurrent(selection)) return;
    const result = await this.request([selection.snapshot.text], { source: "auto", target: selection.target },
      { title: selection.host.getTitle(), url: selection.originUrl }, controller.signal, (translations) => {
        if (controller.signal.aborted || !this.selectionCurrent(selection)) return;
        selection.translation = translations[0] ?? "";
        this.publish();
      }, { explanation: view === "context" ? context : undefined, regenerate });
    if (controller.signal.aborted || !this.selectionCurrent(selection)) return;
    if (result.ok) {
      selection.phase = "translated";
      selection.translation = result.translations[0] ?? "";
      selection.results[view] = selection.translation;
    } else {
      selection.phase = "failed";
      selection.error = result.error;
    }
    this.publish();
  }

  pointerMoved(tabId: string, x: number, y: number, modifiers?: readonly string[]): void {
    this.pointer = { tabId, x, y };
    this.clearHoverTimer();
    const key = this.options.preferences().hoverKey;
    const held = key === "Backquote" ? this.backquoteHeld : modifiers?.some((modifier) => HOVER_MODIFIERS[key].includes(modifier));
    if (held) this.hoverKey(key, true);
  }

  pointerLeft(): void {
    this.pointer = undefined;
    this.backquoteHeld = false;
    this.clearHoverTimer();
  }

  hoverKey(key: string, down: boolean): void {
    if (key !== this.options.preferences().hoverKey) return;
    if (key === "Backquote") this.backquoteHeld = down;
    this.clearHoverTimer();
    const pointer = this.pointer;
    if (!down || !pointer || this.panel || !this.options.preferences().hover) return;
    this.hoverTimer = setTimeout(() => void this.translateHovered(pointer), HOVER_DWELL_MS);
  }

  private clearHoverTimer(): void {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
  }

  private async translateHovered({ x, y, tabId }: NonNullable<TranslateManager["pointer"]>): Promise<void> {
    const tab = this.options.tabs.tab(tabId);
    if (!tab || this.navigating(tabId) || !this.options.tabs.pageViewPaints(tabId) || this.entries.has(tabId) || this.hoverJobs.has(tabId)) return;
    const contents = tab.view.webContents;
    if (!contents || !this.options.preferences().hover || !this.canTranslate(contents) || this.selection) return;
    const settings = this.settings(tabId);
    if (settings.source === settings.target) return;
    this.pageOptions.set(tabId, settings);
    const controller = new AbortController();
    this.hoverJobs.set(tabId, controller);
    const id = ++this.seq;
    try {
      const scale = contents.getZoomFactor();
      const prefs = this.options.preferences();
      const text = await runPage<string | null>(contents, "hover", { x: x / scale, y: y / scale, id, scope: prefs.scope });
      if (typeof text !== "string" || controller.signal.aborted || !this.canTranslate(contents)) return;
      if (!eligibleParagraph(text, prefs)) return;
      const result = await this.request([text], settings, { title: contents.getTitle(), url: contents.getURL() }, controller.signal);
      if (!result.ok || controller.signal.aborted) return;
      const inserted = await runPage<boolean>(contents, "hoverInsert", { id, text: result.translations[0], ...this.visualSettings(tabId), target: settings.target });
      if (inserted && !controller.signal.aborted) this.hoverResults.add(tabId);
      this.publish();
    } catch {
      // The document may leave before the pointer-triggered operation finishes.
    } finally {
      if (this.hoverJobs.get(tabId) === controller) this.hoverJobs.delete(tabId);
    }
  }

  async quickTranslate(tabId: string, value: unknown, publish: (progress: TranslationTextProgress) => void): Promise<{ ok: true } | { ok: false; error: string }> {
    const request = value as Partial<TranslationTextRequest> | null;
    if (!request || typeof request.id !== "number" || !Number.isSafeInteger(request.id) || request.id < 0 ||
        !isTranslationSource(request.source) || !isTranslationLanguage(request.target) ||
        typeof request.text !== "string" || request.text.length > TRANSLATION_LIMIT || !request.text.trim()) {
      return { ok: false, error: t("请输入要翻译的文字", "Enter text to translate") };
    }
    this.quick.get(tabId)?.controller.abort();
    const controller = new AbortController();
    const job = { id: request.id, controller };
    this.quick.set(tabId, job);
    try {
      let offset = 0;
      const send = (translations: string[]) => {
        if (!controller.signal.aborted) publish({ tabId, id: job.id, offset, translations });
      };
      const segments = translationSegments(request.text, request.source);
      const source = request.source === request.target ? "auto" : request.source;
      for (const batch of buildBatches(segments, 40, 4000)) {
        const outcome = await this.request(batch.map(({ text }) => text), { source, target: request.target }, { title: "", url: "" }, controller.signal, (translations) => send(translations.slice(0, batch.length)));
        if (!outcome.ok) return outcome;
        send(outcome.translations);
        offset += batch.length;
      }
      return { ok: true };
    } finally {
      if (this.quick.get(tabId) === job) this.quick.delete(tabId);
    }
  }

  cancelQuick(tabId: string, id: unknown): void {
    const job = this.quick.get(tabId);
    if (job && job.id === id) job.controller.abort();
  }

  private async request(items: string[], language: Pick<PageTranslationOptions, "source" | "target">, page: { title: string; url: string }, signal: AbortSignal,
    progress?: (translations: string[]) => void, options?: { explanation?: string; regenerate?: boolean }): Promise<TranslateBatchOutcome> {
    const prefs = this.options.preferences();
    const glossary = prefs.glossaryEnabled ? prefs.glossary.filter((term) => term.target === language.target && items.some((text) => text.toLowerCase().includes(term.source.toLowerCase()))).slice(0, 80)
      .map(({ source, translation, note }) => ({ source, translation, note })) : [];
    const key = JSON.stringify([this.options.modelKey(), language.source, language.target, page, options?.explanation ?? null, glossary, items]);
    const version = this.cacheVersion;
    const cached = !options?.regenerate && this.options.cache.get(key);
    if (cached && !signal.aborted) return { ok: true, translations: JSON.parse(cached) as string[] };
    const result = await this.options.agent.translateBatch({
      type: "translate.batch", requestId: `translate-${++this.seq}`, items, page,
      uiLanguage: uiLanguage(),
      sourceLanguage: language.source === "auto" ? undefined : translationLanguageName(language.source),
      targetLanguage: translationLanguageName(language.target), stream: progress ? true : undefined,
      ...(glossary.length ? { glossary } : {}), ...(options?.explanation === undefined ? {} : { explanation: { context: options.explanation } }),
    }, { signal, progress });
    if (result.ok && !signal.aborted && version === this.cacheVersion && key.length < 24_000) {
      const cache = this.options.cache;
      if (cache.size >= CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, JSON.stringify(result.translations));
    }
    return result;
  }

  layout(): void {
    if (this.panel || this.selection) this.publish();
    this.scheduleViewport();
  }

  private publish(): void {
    const panel = this.panel;
    if (panel) {
      const { tabId, token, anchor } = panel;
      const { detected, source, target, display } = this.settings(tabId);
      const { hover, hoverKey } = this.options.preferences();
      const contents = this.options.tabs.tab(tabId)?.view.webContents;
      const canTranslatePage = Boolean(contents && this.options.tabs.pageViewPaints(tabId) && this.canTranslate(contents));
      const hasSite = Boolean(contents && !contents.isDestroyed() && isWebUrl(contents.getURL()));
      const prefs = this.options.preferences();
      this.options.publish({ kind: "page", tabId, token, options: { source, target, display }, canTranslatePage, detected, hover, hoverKey,
        hasSite, pending: this.navigating(tabId), siteRule: hasSite && contents ? translationSiteRule(contents.getURL(), prefs) : "default", autoTranslate: prefs.autoTranslate,
        job: this.stateOf(tabId) ?? null, hasHover: this.hoverResults.has(tabId) }, anchor);
      return;
    }
    const selection = this.selection;
    if (!selection) { this.options.publish(null); return; }
    const { tabId, token, snapshot, target, phase, translation, error, host, sourceLanguage, view } = selection;
    const bounds = this.options.bounds();
    const scale = host.isDestroyed() ? 1 : host.getZoomFactor();
    const x = bounds.x + scale * snapshot.x;
    const anchor = { right: x, left: x + (phase === "tool" ? 0 : 4),
      top: bounds.y + scale * (snapshot.top + snapshot.bottom) / 2 + (phase === "tool" ? -6 : 4), above: bounds.y + scale * snapshot.top };
    this.options.publish(phase === "tool" ? { kind: "selection-tool", tabId, token } :
      { kind: "selection-card", tabId, token, text: snapshot.text, sourceLanguage, target, view, phase, translation, error }, anchor);
  }
}
