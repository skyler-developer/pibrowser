import { t } from "./ui-text";
import { IS_MAC } from "./platform";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isUrlInput } from "../../shared/address";
import { internalPageForUrl, type NavigateDisposition, type OmniboxPopupState, type OmniboxSuggestion, type TabSummary } from "../../shared/ipc";
import { permissionPromptStore, permissionPromptVisible, usePermissionPrompt } from "./permission-prompt-store";
import { PermissionIcon, chipText, confirmationText, primaryKind } from "./permission-text";
import { TranslationIcon } from "./TranslateBubble";

// Address bar (matrix D2–D9): URL/search input with a suggestions dropdown (history + engine
// suggestions), inline completion of the top suggestion, site-info popup, zoom indicator, and
// Chrome's reload variants. Enter navigates via the main process; editing always shows the full URL.
// The dropdown hangs into the page area, which the tab's native view covers, so it is drawn by
// OmniboxSuggestions in a native view the main process stacks above the pages.

/** A dropdown row as the shell shows it (Chrome's single-line layout, measured on Tabbit): the rows
 * for the typed text come first (search for it; open it as an address), then engine suggestions and
 * history visits, whose address follows the title in dimmed text. */
type Row =
  | { kind: "search" | "url"; text: string }
  | { kind: "suggest"; text: string; detail?: string }
  | { kind: "history"; text: string; detail: string; url: string; id: number; tabId?: string };

/** The most rows the dropdown shows (the suggestions view accepts no more). */
const MAX_ROWS = 8;
/** How long the dropdown waits for the engine's suggestions before showing the visits alone. */
const OMNIBOX_ENGINE_WAIT_MS = 400;

type AddressBarProps = {
  active?: TabSummary;
  /** All tabs of the window: a history row whose address is open in another tab offers to switch to it. */
  tabs: TabSummary[];
  showFullUrls: boolean;
  bookmarked: boolean;
  translationAllowed: boolean;
  onToggleBookmark(): void;
  /** The omnibox submitted a default (unmodified) navigation for the current tab (plain Enter, a
   * picked suggestion, or paste-and-go), before the navigation request goes out. Navigations with
   * a disposition (new-tab, foreground-tab, new-window) leave this tab alone and do not fire it. */
  onNavigateCurrentTab?(): void;
};

export function AddressBar({ active, tabs, showFullUrls, bookmarked, translationAllowed, onToggleBookmark, onNavigateCurrentTab }: AddressBarProps) {
  const url = active?.url ?? "";
  const context = `${active?.id ?? ""}:${url}`;
  const host = active?.navigationError ? "" : webHostOf(url);
  const secure = /^https:/i.test(url);
  const [edit, setEdit] = useState<{ context: string; text: string } | null>(null);
  const [translationPanel, setTranslationPanel] = useState<string | null>(null);
  const translationTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => window.piBrowser.translation.onPanel((tabId, focusTrigger) => {
    setTranslationPanel(tabId);
    if (focusTrigger) translationTrigger.current?.focus({ preventScroll: true });
  }), []);
  useEffect(() => {
    if (translationPanel === null) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && translationTrigger.current?.contains(event.target)) return;
      void window.piBrowser.translation.closePanel().catch(() => undefined);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [translationPanel]);
  const draft = edit?.context === context ? edit.text : null;
  // The rows carry a version that changes whenever they are replaced. The suggestions view reports pointer
  // intent with the version it rendered, so a report about replaced rows is dropped instead of landing
  // on a different row.
  const [rows, setRows] = useState<{ rows: OmniboxSuggestion[]; version: number }>({ rows: [], version: 0 });
  const suggestions = rows.rows;
  const setSuggestions = (next: OmniboxSuggestion[] | ((current: OmniboxSuggestion[]) => OmniboxSuggestion[])) =>
    setRows((current) => {
      const updated = typeof next === "function" ? next(current.rows) : next;
      return { rows: updated, version: updated === current.rows ? current.version : current.version + 1 };
    });
  const [selected, setSelected] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  const [inlineAllowed, setInlineAllowed] = useState(false);
  const [zoomFocused, setZoomFocused] = useState(false);
  const [siteOpen, setSiteOpen] = useState(false);
  const [zoomContext, setZoomContext] = useState<string | null>(null);
  const zoomOpen = zoomContext === context;
  const siteTrigger = useRef<HTMLButtonElement>(null);
  const zoomTrigger = useRef<HTMLButtonElement>(null);
  const zoomPanel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const omnibox = useRef<HTMLDivElement>(null);
  // Chrome's permission chip lives at the left of the omnibox while a page's request waits or is confirmed.
  const permission = usePermissionPrompt();
  const permissionVisible = permissionPromptVisible(permission);
  useEffect(() => permissionPromptStore.setActiveTab(active?.id ?? null), [active?.id]);
  // A permission request that arrives while the user is typing here shows only its chip, as Chrome's does. The
  // focused address bar alone holds the page's full address, which is not typing yet.
  const fullAddress = active?.url === "about:blank" ? "" : active?.url ?? "";
  useEffect(() => permissionPromptStore.setAddressEditing(draft !== null && draft !== fullAddress), [draft, fullAddress]);
  const ids = useId();
  const requestSeq = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const setDraft = useCallback((text: string | null) => {
    ++requestSeq.current;
    setEdit(text === null ? null : { context, text });
    setSuggestions([]);
    setSelected(null);
    setDismissed(false);
  }, [context]);
  const pendingBlur = useRef<ReturnType<typeof window.piBrowser.shell.resolveOmniboxBlur> | null>(null);
  const dismissEdit = useCallback(() => {
    input.current?.blur();
    pendingBlur.current = null;
    setDraft(null);
  }, [setDraft]);
  const resolveBlur = useCallback(() => {
    // The input and the window can both report the same native focus transfer.
    if (pendingBlur.current) return;
    const request = window.piBrowser.shell.resolveOmniboxBlur().catch(() => "other" as const);
    pendingBlur.current = request;
    void request.then((where) => {
      if (pendingBlur.current !== request) return;
      pendingBlur.current = null;
      if (where === "other") dismissEdit();
    });
  }, [dismissEdit]);
  /** Set on focus; the layout effect selects all once the full-URL value has committed. Selecting
   * inside the focus handler is too early: React re-renders with the full URL afterwards and moves
   * the caret to the end, so typing would append instead of replace. */
  const selectPending = useRef(false);
  const longPress = useRef<number | null>(null);
  const compact = displayUrl(url, showFullUrls || Boolean(active?.navigationError));
  // Focusing the bar shows the page's address as the draft; the dropdown opens once the draft differs
  // from it (Chrome does not suggest on focus either).
  const pageAddress = url === "about:blank" ? "" : url;
  const editing = draft !== null && draft !== pageAddress;

  const list = useMemo<Row[]>(() => {
    const typed = draft?.trim() ?? "";
    if (!editing || !typed) return [];
    const rows: Row[] = [{ kind: "search", text: typed }];
    if (isUrlInput(typed)) rows.push({ kind: "url", text: typed });
    const openTabs = new Map(tabs.filter((tab) => tab.id !== active?.id && tab.url).map((tab) => [tab.url, tab.id]));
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
  }, [draft, editing, suggestions, tabs, active?.id]);
  const open = editing && !composing && !dismissed && list.length > 0;

  // Inline completion (D4): the first row after the typed text fills in the rest of the field, a
  // suggestion or a visited address, and is the row highlighted until the user moves.
  const chosen = selected === null ? (list.length > 1 ? 1 : -1) : Math.min(selected, list.length - 1);
  const current = open && chosen >= 0 ? list[chosen] : undefined;
  const top = open ? list[1] : undefined;
  const typed = draft?.toLowerCase() ?? "";
  const fills = (text: string) => Boolean(draft) && text.toLowerCase().startsWith(typed) && text.length > typed.length;
  const completion = !top || !draft ? null
    : top.kind === "history" ? (isUrlInput(draft) && fills(top.url) ? top.url : null)
    : fills(top.text) ? top.text : null;
  const inline = inlineAllowed && chosen === 1 ? completion : null;
  // As in Chrome, the field shows a row's content only when the user moved to it with the keyboard;
  // the row highlighted by default fills the field only through the inline completion above, so a
  // visit that merely contains the typed text never replaces what was typed.
  const value = selected !== null && current ? (current.kind === "history" ? current.url : current.text) : draft !== null ? (inline ?? draft) : compact;
  // The typed-text search row is never highlighted by default (Chrome highlights the first match
  // under it); Up reaches it, and then it shows the highlight.
  const highlighted = chosen > 0 || (chosen === 0 && selected !== null) ? chosen : -1;

  useEffect(() => {
    if (draft === null || composing || dismissed) return;
    const requests = requestSeq;
    const seq = ++requests.current;
    let live = true;
    let history: OmniboxSuggestion[] = [];
    let engine: OmniboxSuggestion[] = [];
    let historyDone = false;
    let engineDone = false;
    // The dropdown waits for both sources so it appears once, in its final order, instead of showing
    // the visits and growing a moment later; a slow engine (or a late history reply) gets whatever
    // has arrived after OMNIBOX_ENGINE_WAIT_MS, and later arrivals still publish.
    let deadlinePassed = false;
    const publish = (complete: boolean) => {
      if (!live || seq !== requestSeq.current || (complete && !deadlinePassed && !(historyDone && engineDone))) return;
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
    return () => { live = false; ++requests.current; window.clearTimeout(timer); window.clearTimeout(wait); };
  }, [draft, context, composing, dismissed]);

  useEffect(() => {
    if (composition.current || !inline || !input.current || draft === null) return;
    input.current.setSelectionRange(draft.length, inline.length);
  }, [inline, draft]);

  useEffect(() => {
    return window.piBrowser.shell.onFocusAddressBar(() => {
      if (input.current === document.activeElement) input.current?.select();
      else input.current?.focus();
    });
  }, []);

  const previousContext = useRef(context);
  useLayoutEffect(() => {
    if (previousContext.current !== context) {
      previousContext.current = context;
      if (document.activeElement === input.current && !composition.current) input.current?.select();
    }
  }, [context]);

  useLayoutEffect(() => {
    if (!selectPending.current || !input.current || draft === null) return;
    selectPending.current = false;
    input.current.select();
  }, [draft]);

  /** `disposition` says where the entry opens when the choosing click or key press held a modifier. */
  const choose = (row: Row, disposition?: NavigateDisposition) => {
    const target = row.kind === "history" ? row.url : row.text;
    if (disposition === "new-tab") {
      // A background tab keeps the edit alive, as in Chrome: the draft and the caret stay, with the
      // dropdown dismissed, ready to correct the terms and open another one.
      setDismissed(true);
    } else {
      // Only a plain, unmodified submit replaces this tab; a disposition opens the URL elsewhere.
      if (!disposition && target.trim()) onNavigateCurrentTab?.();
      setDraft(null);
      input.current?.blur();
    }
    if (target.trim()) void window.piBrowser.tabs.navigate(target, disposition);
  };

  const removeRow = async (row: Row, index: number) => {
    if (row.kind !== "history" || row.id < 0) return;
    const seq = ++requestSeq.current;
    try {
      await window.piBrowser.omnibox.removeHistory(row.id);
      if (!mounted.current || seq !== requestSeq.current) return;
      setSuggestions((current) => current.filter((existing) => existing.kind !== "history" || existing.id !== row.id));
      // The keyboard keeps its row when another one goes: rows under the removed one move up with it,
      // and only the keyboard's own row falls back to the default match.
      setSelected((current) => (current === null || current === index ? null : current > index ? current - 1 : current));
    } catch { /* Leave the row available to retry if removal fails. */ }
  };

  /** The row's "switch to this tab" button: the page is already open, so the dropdown closes and
   * that tab comes to the front instead of loading the address again here. */
  const switchTab = (row: Row) => {
    if (row.kind !== "history" || !row.tabId) return;
    setDraft(null);
    input.current?.blur();
    void window.piBrowser.tabs.activate(row.tabId);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (composition.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      const disposition = dispositionForKey(event);
      const row = open ? current : undefined;
      if (row) choose(row, disposition);
      else if (disposition === "new-tab" && value.trim()) {
        // ⌘-Enter keeps the typed text and the caret while it opens a background tab, as in Chrome.
        setDismissed(true);
        void window.piBrowser.tabs.navigate(value.trim(), disposition);
      } else {
        const target = value.trim();
        if (target && !disposition) onNavigateCurrentTab?.();
        setDraft(null);
        setSuggestions([]);
        input.current?.blur();
        if (target) void window.piBrowser.tabs.navigate(target, disposition);
      }
      return;
    }
    // Shift-Cmd-V / Ctrl+Shift-V pastes the clipboard and opens it; the main process reads the clipboard.
    const primary = IS_MAC ? event.metaKey : event.ctrlKey;
    const secondary = IS_MAC ? event.ctrlKey : event.metaKey;
    if (primary && event.shiftKey && !event.altKey && !secondary && event.key.toLowerCase() === "v") {
      event.preventDefault();
      onNavigateCurrentTab?.();
      setDraft(null);
      input.current?.blur();
      void window.piBrowser.shell.pasteAndGo();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (open) {
        ++requestSeq.current;
        setDismissed(true);
        setSelected(null);
        setInlineAllowed(false);
      } else {
        setDraft(null);
        input.current?.blur();
      }
      return;
    }
    if (event.key === "ArrowDown" && open) {
      event.preventDefault();
      ++requestSeq.current; // Freeze row identities while the user is choosing.
      setSelected(Math.min(list.length - 1, chosen + 1));
      return;
    }
    if (event.key === "ArrowUp" && open) {
      event.preventDefault();
      ++requestSeq.current;
      setSelected(Math.max(0, chosen - 1));
      return;
    }
    if (event.key === "Backspace" && event.shiftKey && open && current?.kind === "history") {
      event.preventDefault();
      void removeRow(current, chosen);
    }
  };

  useEffect(() => window.piBrowser.shell.onSiteInfoChanged(({ open, focus }) => {
    setSiteOpen(open);
    if (focus === "trigger") (siteTrigger.current ?? input.current)?.focus({ preventScroll: true });
    if (focus === "address") input.current?.focus({ preventScroll: true });
  }), []);

  useEffect(() => {
    if (!siteOpen) return;
    const close = () => { void window.piBrowser.shell.dismissSiteInfo().catch(() => undefined); };
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !siteTrigger.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    const offLayout = window.piBrowser.shell.onLayoutChanged(close);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
      offLayout();
    };
  }, [siteOpen]);

  useEffect(() => {
    if (!zoomOpen) return;
    const trigger = zoomTrigger.current;
    const panel = zoomPanel.current;
    // Nonmodal: no focus trap. Tab leaves naturally; outside clicks never steal focus back.
    panel?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: Event) => {
      if (event.target instanceof Node && !panel?.contains(event.target) && !trigger?.contains(event.target)) setZoomContext(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setZoomContext(null);
      trigger?.focus();
    };
    const blur = () => setZoomContext(null);
    // Native page focus may leave the renderer without a DOM pointer/focusin event.
    const focusOut = (event: FocusEvent) => { if (!event.relatedTarget) setZoomContext(null); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("focusout", focusOut);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("focusout", focusOut);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", blur);
    };
  }, [zoomOpen]);

  useEffect(() => () => {
    if (longPress.current !== null) window.clearTimeout(longPress.current);
  }, []);

  const zoom = active?.zoomPercent ?? 100;

  // Toolbar changes such as download feedback can resize the field without a window resize.
  const [omniboxWidth, setOmniboxWidth] = useState(0);
  useEffect(() => {
    const element = omnibox.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setOmniboxWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const popupShown = useRef(false);
  useEffect(() => {
    if (!open) {
      if (popupShown.current) {
        popupShown.current = false;
        void window.piBrowser.shell.setOmniboxPopup(null).catch(() => undefined);
      }
      return;
    }
    const box = omnibox.current?.getBoundingClientRect();
    if (!box) return;
    popupShown.current = true;
    void window.piBrowser.shell.setOmniboxPopup({
      version: rows.version,
      rows: list.map((row) => row.kind === "history"
        ? { kind: row.kind, text: row.text, detail: row.detail, open: row.tabId !== undefined }
        : row.kind === "suggest" ? { kind: row.kind, text: row.text, detail: row.detail } : { kind: row.kind, text: row.text }),
      selected: highlighted,
      draft: draft ?? "",
      bounds: { x: box.left, y: box.bottom + 6, width: box.width },
    }).catch(() => undefined);
  }, [open, list, rows.version, highlighted, draft, omniboxWidth]);
  // Pointer reports arrive between renders, so they are resolved against the latest rows and handlers.
  const latest = useRef({ list, rowsVersion: rows.version, choose, removeRow, switchTab });
  useEffect(() => { latest.current = { list, rowsVersion: rows.version, choose, removeRow, switchTab }; });
  useEffect(() => {
    // A report about rows the shell has since replaced must not land on the row now at that index.
    const current = (version: number, index: number) =>
      latest.current.rowsVersion === version ? latest.current.list[index] : undefined;
    // A pointer entering a row only freezes the rows, so a late answer cannot move the row it is about
    // to click. Hover never selects: the keyboard owns the highlighted row and the field's content,
    // and the row under the pointer is styled by the suggestions view itself (Chrome's hover state).
    const hover = window.piBrowser.shell.onOmniboxPopupHover((version) => {
      if (latest.current.rowsVersion === version) ++requestSeq.current;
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
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (document.activeElement === input.current && event.target instanceof Node && !omnibox.current?.contains(event.target)) dismissEdit();
    };
    const left = () => {
      if (document.activeElement === input.current) resolveBlur();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", left);
    const off = window.piBrowser.shell.onOmniboxPopupDismiss(() => {
      if (document.activeElement === input.current || pendingBlur.current) dismissEdit();
    });
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", left);
      off();
    };
  }, [dismissEdit, resolveBlur]);

  return (
    <div className="address">
      <button className="nav arrow" aria-label={t("后退", "Back")} disabled={!active?.canGoBack} onClick={() => void window.piBrowser.tabs.back()}>
        <Chevron dir="back" />
      </button>
      <button className="nav arrow" aria-label={t("前进", "Forward")} disabled={!active?.canGoForward} onClick={() => void window.piBrowser.tabs.forward()}>
        <Chevron dir="forward" />
      </button>
      <button
        className="nav"
        aria-label={t("重新加载", "Reload")}
        onClick={() => void window.piBrowser.tabs.reload()}
        onContextMenu={(event) => {
          event.preventDefault();
          void window.piBrowser.shell.popupReloadMenu();
        }}
        onMouseDown={(event) => {
          if (event.button !== 0) return;
          longPress.current = window.setTimeout(() => void window.piBrowser.shell.popupReloadMenu(), 550);
        }}
        onMouseUp={() => {
          if (longPress.current !== null) window.clearTimeout(longPress.current);
        }}
        onMouseLeave={() => {
          if (longPress.current !== null) window.clearTimeout(longPress.current);
        }}
      >
        <Icon name="reload" />
      </button>
      <div className="omnibox" ref={omnibox}>
        <div className="omnibox-field">
          {host && !permissionVisible ? (
            <button
              className={`nav site-trigger ${siteOpen ? "on" : ""}`}
              title={secure ? t("连接安全", "Connection is secure") : t("连接不安全", "Connection is not secure")}
              ref={siteTrigger}
              onClick={() => {
                const bounds = input.current?.getBoundingClientRect();
                if (!active || !bounds) return;
                setZoomContext(null);
                void window.piBrowser.shell.toggleSiteInfo(active.id, url, bounds.left, bounds.bottom + 4).catch(() => undefined);
              }}
              aria-label={t("网站信息", "Site information")}
              aria-haspopup="dialog"
              aria-expanded={siteOpen}
            >
              {secure ? <TuneIcon /> : <Icon name="warning" />}
            </button>
          ) : null}
          {permissionVisible && permission.request ? (
            <button
              type="button"
              className={`permission-chip ${permission.confirmation ? `confirmation ${permission.confirmation === "deny" ? "blocked" : ""}` : permission.collapsed ? "collapsed" : ""}`}
              title={permission.confirmation ? t("打开站点信息", "Open site info") : chipText(permission.request.kinds, permission.request.permission)}
              aria-haspopup="dialog"
              aria-expanded={permission.bubbleOpen}
              onMouseEnter={() => permissionPromptStore.hover()}
              onClick={(event) => {
                // A confirmed decision opens the site info, Chrome's path to a site's permissions; a waiting request toggles its bubble.
                if (!permission.confirmation) {
                  permissionPromptStore.toggleBubble();
                  return;
                }
                const bounds = event.currentTarget.getBoundingClientRect();
                if (active) void window.piBrowser.shell.toggleSiteInfo(active.id, url, bounds.left, bounds.bottom + 4).catch(() => undefined);
              }}
            >
              <PermissionIcon kind={primaryKind(permission.request.kinds)} />
              <span className="permission-chip-text">{permission.confirmation ? confirmationText(permission.confirmation) : chipText(permission.request.kinds, permission.request.permission)}</span>
            </button>
          ) : null}
          <input
            ref={input}
            className="input"
            value={value}
            role="combobox"
            aria-label={t("搜索或输入网址", "Search or enter address")}
            aria-autocomplete="both"
            aria-expanded={open}
            autoComplete="off"
            onChange={(event) => {
              const native = event.nativeEvent as InputEvent;
              setInlineAllowed(!composition.current && native.inputType === "insertText" && event.target.selectionStart === event.target.value.length);
              setDraft(event.target.value);
            }}
            onCompositionStart={(event) => {
              composition.current = true;
              setComposing(true);
              setInlineAllowed(false);
              setDraft(event.currentTarget.value);
            }}
            onCompositionEnd={(event) => {
              composition.current = false;
              setComposing(false);
              setInlineAllowed(false);
              setDraft(event.currentTarget.value);
            }}
            onKeyDown={onKeyDown}
            onFocus={() => {
              pendingBlur.current = null;
              // The address bar taking the keyboard closes the bubble so the prompt makes room for typing. (Chrome
              // goes further and drops the request once the user types; the shell keeps it behind the chip.)
              permissionPromptStore.dismissBubble();
              void window.piBrowser.translation.closePanel().catch(() => undefined);
              // Focus returning from the suggestions view keeps the draft; a fresh focus shows the full URL.
              const resuming = edit?.context === context;
              selectPending.current = !resuming;
              setInlineAllowed(false);
              setZoomContext(null);
              if (!resuming) setDraft(active?.url === "about:blank" ? "" : active?.url ?? "");
            }}
            onBlur={(event) => {
              composition.current = false;
              setComposing(false);
              // A press in the suggestions view moves native keyboard focus to it without a related
              // target; the main process tells that apart from a page click and returns focus to the shell.
              if (event.relatedTarget === null && edit?.context === context) {
                resolveBlur();
                return;
              }
              setDraft(null);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              void window.piBrowser.shell.popupOmniboxMenu();
            }}
            placeholder={t("搜索或输入网址", "Search or enter address")}
            spellCheck={false}
          />
        </div>
        <div className="omnibox-actions">
          <button
            className={`nav star ${bookmarked ? "on" : ""}`}
            aria-label={t("收藏此页", "Bookmark this page")}
            aria-pressed={bookmarked}
            disabled={url.startsWith("about:") || !url || Boolean(internalPageForUrl(url))}
            onClick={onToggleBookmark}
          >
            <Icon name="star" filled={bookmarked} />
          </button>
          {active && translationAllowed ? <button
            ref={translationTrigger}
            type="button"
            className={`nav translation-trigger ${translationPanel === active.id ? "on" : ""}`}
            aria-label={t("翻译此页", "Translate this page")}
            aria-haspopup="dialog"
            aria-expanded={translationPanel === active.id}
            onClick={(event) => {
              const anchor = event.currentTarget.getBoundingClientRect();
              void window.piBrowser.translation.togglePanel(active.id, anchor.right, anchor.bottom + 4).catch(() => undefined);
            }}
          ><TranslationIcon /></button> : null}
        </div>
      </div>
      {zoom !== 100 || zoomOpen || zoomFocused ? (
        <button ref={zoomTrigger} onFocus={() => setZoomFocused(true)} onBlur={() => setZoomFocused(false)} className={`nav zoom-chip ${zoomOpen ? "on" : ""}`} onClick={() => setZoomContext(zoomOpen ? null : context)} title={t("缩放", "Zoom")}
          aria-label={t(`缩放：${zoom}%`, `Zoom: ${zoom}%`)} aria-haspopup="dialog" aria-expanded={zoomOpen} aria-controls={zoomOpen ? `${ids}-zoom` : undefined}>
          {zoom}%
        </button>
      ) : null}
      {zoomOpen ? (
        <div className="zoom-panel" role="dialog" aria-modal="false" aria-label={t("页面缩放", "Page zoom")} id={`${ids}-zoom`} ref={zoomPanel}>
          <button onClick={() => void window.piBrowser.tabs.zoomOut()} aria-label={t("缩小", "Zoom out")}><Icon name="minus" /></button>
          <button onClick={() => void window.piBrowser.tabs.zoomReset()} aria-label={t(`重置缩放（当前 ${zoom}%）`, `Reset zoom (now ${zoom}%)`)}>{zoom}%</button>
          <button onClick={() => void window.piBrowser.tabs.zoomIn()} aria-label={t("放大", "Zoom in")}><Icon name="plus" /></button>
        </div>
      ) : null}
    </div>
  );
}

export function SiteInfoPanel({ host, secure, onClose }: { host: string; secure: boolean; onClose(focusAddress?: boolean): void }) {
  const panel = useRef<HTMLElement>(null);
  // Focus the dialog for keyboard input and announcement, not the close button on open.
  useLayoutEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  return (
    <section
      ref={panel}
      className="site-panel"
      role="dialog"
      aria-labelledby="site-info-host"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
        if (!event.shiftKey && event.target === event.currentTarget) return;
        event.preventDefault();
        onClose(!event.shiftKey);
      }}
    >
      <header>
        <strong id="site-info-host" title={host}>{host}</strong>
        <button type="button" className="nav" aria-label={t("关闭站点信息", "Close site info")} onClick={() => onClose()}><Icon name="close" /></button>
      </header>
      <p className={secure ? "ok" : "warn"}>{secure ? t("连接安全", "Connection is secure") : t("此页面不安全（不是 HTTPS）", "This page is not secure (not HTTPS)")}</p>
      <hr />
      <button type="button" disabled title={t("随书签批次提供", "Provided with the bookmarks batch")}>{t("网站设置", "Site settings")}</button>
      <button type="button" disabled title={t("随权限批次提供", "Provided with the permissions batch")}>{t("Cookie 与网站数据", "Cookies and site data")}</button>
    </section>
  );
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

/** Chrome's keyboard rules: ⌘-Enter opens a background tab, ⌘⇧-Enter or ⌥-Enter one in front. */
function dispositionForKey(held: Modifiers): NavigateDisposition | undefined {
  if (held.metaKey || held.ctrlKey) return held.shiftKey ? "foreground-tab" : "new-tab";
  return held.altKey ? "foreground-tab" : undefined;
}

/** Chrome's rules for clicking an omnibox entry: ⌘ opens a background tab, ⌘⇧ one in front, and
 * ⌥ or ⇧ a new window. */
function dispositionForClick(held: Modifiers): NavigateDisposition | undefined {
  if (held.metaKey || held.ctrlKey) return held.shiftKey ? "foreground-tab" : "new-tab";
  if (held.altKey || held.shiftKey) return "new-window";
  return undefined;
}

/** D2: unfocused shows the URL without the https:// scheme, the www. prefix and the root slash
 * (Chrome's compact form: `https://www.example.com/` shows as `example.com`); the in-shell new-tab
 * page shows an empty bar, as Chrome does. */
function displayUrl(url: string, full: boolean): string {
  if (url === "" || url === "about:blank") return "";
  if (full) return url;
  const compact = url.replace(/^https:\/\//i, "").replace(/^(?:www\.)/i, "");
  return /^[^/]+\/$/.test(compact) ? compact.slice(0, -1) : compact;
}

function webHostOf(url: string): string {
  try {
    const { protocol, host } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? host : "";
  } catch {
    return "";
  }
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

type IconName = "reload" | "warning" | "history" | "search" | "close" | "star" | "minus" | "plus" | "globe" | "tab";

function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  const paths: Record<IconName, React.ReactNode> = {
    reload: <><path d="M13 6a5.2 5.2 0 1 0 .1 4M13 2.5V6H9.5" /></>,
    warning: <><path d="m8 2 6 11H2Z" /><path d="M8 6v3m0 2v.1" /></>,
    history: <><circle cx="8" cy="8" r="5.5" /><path d="M8 4.5V8l2.5 1.5" /></>,
    search: <><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></>,
    close: <path d="m4 4 8 8M12 4l-8 8" />,
    star: <path d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z" fill={filled ? "currentColor" : "none"} />,
    minus: <path d="M3 8h10" />,
    plus: <path d="M3 8h10M8 3v10" />,
    globe: <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c1.6 1.6 2.4 3.4 2.4 5.5S9.6 11.9 8 13.5C6.4 11.9 5.6 10.1 5.6 8S6.4 4.1 8 2.5Z" /></>,
    tab: <><rect x="2.5" y="3.5" width="11" height="9" rx="1.5" /><path d="M2.5 6.5h11M5 3.5v3" /></>,
  };
  return <svg width={name === "close" ? undefined : 16} height={name === "close" ? undefined : 16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}

/** Chrome's toolbar chevrons, drawn as paths so they stay crisp at any DPI. */
function Chevron({ dir }: { dir: "back" | "forward" }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path
        d={dir === "back" ? "M10 3 L5 8 L10 13" : "M6 3 L11 8 L6 13"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The site-info glyph Chrome shows in place of the old padlock (two sliders with knobs). */
function TuneIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path d="M2.5 5.5h11M2.5 10.5h11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="10" cy="5.5" r="1.7" fill="currentColor" />
      <circle cx="6" cy="10.5" r="1.7" fill="currentColor" />
    </svg>
  );
}
