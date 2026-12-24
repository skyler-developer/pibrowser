import { platformShortcuts } from "../../shared/shortcuts";

// Host-platform facts the renderer uses for shortcut hints and OS-specific labels. Electron reports
// the desktop platform through navigator.platform: macOS uses Command/⌘, Windows and Linux Ctrl.
const platform = typeof navigator === "undefined" ? "" : navigator.platform;

export const IS_MAC = platform.startsWith("Mac");

/** Primary shortcut modifier as printed in labels: ⌘ on macOS, Ctrl+ elsewhere. */
export const MOD_KEY = IS_MAC ? "⌘" : "Ctrl+";
/** Shift plus the primary modifier in macOS's ⇧⌘ order (Ctrl+Shift+ elsewhere). */
export const SHIFT_MOD_KEY = IS_MAC ? "⇧⌘" : "Ctrl+Shift+";
/** Shift plus the primary modifier in macOS's ⌘⇧ order (Ctrl+Shift+ elsewhere). */
export const MOD_SHIFT_KEY = IS_MAC ? "⌘⇧" : "Ctrl+Shift+";

/** The key that selects the next/previous tab: Ctrl+Tab on every desktop platform. */
export const TAB_CYCLE_KEYS = IS_MAC ? "⌃⇥ / ⌃⇧⇥" : "Ctrl+Tab / Ctrl+Shift+Tab";

const pageShortcuts = platformShortcuts(IS_MAC);
export const HISTORY_SHORTCUT = pageShortcuts.history;
export const DOWNLOADS_SHORTCUT = pageShortcuts.downloads;
export const CAPTURE_SHORTCUT = pageShortcuts.capture;
