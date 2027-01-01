// The popover the shell draws over its own surfaces: which one is open, the focus it must hand
// back when it closes, and the visual copy the history drawer keeps during its exit. Pages that
// replace the page area are internal-page tabs instead.

import { useCallback, useEffect, useRef, useState } from "react";

export type Overlay = "none" | "taskHistory";

const HISTORY_EXIT_MS = 160;

export function useShellOverlay() {
  const [overlay, setOverlay] = useState<Overlay>("none");
  const [historyLeaving, setHistoryLeaving] = useState(false);
  const overlayRef = useRef<Overlay>("none");
  const returnFocus = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const historyExitTimer = useRef<number | null>(null);

  const cancelHistoryExit = useCallback(() => {
    if (historyExitTimer.current !== null) window.clearTimeout(historyExitTimer.current);
    historyExitTimer.current = null;
    setHistoryLeaving(false);
  }, []);

  const openOverlay = useCallback((next: Exclude<Overlay, "none">, trigger?: HTMLElement | null) => {
    if (overlayRef.current === next) return;
    cancelHistoryExit();
    const focused = trigger ?? document.activeElement;
    // Capture at the action, before the child has focused itself.
    if (focused instanceof HTMLElement && focused !== document.body && !focused.closest('.settings, .history')) {
      returnFocus.current = focused;
    } else if (overlayRef.current === "none") {
      returnFocus.current = null;
    }
    restoreFocus.current = false;
    overlayRef.current = next;
    setOverlay(next);
  }, [cancelHistoryExit]);

  const closeOverlay = useCallback((restore = true) => {
    const current = overlayRef.current;
    if (current === "none") return;
    restoreFocus.current = restore;
    overlayRef.current = "none";
    setOverlay("none");
    if (current !== "taskHistory") return;
    cancelHistoryExit();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Keep only a visual copy during exit. The underlying panel is interactive and focus returns now.
    setHistoryLeaving(true);
    historyExitTimer.current = window.setTimeout(() => {
      historyExitTimer.current = null;
      setHistoryLeaving(false);
    }, HISTORY_EXIT_MS);
  }, [cancelHistoryExit]);

  useEffect(() => () => {
    if (historyExitTimer.current !== null) window.clearTimeout(historyExitTimer.current);
  }, []);

  return { overlay, overlayRef, returnFocus, restoreFocus, historyLeaving, openOverlay, closeOverlay };
}
