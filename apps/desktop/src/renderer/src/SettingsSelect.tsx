import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

export type SettingsSelectOption<V extends string> = {
  value: V;
  label: string;
  description?: string;
  tag?: string;
};

// Custom dropdown for setting rows: the native <select> popup ignores the shell theme, so this
// renders a trigger button plus an anchored listbox that follows the shell tokens. Selection is
// the only commit path (no blur), matching the settings page's save-immediately semantics.
export function SettingsSelect<V extends string>({ id, value, options, onChange, describedBy, labelled = false, disabled = false, label, menuTitle, align = "right", className }: {
  id: string;
  value: V;
  options: ReadonlyArray<SettingsSelectOption<V>>;
  onChange: (value: V) => void;
  describedBy?: string;
  labelled?: boolean;
  disabled?: boolean;
  label?: string;
  menuTitle?: string;
  align?: "left" | "right";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const typeahead = useRef({ keys: "", at: 0 });

  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const selected = options[selectedIndex];

  const close = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const choose = (option: SettingsSelectOption<V>) => {
    if (option.value !== value) onChange(option.value);
    close();
  };

  const openMenu = () => {
    typeahead.current = { keys: "", at: 0 };
    setActive(selectedIndex);
    setOpen(true);
  };

  // When the menu opens, focus it for keyboard use and flip it above the trigger when the
  // scrollable settings body has no room below (the menu would otherwise be clipped).
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (trigger && menu) {
      const scroller = trigger.closest<HTMLElement>(".settings-body, [data-select-scroll]");
      const bounds = (scroller ?? document.documentElement).getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const below = bounds.bottom - triggerRect.bottom - 6;
      const above = triggerRect.top - bounds.top - 6;
      setUp(above > below && below < menuRect.height);
    }
    menuRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Close on presses outside the control and on ancestor scrolling (the menu is positioned
  // relative to the trigger, so scrolling would detach it).
  useEffect(() => {
    if (!open) return;
    const containsTarget = (target: EventTarget | null) => target instanceof Node && Boolean(rootRef.current?.contains(target));
    const onPointerDown = (event: PointerEvent) => {
      if (!containsTarget(event.target)) setOpen(false);
    };
    const onScroll = (event: Event) => {
      if (!containsTarget(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Scroll the menu itself; scrollIntoView would also scroll the settings body and close us.
    const menu = menuRef.current;
    const option = document.getElementById(`${id}-option-${active}`);
    if (!menu || !option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  }, [active, open, id]);

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) openMenu();
    }
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const count = options.length;
    if (event.key === "Escape") {
      event.preventDefault();
      // Consume Escape here so the settings surface does not also close (top layer first).
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => (current + 1) % count);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => (current - 1 + count) % count);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(count - 1);
    } else if (event.key === "Enter" || (event.key === " " && !typeahead.current.keys)) {
      event.preventDefault();
      const option = options[active];
      if (option) choose(option);
    } else if (event.key === "Tab") {
      close();
    } else if (label && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = event.timeStamp;
      const keys = (now - typeahead.current.at < 650 ? typeahead.current.keys : "") + event.key.toLocaleLowerCase();
      typeahead.current = { keys, at: now };
      const prefix = /^(.)(?:\1)+$/u.test(keys) ? keys[0]! : keys;
      const match = options.findIndex((_, index) => options[(index + active + 1) % count]?.label.toLocaleLowerCase().startsWith(prefix));
      if (match >= 0) setActive((match + active + 1) % count);
      event.preventDefault();
    }
  };

  return (
    <div className={`settings-select${open ? " open" : ""}${up ? " up" : ""}${className ? " " + className : ""}`} data-align={align} ref={rootRef}>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        className="settings-select-trigger"
        role={labelled || label ? "combobox" : undefined}
        aria-label={label}
        aria-labelledby={labelled ? id + "-label" : undefined}
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="settings-select-value">{selected ? selected.label + (selected.tag ? ` (${selected.tag})` : "") : value}</span>
        <span className="settings-select-caret" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
        </span>
      </button>
      {open ? (
        <div
          id={`${id}-menu`}
          className="settings-select-menu"
          role="listbox"
          aria-label={label}
          aria-labelledby={label ? undefined : `${id}-label`}
          ref={menuRef}
          tabIndex={-1}
          aria-activedescendant={options[active] ? `${id}-option-${active}` : undefined}
          onKeyDown={onMenuKeyDown}
        >
          {menuTitle ? <div className="settings-select-heading" aria-hidden="true">{menuTitle}</div> : null}
          {options.map((option, index) => (
            <button
              type="button"
              key={option.value}
              id={`${id}-option-${index}`}
              role="option"
              data-value={option.value}
              aria-selected={option.value === value}
              className={`settings-select-option${index === active ? " active" : ""}`}
              tabIndex={-1}
              onPointerMove={() => { if (label) setActive(index); }}
              onClick={() => choose(option)}
            >
              <span className="settings-select-option-copy">
                <strong>{option.label}{option.tag ? <span className="settings-select-tag">{option.tag}</span> : null}</strong>
                {option.description ? <small>{option.description}</small> : null}
              </span>
              {option.value === value ? (
                <span className="settings-select-check" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
