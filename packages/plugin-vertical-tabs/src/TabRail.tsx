import { Fragment, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { draggedAddress, stripEntries, t, TabIcon, TabItem, TabTaskRow, TabTransitions, tabDropIndex, TAB_DRAG_TYPE, TAB_TEAR_OFF_DISTANCE, useActiveTabReveal, useTaskGroupCollapse, type ProductTab, type ProductUiRegions } from "@pibrowser/plugin-sdk";

// The vertical tab rail (matrix C1): favicon (spinner while loading), audio indicator,
// pinned tabs as a top block, right-click for Chrome's native tab menu, middle-click to close,
// drag to reorder. Collapse (Shift-Cmd-L) shrinks it to a favicon column. A task renders as one
// ordinary row named after its conversation (the task dot in the favicon slot) with its member
// tabs right after it — no pill wrapping them (B-034, restyled 2026-12-15); clicking the task row
// toggles the group in place like Tabbit's switch_tab.
export function TabRail({ tabs, collapsed }: ProductUiRegions["window.verticalTabs"]) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  // Where a tab drag began, in screen coordinates: a drop that barely moved reorders nothing.
  const dragFrom = useRef<[number, number] | null>(null);
  const clearDrag = () => { setDragId(null); setDropTarget(null); dragFrom.current = null; };
  const active = tabs.items.find((tab) => tab.active);
  const [collapsedGroups, toggleGroup] = useTaskGroupCollapse(active);
  const activeGroupId = active?.taskGroup?.id;
  const collapsedActiveGroup = !collapsed && activeGroupId && collapsedGroups.has(activeGroupId);
  const activeSelector = collapsedActiveGroup ? '.rail-task[aria-current="true"]' : '.rail-tab.active';
  useActiveTabReveal(scroll, tabs.items, activeSelector, collapsed ? "icons" : activeGroupId ?? "");

  const onDragStart = (tab: ProductTab, event: ReactDragEvent<HTMLDivElement>) => {
    dragFrom.current = [window.screenX + event.clientX, window.screenY + event.clientY];
    setDragId(tab.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
  };
  const onDragEnd = (tab: ProductTab, event: ReactDragEvent<HTMLDivElement>) => {
    // Dropped off every window, the tab becomes its own window where the pointer is, as in Chrome.
    // The origin is read before clearDrag() wipes it.
    const from = dragFrom.current;
    clearDrag();
    const x = window.screenX + event.clientX;
    const y = window.screenY + event.clientY;
    if (from && Math.hypot(x - from[0], y - from[1]) >= TAB_TEAR_OFF_DISTANCE) void tabs.dragEnd(tab.id, x, y);
  };

  return (
    <nav className="rail" data-pibrowser-tab-view data-orientation="vertical" data-collapsed={collapsed || undefined} aria-label={t(tabs.language, "标签页侧栏", "Tab sidebar")}>
      <div
        className="rail-scroll"
        ref={scroll}
        role="tablist"
        aria-label={t(tabs.language, "标签页", "Tabs")}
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
          : stripEntries(tabs.items).map((entry) => {
            if ("group" in entry) {
              const groupCollapsed = collapsedGroups.has(entry.group.id);
              // The task row and its member tabs are siblings in the one rail: the task reads as a
              // normal tab, the members as the normal tabs right after it. Collapsed, the members
              // leave the rail and only the task row stays.
              return <Fragment key={entry.group.id}>
                <TabTaskRow group={entry.group} memberCount={entry.tabs.length} operating={entry.tabs.some(({ tab }) => tab.taskOperating)} collapsed={groupCollapsed} current={groupCollapsed && activeGroupId === entry.group.id} variant="rail" language={tabs.language} onToggle={toggleGroup} />
                {!groupCollapsed && entry.tabs.map((item) => <TabItem key={item.tab.id} tab={item.tab} index={item.index} itemCount={tabs.items.length} variant="rail" showTitle dragId={dragId} dropTarget={dropTarget} tabs={tabs} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}
              </Fragment>;
            }
            return <TabItem key={entry.tab.id} tab={entry.tab} index={entry.index} itemCount={tabs.items.length} variant="rail" showTitle dragId={dragId} dropTarget={dropTarget} tabs={tabs} onDragStart={onDragStart} onDragEnd={onDragEnd} />;
          })}
      </div>
      <TabTransitions items={tabs.items} listRef={scroll} />
      <button className={collapsed ? "new icon-only" : "new"} aria-label={t(tabs.language, "新建标签页", "New Tab")} onClick={() => void tabs.create()}>
        <TabIcon name="plus" size={16} />
        {!collapsed && <span className="new-label">{t(tabs.language, "新建标签页", "New Tab")}</span>}
      </button>
    </nav>
  );
}
