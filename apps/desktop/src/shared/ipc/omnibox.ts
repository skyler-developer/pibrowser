// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { NavigateDisposition } from "./tabs";

/** One row of the omnibox dropdown (matrix D4): a visit from history or a search suggestion. */
export interface OmniboxSuggestion {
  kind: "history" | "suggest";
  /** The text shown first in the row; for history rows this is the title (or URL when untitled). */
  text: string;
  /** Dimmed text shown after `text`, as Chrome does for the first engine suggestion ("Microsoft Bing 搜索"). */
  detail?: string;
  /** History rows: the URL to navigate to and the entry id (for hover-X / Shift-Backspace removal). */
  url?: string;
  id?: number;
}

export interface OmniboxApi {
  /** History matches only, answered without network so the dropdown opens instantly. */
  suggest(query: string): Promise<OmniboxSuggestion[]>;
  /** The search engine's suggestions; arrives a moment later and is merged into the dropdown. */
  searchSuggest(query: string): Promise<OmniboxSuggestion[]>;
  /** Removes one history entry (hover-X on a row, or Shift-Backspace on the selected row). */
  removeHistory(id: number): Promise<void>;
}

/** One row of the omnibox suggestions view: what the shell shows, without navigation targets. The
 * shell adds the two rows for the typed text itself: `search` (search for it) and, when it reads as
 * an address, `url` (open it). */
export interface OmniboxPopupRow {
  kind: "search" | "url" | "history" | "suggest";
  text: string;
  /** Dimmed text after `text`: the engine description of the first suggestion, or the address of a
  * titled history row. */
  detail?: string;
  /** History rows whose address is open in another tab offer a button that switches to that tab. */
  open?: boolean;
}

/** The omnibox suggestions view's content. The shell owns the rows and the selection; the native view
 * only renders this state and reports pointer intent back by row index. */
export interface OmniboxPopupState {
  /** Changes whenever the rows change, so a pointer report about rows that are gone is dropped. */
  version: number;
  rows: OmniboxPopupRow[];
  /** Index of the highlighted row, -1 when none. */
  selected: number;
  /** The address-bar draft; its first occurrence in a row's text is bolded. */
  draft: string;
  /** Where the view goes, in window content coordinates (CSS pixels). */
  bounds: { x: number; y: number; width: number };
}

/** The suggestions view's bridge: it receives the shell's state and reports pointer intent. */
export interface OmniboxPopupApi {
  onState(listener: (state: OmniboxPopupState) => void): () => void;
  /** Asks for the current state once subscribed, since the first state may have arrived before that. */
  ready(): void;
  hover(version: number, index: number): void;
  choose(version: number, index: number, disposition: NavigateDisposition | null): void;
  remove(version: number, index: number): void;
  /** The row's "switch to this tab" button: the shell activates the tab whose address the row shows. */
  switchTab(version: number, index: number): void;
}
