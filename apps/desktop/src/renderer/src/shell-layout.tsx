// The shell's own geometry, as the main process reports it: the tab layout, the window's
// full-screen and caption-overlay state, the sidebar width the main process animates, and the edge
// drag that sets it. Every width here must match LAYOUT and the main process's contentBounds math.

import { useEffect, useRef, useState, type RefObject } from "react";
import { clampPanelWidth, LAYOUT, maxPanelWidth, type LayoutState, type TabLayout } from "../../shared/ipc";
import { t } from "./ui-text";
import type { Overlay } from "./shell-overlay";

const PANEL_RESIZER_WIDTH = 9;

export interface PanelDrag { startX: number; startWidth: number; width: number; frame: number | null }

export function useShellLayout({ closeOverlay, chatTriggerRef, overlayRef }: {
  closeOverlay: (restore?: boolean) => void;
  /** The toolbar's chat toggle, which takes focus when the main process hides the panel. */
  chatTriggerRef: RefObject<HTMLButtonElement | null>;
  overlayRef: RefObject<Overlay>;
}) {
  const [temporary, setTemporary] = useState(true);
  const [tabLayout, setTabLayout] = useState<TabLayout>("horizontal");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [showFullUrls, setShowFullUrls] = useState(false);
  const [showBookmarksBar, setShowBookmarksBar] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [windowControlsOverlay, setWindowControlsOverlay] = useState(false);
  const [requestedPanelWidth, setPanelWidth] = useState<number>(LAYOUT.sidebarWidth);
  const [panelMaxWidth, setPanelMaxWidth] = useState(() => maxPanelWidth(window.innerWidth, 0));
  const [historyColumnWidth, setHistoryColumnWidth] = useState(300);
  const [panelVisible, setPanelVisible] = useState(true);
  const [panelFloating, setPanelFloating] = useState(false);
  /** Sidebar width the main process currently applies (0 while hidden); animated on show/hide. */
  const [panelSidebarWidth, setPanelSidebarWidth] = useState<number>(LAYOUT.sidebarWidth);
  const [panelDragging, setPanelDragging] = useState(false);
  const panelVisibleRef = useRef(panelVisible);
  const drag = useRef<PanelDrag | null>(null);
  const panelWidth = clampPanelWidth(requestedPanelWidth, panelMaxWidth);
  const panelMinWidth = Math.min(LAYOUT.sidebarMinWidth, panelMaxWidth);

  useEffect(() => {
    let useInitial = true;
    const sync = (state: LayoutState) => {
      setTemporary(state.temporary);
      setTabLayout(state.tabLayout);
      setRailCollapsed(state.railCollapsed);
      setShowFullUrls(state.showFullUrls);
      setShowBookmarksBar(state.showBookmarksBar);
      setFullScreen(state.fullScreen);
      setWindowControlsOverlay(state.windowControlsOverlay);
      setHistoryColumnWidth(state.historyColumnWidth);
      setPanelMaxWidth(state.panelMaxWidth);
      if (!drag.current) setPanelWidth(state.panelWidth);
      setPanelSidebarWidth(state.panelSidebarWidth);
      if (!state.panelVisible && panelVisibleRef.current) {
        if (overlayRef.current === "taskHistory") closeOverlay(false);
        if (document.activeElement?.closest(".sidebar, .panel-resizer")) chatTriggerRef.current?.focus({ preventScroll: true });
      }
      panelVisibleRef.current = state.panelVisible;
      setPanelVisible(state.panelVisible);
      setPanelFloating(state.panelFloating);
    };
    const off = window.piBrowser.shell.onLayoutChanged((state) => { useInitial = false; sync(state); });
    void window.piBrowser.shell.layout().then((state) => { if (useInitial) sync(state); });
    return () => { useInitial = false; off(); };
  }, [chatTriggerRef, closeOverlay, overlayRef]);

  useEffect(() => {
    document.body.classList.toggle("panel-dragging", panelDragging);
    return () => document.body.classList.remove("panel-dragging");
  }, [panelDragging]);

  useEffect(() => () => {
    if (drag.current?.frame !== null && drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
  }, []);

  const finishPanelDrag = (width?: number) => {
    const current = drag.current;
    if (!current) return;
    current.width = clampPanelWidth(width ?? current.width, panelMaxWidth);
    setPanelWidth(current.width);
    if (current.frame !== null) cancelAnimationFrame(current.frame);
    drag.current = null;
    setPanelDragging(false);
    void window.piBrowser.shell.setPanelWidth(current.width);
  };

  return {
    temporary, tabLayout, railCollapsed, showFullUrls, showBookmarksBar, fullScreen, windowControlsOverlay,
    historyColumnWidth, setHistoryColumnWidth, panelMaxWidth, panelWidth, panelMinWidth, panelSidebarWidth,
    panelVisible, panelFloating, panelVisibleRef, panelDragging, setPanelDragging, drag, setPanelWidth, finishPanelDrag,
  };
}

/** The sidebar's edge drag: the width follows the pointer until release, and the keyboard steps it. */
export function PanelResizer({ sidebarWidth, panelWidth, panelMinWidth, panelMaxWidth, dragging, dragRef, onWidth, onDragging, onFinish }: {
  sidebarWidth: number;
  panelWidth: number;
  panelMinWidth: number;
  panelMaxWidth: number;
  dragging: boolean;
  dragRef: RefObject<PanelDrag | null>;
  /** Applies a width while dragging; the main process is told at the drag's own cadence. */
  onWidth: (width: number) => void;
  onDragging: (dragging: boolean) => void;
  onFinish: (width?: number) => void;
}) {
  return (
    <div
      className={`panel-resizer ${dragging ? "dragging" : ""}`}
      role="separator"
      tabIndex={0}
      aria-label={t("调整 AI 助手宽度", "Resize the AI assistant")}
      aria-orientation="vertical"
      aria-controls="agent-sidebar"
      aria-valuemin={panelMinWidth}
      aria-valuemax={panelMaxWidth}
      aria-valuenow={panelWidth}
      aria-valuetext={t(`${panelWidth} 像素`, `${panelWidth} px`)}
      style={{ right: sidebarWidth - PANEL_RESIZER_WIDTH, touchAction: "none" }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        const step = 50;
        const width = event.key === "ArrowLeft" ? clampPanelWidth(panelWidth + step, panelMaxWidth)
          : event.key === "ArrowRight" ? clampPanelWidth(panelWidth - step, panelMaxWidth) : null;
        if (width === null) return;
        event.preventDefault();
        onWidth(width);
        void window.piBrowser.shell.setPanelWidth(width);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        // Pointer capture doesn't require focus. Leave focus where it was so a drag cannot
        // leave the keyboard highlight on the divider (or take focus from the composer).
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        // Capture keeps the drag in the shell even across the native page boundary.
        dragRef.current = { startX: event.clientX, startWidth: panelWidth, width: panelWidth, frame: null };
        onDragging(true);
      }}
      onPointerMove={(event) => {
        const current = dragRef.current;
        if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        current.width = clampPanelWidth(current.startWidth + current.startX - event.clientX, panelMaxWidth);
        onWidth(current.width);
        // Match the native page to the same render cadence as the shell instead of a 25fps timer.
        if (current.frame === null) {
          current.frame = requestAnimationFrame(() => {
            current.frame = null;
            if (dragRef.current === current) void window.piBrowser.shell.setPanelWidth(current.width);
          });
        }
      }}
      onPointerUp={(event) => {
        const current = dragRef.current;
        if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        onFinish(current.startWidth + current.startX - event.clientX);
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => onFinish()}
      onLostPointerCapture={() => onFinish()}
    />
  );
}
