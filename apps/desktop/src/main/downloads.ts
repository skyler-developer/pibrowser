// Download tracking (matrix H6): wraps DownloadItems into plain rows the renderer can show.
// The toolbar indicator and downloads tab read from here.

import { app, type Session } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isActiveDownload, type DownloadEntry, type DownloadFeedback, type DownloadState } from "../shared/ipc";
import { downloadFileName, safeFileName } from "./file-name";

const MAX_ROWS = 50;
/** How long a chosen save waits for its download before it is dropped. */
const CHOSEN_SAVE_TTL = 60_000;
type PublishFeedback = (feedback: DownloadFeedback) => void;

export class DownloadManager {
  private readonly rows = new Map<number, DownloadEntry>();
  private readonly items = new Map<number, Electron.DownloadItem>();
  private nextId = 1;
  private readonly listeners = new Set<() => void>();
  /** Per page, the download a Save Link As… / Save Image As… item started: the user has already chosen
   * `path` in a dialog. Dropped when consumed, when the page goes, or after CHOSEN_SAVE_TTL. */
  private readonly chosenSaves = new Map<number, { url: string; path: string; at: number }>();

  /** Attaches to a session; call for every session the app creates (main and temporary windows). */
  attach(session: Session, feedbackFor: (webContentsId: number, urlChain: readonly string[]) => PublishFeedback | undefined): void {
    session.on("will-download", (_event, item, contents) => {
      const urlChain = item.getURLChain();
      const publish = contents ? feedbackFor(contents.id, urlChain) : undefined;
      const chosen = contents && this.chosenSaves.get(contents.id);
      // getURL is the final address after redirects; the chain starts with the requested one.
      if (chosen && Date.now() - chosen.at >= CHOSEN_SAVE_TTL) {
        this.chosenSaves.delete(contents.id);
      } else if (chosen && urlChain.includes(chosen.url)) {
        this.chosenSaves.delete(contents.id);
        this.startTracking(item, chosen.path, publish);
        return;
      }
      // Another download from the page goes to Downloads and leaves the chosen save for its own.
      // The system Downloads folder, like Chrome's default. getPath follows the OS redirect (OneDrive,
      // localised folder names) instead of assuming ~/Downloads exists.
      this.startTracking(item, unusedPath(join(app.getPath("downloads"), safeFileName(item.getFilename()))), publish);
    });
  }

  /** The next download of `url` from `contents` (started by the caller right after) goes to `path`, where
   * the user chose to save in a dialog shown before the download. The save path is set synchronously in
   * will-download: an item left without one makes Electron show its own save dialog. */
  saveTo(url: string, contents: Electron.WebContents, path: string): void {
    if (!this.chosenSaves.has(contents.id)) {
      contents.once("destroyed", () => this.chosenSaves.delete(contents.id));
    }
    this.chosenSaves.set(contents.id, { url, path, at: Date.now() });
  }

  /** The name a save dialog offers for a web address: its last path segment, or "download". */
  static fileNameOf(url: string): string {
    return downloadFileName(url);
  }

  private startTracking(item: Electron.DownloadItem, target: string, publish?: PublishFeedback): void {
    const id = this.nextId++;
    const row: DownloadEntry = {
      id,
      filename: item.getFilename(),
      url: item.getURL(),
      state: "progressing",
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      savePath: "",
      startedAt: new Date().toISOString(),
    };
    try {
      mkdirSync(dirname(target), { recursive: true });
    } catch (error) {
      // A save folder that cannot be created must not throw out of the will-download listener: the
      // item keeps its path and shows up as an interrupted download in the list below.
      console.warn(`[downloads] could not create ${dirname(target)}:`, error);
    }
    item.setSavePath(target);
    row.savePath = target;
    this.rows.set(id, row);
    this.items.set(id, item);
    const update = () => {
      row.receivedBytes = item.getReceivedBytes();
      row.totalBytes = item.getTotalBytes();
      row.state = stateOf(item);
      this.notify();
    };
    item.on("updated", update);
    item.once("done", (_e, state) => {
      row.state = state;
      row.savePath = item.getSavePath();
      this.items.delete(id);
      this.trim();
      this.notify();
      publish?.({ state: row.state, filename: basename(row.savePath || target) });
    });
    this.trim();
    this.notify();
    publish?.({ state: "started", filename: basename(target) });
  }

  list(): DownloadEntry[] {
    return [...this.rows.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  }

  get(id: number): DownloadEntry | undefined {
    return this.rows.get(id);
  }

  /** Removing records never changes files or stops active downloads. */
  remove(id: number): void {
    const row = this.rows.get(id);
    if (row && !isActiveDownload(row.state) && this.rows.delete(id)) this.notify();
  }

  clearFinished(): void {
    for (const [id, row] of this.rows) {
      if (!isActiveDownload(row.state)) this.rows.delete(id);
    }
    this.notify();
  }

  /** Pause/resume/cancel live items; open/show completed files (done in ShellApp for shell access). */
  control(id: number, action: "pause" | "resume" | "cancel"): void {
    const item = this.items.get(id);
    if (!item) return;
    if (action === "pause") item.pause();
    if (action === "resume" && item.canResume()) item.resume();
    if (action === "cancel") item.cancel();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private trim(): void {
    if (this.rows.size <= MAX_ROWS) return;
    const oldest = this.list().filter((row) => !isActiveDownload(row.state)).slice(Math.max(0, MAX_ROWS - this.items.size));
    for (const row of oldest) this.rows.delete(row.id);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function stateOf(item: Electron.DownloadItem): DownloadState {
  if (item.isPaused()) return "paused";
  return "progressing";
}

/** A file already in the folder makes the new one "name (n).ext", extension kept. */
function unusedPath(target: string): string {
  for (let n = 1; existsSync(target); n++) target = join(dirname(target), basename(target).replace(/(\.[^.]*)?$/, ` (${n})$1`));
  return target;
}
