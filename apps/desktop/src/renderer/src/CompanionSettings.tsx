import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { COMPANION_PORT } from "@pibrowser/companion-protocol";
import { relayEndpoint } from "@pibrowser/companion-protocol/relay";
import type { CompanionRelayState, CompanionSettingsView, CompanionTransport } from "../../shared/companion";
import { SettingRow } from "./SettingRow";
import { SettingsSelect } from "./SettingsSelect";
import { t } from "./ui-text";

export function CompanionSettings() {
  const [view, setView] = useState<CompanionSettingsView | null>(null);
  const [endpoint, setEndpoint] = useState("");
  const [transport, setTransport] = useState<CompanionTransport>("relay");
  const [accessKey, setAccessKey] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const api = window.piBrowser.companion;

  useEffect(() => {
    mounted.current = true;
    let active = true;
    let loaded = false;
    const off = api.onChanged((next) => {
      if (!active) return;
      revision.current++;
      if (!loaded || next.enabled) { loaded = true; setTransport(next.transport); setEndpoint(next.endpoint); }
      setView(next);
    });
    void api.get().then((next) => {
      if (!active || loaded) return;
      loaded = true;
      setView(next);
      setEndpoint(next.endpoint);
      setTransport(next.transport);
    }).catch(() => {
      if (active && !loaded) setError(t("请在普通窗口打开手机连接设置。", "Open mobile connection settings in a regular window."));
    });
    return () => { active = false; mounted.current = false; off(); };
  }, [api]);

  const link = view?.invitation?.link;
  const qr = useMemo(() => {
    if (!link) return undefined;
    const image = qrcode(0, "M");
    image.addData(link);
    image.make();
    return image.createDataURL(4, 16);
  }, [link]);

  async function update(action: () => Promise<CompanionSettingsView>, message = "", failure?: string): Promise<void> {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    const before = revision.current;
    try {
      const next = await action();
      if (mounted.current) {
        if (before === revision.current) setView(next);
        setStatus(message);
        setAccessKey("");
      }
    } catch {
      if (mounted.current) setError(failure ?? t("操作未完成。请检查连接状态后再试。", "The action did not complete. Check the connection and try again."));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const pending = view?.invitation?.pending;
  const mode = view?.enabled ? view.transport : transport;
  const relay = mode === "relay";
  const savedKey = view?.relayKeySaved && relayEndpoint(endpoint, view.development) === view.endpoint;
  const relayStatus: Record<CompanionRelayState, string> = {
    connecting: t("正在连接中继…", "Connecting to the relay…"),
    online: t("中继已连接，可以配对手机。", "Relay connected. You can pair a phone."),
    offline: t("中继连接中断，正在重连。请检查地址和服务状态。", "Relay disconnected. Reconnecting. Check the address and server status."),
    unauthorized: t("中继拒绝了访问密钥。请关闭连接后核对并更新密钥。", "The relay rejected the access key. Turn off the connection, then check and update the key."),
    storage: t("无法读取本机保存的中继密钥。请解锁系统凭据存储，然后关闭连接并重新开启。", "Could not read the saved relay keys. Unlock your system credential store, then turn the connection off and on again."),
  };
  return (
    <SettingRow id="settings-mobile-endpoint" title={t("手机连接", "Mobile connection")} description={t("从手机使用这台电脑上的 Agent。请让电脑保持唤醒，并保留一个普通窗口。", "Use this computer's agent from your phone. Keep the computer awake and a regular window open.")} stacked>
      {view ? (
        <div className="settings-companion">
          <SettingsSelect id="settings-mobile-transport" className="settings-companion-transport" label={t("手机连接方式", "Mobile connection method")} align="left" value={mode}
            describedBy="settings-mobile-address-help" disabled={busy || view.enabled}
            onChange={(next) => { setTransport(next); setEndpoint(next === view.transport ? view.endpoint : ""); setAccessKey(""); setError(""); }}
            options={[{ value: "relay", label: t("自建中继", "Self-hosted relay") }, { value: "tailscale", label: "Tailscale" }]} />
          <p className="settings-status-line" id="settings-mobile-address-help">
            {view.enabled ? t("关闭连接后可修改连接方式和地址。", "Turn off the connection to change the method or address.") : null}
            {view.enabled ? null : relay ? t("填写两端都能访问的中继 HTTPS 地址和访问密钥。手机扫码后即可跨网连接。", "Enter the HTTPS address and access key for a relay reachable by both devices. The phone can connect after scanning the code.") : <>
              {t("两台设备加入同一个 Tailscale 私网。在电脑开启 Tailscale Serve，再填入它显示的 HTTPS 地址。", "Join the same tailnet on both devices. Turn on Tailscale Serve on this computer and enter its HTTPS address.")}
              {" "}<code>{"tailscale serve --bg " + COMPANION_PORT}</code>
            </>}
          </p>
          <input id="settings-mobile-endpoint" aria-label={relay ? t("中继 HTTPS 地址", "Relay HTTPS address") : t("Tailscale HTTPS 地址", "Tailscale HTTPS address")} aria-describedby="settings-mobile-address-help"
            placeholder={relay ? "https://relay.example.com" : "https://computer.example.ts.net"} value={view.enabled ? view.endpoint : endpoint}
            maxLength={254} spellCheck={false} disabled={busy || view.enabled} onChange={(event) => setEndpoint(event.target.value)} />
          <div className="settings-directory-editor">
            {relay && !view.enabled ? <input type="password" aria-label={t("中继访问密钥", "Relay access key")} aria-describedby="settings-mobile-address-help"
              placeholder={savedKey ? t("使用已保存的密钥", "Using the saved key") : t("中继访问密钥", "Relay access key")}
              autoComplete="off" maxLength={64} disabled={busy} value={accessKey} onChange={(event) => setAccessKey(event.target.value)} /> : null}
            {view.enabled ? (
              <button className="settings-button" disabled={busy} onClick={() => void update(() => api.disable())}>{t("关闭连接", "Turn off connection")}</button>
            ) : (
              <button className="settings-button primary" disabled={busy || !endpoint.trim() || (relay && !savedKey && !accessKey.trim())}
                onClick={() => void update(() => api.enable(endpoint, mode, accessKey), "", relay ? t("无法启用中继。请检查 HTTPS 地址、64 位十六进制访问密钥及系统凭据存储。", "Could not enable the relay. Check the HTTPS address, 64-character hex key and system credential store.") : undefined)}>{t("开启连接", "Turn on connection")}</button>
            )}
          </div>
          {view.enabled && relay && view.relayState ? <p role="status" className="settings-status-line">{relayStatus[view.relayState]}</p> : null}
          {view.development && !view.enabled ? (
            <div><button className="settings-button" disabled={busy} onClick={() => {
              const local = "http://127.0.0.1:" + COMPANION_PORT;
              setTransport("tailscale");
              setEndpoint(local);
              void update(() => api.enable(local));
            }}>{t("开启本机调试", "Turn on local preview")}</button></div>
          ) : null}
          {view.enabled && (!relay || view.relayState === "online") ? (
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
