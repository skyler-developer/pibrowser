// The permission request bubble (E4), drawn in its own native view under the omnibox chip (main/
// permission-prompt-view.ts). It is Chrome's bubble: the site's name in bold and "wants to", one line per
// permission asked with Chrome's icon, then the choices as full-width tonal buttons in Chrome's order
// (allow on every visit, allow this time, never allow; or allow and block where no one-time grant exists),
// plus a close button. No button is the default action, so Enter never grants anything by itself; Escape
// closes the bubble in the main process, which leaves the request pending behind the chip.

import { useEffect, useId, useRef, useState } from "react";
import type { PermissionDecision, PermissionPopupState } from "../../shared/ipc";
import { PermissionIcon, isOneTimeGrant, permissionLine } from "./permission-text";
import { t } from "./ui-text";

export function PermissionPromptView() {
  const popup = window.piBrowserPermissionPopup;
  if (!popup) throw new Error("missing permission popup bridge");
  const [state, setState] = useState<PermissionPopupState | null>(null);
  const [pending, setPending] = useState<PermissionDecision | null>(null);
  const [error, setError] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const titleId = useId();
  /** The request shown, for the handlers that outlive a render. */
  const current = useRef<PermissionPopupState | null>(null);

  useEffect(() => {
    const offState = popup.onState((next) => {
      current.current = next;
      setState(next);
      setPending(null);
      setError("");
    });
    popup.ready();
    return offState;
    // The handlers close over refs only; the bridge is fixed for the view's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The view covers exactly the card: report the card's size after each change.
  useEffect(() => {
    const node = card.current;
    if (node && state) popup.resize(node.offsetWidth, node.offsetHeight);
  }, [state, pending, error, popup]);

  // Focus lands on the card itself, never on a button: Chrome's permission prompt has no default action.
  useEffect(() => {
    if (state) card.current?.focus({ preventScroll: true });
  }, [state]);

  const answer = async (decision: PermissionDecision) => {
    const shown = current.current;
    if (!shown || pending) return;
    setPending(decision);
    setError("");
    try {
      await popup.respond(shown.id, decision);
    } catch {
      // The main process closes the view on success; a failure leaves the bubble usable.
      if (current.current?.id === shown.id) setError(t("权限决定未发送，请重试", "The permission decision was not sent. Try again"));
    } finally {
      setPending(null);
    }
  };

  if (!state) return null;
  const oneTime = isOneTimeGrant(state.kinds);
  const disabled = pending !== null;
  return (
    <div className="permission-bubble" ref={card} role="dialog" aria-modal={false} aria-labelledby={titleId} tabIndex={-1} aria-busy={disabled}>
      <button type="button" className="nav permission-close" title={t("关闭（Esc）", "Close (Esc)")} aria-label={t("关闭", "Close")} disabled={disabled} onClick={() => popup.close()}>
        <svg className="toolbar-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M18 6 6 18M6 6l12 12" /></svg>
      </button>
      <p id={titleId} className="permission-title"><strong>{state.host}</strong>{t(" 想要：", " wants to")}</p>
      <ul className="permission-lines">
        {state.kinds.map((kind) => (
          <li key={kind}><PermissionIcon kind={kind} size={20} /><span>{permissionLine(kind, state.permission)}</span></li>
        ))}
      </ul>
      {error ? <p className="permission-error" role="alert">{error}</p> : null}
      <div className="permission-buttons">
        {oneTime ? (
          <button type="button" className="tonal" disabled={disabled} onClick={() => void answer("allow-always")}>{t("每次访问时都允许", "Allow on every visit")}</button>
        ) : null}
        <button type="button" className="tonal" disabled={disabled} onClick={() => void answer(oneTime ? "allow-once" : "allow-always")}>
          {oneTime ? t("仅限这一次", "Allow this time") : t("允许", "Allow")}
        </button>
        <button type="button" className="tonal" disabled={disabled} onClick={() => void answer("deny")}>{oneTime ? t("一律不允许", "Never allow") : t("屏蔽", "Block")}</button>
      </div>
    </div>
  );
}
