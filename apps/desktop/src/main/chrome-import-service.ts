// Runs the Chrome import for the main process: reads the profile with ./chrome-import and writes
// bookmarks, history and extensions through the stores and the extension host. Each data kind is
// reported on its own, so one unreadable file does not hide what the others imported.

import type { BrowserWindow } from "electron";
import { join } from "node:path";
import type { ChromeImportExtension, ChromeImportOptions, ChromeImportPreview, ChromeImportReport, ChromeProfile } from "../shared/ipc";
import { countBookmarks, countChromeCookies, listChromeExtensions, listChromeProfiles, readChromeBookmarks, readChromeCookies, readChromeHistory } from "./chrome-import";
import type { ChromeCookieCipher, ChromeCookieSeed } from "./chrome-import";
import type { BookmarkStore } from "./bookmarks";
import type { ChromeExtensionHost } from "./chrome-extensions";
import type { HistoryStore } from "./history-store";
import type { AppSettings } from "./settings";

/** History keeps its newest 500 visits (PRD §10 decision), so importing more would be dropped at once. */
export const HISTORY_IMPORT_LIMIT = 500;

export interface ChromeImportServiceOptions {
  /** Chrome's user data directory, or null when Chrome is not installed. */
  chromeUserDataDir(): string | null;
  bookmarks: BookmarkStore;
  history: HistoryStore;
  extensionHost(): Promise<ChromeExtensionHost>;
  /** Chrome's cookie cipher, read from the keychain or Windows Local State when the import runs; null where there is none. */
  cookieKey(chromeUserDataDir: string): Promise<ChromeCookieCipher | null>;
  /** Writes one decrypted cookie into the browser session, which encrypts it with its own key. */
  setCookie(cookie: ChromeCookieSeed): Promise<void>;
  settings(): AppSettings;
  saveSettings(settings: AppSettings): void;
}

export class ChromeImportService {
  private readonly options: ChromeImportServiceOptions;

  constructor(options: ChromeImportServiceOptions) {
    this.options = options;
  }

  /** Whether to offer the import at first launch: Chrome is installed and the offer was never answered. */
  promptPending(): boolean {
    return !this.options.settings().chromeImportPromptDismissed && this.options.chromeUserDataDir() !== null;
  }

  scan(): { profiles: ChromeProfile[]; lastProfile: string | null } {
    const dir = this.options.chromeUserDataDir();
    return dir ? listChromeProfiles(dir) : { profiles: [], lastProfile: null };
  }

  async preview(profileId: string): Promise<ChromeImportPreview> {
    const dir = this.profileDir(profileId);
    const bookmarks = readChromeBookmarks(dir);
    const counts = countBookmarks(bookmarks);
    return {
      bookmarks: counts.bookmarks,
      folders: counts.folders,
      history: (await readChromeHistory(dir, HISTORY_IMPORT_LIMIT)).length,
      // Chrome on Windows holds the cookie database locked while it runs; a count failure must not
      // hide the readable kinds behind the preview error screen.
      cookies: await countChromeCookies(dir).catch(() => 0),
      // The renderer shows names only; local directories stay between the reader and the host.
      extensions: listChromeExtensions(dir).map((extension): ChromeImportExtension => extension.status === "installable" && extension.source === "unpacked"
        ? { id: extension.id, name: extension.name, source: "unpacked", status: "installable" }
        : extension),
    };
  }

  /** Imports the selected kinds. Extensions install one by one behind the extension host's own permission
   * confirmation; declining one records it as cancelled and the next one is still offered. */
  async run(owner: BrowserWindow, profileId: string, options: ChromeImportOptions): Promise<ChromeImportReport> {
    const dir = this.profileDir(profileId);
    const profileName = this.scan().profiles.find((profile) => profile.id === profileId)?.name ?? profileId;
    const report: ChromeImportReport = {
      bookmarks: { added: 0, folders: 0, skipped: 0 },
      history: { added: 0 },
      cookies: { added: 0, expired: 0, failed: 0 },
      extensions: [],
    };
    if (options.bookmarks) {
      try {
        Object.assign(report.bookmarks, this.options.bookmarks.importTree(readChromeBookmarks(dir)));
      } catch (error) {
        report.bookmarks.error = messageOf(error);
      }
    }
    if (options.history) {
      try {
        report.history.added = this.options.history.merge(await readChromeHistory(dir, HISTORY_IMPORT_LIMIT));
      } catch (error) {
        report.history.error = messageOf(error);
      }
    }
    if (options.cookies) {
      try {
        const key = await this.options.cookieKey(this.options.chromeUserDataDir() ?? dir);
        if (!key) throw new Error("这个系统上无法读取 Chrome 的登录状态");
        const read = await readChromeCookies(dir, key);
        report.cookies.expired = read.expired;
        report.cookies.failed = read.failed;
        if (read.appBound) report.cookies.appBound = read.appBound;
        for (const cookie of read.cookies) {
          // A cookie that runs out while the import is running would be refused; count it as expired.
          if (cookie.expiresAt !== null && cookie.expiresAt <= Date.now() / 1000) {
            report.cookies.expired++;
            continue;
          }
          try {
            await this.options.setCookie(cookie);
            report.cookies.added++;
          } catch {
            // A cookie the session rejects (for example an invalid `__Host-` form) is counted, not fatal.
            report.cookies.failed++;
          }
        }
      } catch (error) {
        report.cookies.error = messageOf(error);
      }
    }
    if (options.extensions) {
      let candidates: ReturnType<typeof listChromeExtensions> = [];
      try {
        candidates = listChromeExtensions(dir);
      } catch (error) {
        report.extensionsError = messageOf(error);
      }
      if (candidates.length) {
        const host = await this.options.extensionHost();
        const installed = new Set((await host.view(true)).entries.map((entry) => entry.id));
        for (const candidate of candidates) {
          if (candidate.status === "skipped") {
            report.extensions.push({ id: candidate.id, name: candidate.name, status: "skipped", reason: candidate.reason });
            continue;
          }
          if (installed.has(candidate.id)) {
            report.extensions.push({ id: candidate.id, name: candidate.name, status: "already-installed" });
            continue;
          }
          try {
            const accepted = candidate.source === "store"
              ? await host.installFromStore(owner, candidate.id)
              : await host.installUnpacked(owner, candidate.path);
            if (accepted) installed.add(candidate.id);
            report.extensions.push({ id: candidate.id, name: candidate.name, status: accepted ? "installed" : "cancelled" });
          } catch (error) {
            const text = messageOf(error);
            report.extensions.push({ id: candidate.id, name: candidate.name, status: text.includes("已安装") ? "already-installed" : "failed", error: text });
          }
        }
      }
    }
    // The offer ends once an import ran. When every selected kind failed to be read, nothing was
    // imported, so the earlier last-import record stays as it was.
    const selected = [options.bookmarks, options.history, options.cookies, options.extensions].filter(Boolean).length;
    const errors = [report.bookmarks.error, report.history.error, report.cookies.error, report.extensionsError].filter((error) => error !== undefined).length;
    const importedAny = report.bookmarks.added + report.bookmarks.folders + report.history.added + report.cookies.added > 0
      || report.extensions.some((extension) => extension.status === "installed");
    const next = { ...this.options.settings(), chromeImportPromptDismissed: true };
    // A clean run (nothing to add, nothing failed) counts as an import; a run that only failed does not.
    if (errors < selected && (errors === 0 || importedAny)) next.lastChromeImport = { profileId, profileName, at: new Date().toISOString() };
    this.options.saveSettings(next);
    return report;
  }

  /** Records that the first-launch offer was declined; later launches do not show it again. */
  dismissPrompt(): void {
    if (this.options.settings().chromeImportPromptDismissed) return;
    this.options.saveSettings({ ...this.options.settings(), chromeImportPromptDismissed: true });
  }

  private profileDir(profileId: string): string {
    const dir = this.options.chromeUserDataDir();
    const profile = dir ? listChromeProfiles(dir).profiles.find((candidate) => candidate.id === profileId) : undefined;
    if (!dir || !profile) throw new Error("未找到该 Chrome 配置文件，请重新选择");
    return join(dir, profile.id);
  }
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 240);
}
