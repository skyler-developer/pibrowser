// The blank new tab's idle mark: it hops and turns until the reader starts working on the page, and
// stays at rest on that tab afterwards.

import { useEffect, useRef, useState, type RefObject } from "react";

export interface NewTabMark {
  markRef: RefObject<HTMLImageElement | null>;
  /** The mark has settled on this tab; it no longer animates. */
  markSettled: boolean;
}

export function useNewTabMark({ newTabEmpty, tabId }: {
  /** Nothing is on screen yet, so the mark is the surface's only content. */
  newTabEmpty: boolean;
  tabId: string | undefined;
}): NewTabMark {
  /** The tab whose idle mark the user has settled; the mark stays at rest on that tab only. */
  const [settledMarkTab, setSettledMarkTab] = useState<string>();
  const markRef = useRef<HTMLImageElement>(null);
  const markSettled = settledMarkTab === tabId;

  // Any key or pointer press on the page counts as the user starting to work: the mark listens for the
  // first one only while it is idle on this tab.
  useEffect(() => {
    if (!newTabEmpty || markSettled) return;
    // The pose in flight is kept as an inline style first: the settled class removes the keyframes,
    // which would otherwise snap the mark to rest.
    const settle = () => {
      const mark = markRef.current;
      if (mark) mark.style.transform = getComputedStyle(mark).transform;
      setSettledMarkTab(tabId);
    };
    document.addEventListener("pointerdown", settle, true);
    document.addEventListener("keydown", settle, true);
    return () => {
      document.removeEventListener("pointerdown", settle, true);
      document.removeEventListener("keydown", settle, true);
    };
  }, [newTabEmpty, markSettled, tabId]);

  useEffect(() => {
    const mark = markRef.current;
    if (!markSettled || !mark || !mark.style.transform) return;
    // The pose is read once so it is the current style, not only a pending one, when the move starts.
    void getComputedStyle(mark).transform;
    mark.style.transition = "transform 640ms cubic-bezier(.4, 0, .2, 1)";
    mark.style.transform = "none";
  }, [markSettled, tabId]);

  return { markRef, markSettled };
}
