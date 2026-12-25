import { t } from "./ui-text";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HistoryVisit } from "../../shared/ipc";

type IconName = "history" | "search";
const ICON_PATHS: Record<IconName, string[]> = {
  history: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"],
  search: ["m15 15 5 5", "M16.5 10.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z"],
};

function HistoryIcon({ name }: { name: IconName }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON_PATHS[name].map((d) => <path key={d} d={d} />)}</svg>;
}

// History tab (pibrowser://history, matrix H2, ⌘Y): date-grouped visits with a filter box, per-row
// delete and clear-all. Like the downloads tab it stays mounted while its tab is in the background;
// the list is read again whenever the tab is shown or reloaded.
export function HistoryPage({ tabId, visible }: { tabId: string; visible: boolean }) {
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
      if (current === tracker.version) {
        setVisits(rows);
        setLoadError("");
      }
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

  // A refresh on show keeps the rows on screen; only the mount and an explicit reload show the loading state.
  useEffect(() => {
    const tracker = request.current;
    if (visible) void loadVisits();
    return () => { tracker.version++; };
  }, [loadVisits, visible]);
  useEffect(() => window.piBrowser.browserHistory.onReload((id) => { if (id === tabId) void reload(); }), [tabId, reload]);
  useEffect(() => {
    if (visible && !document.querySelector(".permission-pop")) search.current?.focus({ preventScroll: true });
  }, [visible]);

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
    <main className="visits-page" hidden={!visible} aria-labelledby="visits-title">
      <header className="visits-header">
        <h1 id="visits-title"><HistoryIcon name="history" />{t("历史记录", "History")}</h1>
        <label className="search-pill visits-search">
          <HistoryIcon name="search" />
          <input ref={search} type="search" aria-label={t("搜索历史记录", "Search history")} placeholder={t("搜索历史记录", "Search history")} value={query} onChange={(event) => setQuery(event.target.value)} spellCheck={false} />
        </label>
        {visits.length > 0 ? <button type="button" className="visits-clear" disabled={busy || loading} title={t("清空历史记录", "Clear history")} aria-label={t("清空历史记录", "Clear history")}
          onClick={() => {
            if (!window.confirm(t("清空全部浏览历史记录？", "Clear all history?"))) return;
            void runAction(t("清空历史记录", "Clear history"), () => window.piBrowser.browserHistory.clear(), true);
          }}>{t("清空历史记录", "Clear history")}</button> : null}
      </header>
      <div className="visits-scroll">
        <div className="visits-list">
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
            <section key={day} className="visits-group">
              <h2>{day}</h2>
              {rows.map((row) => (
                <div key={row.id} className="visits-row">
                  <button className="visits-open" onClick={(event) => void runAction(t("打开历史记录", "Open history"), () => window.piBrowser.tabs.navigate(row.url, event.metaKey || event.ctrlKey ? "new-tab" : undefined).then(() => undefined))} disabled={busy}
                    data-tooltip-overflow={row.title && row.title !== row.url ? `${row.title}\n${row.url}` : row.url}>
                    <span className="visits-title" data-tooltip-label>{row.title || row.url}</span>
                    <span className="visits-url" data-tooltip-label>{row.url}</span>
                  </button>
                  <button
                    className="visits-remove"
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
    </main>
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
