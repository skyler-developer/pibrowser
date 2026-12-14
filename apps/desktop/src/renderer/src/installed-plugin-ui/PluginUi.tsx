import { t } from "../ui-text";
import { useEffect, useState } from "react";
import type { PluginResult, PluginView } from "../../../shared/plugins";

export function usePluginView(): PluginView | null {
  const [view, setView] = useState<PluginView | null>(null);
  useEffect(() => {
    let live = true;
    let received = false;
    const off = window.piBrowser.plugins.onChanged((next) => { received = true; setView(next); });
    void window.piBrowser.plugins.view().then((initial) => { if (live && !received) setView(initial); }).catch(() => undefined);
    return () => { live = false; off(); };
  }, []);
  return view;
}

export function PluginSettings() {
  const view = usePluginView();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const apply = async (operation: () => Promise<PluginResult | null>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await operation();
      if (result && !result.ok) setError(result.error);
    } catch { setError(t("无法完成插件操作", "The plugin action could not be completed")); }
    finally { setBusy(false); }
  };
  if (!view) return <section className="settings-group"><div className="settings-group-heading"><h4>{t("本地开发者插件", "Local developer plugins")}</h4><p>{t("正在读取插件…", "Reading plugins…")}</p></div></section>;
  if (!view.managementAvailable) return <section className="settings-group"><div className="settings-group-heading"><h4>{t("本地开发者插件", "Local developer plugins")}</h4><p>{t("临时窗口不加载或管理插件。", "Temporary windows do not load or manage plugins.")}</p></div></section>;
  return (
    <section className="settings-group" aria-labelledby="settings-local-plugins">
      <div className="settings-group-heading"><h4 id="settings-local-plugins">{t("本地开发者插件", "Local developer plugins")}</h4><p>{t("开发者预览。选择含 plugin.json 的本地目录；安装后默认停用，启用即授权下方列出的能力。", "Developer preview. Choose a local folder that contains plugin.json; plugins are disabled after installation, and enabling one grants the capabilities listed below.")}</p></div>
      <div className="settings-plugin-actions"><button className="settings-button" type="button" disabled={busy} onClick={() => void apply(window.piBrowser.plugins.install)}>{t("安装本地插件…", "Install a local plugin…")}</button></div>
      {error && <p className="warn" role="alert">{error}</p>}
      {!view.installed.length && <p className="hint">{t("尚未安装插件", "No plugins installed")}</p>}
      {view.installed.map((plugin) => (
        <div className="plugin-settings-entry" key={plugin.id}>
          <strong>{plugin.name}</strong> <span className="hint">v{plugin.version} · {plugin.status === "enabled" ? t("已启用", "Enabled") : plugin.status === "failed" ? t("运行失败", "Failed to run") : t("未启用", "Not enabled")}</span>
          <p className="hint">{plugin.id} · {plugin.capabilities.includes("tabs.read") ? t("读取标签 ID、激活与固定状态（不读取标题或网址）", "Read tab IDs, active and pinned state (not titles or addresses)") : t("无额外浏览器权限", "No extra browser permissions")}</p>
          {plugin.error && <p className="warn">{plugin.error}</p>}
          <div className="row">
            <button className="settings-button" type="button" disabled={busy} onClick={() => void apply(() => window.piBrowser.plugins.setEnabled(plugin.id, plugin.status !== "enabled"))}>
              {plugin.status === "enabled" ? t("停用", "Disable") : t("启用", "Enable")}
            </button>
            <button className="settings-button danger" type="button" disabled={busy} onClick={() => void apply(() => window.piBrowser.plugins.uninstall(plugin.id))}>{t("卸载", "Uninstall")}</button>
          </div>
        </div>
      ))}
    </section>
  );
}
