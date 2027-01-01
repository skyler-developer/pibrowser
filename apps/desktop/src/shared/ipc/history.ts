// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

/** A browser-history row (H2 history page). */
export interface HistoryVisit {
  id: number;
  url: string;
  title: string;
  visitedAt: string;
}

export interface BrowserHistoryApi {
  /** Opens the history tab or focuses the existing one; resolves its tab id. */
  openTab(): Promise<string>;
  list(): Promise<HistoryVisit[]>;
  remove(id: number): Promise<void>;
  clear(): Promise<void>;
  /** ⌘R on the history tab with the given id: the list is read again. */
  onReload(listener: (tabId: string) => void): () => void;
}

/** A saved page. `parentId` is the folder it lives in, or null for the bookmarks bar itself. */
export interface BookmarkNode {
  kind: "bookmark";
  id: number;
  title: string;
  url: string;
  /** Favicon captured when the bookmark was created; null for entries saved before icons existed. */
  favicon: string | null;
  createdAt: string;
  parentId: number | null;
}

/** A folder on the bookmarks bar or inside another folder. */
export interface BookmarkFolder {
  kind: "folder";
  id: number;
  title: string;
  createdAt: string;
  parentId: number | null;
}

export type BookmarkEntry = BookmarkNode | BookmarkFolder;

export interface BookmarksApi {
  list(): Promise<BookmarkEntry[]>;
  /** Adds a page to the bookmarks bar; adding the same URL twice updates the title and icon instead of duplicating. */
  add(title: string, url: string, favicon?: string | null): Promise<void>;
  /** Removes a page, or a folder together with everything inside it. */
  remove(id: number): Promise<void>;
  /** Opens a folder's pages as a native menu below a point of the window (CSS pixels). `onlyIds`
   * narrows a `null` folder (the bar) to the given root entries, for the bar's overflow menu. */
  popupFolder(id: number | null, x: number, y: number, onlyIds?: number[]): Promise<void>;
  /** Opens the native context menu of one bar entry at a point of the window (CSS pixels). */
  popupItemMenu(id: number, x: number, y: number): Promise<void>;
  onChanged(listener: (bookmarks: BookmarkEntry[]) => void): () => void;
}

export type DownloadState = "progressing" | "paused" | "completed" | "cancelled" | "interrupted";

/** A download row shared by the toolbar indicator and the downloads tab. */
export interface DownloadEntry {
  id: number;
  filename: string;
  url: string;
  state: DownloadState;
  receivedBytes: number;
  totalBytes: number;
  savePath: string;
  startedAt: string;
}

export function isActiveDownload(state: DownloadState): boolean {
  return state === "progressing" || state === "paused";
}

export type DownloadAction = "pause" | "resume" | "cancel" | "open" | "show" | "copyLink" | "remove";

/** A download milestone sent to the window that started the download. */
export interface DownloadFeedback {
  state: "started" | "completed" | "cancelled" | "interrupted";
  filename: string;
}

export interface DownloadsApi {
  openTab(): Promise<string>;
  openFolder(): Promise<void>;
  clearFinished(): Promise<void>;
  list(): Promise<DownloadEntry[]>;
  action(id: number, action: DownloadAction): Promise<void>;
  onChanged(listener: (downloads: DownloadEntry[]) => void): () => void;
  onFeedback(listener: (feedback: DownloadFeedback) => void): () => void;
  onReload(listener: (tabId: string) => void): () => void;
}
