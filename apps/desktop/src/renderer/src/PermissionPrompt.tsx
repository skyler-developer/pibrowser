import { t } from "./ui-text";
import { useEffect, useId, useRef, useState } from "react";
import { LAYOUT, type PermissionDecision, type PermissionRequest } from "../../shared/ipc";

// This non-modal alert stays entirely in shell chrome: z-index cannot cover native page views.
// Explicit Escape is the same session-scoped denial as the existing “不允许” action.
export function PermissionPrompt({ railWidth, top }: { railWidth: number; top: number }) {
  const [request, setRequest] = useState<PermissionRequest | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState("");
  const titleId = useId();
  const descriptionId = useId();
  const deny = useRef<HTMLButtonElement>(null);
  const prompt = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const responding = useRef<number | null>(null);
  const currentRequest = useRef<PermissionRequest | null>(null);

  useEffect(() => window.piBrowser.permissions.onRequest((next) => {
    // Capture before mounting/focusing, so StrictMode replay cannot overwrite the trigger.
    if (!currentRequest.current) {
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    currentRequest.current = next;
    responding.current = null;
    restoreFocus.current = false;
    setPending(null);
    setError("");
    setRequest(next);
  }), []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (request) deny.current?.focus({ preventScroll: true });
      else if (restoreFocus.current) {
        restoreFocus.current = false;
        const target = previousFocus.current;
        // Never steal focus if the user already moved to a different shell control.
        if (document.activeElement !== document.body && document.activeElement !== document.documentElement) return;
        if (target?.isConnected && target !== document.body && target !== document.documentElement && !target.closest("[inert]") && !target.matches(":disabled")) target.focus({ preventScroll: true });
        else document.querySelector<HTMLElement>(t(".settings-head button, .page-overlay-search, .page-overlay-head button, .history-head button, button[title=\"设置\"]", ".settings-head button, .page-overlay-search, .page-overlay-head button, .history-head button, button[title=\"Settings\"]"))?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);

  const answer = async (decision: PermissionDecision) => {
    const active = currentRequest.current;
    if (!active || responding.current === active.id) return;
    responding.current = active.id;
    setPending(active.id);
    setError("");
    try {
      await window.piBrowser.permissions.respond(active.id, decision);
      if (currentRequest.current?.id !== active.id) return;
      restoreFocus.current = Boolean(prompt.current?.contains(document.activeElement));
      currentRequest.current = null;
      setRequest(null);
    } catch {
      if (currentRequest.current?.id === active.id) setError(t("权限决定未发送，请重试", "The permission decision was not sent. Try again"));
    } finally {
      if (responding.current === active.id) {
        responding.current = null;
        setPending(null);
      }
    }
  };

  useEffect(() => {
    if (!request) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      void answer("deny");
    };
    // The permission is topmost, including when focus moved to another shell surface.
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [request]);

  if (!request) return null;
  const busy = pending === request.id;
  const twoButtons = request.kind === "notifications";

  return (
    <div
      ref={prompt}
      className="permission-pop"
      style={{
        left: Math.max(railWidth + 8, 80), right: 8, top: top + 4,
        width: "auto", height: LAYOUT.stripHeight - 8, maxHeight: LAYOUT.stripHeight - 8,
        boxSizing: "border-box", padding: "0 8px", flexDirection: "row", alignItems: "center",
        overflow: "auto", gap: 8,
      }}
      role="alertdialog"
      aria-modal={false}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy}
    >
      <svg className="toolbar-icon" width="16" height="16" style={{ flexShrink: 0 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z" /><path d="M12 8v5m0 3h.01" />
      </svg>
      <div style={{ flex: "1 1 auto", minWidth: 0, fontSize: 13, lineHeight: "16px" }}>
        <strong id={titleId} title={request.origin} style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{request.origin}</strong>
        <p id={descriptionId} title={t(`想要使用${request.label}`, `wants to use ${request.label}`)} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13, lineHeight: "16px" }}>
          {error ? <span role="alert">{error}</span> : busy ? t("正在发送权限决定…", "Sending the decision…") : t(`想要使用${request.label}`, `wants to use ${request.label}`)}
        </p>
      </div>
      <div className="permission-actions" style={{ flexDirection: "row", flexShrink: 0 }}>
        <button type="button" className="nav" style={{ width: "auto", whiteSpace: "nowrap", minHeight: 32 }} aria-disabled={busy} onClick={() => void answer("allow-once")}>{twoButtons ? t("允许", "Allow") : t("仅本次允许", "Allow once")}</button>
        {!twoButtons ? <button type="button" className="nav" style={{ width: "auto", whiteSpace: "nowrap", minHeight: 32 }} aria-disabled={busy} onClick={() => void answer("allow-always")}>{t("每次访问都允许", "Allow every time")}</button> : null}
        <button ref={deny} type="button" className="nav" style={{ width: "auto", whiteSpace: "nowrap", minHeight: 32 }} title={t("不允许（Esc）", "Don't allow (Esc)")} aria-disabled={busy} onClick={() => void answer("deny")}>{t("不允许", "Don't allow")}</button>
      </div>
    </div>
  );
}
