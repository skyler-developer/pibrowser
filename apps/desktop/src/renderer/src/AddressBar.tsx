import { t } from "./ui-text";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { internalPageForUrl, type NavigateDisposition, type OmniboxPopupState, type OmniboxSuggestion, type TabSummary } from "../../shared/ipc";

// Address bar (matrix D2–D9): URL/search input with a suggestions dropdown (history + engine
// suggestions), inline completion of the top suggestion, site-info popup, zoom indicator, and
// Chrome's reload variants. Enter navigates via the main process; editing always shows the full URL.
// The dropdown hangs into the page area, which the tab's native view covers, so it is drawn by
// OmniboxSuggestions in a native view the main process stacks above the pages.
type AddressBarProps = {
  active?: TabSummary;
  showFullUrls: boolean;
  bookmarked: boolean;
  onToggleBookmark(): void;
  /** The omnibox submitted a default (unmodified) navigation for the current tab (plain Enter, a
   * picked suggestion, or paste-and-go), before the navigation request goes out. Navigations with
   * a disposition (new-tab, foreground-tab, new-window) leave this tab alone and do not fire it. */
  onNavigateCurrentTab?(): void;
};

export function AddressBar({ active, showFullUrls, bookmarked, onToggleBookmark, onNavigateCurrentTab }: AddressBarProps) {
  const url = active?.url ?? "";
  const context = `${active?.id ?? ""}:${url}`;
  const host = active?.navigationError ? "" : webHostOf(url);
  const secure = /^https:/i.test(url);
  const [edit, setEdit] = useState<{ context: string; text: string } | null>(null);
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
  const [selected, setSelected] = useState(-1);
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
    setSelected(-1);
    setDismissed(false);
  }, [context]);
  /** Set on focus; the layout effect selects all once the full-URL value has committed. Selecting
   * inside the focus handler is too early: React re-renders with the full URL afterwards and moves
   * the caret to the end, so typing would append instead of replace. */
  const selectPending = useRef(false);
  const longPress = useRef<number | null>(null);
  const compact = displayUrl(url, showFullUrls || Boolean(active?.navigationError));
  const open = draft !== null && !composing && !dismissed && suggestions.length > 0;

  // Inline completion (D4): the top search suggestion appears selected after what was typed.
  const top = open ? suggestions[0] : undefined;
  const inline = inlineAllowed && selected < 0 && top && top.kind === "suggest" && draft && top.text.toLowerCase().startsWith(draft.toLowerCase()) && top.text.length > draft.length ? top.text : null;
  const selectedRow = open && selected >= 0 ? suggestions[selected] : undefined;
  const value = selectedRow ? (selectedRow.kind === "history" ? selectedRow.url ?? selectedRow.text : selectedRow.text) : draft !== null ? (inline ?? draft) : compact;

  useEffect(() => {
    if (draft === null || composing || dismissed) return;
    const requests = requestSeq;
    const seq = ++requests.current;
    let live = true;
    let history: OmniboxSuggestion[] = [];
    let engine: OmniboxSuggestion[] = [];
    const publish = () => {
      if (!live || seq !== requestSeq.current) return;
      setSuggestions([...history, ...engine].slice(0, 8));
    };
    // Keep both sources even when the network response wins the race.
    void window.piBrowser.omnibox.suggest(draft).then((rows) => {
      history = rows;
      publish();
    }).catch(() => undefined);
    const timer = window.setTimeout(() => {
      void window.piBrowser.omnibox.searchSuggest(draft).then((rows) => {
        engine = rows;
        publish();
      }).catch(() => undefined);
    }, 180);
    return () => { live = false; ++requests.current; window.clearTimeout(timer); };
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
  const choose = (row: OmniboxSuggestion, disposition?: NavigateDisposition) => {
    const target = row.kind === "history" ? row.url ?? row.text : row.text;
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

  const removeRow = async (row: OmniboxSuggestion) => {
    if (row.kind !== "history" || row.id === undefined) return;
    const seq = ++requestSeq.current;
    try {
      await window.piBrowser.omnibox.removeHistory(row.id);
      if (!mounted.current || seq !== requestSeq.current) return;
      setSuggestions((current) => current.filter((existing) => existing.kind !== "history" || existing.id !== row.id));
      setSelected(-1);
    } catch { /* Leave the row available to retry if removal fails. */ }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (composition.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      const disposition = dispositionForKey(event);
      const row = open && selected >= 0 ? suggestions[selected] : null;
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
    // Shift-Cmd-V pastes the clipboard and opens it; the main process reads the clipboard.
    if (event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey && event.key.toLowerCase() === "v") {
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
        setSelected(-1);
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
      setSelected((current) => Math.min(suggestions.length - 1, current + 1));
      return;
    }
    if (event.key === "ArrowUp" && open) {
      event.preventDefault();
      ++requestSeq.current;
      setSelected((current) => Math.max(-1, current - 1));
      return;
    }
    if (event.key === "Backspace" && event.shiftKey && open && selected >= 0) {
      const row = suggestions[selected];
      if (row?.kind === "history") {
        event.preventDefault();
        void removeRow(row);
      }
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

  // A resize moves the omnibox without a React render of the rows, so the view is placed again.
  const [windowWidth, setWindowWidth] = useState(0);
  useEffect(() => {
    const resized = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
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
    const highlighted = selected < suggestions.length ? selected : -1;
    void window.piBrowser.shell.setOmniboxPopup({
      version: rows.version,
      rows: suggestions.map(({ kind, text }) => ({ kind, text })),
      selected: highlighted,
      draft: draft ?? "",
      bounds: { x: box.left, y: box.bottom + 6, width: box.width },
    }).catch(() => undefined);
  }, [open, suggestions, rows.version, selected, draft, windowWidth]);
  // Pointer reports arrive between renders, so they are resolved against the latest rows and handlers.
  const latest = useRef({ suggestions, rowsVersion: rows.version, choose, removeRow });
  useEffect(() => { latest.current = { suggestions, rowsVersion: rows.version, choose, removeRow }; });
  useEffect(() => {
    // A report about rows the shell has since replaced must not land on the row now at that index.
    const current = (version: number, index: number) =>
      latest.current.rowsVersion === version ? latest.current.suggestions[index] : undefined;
    const hover = window.piBrowser.shell.onOmniboxPopupHover((version, index) => {
      if (latest.current.rowsVersion === version) { ++requestSeq.current; setSelected(index); }
    });
    const remove = window.piBrowser.shell.onOmniboxPopupRemove((version, index) => {
      const row = current(version, index);
      if (row) void latest.current.removeRow(row);
    });
    const chooseRow = window.piBrowser.shell.onOmniboxPopupChoose((version, index, disposition) => {
      const row = current(version, index);
      if (row) latest.current.choose(row, disposition);
    });
    return () => { hover(); remove(); chooseRow(); };
  }, []);
  // As in Chrome, the dropdown closes when the window loses focus (a click on the page, another app)
  // or when the main process reports that a page took focus; the address bar shows the page URL again.
  useEffect(() => {
    if (!open) return;
    const close = () => setDraft(null);
    const left = () => {
      void window.piBrowser.shell.resolveOmniboxBlur().then((where) => { if (where === "other") close(); }).catch(close);
    };
    window.addEventListener("blur", left);
    const off = window.piBrowser.shell.onOmniboxPopupDismiss(close);
    return () => { window.removeEventListener("blur", left); off(); };
  }, [open, setDraft]);
  // The tab strip and the toolbar's empty space are window-drag regions that get no click events; while
  // the suggestions show they take the click, so clicking there closes the dropdown as in Chrome.
  useEffect(() => {
    document.body.classList.toggle("omnibox-editing", open);
    return () => document.body.classList.remove("omnibox-editing");
  }, [open]);

  return (
    <div className="address">
      <button className="nav arrow" aria-label={t("后退", "Back")} title={t("后退（⌘[）", "Back (⌘[)")} disabled={!active?.canGoBack} onClick={() => void window.piBrowser.tabs.back()}>
        <Chevron dir="back" />
      </button>
      <button className="nav arrow" aria-label={t("前进", "Forward")} title={t("前进（⌘]）", "Forward (⌘])")} disabled={!active?.canGoForward} onClick={() => void window.piBrowser.tabs.forward()}>
        <Chevron dir="forward" />
      </button>
      <button
        className="nav"
        aria-label={t("重新加载", "Reload")}
        title={t("重新加载（右键或长按：普通/硬刷新/清缓存硬刷新）", "Reload (right-click or long-press: normal, hard, or empty-cache hard reload)")}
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
        {host ? (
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
              void window.piBrowser.shell.resolveOmniboxBlur().then((where) => {
                if (where === "other") setDraft(null);
              }).catch(() => setDraft(null));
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
        <button
          className={`nav star ${bookmarked ? "on" : ""}`}
          title={bookmarked ? t("取消收藏（⌘D）", "Remove bookmark (⌘D)") : t("收藏此页（⌘D）", "Bookmark this page (⌘D)")}
          aria-label={t("收藏此页", "Bookmark this page")}
          aria-pressed={bookmarked}
          disabled={url.startsWith("about:") || !url || Boolean(internalPageForUrl(url))}
          onClick={onToggleBookmark}
        >
          <Icon name="star" filled={bookmarked} />
        </button>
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
 * and focus stay in the shell's address bar. */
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
          className={`suggest-row ${index === state.selected ? "on" : ""}`}
          role="option"
          id={`omnibox-option-${index}`}
          aria-selected={index === state.selected}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => popup.choose(state.version, index, dispositionForClick(event) ?? null)}
          onMouseEnter={() => popup.hover(state.version, index)}
        >
          <span className="suggest-icon"><Icon name={row.kind === "history" ? "history" : "search"} /></span>
          <span className="suggest-text">{highlight(row.text, state.draft)}</span>
          {row.kind === "history" ? (
            <button
              className="suggest-remove"
              aria-label={t("从历史记录移除", "Remove from history")}
              title={t("从历史记录移除（Shift+Backspace）", "Remove from history (Shift+Backspace)")}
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

type IconName = "reload" | "warning" | "history" | "search" | "close" | "star" | "minus" | "plus";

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
