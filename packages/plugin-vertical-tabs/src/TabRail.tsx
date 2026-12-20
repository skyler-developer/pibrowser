import { Fragment, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { draggedAddress, stripEntries, TabIcon, TabItem, TabTaskRow, tabDropIndex, TAB_DRAG_TYPE, TAB_TEAR_OFF_DISTANCE, type ProductTab, type ProductUiRegions } from "@pibrowser/plugin-sdk";

// The vertical tab rail (matrix C1): favicon (spinner while loading), audio indicator,
// pinned tabs as a top block, right-click for Chrome's native tab menu, middle-click to close,
// drag to reorder. Collapse (Shift-Cmd-L) shrinks it to a favicon column. A task renders as one
// ordinary row named after its conversation (the task dot in the favicon slot) with its member
// tabs right after it — no pill wrapping them (B-034, restyled 2026-12-15); clicking the task row
// toggles the group in place like Tabbit's switch_tab.
export function TabRail({ tabs, collapsed }: ProductUiRegions["window.verticalTabs"]) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());
  const scroll = useRef<HTMLDivElement>(null);
  // Where a tab drag began, in screen coordinates: a drop that barely moved reorders nothing.
  const dragFrom = useRef<[number, number] | null>(null);
  const clearDrag = () => { setDragId(null); setDropTarget(null); dragFrom.current = null; };
  const toggleGroup = (id: string) =>
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const activeId = tabs.items.find((tab) => tab.active)?.id;
  useEffect(() => {
    scroll.current?.querySelector(".rail-tab.active")?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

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

  return (
    <nav className="rail" data-pibrowser-tab-view data-collapsed={collapsed || undefined} aria-label="标签页侧栏">
      <div
        className="rail-scroll"
        ref={scroll}
        role="tablist"
        aria-label="标签页"
        aria-orientation="vertical"
        onDragOver={(event) => {
          // A link dragged from a page opens as a tab when it is dropped here.
          if (!dragId) {
            if (draggedAddress(event.dataTransfer) === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "link";
            return;
          }
          const target = tabDropIndex(event.currentTarget, event.clientY, tabs.items, "rail");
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
          const boundary = tabDropIndex(event.currentTarget, event.clientY, tabs.items, "rail");
          if (boundary !== null) {
            event.preventDefault();
            const from = tabs.items.findIndex(({ id }) => id === dragId);
            const to = boundary - (from < boundary ? 1 : 0);
            if (from >= 0 && to !== from) void tabs.move(dragId, to);
          }
          clearDrag();
        }}
      >
        {collapsed
          ? tabs.items.map((tab, index) => <TabItem key={tab.id} tab={tab} index={index} itemCount={tabs.items.length} variant="rail" showTitle={false} dragId={dragId} dropTarget={dropTarget} tabs={tabs} onDragStart={onDragStart} onDragEnd={onDragEnd} />)
          : stripEntries(tabs.items).map((entry) =>
            "group" in entry ? (
              // The task row and its member tabs are siblings in the one rail: the task reads as a
              // normal tab, the members as the normal tabs right after it. Collapsed, the members
              // leave the rail and only the task row stays.
              <Fragment key={entry.group.id}>
                <TabTaskRow group={entry.group} memberCount={entry.tabs.length} operating={entry.tabs.some(({ tab }) => tab.taskOperating)} collapsed={collapsedGroups.has(entry.group.id)} variant="rail" onToggle={toggleGroup} />
                {collapsedGroups.has(entry.group.id) ? null : entry.tabs.map((item) => <TabItem key={item.tab.id} tab={item.tab} index={item.index} itemCount={tabs.items.length} variant="rail" showTitle dragId={dragId} dropTarget={dropTarget} tabs={tabs} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}
              </Fragment>
            ) : <TabItem key={entry.tab.id} tab={entry.tab} index={entry.index} itemCount={tabs.items.length} variant="rail" showTitle dragId={dragId} dropTarget={dropTarget} tabs={tabs} onDragStart={onDragStart} onDragEnd={onDragEnd} />
          )}
      </div>
      <button className={collapsed ? "new icon-only" : "new"} aria-label="New tab" title="新标签页（⌘T）" onClick={() => void tabs.create()}>
        <TabIcon name="plus" size={16} />
        {!collapsed && <span className="new-label">新标签页</span>}
      </button>
    </nav>
  );
}
