import { useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent } from "react";
import { TabIcon, TabTransitions, tabLabel, useActiveTabReveal, type ProductMenuItem, type ProductTabs, type ProductUiRegions } from "@pibrowser/plugin-sdk";

type Props = ProductUiRegions["window.topTabs" | "window.verticalTabs"];
type Tab = ProductTabs["items"][number];
type GroupColor = "grey" | "blue" | "red" | "yellow" | "green" | "pink" | "purple" | "cyan" | "orange";
type Group = { id: string; name: string; color: GroupColor; collapsed: boolean; members: readonly string[] };

const COLORS: readonly { id: GroupColor; label: string; light: string; dark: string }[] = [
  { id: "grey", label: "灰色", light: "#5f6368", dark: "#9aa0a6" },
  { id: "blue", label: "蓝色", light: "#1a73e8", dark: "#8ab4f8" },
  { id: "red", label: "红色", light: "#d93025", dark: "#f28b82" },
  { id: "yellow", label: "黄色", light: "#b06000", dark: "#fdd663" },
  { id: "green", label: "绿色", light: "#188038", dark: "#81c995" },
  { id: "pink", label: "粉色", light: "#d01884", dark: "#ff8bcb" },
  { id: "purple", label: "紫色", light: "#9334e6", dark: "#d7aefb" },
  { id: "cyan", label: "青色", light: "#007b83", dark: "#78d9ec" },
  { id: "orange", label: "橙色", light: "#c4530a", dark: "#fcad70" },
];

/** Chrome-style tab groups: a colored header owns an inline run of tabs. The host still owns
 * identity, order and lifecycle; this plugin only projects that snapshot into group membership. */
export function GroupedTabs(props: Props) {
  const { tabs, orientation } = props;
  const slim = orientation === "vertical" && props.collapsed;
  const [groups, setGroups] = useState<Group[]>([]);
  const [serial, setSerial] = useState(1);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const active = tabs.items.find((tab) => tab.active);
  const eligible = new Set(tabs.items.filter((tab) => !tab.pinned).map(({ id }) => id));
  const liveGroups = groups.map((group) => ({
    ...group,
    members: group.members.filter((id) => eligible.has(id)),
  })).filter((group) => group.members.length > 0);
  const byTab = new Map(liveGroups.flatMap((group) => group.members.map((id) => [id, group.id] as const)));

  const activeGroup = active && liveGroups.find((group) => group.members.includes(active.id));
  const activeSelector = activeGroup?.collapsed ? '.grouped-section[data-active] > [aria-expanded="false"]' : '.grouped-tab[data-active]';
  useActiveTabReveal(list, tabs.items, activeSelector, JSON.stringify([orientation, slim, activeGroup?.id]));

  const [lastActiveId, setLastActiveId] = useState(active?.id);
  if (lastActiveId !== active?.id) {
    setLastActiveId(active?.id);
    if (activeGroup?.collapsed) {
      setGroups(groups.map((group) => group.id === activeGroup.id ? { ...group, collapsed: false } : group));
    }
  }

  function assign(tabId: string, groupId: string | null) {
    setGroups(liveGroups.map((group) => ({
      ...group,
      members: [
        ...group.members.filter((id) => id !== tabId),
        ...(group.id === groupId ? [tabId] : []),
      ],
    })).filter((group) => group.members.length > 0));
  }

  function detachedIndex(tabId: string): number | null {
    const group = liveGroups.find(({ id }) => id === byTab.get(tabId));
    if (!group) return null;
    const remaining = group.members.filter((id) => id !== tabId);
    if (!remaining.length) return null;
    const from = tabs.items.findIndex(({ id }) => id === tabId);
    const lastRemaining = Math.max(...tabs.items.map((tab, index) => remaining.includes(tab.id) ? index : -1));
    return from < lastRemaining ? lastRemaining : null;
  }

  async function addTabToNewGroup(tabId: string) {
    if (!eligible.has(tabId)) return;
    const to = detachedIndex(tabId);
    const id = `group-${serial}`;
    setSerial(serial + 1);
    setGroups([
      ...liveGroups.map((group) => ({ ...group, members: group.members.filter((member) => member !== tabId) })).filter((group) => group.members.length > 0),
      { id, name: "", color: COLORS[(serial - 1) % (COLORS.length - 1) + 1]!.id, collapsed: false, members: [tabId] },
    ]);
    setEditingId(null);
    if (to !== null) await tabs.move(tabId, to);
  }

  async function removeTabFromGroup(tabId: string) {
    if (!byTab.has(tabId)) return;
    const to = detachedIndex(tabId);
    assign(tabId, null);
    if (to !== null) await tabs.move(tabId, to);
  }

  async function moveTabToGroup(tabId: string, groupId: string) {
    if (!eligible.has(tabId)) return;
    if (byTab.get(tabId) === groupId) { clearDrag(); return; }
    const group = liveGroups.find(({ id }) => id === groupId);
    if (!group) return;
    const from = tabs.items.findIndex(({ id }) => id === tabId);
    const memberIndexes = tabs.items.map((tab, index) => group.members.includes(tab.id) ? index : -1).filter((index) => index >= 0);
    const first = Math.min(...memberIndexes);
    const last = Math.max(...memberIndexes);
    const to = from < first ? first - 1 : last + 1;
    assign(tabId, groupId);
    if (from >= 0 && to !== from) await tabs.move(tabId, to);
    clearDrag();
  }

  function groupMenuLabel(group: Group): string {
    if (group.name) return group.name;
    const first = tabs.items.find(({ id }) => group.members.includes(id));
    const title = first ? tabLabel(first) : "New Tab";
    const short = title.length > 20 ? `${title.slice(0, 20)}…` : title;
    return group.members.length > 1 ? `"${short}" and ${group.members.length - 1} other tabs` : `"${short}"`;
  }

  async function showTabMenu(tab: Tab) {
    const currentGroup = byTab.get(tab.id);
    const otherGroups = liveGroups.filter(({ id }) => id !== currentGroup);
    const items: ProductMenuItem[] = [];
    if (!tab.pinned) {
      if (otherGroups.length === 0) {
        items.push({ id: "tab-groups:new", label: "Add to a New Group" });
      } else {
        items.push({
          id: "tab-groups:add",
          label: "Add Tab to Group",
          submenu: [
            { id: "tab-groups:new", label: "New Group" },
            { type: "separator" },
            ...otherGroups.map((group) => ({ id: `tab-groups:join:${group.id}`, label: groupMenuLabel(group) })),
          ],
        });
      }
      if (currentGroup) items.push({ id: "tab-groups:remove", label: "Remove from Group" });
    }
    const selection = await tabs.openContextMenu(tab.id, items);
    if (selection === "tab-groups:new") await addTabToNewGroup(tab.id);
    else if (selection === "tab-groups:remove") await removeTabFromGroup(tab.id);
    else if (selection?.startsWith("tab-groups:join:")) await moveTabToGroup(tab.id, selection.slice("tab-groups:join:".length));
  }

  const clearDrag = () => { setDragId(null); setDropId(null); };

  async function moveAndAssign(tabId: string, groupId: string | null, boundary: number) {
    if (!eligible.has(tabId)) return;
    const from = tabs.items.findIndex(({ id }) => id === tabId);
    const to = boundary - (from >= 0 && from < boundary ? 1 : 0);
    assign(tabId, groupId);
    if (from >= 0 && to !== from) await tabs.move(tabId, to);
    clearDrag();
  }

  function dropOnTab(event: DragEvent, target: Tab) {
    event.preventDefault();
    event.stopPropagation();
    if (!dragId || target.pinned || dragId === target.id) { clearDrag(); return; }
    const rect = event.currentTarget.getBoundingClientRect();
    const after = orientation === "horizontal"
      ? event.clientX > rect.left + rect.width / 2
      : event.clientY > rect.top + rect.height / 2;
    const targetIndex = tabs.items.findIndex(({ id }) => id === target.id);
    void moveAndAssign(dragId, byTab.get(target.id) ?? null, targetIndex + (after ? 1 : 0));
  }

  function tabDropProps(tab: Tab) {
    return {
      "data-drop": dropId?.startsWith(`tab:${tab.id}:`) ? dropId.endsWith(":after") ? "after" : "before" : undefined,
      onDragOver(event: DragEvent) {
        if (!dragId || dragId === tab.id || tab.pinned) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        const rect = event.currentTarget.getBoundingClientRect();
        const after = orientation === "horizontal"
          ? event.clientX > rect.left + rect.width / 2
          : event.clientY > rect.top + rect.height / 2;
        setDropId(`tab:${tab.id}:${after ? "after" : "before"}`);
      },
      onDrop(event: DragEvent) { dropOnTab(event, tab); },
    };
  }

  function groupDropProps(group: Group) {
    return {
      "data-group-drop": dropId === `group:${group.id}` || undefined,
      onDragOver(event: DragEvent) {
        if (!dragId || !eligible.has(dragId)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setDropId(`group:${group.id}`);
      },
      onDrop(event: DragEvent) {
        event.preventDefault();
        event.stopPropagation();
        if (!dragId) return;
        void moveTabToGroup(dragId, group.id);
      },
    };
  }

  async function showGroupMenu(group: Group, anchor: HTMLElement, point?: { x: number; y: number }) {
    const rect = anchor.getBoundingClientRect();
    const items: ProductMenuItem[] = [
      { id: "toggle", label: group.collapsed ? "Expand Group" : "Collapse Group" },
      { id: "ungroup", label: "Ungroup" },
    ];
    const selection = await tabs.openMenu({
      x: point?.x ?? Math.round(rect.left),
      y: point?.y ?? Math.round(rect.bottom + 4),
      items,
    });
    if (selection === "toggle") {
      setGroups(liveGroups.map((item) => item.id === group.id ? { ...item, collapsed: !item.collapsed } : item));
    } else if (selection === "ungroup") {
      setGroups(liveGroups.filter(({ id }) => id !== group.id));
      setEditingId(null);
    }
  }

  function beginEdit(group: Group) {
    if (slim) {
      setGroups(liveGroups.map((item) => item.id === group.id ? { ...item, collapsed: !item.collapsed } : item));
      return;
    }
    setDraftName(group.name);
    setEditingId(group.id);
  }

  function renderTab(tab: Tab) {
    const groupId = byTab.get(tab.id);
    return <div
      key={tab.id}
      className={`grouped-tab ${tab.pinned ? "pinned" : ""} ${dragId === tab.id ? "dragging" : ""}`}
      data-tab-id={tab.id}
      data-active={tab.active || undefined}
      data-grouped={groupId ? true : undefined}
      {...tabDropProps(tab)}
    >
      <button
        type="button"
        className="grouped-tab-link"
        role="tab"
        tabIndex={tab.active ? 0 : -1}
        aria-selected={tab.active}
        title={slim || tab.pinned ? tabLabel(tab) : undefined}
        data-tooltip-overflow={!slim && !tab.pinned ? tabLabel(tab) : undefined}
        aria-label={`${tabLabel(tab)}${tab.muted ? "，已静音" : tab.audible ? "，正在播放音频" : ""}`}
        draggable={!tab.pinned}
        onDragStart={(event) => {
          setDragId(tab.id);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", tab.id);
        }}
        onDragEnd={clearDrag}
        onClick={(event) => { if (event.detail === 0) void tabs.activate(tab.id); }}
        onMouseDown={(event) => {
          if (event.button === 0 && !tab.active) void tabs.activate(tab.id);
        }}
        onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); void tabs.close(tab.id); } }}
        onContextMenu={(event) => { event.preventDefault(); void showTabMenu(tab); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            void showTabMenu(tab);
          }
        }}
      >
        {tab.loading ? <span className="spinner" aria-label="Loading" /> : tab.favicon
          ? <img className="favicon" alt="" draggable={false} src={tab.favicon} />
          : <span className="favicon fallback" aria-hidden><TabIcon name="page" size={16} /></span>}
        {!slim && !tab.pinned && <span className="grouped-label" data-tooltip-label>{tabLabel(tab)}</span>}
        {!slim && !tab.pinned && (tab.audible || tab.muted) && <span className="audio" aria-hidden><TabIcon name={tab.muted ? "muted" : "audio"} size={16} /></span>}
      </button>
      {!tab.pinned && !slim && <button type="button" className="grouped-close" aria-label={`关闭 ${tabLabel(tab)}`} onClick={() => void tabs.close(tab.id)}><TabIcon name="close" size={16} /></button>}
    </div>;
  }

  function navigateTabs(event: KeyboardEvent<HTMLElement>) {
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches('[role="tab"]')) return;
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const back = orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
    const next = orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
    if (![back, next, "Home", "End"].includes(event.key)) return;
    const visible = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const current = visible.indexOf(event.target);
    if (current < 0 || !visible.length) return;
    const index = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : (current + (event.key === back ? -1 : 1) + visible.length) % visible.length;
    event.preventDefault();
    visible[index]?.focus();
  }

  function renderGroup(group: Group) {
    const color = COLORS.find(({ id }) => id === group.color) ?? COLORS[0]!;
    const style = { "--group-color": `light-dark(${color.light}, ${color.dark})` } as CSSProperties;
    const members = tabs.items.filter(({ id }) => group.members.includes(id));
    return <section
      key={group.id}
      className="grouped-section"
      data-group-id={group.id}
      data-color={group.color}
      data-active={group.members.includes(active?.id ?? "") || undefined}
      data-collapsed={group.collapsed || undefined}
      style={style}
      role="group"
      aria-label={group.name || "未命名分组"}
    >
      {editingId === group.id && !slim ? <form className="grouped-edit" onSubmit={(event) => {
        event.preventDefault();
        const section = event.currentTarget.closest(".grouped-section");
        setEditingId(null);
        requestAnimationFrame(() => section?.querySelector<HTMLElement>(".grouped-heading")?.focus());
      }} onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setEditingId(null);
      }}>
        <span className="grouped-dot" aria-hidden />
        <input autoFocus aria-label="分组名称" placeholder="Name" value={draftName} maxLength={48} onChange={(event) => {
          const name = event.target.value;
          setDraftName(name);
          setGroups(liveGroups.map((item) => item.id === group.id ? { ...item, name } : item));
        }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              event.stopPropagation();
              const section = event.currentTarget.closest(".grouped-section");
              setEditingId(null);
              requestAnimationFrame(() => section?.querySelector<HTMLElement>(".grouped-heading")?.focus());
            }
          }} />
        <div className="grouped-colors" role="group" aria-label="分组颜色">
          {COLORS.map((color) => <button
            key={color.id}
            type="button"
            className="grouped-color"
            aria-label={color.label}
            aria-pressed={group.color === color.id}
            title={color.label}
            style={{ "--swatch-color": `light-dark(${color.light}, ${color.dark})` } as CSSProperties}
            onClick={() => setGroups(liveGroups.map((item) => item.id === group.id ? { ...item, color: color.id } : item))}
          />)}
        </div>
        <button type="submit" aria-label="完成分组编辑" title="完成"><TabIcon name="check" size={16} /></button>
      </form> : <button
        type="button"
        className="grouped-heading"
        title={`${group.name || "未命名分组"}：点击编辑名称和颜色，右键管理分组`}
        aria-label={`${group.name || "未命名分组"}，${group.members.length} 个标签页，${group.collapsed ? "已折叠" : "已展开"}`}
        aria-expanded={!group.collapsed}
        aria-current={group.collapsed && group.members.includes(active?.id ?? "") || undefined}
        data-active={group.members.includes(active?.id ?? "") || undefined}
        {...groupDropProps(group)}
        onClick={() => beginEdit(group)}
        onContextMenu={(event) => {
          event.preventDefault();
          void showGroupMenu(group, event.currentTarget, { x: event.clientX, y: event.clientY });
        }}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            void showGroupMenu(group, event.currentTarget);
          }
        }}
      >
        {orientation === "vertical" && !slim && <span className="grouped-chevron" aria-hidden><TabIcon name="chevron-down" size={16} /></span>}
        <span className="grouped-dot" aria-hidden />
        <span className="grouped-label">{slim ? group.members.length : group.name || (orientation === "vertical" ? "未命名分组" : "")}</span>
        {!slim && <span className="grouped-count">{group.members.length}</span>}
      </button>}
      {!group.collapsed && <div className="grouped-members" aria-label={`${group.name || "未命名分组"}的标签`}>
        {members.map(renderTab)}
      </div>}
    </section>;
  }

  const entries: React.ReactNode[] = [];
  const emitted = new Set<string>();
  for (const tab of tabs.items) {
    const groupId = byTab.get(tab.id);
    if (!groupId) entries.push(renderTab(tab));
    else if (!emitted.has(groupId)) {
      emitted.add(groupId);
      const group = liveGroups.find(({ id }) => id === groupId);
      if (group) entries.push(renderGroup(group));
    }
  }

  return <section className="grouped-tabs" data-pibrowser-tab-view data-orientation={orientation} data-compact={slim || undefined} aria-label="标签页分组">
    <div
      className="grouped-list"
      ref={list}
      role="tablist"
      aria-label="标签页"
      aria-orientation={orientation}
      onKeyDown={navigateTabs}
      onDragOver={(event) => {
        if (!dragId || event.target !== event.currentTarget) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropId("end");
      }}
      onDrop={(event) => {
        if (!dragId || event.target !== event.currentTarget) return;
        event.preventDefault();
        void moveAndAssign(dragId, null, tabs.items.length);
      }}
      onDragLeave={(event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropId(null);
      }}
    >
      {entries}
    </div>
    <TabTransitions items={tabs.items} listRef={list} />
    <div className="grouped-actions">
      <button type="button" className="grouped-new-tab" aria-label="新建标签页" onClick={() => void tabs.create()}>
        <TabIcon name="plus" size={16} />{!slim && orientation === "vertical" && <span>新标签页</span>}
      </button>
    </div>
  </section>;
}

