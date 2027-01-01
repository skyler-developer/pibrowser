// The regeneration popover's own state and layout: which reply's menu is open, whether it shows the
// two items or the model list, and where it fits in the message log. AgentPanel hands the result to
// its rows through EntryView; nothing here reaches back into the panel.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

export interface RegenMenu {
  regenMenuKey: number | null;
  setRegenMenuKey: (key: number | null) => void;
  regenMenuView: "main" | "models";
  setRegenMenuView: (view: "main" | "models") => void;
  regenMenuPointer: boolean;
  setRegenMenuPointer: (pointer: boolean) => void;
  regenMenuUp: boolean;
  regenMenuMaxH: number | null;
  regenMenuRef: React.RefObject<HTMLDivElement | null>;
  regenTriggerRef: React.RefObject<HTMLButtonElement | null>;
  closeRegenMenu: (restoreFocus: boolean) => void;
  openRegenModels: () => void;
  onRegenMenuKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

/** The open menu: the reply it belongs to, the conversation that reply is in, and where it sits. */
type OpenMenu = { conversationId: string; key: number; up: boolean; maxH: number | null };

/** The regeneration menu of the conversation on screen; `activeId` closes it whenever another
 * conversation comes on screen, like every other view-local state of the panel. */
export function useRegenMenu(activeId: string): RegenMenu {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  /** The regeneration popover shows two items first; 切换模型 swaps it to the model list. */
  const [regenMenuView, setRegenMenuView] = useState<"main" | "models">("main");
  // The popover was opened by a pointer (a click carries a click count, a key press does not), so
  // its focused row stays plain until a key moves the focus.
  const [regenMenuPointer, setRegenMenuPointer] = useState(false);
  /** The open regeneration menu and its trigger: Esc and outside-pointer close hand focus back. */
  const regenMenuRef = useRef<HTMLDivElement>(null);
  const regenTriggerRef = useRef<HTMLButtonElement | null>(null);

  // A regeneration menu belongs to the conversation on screen: another one coming on screen closes
  // it, like every other view-local state of the panel.
  const [seenActiveId, setSeenActiveId] = useState(activeId);
  if (seenActiveId !== activeId) {
    setSeenActiveId(activeId);
    setOpen(null);
    setRegenMenuView("main");
  }
  const menu = open?.conversationId === activeId ? open : null;
  const regenMenuKey = menu?.key ?? null;
  /** Flipped upward when the popover would run off the bottom of the message log, and capped to
   * the room on its opening side so a long model list never disappears below the log's fold. */
  const regenMenuUp = menu?.up ?? false;
  const regenMenuMaxH = menu?.maxH ?? null;

  const setRegenMenuKey = (key: number | null) => {
    setOpen(key === null ? null : { conversationId: activeId, key, up: false, maxH: null });
  };

  // The regeneration menu closes on any pointer outside itself and its trigger, the way Tabbit's
  // listbox does; focus stays where the user pointed, so it is only handed back on keyboard close.
  useEffect(() => {
    if (regenMenuKey === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (regenMenuRef.current?.contains(target) || regenTriggerRef.current?.contains(target))) return;
      setOpen(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [regenMenuKey]);

  /** Closes the regeneration menu and, for keyboard close, hands focus back to its trigger. */
  const closeRegenMenu = (restoreFocus: boolean) => {
    setOpen(null);
    setRegenMenuView("main");
    if (restoreFocus) regenTriggerRef.current?.focus({ preventScroll: true });
  };

  /** 切换模型 swaps the popover to the model list, the way Tabbit's item opens its 可用模型 list. */
  const openRegenModels = () => setRegenMenuView("models");

  /** Opens and view swaps both land on the first enabled item, the way Tabbit's listbox opens on an
   * option; a layout effect runs after the commit, so the old view's buttons never take the focus.
   * It also lays the popover out against the message log: measurements use the footer rect and
   * the menu's content height only, never its currently rendered position, so re-measuring after
   * the view swap (or after an earlier flip) lands on the same side. */
  useLayoutEffect(() => {
    const popover = regenMenuRef.current;
    if (!popover || regenMenuKey === null) return;
    popover.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const log = popover.closest(".agent-log");
    const anchor = popover.parentElement;
    if (!log || !anchor) return;
    const bounds = log.getBoundingClientRect();
    const footer = anchor.getBoundingClientRect();
    const below = bounds.bottom - footer.bottom - 4 - 8;
    const above = footer.top - bounds.top - 4 - 8;
    const needed = popover.scrollHeight;
    const up = below < needed && above > below;
    const maxH = Math.max(64, Math.min(220, up ? above : below));
    setOpen((current) => current && current.key === regenMenuKey ? { ...current, up, maxH } : current);
  }, [regenMenuKey, regenMenuView]);

  /** Menu keys for the regeneration menu: Esc/Tab close and return focus to the trigger (the row
   * menu does the same), arrows move between items the way the history row menu does. */
  const onRegenMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      closeRegenMenu(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(regenMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])') ?? [])
      .filter((element) => element.getClientRects().length > 0);
    if (!items.length) return;
    event.preventDefault();
    setRegenMenuPointer(false);
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (current < 0 ? 0 : (current + 1) % items.length)
      : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
    // Plain focus scrolls the long model list's own overflow, so the moved-to row stays visible.
    items[index]?.focus();
  };

  return {
    regenMenuKey, setRegenMenuKey,
    regenMenuView, setRegenMenuView,
    regenMenuPointer, setRegenMenuPointer,
    regenMenuUp, regenMenuMaxH,
    regenMenuRef, regenTriggerRef,
    closeRegenMenu, openRegenModels, onRegenMenuKeyDown,
  };
}
