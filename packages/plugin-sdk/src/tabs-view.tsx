// Shared tab-view atoms for the three product tab plugins (top strip, vertical rail, grouped
// view): one icon set, one tab-label rule, one group render order, one tab row and one drop-index
// computation. The plugins own their layout and CSS; only the behavior that must not drift lives
// here, next to the ProductTab snapshot contract it renders.
import { Component, createRef, useLayoutEffect, useState, type DragEvent as ReactDragEvent, type ReactNode, type RefObject } from "react";
import type { ProductTab, ProductTabs } from "./tabs.js";
import { t, type ProductUiLanguage } from "./product-ui.js";

/** The icon names the tab views share; `chevron-left`/`chevron-right` point sideways (group
 * collapse in the strip and rail), `chevron-down` points down (the grouped view's header). */
export type TabIconName = "page" | "audio" | "muted" | "close" | "plus" | "chevron-left" | "chevron-right" | "chevron-down" | "check";

/** One tab-view icon. An omitted `size` leaves the width/height attributes off, so the CSS of the
 * view that renders it sizes the icon (the strip and rail stretch the close icon and override the
 * chevron with 14px); the grouped view passes 16 explicitly. */
export function TabIcon({ name, size }: { name: TabIconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {name === "page" ? <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c-3 3-3 8 0 11 3-3 3-8 0-11Z" /></> : null}
    {name === "audio" || name === "muted" ? <><path d="M2 6h3l3-3v10l-3-3H2Z" />{name === "muted" ? <path d="m11 6 3 4m0-4-3 4" /> : <path d="M11 5a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10" />}</> : null}
    {name === "close" ? <path d="m4 4 8 8M12 4l-8 8" /> : null}
    {name === "plus" ? <path d="M3 8h10M8 3v10" /> : null}
    {name === "chevron-left" ? <path d="m9.5 4-4 4 4 4" /> : null}
    {name === "chevron-right" ? <path d="m6.5 4 4 4-4 4" /> : null}
    {name === "chevron-down" ? <path d="m5 6 3 3 3-3" /> : null}
    {name === "check" ? <path d="m3 8 3 3 7-7" /> : null}
  </svg>;
}

/** One tab's favicon, with the fallback its surface shows when the icon cannot be loaded: an <img>
 * that fails leaves Chromium's broken-image placeholder in the slot, which no browser surface
 * shows. `fallback` defaults to the shared page glyph, and a new `src` is tried again. */
export function TabFavicon({ src, className, fallback }: { src: string; className?: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return <>{fallback ?? <span className="favicon fallback" aria-hidden><TabIcon name="page" size={16} /></span>}</>;
  return <img className={className} src={src} alt="" draggable={false} onError={() => setFailed(src)} />;
}

/** The tab's label. The in-shell new-tab page has no document title, so Chrome's "New Tab" label
 * wins there — but the page's own title (a session names its tab after its conversation, matrix
 * N7) wins over the fallback; any other untitled tab falls back to its address. */
export function tabLabel(tab: Pick<ProductTab, "url" | "title">, language: ProductUiLanguage = "zh"): string {
  if (tab.url === "about:blank" || tab.url === "") return tab.title || t(language, "新标签页", "New Tab");
  return tab.title || tab.url;
}

/** The mark a tab's hover tooltip carries while a task operates it. It is the only place the
 * strips name the agent: the tab itself keeps its ordinary look while the task holds it. */
const agentOperatingMark = (language: ProductUiLanguage | undefined) => t(language, "Agent 使用中", "Agent in use");

/** The tab's hover tooltip: its label, followed by what the strip must say about it — the task
 * group it belongs to, and the agent mark while a task operates it. */
function tabTooltip(tab: Pick<ProductTab, "taskGroup" | "taskOperating">, label: string, language: ProductUiLanguage | undefined): string {
  const notes = [tab.taskGroup?.name, tab.taskOperating ? agentOperatingMark(language) : undefined].filter((note): note is string => Boolean(note));
  const joined = notes.join(t(language, "，", ", "));
  return notes.length ? `${label}${t(language, `（${joined}）`, ` (${joined})`)}` : label;
}

/** One entry of the strip/rail render order: a plain tab at its canonical index, or a task group
 * (its task row before its first member, followed by the member tabs). */
export type StripEntry = { tab: ProductTab; index: number } | { group: { id: string; name: string }; tabs: Array<{ tab: ProductTab; index: number }> };

/** The strip and rail render order: plain tabs at their canonical positions, and for each task
 * group its task row before its first member, followed by the member tabs. Collapsed members are
 * simply not rendered, so drag boundaries keep mapping to canonical indexes through `data-tab-id`. */
export function stripEntries(items: readonly ProductTab[]): StripEntry[] {
  const entries: StripEntry[] = [];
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

type TabMotionProps = { items: readonly ProductTab[]; listRef: RefObject<HTMLDivElement | null> };
type TabMotionSnapshot = { opened: Set<string>; exits: HTMLDivElement | null };

function finishTabMotion(row: Element, phase: "enter" | "exit", finish: () => void) {
  const motion = row.getAnimations().find((animation) =>
    animation instanceof CSSAnimation && animation.animationName === `pibrowser-tab-${phase}`);
  if (motion) void motion.finished.then(finish, finish);
  else finish();
}

/** Read the departing rows just before React removes them. Their short-lived visual copies
 * sit over the old list viewport, outside layout, focus navigation and drag hit testing. */
export class TabTransitions extends Component<TabMotionProps, object, TabMotionSnapshot | null> {
  private readonly layer = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(previous: TabMotionProps): TabMotionSnapshot | null {
    const { items, listRef } = this.props;
    const list = listRef.current;
    const layer = this.layer.current;
    if (!list || !layer || !previous.items.length || previous.items === items || matchMedia("(prefers-reduced-motion: reduce)").matches) return null;

    const previousIds = new Set(previous.items.map(({ id }) => id));
    const liveIds = new Set(items.map(({ id }) => id));
    const opened = new Set([...liveIds].filter((id) => !previousIds.has(id)));
    const closed = [...previousIds].some((id) => !liveIds.has(id));
    if (!opened.size && !closed) return null;

    const exits = closed ? this.captureExits(list, layer, liveIds) : null;
    return { opened, exits };
  }

  private captureExits(list: HTMLDivElement, layer: HTMLDivElement, liveIds: Set<string>): HTMLDivElement | null {
    const width = list.clientWidth;
    const height = list.clientHeight;
    if (!width || !height) return null;
    const viewport = list.getBoundingClientRect();
    const origin = layer.getBoundingClientRect();
    const left = viewport.left + list.clientLeft;
    const top = viewport.top + list.clientTop;
    const clip = document.createElement("div");
    clip.className = "pibrowser-tab-exit-clip";
    Object.assign(clip.style, { left: `${left - origin.left}px`, top: `${top - origin.top}px`, width: `${width}px`, height: `${height}px` });

    for (const row of list.querySelectorAll<HTMLElement>("[data-tab-id]")) {
      if (liveIds.has(row.dataset.tabId ?? "")) continue;
      const rect = row.getBoundingClientRect();
      if (rect.right <= left || rect.left >= left + width || rect.bottom <= top || rect.top >= top + height) continue;

      const copy = row.cloneNode(true) as HTMLElement;
      const style = getComputedStyle(row);
      copy.removeAttribute("data-tab-id");
      copy.dataset.tabMotion = "exit";
      Object.assign(copy.style, {
        left: `${rect.left - left}px`, top: `${rect.top - top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
        minHeight: "0", minWidth: "0", maxWidth: "none", margin: "0",
        opacity: style.opacity, backgroundColor: style.backgroundColor, color: style.color,
        padding: style.padding, borderRadius: style.borderRadius,
      });
      clip.append(copy);
    }
    return clip.childElementCount ? clip : null;
  }

  componentDidUpdate(_previous: TabMotionProps, _state: object, snapshot?: TabMotionSnapshot | null) {
    if (!snapshot) return;
    const { opened, exits } = snapshot;
    if (opened.size) {
      const rows = this.props.listRef.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? [];
      const arriving = Array.from(rows).filter((row) => opened.has(row.dataset.tabId ?? ""));
      for (const row of arriving) row.dataset.tabMotion = "enter";
      for (const row of arriving) finishTabMotion(row, "enter", () => { delete row.dataset.tabMotion; });
    }
    if (exits) {
      this.layer.current?.append(exits);
      for (const row of Array.from(exits.children)) {
        finishTabMotion(row, "exit", () => {
          row.remove();
          if (!exits.childElementCount) exits.remove();
        });
      }
    }
  }

  render() {
    return <div className="pibrowser-tab-exits" ref={this.layer} inert aria-hidden="true" />;
  }
}

/** Keep selection in view after activation or a layout change. Loading and title updates leave
 * the user's scroll position alone. Only the tab list may scroll, even inside the window chrome. */
export function useActiveTabReveal(listRef: RefObject<HTMLDivElement | null>, tabs: readonly ProductTab[], selector: string, layout: string) {
  const activeIndex = tabs.findIndex((tab) => tab.active);
  const activeId = tabs[activeIndex]?.id;
  const pinned = tabs[activeIndex]?.pinned;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const options = { block: "nearest", inline: "nearest", container: "nearest" } as const;
    const reveal = () => list.querySelector<HTMLElement>(selector)?.scrollIntoView(options);
    reveal();
    let width = list.clientWidth;
    let height = list.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width === list.clientWidth && height === list.clientHeight) return;
      width = list.clientWidth;
      height = list.clientHeight;
      reveal();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [listRef, activeId, activeIndex, pinned, selector, layout]);
}

/** An explicit collapse keeps its selected page open. Selecting a different member through a
 * browser shortcut or a task opens that member's group again. */
export function useTaskGroupCollapse(active: ProductTab | undefined) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const activeGroupId = active?.taskGroup?.id;
  const activeKey = JSON.stringify([active?.id, activeGroupId]);
  const [lastActive, setLastActive] = useState(activeKey);
  if (lastActive !== activeKey) {
    setLastActive(activeKey);
    if (activeGroupId && collapsed.has(activeGroupId)) {
      const next = new Set(collapsed);
      next.delete(activeGroupId);
      setCollapsed(next);
    }
  }
  const toggle = (id: string) => setCollapsed((previous) => {
    const next = new Set(previous);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return [collapsed, toggle] as const;
}

/** The task's own row: an ordinary tab row (same box and hover as every other tab) whose favicon
 * slot holds the task dot and whose title is the conversation's group name. It is not a real tab —
 * no id to activate, close or drag — so clicking it only toggles its member tabs. While the task
 * operates any member tab, the dot breathes and its hover tooltip carries the agent mark, so a
 * collapsed group still says so. The chevron takes the close button's slot and shows on hover, like
 * a tab's close button. */
export function TabTaskRow({ group, memberCount, operating, collapsed, current, variant, language, onToggle }: {
  group: { id: string; name: string };
  memberCount: number;
  operating: boolean;
  collapsed: boolean;
  current?: boolean;
  variant: "strip" | "rail";
  language?: ProductUiLanguage;
  onToggle: (id: string) => void;
}) {
  const action = t(language, `${collapsed ? t(language, "展开", "Expand") : t(language, "折叠", "Collapse")} ${group.name}（${memberCount} 个标签页）`, `${collapsed ? t(language, "展开", "Expand") : t(language, "折叠", "Collapse")} ${group.name} (${memberCount} tabs)`);
  const operatingMark = agentOperatingMark(language);
  return <div
    className={`${variant}-task`}
    data-group-id={group.id}
    role="button"
    tabIndex={0}
    aria-expanded={!collapsed}
    aria-current={current || undefined}
    aria-label={action}
    title={operating ? `${action}${t(language, `，${operatingMark}`, `, ${operatingMark}`)}` : action}
    onClick={() => onToggle(group.id)}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onToggle(group.id);
      }
    }}
  >
    <span className={`dot${operating ? " operating" : ""}`} aria-hidden />
    <span className="name">{group.name}</span>
    <span className="chevron" aria-hidden><TabIcon name={collapsed ? "chevron-right" : "chevron-left"} /></span>
  </div>;
}

/** One tab row: activation (click, Enter/Space, keyboard focus ring), the native context menu,
 * middle-click close, drag start/end and the drop indicator. The parent owns the drag state and
 * passes it back in. `showTitle` is false only in the collapsed rail, which keeps a favicon-only
 * column. */
export function TabItem({ tab, index, itemCount, variant, showTitle, dragId, dropTarget, tabs, onDragStart, onDragEnd }: {
  tab: ProductTab;
  index: number;
  itemCount: number;
  variant: "strip" | "rail";
  showTitle: boolean;
  dragId: string | null;
  dropTarget: number | null;
  tabs: ProductTabs;
  onDragStart: (tab: ProductTab, event: ReactDragEvent<HTMLDivElement>) => void;
  onDragEnd: (tab: ProductTab, event: ReactDragEvent<HTMLDivElement>) => void;
}) {
  const dropStyle = tab.id !== dragId
    ? dropTarget === index ? "drop-before" : dropTarget === itemCount && index === itemCount - 1 ? "drop-after" : ""
    : "";
  const horizontal = variant === "strip";
  const label = tabLabel(tab, tabs.language);
  const showsLabel = !tab.pinned && showTitle;
  const tooltip = tabTooltip(tab, label, tabs.language);
  // A title shows on every hover; the overflow attribute only when the label is clipped. A tab the
  // agent operates must say so on any hover, so it takes the title.
  const titled = !showsLabel || Boolean(tab.taskGroup) || tab.taskOperating === true;
  return <div
    data-tab-id={tab.id}
    className={`${variant}-tab ${tab.active ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${dragId === tab.id ? "dragging" : ""} ${dropStyle}`}
    title={titled ? tooltip : undefined}
    data-tooltip-overflow={showsLabel && !titled ? label : undefined}
    role="tab"
    tabIndex={0}
    aria-selected={tab.active}
    aria-label={`${label}${tab.pinned ? t(tabs.language, "，已固定", ", Pinned") : ""}${tab.muted ? t(tabs.language, "，已静音", ", Muted") : tab.audible ? t(tabs.language, "，正在播放音频", ", Playing audio") : ""}${tab.taskGroup ? t(tabs.language, `，属于${tab.taskGroup.name}`, `, in ${tab.taskGroup.name}`) : ""}`}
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
      } else if ((horizontal ? ["ArrowLeft", "ArrowRight", "Home", "End"] : ["ArrowUp", "ArrowDown", "Home", "End"]).includes(event.key)) {
        event.preventDefault();
        // The task's own row is not a tab, so it stays out of the arrow-key ring; real tabs are
        // siblings of it in the one tablist.
        const list = event.currentTarget.closest('[role="tablist"]') ?? event.currentTarget.parentElement;
        const visible = Array.from(list?.querySelectorAll<HTMLElement>(`.${variant}-tab[data-tab-id]`) ?? []);
        const position = visible.indexOf(event.currentTarget);
        const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : (position + ((horizontal ? event.key === "ArrowRight" : event.key === "ArrowDown") ? 1 : -1) + visible.length) % visible.length;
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
    onDragStart={(event) => onDragStart(tab, event)}
    onDragEnd={(event) => onDragEnd(tab, event)}
  >
    {tab.loading ? (
      <span className="spinner" aria-label={t(tabs.language, "加载中", "Loading")} />
    ) : tab.favicon ? (
      <TabFavicon className="favicon" src={tab.favicon} />
    ) : (
      <span className="favicon fallback" aria-hidden><TabIcon name="page" size={16} /></span>
    )}
    {showsLabel && (
      <>
        <span className="title" data-tooltip-label>{label}</span>
        {tab.audible || tab.muted ? (
          <span className={`audio ${tab.muted ? "muted" : ""}`} aria-hidden>
            <TabIcon name={tab.muted ? "muted" : "audio"} size={16} />
          </span>
        ) : null}
        {/* An empty title prevents the close button from inheriting the tab's tooltip. */}
        <button
          className="close"
          aria-label={t(tabs.language, "关闭标签页", "Close tab")}
          title=""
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
}

/** Return an insertion boundary in canonical tab order; pinned tabs stay outside the drag range.
 * `clientPos` is the strip's clientX or the rail's clientY at the pointer. */
export function tabDropIndex(root: HTMLElement, clientPos: number, items: readonly ProductTab[], variant: "strip" | "rail"): number | null {
  const regular = Array.from(root.querySelectorAll<HTMLElement>(`.${variant}-tab[data-tab-id]:not(.pinned)`));
  if (!regular.length) return null;
  for (const element of regular) {
    const rect = element.getBoundingClientRect();
    const mid = variant === "strip" ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
    if (clientPos < mid) return items.findIndex(({ id }) => id === element.dataset.tabId);
  }
  return items.length;
}
