// Bookmarks (matrix H4/H5): pages and folders persisted to userData. The bar shows the root entries
// (`parentId` null); a folder holds pages or other folders. Electron-free so node:test can drive it.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BookmarkEntry, BookmarkFolder, BookmarkNode } from "../shared/ipc";

/** Bookmark icons live in bookmarks.json, which is read whole at launch and rewritten on every
 * change. A page-declared data: icon is kept only when it is an image within the 256 KB the favicon
 * store allows (as a base64 data: URL), a web address stays a URL of bounded length, and anything
 * else is dropped. */
const MAX_FAVICON_CHARS = 350_000;
const MAX_FAVICON_URL_CHARS = 8 * 1024;
/** Total icon characters kept across the whole file, so the JSON cannot grow without bound. Icons
 * beyond it are dropped from the oldest entries first and the bar falls back to its own placeholder. */
const MAX_TOTAL_FAVICON_CHARS = 4 * 1024 * 1024;

/** SVG markup that can act when a document loads it: script, event-handler attributes, foreignObject
 * or a javascript: URL. The favicon store applies the same rule to the SVG it fetches. */
export function isActiveSvg(markup: string): boolean {
  return /<script[\s>]|<foreignObject[\s>]|\son[a-z]+\s*=|javascript:/i.test(markup);
}

/** The icon a bookmark file may keep, or null when the value is not one. A data: image must be
 * within the size limit, and an SVG data: URL may not carry active content. */
export function cleanBookmarkFavicon(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  if (value.startsWith("data:image/")) {
    if (value.length > MAX_FAVICON_CHARS) return null;
    if (/^data:image\/svg\+xml(?:[;,]|$)/i.test(value)) {
      const comma = value.indexOf(",");
      if (comma < 0) return null;
      const header = value.slice(0, comma);
      let markup: string;
      try {
        markup = /;base64(?:;|$)/i.test(header) ? Buffer.from(value.slice(comma + 1), "base64").toString("utf8") : decodeURIComponent(value.slice(comma + 1));
      } catch {
        return null;
      }
      if (isActiveSvg(markup)) return null;
    }
    return value;
  }
  if (/^https?:\/\//i.test(value)) return value.length <= MAX_FAVICON_URL_CHARS ? value : null;
  return null;
}

/** A bookmark tree to add in one go, in display order; `createdAt` is an ISO date or omitted for "now". */
export type ImportedBookmark =
  | { kind: "bookmark"; title: string; url: string; createdAt?: string }
  | { kind: "folder"; title: string; createdAt?: string; children: ImportedBookmark[] };

export class BookmarkStore {
  private entries: BookmarkEntry[] = [];
  private nextId = 1;
  private loaded = false;
  /** The file exists but could not be read or moved aside; never write over it in this session. */
  private fileUnreadable = false;
  private readonly listeners = new Set<() => void>();
  private readonly userData: string;

  constructor(userData: string) {
    this.userData = userData;
  }

  private get file(): string {
    return join(this.userData, "bookmarks.json");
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
      // next launch: show an empty bookmark bar now and never write over what we could not read.
      this.fileUnreadable = true;
      return;
    }
    try {
      const parsed = JSON.parse(raw) as {
        entries?: Array<{ id?: number; title?: string; url?: string; favicon?: string | null; createdAt?: string; parentId?: number | null; kind?: string }>;
        nextId?: number;
      };
      // Entries that do not carry the current kind field (a hand edit, an older format) are
      // dropped rather than half-defaulted into a bookmark.
      this.entries = (parsed.entries ?? []).flatMap((entry): BookmarkEntry[] => {
        if (entry.kind !== "folder" && entry.kind !== "bookmark") return [];
        const base = { id: entry.id ?? 0, title: entry.title ?? "", createdAt: entry.createdAt ?? new Date().toISOString(), parentId: entry.parentId ?? null };
        return entry.kind === "folder"
          ? [{ kind: "folder", ...base }]
          : [{ kind: "bookmark", url: entry.url ?? "", favicon: cleanBookmarkFavicon(entry.favicon), ...base }];
      });
      this.fitIcons();
      this.nextId = parsed.nextId ?? Math.max(0, ...this.entries.map((entry) => entry.id)) + 1;
    } catch {
      // A truncated or hand-corrupted file is moved aside like settings.json instead of being
      // overwritten on the next bookmark, so whatever a repair could still recover stays on disk.
      try { renameSync(this.file, `${this.file}.corrupt`); } catch { this.fileUnreadable = true; }
      this.entries = [];
    }
  }

  private persist(): void {
    // The in-memory list and its listeners keep working even when the file could not be read;
    // only the write is skipped so the unreadable file is never overwritten.
    if (!this.fileUnreadable) {
      mkdirSync(this.userData, { recursive: true });
      // Write through a temp file + rename: a crash mid-write leaves the previous bookmarks instead of
      // a truncated file that load() would treat as empty.
      const temporary = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ entries: this.entries, nextId: this.nextId }));
      renameSync(temporary, this.file);
    }
    for (const listener of this.listeners) listener();
  }

  private pages(): BookmarkNode[] {
    return this.entries.filter((entry): entry is BookmarkNode => entry.kind === "bookmark");
  }

  /** Keeps the icons inside MAX_TOTAL_FAVICON_CHARS, dropping the oldest entries' icons first. */
  private fitIcons(): void {
    let total = 0;
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (!entry || entry.kind !== "bookmark" || !entry.favicon) continue;
      total += entry.favicon.length;
      if (total > MAX_TOTAL_FAVICON_CHARS) entry.favicon = null;
    }
  }

  list(): BookmarkEntry[] {
    this.load();
    return this.entries;
  }

  /** Adds a page to the bar; adding the same URL twice, wherever it is, updates the title and icon instead of duplicating. */
  add(title: string, url: string, favicon: string | null = null): void {
    this.load();
    const icon = cleanBookmarkFavicon(favicon);
    const existing = this.pages().find((entry) => entry.url === url);
    if (existing) {
      existing.title = title;
      if (icon) existing.favicon = icon;
      this.fitIcons();
      this.persist();
      return;
    }
    this.entries.push({ kind: "bookmark", id: this.nextId++, title: title || url, url, favicon: icon, createdAt: new Date().toISOString(), parentId: null });
    this.fitIcons();
    this.persist();
  }

  /** Number of pages inside the entry: 1 for a page, or every page below a folder. */
  countPages(id: number): number {
    this.load();
    const target = this.entries.find((entry) => entry.id === id);
    if (!target) return 0;
    if (target.kind === "bookmark") return 1;
    const folderIds = new Set<number>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const entry of this.entries) {
        if (entry.kind === "folder" && entry.parentId !== null && folderIds.has(entry.parentId) && !folderIds.has(entry.id)) {
          folderIds.add(entry.id);
          grew = true;
        }
      }
    }
    return this.pages().filter((page) => page.parentId !== null && folderIds.has(page.parentId)).length;
  }

  /** Removes a page, or a folder together with every folder and page below it. */
  remove(id: number): void {
    this.load();
    const target = this.entries.find((entry) => entry.id === id);
    if (!target) return;
    const removed = new Set<number>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const entry of this.entries) {
        if (entry.parentId !== null && removed.has(entry.parentId) && !removed.has(entry.id)) {
          removed.add(entry.id);
          grew = true;
        }
      }
    }
    this.entries = this.entries.filter((entry) => !removed.has(entry.id));
    this.persist();
  }

  /** Adds a tree below the bar, keeping folder structure and order. A page whose URL is already
   * bookmarked anywhere is skipped, and a folder that already exists under the same parent is reused,
   * so importing twice adds nothing the second time. */
  importTree(items: ImportedBookmark[]): { added: number; folders: number; skipped: number } {
    this.load();
    const urls = new Set(this.pages().map((page) => page.url));
    const result = { added: 0, folders: 0, skipped: 0 };
    const createdAt = new Date().toISOString();
    const walk = (children: ImportedBookmark[], parentId: number | null) => {
      for (const item of children) {
        if (item.kind === "folder") {
          const title = item.title || "文件夹";
          const existing = this.entries.find((entry): entry is BookmarkFolder => entry.kind === "folder" && entry.parentId === parentId && entry.title === title);
          if (existing) {
            walk(item.children, existing.id);
            continue;
          }
          const folder = { kind: "folder" as const, id: this.nextId++, title, createdAt: item.createdAt ?? createdAt, parentId };
          this.entries.push(folder);
          result.folders++;
          walk(item.children, folder.id);
          continue;
        }
        if (urls.has(item.url)) {
          result.skipped++;
          continue;
        }
        urls.add(item.url);
        this.entries.push({ kind: "bookmark", id: this.nextId++, title: item.title || item.url, url: item.url, favicon: null, createdAt: item.createdAt ?? createdAt, parentId });
        result.added++;
      }
    };
    walk(items, null);
    if (result.added || result.folders) this.persist();
    return result;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
