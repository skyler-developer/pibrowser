import { t } from "./ui-text";
import { useEffect, useId, useRef, useState } from "react";
import { LAYOUT, type AuthRequest } from "../../shared/ipc";

// A server's login dialog needs two text inputs, which a native message box cannot offer. Like the
// permission alert, this form stays in shell chrome: z-index cannot cover native page views. Only
// the newest request is shown.
export function AuthPrompt({ railWidth, top }: { railWidth: number; top: number }) {
  const [request, setRequest] = useState<AuthRequest | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const usernameField = useRef<HTMLInputElement>(null);
  const current = useRef<AuthRequest | null>(null);
  const sending = useRef(false);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => window.piBrowser.auth.onRequest((next) => {
    current.current = next;
    sending.current = false;
    setUsername("");
    setPassword("");
    setBusy(false);
    setRequest(next);
  }), []);

  useEffect(() => {
    if (request) usernameField.current?.focus({ preventScroll: true });
  }, [request]);

  useEffect(() => window.piBrowser.auth.onCancel((id) => {
    if (current.current?.id !== id) return;
    current.current = null;
    setRequest(null);
  }), []);

  const respond = async (credentials: string[] | null) => {
    const active = current.current;
    if (!active || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await window.piBrowser.auth.respond(active.id, credentials);
    } catch {
      // The page that asked is gone; nothing is left to answer.
    } finally {
      if (current.current?.id === active.id) {
        current.current = null;
        setRequest(null);
      }
    }
  };

  useEffect(() => {
    if (!request) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      void respond(null);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [request]);

  if (!request) return null;
  const fieldStyle = { width: 140, height: 28, fontSize: 13, flexShrink: 0 } as const;

  return (
    <form
      className="permission-pop"
      style={{
        left: Math.max(railWidth + 8, 80), right: 8, top: top + 4,
        width: "auto", height: LAYOUT.stripHeight - 8, maxHeight: LAYOUT.stripHeight - 8,
        boxSizing: "border-box", padding: "0 8px", flexDirection: "row", alignItems: "center",
        overflow: "auto", gap: 8,
      }}
      role="dialog"
      aria-modal={false}
      aria-labelledby={titleId}
      aria-describedby={messageId}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        void respond([username, password]);
      }}
    >
      <div style={{ flex: "1 1 auto", minWidth: 0, fontSize: 13, lineHeight: "16px" }}>
        <strong id={titleId} title={request.title} style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{request.title}</strong>
        <p id={messageId} title={request.message} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13, lineHeight: "16px" }}>{request.message}</p>
      </div>
      <input ref={usernameField} type="text" value={username} placeholder={t("用户名", "Username")} aria-label={t("用户名", "Username")} autoComplete="off" disabled={busy} onChange={(event) => setUsername(event.target.value)} style={fieldStyle} />
      <input type="password" value={password} placeholder={t("密码", "Password")} aria-label={t("密码", "Password")} autoComplete="off" disabled={busy} onChange={(event) => setPassword(event.target.value)} style={fieldStyle} />
      <div className="permission-actions" style={{ flexDirection: "row", flexShrink: 0 }}>
        <button type="submit" className="nav" style={{ width: "auto", whiteSpace: "nowrap", minHeight: 32 }} aria-disabled={busy}>{t("登录", "Sign in")}</button>
        <button type="button" className="nav" style={{ width: "auto", whiteSpace: "nowrap", minHeight: 32 }} title={t("取消（Esc）", "Cancel (Esc)")} aria-disabled={busy} onClick={() => void respond(null)}>{t("取消", "Cancel")}</button>
      </div>
    </form>
  );
}
