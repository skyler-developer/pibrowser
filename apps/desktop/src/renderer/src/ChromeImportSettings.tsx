import { useEffect, useRef, useState } from "react";
import type { ChromeImportExtension, ChromeImportOptions, ChromeImportPreview, ChromeImportReport, ChromeProfile } from "../../shared/ipc";

import { SettingRow } from "./SettingRow";
import { SettingsSelect } from "./SettingsSelect";

/** Why an extension in the Chrome profile is not imported. */
const SKIP_REASON: Record<Extract<ChromeImportExtension, { status: "skipped" }>["reason"], string> = {
  disabled: "在 Chrome 中已停用",
  builtin: "Chrome 内置或由组织管理",
  "manifest-v2": "使用 Manifest V2，PI 浏览器不支持",
  missing: "找不到扩展文件",
  unsupported: "不支持这种安装来源",
};

const HISTORY_LIMIT = 500;
/** An extension the import tried to install; skipped ones have a reason instead. */
type AttemptedExtension = Extract<ChromeImportReport["extensions"][number], { error?: string }>;

type Scan = { profiles: ChromeProfile[]; lastProfile: string | null };

/** Settings → 从 Chrome 导入: pick a Chrome profile and the kinds to bring over, see what is there
 * first, and get a report that names every extension's outcome. */
export function ChromeImportSettings({ lastImport }: { lastImport: { profileName: string; at: string } | null }) {
  const [scan, setScan] = useState<Scan | null>(null);
  const [scanError, setScanError] = useState("");
  const [profileId, setProfileId] = useState("");
  const [preview, setPreview] = useState<ChromeImportPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = // Logins are opt-in: turning the switch on is what asks for the keychain authorization during the import.
  useState<ChromeImportOptions>({ bookmarks: true, history: true, cookies: false, extensions: true });
  const [busy, setBusy] = useState("");
  const [report, setReport] = useState<ChromeImportReport | null>(null);
  const [runError, setRunError] = useState("");
  const importTrigger = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);

  /** Shows a different profile's contents and drops the previous profile's report. */
  const selectProfile = (id: string) => {
    setLoading(true);
    setPreview(null);
    setPreviewError("");
    setReport(null);
    setRunError("");
    setProfileId(id);
  };

  useEffect(() => {
    mounted.current = true;
    let active = true;
    void window.piBrowser.chromeImport.scan().then((result) => {
      if (!active) return;
      setScan(result);
      selectProfile(result.lastProfile ?? result.profiles[0]?.id ?? "");
    }).catch((reason) => {
      if (active) setScanError(messageOf(reason));
    });
    return () => { active = false; mounted.current = false; };
  }, []);

  // Reading a profile is the only thing this effect does; resets happen when the profile is chosen.
  useEffect(() => {
    if (!profileId) return;
    let active = true;
    void window.piBrowser.chromeImport.preview(profileId).then((result) => {
      if (!active) return;
      setPreview(result);
      setLoading(false);
    }).catch((reason) => {
      if (!active) return;
      setPreviewError(messageOf(reason));
      setLoading(false);
    });
    return () => { active = false; };
  }, [profileId]);

  const installable = preview?.extensions.filter((extension) => extension.status === "installable") ?? [];
  const skipped = preview?.extensions.filter((extension) => extension.status === "skipped") ?? [];
  const nothingSelected = !options.bookmarks && !options.history && !options.cookies && !options.extensions;

  const runImport = async () => {
    if (busy || !profileId) return;
    setBusy("正在导入…（导入登录状态时系统会请求钥匙串授权）");
    setRunError("");
    setReport(null);
    try {
      const result = await window.piBrowser.chromeImport.run(profileId, options);
      if (mounted.current) setReport(result);
    } catch (reason) {
      if (mounted.current) setRunError(messageOf(reason));
    } finally {
      if (mounted.current) {
        setBusy("");
        importTrigger.current?.focus({ preventScroll: true });
      }
    }
  };

  if (scanError) {
    return (
      <section className="settings-group" aria-labelledby="settings-import-heading">
        <div className="settings-group-heading"><h4 id="settings-import-heading">从 Chrome 导入</h4></div>
        <p className="settings-notice error" role="alert">无法查找 Chrome：{scanError}</p>
      </section>
    );
  }
  if (!scan) {
    return (
      <section className="settings-group" aria-labelledby="settings-import-heading">
        <div className="settings-group-heading"><h4 id="settings-import-heading">从 Chrome 导入</h4><p role="status">正在查找 Chrome…</p></div>
      </section>
    );
  }
  if (scan.profiles.length === 0) {
    return (
      <section className="settings-group" aria-labelledby="settings-import-heading">
        <div className="settings-group-heading"><h4 id="settings-import-heading">从 Chrome 导入</h4></div>
        <p className="settings-import-missing">未检测到 Chrome。安装 Chrome 并使用一次后，可以在这里导入它的书签、历史记录和扩展。</p>
      </section>
    );
  }

  return (
    <section className="settings-group" aria-labelledby="settings-import-heading">
      <div className="settings-group-heading">
        <h4 id="settings-import-heading">从 Chrome 导入</h4>
        <p>读取本机 Chrome 的书签、历史记录、扩展和登录状态，不会修改 Chrome 的数据。密码不在导入范围内。</p>
      </div>
      <SettingRow id="settings-chrome-import-profile" title="Chrome 配置文件" description="Chrome 中每个配置文件的书签、历史和扩展各自独立。">
        <SettingsSelect
          id="settings-chrome-import-profile"
          describedBy="settings-chrome-import-profile-description"
          value={profileId}
          options={scan.profiles.map((profile) => ({ value: profile.id, label: profile.name }))}
          onChange={selectProfile}
        />
      </SettingRow>
      {loading ? <p className="settings-inline-status" role="status">正在读取 Chrome 数据…</p> : null}
      {previewError ? <p className="settings-notice error" role="alert">读取 Chrome 数据失败：{previewError}</p> : null}
      {preview ? (
        <>
          <SettingRow id="settings-chrome-import-bookmarks" title="书签" description={preview.bookmarks || preview.folders ? `${preview.bookmarks} 个书签${preview.folders ? `，${preview.folders} 个文件夹` : ""}。书签栏的内容进入书签栏，其他文件夹保留结构。` : "这个配置文件没有书签。"}>
            <input id="settings-chrome-import-bookmarks" className="settings-switch" type="checkbox" role="switch" aria-labelledby="settings-chrome-import-bookmarks-label"
              checked={options.bookmarks} disabled={!preview.bookmarks && !preview.folders} onChange={(event) => setOptions({ ...options, bookmarks: event.target.checked })} />
          </SettingRow>
          <SettingRow id="settings-chrome-import-history" title="历史记录" description={`导入最近的 ${Math.min(preview.history, HISTORY_LIMIT)} 条访问记录。`}>
            <input id="settings-chrome-import-history" className="settings-switch" type="checkbox" role="switch" aria-labelledby="settings-chrome-import-history-label"
              checked={options.history} disabled={preview.history === 0} onChange={(event) => setOptions({ ...options, history: event.target.checked })} />
          </SettingRow>
          <SettingRow id="settings-chrome-import-cookies" title="登录状态"
            description={preview.cookies ? `导入 ${preview.cookies} 个 Cookie，登录 Chrome 中已登录的网站。需要系统钥匙串授权，开启后导入时会弹出一次。` : "这个配置文件没有登录状态。"}>
            <input id="settings-chrome-import-cookies" className="settings-switch" type="checkbox" role="switch" aria-labelledby="settings-chrome-import-cookies-label"
              checked={options.cookies} disabled={preview.cookies === 0} onChange={(event) => setOptions({ ...options, cookies: event.target.checked })} />
          </SettingRow>
          <SettingRow id="settings-chrome-import-extensions" title="扩展"
            description={installable.length ? `重新安装 ${installable.length} 个扩展。每个扩展安装前都会显示它申请的权限，需要你确认。` : "没有可以导入的扩展。"}>
            <input id="settings-chrome-import-extensions" className="settings-switch" type="checkbox" role="switch" aria-labelledby="settings-chrome-import-extensions-label"
              checked={options.extensions} disabled={installable.length === 0} onChange={(event) => setOptions({ ...options, extensions: event.target.checked })} />
          </SettingRow>
          {installable.length || skipped.length ? (
            <details className="settings-import-extension-list">
              <summary>查看扩展（{installable.length + skipped.length}）</summary>
              <ul>
                {installable.map((extension) => (
                  <li key={extension.id}><strong>{extension.name}</strong><span>{extension.source === "store" ? "从 Chrome 应用商店重新安装" : "从本机目录复制安装"}</span></li>
                ))}
                {skipped.map((extension) => (
                  <li key={extension.id} className="skipped"><strong>{extension.name}</strong><span>不导入：{SKIP_REASON[extension.reason]}</span></li>
                ))}
              </ul>
            </details>
          ) : null}
          <div className="settings-import-actions">
            <button ref={importTrigger} id="settings-chrome-import-run" className="settings-button primary" type="button" disabled={Boolean(busy) || loading || nothingSelected} onClick={() => void runImport()}>
              {busy || "开始导入"}
            </button>
            {lastImport && !report ? <span className="settings-inline-status">上次导入：{formatTime(lastImport.at)}，来自“{lastImport.profileName}”。</span> : null}
          </div>
          {runError ? <p className="settings-notice error" role="alert">导入失败：{runError}</p> : null}
          {report ? <ImportReportView report={report} /> : null}
        </>
      ) : null}
    </section>
  );
}

/** What one import did, one line per data kind and one line per extension that needs an explanation. */
function ImportReportView({ report }: { report: ChromeImportReport }) {
  const lines: string[] = [];
  if (report.bookmarks.error) lines.push(`书签读取失败：${report.bookmarks.error}`);
  else lines.push(`书签：新增 ${report.bookmarks.added} 个${report.bookmarks.folders ? `，新建 ${report.bookmarks.folders} 个文件夹` : ""}${report.bookmarks.skipped ? `，${report.bookmarks.skipped} 个已存在未重复添加` : ""}。`);
  if (report.history.error) lines.push(`历史记录读取失败：${report.history.error}`);
  else lines.push(`历史记录：新增 ${report.history.added} 条。`);
  if (report.cookies.error) lines.push(`登录状态读取失败：${report.cookies.error}`);
  else lines.push(`登录状态：新增 ${report.cookies.added} 个 Cookie${report.cookies.expired ? `，${report.cookies.expired} 个已过期未导入` : ""}${report.cookies.failed ? `，${report.cookies.failed} 个无法导入` : ""}。`);
  const failed = report.extensions.filter((extension): extension is AttemptedExtension => extension.status === "failed");
  const cancelled = report.extensions.filter((extension) => extension.status === "cancelled");
  const installed = report.extensions.filter((extension) => extension.status === "installed");
  const existing = report.extensions.filter((extension) => extension.status === "already-installed");
  const skipped = report.extensions.filter((extension) => extension.status === "skipped");
  if (report.extensionsError) lines.push(`扩展读取失败：${report.extensionsError}`);
  else {
    const counts: string[] = [];
    if (installed.length) counts.push(`已安装 ${installed.length} 个`);
    if (existing.length) counts.push(`${existing.length} 个此前已安装`);
    if (cancelled.length) counts.push(`${cancelled.length} 个未获确认`);
    if (failed.length) counts.push(`${failed.length} 个安装失败`);
    if (skipped.length) counts.push(`${skipped.length} 个未导入`);
    lines.push(counts.length ? `扩展：${counts.join("，")}。` : "扩展：没有需要导入的扩展。");
  }
  const partial = Boolean(report.bookmarks.error || report.history.error || report.cookies.error || report.cookies.failed > 0 || report.extensionsError || failed.length);
  const importedAny = report.bookmarks.added + report.bookmarks.folders + report.history.added + report.cookies.added + installed.length > 0;
  const headline = !importedAny && partial ? "没有导入任何内容。" : partial ? "导入完成，部分内容未能导入。" : "导入完成。";
  return (
    <div className="settings-import-report" role={partial ? "alert" : "status"}>
      <p className={`settings-notice ${partial ? "error" : "success"}`}>{headline}</p>
      <ul>
        {lines.map((line) => <li key={line}>{line}</li>)}
        {skipped.map((extension) => <li key={extension.id}>“{extension.name}”未导入：{SKIP_REASON[extension.reason]}。</li>)}
        {failed.map((extension) => <li key={extension.id} className="skipped">“{extension.name}”安装失败：{extension.error ?? "未知原因"}。</li>)}
      </ul>
    </div>
  );
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function messageOf(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").slice(0, 300);
}
