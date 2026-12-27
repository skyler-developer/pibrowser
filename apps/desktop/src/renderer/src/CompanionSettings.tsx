import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { COMPANION_PORT } from "@pibrowser/companion-protocol";
import type { CompanionSettingsView } from "../../shared/companion";
import { SettingRow } from "./SettingRow";
import { t } from "./ui-text";

export function CompanionSettings() {
  const [view, setView] = useState<CompanionSettingsView | null>(null);
  const [endpoint, setEndpoint] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(false);
  const api = window.piBrowser.companion;

  useEffect(() => {
    mounted.current = true;
    let changes = 0;
    const off = api.onChanged((next) => { changes++; setView(next); });
    void api.get().then((next) => {
      if (!mounted.current || changes) return;
      setView(next);
      setEndpoint(next.endpoint);
    }).catch(() => {
      if (mounted.current) setError(t("请在普通窗口打开手机连接设置。", "Open mobile connection settings in a regular window."));
    });
    return () => { mounted.current = false; off(); };
  }, [api]);

  const link = view?.invitation?.link;
  const qr = useMemo(() => {
    if (!link) return undefined;
    const image = qrcode(0, "M");
    image.addData(link);
    image.make();
    return image.createDataURL(4, 16);
  }, [link]);

  async function update(action: () => Promise<CompanionSettingsView>, message = ""): Promise<void> {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const next = await action();
      if (mounted.current) { setView(next); setStatus(message); }
    } catch {
      if (mounted.current) setError(t("操作未完成。请检查连接地址、端口或配对状态，再试一次。", "The action did not complete. Check the address, port, or pairing status and try again."));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const pending = view?.invitation?.pending;
  return (
    <SettingRow id="settings-mobile-endpoint" title={t("手机连接", "Mobile connection")} description={t("通过 Tailscale 私网使用这台电脑上的 Agent。请让电脑保持唤醒，并保留一个普通窗口。", "Use this computer's agent over Tailscale. Keep the computer awake and a regular window open.")} stacked>
      {view ? (
        <div className="settings-companion">
          <p className="settings-status-line">
            {t("先将两台设备加入同一私网。在电脑开启 Tailscale Serve，然后填入它显示的 HTTPS 地址。", "Join both devices to the same tailnet. Turn on Tailscale Serve on this computer and enter the HTTPS address it shows.")}
            {" "}<code>{"tailscale serve --bg " + COMPANION_PORT}</code>
          </p>
          <div className="settings-directory-editor">
            <input id="settings-mobile-endpoint" aria-label={t("Tailscale HTTPS 地址", "Tailscale HTTPS address")} aria-describedby="settings-mobile-endpoint-description" placeholder="https://computer.example.ts.net" value={endpoint} maxLength={254} spellCheck={false} disabled={busy || view.enabled} onChange={(event) => setEndpoint(event.target.value)} />
            {view.enabled ? (
              <button className="settings-button" disabled={busy} onClick={() => void update(() => api.disable())}>{t("关闭连接", "Turn off connection")}</button>
            ) : (
              <button className="settings-button primary" disabled={busy || !endpoint.trim()} onClick={() => void update(() => api.enable(endpoint))}>{t("开启连接", "Turn on connection")}</button>
            )}
          </div>
          {view.development && !view.enabled ? (
            <div><button className="settings-button" disabled={busy} onClick={() => {
              const local = "http://127.0.0.1:" + COMPANION_PORT;
              setEndpoint(local);
              void update(() => api.enable(local));
            }}>{t("开启本机调试", "Turn on local preview")}</button></div>
          ) : null}
          {view.enabled ? (
            <div><button className="settings-button" disabled={busy} onClick={() => void update(() => api.invite())}>{link ? t("生成新配对码", "New pairing code") : t("配对手机", "Pair a phone")}</button></div>
          ) : null}
          {qr && link ? (
            <div className="settings-companion-invite">
              <img className="settings-companion-qr" src={qr} alt={t("手机配对二维码", "Mobile pairing QR code")} />
              <div className="settings-companion">
                <p className="settings-status-line">{t("用手机 App 扫码，配对码 3 分钟内有效。", "Scan with the mobile app. The pairing code expires in 3 minutes.")}</p>
                <div><button className="settings-button" onClick={() => {
                  void api.copyInvitation().then(() => setStatus(t("已复制配对链接。", "Pairing link copied."))).catch(() => setError(t("无法复制配对链接。请生成新的配对码。", "Could not copy the pairing link. Generate a new code.")));
                }}>{t("复制配对链接", "Copy pairing link")}</button></div>
                {pending ? (
                  <div className="settings-companion">
                    <p className="settings-status-line" role="status">{t("请核对手机上显示的设备和编号。", "Check the device and number shown on your phone.")} <strong>{pending.name} · {pending.comparison}</strong></p>
                    <p className="settings-status-line" id="settings-mobile-pair-access">{t("确认配对后，这台设备可查看全部历史、操作任务网页、读写文件和运行终端命令。", "Pairing lets this device read full history, use task pages, read and write files, and run terminal commands.")}</p>
                    <div className="settings-directory-editor">
                      <button className="settings-button" disabled={busy} onClick={() => void update(() => api.decide(pending.comparison, false))}>{t("拒绝", "Decline")}</button>
                      <button className="settings-button primary" disabled={busy} aria-describedby="settings-mobile-pair-access" onClick={() => void update(() => api.decide(pending.comparison, true), t("设备已配对。", "Device paired."))}>{t("确认配对", "Confirm pairing")}</button>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
          {view.devices.length ? (
            <ul className="settings-companion-devices" aria-label={t("已配对设备", "Paired devices")}>
              {view.devices.map(({ id, name }) => (
                <li key={id} className="settings-companion-device-row">
                  <span>{name}</span>
                  <button className="settings-button" disabled={busy} aria-label={t("撤销配对", "Revoke pairing") + ": " + name} onClick={() => void update(() => api.revoke(id), t("已撤销配对。", "Pairing revoked."))}>{t("撤销配对", "Revoke pairing")}</button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : error ? null : <p className="settings-status-line" role="status">{t("正在读取连接状态…", "Loading connection status…")}</p>}
      {status ? <p className="settings-status-line" role="status">{status}</p> : null}
      {error ? <p className="settings-status-line error" role="alert">{error}</p> : null}
    </SettingRow>
  );
}
