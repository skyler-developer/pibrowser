import { t } from "./ui-text";
import { useEffect, useRef, useState } from "react";
import type { ChromeExtensionsView } from "../../shared/ipc";

const MAIN_PARTITION = "persist:pibrowser-main";

interface ChromeActionState {
  id: string;
  title?: string;
  text?: string;
  iconModified?: number;
  tabs: Record<string, Omit<ChromeActionState, "id" | "tabs">>;
}

type BrowserActionBridge = {
  addEventListener(name: "update", listener: (state: { actions: ChromeActionState[] }) => void): void;
  removeEventListener(name: "update", listener: (state: { actions: ChromeActionState[] }) => void): void;
  addObserver(partition: string): void;
  removeObserver(partition: string): void;
  getState(partition: string): Promise<unknown>;
  activate(partition: string, details: {
    eventType: "click" | "contextmenu";
    extensionId: string;
    tabId: number;
    alignment: string;
    anchorRect: { x: number; y: number; width: number; height: number };
  }): Promise<void>;
};

/** The same upstream bridge as browser-action-list, with labels and parent-window coordinates. */
export function ChromeExtensionActions({ tabId, x, y, onActivate }: { tabId: number; x: number; y: number; onActivate(): void }) {
  const { browserAction } = window as Window & { browserAction?: BrowserActionBridge };
  const [actions, setActions] = useState<ChromeActionState[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [failedIcons, setFailedIcons] = useState<ReadonlySet<string>>(() => new Set());
  const activating = useRef(false);

  useEffect(() => {
    if (!browserAction) return;
    let mounted = true;
    const update = (state: { actions: ChromeActionState[] }) => {
      setActions(state.actions);
      setStatus("ready");
    };
    browserAction.addEventListener("update", update);
    browserAction.addObserver(MAIN_PARTITION);
    void browserAction.getState(MAIN_PARTITION).catch(() => { if (mounted) setStatus("error"); });
    return () => {
      mounted = false;
      browserAction.removeEventListener("update", update);
      browserAction.removeObserver(MAIN_PARTITION);
    };
  }, [browserAction]);

  if (!browserAction || status === "error") return <p className="browser-menu-note" role="status">{t("无法读取扩展", "Extensions could not be loaded")}</p>;
  if (status === "loading") return <p className="browser-menu-note" role="status">{t("正在读取扩展…", "Loading extensions…")}</p>;
  if (!actions.length) return <p className="browser-menu-note">{t("没有可用的扩展操作", "No extension actions available")}</p>;

  const activate = (extensionId: string, button: HTMLButtonElement, eventType: "click" | "contextmenu") => {
    if (activating.current) return;
    activating.current = true;
    const rect = button.getBoundingClientRect();
    void browserAction.activate(MAIN_PARTITION, {
      eventType, extensionId, tabId, alignment: "bottom left",
      anchorRect: { x: x + rect.x, y: y + rect.y, width: rect.width, height: rect.height },
    }).then(() => {
      if (eventType === "click") onActivate();
      else activating.current = false;
    }, () => {
      activating.current = false;
      setStatus("error");
    });
  };

  return actions.map((action) => {
    const info = { ...action, ...action.tabs[tabId] };
    const title = info.title || action.title || action.id;
    const iconUrl = `crx://extension-icon/${action.id}/32/2?tabId=${tabId}&partition=${encodeURIComponent(MAIN_PARTITION)}&t=${info.iconModified ?? 0}`;
    return <button key={action.id} data-extension-action={action.id} type="button" className="browser-menu-row" role="menuitem" tabIndex={-1} title={title}
      onClick={(event) => activate(action.id, event.currentTarget, "click")}
      onContextMenu={(event) => { event.preventDefault(); activate(action.id, event.currentTarget, "contextmenu"); }}>
      {failedIcons.has(iconUrl) ? <span className="browser-menu-extension-icon" aria-hidden="true">{Array.from(title)[0]}</span>
        : <img className="browser-menu-extension-icon" src={iconUrl} alt="" onError={() => setFailedIcons((icons) => new Set([...icons, iconUrl]))} />}
      <span className="browser-menu-label">{title}</span>
      {info.text ? <span className="browser-menu-count">{info.text}</span> : null}
    </button>;
  });
}

/** The extensions tab (pibrowser://extensions): install, enable, open options and remove Chrome
 * extensions. Like the downloads tab it stays mounted while its tab is in the background; the view
 * arrives through `onChanged` and is read again on mount and on ⌘R. */
export function ExtensionsPage({ tabId, visible }: { tabId: string; visible: boolean }) {
  const [view, setView] = useState<ChromeExtensionsView | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const request = useRef(0);

  useEffect(() => {
    let active = true;
    const update = (next: ChromeExtensionsView) => {
      if (active) setView((current) => latestView(current, next));
    };
    const read = () => window.piBrowser.chromeExtensions.view().then((next) => {
      update(next);
      if (active) setError("");
    }).catch((reason) => {
      if (active) setError(messageOf(reason));
    });
    const off = window.piBrowser.chromeExtensions.onChanged(update);
    const offReload = window.piBrowser.chromeExtensions.onReload((id) => { if (id === tabId) void read(); });
    void read();
    return () => { active = false; off(); offReload(); };
  }, [tabId]);

  const apply = async (label: string, action: () => Promise<ChromeExtensionsView | null>) => {
    const id = ++request.current;
    setBusy(label);
    setError("");
    try {
      const next = await action();
      if (id === request.current && next) setView((current) => latestView(current, next));
    } catch (reason) {
      if (id === request.current) setError(t(`${label}失败：${messageOf(reason)}`, `${label} failed: ${messageOf(reason)}`));
    } finally {
      if (id === request.current) setBusy("");
    }
  };

  const manage = view?.managementAvailable === true;
  return (
    <main className="extensions-page" hidden={!visible} aria-labelledby="extensions-title">
      <header className="extensions-header">
        <h1 id="extensions-title">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 4.5a2 2 0 0 1 4 0V6h3.5A1.5 1.5 0 0 1 18 7.5V11h-1.5a2 2 0 0 0 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9V4.5Z" />
          </svg>
          {t("Chrome 扩展", "Chrome extensions")}
        </h1>
        {manage ? (
          <div className="settings-plugin-actions chrome-extension-install-actions">
            <button className="settings-button" type="button" disabled={Boolean(busy) || view.checkingUpdates} onClick={() => void apply(t("检查更新", "Check for updates"), window.piBrowser.chromeExtensions.checkForUpdates)}>
              {view.checkingUpdates ? t("正在检查更新…", "Checking for updates…") : t("检查更新", "Check for updates")}
            </button>
            <button className="settings-button primary" type="button" disabled={Boolean(busy)} onClick={() => void apply(t("打开应用商店", "Open web store"), async () => {
              await window.piBrowser.chromeExtensions.openStore();
              return null;
            })}>{busy === t("打开应用商店", "Open web store") ? t("正在打开…", "Opening…") : t("打开 Chrome 应用商店", "Open the Chrome Web Store")}</button>
            <button className="settings-button" type="button" disabled={Boolean(busy)} onClick={() => void apply(t("安装扩展", "Install extension"), window.piBrowser.chromeExtensions.installUnpacked)}>
              {busy === t("安装扩展", "Install extension") ? t("正在安装…", "Installing…") : t("加载本地扩展…", "Load unpacked extension…")}
            </button>
          </div>
        ) : null}
      </header>
      <div className="extensions-body">
        {!view ? (
          error ? <p className="settings-notice error" role="alert">{t("读取扩展失败：", "Failed to read extensions: ")}{error}</p> : <p className="extensions-note">{t("正在读取扩展…", "Reading extensions…")}</p>
        ) : !manage ? (
          <p className="extensions-note">{t("临时窗口不加载主浏览器的扩展。", "Temporary windows do not load the main browser's extensions.")}</p>
        ) : (
          <>
            <p className="extensions-note">{t("优先支持 Manifest V3。扩展可访问其权限范围内的网站数据，请只安装信任的扩展。", "Manifest V3 is preferred. Extensions can access site data within their permissions; install only extensions you trust.")}</p>
            {error ? <p className="settings-notice error" role="alert">{error}</p> : null}
            {view.updateError ? <p className="settings-notice error" role="alert">{t("扩展更新失败：", "Extension update failed: ")}{view.updateError}</p> : null}
            {view.entries.length === 0 ? (
              <div className="chrome-extension-empty">
                <strong>{t("尚未安装 Chrome 扩展", "No Chrome extensions installed")}</strong>
                <p>{t("可从应用商店安装，或选择包含 manifest.json 的本地扩展目录。", "Install from the web store, or choose a local extension folder that contains manifest.json.")}</p>
              </div>
            ) : (
              <div className="chrome-extension-list">
                {view.entries.map((extension) => (
                  <article className="chrome-extension-entry" key={extension.id} data-extension-id={extension.id}>
                    <div className="chrome-extension-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 4.5a2 2 0 0 1 4 0V6h3.5A1.5 1.5 0 0 1 18 7.5V11h-1.5a2 2 0 0 0 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9V4.5Z" />
                      </svg>
                    </div>
                    <div className="chrome-extension-copy">
                      <div className="chrome-extension-title-line">
                        <strong>{extension.name}</strong>
                        <span>{extension.version} · MV{extension.manifestVersion || "?"}</span>
                      </div>
                      <p>{extension.description || extension.id}</p>
                      <div className="chrome-extension-meta">
                        <span>{extension.source === "store" ? t("Chrome 应用商店", "Chrome Web Store") : t("本地扩展", "Unpacked extension")}</span>
                        <span>{extension.enabled ? t("已启用", "Enabled") : t("已停用", "Disabled")}</span>
                        {extension.permissions.length ? (
                          <details>
                            <summary>{extension.permissions.length} {t("项权限", "permissions")}</summary>
                            <ul>{extension.permissions.map((permission) => <li key={permission}>{permission}</li>)}</ul>
                          </details>
                        ) : <span>{t("无特殊权限", "No special permissions")}</span>}
                      </div>
                      {extension.error ? <p className="chrome-extension-error" role="alert">{t("扩展错误：", "Extension error: ")}{extension.error}</p> : null}
                      {extension.update ? <p className="chrome-extension-update" role="status">
                        {t(`可更新到 ${extension.update.version}`, `Version ${extension.update.version} is available`)}
                        {extension.update.addedPermissions.length ? t(`；新增 ${extension.update.addedPermissions.length} 项权限，更新前需复核`, `; ${extension.update.addedPermissions.length} added permissions require review`) : ""}
                      </p> : null}
                      <div className="chrome-extension-entry-actions">
                        {extension.update ? <button className="settings-button" type="button" disabled={Boolean(busy)}
                          onClick={() => void apply(t("更新扩展", "Update extension"), () => window.piBrowser.chromeExtensions.update(extension.id))}>
                          {extension.update.addedPermissions.length ? t("复核并更新", "Review and update") : t("更新", "Update")}
                        </button> : null}
                        <button className="settings-button" type="button" disabled={Boolean(busy) || !extension.enabled || !extension.hasOptions}
                          onClick={() => void apply(t("打开扩展选项", "Open extension options"), async () => { await window.piBrowser.chromeExtensions.openOptions(extension.id); return null; })}>{t("选项", "Options")}</button>
                        <button className="settings-button danger" type="button" disabled={Boolean(busy)}
                          onClick={() => void apply(t("移除扩展", "Remove extension"), () => window.piBrowser.chromeExtensions.uninstall(extension.id))}>
                          {busy === t("移除扩展", "Remove extension") ? t("正在移除…", "Removing…") : t("移除", "Remove")}
                        </button>
                      </div>
                    </div>
                    <input className="settings-switch" type="checkbox" role="switch" checked={extension.enabled} disabled={Boolean(busy)}
                      aria-label={t(`${extension.enabled ? t("停用", "Disable") : t("启用", "Enable")} ${extension.name}`, `${extension.enabled ? t("停用", "Disable") : t("启用", "Enable")} ${extension.name}`)}
                      onChange={(event) => void apply(extension.enabled ? t("停用扩展", "Disable extension") : t("启用扩展", "Enable extension"), () => window.piBrowser.chromeExtensions.setEnabled(extension.id, event.target.checked))} />
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}

function latestView(current: ChromeExtensionsView | null, next: ChromeExtensionsView): ChromeExtensionsView {
  return current && current.revision >= next.revision ? current : next;
}

function messageOf(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").slice(0, 300);
}
