import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ScheduledRun, ScheduledTask, ScheduledTasksApi } from "../../shared/scheduled-tasks";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import { frequencyLabel, ScheduleDialog, ScheduledTaskForm } from "./ScheduledTaskForm";
import { t } from "./ui-text";
import type { WorkbenchPageProps } from "./product-plugin-host/ProductUi";

const filters = [
  { id: "all", label: t("全部", "All") },
  { id: "active", label: t("生效中", "Active") },
  { id: "paused", label: t("已暂停", "Paused") },
] as const;
const sorts = [
  { id: "default", label: t("默认顺序", "Default order") },
  { id: "recent", label: t("最近创建", "Newest first") },
  { id: "oldest", label: t("最早创建", "Oldest first") },
  { id: "name", label: t("按名称", "By name") },
] as const;
const outcomes: Record<ScheduledRun["outcome"], string> = {
  running: t("运行中", "Running"),
  interrupted: t("已中断，结果待核对", "Interrupted · Review outcome"),
  done: t("已完成", "Completed"),
  "done-warnings": t("已完成，有警告", "Completed with warnings"),
  "needs-handoff": t("待接管", "Needs attention"),
  "needs-review": t("结果待核对", "Needs review"),
  cancelled: t("已停止", "Stopped"),
  failed: t("执行失败", "Failed"),
};
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
type Sort = typeof sorts[number]["id"];
type Filter = typeof filters[number]["id"];
type MenuEntry = { id: string; label: string; icon?: PanelIconName | "stop"; disabled?: boolean; selected?: boolean; danger?: boolean; action(trigger: HTMLButtonElement): void };
type Dialog = { kind: "edit"; task?: ScheduledTask } | { kind: "remove" | "runs"; id: string };

function running(task: ScheduledTask): boolean {
  return task.runs[0]?.outcome === "running";
}

function statusLabel(task: ScheduledTask): string {
  if (running(task)) return outcomes.running;
  if (task.queued) return t("等待执行", "Queued");
  if (task.status === "ended") return t("已结束", "Ended");
  return filters.find(({ id }) => id === task.status)!.label;
}

function ScheduleMenu({ label, heading, icon, items }: { label: string; heading?: string; icon: PanelIconName; items: MenuEntry[] }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return;
    const bounds = button.current.closest(".schedule-page-scroll")?.getBoundingClientRect();
    const rect = button.current.getBoundingClientRect();
    if (bounds) setUp(bounds.bottom - rect.bottom < menu.current.offsetHeight && rect.top - bounds.top > bounds.bottom - rect.bottom);
    menu.current.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !button.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
    };
  }, [open]);
  const onKeys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Tab" || event.key === "Escape") {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      setOpen(false);
      button.current?.focus({ preventScroll: true });
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const index = choices.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
    choices[next]?.focus({ preventScroll: true });
  };
  return (
    <div className="schedule-menu-anchor">
      <button ref={button} type="button" className="project-icon-button" aria-label={label} title={label} aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !event.nativeEvent.isComposing) { event.preventDefault(); setOpen(true); }
        }}><PanelIcon name={icon} /></button>
      {open ? <div className={"project-menu schedule-menu" + (up ? " up" : "")} ref={menu} id={id} role="menu" aria-label={label} onKeyDown={onKeys}>
        {heading ? <span className="project-menu-label">{heading}</span> : null}
        {items.map((item) => <button type="button" key={item.id} className={"project-menu-item" + (item.danger ? " danger" : "")}
          role={item.selected === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.selected} tabIndex={-1} disabled={item.disabled}
          onClick={() => {
            setOpen(false);
            if (!button.current) return;
            button.current.focus({ preventScroll: true });
            item.action(button.current);
          }}>
          {item.icon ? <PanelIcon name={item.icon} /> : null}<span>{item.label}</span>{item.selected ? <PanelIcon name="check" /> : null}
        </button>)}
      </div> : null}
    </div>
  );
}

function ScheduleTaskRow({ api, task, busy, anyRunning, onDialog, onAction }: {
  api: ScheduledTasksApi;
  task: ScheduledTask;
  busy: boolean;
  anyRunning: boolean;
  onDialog(dialog: Dialog, trigger: HTMLButtonElement): void;
  onAction(action: () => Promise<void>, message: string): Promise<boolean>;
}) {
  const activeRun = running(task);
  const timing = frequencyLabel(task.frequency) + " · " + task.windows.map(({ start, end }) => start + "–" + end).join(t("、", ", "));
  const items: MenuEntry[] = [
    { id: "runs", label: t("运行记录", "Run history"), icon: "history", action: (trigger) => onDialog({ kind: "runs", id: task.id }, trigger) },
    { id: "edit", label: t("编辑", "Edit"), icon: "edit", disabled: activeRun, action: (trigger) => onDialog({ kind: "edit", task }, trigger) },
  ];
  if (activeRun) items.push({ id: "stop", label: t("停止执行", "Stop run"), icon: "stop", disabled: busy,
    action: () => void onAction(() => api.stop(task.id), t("无法停止任务，请重试。", "The task could not be stopped. Try again.")) });
  else items.push({ id: "run", label: t("立即执行", "Run now"), disabled: busy || anyRunning,
    action: () => void onAction(() => api.runNow(task.id), t("无法启动任务，请稍后重试。", "The task could not be started. Try again shortly.")) });
  if (task.status !== "ended") items.push({ id: "pause", label: task.status === "paused" ? t("恢复", "Resume") : t("暂停", "Pause"), disabled: busy,
    action: () => void onAction(() => api.setPaused(task.id, task.status !== "paused"), t("无法更新任务状态，请重试。", "The task status could not be updated. Try again.")) });
  items.push({ id: "delete", label: t("删除", "Delete"), icon: "trash", disabled: activeRun, danger: true, action: (trigger) => onDialog({ kind: "remove", id: task.id }, trigger) });
  return (
    <li className="schedule-task-row">
      <div className="schedule-task-main"><span className="schedule-task-icon"><PanelIcon name="clock" /></span><div>
        <h2 title={task.name} dir="auto">{task.name}</h2>
        <p title={task.prompt} dir="auto">{task.prompt}</p>
      </div></div>
      <div className="schedule-task-timing">
        <span title={timing}>{timing}</span>
        {task.nextAt === null || task.queued ? null : <span>{t("下次执行", "Next run")} {dateTime.format(task.nextAt)}</span>}
      </div>
      <div className="schedule-task-actions">
        <span className="schedule-task-status" data-active={task.status === "active" || activeRun}>{statusLabel(task)}</span>
        <ScheduleMenu label={t("任务操作：" + task.name, "Task actions: " + task.name)} icon="more" items={items} />
      </div>
    </li>
  );
}

export function ScheduledTasksPage({ api, visible, temporary, navigationOpen, navigationWidth, onOpenNavigation, onOpenConversation }: WorkbenchPageProps & { api: ScheduledTasksApi }) {
  const panelId = useId();
  const [tasks, setTasks] = useState<ScheduledTask[] | null>(null);
  const [readError, setReadError] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("default");
  const [view, setView] = useState<"list" | "cards">("list");
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const create = useRef<HTMLButtonElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (temporary) return;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      void api.list().then((items) => {
        if (id !== request) return;
        setTasks(items);
        setReadError(false);
      }, () => { if (id === request) setReadError(true); });
    };
    const off = api.onChanged(refresh);
    refresh();
    return () => { request++; off(); };
  }, [api, reload, temporary]);

  useEffect(() => {
    if (search && visible && !dialog) searchInput.current?.focus({ preventScroll: true });
  }, [search, visible, dialog]);

  function openDialog(next: Dialog, trigger: HTMLButtonElement) {
    setError("");
    returnFocus.current = trigger;
    setDialog(next);
  }
  const closeDialog = () => {
    setError("");
    setDialog(null);
    requestAnimationFrame(() => {
      const target = returnFocus.current;
      (target?.isConnected ? target : create.current)?.focus({ preventScroll: true });
    });
  };
  async function perform(action: () => Promise<void>, message: string) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    try { await action(); return true; }
    catch { setError(message); return false; }
    finally { lock.current = false; setBusy(false); }
  }

  const lowerQuery = query.trim().toLocaleLowerCase();
  const rows = (tasks ?? []).filter((item) => (filter === "all" || item.status === filter)
    && (!lowerQuery || item.name.toLocaleLowerCase().includes(lowerQuery) || item.prompt.toLocaleLowerCase().includes(lowerQuery)));
  if (sort === "recent" || sort === "oldest") rows.sort((a, b) => sort === "recent" ? b.createdAt - a.createdAt : a.createdAt - b.createdAt);
  if (sort === "name") rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  const anyRunning = tasks?.some(running) ?? false;
  const dialogTask = dialog && "id" in dialog ? tasks?.find(({ id }) => id === dialog.id) : undefined;
  const canCreate = tasks !== null && !readError;

  return (
    <main className="project-manager-page schedule-page" hidden={!visible} aria-labelledby={panelId + "-title"}>
      <div className="project-manager-scroll schedule-page-scroll" inert={Boolean(dialog) || navigationOpen}
        style={navigationOpen ? { marginLeft: "min(" + navigationWidth + "px, 45%)" } : undefined}>
        <div className="project-manager-content schedule-content">
          {!navigationOpen ? <button type="button" className="project-icon-button sidebar-toggle" aria-label={t("展开侧边栏", "Expand sidebar")}
            title={t("展开侧边栏", "Expand sidebar")} aria-expanded={false} onClick={(event) => onOpenNavigation(event.currentTarget)}><PanelIcon name="panelLeft" /></button> : null}
          <header className="project-manager-head">
            <h1 id={panelId + "-title"}>{t("定时任务", "Scheduled tasks")}</h1>
            {!temporary ? <button type="button" ref={create} className="project-manager-create" disabled={!canCreate} onClick={(event) => openDialog({ kind: "edit" }, event.currentTarget)}><PanelIcon name="plus" />{t("创建任务", "Create task")}</button> : null}
          </header>
          {!temporary ? <div className="project-manager-toolbar schedule-toolbar">
            <div className="project-tabs" role="tablist" aria-label={t("定时任务分类", "Scheduled task categories")} onKeyDown={(event) => {
              const current = filters.findIndex(({ id }) => id === filter);
              const order = event.key === "Home" ? 0 : event.key === "End" ? filters.length - 1
                : event.key === "ArrowLeft" ? (current + filters.length - 1) % filters.length : event.key === "ArrowRight" ? (current + 1) % filters.length : null;
              if (order === null || event.nativeEvent.isComposing) return;
              event.preventDefault();
              setFilter(filters[order]!.id);
              event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[order]?.focus();
            }}>
              {filters.map(({ id, label }) => <button type="button" key={id} className="project-tab" role="tab" id={panelId + "-" + id}
                aria-selected={id === filter} aria-controls={panelId} tabIndex={id === filter ? 0 : -1} onClick={() => setFilter(id)}>
                {label} <span className="project-tab-count">{id === "all" ? tasks?.length ?? 0 : tasks?.filter((task) => task.status === id).length ?? 0}</span>
              </button>)}
            </div>
            <div className="project-toolbar-actions schedule-tools">
              <button ref={searchButton} type="button" className="project-icon-button" aria-label={t("搜索定时任务", "Search scheduled tasks")}
                title={t("搜索定时任务", "Search scheduled tasks")} aria-expanded={search} aria-controls={search ? panelId + "-search" : undefined}
                onClick={() => { setSearch(!search); if (search) setQuery(""); }}><PanelIcon name={search ? "close" : "search"} /></button>
              <ScheduleMenu label={t("排序", "Sort")} heading={t("排序", "Sort")} icon="sort"
                items={sorts.map(({ id, label }) => ({ id, label, selected: sort === id, action: () => setSort(id) }))} />
              <span className="schedule-divider" role="separator" aria-orientation="vertical" />
              <button type="button" className="project-icon-button" aria-label={t("卡片视图", "Card view")} title={t("卡片视图", "Card view")} aria-pressed={view === "cards"} onClick={() => setView("cards")}><PanelIcon name="grid" /></button>
              <button type="button" className="project-icon-button" aria-label={t("列表视图", "List view")} title={t("列表视图", "List view")} aria-pressed={view === "list"} onClick={() => setView("list")}><PanelIcon name="list" /></button>
            </div>
          </div> : null}
          {search ? <label id={panelId + "-search"} className="search-pill project-search schedule-search"><PanelIcon name="search" />
            <input ref={searchInput} type="search" aria-label={t("搜索定时任务", "Search scheduled tasks")} placeholder={t("搜索定时任务", "Search scheduled tasks")}
              value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault(); setSearch(false); setQuery(""); searchButton.current?.focus();
              }} />
          </label> : null}
          {error && !dialog ? <p role="alert" className="project-manager-alert">{error}</p> : null}
          <div id={panelId} className="schedule-results" role={temporary ? undefined : "tabpanel"} aria-labelledby={temporary ? undefined : panelId + "-" + filter}>
            {temporary ? <div className="schedule-empty" role="status">{t("在普通窗口打开定时任务。", "Open Scheduled tasks in a regular window.")}</div>
              : readError ? <div className="schedule-empty"><p role="alert">{t("无法读取定时任务。", "Scheduled tasks could not be read.")}</p><button type="button" className="project-state-button" onClick={() => setReload(reload + 1)}>{t("重试", "Retry")}</button></div>
              : !tasks ? <div className="schedule-empty" role="status">{t("正在加载…", "Loading…")}</div>
              : !rows.length ? <div className="schedule-empty">
                <div role="status">
                  <h2>{lowerQuery ? t("没有匹配的定时任务", "No matching tasks") : filter === "all" ? t("还没有定时任务", "No scheduled tasks yet")
                    : filter === "active" ? t("没有生效中的任务", "No active tasks") : t("没有已暂停的任务", "No paused tasks")}</h2>
                  {!tasks.length && filter === "all" && !lowerQuery ? <p>{t("创建任务，让 PI 浏览器按时执行。", "Create a task for PI Browser to run on schedule.")}</p> : null}
                </div>
                {!tasks.length && filter === "all" && !lowerQuery ? <button type="button" className="project-state-button" onClick={(event) => openDialog({ kind: "edit" }, event.currentTarget)}><PanelIcon name="plus" />{t("创建任务", "Create task")}</button> : null}
              </div>
              : <ul className={"schedule-rows " + view}>
                {rows.map((task) => <ScheduleTaskRow key={task.id} api={api} task={task} busy={busy} anyRunning={anyRunning} onDialog={openDialog} onAction={perform} />)}
              </ul>}
          </div>
        </div>
      </div>
      {dialog?.kind === "edit" ? <ScheduledTaskForm task={dialog.task} onClose={closeDialog} onSave={(draft) => api.save(dialog.task?.id ?? null, draft)} /> : null}
      {dialog?.kind === "remove" ? <ScheduleDialog compact busy={busy} onClose={closeDialog}>
        {(titleId) => <>
          <div className="project-modal-body"><h2 id={titleId}>{t("删除定时任务？", "Delete scheduled task?")}</h2><p dir="auto">{dialogTask?.name}</p>{error ? <p role="alert" className="project-modal-error">{error}</p> : null}</div>
          <div className="project-modal-actions">
            <button type="button" className="project-modal-cancel" data-initial-focus disabled={busy} onClick={closeDialog}>{t("取消", "Cancel")}</button>
            <button type="button" className="project-modal-confirm danger" disabled={busy} onClick={() => void perform(() => api.remove(dialog.id), t("无法删除任务，请重试。", "The task could not be deleted. Try again.")).then((ok) => { if (ok) closeDialog(); })}>{t("删除", "Delete")}</button>
          </div>
        </>}
      </ScheduleDialog> : null}
      {dialog?.kind === "runs" ? <ScheduleDialog onClose={closeDialog} busy={busy}>
        {(titleId) => <div className="schedule-form">
          <h2 id={titleId}>{t("运行记录", "Run history")}</h2>
          <div className="schedule-form-scroll">
            <p className="schedule-run-title" dir="auto">{dialogTask?.name}</p>
            {dialogTask?.runs.length ? <ul className="schedule-runs">
              {dialogTask.runs.map((run) => <li key={run.startedAt + ":" + run.scheduledAt + ":" + (run.taskId ?? "")}>
                <div><time dateTime={new Date(run.startedAt).toISOString()}>{dateTime.format(run.startedAt)}</time><span>{run.scheduledAt === null ? t("手动执行", "Manual run") : t("定时执行", "Scheduled run")}</span>{run.error ? <span className="schedule-run-error" dir="auto">{run.error}</span> : null}</div>
                <span>{outcomes[run.outcome]}</span>
                {run.taskId && run.outcome !== "running" ? <button type="button" className="project-state-button" disabled={busy}
                  onClick={() => void perform(() => onOpenConversation(run.taskId!), t("无法打开此会话。它可能已从历史记录中移除。", "This chat could not be opened. It may have been removed from history.")).then((ok) => { if (ok) closeDialog(); })}>{t("查看会话", "View chat")}</button> : null}
              </li>)}
            </ul> : <p role="status" className="schedule-help">{t("还没有运行记录", "No runs yet")}</p>}
            {error ? <p role="alert" className="project-manager-alert">{error}</p> : null}
          </div>
          <div className="project-modal-actions schedule-form-actions"><button type="button" className="project-modal-cancel" data-initial-focus disabled={busy} onClick={closeDialog}>{t("关闭", "Close")}</button></div>
        </div>}
      </ScheduleDialog> : null}
    </main>
  );
}
