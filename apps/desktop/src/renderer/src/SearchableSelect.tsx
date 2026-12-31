import { t } from "./ui-text";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref } from "react";

/** One pickable row of a searchable select. Consecutive options sharing a `section` render under
 * that non-interactive group heading (e.g. 已配置 / 常用 / 全部 / 自定义). */
export type SearchableOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  /** Second line under the label: model id, provider model count, etc. */
  description?: string;
  /** Extra match text that is never rendered (ids, aliases). */
  keywords?: string;
  /** Right-aligned muted annotation (context window sizes, model counts). */
  meta?: string;
  /** Small status chip rendered before the check mark (已配置 / 自定义). */
  badge?: string;
  section?: string;
};

type SearchableGroup = { section?: string; options: Array<{ option: SearchableOption; index: number }> };

/** Filters by label, value and keywords; empty query keeps the full list. */
function filterSearchableOptions(options: ReadonlyArray<SearchableOption>, normalizedQuery: string): SearchableOption[] {
  return normalizedQuery
    ? options.filter((option) => `${option.label} ${option.value} ${option.keywords ?? ""}`.toLocaleLowerCase().includes(normalizedQuery))
    : [...options];
}

const OPEN_KEYS = ["ArrowDown", "ArrowUp", "Enter", " "];

/** Groups consecutive options sharing a `section`; indices are positions in the filtered list. */
function groupSearchableOptions(filtered: ReadonlyArray<SearchableOption>): SearchableGroup[] {
  const groups: SearchableGroup[] = [];
  filtered.forEach((option, index) => {
    const last = groups[groups.length - 1];
    if (last && last.section === option.section) last.options.push({ option, index });
    else groups.push({ section: option.section, options: [{ option, index }] });
  });
  return groups;
}

// A themed dropdown for long lists (model catalog, provider catalog): same shell tokens and open/
// flip/close behavior as SettingsSelect, plus an in-menu search field. With `searchable={false}`
// the search field is left out (short menus, e.g. the Agent panel's quick model switcher) and the
// trigger keeps focus for keyboard navigation. Choosing an option is the only commit path; Escape
// and outside presses close without changing the saved value.
/** One fixed action pinned under the option list; keyboard navigation reaches it after the last option. */
export interface SearchableFooterAction {
  label: string;
  /** Icon shown before the label (the project dialog's 管理项目 / 创建项目 rows). */
  icon?: ReactNode;
  /** Leaves the menu open instead of closing it on activation, for an action that runs a flow the
   * menu must stay visible behind (the project dialog's 创建项目: Tabbit keeps the dialog open
   * behind the folder picker and the trust confirmation and closes it when the flow ends). */
  keepOpen?: boolean;
  onSelect: () => void;
}

/** Imperative escape hatch for a caller that owns a flow the menu stays open behind. */
export interface SearchableSelectHandle {
  /** Closes an open menu (a no-op once it is closed) and returns focus to the trigger by default. */
  close: (restoreFocus?: boolean) => void;
  /** Focuses the trigger, for a flow that closed the menu while the trigger was still disabled. */
  focusTrigger: () => void;
}

export function SearchableSelect({ ref, id, value, options, onChange, onOpen, describedBy, disabled = false, disabledReason, searchable = true, searchPlaceholder, listLabel, emptyText = t("无匹配项", "No matches"), emptyQueryText, loadingText = t("正在加载…", "Loading…"), status = "ready", onRetry, footerActions, selectedLabel, className, forceUp = false, note, alert, pinnedSectionLabel, searchClearable = false, pinned = false, leading, triggerIcon, triggerTooltip = true, highlightOnOpen = true }: {
  ref?: Ref<SearchableSelectHandle>;
  id: string;
  highlightOnOpen?: boolean;
  value: string;
  options: ReadonlyArray<SearchableOption>;
  onChange: (value: string) => void;
  /** Called whenever the menu opens (pointer or keyboard), for a control that refreshes its options. */
  onOpen?: () => void;
  describedBy?: string;
  disabled?: boolean;
  /** Why the trigger is disabled; it replaces the value as the trigger's tooltip while disabled. */
  disabledReason?: string;
  /** `false` leaves out the search field and keeps keyboard navigation on the trigger. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Accessible name of the option list; the search placeholder names it when searching. */
  listLabel?: string;
  emptyText?: string;
  /** Shown instead of `emptyText` when a query filtered every option out (Tabbit's two project
   * empty lines: 暂无最近项目 without a query, 没有找到匹配的项目 with one). */
  emptyQueryText?: string;
  loadingText?: string;
  /** `loading` disables search and picking; `error` shows a retry instead of the list. */
  status?: "ready" | "loading" | "error";
  onRetry?: () => void;
  /** Optional fixed actions pinned under the list (添加自定义供应商…, 管理项目 / 创建项目). */
  footerActions?: ReadonlyArray<SearchableFooterAction>;
  /** Trigger label when the value is not among the options (catalog still loading or failed). */
  selectedLabel?: string;
  /** Extra root class for a surface that restyles the control (the Agent panel's model switcher). */
  className?: string;
  /** Forces the menu to open above the trigger, for triggers near the bottom of the window. */
  forceUp?: boolean;
  /** Muted line pinned next to the footer action, e.g. 用于之后发送的消息. */
  note?: string;
  /** Failure line under the footer actions, announced as an alert (the project dialog's
   * 无法选择项目目录). */
  alert?: string;
  /** One heading rendered above the option list, outside its scroll box: it stays put while the
   * list scrolls and still shows when the list is empty or filtered to nothing (Tabbit's project
   * dialog keeps 最近项目 above its 192px scroll box). Options whose `section` is this text do not
   * repeat it inside the list. */
  pinnedSectionLabel?: string;
  /** Shows a 清空搜索 control at the end of the search pill while the query is non-empty. */
  searchClearable?: boolean;
  /** Keeps an open menu from closing by itself: no outside press, focus loss, window blur or
   * ancestor scroll closes it, and a disabled trigger does not force it shut. The caller closes
   * it through the imperative handle. */
  pinned?: boolean;
  /** Icon rendered before the value inside the trigger (the project chip's folder). */
  leading?: ReactNode;
  /** Icon-only trigger content. The value label still names the control and its tooltip. */
  triggerIcon?: ReactNode;
  /** `false` gives the trigger no `title`, so neither pointer nor keyboard shows a tooltip: for a
   * control whose visible label already says what it is (the project chip). */
  triggerTooltip?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [showActive, setShowActive] = useState(highlightOnOpen);
  // The dismiss listeners below are re-registered on the next effect flush, which is one paint after
  // the render that pins the menu; reading the flag through a ref keeps the still-attached listeners
  // from closing a menu that has just been pinned (or un-pinned) in the same commit.
  const pinnedRef = useRef(pinned);
  useLayoutEffect(() => { pinnedRef.current = pinned; }, [pinned]);
  // Close before rendering the disabled control, and keep it closed when re-enabled. A pinned menu
  // stays open while its trigger is disabled (the project dialog during 创建项目).
  if (disabled && open && !pinned) setOpen(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Scroll offset of the settings body when the menu opened; used to tell real scrolling from
   * spurious scroll events caused by the menu changing the body's overflow. */
  const openScrollTop = useRef(0);

  const label = options.find((option) => option.value === value)?.label ?? selectedLabel ?? value;
  const normalizedQuery = searchable ? query.trim().toLocaleLowerCase() : "";
  const filtered = useMemo(() => filterSearchableOptions(options, normalizedQuery), [options, normalizedQuery]);
  const groups = useMemo(() => groupSearchableOptions(filtered), [filtered]);

  // Clamp at the consumption point: options may shrink while the menu is open, without an effect
  // that writes state again after every catalog update.
  const actions = footerActions ?? [];
  const optionCount = filtered.length + actions.length;
  const activeIndex = optionCount === 0 ? 0 : Math.min(active, optionCount - 1);
  // The pinned footer actions (添加自定义供应商…, 管理项目 / 创建项目) are the rows after the last
  // option in keyboard navigation: ArrowDown/End reach them, Enter runs one, Esc closes as usual.
  const footerActiveIndex = activeIndex >= filtered.length ? activeIndex - filtered.length : -1;
  const activeDescendant = !open || !showActive
    ? undefined
    : footerActiveIndex >= 0
      ? `${id}-footer-option-${footerActiveIndex}`
      : filtered[activeIndex] ? `${id}-option-${activeIndex}` : undefined;

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    setQuery("");
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  useImperativeHandle(ref, () => ({
    close: (restoreFocus = true) => {
      if (!open) return;
      setOpen(false);
      setQuery("");
      if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
    },
    focusTrigger: () => triggerRef.current?.focus({ preventScroll: true }),
  }), [open]);

  const choose = (option: SearchableOption) => {
    if (pinned) return;
    if (option.value !== value) onChange(option.value);
    close(true);
  };

  const openMenu = () => {
    setQuery("");
    setShowActive(highlightOnOpen);
    setActive(Math.max(0, filtered.findIndex((option) => option.value === value)));
    setOpen(true);
    onOpen?.();
  };

  const onQueryChange = (text: string) => {
    setQuery(text);
    setShowActive(true);
    // Filtered options renumber; keep the active row valid, preferring the current selection.
    const nextFiltered = filterSearchableOptions(options, text.trim().toLocaleLowerCase());
    const index = nextFiltered.findIndex((option) => option.value === value);
    setActive(index >= 0 ? index : 0);
  };

  /** Arrow/Home/End/Enter/Escape/Tab handling shared by the search field and, without it, the
   * open trigger (the only focused element in a non-searching menu, where Space also picks: the
   * button's native click activation would otherwise close the menu instead). */
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLElement>, spacePicks = false) => {
    if (event.nativeEvent.isComposing) return;
    // A pinned menu stays visible but inert behind the flow that owns it (the project dialog behind
    // the native folder picker and the trust confirmation): only that flow closes it.
    if (pinned) return;
    const key = spacePicks && event.key === " " ? "Enter" : event.key;
    const count = filtered.length + actions.length;
    if (count && ["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) setShowActive(true);
    if (key === "Escape") {
      event.preventDefault();
      // Consume Escape so the settings surface does not also close (top layer first).
      event.stopPropagation();
      close(true);
    } else if (key === "ArrowDown" && count) {
      event.preventDefault();
      setActive(showActive ? (activeIndex + 1) % count : 0);
    } else if (key === "ArrowUp" && count) {
      event.preventDefault();
      setActive(showActive ? (activeIndex - 1 + count) % count : count - 1);
    } else if (key === "Home" && count) {
      event.preventDefault();
      setActive(0);
    } else if (key === "End" && count) {
      event.preventDefault();
      setActive(count - 1);
    } else if (key === "Enter") {
      // No row is highlighted yet (a menu opened with `highlightOnOpen={false}`, before any
      // Arrow/Home/End key): Enter commits the first filtered option, the same one ArrowDown then
      // Enter would commit, instead of being swallowed. Footer actions stay reachable only by
      // navigating to them, and an empty list leaves Enter with nothing to commit.
      if (!showActive) {
        event.preventDefault();
        // Options render only in the ready state (a loading or failed list shows the state block
        // instead), so Enter commits the first option only when the list is actually on screen.
        const first = status === "ready" ? filtered[0] : undefined;
        if (first) choose(first);
        return;
      }
      const action = footerActiveIndex >= 0 ? actions[footerActiveIndex] : undefined;
      if (action) {
        event.preventDefault();
        if (!action.keepOpen) close(true);
        action.onSelect();
      } else {
        const option = filtered[activeIndex];
        if (option) {
          event.preventDefault();
          choose(option);
        }
      }
    } else if (key === "Tab") {
      // In the searching form the menu holds all focusable content, so Tab closes it back onto the
      // trigger; without the search field the trigger already holds focus, so Tab keeps its default
      // and moves focus out while the menu closes.
      if (!spacePicks) event.preventDefault();
      close(!spacePicks);
    }
  };

  // Focus the search field for keyboard use and flip the menu above the trigger when the settings
  // body has no room below (same placement contract as SettingsSelect).
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (trigger && menu) {
      const scroller = trigger.closest<HTMLElement>(".settings-body");
      const bounds = (scroller ?? document.documentElement).getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const below = bounds.bottom - triggerRect.bottom - 6;
      const above = triggerRect.top - bounds.top - 6;
      setUp(forceUp || (above > below && below < menuRect.height));
      openScrollTop.current = (scroller ?? document.documentElement).scrollTop;
    }
    // The search field takes focus when present; without it the trigger takes focus, so keyboard
    // use starts at a deterministic place however the menu was opened.
    if (searchable) searchRef.current?.focus({ preventScroll: true });
    else triggerRef.current?.focus({ preventScroll: true });
  }, [open, forceUp, searchable]);

  // Close on presses outside the control and on ancestor scrolling (the menu is anchored to the
  // trigger, so scrolling would detach it). A press in a native page view or another window never
  // reaches this document, so the shell window losing focus closes the menu too; the same pattern
  // as the address bar's zoom panel.
  useEffect(() => {
    if (!open || pinned) return;
    const containsTarget = (target: EventTarget | null) => target instanceof Node && Boolean(rootRef.current?.contains(target));
    const onPointerDown = (event: PointerEvent) => {
      if (pinnedRef.current) return;
      if (!containsTarget(event.target)) setOpen(false);
    };
    // Focus leaving the document altogether (to a native view); focus moving between the trigger
    // and the search field carries a relatedTarget.
    const onFocusOut = (event: FocusEvent) => {
      if (pinnedRef.current) return;
      if (!event.relatedTarget) setOpen(false);
    };
    const onBlur = () => { if (!pinnedRef.current) setOpen(false); };
    const onScroll = (event: Event) => {
      if (pinnedRef.current) return;
      if (containsTarget(event.target)) return;
      // Opening the menu can extend the settings body's scrollable overflow without moving it, and
      // Chromium reports that as a scroll event; only a real position change detaches the menu.
      const scroller = event.target instanceof Document ? document.documentElement : event.target;
      if (scroller instanceof HTMLElement && scroller.scrollTop === openScrollTop.current) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusout", onFocusOut);
    window.addEventListener("blur", onBlur);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, pinned]);

  // Keep the active option inside the list's own scroll box; scrollIntoView would also scroll the
  // settings body and close the menu.
  useEffect(() => {
    if (!open || !showActive) return;
    const list = listRef.current;
    const footerIndex = activeIndex - filtered.length;
    const option = footerIndex >= 0
      ? menuRef.current?.querySelector<HTMLElement>(`#${id}-footer-option-${footerIndex}`) ?? undefined
      : list?.querySelector<HTMLElement>(`#${id}-option-${activeIndex}`);
    if (!list || !option || !list.contains(option)) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [activeIndex, open, showActive, id, filtered.length, actions.length]);

  // Hover is deliberately CSS-only. Programmatically scrolling a hovered row can trigger another
  // mouseenter under a stationary pointer; writing `active` there creates a hover -> scroll loop.
  // Keyboard navigation owns `active`; pointer users still get :hover feedback and click-to-choose.

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (OPEN_KEYS.includes(event.key)) {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    // In a non-searching menu the trigger stays focused and owns the option list's keys.
    if (!searchable) onMenuKeyDown(event, true);
  };

  return (
    <div className={`settings-select settings-searchable${open ? " open" : ""}${up ? " up" : ""}${className ? ` ${className}` : ""}`} ref={rootRef}>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        className="settings-select-trigger"
        data-value={value}
        // The select-only combobox pattern: without the search field the trigger itself owns the
        // listbox keys, so it takes the combobox role and names the active option directly.
        role={searchable ? undefined : "combobox"}
        aria-haspopup={searchable ? "listbox" : undefined}
        aria-expanded={open}
        aria-controls={open ? (searchable ? `${id}-menu` : `${id}-list`) : undefined}
        aria-describedby={describedBy}
        aria-activedescendant={searchable ? undefined : activeDescendant}
        aria-label={triggerIcon ? label : undefined}
        title={triggerTooltip ? (disabled && disabledReason ? disabledReason : label) : undefined}
        disabled={disabled}
        onClick={() => (open ? close(true) : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        {triggerIcon ? <span className="settings-select-leading" aria-hidden="true">{triggerIcon}</span> : (
          <>
            {leading ? <span className="settings-select-leading" aria-hidden="true">{leading}</span> : null}
            <span className="settings-select-value">{label}</span>
            <span className="settings-select-caret" aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
            </span>
          </>
        )}
      </button>
      {open ? (
        <div id={`${id}-menu`} className="settings-select-menu settings-searchable-menu" ref={menuRef}>
          {status === "ready" ? (
            <>
              {searchable ? (
                <div className={`search-pill settings-select-search${searchClearable && query ? " has-clear" : ""}`}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 4 4" /></svg>
                  <input
                    ref={searchRef}
                    type="text"
                    value={query}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={`${id}-list`}
                    aria-autocomplete="list"
                    aria-activedescendant={activeDescendant}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(event) => onQueryChange(event.target.value)}
                    onKeyDown={onMenuKeyDown}
                  />
                  {searchClearable && query ? (
                    <button
                      type="button"
                      className="settings-select-search-clear"
                      aria-label={t("清空搜索", "Clear search")}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        onQueryChange("");
                        searchRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {pinnedSectionLabel ? <div className="settings-select-group-label above">{pinnedSectionLabel}</div> : null}
              <div className="settings-select-list" id={`${id}-list`} role="listbox" aria-label={searchPlaceholder ?? listLabel ?? t("选项列表", "Options")} ref={listRef}>
                {filtered.length ? groups.map((group, groupIndex) => (
                  <div key={group.section ?? `group-${groupIndex}`}>
                    {group.section && group.section !== pinnedSectionLabel ? <div className="settings-select-group-label">{group.section}</div> : null}
                    {group.options.map(({ option, index }) => (
                      <button
                        type="button"
                        key={option.value}
                        id={`${id}-option-${index}`}
                        role="option"
                        data-value={option.value}
                        data-section={option.section}
                        aria-selected={option.value === value}
                        className={`settings-select-option${showActive && index === activeIndex ? " active" : ""}`}
                        tabIndex={-1}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choose(option)}
                      >
                        {option.icon ? <span className="settings-select-option-icon" aria-hidden="true">{option.icon}</span> : null}
                        <span className="settings-select-option-copy">
                          <strong>{option.label}</strong>
                          {option.description ? <small>{option.description}</small> : null}
                        </span>
                        {option.badge ? <span className="settings-chip">{option.badge}</span> : null}
                        {option.meta ? <span className="settings-select-option-meta">{option.meta}</span> : null}
                        {option.value === value ? (
                          <span className="settings-select-check" aria-hidden="true">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                )) : <p className="settings-select-state" role="status">{normalizedQuery && emptyQueryText ? emptyQueryText : emptyText}</p>}
              </div>
            </>
          ) : (
            <div className={`settings-select-state${status === "error" ? " error" : ""}`} role="status">
              <p>{status === "loading" ? loadingText : t("列表加载失败。", "The list could not be loaded.")}</p>
              {status === "error" && onRetry ? <button type="button" className="settings-button" onClick={onRetry}>{t("重试", "Try again")}</button> : null}
            </div>
          )}
          {actions.length || note ? (
            <div className="settings-select-footer">
              {note ? <p className="settings-select-note">{note}</p> : null}
              {actions.map((action, index) => (
                <button
                  type="button"
                  key={action.label}
                  id={`${id}-footer-option-${index}`}
                  className={showActive && footerActiveIndex === index ? " active" : ""}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => { if (pinned) return; if (!action.keepOpen) close(true); action.onSelect(); }}
                >
                  {action.icon ? <span className="settings-select-footer-icon" aria-hidden="true">{action.icon}</span> : null}
                  {action.label}
                </button>
              ))}
            </div>
          ) : null}
          {alert ? <p className="settings-select-alert" role="alert">{alert}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
