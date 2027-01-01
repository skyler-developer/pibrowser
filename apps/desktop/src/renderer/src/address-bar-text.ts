// How the address bar reads an address: the compact form Chrome shows when the field is not being
// edited, the host it shows in the site-info panel, and where a modifier turns a submit into.

import type { NavigateDisposition } from "../../shared/ipc";

type Modifiers = Pick<React.KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/** Chrome's keyboard rules: ⌘-Enter opens a background tab, ⌘⇧-Enter or ⌥-Enter one in front. */
export function dispositionForKey(held: Modifiers): NavigateDisposition | undefined {
  if (held.metaKey || held.ctrlKey) return held.shiftKey ? "foreground-tab" : "new-tab";
  return held.altKey ? "foreground-tab" : undefined;
}

/** D2: unfocused shows the URL without the https:// scheme, the www. prefix and the root slash
 * (Chrome's compact form: `https://www.example.com/` shows as `example.com`); the in-shell new-tab
 * page shows an empty bar, as Chrome does. */
export function displayUrl(url: string, full: boolean): string {
  if (url === "" || url === "about:blank") return "";
  if (full) return url;
  const compact = url.replace(/^https:\/\//i, "").replace(/^(?:www\.)/i, "");
  return /^[^/]+\/$/.test(compact) ? compact.slice(0, -1) : compact;
}

export function webHostOf(url: string): string {
  try {
    const { protocol, host } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? host : "";
  } catch {
    return "";
  }
}
