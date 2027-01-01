// The three popovers the address bar opens beside itself: the translation panel, the site-info
// panel and the page-zoom chip. Each is drawn by the main process above the native page, so the
// bar only tracks whether it is open and hands focus back when it closes.

import { useEffect, useRef, useState, type RefObject } from "react";

/** The translation panel: which tab's panel is open, and the trigger that takes focus back. */
export function useTranslationPanel() {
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
  return { translationPanel, translationTrigger };
}

/** The site-info panel: the main process reports it open and closed, and asks for the trigger or
 * the address field when focus has to come back. */
export function useSiteInfoPopup({ siteTrigger, input }: {
  siteTrigger: RefObject<HTMLButtonElement | null>;
  input: RefObject<HTMLInputElement | null>;
}) {
  const [siteOpen, setSiteOpen] = useState(false);
  useEffect(() => window.piBrowser.shell.onSiteInfoChanged(({ open, focus }) => {
    setSiteOpen(open);
    if (focus === "trigger") (siteTrigger.current ?? input.current)?.focus({ preventScroll: true });
    if (focus === "address") input.current?.focus({ preventScroll: true });
  }), [input, siteTrigger]);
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
  }, [siteOpen, siteTrigger]);
  return siteOpen;
}

/** The page-zoom chip's panel: nonmodal, so Tab leaves naturally and outside clicks never steal
 * focus back. It belongs to the page it was opened on (`context`). */
export function useZoomPopup({ zoomTrigger, zoomPanel, context }: {
  zoomTrigger: RefObject<HTMLButtonElement | null>;
  zoomPanel: RefObject<HTMLDivElement | null>;
  context: string;
}) {
  const [zoomContext, setZoomContext] = useState<string | null>(null);
  const zoomOpen = zoomContext === context;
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
  }, [zoomOpen, zoomPanel, zoomTrigger]);
  return { zoomOpen, setZoomContext };
}
