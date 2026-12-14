import { t } from "./ui-text";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HistoryVisit } from "../../shared/ipc";

// Browser history page (matrix H2, ⌘Y): date-grouped visits with a filter box, per-row delete and
// clear-all. Covers the page area while open.
export function HistoryPage({ railWidth, onClose }: { railWidth: number; onClose(): void }) {
  const [visits, setVisits] = useState<HistoryVisit[]>([]);
  const [query, setQuery] = useState("");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionStatus, setActionStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const request = useRef({ version: 0 });
  const search = useRef<HTMLInputElement>(null);

  const loadVisits = useCallback(() => {
    const tracker = request.current;
    const current = ++tracker.version;
    return window.piBrowser.browserHistory.list().then((rows) => {
      if (current === tracker.version) setVisits(rows);
    }).catch(() => {
      if (current === tracker.version) setLoadError(t("历史记录加载失败。已显示的记录和搜索条件已保留。", "History could not be loaded. The shown records and search text are kept."));
    }).finally(() => {
      if (current === tracker.version) setLoading(false);
    });
  }, []);

  const reload = useCallback(() => {
    setLoading(true);
    setLoadError("");
    return loadVisits();
  }, [loadVisits]);

  useEffect(() => {
    const tracker = request.current;
    void loadVisits();
    return () => { tracker.version++; };
  }, [loadVisits]);

  const runAction = async (label: string, action: () => Promise<void>, refresh = false) => {
    if (pending.current) return;
    pending.current = true;
    const focusedAction = document.activeElement;
    setBusy(true);
    setActionStatus(`${label}…`);
    try {
      await action();
      setActionStatus(t(`${label}已完成`, `${label} done`));
      if (refresh) {
        // The removed row may have owned focus; keep it inside the history page.
        if (document.activeElement === focusedAction || document.activeElement === document.body) search.current?.focus();
        await reload();
      }
    } catch {
      setActionStatus(t(`${label}失败，请重试。`, `${label} failed. Try again.`));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const groups = useMemo(() => groupByDay(visits, query), [visits, query]);

  return (
    <div className="page-overlay" style={{ left: railWidth }} role="dialog" aria-label={t("历史记录", "History")} tabIndex={-1}>
      <div className="page-overlay-head">
        <h2>{t("历史记录", "History")}</h2>
        <input ref={search} className="page-overlay-search" aria-label={t("搜索历史记录", "Search history")} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("搜索历史记录", "Search history")} spellCheck={false} />
        <button
          className="nav"
          title={t("清空历史记录", "Clear history")}
          aria-label={t("清空历史记录", "Clear history")}
          disabled={busy || loading || visits.length === 0}
          onClick={() => {
            if (window.confirm(t("清空全部浏览历史记录？", "Clear all history?"))) {
              void runAction(t("清空历史记录", "Clear history"), () => window.piBrowser.browserHistory.clear(), true);
            }
          }}
        >
          {t("清空", "Clear")}</button>
        <button className="nav" onClick={onClose} aria-label={t("关闭历史记录", "Close history")} title={t("关闭历史记录（Esc）", "Close history (Esc)")}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
      </div>
      <div className="page-overlay-body">
        <div className="status-text" role="status" aria-live="polite">{actionStatus}</div>
        {loading ? <div className="surface-state" role="status"><p className="surface-state-title">{t("正在加载历史记录…", "Loading history…")}</p></div> : null}
        {loadError ? <div className="surface-state" role="alert"><p className="surface-state-title">{t("历史记录加载失败", "History could not be loaded")}</p><p>{loadError}</p><button className="surface-state-action" onClick={() => void reload()} disabled={loading || busy}>{t("重新加载历史记录", "Reload history")}</button></div> : null}
        {!loading && !loadError && groups.length === 0 ? (
          <div className="surface-state" role="status">
            <p className="surface-state-title">{visits.length === 0 ? t("还没有浏览记录", "No browsing history yet") : t("没有匹配的记录", "No matching records")}</p>
            <p>{visits.length === 0 ? t("访问网页后，记录会显示在这里。", "Pages you visit appear here.") : t("试试其他标题或网址关键词。", "Try other title or address keywords.")}</p>
            {query ? <button className="surface-state-action" onClick={() => { setQuery(""); search.current?.focus(); }}>{t("清除搜索条件", "Clear search")}</button> : null}
          </div>
        ) : null}
        {groups.map(([day, rows]) => (
          <section key={day} className="history-group">
            <h3>{day}</h3>
            {rows.map((row) => (
              <div key={row.id} className="history-row">
                <button className="history-open" onClick={(event) => void runAction(t("打开历史记录", "Open history"), () => window.piBrowser.tabs.navigate(row.url, event.metaKey || event.ctrlKey ? "new-tab" : undefined).then(() => undefined))} disabled={busy} title={`${row.title || row.url}\n${row.url}`}>
                  <span className="history-title">{row.title || row.url}</span>
                  <span className="history-url">{row.url}</span>
                </button>
                <button
                  className="history-remove"
                  aria-label={t("移除记录", "Remove entry")}
                  title={t(`删除记录：${row.title || row.url}`, `Delete record: ${row.title || row.url}`)}
                  disabled={busy || loading}
                  onClick={() => void runAction(t("删除记录", "Delete record"), () => window.piBrowser.browserHistory.remove(row.id), true)}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
                </button>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

/** Chrome groups by day: 今天 / 昨天 / 具体日期; the filter runs over title and URL. */
function groupByDay(visits: HistoryVisit[], query: string): Array<[string, HistoryVisit[]]> {
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, HistoryVisit[]>();
  for (const visit of visits) {
    if (needle && !visit.title.toLowerCase().includes(needle) && !visit.url.toLowerCase().includes(needle)) continue;
    const day = dayLabel(new Date(visit.visitedAt));
    const rows = groups.get(day) ?? [];
    rows.push(visit);
    groups.set(day, rows);
  }
  return [...groups.entries()];
}

function dayLabel(date: Date): string {
  const today = new Date();
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diff = Math.round((startOfDay(today) - startOfDay(date)) / 86_400_000);
  if (diff <= 0) return t("今天", "Today");
  if (diff === 1) return t("昨天", "Yesterday");
  return t(`${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`, `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`);
}
