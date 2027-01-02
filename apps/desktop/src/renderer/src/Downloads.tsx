import { currentUiLanguage, t } from "./ui-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { isActiveDownload, type DownloadAction, type DownloadEntry, type DownloadFeedback } from "../../shared/ipc";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import { DOWNLOADS_SHORTCUT } from "./platform";

const FEEDBACK_DURATION_MS = 5000;
const FEEDBACK_APPEARANCE = {
  started: { label: t("下载已开始", "Download started"), icon: "download" },
  completed: { label: t("下载完成", "Download complete"), icon: "check" },
  cancelled: { label: t("下载已取消", "Download cancelled"), icon: "close" },
  interrupted: { label: t("下载失败", "Download failed"), icon: "close" },
} satisfies Record<DownloadFeedback["state"], { label: string; icon: PanelIconName }>;
export function DownloadFeedbackButton({ onOpen }: { onOpen(): void }) {
  const [feedback, setFeedback] = useState<DownloadFeedback>();
  const [expired, setExpired] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    let timeout: number | undefined;
    const off = window.piBrowser.downloads.onFeedback((next) => {
      window.clearTimeout(timeout);
      setFeedback(next);
      setExpired(false);
      timeout = window.setTimeout(() => setExpired(true), FEEDBACK_DURATION_MS);
    });
    return () => { off(); window.clearTimeout(timeout); };
  }, []);

  // Keep a focused button reachable until focus leaves, even when the notice times out.
  const current = expired && !focused ? undefined : feedback;
  const appearance = current && FEEDBACK_APPEARANCE[current.state];
  const message = current && appearance && t(`${appearance.label}：${current.filename}`, `${appearance.label}: ${current.filename}`);
  return <>
    <span className="download-feedback-live" role="status" aria-atomic="true">{message}</span>
    {current && appearance && <button className="nav download-feedback" type="button" data-state={current.state}
      aria-label={t("打开下载记录", "Open downloads")} title={message}
      aria-keyshortcuts={DOWNLOADS_SHORTCUT.aria} data-tooltip-shortcut={DOWNLOADS_SHORTCUT.text}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onClick={onOpen}>
      <PanelIcon name={appearance.icon} />
      <span className="download-feedback-label" aria-hidden="true">{appearance.label}</span>
      <bdi className="download-feedback-filename" aria-hidden="true">{current.filename}</bdi>
    </button>}
  </>;
}

function useDownloadState() {
  const [rows, setRows] = useState<DownloadEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const request = useRef({ version: 0 });
  const loadRows = useCallback(() => {
    const tracker = request.current;
    const current = ++tracker.version;
    return window.piBrowser.downloads.list().then((next) => {
      if (current === tracker.version) { setRows(next); setError(false); }
    }).catch(() => {
      if (current === tracker.version) setError(true);
    }).finally(() => {
      if (current === tracker.version) setLoading(false);
    });
  }, []);
  useEffect(() => {
    const tracker = request.current;
    const off = window.piBrowser.downloads.onChanged((next) => {
      // A newer push must not be overwritten by an older list response.
      tracker.version++;
      setRows(next);
      setLoading(false);
      setError(false);
    });
    void loadRows();
    return () => { tracker.version++; off(); };
  }, [loadRows]);
  return { rows, loading, error, loadRows };
}

type IconName = "download" | "search" | "folder" | "file" | "close" | "link";
const ICON_PATHS: Record<IconName, string> = {
  download: "M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4",
  search: "m15 15 5 5M16.5 10.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z",
  folder: "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  file: "M6 3h8l4 4v14H6ZM14 3v5h4M9 12h6m-6 4h6",
  close: "m6 6 12 12M18 6 6 18",
  link: "M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2m2 6a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2",
};

function DownloadIcon({ name }: { name: IconName }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON_PATHS[name]} /></svg>;
}

export function useActiveDownloadCount() {
  const { rows } = useDownloadState();
  return rows.filter((row) => isActiveDownload(row.state)).length;
}

const dateFormatter = new Intl.DateTimeFormat(currentUiLanguage(), { dateStyle: "long" });

function groupByDay(rows: DownloadEntry[]) {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const days = new Map<string, { label: string; rows: DownloadEntry[] }>();
  for (const row of rows) {
    const date = new Date(row.startedAt);
    const key = date.toDateString();
    const known = days.get(key);
    if (known) known.rows.push(row);
    else days.set(key, {
      label: key === now.toDateString() ? t("今天", "Today") : key === yesterday.toDateString() ? t("昨天", "Yesterday") : dateFormatter.format(date),
      rows: [row],
    });
  }
  return days;
}

export function DownloadsPage({ tabId, visible }: { tabId: string; visible: boolean }) {
  const { rows, loading, error, loadRows } = useDownloadState();
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const inFlight = useRef(new Set<number | string>());
  const [pending, setPending] = useState<ReadonlySet<number | string>>(() => new Set());
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (visible && !document.querySelector(".permission-pop")) search.current?.focus({ preventScroll: true });
  }, [visible]);
  useEffect(() => window.piBrowser.downloads.onReload((id) => { if (id === tabId) void loadRows(); }), [tabId, loadRows]);

  const run = async (key: number | string, label: string, action: () => Promise<void>, options?: { onSuccess?: () => void; silentSuccess?: boolean }) => {
    const lock = inFlight.current;
    if (lock.has(key)) return;
    lock.add(key);
    setPending(new Set(lock));
    setNotice(undefined);
    try {
      await action();
      options?.onSuccess?.();
      if (!options?.silentSuccess) setNotice({ text: t(`${label}：已完成`, `${label}: completed`), error: false });
    } catch {
      setNotice({ text: t(`${label}失败，请重试。`, `${label} failed. Try again.`), error: true });
    } finally {
      lock.delete(key);
      setPending(new Set(lock));
    }
  };
  const restoreSearch = (trigger: HTMLButtonElement) => {
    if (document.activeElement === trigger || document.activeElement === document.body) search.current?.focus({ preventScroll: true });
  };
  const changeQuery = (value: string) => {
    setQuery(value);
    if (list.current) list.current.scrollTop = 0;
  };
  const term = query.trim().toLowerCase();
  const groups = groupByDay(term ? rows.filter((row) => [row.filename, row.url, row.savePath].some((value) => value.toLowerCase().includes(term))) : rows);
  const canClear = !term && rows.some((row) => !isActiveDownload(row.state));

  return (
    <main className="downloads-page" hidden={!visible} aria-labelledby="downloads-title">
      <header className="downloads-header">
        <h1 id="downloads-title"><DownloadIcon name="download" />{t("下载记录", "Downloads")}</h1>
        <label className="search-pill downloads-search">
          <DownloadIcon name="search" />
          <input ref={search} type="search" aria-label={t("搜索下载记录", "Search downloads")} placeholder={t("搜索下载记录", "Search downloads")} value={query} onChange={(event) => changeQuery(event.target.value)} />
        </label>
        {canClear ? <button type="button" className="downloads-clear" aria-disabled={pending.has("clear")} title={t("清除已结束的下载记录，不会删除文件", "Clear finished downloads from the list; files are kept")}
          onClick={(event) => {
            const trigger = event.currentTarget;
            void run("clear", t("清除下载记录", "Clear download list"), window.piBrowser.downloads.clearFinished, { onSuccess: () => restoreSearch(trigger) });
          }}>{t("全部清除", "Clear all")}</button> : null}
      </header>
      <div className="downloads-scroll" ref={list}>
        <div className="downloads-list">
          <div className="downloads-folder"><button type="button" className="downloads-link" aria-disabled={pending.has("folder")}
            onClick={() => void run("folder", t("打开下载文件夹", "Open downloads folder"), window.piBrowser.downloads.openFolder, { silentSuccess: true })}><DownloadIcon name="folder" /><span>{t("打开下载文件夹", "Open downloads folder")}</span></button></div>
          {notice ? <p className={`downloads-notice${notice.error ? " error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p> : null}
          {loading ? <div className="surface-state" role="status"><p className="surface-state-title">{t("正在加载下载记录…", "Loading downloads…")}</p></div> : null}
          {error ? <div className="surface-state" role="alert"><p className="surface-state-title">{t("下载记录加载失败", "Downloads could not be loaded")}</p><p>{t("已有下载不受影响。", "Existing downloads are not affected.")}</p><button type="button" className="surface-state-action" onClick={() => void loadRows()}>{t("重新加载", "Reload")}</button></div> : null}
          {!loading && !error && groups.size === 0 ? <div className="surface-state downloads-empty" role="status"><DownloadIcon name="download" />
            <p className="surface-state-title">{term ? t("未找到匹配的下载记录", "No matching downloads") : t("暂无下载记录", "No downloads yet")}</p>
            <p>{term ? t("试试其他文件名或下载链接。", "Try another file name or download link.") : t("从网页下载的文件会显示在这里。", "Files downloaded from web pages appear here.")}</p>
          </div> : null}
          {[...groups].map(([day, group]) => (
            <section className="downloads-group" key={day}>
              <h2>{group.label}</h2>
              <ul>
                {group.rows.map((row) => <DownloadRow key={row.id} row={row} busy={pending.has(row.id)} act={(action, label, trigger) => {
                  void run(row.id, t(`${label}「${row.filename}」`, `${label} “${row.filename}”`), () => window.piBrowser.downloads.action(row.id, action),
                    {
                      silentSuccess: action === "show" || action === "open",
                      onSuccess: action === "remove" && trigger ? () => restoreSearch(trigger) : undefined,
                    });
                }} />)}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}

function DownloadRow({ row, busy, act }: {
  row: DownloadEntry;
  busy: boolean;
  act(action: DownloadAction, label: string, trigger?: HTMLButtonElement): void;
}) {
  const active = isActiveDownload(row.state);
  const complete = row.state === "completed";
  const actionButton = (action: DownloadAction, label: string, icon?: IconName) => (
    <button type="button" className="downloads-row-action" title={icon ? label : undefined} aria-label={t(`${label}：${row.filename}`, `${label}: ${row.filename}`)} aria-disabled={busy}
      onClick={(event) => act(action, label, event.currentTarget)}>{icon ? <DownloadIcon name={icon} /> : label}</button>
  );
  return (
    <li className="downloads-row" aria-busy={busy}>
      <span className="downloads-file-icon"><DownloadIcon name="file" /></span>
      <div className="downloads-file">
        {complete ? <button type="button" className="downloads-link downloads-filename" title={row.savePath || undefined} data-tooltip-overflow={!row.savePath ? row.filename : undefined} aria-disabled={busy} onClick={() => act("open", t("打开文件", "Open file"))}>{row.filename}</button>
          : <span className="downloads-filename" data-tooltip-overflow={row.filename}>{row.filename}</span>}
        {active ? <>
          <span className="downloads-detail">{row.state === "paused" ? t("已暂停", "Paused") : t("下载中", "Downloading")} · {formatBytes(row.receivedBytes)}{row.totalBytes > 0 ? ` / ${formatBytes(row.totalBytes)}` : ""}</span>
          {row.totalBytes > 0 ? <progress aria-label={t(`${row.filename} 下载进度`, `${row.filename} download progress`)} value={row.receivedBytes} max={row.totalBytes} /> : null}
        </> : null}
        {row.state === "cancelled" ? <span className="downloads-detail">{t("已取消", "Cancelled")}</span> : null}
        {row.state === "interrupted" ? <span className="downloads-detail">{t("下载中断，请从原网页重试", "Download interrupted; try again from the original page")}</span> : null}
      </div>
      <div className="downloads-row-actions">
        {row.state === "progressing" ? actionButton("pause", t("暂停", "Pause")) : null}
        {row.state === "paused" ? actionButton("resume", t("继续", "Resume")) : null}
        {active ? actionButton("cancel", t("取消下载", "Cancel download"), "close") : null}
        {!active && /^https?:\/\//i.test(row.url) ? actionButton("copyLink", t("复制下载链接", "Copy download link"), "link") : null}
        {complete ? actionButton("show", t("在文件夹中显示", "Show in folder"), "folder") : null}
        {!active ? actionButton("remove", t("从记录中移除", "Remove from list"), "close") : null}
      </div>
    </li>
  );
}

function formatBytes(bytes: number): string {
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  if (bytes >= 1 << 10) return `${(bytes / (1 << 10)).toFixed(0)} KB`;
  return `${bytes} B`;
}
