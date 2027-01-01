import { t } from "./ui-text";
// The 我的项目 manager page (pibrowser://projects): Tabbit 2.2.29.0's project manager — header with
// 创建项目, 全部项目 tab with count, expanding search over project names and folders, sort menu
// (persisted), pinned/unpinned card grid, per-card 打开项目 / 新建本地任务 / 项目操作 (打开文件夹,
// 置顶, 移除项目). It is a workbench page: the sidebar's 项目 entry opens it beside the navigation
// column, which stays open and undimmed, and the page offers the column's toggle when it is closed.
// Capability differences: no 已归档任务 entry (PIB has no task archive), and opening a project
// opens a local task tab instead of Tabbit's project home page. Menus are anchored inside the page
// (panel layers never position against the viewport; tools/panel-layer-gate.test.mjs).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import type { ProjectSummary, ProjectsView } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";
import { conversations } from "./conversations";
import { requestProjectCreation } from "./project-creation";
import type { WorkbenchPageProps } from "./product-plugin-host/ProductUi";
import { saveSort, savedSort, sortOptions, sortProjects, type SortMode } from "./project-manager-sort";
import { RemoveProjectDialog, SortMenu, walkFocus } from "./project-manager-dialogs";
import { ProjectCard } from "./project-manager-card";

interface CardMenuState {
  id: string;
  focusFirst: boolean;
  /** Bottom rows open the menu upward so the page's scroll box never clips it. */
  up: boolean;
}

export function ProjectManagerPage({ navigationOpen, navigationWidth, onOpenNavigation }: WorkbenchPageProps) {
  const [view, setView] = useState<ProjectsView | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sortMode, setSortMode] = useState<SortMode>(savedSort);
  const [sortMenu, setSortMenu] = useState<{ focusFirst: boolean } | null>(null);
  const [cardMenu, setCardMenu] = useState<CardMenuState | null>(null);
  const [removing, setRemoving] = useState<ProjectSummary | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const mounted = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const sortButtonRef = useRef<HTMLButtonElement>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const cardMenuRef = useRef<HTMLDivElement>(null);
  const removeDialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const offChanged = window.piBrowser.projects.onChanged((next) => {
      if (cancelled || !mounted.current) return;
      setView(next);
      setStatus("ready");
      setError("");
    });
    const offReload = window.piBrowser.projects.onReload(() => {
      if (!cancelled) setReloadSeq((seq) => seq + 1);
    });
    void window.piBrowser.projects.list().then((next) => {
      if (cancelled || !mounted.current) return;
      setView(next);
      setStatus("ready");
      setError("");
    }, () => {
      if (cancelled || !mounted.current) return;
      setStatus("error");
      setError(t("项目列表读取失败，请重试。", "The project list could not be read. Try again."));
    });
    return () => {
      cancelled = true;
      offChanged();
      offReload();
    };
  }, [reloadSeq]);

  const options = useMemo(() => sortOptions(), []);
  const currentSort = options.find((option) => option.mode === sortMode) ?? options[0]!;

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const base = view?.projects ?? [];
    return needle ? base.filter((project) => `${project.name} ${project.path}`.toLocaleLowerCase().includes(needle)) : base;
  }, [view, query]);
  const sorted = useMemo(() => sortProjects(visible, sortMode), [visible, sortMode]);
  const pinned = useMemo(() => sorted.filter((project) => project.pinned), [sorted]);
  const unpinned = useMemo(() => sorted.filter((project) => !project.pinned), [sorted]);

  // Focus after a menu mounts: pointer opens keep the container focused (hover picks the row),
  // keyboard opens go to the first item so Enter/arrows continue immediately.
  useLayoutEffect(() => {
    if (!cardMenu) return;
    const menu = cardMenuRef.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLElement>('[role="menuitem"]');
    (cardMenu.focusFirst && first ? first : menu).focus({ preventScroll: true });
  }, [cardMenu]);

  useLayoutEffect(() => {
    if (!sortMenu) return;
    const menu = sortMenuRef.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLElement>('[role="menuitemradio"]');
    (sortMenu.focusFirst && first ? first : menu).focus({ preventScroll: true });
  }, [sortMenu]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus({ preventScroll: true });
  }, [searchOpen]);

  // The removal confirmation opens on its safe option.
  useEffect(() => {
    if (removing) removeDialogRef.current?.querySelector<HTMLElement>(".project-modal-cancel")?.focus({ preventScroll: true });
  }, [removing]);

  // Dismiss the anchored menus on outside presses and when the page scrolls under them.
  useEffect(() => {
    if (!cardMenu && !sortMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (cardMenuRef.current?.contains(target) || sortMenuRef.current?.contains(target)) return;
      if (target.closest("[data-project-menu-for], .project-sort-trigger")) return;
      setCardMenu(null);
      setSortMenu(null);
    };
    const close = () => { setCardMenu(null); setSortMenu(null); };
    const scroll = scrollRef.current;
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", close);
    scroll?.addEventListener("scroll", close, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", close);
      scroll?.removeEventListener("scroll", close);
    };
  }, [cardMenu, sortMenu]);

  const focusMenuTrigger = (id: string) => {
    requestAnimationFrame(() => {
      if (!mounted.current || cardMenuRef.current || sortMenuRef.current || removeDialogRef.current) return;
      document.querySelector<HTMLElement>(`[data-project-menu-for="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    });
  };

  const closeSearch = useCallback((restoreFocus: boolean) => {
    setSearchOpen(false);
    setQuery("");
    if (restoreFocus) requestAnimationFrame(() => searchButtonRef.current?.focus({ preventScroll: true }));
  }, []);

  const startCreate = () => {
    if (busy) return;
    setBusy("__create__");
    setActionError("");
    void requestProjectCreation().then((next) => {
      if (next && mounted.current) {
        setView(next);
        setStatus("ready");
      }
    }, () => {
      if (mounted.current) setActionError(t("无法创建项目，请重试。", "The project could not be created. Try again."));
    }).finally(() => {
      if (mounted.current) setBusy(null);
    });
  };

  // 打开项目 / 在项目中新建本地任务: binds the new tab's draft to the project in local mode. The
  // mode is the draft's sticky mode (prepareTab), so other tabs and the window's default mode stay
  // as the user left them; only the project default follows the selection, like picking it.
  const openProject = async (project: ProjectSummary) => {
    if (busy) return;
    setBusy(project.id);
    setActionError("");
    try {
      await window.piBrowser.projects.select(project.id);
      conversations.setDefaultProject({ id: project.id, name: project.name, path: project.path });
      const tab = await window.piBrowser.tabs.create();
      conversations.prepareTab(tab.id, { id: project.id, name: project.name, path: project.path }, "local");
    } catch {
      if (mounted.current) setActionError(t("无法打开该项目，请重试。", "The project could not be opened. Try again."));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const revealFolder = (project: ProjectSummary) => {
    setActionError("");
    void window.piBrowser.agent.reveal(project.path).catch(() => {
      if (mounted.current) setActionError(t("无法打开项目文件夹，请重试。", "The project folder could not be shown. Try again."));
    });
  };

  const togglePinned = async (project: ProjectSummary) => {
    if (busy) return;
    setActionError("");
    try {
      const next = await window.piBrowser.projects.setPinned(project.id, !project.pinned);
      if (mounted.current) { setView(next); setStatus("ready"); }
    } catch {
      if (mounted.current) setActionError(t("无法更新项目置顶状态，请重试。", "The project pin could not be updated. Try again."));
    }
  };

  const closeCardMenu = (restoreFocus: boolean) => {
    const id = cardMenu?.id;
    setCardMenu(null);
    if (restoreFocus && id) focusMenuTrigger(id);
  };

  /** The downward menu reaches 124px below the card bottom; a card near the scroll box bottom opens
   * the menu upward instead (its flipped top sits 158px above the card bottom, inside the card). */
  const cardMenuOpensUp = (anchor: Element | null): boolean => {
    const card = anchor?.closest<HTMLElement>("[data-project-card]");
    const scrollerRect = scrollRef.current?.getBoundingClientRect();
    const cardRect = card?.getBoundingClientRect();
    if (!cardRect || !scrollerRect) return false;
    return scrollerRect.bottom - cardRect.bottom < 160;
  };

  const openCardMenu = (project: ProjectSummary, event: ReactMouseEvent<HTMLButtonElement>) => {
    if (cardMenu?.id === project.id) {
      setCardMenu(null);
      return;
    }
    setSortMenu(null);
    setCardMenu({ id: project.id, focusFirst: event.detail === 0, up: cardMenuOpensUp(event.currentTarget) });
  };

  const onCardMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      closeCardMenu(true);
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      walkFocus(cardMenuRef.current, '[role="menuitem"]', event.key);
    }
  };

  const openSortMenu = (focusFirst: boolean) => {
    setCardMenu(null);
    setSortMenu({ focusFirst });
  };

  const closeSortMenu = (restoreFocus: boolean) => {
    setSortMenu(null);
    if (restoreFocus) requestAnimationFrame(() => sortButtonRef.current?.focus({ preventScroll: true }));
  };

  const onSortMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      closeSortMenu(true);
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      walkFocus(sortMenuRef.current, '[role="menuitemradio"]', event.key);
    }
  };

  const cancelRemove = () => {
    const id = removing?.id;
    setRemoving(null);
    setActionError("");
    if (id) focusMenuTrigger(id);
  };

  const confirmRemove = async () => {
    const target = removing;
    if (!target || removeBusy) return;
    setRemoveBusy(true);
    setActionError("");
    try {
      const next = await window.piBrowser.projects.remove(target.id);
      if (!mounted.current) return;
      setView(next);
      setRemoving(null);
      requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
    } catch {
      if (mounted.current) setActionError(t("无法移除项目，请重试。", "The project could not be removed. Try again."));
    } finally {
      if (mounted.current) setRemoveBusy(false);
    }
  };

  const card = (project: ProjectSummary) => (
    <ProjectCard
      key={project.id}
      project={project}
      busy={busy === project.id}
      menuOpen={cardMenu?.id === project.id}
      menuUp={cardMenu?.up === true}
      menuRef={cardMenuRef}
      onOpen={() => void openProject(project)}
      onToggleMenu={(event) => openCardMenu(project, event)}
      onOpenMenuFromKey={(anchor) => { setSortMenu(null); setCardMenu({ id: project.id, focusFirst: true, up: cardMenuOpensUp(anchor) }); }}
      onMenuKeyDown={onCardMenuKeyDown}
      onReveal={() => { closeCardMenu(true); revealFolder(project); }}
      onTogglePinned={() => { closeCardMenu(true); void togglePinned(project); }}
      onRemove={() => { closeCardMenu(false); setActionError(""); setRemoving(project); }}
    />
  );

  const statusText = busy === "__create__"
    ? t("正在创建项目…", "Creating a project…")
    : removeBusy
      ? t("正在移除项目…", "Removing the project…")
      : busy
        ? t("正在打开项目…", "Opening the project…")
        : status === "loading"
          ? t("正在读取项目…", "Reading projects…")
          : error || actionError || t(`${view?.projects.length ?? 0} 个项目`, `${view?.projects.length ?? 0} projects`);


  return (
    <main className="project-manager-page" role="main">
      <div className="project-manager-scroll" ref={scrollRef} style={navigationOpen ? { marginLeft: `min(${navigationWidth}px, 45%)` } : undefined}>
        <p className="project-manager-live" role="status" aria-atomic="true">{statusText}</p>
        <div className="project-manager-content">
          {!navigationOpen && onOpenNavigation ? <button type="button" className="project-icon-button sidebar-toggle" aria-label={t("展开侧边栏", "Expand sidebar")}
            title={t("展开侧边栏", "Expand sidebar")} aria-expanded={false} onClick={(event) => onOpenNavigation(event.currentTarget)}><PanelIcon name="panelLeft" /></button> : null}
          <header className="project-manager-head">
            <h1 ref={headingRef} tabIndex={-1}>{t("我的项目", "My projects")}</h1>
            <button
              type="button"
              className="project-manager-create"
              aria-label={t("通过本地文件夹创建项目", "Create a project from a local folder")}
              disabled={busy !== null}
              onClick={startCreate}
            >
              <PanelIcon name="plus" />
              <span>{t("创建项目", "Create project")}</span>
            </button>
          </header>
          <div className="project-manager-toolbar">
            <div className="project-tabs" role="tablist" aria-label={t("我的项目分类", "My project categories")}>
              <button type="button" role="tab" aria-selected="true" className="project-tab">
                <PanelIcon name="folder" />
                <span>{t("全部项目", "All projects")}</span>
                <span className="project-tab-count">{view?.projects.length ?? 0}</span>
              </button>
            </div>
            <div className="project-toolbar-actions">
              {searchOpen ? (
                <div className="search-pill project-search" role="search">
                  <PanelIcon name="search" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    placeholder={t("搜索项目或文件夹", "Search projects or folders")}
                    aria-label={t("搜索我的项目内容", "Search my projects")}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        closeSearch(true);
                      }
                    }}
                  />
                </div>
              ) : (
                <button
                  ref={searchButtonRef}
                  type="button"
                  className="project-icon-button"
                  aria-label={t("搜索我的项目", "Search my projects")}
                  aria-expanded="false"
                  onClick={() => { setCardMenu(null); setSortMenu(null); setSearchOpen(true); }}
                >
                  <PanelIcon name="search" />
                </button>
              )}
              <button
                ref={sortButtonRef}
                type="button"
                className="project-icon-button project-sort-trigger"
                aria-label={t("项目排序方式", "Project sort order")}
                title={t(`项目排序方式：${currentSort.label}`, `Sort projects: ${currentSort.label}`)}
                aria-haspopup="menu"
                aria-expanded={sortMenu !== null}
                aria-pressed="false"
                onClick={(event) => {
                  if (sortMenu) closeSortMenu(false);
                  else openSortMenu(event.detail === 0);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                  event.preventDefault();
                  openSortMenu(true);
                }}
              >
                <PanelIcon name="sort" />
              </button>
              {sortMenu ? (
                <SortMenu
                  options={options}
                  mode={sortMode}
                  menuRef={sortMenuRef}
                  onSelect={(mode) => { setSortMode(mode); saveSort(mode); closeSortMenu(true); }}
                  onKeyDown={onSortMenuKeyDown}
                />
              ) : null}
            </div>
          </div>
          {status === "loading" && view === null ? <div className="project-manager-state">{t("正在读取项目…", "Reading projects…")}</div> : null}
          {status === "error" && view === null ? (
            <div className="project-manager-state">
              <p>{error || t("项目列表读取失败。", "The project list could not be read.")}</p>
              <button type="button" className="project-state-button" onClick={() => { setError(""); setStatus("loading"); setReloadSeq((seq) => seq + 1); }}>{t("重试", "Try again")}</button>
            </div>
          ) : null}
          {view !== null && status !== "error" ? (
            <div className="project-manager-sections">
              {pinned.length ? (
                <>
                  <h2 className="project-section-title">{t("置顶项目", "Pinned projects")}</h2>
                  <ul className="project-card-grid">{pinned.map(card)}</ul>
                </>
              ) : null}
              <section aria-label={t("未置顶项目", "Other projects")}>
                {unpinned.length ? <ul className="project-card-grid">{unpinned.map(card)}</ul> : null}
                {!pinned.length && !unpinned.length ? (
                  <div className="project-manager-state">
                    {query.trim() ? t("没有匹配的项目", "No matching projects") : t("还没有项目。创建项目后，它会出现在这里。", "No projects yet. Create a project and it will appear here.")}
                  </div>
                ) : null}
              </section>
            </div>
          ) : null}
          {actionError && !removing ? <p className="project-manager-alert" role="alert">{actionError}</p> : null}
        </div>
      </div>
      {removing ? (
        <RemoveProjectDialog
          project={removing}
          error={actionError}
          busy={removeBusy}
          dialogRef={removeDialogRef}
          onCancel={cancelRemove}
          onConfirm={() => void confirmRemove()}
        />
      ) : null}
    </main>
  );
}
