import { Fragment, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { draggedAddress, stripEntries, TabIcon, TabItem, TabTaskRow, tabDropIndex, TAB_DRAG_TYPE, TAB_TEAR_OFF_DISTANCE, type ProductTab, type ProductUiRegions } from "@pibrowser/plugin-sdk";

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

  const onDragStart = (tab: ProductTab, event: ReactDragEvent<HTMLDivElement>) => {
    dragFrom.current = [window.screenX + event.clientX, window.screenY + event.clientY];
    setDragId(tab.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
  };
  const onDragEnd = (tab: ProductTab, event: ReactDragEvent<HTMLDivElement>) => {
    clearDrag();
    // Dropped off every window, the tab becomes its own window where the pointer is, as in Chrome.
    const from = dragFrom.current;
    const x = window.screenX + event.clientX;
    const y = window.screenY + event.clientY;
    if (from && Math.hypot(x - from[0], y - from[1]) >= TAB_TEAR_OFF_DISTANCE) void tabs.dragEnd(tab.id, x, y);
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
        const target = tabDropIndex(event.currentTarget, event.clientX, tabs.items, "strip");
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
        const boundary = tabDropIndex(event.currentTarget, event.clientX, tabs.items, "strip");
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
              <TabTaskRow group={entry.group} memberCount={entry.tabs.length} operating={entry.tabs.some(({ tab }) => tab.taskOperating)} collapsed={collapsedGroups.has(entry.group.id)} variant="strip" onToggle={toggleGroup} />
              {collapsedGroups.has(entry.group.id) ? null : entry.tabs.map((item) => <TabItem key={item.tab.id} tab={item.tab} index={item.index} itemCount={tabs.items.length} variant="strip" showTitle dragId={dragId} dropTarget={dropTarget} tabs={tabs} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}
            </Fragment>
          ) : <TabItem key={entry.tab.id} tab={entry.tab} index={entry.index} itemCount={tabs.items.length} variant="strip" showTitle dragId={dragId} dropTarget={dropTarget} tabs={tabs} onDragStart={onDragStart} onDragEnd={onDragEnd} />
        )}
      </div>
      <button className="tab-new" aria-label="New tab" title="新标签页（⌘T）" onClick={() => void tabs.create()}>
        <TabIcon name="plus" size={16} />
      </button>
    </header>
  );
}
