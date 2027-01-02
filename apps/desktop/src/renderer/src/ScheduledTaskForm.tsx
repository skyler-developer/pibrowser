import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  localScheduleDate, scheduleWindowDuration, SCHEDULE_COUNT_LIMIT, SCHEDULE_NAME_LIMIT, SCHEDULE_PROMPT_LIMIT,
  SCHEDULE_WINDOW_LIMIT, SCHEDULE_WINDOW_MINUTES, validScheduleWindows,
  type ScheduleDraft, type ScheduleFrequency, type ScheduleWindow, type ScheduledTask,
} from "../../shared/scheduled-tasks";
import { PanelIcon } from "./PanelIcon";
import { SettingsSelect } from "./SettingsSelect";
import { t } from "./ui-text";

const workdays = [1, 2, 3, 4, 5];
const weekdays = [1, 2, 3, 4, 5, 6, 7];
const monthDays = [...Array.from({ length: 31 }, (_, index) => index + 1), "last"] as const;
const hours = Array.from({ length: 24 }, (_, index) => index);
const minutes = Array.from({ length: 12 }, (_, index) => index * 5);
const digits = (value: number) => String(value).padStart(2, "0");
const weekdayNames = [t("周一", "Mon"), t("周二", "Tue"), t("周三", "Wed"), t("周四", "Thu"), t("周五", "Fri"), t("周六", "Sat"), t("周日", "Sun")];
const dayName = (day: number) => weekdayNames[day - 1]!;
const monthDayName = (day: number | "last") => day === "last" ? t("最后一天", "Last day") : t(`${day} 日`, `${day}`);
const frequencyOptions = [
  { value: "daily", label: t("每天", "Daily") },
  { value: "weekly", label: t("每周", "Weekly") },
  { value: "monthly", label: t("每月", "Monthly") },
] as const;

export function scheduleDaysLabel(frequency: Exclude<ScheduleFrequency, { kind: "daily" }>): string {
  if (frequency.kind === "monthly") return monthDays.filter((day) => frequency.days.includes(day)).map(monthDayName).join(t("、", ", "));
  if (frequency.days.length === 7) return t("每天", "Every day");
  if (frequency.days.length === 5 && workdays.every((day) => frequency.days.includes(day))) return t("周一~周五", "Mon–Fri");
  return weekdays.filter((day) => frequency.days.includes(day)).map(dayName).join(t("、", ", "));
}

export function frequencyLabel(frequency: ScheduleFrequency): string {
  const label = frequencyOptions.find(({ value }) => value === frequency.kind)?.label;
  return frequency.kind === "daily" ? label! : [label, scheduleDaysLabel(frequency)].join(" · ");
}

export function ScheduleDialog({ children, busy, compact = false, onClose }: {
  children: (titleId: string) => ReactNode;
  busy?: boolean;
  compact?: boolean;
  onClose(): void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("[data-initial-focus]")?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="project-modal-backdrop" onPointerDown={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (!busy) onClose();
    }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} className={"project-modal schedule-dialog" + (compact ? " compact" : "")}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) onClose();
          } else if (event.key === "Tab") {
            const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea:not(:disabled)"))
              .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
            const first = elements[0];
            const last = elements.at(-1);
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}>
        {children(titleId)}
        {!compact ? <button type="button" className="project-icon-button schedule-dialog-close" aria-label={t("关闭", "Close")} onClick={onClose} disabled={busy}><PanelIcon name="close" /></button> : null}
      </div>
    </div>
  );
}

function SchedulePicker({ label, children, empty = false }: { label: string; children: ReactNode; empty?: boolean }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || !picker.current || !trigger.current) return;
    const root = picker.current;
    const button = trigger.current;
    const bounds = root.closest("[data-select-scroll]")?.getBoundingClientRect();
    const anchor = button.getBoundingClientRect();
    const height = root.querySelector(".schedule-picker")?.getBoundingClientRect().height ?? 0;
    if (bounds) setUp(bounds.bottom - anchor.bottom < height && anchor.top - bounds.top > bounds.bottom - anchor.bottom);
    const columns = root.querySelectorAll<HTMLElement>(".schedule-time-hours, .schedule-time-minutes");
    for (const column of columns) {
      const selected = column.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (selected) column.scrollTop = selected.offsetTop - column.clientHeight / 2 + selected.offsetHeight / 2;
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  return (
    <div ref={picker} className={"schedule-picker-anchor" + (up ? " up" : "")} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
      if (!open || event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }}>
      <button ref={trigger} type="button" className="schedule-field schedule-picker-trigger" data-empty={empty}
        aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen(!open)}>
        <span>{label}</span><PanelIcon name="down" />
      </button>
      {open ? <div id={menuId} className="schedule-picker" role="group" aria-label={label}>{children}</div> : null}
    </div>
  );
}

function ScheduleDayPicker({ value, onChange }: {
  value: Exclude<ScheduleFrequency, { kind: "daily" }>;
  onChange(value: ScheduleFrequency): void;
}) {
  const toggle = <T,>(days: T[], day: T) => days.includes(day) ? days.filter((candidate) => candidate !== day) : [...days, day];
  const label = scheduleDaysLabel(value);
  return (
    <SchedulePicker label={label || t("选择日期", "Select days")} empty={!label}>
      <div className={"schedule-days " + value.kind}>
        {value.kind === "weekly" ? weekdays.map((day) => (
          <button type="button" key={day} aria-pressed={value.days.includes(day)} onClick={() => onChange({ kind: value.kind, days: toggle(value.days, day) })}>{dayName(day)}</button>
        )) : monthDays.map((day) => (
          <button type="button" key={day} aria-pressed={value.days.includes(day)} onClick={() => onChange({ kind: value.kind, days: toggle(value.days, day) })}>{monthDayName(day)}</button>
        ))}
      </div>
    </SchedulePicker>
  );
}

function ScheduleTimePicker({ value, onChange }: { value: ScheduleWindow; onChange(value: ScheduleWindow): void }) {
  const [edge, setEdge] = useState<"start" | "end">("start");
  const [hour, minute] = (value[edge] || (edge === "start" ? "10:00" : "10:30")).split(":").map(Number);
  const length = scheduleWindowDuration(value);
  const setTime = (hours: number, minutes: number) => onChange({ ...value, [edge]: digits(hours) + ":" + digits(minutes) });
  const label = value.start && value.end ? value.start + "–" + value.end : t("选择时间段", "Select time window");
  return (
    <SchedulePicker label={label} empty={!value.start || !value.end}>
      <div className="schedule-time-edges">
        <button type="button" aria-pressed={edge === "start"} onClick={() => setEdge("start")}>{t("开始", "Start")} {value.start || "--:--"}</button>
        <button type="button" aria-pressed={edge === "end"} onClick={() => setEdge("end")}>{t("结束", "End")} {value.end || "--:--"}</button>
      </div>
      <div className="schedule-time-options">
        <div className="schedule-time-hours" role="group" aria-label={t("小时", "Hours")}>
          {hours.map((part) => <button key={part} type="button" aria-pressed={part === hour && Boolean(value[edge])} onClick={() => setTime(part, minute!)}>{digits(part)}</button>)}
        </div>
        <div className="schedule-time-minutes" role="group" aria-label={t("分钟", "Minutes")}>
          {minutes.map((part) => <button key={part} type="button" aria-pressed={part === minute && Boolean(value[edge])} onClick={() => setTime(hour!, part)}>{digits(part)}</button>)}
        </div>
      </div>
      <p className="schedule-help" data-invalid={Number.isFinite(length) && (length < 5 || length > SCHEDULE_WINDOW_MINUTES)}>
        {Number.isFinite(length) ? t(`时长 ${length} 分钟（最长 60 分钟）`, `${length} minutes (60-minute maximum)`) : t("请选择开始和结束时间", "Select a start and end time")}
      </p>
    </SchedulePicker>
  );
}

export function ScheduledTaskForm({ task, onClose, onSave }: {
  task?: ScheduledTask;
  onClose(): void;
  onSave(draft: ScheduleDraft): Promise<void>;
}) {
  const id = useId();
  const [name, setName] = useState(task?.name ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [cadence, setCadence] = useState(task?.frequency.kind ?? "weekly");
  const [weekly, setWeekly] = useState(task?.frequency.kind === "weekly" ? task.frequency.days : workdays);
  const [monthly, setMonthly] = useState<(number | "last")[]>(task?.frequency.kind === "monthly" ? task.frequency.days : ["last"]);
  const [windows, setWindows] = useState(() => (task?.windows ?? [{ start: "10:00", end: "10:30" }]).map((value, key) => ({ value, key })));
  const nextWindow = useRef(windows.length);
  const [ending, setEnding] = useState(task?.end.kind ?? "count");
  const [count, setCount] = useState(String(task?.end.kind === "count" ? task.end.count : 10));
  const [date, setDate] = useState(task?.end.kind === "date" ? task.end.date : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const saving = useRef(false);
  const today = localScheduleDate(new Date());
  const frequency: ScheduleFrequency = cadence === "weekly" ? { kind: cadence, days: weekly }
    : cadence === "monthly" ? { kind: cadence, days: monthly } : { kind: cadence };
  const slots = windows.map(({ value }) => value);
  const validWindow = validScheduleWindows(slots);
  const earliestDate = task?.end.kind === "date" && task.end.date < today ? task.end.date : today;
  const validDate = date >= today || (task?.end.kind === "date" && date === task.end.date);
  const valid = Boolean(name.trim() && prompt.trim()) && validWindow && (frequency.kind === "daily" || frequency.days.length > 0)
    && (ending === "count" ? /^[0-9]+$/.test(count) && Number(count) >= 1 && Number(count) <= SCHEDULE_COUNT_LIMIT : validDate);
  const title = task ? t("编辑任务", "Edit task") : t("创建任务", "Create task");
  const save = async () => {
    if (!valid || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    try {
      await onSave({ name, prompt, frequency, windows: slots, end: ending === "count" ? { kind: ending, count: Number(count) } : { kind: ending, date } });
      onClose();
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <ScheduleDialog onClose={onClose} busy={busy}>
      {(titleId) => (
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="schedule-form">
          <h2 id={titleId}>{title}</h2>
          <div className="schedule-form-scroll" data-select-scroll>
            <aside className="schedule-callout"><PanelIcon name="clock" />{t("请保持 PI 浏览器打开，并确保网络连接正常。", "Keep PI Browser open and connected to the internet.")}</aside>
            <label htmlFor={id + "-name"}>{t("任务名称", "Task name")}<span aria-hidden="true"> *</span></label>
            <input id={id + "-name"} className="schedule-field" data-initial-focus required maxLength={SCHEDULE_NAME_LIMIT}
              placeholder={t("请输入任务名称", "Enter a task name")} value={name} onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }} />
            <label htmlFor={id + "-prompt"}>{t("任务详情", "Task details")}<span aria-hidden="true"> *</span></label>
            <textarea id={id + "-prompt"} className="schedule-field" required maxLength={SCHEDULE_PROMPT_LIMIT} placeholder={t("请输入任务详情", "Describe what to do")}
              value={prompt} onChange={(event) => setPrompt(event.target.value)} aria-describedby={id + "-hint"} />
            <div className="schedule-counter">{prompt.length} / {SCHEDULE_PROMPT_LIMIT}</div>
            <p id={id + "-hint"} className="schedule-help">{t("定时任务以本地模式运行。同一时间有多个任务时，将依次执行。", "Tasks run in local mode. Tasks due at the same time run one at a time.")}</p>
            <label id={id + "-cadence-label"} htmlFor={id + "-cadence"}>{t("执行时间", "Run time")}</label>
            <div className="schedule-form-row">
              <SettingsSelect id={id + "-cadence"} labelled value={cadence} options={frequencyOptions} onChange={setCadence} />
              {frequency.kind !== "daily" ? <ScheduleDayPicker key={frequency.kind} value={frequency} onChange={(next) => {
                if (next.kind === "weekly") setWeekly(next.days);
                if (next.kind === "monthly") setMonthly(next.days);
              }} /> : null}
              {windows.map(({ key, value }, index) => {
                return <div key={key} className="schedule-slot">
                  <ScheduleTimePicker value={value} onChange={(next) => setWindows((current) => current.map((slot) => slot.key === key ? { key, value: next } : slot))} />
                  {windows.length > 1 ? <button type="button" className="project-icon-button" aria-label={t(`移除时间段 ${index + 1}`, `Remove time window ${index + 1}`)}
                    onClick={() => setWindows((current) => current.filter((slot) => slot.key !== key))}><PanelIcon name="close" /></button> : null}
                </div>;
              })}
              {windows.length < SCHEDULE_WINDOW_LIMIT ? <button type="button" className="schedule-field schedule-add-time" onClick={() => {
                const key = nextWindow.current++;
                setWindows((current) => [...current, { key, value: { start: "", end: "" } }]);
              }}><PanelIcon name="plus" />{t("添加执行时间段", "Add time window")}</button> : null}
            </div>
            {!validWindow ? <p className="schedule-help" data-invalid>{t("请选择不同的开始时间，每个时段为 5–60 分钟。", "Choose distinct start times and windows of 5–60 minutes.")}</p> : null}
            <label id={id + "-end-label"} htmlFor={id + "-end"}>{t("结束时间", "End condition")}</label>
            <div className="schedule-form-row">
              <SettingsSelect id={id + "-end"} labelled value={ending} onChange={setEnding} options={[
                { value: "count", label: t("按执行次数结束", "End after a number of runs") },
                { value: "date", label: t("按日期结束", "End on a date") },
              ]} />
              {ending === "count" ? <div className="schedule-count">
                <input className="schedule-field" aria-label={t("按执行次数结束", "Number of runs")} type="number" min={1} max={SCHEDULE_COUNT_LIMIT} step={1} value={count} onChange={(event) => setCount(event.target.value)} />
                <span>{t("次", "runs")}</span>
              </div> : <input className="schedule-field" aria-label={t("结束日期", "End date")} type="date" min={earliestDate} value={date} onChange={(event) => setDate(event.target.value)} />}
            </div>
            {error ? <p className="project-manager-alert" role="alert">{t("任务保存失败，请检查任务设置后重试。", "The task could not be saved. Check the schedule and try again.")}</p> : null}
          </div>
          <div className="project-modal-actions schedule-form-actions">
            <button className="project-modal-cancel" type="button" onClick={onClose} disabled={busy}>{t("取消", "Cancel")}</button>
            <button className="project-modal-confirm" type="submit" disabled={busy || !valid}>{busy ? t("正在保存…", "Saving…") : t("保存", "Save")}</button>
          </div>
        </form>
      )}
    </ScheduleDialog>
  );
}
