// The permission prompt's controller (E4). The prompt itself is Chrome's: a chip in the omnibox
// (AddressBar) and a bubble in its own native view under it (PermissionPromptView), because the page views
// cover anything the shell draws below the address bar. This component renders nothing; it follows the
// shared state, places the bubble under the chip, keeps Chrome's timers (the chip loses its text after
// 12 s without the bubble and the request expires 6 s later; a decision is confirmed for 4 s), and brings
// focus back to the shell when the user closes the bubble.

import { useEffect, useRef } from "react";
import { permissionPromptStore, permissionPromptVisible, usePermissionPrompt } from "./permission-prompt-store";

/** Chrome's timings for a request waiting without its bubble and for the confirmation after a decision. */
export const PERMISSION_TIMING = { collapseMs: 12_000, dismissMs: 6_000, confirmationMs: 4_000 } as const;
/** Gap between the omnibox row and the bubble. */
const BUBBLE_GAP = 6;

function clearTimers(timers: { collapse?: number; dismiss?: number; confirmation?: number }): void {
  for (const key of ["collapse", "dismiss", "confirmation"] as const) {
    if (timers[key] !== undefined) window.clearTimeout(timers[key]);
    timers[key] = undefined;
  }
}

export function PermissionPrompt() {
  const state = usePermissionPrompt();
  const { request, bubbleOpen, collapsed, confirmation, hoverCount } = state;
  const visible = permissionPromptVisible(state);
  /** The request whose bubble the main process is showing, or null. */
  const shown = useRef<number | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const timers = useRef<{ collapse?: number; dismiss?: number; confirmation?: number }>({});

  useEffect(() => {
    const api = window.piBrowser.permissions;
    const offRequest = api.onRequest((next) => {
      // Captured before the bubble takes focus, so focus can return to what the user was doing.
      if (!permissionPromptStore.getSnapshot().request) {
        previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      permissionPromptStore.receive(next);
    });
    const offCancel = api.onCancel((id) => permissionPromptStore.cancelled(id));
    const offClosed = api.onBubbleClosed(({ id, decision }) => {
      // A decided request ends with the page focused (the main process does that); a bubble the user closed
      // ends with the shell focused, and the element the user had before returns.
      restoreFocus.current = !decision && shown.current === id;
      shown.current = null;
      permissionPromptStore.bubbleClosed(id, decision);
    });
    return () => {
      offRequest();
      offCancel();
      offClosed();
    };
  }, []);

  // The bubble follows the chip: it is placed under the chip when the request's tab is active, moved when the
  // layout changes, and removed otherwise (another tab is active, the address bar took focus, or the chip was
  // clicked). Measurements must follow every layout change, so this runs after each render while a request waits.
  useEffect(() => {
    const api = window.piBrowser.permissions;
    const id = request?.id;
    if (id === undefined || !visible || !bubbleOpen) {
      // Another tab is active, the address bar took focus, the chip was clicked, or the request is over.
      if (shown.current !== null) {
        shown.current = null;
        api.closeBubble();
      }
      return;
    }
    const chip = document.querySelector<HTMLElement>(".permission-chip");
    if (!chip) return;
    const bounds = chip.getBoundingClientRect();
    if (shown.current === id) api.moveBubble(bounds.left, bounds.bottom + BUBBLE_GAP);
    else {
      shown.current = id;
      void api.openBubble(id, bounds.left, bounds.bottom + BUBBLE_GAP).catch(() => {
        if (shown.current === id) shown.current = null;
      });
    }
  });

  useEffect(() => {
    const pending = timers.current;
    clearTimers(pending);
    const id = request?.id;
    if (id === undefined) return;
    if (confirmation) {
      pending.confirmation = window.setTimeout(() => permissionPromptStore.cancelled(id), PERMISSION_TIMING.confirmationMs);
    } else if (visible && !bubbleOpen) {
      // Chrome keeps a dismissed bubble's request answerable from the chip, first with its text, then as an icon.
      if (collapsed) pending.dismiss = window.setTimeout(() => void window.piBrowser.permissions.dismiss(id, "ignored"), PERMISSION_TIMING.dismissMs);
      else {
        pending.collapse = window.setTimeout(() => {
          permissionPromptStore.collapse();
          pending.dismiss = window.setTimeout(() => void window.piBrowser.permissions.dismiss(id, "ignored"), PERMISSION_TIMING.dismissMs);
        }, PERMISSION_TIMING.collapseMs);
      }
    }
    return () => clearTimers(pending);
  }, [request, visible, bubbleOpen, collapsed, confirmation, hoverCount]);

  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const frame = requestAnimationFrame(() => {
      const target = previousFocus.current;
      // Never steal focus if the user already moved to a different shell control.
      if (document.activeElement !== document.body && document.activeElement !== document.documentElement) return;
      if (target?.isConnected && target !== document.body && target !== document.documentElement && !target.closest("[inert]") && !target.matches(":disabled")) target.focus({ preventScroll: true });
      else {
        const surface = document.querySelector<HTMLElement>(".settings:not([hidden]) .settings-search input, .visits-page:not([hidden]) .visits-search input, .downloads-page:not([hidden]) .downloads-search input, .extensions-page:not([hidden]) .extensions-header button, .history-head button");
        (surface ?? document.querySelector<HTMLElement>(".browser-menu-trigger"))?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [request, bubbleOpen]);

  return null;
}
