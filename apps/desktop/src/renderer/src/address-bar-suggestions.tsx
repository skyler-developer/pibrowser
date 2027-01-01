// The omnibox dropdown: the rows the shell offers for the typed text, the sources they come from,
// and the native view that draws them above the page (matrix D4). Keyboard input and focus stay in
// the shell's address bar; this module owns what the dropdown shows and what a pointer on it means.

import { useEffect, useRef, useState, type RefObject } from "react";
import { t } from "./ui-text";
import { isUrlInput } from "../../shared/address";
import type { NavigateDisposition, OmniboxPopupState, OmniboxSuggestion, TabSummary } from "../../shared/ipc";
import { Icon } from "./address-bar-icons";
import { displayUrl } from "./address-bar-text";

/** A dropdown row as the shell shows it (Chrome's single-line layout, measured on Tabbit): the rows
 * for the typed text come first (search for it; open it as an address), then engine suggestions and
 * history visits, whose address follows the title in dimmed text. */
export type Row =
  | { kind: "search" | "url"; text: string }
  | { kind: "suggest"; text: string; detail?: string }
  | { kind: "history"; text: string; detail: string; url: string; id: number; tabId?: string };

/** The most rows the dropdown shows (the suggestions view accepts no more). */
const MAX_ROWS = 8;
/** How long the dropdown waits for the engine's suggestions before showing the visits alone. */
const OMNIBOX_ENGINE_WAIT_MS = 400;

/** The rows for a draft: the typed text first, then the visits, then the engine's suggestions. */
export function omniboxRows({ draft, editing, suggestions, tabs, activeTabId }: {
  draft: string | null;
  editing: boolean;
  suggestions: readonly OmniboxSuggestion[];
  tabs: readonly TabSummary[];
  activeTabId: string | undefined;
}): Row[] {
  const typed = draft?.trim() ?? "";
  if (!editing || !typed) return [];
  const rows: Row[] = [{ kind: "search", text: typed }];
  if (isUrlInput(typed)) rows.push({ kind: "url", text: typed });
  const openTabs = new Map(tabs.filter((tab) => tab.id !== activeTabId && tab.url).map((tab) => [tab.url, tab.id]));
  const history: Row[] = [];
  const engine: Row[] = [];
  for (const row of suggestions) {
    if (row.kind === "suggest") { engine.push({ kind: "suggest", text: row.text, detail: row.detail }); continue; }
    const title = row.text.trim();
    const address = row.url ?? row.text;
    const shown = displayUrl(address, false);
    history.push({
      kind: "history",
      text: title && title !== address ? title : shown,
      detail: title && title !== address ? ` - ${shown}` : "",
      url: address,
      id: row.id ?? -1,
      tabId: openTabs.get(address),
    });
  }
  // Visits come before the engine's suggestions for every input: the engine rows arrive later and
  // then only append at the bottom, never moving a row that is already on screen; pages open in
  // other tabs come after the other visits.
  const visited = history.filter((row) => row.kind === "history" && row.tabId === undefined);
  const open = history.filter((row) => row.kind === "history" && row.tabId !== undefined);
  return [...rows, ...visited, ...open, ...engine].slice(0, MAX_ROWS);
}

/** The dropdown's two sources for a draft: the visits from history and the engine's suggestions.
 * It waits for both so it appears once, in its final order, instead of showing the visits and
 * growing a moment later; a slow engine gets whatever has arrived after the wait. */
export function useOmniboxSuggestions({ draft, context, composing, dismissed, requestSeqRef, setSuggestions }: {
  draft: string | null;
  context: string;
  composing: boolean;
  dismissed: boolean;
  /** Bumped whenever the rows are replaced, so a late answer cannot publish over newer rows. */
  requestSeqRef: RefObject<number>;
  setSuggestions: (rows: OmniboxSuggestion[]) => void;
}) {
  useEffect(() => {
    if (draft === null || composing || dismissed) return;
    const seq = ++requestSeqRef.current;
    let live = true;
    let history: OmniboxSuggestion[] = [];
    let engine: OmniboxSuggestion[] = [];
    let historyDone = false;
    let engineDone = false;
    let deadlinePassed = false;
    const publish = (complete: boolean) => {
      if (!live || seq !== requestSeqRef.current || (complete && !deadlinePassed && !(historyDone && engineDone))) return;
      setSuggestions([...history, ...engine]);
    };
    // Keep both sources even when the network response wins the race.
    void window.piBrowser.omnibox.suggest(draft).then((rows) => {
      history = rows;
      historyDone = true;
      publish(true);
    }).catch(() => { historyDone = true; publish(true); });
    const timer = window.setTimeout(() => {
      void window.piBrowser.omnibox.searchSuggest(draft).then((rows) => {
        engine = rows;
        engineDone = true;
        publish(true);
      }).catch(() => { engineDone = true; publish(true); });
    }, 180);
    const wait = window.setTimeout(() => { deadlinePassed = true; publish(false); }, OMNIBOX_ENGINE_WAIT_MS);
    return () => { live = false; window.clearTimeout(timer); window.clearTimeout(wait); };
  }, [draft, context, composing, dismissed, requestSeqRef, setSuggestions]);
}

/** The bridge to the suggestions view: the rows the shell shows, and the pointer intent it reports
 * back. A report about rows the shell has since replaced is dropped instead of landing on the row
 * now at that index. */
export function useOmniboxPopupBridge({ open, list, rowsVersion, highlighted, draft, omniboxWidth, omniboxRef, inputRef, requestSeqRef, choose, removeRow, switchTab, dismissEdit, resolveBlur, pendingBlur }: {
  open: boolean;
  list: readonly Row[];
  /** The version the rows were published under; a report carries the version it rendered. */
  rowsVersion: number;
  highlighted: number;
  draft: string | null;
  omniboxWidth: number;
  omniboxRef: RefObject<HTMLDivElement | null>;
  inputRef: RefObject<HTMLInputElement | null>;
  requestSeqRef: RefObject<number>;
  choose: (row: Row, disposition?: NavigateDisposition) => void;
  removeRow: (row: Row, index: number) => void | Promise<void>;
  switchTab: (row: Row) => void;
  dismissEdit: () => void;
  resolveBlur: () => void;
  pendingBlur: RefObject<unknown>;
}) {
  const popupShown = useRef(false);
  useEffect(() => {
    if (!open) {
      if (popupShown.current) {
        popupShown.current = false;
        void window.piBrowser.shell.setOmniboxPopup(null).catch(() => undefined);
      }
      return;
    }
    const box = omniboxRef.current?.getBoundingClientRect();
    if (!box) return;
    popupShown.current = true;
    void window.piBrowser.shell.setOmniboxPopup({
      version: rowsVersion,
      rows: list.map((row) => row.kind === "history"
        ? { kind: row.kind, text: row.text, detail: row.detail, open: row.tabId !== undefined }
        : row.kind === "suggest" ? { kind: row.kind, text: row.text, detail: row.detail } : { kind: row.kind, text: row.text }),
      selected: highlighted,
      draft: draft ?? "",
      bounds: { x: box.left, y: box.bottom + 6, width: box.width },
    }).catch(() => undefined);
  }, [open, list, rowsVersion, highlighted, draft, omniboxWidth, omniboxRef]);

  // Pointer reports arrive between renders, so they are resolved against the latest rows and handlers.
  const latest = useRef({ list, rowsVersion, choose, removeRow, switchTab });
  useEffect(() => { latest.current = { list, rowsVersion, choose, removeRow, switchTab }; });
  useEffect(() => {
    // A report about rows the shell has since replaced must not land on the row now at that index.
    const current = (version: number, index: number) =>
      latest.current.rowsVersion === version ? latest.current.list[index] : undefined;
    // A pointer entering a row only freezes the rows, so a late answer cannot move the row it is about
    // to click. Hover never selects: the keyboard owns the highlighted row and the field's content,
    // and the row under the pointer is styled by the suggestions view itself (Chrome's hover state).
    const hover = window.piBrowser.shell.onOmniboxPopupHover((version) => {
      if (latest.current.rowsVersion === version) ++requestSeqRef.current;
    });
    const remove = window.piBrowser.shell.onOmniboxPopupRemove((version, index) => {
      const row = current(version, index);
      if (row) void latest.current.removeRow(row, index);
    });
    const chooseRow = window.piBrowser.shell.onOmniboxPopupChoose((version, index, disposition) => {
      const row = current(version, index);
      if (row) latest.current.choose(row, disposition);
    });
    const switchRow = window.piBrowser.shell.onOmniboxPopupSwitch((version, index) => {
      const row = current(version, index);
      if (row) latest.current.switchTab(row);
    });
    return () => { hover(); remove(); chooseRow(); switchRow(); };
  }, [requestSeqRef]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (document.activeElement === inputRef.current && event.target instanceof Node && !omniboxRef.current?.contains(event.target)) dismissEdit();
    };
    const left = () => {
      if (document.activeElement === inputRef.current) resolveBlur();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", left);
    const off = window.piBrowser.shell.onOmniboxPopupDismiss(() => {
      if (document.activeElement === inputRef.current || pendingBlur.current) dismissEdit();
    });
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", left);
      off();
    };
  }, [dismissEdit, inputRef, omniboxRef, pendingBlur, resolveBlur]);
}

/** The omnibox suggestions in their own native view (matrix D4), stacked above the page by the main
 * process. It only renders the state the shell sends and reports pointer intent back; keyboard input
 * and focus stay in the shell's address bar. The row under the pointer is a state of the row itself
 * (CSS), as in Chrome: hovering highlights it and shows a visit's remove control, but never moves
 * the keyboard's row and never changes the address field. */
export function OmniboxSuggestions() {
  const [state, setState] = useState<OmniboxPopupState | null>(null);
  const popup = window.piBrowserOmniboxPopup;
  if (!popup) throw new Error("missing omnibox popup bridge");
  useEffect(() => {
    const off = popup.onState(setState);
    popup.ready();
    return off;
  }, [popup]);
  const selectedId = state && state.selected >= 0 ? `omnibox-option-${state.selected}` : "";
  useEffect(() => {
    if (selectedId) document.getElementById(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);
  if (!state) return null;
  return (
    <div className="suggestions" role="listbox" aria-label={t("地址与搜索建议", "Address and search suggestions")}>
      {state.rows.map((row, index) => (
        <div
          key={index}
          className={`suggest-row kind-${row.kind} ${index === state.selected ? "on" : ""}`}
          role="option"
          id={`omnibox-option-${index}`}
          aria-selected={index === state.selected}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => popup.choose(state.version, index, dispositionForClick(event) ?? null)}
          onMouseEnter={() => popup.hover(state.version, index)}
        >
          <span className="suggest-icon"><Icon name={row.kind === "history" ? "history" : row.kind === "url" ? "globe" : "search"} /></span>
          <span className="suggest-text">{row.kind === "url" ? boldScheme(row.text) : row.kind === "search" ? row.text : highlight(row.text, state.draft)}</span>
          {row.detail ? <span className="suggest-detail">{highlight(row.detail, state.draft)}</span> : null}
          {row.open ? (
            <button
              className="suggest-switch"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                popup.switchTab(state.version, index);
              }}
            >
              <Icon name="tab" />
              {t("切换到这个标签页", "Switch to this tab")}
            </button>
          ) : null}
          {row.kind === "history" ? (
            <button
              className="suggest-remove"
              aria-label={t("从历史记录移除", "Remove from history")}
              title={index === state.selected
                ? t("从历史记录移除（Shift+Backspace）", "Remove from history (Shift+Backspace)")
                : t("从历史记录移除", "Remove from history")}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                popup.remove(state.version, index);
              }}
            >
              <Icon name="close" />
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

type Modifiers = Pick<React.KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/** Chrome's rules for clicking an omnibox entry: ⌘ opens a background tab, ⌘⇧ one in front, and
 * ⌥ or ⇧ a new window. */
function dispositionForClick(held: Modifiers): NavigateDisposition | undefined {
  if (held.metaKey || held.ctrlKey) return held.shiftKey ? "foreground-tab" : "new-tab";
  if (held.altKey || held.shiftKey) return "new-window";
  return undefined;
}

/** Bolds the first case-insensitive match of the query inside the row text (D4). */
function highlight(text: string, needle: string) {
  const query = needle.trim();
  if (!query) return text;
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <b>{text.slice(index, index + query.length)}</b>
      {text.slice(index + query.length)}
    </>
  );
}

/** The address row for the typed text shows its scheme in bold, as Chrome does. */
function boldScheme(url: string) {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(url)?.[0];
  return scheme ? <><b>{scheme}</b>{url.slice(scheme.length)}</> : url;
}
