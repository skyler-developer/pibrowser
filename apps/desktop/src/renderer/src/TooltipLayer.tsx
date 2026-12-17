// One tooltip for every shell element that carries a `title`. On hover or keyboard focus the `title`
// moves off the element, so the native tooltip never appears, and the text is drawn at once beside it
// in a native view the main process places over the page area (main/shell-tooltip.ts); it goes back
// when the pointer and the focus have both left. This layer keeps the pointer and focus handling and
// measures and places the tooltip; the view paints it with the same `.tooltip` styles.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { placeTooltip, type TooltipPlacement } from "./tooltip-placement";

interface Held {
  /** Changes for each element the pointer or focus moves to, so the tooltip enters afresh. */
  visit: number;
  anchor: Element;
  text: string;
  /** This layer holds the `title`; the element does not have it. */
  borrowed: boolean;
  /** The element's own `aria-describedby` before the tooltip stood in for it; null when it had none. */
  describedBy: string | null;
  shown: boolean;
}

const TOOLTIP_ID = "pi-browser-tooltip";
const DESCRIBED_BY = "aria-describedby";

function toElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

/** Puts back the element's own `aria-describedby` once the tooltip no longer describes it. */
function restoreDescription(entry: Held): void {
  if (entry.describedBy === null) entry.anchor.removeAttribute(DESCRIBED_BY);
  else entry.anchor.setAttribute(DESCRIBED_BY, entry.describedBy);
}

export function TooltipLayer() {
  const [held, setHeld] = useState<Held | null>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const current = useRef<Held | null>(null);
  const observer = useRef<MutationObserver | null>(null);
  const visits = useRef(0);
  /** Whether a tooltip is with the view, so it is told to hide once and only then. */
  const sent = useRef(false);

  const publish = useCallback(() => setHeld(current.current ? { ...current.current } : null), []);

  const withdraw = useCallback(() => {
    if (!sent.current) return;
    sent.current = false;
    window.piBrowser.shell.hideTooltip();
  }, []);

  /** Gives the `title` and the `aria-describedby` back and forgets the element. */
  const release = useCallback(() => {
    const entry = current.current;
    if (!entry) return;
    observer.current?.disconnect();
    if (entry.borrowed) {
      // While the `title` is held, the drawn tooltip stands in as the element's description.
      entry.anchor.setAttribute("title", entry.text);
      restoreDescription(entry);
    }
    current.current = null;
    publish();
  }, [publish]);

  /** Hides the tooltip while the element keeps being hovered or focused. */
  const conceal = useCallback(() => {
    const entry = current.current;
    if (!entry?.shown) return;
    entry.shown = false;
    publish();
  }, [publish]);

  /** Takes the `title` of an element and shows it as a tooltip. */
  const hold = useCallback((anchor: Element) => {
    const text = anchor.getAttribute("title");
    if (!text?.trim()) return;
    anchor.removeAttribute("title");
    const describedBy = anchor.getAttribute(DESCRIBED_BY);
    anchor.setAttribute(DESCRIBED_BY, TOOLTIP_ID);
    observer.current?.disconnect();
    observer.current?.observe(anchor, { attributes: true, attributeFilter: ["title"] });
    // An element removed under the pointer (a closed tab, a re-rendered row) never reports the pointer leaving.
    observer.current?.observe(document.body, { childList: true, subtree: true });
    current.current = { visit: ++visits.current, anchor, text, borrowed: true, describedBy, shown: true };
    publish();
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
      if (title === null) return;
      entry.anchor.removeAttribute("title");
      if (!title.trim()) {
        release();
        return;
      }
      entry.text = title;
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
      const anchor = target.closest("[title]");
      if (entry?.anchor === anchor) {
        if (!entry.shown && entry.borrowed) {
          entry.shown = true;
          publish();
        }
        return;
      }
      if (entry && !anchor && entry.anchor.contains(target)) return;
      if (entry) release();
      if (anchor) hold(anchor);
    };
    const out = (event: PointerEvent) => {
      const target = toElement(event.target);
      const entry = current.current;
      if (!entry || !target || !entry.anchor.contains(target)) return;
      if (event.relatedTarget instanceof Node && entry.anchor.contains(event.relatedTarget)) return;
      if (entry.anchor.matches(":focus-within")) conceal();
      else release();
    };
    const focusIn = (event: FocusEvent) => {
      const anchor = toElement(event.target)?.closest("[title]");
      if (!anchor || current.current?.anchor === anchor) return;
      if (current.current) release();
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
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focusIn);
    document.addEventListener("focusout", focusOut);
    // A press, Esc, scrolling, a resized window or an inactive window hides the tooltip; it returns
    // once the pointer or focus enters the element again.
    document.addEventListener("pointerdown", conceal, true);
    document.addEventListener("keydown", keyDown);
    document.addEventListener("scroll", conceal, true);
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
      document.removeEventListener("scroll", conceal, true);
      window.removeEventListener("resize", conceal);
      window.removeEventListener("blur", conceal);
      offConcealed();
      withdraw();
    };
  }, [hold, release, conceal, publish, withdraw]);

  // Measures the tooltip on the hidden ruler and hands its box to the native view.
  useLayoutEffect(() => {
    const entry = current.current;
    const element = ruler.current;
    if (!entry?.shown || !element) {
      withdraw();
      return;
    }
    const tip = element.getBoundingClientRect();
    const anchor = entry.anchor.getBoundingClientRect();
    const placed: TooltipPlacement | null = placeTooltip(anchor, { width: Math.ceil(tip.width), height: Math.ceil(tip.height) }, { width: window.innerWidth, height: window.innerHeight });
    if (!placed) {
      // Larger than the window on every side: this element keeps the native tooltip until the pointer leaves.
      observer.current?.disconnect();
      observer.current?.observe(document.body, { childList: true, subtree: true });
      entry.anchor.setAttribute("title", entry.text);
      restoreDescription(entry);
      entry.borrowed = false;
      entry.shown = false;
      withdraw();
      publish();
      return;
    }
    sent.current = true;
    void window.piBrowser.shell.showTooltip({ visit: entry.visit, text: entry.text, arrow: placed.arrow, side: placed.side, left: placed.left, top: placed.top, width: Math.ceil(tip.width), height: Math.ceil(tip.height) }).then((shown) => {
      // The view is not loaded yet (right after a window opens): the native tooltip stands in for now.
      if (shown || current.current !== entry) return;
      entry.anchor.setAttribute("title", entry.text);
      restoreDescription(entry);
      entry.borrowed = false;
      entry.shown = false;
      sent.current = false;
      publish();
    });
  }, [held, publish, withdraw]);

  // The ruler is invisible but stays in the accessibility tree: it is the description the held element points to.
  return <div ref={ruler} id={TOOLTIP_ID} role="tooltip" className="tooltip tooltip-ruler">{held?.text ?? ""}</div>;
}
