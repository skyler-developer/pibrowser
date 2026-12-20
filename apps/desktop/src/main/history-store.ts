// Browser history (matrix H1): the visits behind the omnibox dropdown (D4) and, later, the
// history page (H2). Stored as one JSON file, newest first, capped FIFO.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  visitedAt: string;
}

/** A visit from another browser, before it has an id. */
export interface HistorySeed {
  url: string;
  title: string;
  visitedAt: string;
}

/** Same cap as the task history (PRD §10 decision): keep the newest N, drop the rest. */
const MAX_ENTRIES = 500;
/** Re-visiting the same URL within this window updates the entry instead of adding one. */
const DEDUPE_WINDOW_MS = 30_000;

export class HistoryStore {
  private entries: HistoryEntry[] = [];
  private nextId = 1;
  private loaded = false;
  /** The file exists but could not be read or moved aside; never write over it in this session. */
  private fileUnreadable = false;
  private readonly userData: string;

  constructor(userData: string) {
    this.userData = userData;
  }

  private get file(): string {
    return join(this.userData, "history.json");
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.file)) return;
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch {
      // A file that exists but cannot be read (a lock, a permission problem) may be readable again
      // next launch: show an empty history now and never write over what we could not read.
      this.fileUnreadable = true;
      return;
    }
    try {
      const parsed = JSON.parse(raw) as { entries?: HistoryEntry[]; nextId?: number };
      this.entries = parsed.entries ?? [];
      this.nextId = parsed.nextId ?? Math.max(0, ...this.entries.map((entry) => entry.id)) + 1;
    } catch {
      // A truncated or hand-corrupted file is moved aside like settings.json instead of being
      // overwritten on the next visit, so whatever a repair could still recover stays on disk.
      try { renameSync(this.file, `${this.file}.corrupt`); } catch { this.fileUnreadable = true; }
      this.entries = [];
    }
  }

  private persist(): void {
    if (this.fileUnreadable) return;
    mkdirSync(this.userData, { recursive: true });
    // Write through a temp file + rename: a crash mid-write leaves the previous history instead of
    // a truncated file that load() would treat as empty.
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ entries: this.entries, nextId: this.nextId }));
    renameSync(temporary, this.file);
  }

  /** Records a visit; called when a page finishes loading (title is final by then). */
  record(url: string, title: string): void {
    if (!/^https?:/i.test(url)) return;
    this.load();
    const now = Date.now();
    const latest = this.entries[0];
    if (latest && latest.url === url && now - Date.parse(latest.visitedAt) < DEDUPE_WINDOW_MS) {
      latest.visitedAt = new Date(now).toISOString();
      if (title) latest.title = title;
      this.persist();
      return;
    }
    this.entries.unshift({ id: this.nextId++, url, title, visitedAt: new Date(now).toISOString() });
    if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
    this.persist();
  }

  /** All entries, newest first (H2 history page). */
  list(): HistoryEntry[] {
    this.load();
    return this.entries;
  }

  /** Newest-first substring match over title and URL (the omnibox dropdown's history rows). One row
   * per address, as in Chrome: a page visited several times shows once, at its newest visit. */
  search(query: string, limit = 5): HistoryEntry[] {
    this.load();
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const scored: Array<{ entry: HistoryEntry; score: number }> = [];
    const seen = new Set<string>();
    for (const entry of this.entries) {
      if (seen.has(entry.url)) continue;
      const titleHit = entry.title.toLowerCase().indexOf(needle);
      const urlHit = entry.url.toLowerCase().indexOf(needle);
      if (titleHit < 0 && urlHit < 0) continue;
      seen.add(entry.url);
      // Title prefix matches rank highest (Chrome favors typed/short prefixes), then title hits, then URL hits.
      const score = titleHit === 0 ? 3 : titleHit > 0 ? 2 : 1;
      scored.push({ entry, score });
      if (scored.length >= limit * 4) break;
    }
    return scored
      .sort((a, b) => b.score - a.score || Date.parse(b.entry.visitedAt) - Date.parse(a.entry.visitedAt))
      .slice(0, limit)
      .map((row) => row.entry);
  }

  remove(id: number): void {
    this.load();
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.id !== id);
    if (this.entries.length !== before) this.persist();
  }

  clear(): void {
    this.load();
    this.entries = [];
    this.persist();
  }

  /** Adds visits from another browser, newest first overall, keeping the cap. A visit already recorded
   * for the same page at the same time is not added twice. Returns how many of them the history now
   * holds: visits older than the cap are dropped again at once. */
  merge(seeds: HistorySeed[]): number {
    this.load();
    const known = new Set(this.entries.map((entry) => `${entry.visitedAt}|${entry.url}`));
    const imported = new Set<number>();
    for (const seed of seeds) {
      if (!/^https?:/i.test(seed.url) || !Number.isFinite(Date.parse(seed.visitedAt))) continue;
      const key = `${seed.visitedAt}|${seed.url}`;
      if (known.has(key)) continue;
      known.add(key);
      const id = this.nextId++;
      imported.add(id);
      this.entries.push({ id, url: seed.url, title: seed.title, visitedAt: seed.visitedAt });
    }
    if (!imported.size) return 0;
    this.entries.sort((a, b) => Date.parse(b.visitedAt) - Date.parse(a.visitedAt));
    if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
    this.persist();
    return this.entries.filter((entry) => imported.has(entry.id)).length;
  }
}
