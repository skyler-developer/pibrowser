// One tooltip for every shell element that carries a `title`. On hover or keyboard focus the `title`
// moves off the element so the native tooltip does not compete with the one drawn over the page.
// This layer handles pointer and focus, then measures and places the tooltip for ShellTooltipView.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TooltipContent } from "./ShellTooltipView";
import { placeTooltip, type TooltipPlacement } from "./tooltip-placement";

interface Held {
  /** Changes for each element the pointer or focus moves to, so the tooltip enters afresh. */
  visit: number;
  anchor: Element;
  text: string;
  shortcut?: string;
  /** This layer holds the `title`; the element does not have it. */
  borrowed: boolean;
  /** The element's own `aria-describedby` before the tooltip stood in for it; null when it had none. */
  describedBy: string | null;
  shown: boolean;
}

const TOOLTIP_ID = "pi-browser-tooltip";
const DESCRIBED_BY = "aria-describedby";
const HOVER_DELAY = 300;

function toElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

function restoreAnchor(entry: Held): void {
  entry.anchor.setAttribute("title", entry.text);
  if (entry.describedBy === null) entry.anchor.removeAttribute(DESCRIBED_BY);
  else entry.anchor.setAttribute(DESCRIBED_BY, entry.describedBy);
  entry.borrowed = false;
}

/** The closest titled element, taking into account the title that is currently held. */
function findAnchor(target: Element, entry: Held | null): Element | null {
  const titled = target.closest("[title]");
  if (entry?.anchor.contains(target) && (!titled || !entry.anchor.contains(titled))) return entry.anchor;
  return titled;
}

export function TooltipLayer() {
  const [held, setHeld] = useState<Held | null>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const current = useRef<Held | null>(null);
  const observer = useRef<MutationObserver | null>(null);
  const visits = useRef(0);
  const hoverTimer = useRef<number | null>(null);
  /** Whether a tooltip is with the view, so it is told to hide once and only then. */
  const sent = useRef(false);
  /** Where the anchor was when the tooltip shown for it was placed; null while none is shown. */
  const placedAt = useRef<{ top: number; left: number } | null>(null);

  const publish = useCallback(() => setHeld(current.current ? { ...current.current } : null), []);

  const cancelHover = useCallback(() => {
    if (hoverTimer.current === null) return;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);

  const withdraw = useCallback(() => {
    if (!sent.current) return;
    sent.current = false;
    window.piBrowser.shell.hideTooltip();
  }, []);

  /** Gives the `title` and the `aria-describedby` back and forgets the element. */
  const release = useCallback(() => {
    cancelHover();
    const entry = current.current;
    if (!entry) return;
    observer.current?.disconnect();
    if (entry.borrowed) {
      // While the `title` is held, the drawn tooltip stands in as the element's description.
      restoreAnchor(entry);
    }
    current.current = null;
    publish();
  }, [cancelHover, publish]);

  /** Hides the tooltip while the element keeps being hovered or focused. */
  const conceal = useCallback(() => {
    cancelHover();
    const entry = current.current;
    if (!entry?.shown) return;
    entry.shown = false;
    publish();
  }, [cancelHover, publish]);

  /** Takes the `title` immediately, then shows it on focus or after a pointer dwell. */
  const hold = useCallback((anchor: Element, delay = 0) => {
    const text = anchor.getAttribute("title");
    if (!text?.trim()) return;
    anchor.removeAttribute("title");
    const describedBy = anchor.getAttribute(DESCRIBED_BY);
    anchor.setAttribute(DESCRIBED_BY, describedBy ? describedBy + " " + TOOLTIP_ID : TOOLTIP_ID);
    observer.current?.disconnect();
    observer.current?.observe(anchor, { attributes: true, attributeFilter: ["title", "data-tooltip-shortcut"] });
    // An element removed under the pointer (a closed tab, a re-rendered row) never reports the pointer leaving.
    observer.current?.observe(document.body, { childList: true, subtree: true });
    const entry: Held = {
      visit: ++visits.current, anchor, text,
      shortcut: anchor.getAttribute("data-tooltip-shortcut")?.trim() || undefined,
      borrowed: true, describedBy, shown: delay === 0,
    };
    current.current = entry;
    publish();
    if (delay > 0) {
      hoverTimer.current = window.setTimeout(() => {
        hoverTimer.current = null;
        if (current.current !== entry || !entry.anchor.isConnected) return;
        entry.shown = true;
        publish();
      }, delay);
    }
  }, [publish]);

  // React writes a changed `title` back onto a hovered element; the tooltip follows the new text.
  useEffect(() => {
    const watcher = new MutationObserver(() => {
      const entry = current.current;
      if (!entry) return;
      if (!entry.anchor.isConnected) {
        release();
        return;
      }
      if (!entry.borrowed) return;
      const title = entry.anchor.getAttribute("title");
      if (title !== null) {
        entry.anchor.removeAttribute("title");
        if (!title.trim()) {
          release();
          return;
        }
      }
      const text = title ?? entry.text;
      const shortcut = entry.anchor.getAttribute("data-tooltip-shortcut")?.trim() || undefined;
      if (entry.text === text && entry.shortcut === shortcut) return;
      entry.text = text;
      entry.shortcut = shortcut;
      publish();
    });
    observer.current = watcher;
    return () => {
      watcher.disconnect();
      observer.current = null;
    };
  }, [publish, release]);

  useEffect(() => {
    const over = (event: PointerEvent) => {
      const target = toElement(event.target);
      if (!target) return;
      const entry = current.current;
      // A titled element inside the held one (a close button on a titled tab) shows its own title.
      const anchor = findAnchor(target, entry);
      if (entry?.anchor === anchor) return;
      const delay = !entry?.shown && anchor?.closest(".agent-input") ? HOVER_DELAY : 0;
      if (entry) release();
      if (anchor) hold(anchor, delay);
    };
    const out = (event: PointerEvent) => {
      const target = toElement(event.target);
      const entry = current.current;
      if (!entry || !target || !entry.anchor.contains(target)) return;
      if (event.relatedTarget instanceof Node && entry.anchor.contains(event.relatedTarget)) return;
      if (toElement(event.relatedTarget)?.closest("[title]")) return; // The following pointerover replaces it.
      if (entry.anchor.matches(":focus-within")) conceal();
      else release();
    };
    const focusIn = (event: FocusEvent) => {
      const target = toElement(event.target);
      if (!target) return;
      const entry = current.current;
      const anchor = findAnchor(target, entry);
      if (!anchor) return;
      if (entry?.anchor === anchor) {
        if (entry.borrowed && !entry.shown && target.matches(":focus-visible")) {
          cancelHover();
          entry.shown = true;
          publish();
        }
        return;
      }
      if (entry) release();
      hold(anchor);
    };
    const focusOut = (event: FocusEvent) => {
      const target = toElement(event.target);
      const entry = current.current;
      if (!entry || !target || !entry.anchor.contains(target)) return;
      if (event.relatedTarget instanceof Node && entry.anchor.contains(event.relatedTarget)) return;
      if (entry.anchor.matches(":hover")) conceal();
      else release();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") conceal();
    };
    const onScroll = (event: Event) => {
      // Only a scroller that holds the anchor can detach the tooltip from it; an unrelated scroll
      // (the conversation log following its tail while a composer control is hovered) leaves the
      // anchor where it is, so the tooltip and its pending dwell both survive — unless the anchor
      // itself moved, which would leave a placed tooltip pointing at the wrong place.
      const entry = current.current;
      if (!entry) return;
      const target = event.target;
      if (target instanceof Node && !target.contains(entry.anchor)) {
        const placed = placedAt.current;
        if (!entry.shown || !placed) return;
        const rect = entry.anchor.getBoundingClientRect();
        if (Math.abs(rect.top - placed.top) < 1 && Math.abs(rect.left - placed.left) < 1) return;
      }
      conceal();
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focusIn);
    document.addEventListener("focusout", focusOut);
    // A press, Esc, scrolling, a resized window or an inactive window hides the tooltip; it returns
    // once the pointer or focus enters the element again.
    document.addEventListener("pointerdown", conceal, true);
    document.addEventListener("keydown", keyDown);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", conceal);
    window.addEventListener("blur", conceal);
    // A press inside the tooltip view (main/shell-tooltip.ts) hides the tooltip the same way.
    const offConcealed = window.piBrowser.shell.onTooltipConcealed(conceal);
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focusIn);
      document.removeEventListener("focusout", focusOut);
      document.removeEventListener("pointerdown", conceal, true);
      document.removeEventListener("keydown", keyDown);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", conceal);
      window.removeEventListener("blur", conceal);
      offConcealed();
      cancelHover();
      withdraw();
    };
  }, [hold, release, conceal, publish, cancelHover, withdraw]);

  // Measures the tooltip on the hidden ruler and hands its box to the native view.
  useLayoutEffect(() => {
    const entry = current.current;
    const element = ruler.current;
    if (!held?.shown || !entry || !element) {
      placedAt.current = null;
      withdraw();
      return;
    }
    if (entry.visit !== held.visit) return;
    if (!entry.anchor.isConnected || !entry.anchor.getClientRects().length) {
      release();
      withdraw();
      return;
    }
    const tip = element.getBoundingClientRect();
    const anchor = entry.anchor.getBoundingClientRect();
    placedAt.current = { top: anchor.top, left: anchor.left };
    const width = Math.ceil(tip.width);
    const height = Math.ceil(tip.height);
    const preferredSide = entry.anchor.closest(".agent-input") ? "top" : "bottom";
    const placed: TooltipPlacement | null = placeTooltip(anchor, { width, height }, { width: window.innerWidth, height: window.innerHeight }, preferredSide);
    if (!placed) {
      // Larger than the window on every side: this element keeps the native tooltip until the pointer leaves.
      observer.current?.disconnect();
      observer.current?.observe(document.body, { childList: true, subtree: true });
      restoreAnchor(entry);
      entry.shown = false;
      withdraw();
      publish();
      return;
    }
    sent.current = true;
    let superseded = false;
    void window.piBrowser.shell.showTooltip({ visit: held.visit, text: held.text, shortcut: held.shortcut, ...placed, width, height }).then((shown) => {
      // The view is not loaded yet (right after a window opens): the native tooltip stands in for now.
      if (shown || superseded || current.current !== entry || !entry.shown) return;
      release();
      withdraw();
    });
    return () => { superseded = true; };
  }, [held, publish, release, withdraw]);

  // The held element points at the ruler for its accessible description.
  return (
    <div ref={ruler} id={TOOLTIP_ID} role="tooltip" className="tooltip tooltip-ruler">
      {held ? <TooltipContent text={held.text} shortcut={held.shortcut} /> : null}
    </div>
  );
}
