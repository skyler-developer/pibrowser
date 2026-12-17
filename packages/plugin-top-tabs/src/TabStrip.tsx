import { Fragment, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { draggedAddress, TAB_DRAG_TYPE, TAB_TEAR_OFF_DISTANCE, type ProductTab, type ProductTabs, type ProductUiRegions } from "@pibrowser/plugin-sdk";

// The horizontal tab strip (Chrome's default placement, and what Tabbit shows): favicon or
// loading spinner, title, audio indicator and close button per tab; pinned tabs collapse to
// favicon width; drag to reorder; middle-click closes; right-click opens the native tab menu;
// trailing "+" opens a new tab. A task renders as one ordinary tab named after its conversation
// (the task dot in the favicon slot) with its member tabs inline right after it — no pill
// wrapping them (B-034, restyled 2026-12-15). Clicking the task tab toggles the group in place
// like Tabbit's switch_tab (2026-12-14 CDP/AX forensics): member tabs leave the strip until the
// next click, no page opens. The group home keeps its entry in the host tab menu. The strip
// itself is a window drag region, the tabs are not; the "+" follows the last tab, as in Chrome,
// and the strip's remaining width is drag space.
export function TopTabs({ tabs }: ProductUiRegions["window.topTabs"]) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());

  // Where a tab drag began, in screen coordinates: a drop that barely moved reorders nothing.
  const dragFrom = useRef<[number, number] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const activeId = tabs.items.find((tab) => tab.active)?.id;

  // Many tabs scroll inside the strip itself (B-042): keep the active tab in view when it changes
  // through keyboard shortcuts, closing a tab, or another window driving the session.
  useEffect(() => {
    const list = listRef.current;
    if (!list || !activeId) return;
    const active = Array.from(list.querySelectorAll<HTMLElement>(".strip-tab")).find((element) => element.dataset.tabId === activeId);
    if (!active) return;
    const bounds = list.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (rect.left < bounds.left) list.scrollLeft -= bounds.left - rect.left;
    else if (rect.right > bounds.right) list.scrollLeft += rect.right - bounds.right;
  }, [activeId]);
  const clearDrag = () => { setDragId(null); setDropTarget(null); dragFrom.current = null; };
  const toggleGroup = (id: string) =>
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // The task's own tab: an ordinary tab (same box, hover and divider as every other tab) whose
  // favicon slot holds the task dot and whose title is the conversation's group name. It is not a
  // real tab — no id to activate, close or drag — so clicking it only toggles its member tabs.
  // The chevron takes the close button's slot and shows on hover, like a tab's close button.
  // While the task operates any member tab, the dot pulses so a collapsed group still shows it.
  const renderTask = (group: { id: string; name: string }, members: number, operating: boolean) => {
    const collapsed = collapsedGroups.has(group.id);
    const action = `${collapsed ? "展开" : "折叠"} ${group.name}（${members} 个标签页）`;
    return <div
      className="strip-task"
      data-group-id={group.id}
      role="button"
      tabIndex={0}
      aria-expanded={!collapsed}
      aria-label={action}
      title={action}
      onClick={() => toggleGroup(group.id)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          toggleGroup(group.id);
        }
      }}
    >
      <span className={`dot${operating ? " operating" : ""}`} aria-hidden />
      <span className="name">{group.name}</span>
      <span className="chevron" aria-hidden><TabIcon name={collapsed ? "chevron-right" : "chevron-left"} /></span>
    </div>;
  };

  const renderTab = (tab: ProductTab, index: number) => {
    const dropStyle = tab.id !== dragId
      ? dropTarget === index ? "drop-before" : dropTarget === tabs.items.length && index === tabs.items.length - 1 ? "drop-after" : ""
      : "";
    return <div
      key={tab.id}
      data-tab-id={tab.id}
      className={`strip-tab ${tab.active ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${dragId === tab.id ? "dragging" : ""} ${tab.taskOperating ? "operating" : ""} ${dropStyle}`}
      title={`${tab.title || tab.url}${tab.taskGroup ? `（${tab.taskGroup.name}）` : ""}`}
      role="tab"
      tabIndex={0}
      aria-selected={tab.active}
      aria-label={`${tabLabel(tab)}${tab.pinned ? "，已固定" : ""}${tab.muted ? "，已静音" : tab.audible ? "，正在播放音频" : ""}${tab.taskGroup ? `，属于${tab.taskGroup.name}` : ""}${tab.taskOperating ? "，Agent 正在操作" : ""}`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey)) {
          event.preventDefault();
          event.stopPropagation();
          void tabs.openContextMenu(tab.id);
          return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void tabs.activate(tab.id);
        } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          // The task's own tab is not a tab, so it stays out of the arrow-key ring; real tabs are
          // siblings of it in the one tablist.
          const list = event.currentTarget.closest('[role="tablist"]') ?? event.currentTarget.parentElement;
          const visible = Array.from(list?.querySelectorAll<HTMLElement>(".strip-tab") ?? []);
          const position = visible.indexOf(event.currentTarget);
          const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : (position + (event.key === "ArrowRight" ? 1 : -1) + visible.length) % visible.length;
          visible[next]?.focus();
        }
      }}
      onClick={(event) => { if (event.detail === 0) void tabs.activate(tab.id); }}
      onMouseDown={(event) => {
        if (event.button === 0 && !tab.active && !(event.target as HTMLElement).closest("button")) void tabs.activate(tab.id);
      }}
      onAuxClick={(event) => {
        // Middle click closes the tab, as in Chrome.
        if (event.button === 1) {
          event.preventDefault();
          void tabs.close(tab.id);
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        void tabs.openContextMenu(tab.id);
      }}
      draggable={!tab.pinned}
      onDragStart={(event) => {
        dragFrom.current = [window.screenX + event.clientX, window.screenY + event.clientY];
        setDragId(tab.id);
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
      }}
      onDragEnd={(event) => {
        clearDrag();
        // Dropped off every window, the tab becomes its own window where the pointer is, as in Chrome.
        const from = dragFrom.current;
        const x = window.screenX + event.clientX;
        const y = window.screenY + event.clientY;
        if (from && Math.hypot(x - from[0], y - from[1]) >= TAB_TEAR_OFF_DISTANCE) void tabs.dragEnd(tab.id, x, y);
      }}
    >
      {tab.loading ? (
        <span className="spinner" aria-label="Loading" />
      ) : tab.favicon ? (
        <img className="favicon" src={tab.favicon} alt="" draggable={false} />
      ) : (
        <span className="favicon fallback" aria-hidden><TabIcon name="page" /></span>
      )}
      {!tab.pinned && (
        <>
          <span className="title">{tabLabel(tab)}</span>
          {tab.audible || tab.muted ? (
            <span className={`audio ${tab.muted ? "muted" : ""}`} aria-hidden>
              <TabIcon name={tab.muted ? "muted" : "audio"} />
            </span>
          ) : null}
          <button
            className="close"
            aria-label="Close tab"
            title={`关闭 ${tabLabel(tab)}`}
            onClick={(event) => {
              event.stopPropagation();
              void tabs.close(tab.id);
            }}
          >
            <TabIcon name="close" />
          </button>
        </>
      )}
    </div>;
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) void tabs.create();
  };

  return (
    <header
      className="tabstrip"
      data-pibrowser-tab-view
      role="tablist"
      aria-label="标签页"
      aria-orientation="horizontal"
      onDoubleClick={onDoubleClick}
      onDragOver={(event) => {
        // A link dragged from a page opens as a tab when it is dropped here.
        if (!dragId) {
          if (draggedAddress(event.dataTransfer) === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "link";
          return;
        }
        const target = horizontalDropIndex(event.currentTarget, event.clientX, tabs.items);
        if (target === null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropTarget(target);
      }}
      onDragLeave={(event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropTarget(null);
      }}
      onDrop={(event) => {
        if (!dragId) {
          const address = draggedAddress(event.dataTransfer);
          if (address) void tabs.create(address);
          return;
        }
        const boundary = horizontalDropIndex(event.currentTarget, event.clientX, tabs.items);
        if (boundary !== null) {
          event.preventDefault();
          const from = tabs.items.findIndex(({ id }) => id === dragId);
          const to = boundary - (from < boundary ? 1 : 0);
          if (from >= 0 && to !== from) void tabs.move(dragId, to);
        }
        clearDrag();
      }}
    >
      {/* The tabs sit in their own row that is only as wide as its tabs, so the new-tab button
          follows the last tab (Chrome's placement) and stays reachable while crowded tabs scroll
          inside the row, never widening the shell document (B-042). */}
      <div className="tabstrip-list" role="presentation" ref={listRef} onDoubleClick={onDoubleClick}>
        {stripEntries(tabs.items).map((entry) =>
          "group" in entry ? (
            // The task tab and its member tabs are siblings in the one strip: the task reads as a
            // normal tab, the members as the normal tabs right after it. Collapsed, the members
            // leave the strip and only the task tab stays.
            <Fragment key={entry.group.id}>
              {renderTask(entry.group, entry.tabs.length, entry.tabs.some(({ tab }) => tab.taskOperating))}
              {collapsedGroups.has(entry.group.id) ? null : entry.tabs.map((item) => renderTab(item.tab, item.index))}
            </Fragment>
          ) : renderTab(entry.tab, entry.index)
        )}
      </div>
      <button className="tab-new" aria-label="New tab" title="新标签页（⌘T）" onClick={() => void tabs.create()}>
        <TabIcon name="plus" />
      </button>
    </header>
  );
}

/** Return an insertion boundary in canonical tab order; pinned tabs stay outside the drag range. */
function horizontalDropIndex(root: HTMLElement, clientX: number, items: ProductTabs["items"]): number | null {
  const regular = Array.from(root.querySelectorAll<HTMLElement>(".strip-tab:not(.pinned)"));
  if (!regular.length) return null;
  for (const element of regular) {
    const rect = element.getBoundingClientRect();
    if (clientX < rect.left + rect.width / 2) return items.findIndex(({ id }) => id === element.dataset.tabId);
  }
  return items.length;
}

function TabIcon({ name }: { name: "page" | "audio" | "muted" | "close" | "plus" | "chevron-left" | "chevron-right" }) {
  return <svg width={name === "close" ? undefined : 16} height={name === "close" ? undefined : 16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {name === "page" ? <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c-3 3-3 8 0 11 3-3 3-8 0-11Z" /></> : null}
    {name === "audio" || name === "muted" ? <><path d="M2 6h3l3-3v10l-3-3H2Z" />{name === "muted" ? <path d="m11 6 3 4m0-4-3 4" /> : <path d="M11 5a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10" />}</> : null}
    {name === "close" ? <path d="m4 4 8 8M12 4l-8 8" /> : null}
    {name === "plus" ? <path d="M3 8h10M8 3v10" /> : null}
    {name === "chevron-left" ? <path d="m9.5 4-4 4 4 4" /> : null}
    {name === "chevron-right" ? <path d="m6.5 4 4 4-4 4" /> : null}
  </svg>;
}

/** The in-shell new-tab page has no document title; Chrome labels its tab "New Tab". A session
 * names its tab after its conversation (matrix N7), so the summary title — the conversation's
 * or the shell's New Tab label — wins on the new-tab page. */
function tabLabel(tab: ProductTabs["items"][number]): string {
  if (tab.url === "about:blank" || tab.url === "") return tab.title || "新标签页";
  return tab.title || tab.url;
}

/** The strip's render order: plain tabs at their canonical positions, and for each task group its
 * task tab before its first member, followed by the member tabs. Collapsed members are simply not
 * rendered, so drag boundaries keep mapping to canonical indexes through `data-tab-id`. */
function stripEntries(items: ProductTabs["items"]): Array<{ tab: ProductTab; index: number } | { group: { id: string; name: string }; tabs: Array<{ tab: ProductTab; index: number }> }> {
  const entries: Array<{ tab: ProductTab; index: number } | { group: { id: string; name: string }; tabs: Array<{ tab: ProductTab; index: number }> }> = [];
  const grouped = new Set<string>();
  items.forEach((tab, index) => {
    const id = tab.taskGroup?.id;
    if (!id) {
      entries.push({ tab, index });
      return;
    }
    if (grouped.has(id)) return;
    grouped.add(id);
    const members = items.flatMap((item, memberIndex) => item.taskGroup?.id === id ? [{ tab: item, index: memberIndex }] : []);
    entries.push({ group: { id, name: tab.taskGroup.name }, tabs: members });
  });
  return entries;
}
