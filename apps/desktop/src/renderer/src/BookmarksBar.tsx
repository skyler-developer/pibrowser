import { t } from "./ui-text";
import { useLayoutEffect, useRef, useState } from "react";
import type { BookmarkEntry } from "../../shared/ipc";

// Bookmarks bar (matrix H4/H5): a drag-free strip under the omnibox row showing the root entries in
// order, as Chrome does. A folder opens its pages in a native menu: the bar sits above the page views,
// which React cannot cover. Entries that no longer fit move into one overflow menu at the right end. An
// empty bar is never rendered: the caller hides the strip until the first bookmark exists.
const OVERFLOW_BUTTON_WIDTH = 28;

export function BookmarksBar({ bookmarks, railWidth, top }: { bookmarks: BookmarkEntry[]; railWidth: number; top: number }) {
  const barRef = useRef<HTMLDivElement>(null);
  // How many root entries fit, together with the list length it was measured for: a changed or resized
  // bar is shown in full for one layout pass, until it has been measured again.
  const [visible, setVisible] = useState<{ count: number | null; forLength: number }>({ count: null, forLength: -1 });
  const root = bookmarks.filter((entry) => entry.parentId === null);
  const measuringAll = visible.forLength !== root.length;

  // With the full list in the DOM the fit is measured before paint. A shortened list cannot say how
  // many of the hidden entries a wider bar would take, so a resized bar first asks for the full list
  // again (the observer's first firing only records that it is attached).
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (!measuringAll) {
      let attached = false;
      const observer = new ResizeObserver(() => {
        if (attached) setVisible({ count: null, forLength: -1 });
        attached = true;
      });
      observer.observe(bar);
      return () => observer.disconnect();
    }
    const limit = bar.clientWidth - 12 - OVERFLOW_BUTTON_WIDTH;
    const items = [...bar.querySelectorAll<HTMLElement>(".bookmark")];
    const firstHidden = items.findIndex((item) => item.offsetLeft + item.offsetWidth > limit);
    setVisible({ count: firstHidden >= 0 ? firstHidden : root.length, forLength: root.length });
    return undefined;
  }, [measuringAll, root.length]);

  const shown = measuringAll || visible.count === null ? root : root.slice(0, visible.count);
  const overflow = shown.length < root.length ? root.slice(shown.length) : [];

  const popupBelow = (event: React.MouseEvent<HTMLElement>, folderId: number | null, onlyIds?: number[]) => {
    const rect = event.currentTarget.getBoundingClientRect();
    void window.piBrowser.bookmarks.popupFolder(folderId, rect.left, rect.bottom, onlyIds);
  };
  const popupContextMenu = (event: React.MouseEvent<HTMLElement>, id: number) => {
    event.preventDefault();
    // The keyboard's context-menu key reports no pointer position; anchor at the entry instead.
    const atPointer = event.clientX !== 0 || event.clientY !== 0;
    const rect = event.currentTarget.getBoundingClientRect();
    void window.piBrowser.bookmarks.popupItemMenu(id, atPointer ? event.clientX : rect.left, atPointer ? event.clientY : rect.bottom);
  };

  return (
    <div className="bookmarks-bar" ref={barRef} style={{ left: railWidth, top }} role="toolbar" aria-label={t("书签栏", "Bookmarks bar")}>
      {shown.map((entry) => (
        <button
          key={entry.id}
          data-bookmark-id={entry.id}
          className={`bookmark${entry.kind === "folder" ? " bookmark-folder" : ""}`}
          data-tooltip-overflow={entry.title || (entry.kind === "bookmark" ? entry.url : t("文件夹", "Folder"))}
          aria-haspopup={entry.kind === "folder" ? "menu" : undefined}
          onClick={(event) => {
            if (entry.kind === "folder") popupBelow(event, entry.id);
            else void window.piBrowser.tabs.navigate(entry.url);
          }}
          onContextMenu={(event) => popupContextMenu(event, entry.id)}
        >
          {entry.kind === "folder" ? <FolderIcon /> : <BookmarkIcon bookmark={entry} />}
          <span className="bookmark-title" data-tooltip-label>{entry.title || (entry.kind === "bookmark" ? entry.url : t("文件夹", "Folder"))}</span>
        </button>
      ))}
      {overflow.length ? (
        <button className="bookmark bookmark-overflow" title={t("更多书签", "More bookmarks")} aria-label={t(`更多书签，共 ${overflow.length} 项`, `More bookmarks, ${overflow.length} items`)} aria-haspopup="menu"
          onClick={(event) => popupBelow(event, null, overflow.map((entry) => entry.id))}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
      ) : null}
    </div>
  );
}

function FolderIcon() {
  return (
    <svg className="bookmark-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l1.8 2H19a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5v-9Z" />
    </svg>
  );
}

/**
 * Bookmark favicon: the icon captured when the bookmark was saved, otherwise the site's
 * conventional `/favicon.ico`, otherwise a letter tile. Chrome falls back to its default favicon
 * in the same case.
 */
function BookmarkIcon({ bookmark }: { bookmark: Extract<BookmarkEntry, { kind: "bookmark" }> }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="bookmark-fallback">{letterOf(bookmark)}</span>;
  const src = bookmark.favicon || `${originOf(bookmark.url)}/favicon.ico`;
  return <img className="bookmark-icon" src={src} alt="" draggable={false} onError={() => setFailed(true)} />;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function letterOf(bookmark: Extract<BookmarkEntry, { kind: "bookmark" }>): string {
  const host = originOf(bookmark.url).replace(/^https?:\/\//, "").replace(/^www\./, "");
  return (host[0] ?? bookmark.title[0] ?? "?").toUpperCase();
}
