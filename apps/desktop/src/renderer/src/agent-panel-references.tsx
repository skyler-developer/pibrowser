// The `@` reference picker: which tabs and local paths a prompt can reference, and the panel that
// lists them. The hook owns the data and the keyboard model; the panel positions itself against the
// composer card and closes on anything outside itself. AgentPanel keeps the toolbar trigger and
// decides whether a prompt may carry references at all.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type SetStateAction } from "react";
import { TabFavicon } from "@pibrowser/plugin-sdk";
import { MAX_PROMPT_REFERENCES, type AgentMode, type TabSummary } from "../../shared/ipc";
import { t } from "./ui-text";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import type { ComposerHandle, ComposerReference } from "./Composer";

/** Which trigger opened the picker: the toolbar button, or an `@` typed into the editor. */
export type ReferencePickerSource = "toolbar" | "mention";

interface LocalReferenceAction { kind: "file" | "folder"; icon: PanelIconName; label: string }

export interface ReferencePickerPanelProps {
  id: string;
  source: ReferencePickerSource;
  /** The toolbar button the picker hangs off; a pointer inside it does not close the panel. */
  triggerRef: RefObject<HTMLButtonElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
  scope: "all" | "tabs";
  onScopeChange: (scope: "all" | "tabs") => void;
  localActions: readonly LocalReferenceAction[];
  activeIndex: number;
  onActiveIndex: (index: number) => void;
  showAllTabs: boolean;
  tabs: readonly TabSummary[];
  rowCount: number;
  onPickLocal: (kind: "file" | "folder") => void;
  onPickTabs: (tabs: TabSummary[]) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onDismiss: () => void;
}

export interface ReferencePicker {
  /** Which trigger opened the picker, or null while it is closed. */
  tabPicker: ReferencePickerSource | null;
  setTabPicker: Dispatch<SetStateAction<ReferencePickerSource | null>>;
  /** A local file or folder picker is open; the panel is busy until it answers. */
  pickingPaths: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  referenceLabel: string;
  panel: ReferencePickerPanelProps;
  openTabPicker: (source: ReferencePickerSource) => void;
  closeTabPicker: () => void;
  referenceCount: (editor: ComposerHandle) => number;
  addReferences: (items: ComposerReference[], preserveSelectionText?: boolean) => void;
}

export function useReferencePicker({ busy, inert, promptModeNow, activeId, mounted, shownId, composerRef, setActionError }: {
  /** The panel's own reasons to refuse input, without the local path picker this hook owns. */
  busy: boolean;
  inert: boolean;
  promptModeNow: AgentMode;
  activeId: string;
  mounted: RefObject<boolean>;
  shownId: RefObject<string>;
  composerRef: RefObject<ComposerHandle | null>;
  setActionError: (message: string) => void;
}): ReferencePicker {
  const [tabPicker, setTabPicker] = useState<ReferencePickerSource | null>(null);
  const [referenceTabs, setReferenceTabs] = useState<TabSummary[]>([]);
  const [referenceScope, setReferenceScope] = useState<"all" | "tabs">("all");
  const [referenceQuery, setReferenceQuery] = useState("");
  const [referenceIndex, setReferenceIndex] = useState(0);
  const [pickingPaths, setPickingPaths] = useState(false);
  const pendingPathPicker = useRef(false);
  const tabPickerId = useId();
  const referenceSearchRef = useRef<HTMLInputElement>(null);
  const referenceTriggerRef = useRef<HTMLButtonElement>(null);
  // The local picker can outlive the render that opened it, so it reads `inert` through a ref.
  const inertRef = useRef(inert);
  useLayoutEffect(() => { inertRef.current = inert; }, [inert]);

  // An inert panel cannot be clicked: the picker goes with it instead of staying on top of the
  // overlay that made the panel inert.
  const [seenInert, setSeenInert] = useState(inert);
  if (seenInert !== inert) {
    setSeenInert(inert);
    if (inert) setTabPicker(null);
  }

  useEffect(() => {
    if (!tabPicker) return;
    let current = true;
    const updateTabs = (tabs: TabSummary[]) => {
      if (current) setReferenceTabs(tabs.filter((tab) => /^https?:/.test(tab.url)));
    };
    void window.piBrowser.tabs.list().then(updateTabs).catch(() => updateTabs([]));
    const unsubscribe = window.piBrowser.tabs.onChanged(updateTabs);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [tabPicker]);

  const dismissPicker = useCallback(() => setTabPicker(null), []);

  const openTabPicker = (source: ReferencePickerSource) => {
    if (busy) return;
    composerRef.current?.rememberReferenceCaret();
    setReferenceQuery("");
    setReferenceScope("all");
    setReferenceIndex(0);
    setTabPicker(source);
  };

  const closeTabPicker = () => {
    setTabPicker(null);
    if (tabPicker === "toolbar") {
      referenceTriggerRef.current?.focus({ preventScroll: true });
    } else {
      composerRef.current?.restoreReferenceCaret(`@${referenceQuery}`);
    }
  };

  const selectReferenceScope = (scope: "all" | "tabs") => {
    setReferenceScope(scope);
    setReferenceIndex(0);
  };

  const referenceCount = (editor: ComposerHandle) => editor.snapshot().filter((segment) => segment.type === "reference"
    || (segment.type === "quote" && segment.quote.tabId && segment.quote.url)).length;

  const addReferences = (items: ComposerReference[], preserveSelectionText = false) => {
    const editor = composerRef.current;
    if (!editor || !items.length) return;
    const count = referenceCount(editor);
    const room = Math.max(0, MAX_PROMPT_REFERENCES - count);
    if (items.length > room) setActionError(t(`一次最多添加 ${MAX_PROMPT_REFERENCES} 条引用。`, `Add up to ${MAX_PROMPT_REFERENCES} references per message.`));
    else setActionError("");
    if (room) editor.insertReferences(items.slice(0, room), { preserveSelectionText });
    else editor.restoreReferenceCaret();
  };

  const pickLocalPaths = async (kind: "file" | "folder") => {
    if (busy || pendingPathPicker.current || promptModeNow !== "local") return;
    const conversationId = activeId;
    const editor = composerRef.current;
    const isCurrent = () => mounted.current && shownId.current === conversationId && !inertRef.current && composerRef.current === editor;
    pendingPathPicker.current = true;
    setPickingPaths(true);
    setTabPicker(null);
    try {
      const paths = await window.piBrowser.shell.pickReferencePaths(kind);
      if (!isCurrent()) return;
      if (!paths.length) editor?.restoreReferenceCaret();
      else addReferences(paths.map((path) => ({ type: kind, path, title: path.split(navigator.platform.startsWith("Win") ? /[\\/]/ : "/").filter(Boolean).at(-1) ?? path })));
    } catch {
      if (isCurrent()) {
        setActionError(t("无法打开本地选择器，请重试。", "Couldn't open the local picker. Try again."));
        editor?.restoreReferenceCaret();
      }
    } finally {
      pendingPathPicker.current = false;
      if (mounted.current) setPickingPaths(false);
    }
  };

  const referenceNeedle = referenceQuery.trim().toLowerCase();
  const matchingTabs = referenceTabs.filter((tab) => `${tab.title} ${tab.url}`.toLowerCase().includes(referenceNeedle));
  const showAllTabs = !referenceNeedle && matchingTabs.length > 1;
  const pickTabs = (tabs: TabSummary[]) => {
    setTabPicker(null);
    addReferences(tabs.map((tab) => ({ type: "webpage", tabId: tab.id, title: (tab.title || tab.url).slice(0, 300), url: tab.url })));
  };
  const localReferenceActions = ([
    { kind: "file", icon: "upload", label: t("上传本地文件", "Upload local files") },
    { kind: "folder", icon: "folder", label: t("选择本地文件夹", "Select a local folder") },
  ] as const).filter(({ label }) => referenceScope === "all" && promptModeNow === "local" && label.toLowerCase().includes(referenceNeedle));
  const rowCount = localReferenceActions.length + Number(showAllTabs) + matchingTabs.length;
  const activeReferenceIndex = Math.min(referenceIndex, rowCount - 1);
  const referenceLabel = tabPicker ? t("关闭引用面板", "Close reference picker") : t("添加引用内容", "Add a reference");

  const tabPickerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeTabPicker();
      return;
    }
    if (event.key === "Enter" && event.target === referenceSearchRef.current) {
      event.preventDefault();
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-reference-option="${activeReferenceIndex}"]`)?.click();
      return;
    }
    if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || !rowCount) return;
    event.preventDefault();
    const next = (activeReferenceIndex + (event.key === "ArrowDown" ? 1 : -1) + rowCount) % rowCount;
    setReferenceIndex(next);
    const row = event.currentTarget.querySelector<HTMLButtonElement>(`[data-reference-option="${next}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  };

  return {
    tabPicker, setTabPicker, pickingPaths,
    triggerRef: referenceTriggerRef,
    referenceLabel,
    panel: {
      id: tabPickerId,
      source: tabPicker ?? "toolbar",
      triggerRef: referenceTriggerRef,
      searchRef: referenceSearchRef,
      query: referenceQuery,
      onQueryChange: (query) => { setReferenceQuery(query); setReferenceIndex(0); },
      scope: referenceScope,
      onScopeChange: selectReferenceScope,
      localActions: localReferenceActions,
      activeIndex: activeReferenceIndex,
      onActiveIndex: setReferenceIndex,
      showAllTabs,
      tabs: matchingTabs,
      rowCount,
      onPickLocal: (kind) => { void pickLocalPaths(kind); },
      onPickTabs: pickTabs,
      onKeyDown: tabPickerKeyDown,
      onDismiss: dismissPicker,
    },
    openTabPicker, closeTabPicker, referenceCount, addReferences,
  };
}

/** The picker panel: positions itself against the composer card, closes on anything outside itself
 * and its trigger, and lists what the hook resolved. */
export function ReferencePickerPanel({ id, source, triggerRef, searchRef, query, onQueryChange, scope, onScopeChange, localActions, activeIndex, onActiveIndex, showAllTabs, tabs, rowCount, onPickLocal, onPickTabs, onKeyDown, onDismiss }: ReferencePickerPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(false);
  const [maxHeight, setMaxHeight] = useState(280);

  // The `@` picker hangs off the input card and stays inside the clipped surface (B-043): measure
  // the room above and below the card, flip when the lower side holds more, and cap the height so
  // every row stays reachable by scrolling.
  useLayoutEffect(() => {
    const place = () => {
      const picker = panelRef.current;
      const card = picker?.parentElement;
      if (!picker || !card) return;
      const bounds = (picker.closest(".sidebar") ?? picker.closest(".agent-panel"))?.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      const top = bounds ? bounds.top : 0;
      const bottom = bounds ? bounds.bottom : window.innerHeight;
      const above = rect.top - top - 14;
      const under = bottom - rect.bottom - 14;
      const preferBelow = under >= 180 || under > above;
      setBelow(preferBelow);
      setMaxHeight(Math.max(0, Math.min(360, preferBelow ? under : above)));
    };
    place();
    const card = panelRef.current?.parentElement;
    const surface = card?.closest(".sidebar");
    const resize = new ResizeObserver(place);
    if (card) resize.observe(card);
    if (surface) resize.observe(surface);
    window.addEventListener("resize", place);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [source]);

  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, [searchRef, source]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (panelRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      onDismiss();
    };
    const blur = () => onDismiss();
    const focusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && panelRef.current?.contains(next)) return;
      onDismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    panelRef.current?.addEventListener("focusout", focusOut);
    window.addEventListener("blur", blur);
    const picker = panelRef.current;
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      picker?.removeEventListener("focusout", focusOut);
      window.removeEventListener("blur", blur);
    };
  }, [onDismiss, triggerRef]);

  return (
    <div className={`tab-picker${below ? " below" : ""}`} id={id} role="dialog" aria-label={t("添加引用内容", "Add a reference")} ref={panelRef} style={{ maxHeight }} onKeyDown={onKeyDown}>
      <label className="search-pill tab-picker-search">
        <PanelIcon name="search" />
        <input ref={searchRef} value={query} placeholder={t("搜索引用内容…", "Search references…")} aria-label={t("搜索引用内容", "Search references")} onChange={(event) => onQueryChange(event.target.value)} />
      </label>
      <div className="tab-picker-scopes" role="tablist" aria-label={t("引用范围", "Reference categories")} onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? "all" : event.key === "End" ? "tabs" : scope === "all" ? "tabs" : "all";
        onScopeChange(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`[data-scope="${next}"]`)?.focus();
      }}>
        {(["all", "tabs"] as const).map((candidate) => (
          <button key={candidate} type="button" role="tab" id={`${id}-${candidate}`} aria-controls={`${id}-content`} aria-selected={scope === candidate} tabIndex={scope === candidate ? 0 : -1} data-scope={candidate} onClick={() => onScopeChange(candidate)}>
            {candidate === "all" ? t("所有", "All") : t("标签页", "Tabs")}
          </button>
        ))}
      </div>
      <div className="tab-picker-results" id={`${id}-content`} role="tabpanel" aria-labelledby={`${id}-${scope}`}>
        {localActions.length ? <div className="tab-picker-heading">{t("添加", "Add")}</div> : null}
        {localActions.map(({ kind, icon, label }, index) => (
          <button key={kind} type="button" data-reference-option={index} data-active={index === activeIndex} onPointerMove={() => onActiveIndex(index)} onClick={() => onPickLocal(kind)}>
            <PanelIcon name={icon} /><span className="tab-picker-title">{label}</span>
          </button>
        ))}
        {scope === "all" && tabs.length ? <div className="tab-picker-heading">{t("标签页", "Tabs")}</div> : null}
        {showAllTabs ? (
          <button type="button" data-reference-option={localActions.length} data-active={localActions.length === activeIndex} onPointerMove={() => onActiveIndex(localActions.length)} onClick={() => onPickTabs([...tabs])}>
            <PanelIcon name="windows" /><span className="tab-picker-title">{t(`所有已打开标签页 (${tabs.length})`, `All open tabs (${tabs.length})`)}</span>
          </button>
        ) : null}
        {tabs.map((tab, offset) => {
          const index = localActions.length + Number(showAllTabs) + offset;
          return (
            <button key={tab.id} type="button" data-reference-option={index} data-active={index === activeIndex} title={tab.url} onPointerMove={() => onActiveIndex(index)} onClick={() => onPickTabs([tab])}>
              {tab.favicon ? <TabFavicon src={tab.favicon} fallback={<PanelIcon name="globe" />} /> : <PanelIcon name="globe" />}
              <span className="tab-picker-title">{tab.title || tab.url}</span>
              <span className="tab-picker-kind">{t("– 标签页", "– Tab")}</span>
            </button>
          );
        })}
        {!rowCount ? <div className="tab-picker-empty">{query.trim() ? t("找不到匹配的引用", "No matching references") : t("暂无可引用的标签页", "No tabs to reference")}</div> : null}
      </div>
    </div>
  );
}
