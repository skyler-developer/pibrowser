// The keyboard trap every modal dialog in the shell shares: Tab cycles its focusable buttons, and
// Shift+Tab goes the other way. The dialog decides what its own keys do; this only keeps focus
// inside it (UI 规范 §4).

import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/** Keeps Tab inside a dialog: the focusable buttons cycle, and the first/last one wraps. */
export function trapTabFocus(container: HTMLElement | null, event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.key !== "Tab") return;
  const focusables = [...(container?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
  if (!focusables.length) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
