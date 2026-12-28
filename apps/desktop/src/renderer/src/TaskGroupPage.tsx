import { t } from "./ui-text";
import type { TabSummary } from "../../shared/ipc";
import { TabFavicon } from "@pibrowser/plugin-sdk";

// The task group home (Tabbit parity, B-034): one card per member tab of the conversation's task
// group — favicon, title, close — plus 收藏全部 and a new-tab card. The shell draws this page over
// the group tab's empty internal document, like Settings and Downloads. Differences from Tabbit
// 2.0.47 recorded in the exec plan: no page-preview thumbnails, no inline group renaming.
export function TaskGroupPage({ groupId, tabs }: { groupId: string; tabs: TabSummary[] }) {
  const members = tabs.filter((tab) => tab.taskGroup?.id === groupId);
  const name = members[0]?.taskGroup?.name ?? t("任务", "Tasks");
  return (
    <main className="task-group-page" role="main" aria-label={t(`${name} 的成员标签页`, `Member tabs of ${name}`)}>
      <header className="task-group-head">
        <span className="dot" aria-hidden />
        <h1>{name}</h1>
        <span className="count">{t(`${members.length} 个标签页`, `${members.length} tabs`)}</span>
        <button
          type="button"
          className="bookmark-all"
          disabled={members.length === 0}
          title={t("把组内每个标签页加入书签栏", "Bookmark every tab in the group to the bookmarks bar")}
          onClick={() => {
            for (const tab of members) void window.piBrowser.bookmarks.add(tab.title || tab.url, tab.url, tab.favicon);
          }}
        >
          {t("收藏全部", "Bookmark all")}</button>
      </header>
      <div className="task-group-cards">
        {members.map((tab) => (
          <div key={tab.id} className={`task-group-card ${tab.active ? "active" : ""}`}>
            <button type="button" className="open" title={tab.url} onClick={() => void window.piBrowser.tabs.activate(tab.id)}>
              {tab.favicon ? <TabFavicon className="favicon" src={tab.favicon} fallback={<span className="favicon fallback" aria-hidden />} /> : <span className="favicon fallback" aria-hidden />}
              <span className="title">{tab.title || tab.url}</span>
            </button>
            <button type="button" className="close" aria-label={t(`关闭 ${tab.title || tab.url}`, `Close ${tab.title || tab.url}`)} onClick={() => void window.piBrowser.tabs.close(tab.id)}>
              ×
            </button>
          </div>
        ))}
        <button type="button" className="task-group-new" onClick={() => void window.piBrowser.tabs.create()}>
          <span className="plus" aria-hidden>{/* not-ui-text: decorative glyph, not UI copy */}＋</span>
          <span>{t("新建标签页", "New tab")}</span>
        </button>
      </div>
    </main>
  );
}
