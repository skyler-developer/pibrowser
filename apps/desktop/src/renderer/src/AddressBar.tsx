import { t } from "./ui-text";
import { IS_MAC } from "./platform";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isUrlInput } from "../../shared/address";
import { Chevron, Icon, TuneIcon } from "./address-bar-icons";
import { dispositionForKey, displayUrl, webHostOf } from "./address-bar-text";
import { omniboxRows, useOmniboxPopupBridge, useOmniboxSuggestions, type Row } from "./address-bar-suggestions";
import { useSiteInfoPopup, useTranslationPanel, useZoomPopup } from "./address-bar-popups";
import { internalPageForUrl, type NavigateDisposition, type OmniboxSuggestion, type TabSummary } from "../../shared/ipc";
import { permissionPromptStore, permissionPromptVisible, usePermissionPrompt } from "./permission-prompt-store";
import { PermissionIcon, chipText, confirmationText, primaryKind } from "./permission-text";
import { TranslationIcon } from "./TranslateBubble";

// Address bar (matrix D2–D9): URL/search input with a suggestions dropdown (history + engine
// suggestions), inline completion of the top suggestion, site-info popup, zoom indicator, and
// Chrome's reload variants. Enter navigates via the main process; editing always shows the full URL.
// The dropdown hangs into the page area, which the tab's native view covers, so it is drawn by
// OmniboxSuggestions in a native view the main process stacks above the pages.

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
  const { translationPanel, translationTrigger } = useTranslationPanel();
  const draft = edit?.context === context ? edit.text : null;
  // The rows carry a version that changes whenever they are replaced. The suggestions view reports pointer
  // intent with the version it rendered, so a report about replaced rows is dropped instead of landing
  // on a different row.
  const [rows, setRows] = useState<{ rows: OmniboxSuggestion[]; version: number }>({ rows: [], version: 0 });
  const suggestions = rows.rows;
  const setSuggestions = useCallback((next: OmniboxSuggestion[] | ((current: OmniboxSuggestion[]) => OmniboxSuggestion[])) =>
    setRows((current) => {
      const updated = typeof next === "function" ? next(current.rows) : next;
      return { rows: updated, version: updated === current.rows ? current.version : current.version + 1 };
    }), []);
  const [selected, setSelected] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  const [inlineAllowed, setInlineAllowed] = useState(false);
  const [zoomFocused, setZoomFocused] = useState(false);
  const siteTrigger = useRef<HTMLButtonElement>(null);
  const zoomTrigger = useRef<HTMLButtonElement>(null);
  const zoomPanel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const omnibox = useRef<HTMLDivElement>(null);
  const siteOpen = useSiteInfoPopup({ siteTrigger, input });
  const { zoomOpen, setZoomContext } = useZoomPopup({ zoomTrigger, zoomPanel, context });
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
  }, [context, setDismissed, setSelected, setSuggestions]);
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
  useEffect(() => () => {
    if (longPress.current !== null) window.clearTimeout(longPress.current);
  }, []);
  const compact = displayUrl(url, showFullUrls || Boolean(active?.navigationError));
  // Focusing the bar shows the page's address as the draft; the dropdown opens once the draft differs
  // from it (Chrome does not suggest on focus either).
  const pageAddress = url === "about:blank" ? "" : url;
  const editing = draft !== null && draft !== pageAddress;

  const list = useMemo(() => omniboxRows({ draft, editing, suggestions, tabs, activeTabId: active?.id }), [draft, editing, suggestions, tabs, active?.id]);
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

  useOmniboxSuggestions({ draft, context, composing, dismissed, requestSeqRef: requestSeq, setSuggestions });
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
  useOmniboxPopupBridge({
    open, list, rowsVersion: rows.version, highlighted, draft, omniboxWidth, omniboxRef: omnibox, inputRef: input, requestSeqRef: requestSeq,
    choose, removeRow, switchTab, dismissEdit, resolveBlur, pendingBlur,
  });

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
