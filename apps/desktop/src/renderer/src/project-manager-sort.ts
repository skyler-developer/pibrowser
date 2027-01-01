// How the project manager orders its cards: Tabbit's sort modes, the one the user last chose (kept
// across visits in local storage), and the comparator each mode implies.

import { t } from "./ui-text";
import type { ProjectSummary } from "../../shared/ipc";

export type SortMode = "default" | "modified-asc" | "modified-desc" | "added-desc" | "added-asc" | "name-asc" | "name-desc";

/** Tabbit keeps the chosen sort across visits (its `tabbit-local-agent-project-sort`); so does PIB. */
export const SORT_STORAGE_KEY = "pibrowser-project-sort";
export const SORT_MODES: ReadonlyArray<SortMode> = ["default", "modified-asc", "modified-desc", "added-desc", "added-asc", "name-asc", "name-desc"];

export function savedSort(): SortMode {
  try {
    const saved = window.localStorage.getItem(SORT_STORAGE_KEY);
    return SORT_MODES.includes(saved as SortMode) ? saved as SortMode : "default";
  } catch {
    return "default";
  }
}

export function saveSort(mode: SortMode): void {
  try { window.localStorage.setItem(SORT_STORAGE_KEY, mode); } catch { /* storage unavailable: the sort lasts for this visit */ }
}

export function sortOptions(): Array<{ mode: SortMode; label: string }> {
  return [
    { mode: "default", label: t("默认排序", "Default") },
    { mode: "modified-asc", label: t("改动时间从旧到新", "Modified: oldest first") },
    { mode: "modified-desc", label: t("改动时间从新到旧", "Modified: newest first") },
    { mode: "added-desc", label: t("添加时间从新到旧", "Added: newest first") },
    { mode: "added-asc", label: t("添加时间从旧到新", "Added: oldest first") },
    { mode: "name-asc", label: t("名称首字母正序", "Name: A to Z") },
    { mode: "name-desc", label: t("名称首字母倒序", "Name: Z to A") },
  ];
}

export function sortProjects(projects: ReadonlyArray<ProjectSummary>, mode: SortMode): ProjectSummary[] {
  const byName = (a: ProjectSummary, b: ProjectSummary) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  // 默认排序 is Tabbit's recency: projects with local tasks first, most recently active first; the
  // ones without a task follow in the order they were last opened.
  const defaultOrder = (a: ProjectSummary, b: ProjectSummary) => {
    const at = a.lastTaskAt ? Date.parse(a.lastTaskAt) || 0 : null;
    const bt = b.lastTaskAt ? Date.parse(b.lastTaskAt) || 0 : null;
    if (at !== null && bt !== null) return bt - at || byName(a, b);
    if (at !== null) return -1;
    if (bt !== null) return 1;
    return (Date.parse(b.lastOpenedAt) || 0) - (Date.parse(a.lastOpenedAt) || 0) || byName(a, b);
  };
  if (mode === "default") return [...projects].sort(defaultOrder);
  return [...projects].sort((a, b) => {
    switch (mode) {
      case "modified-asc": return a.lastOpenedAt.localeCompare(b.lastOpenedAt) || byName(a, b);
      case "modified-desc": return b.lastOpenedAt.localeCompare(a.lastOpenedAt) || byName(a, b);
      case "added-desc": return b.addedAt.localeCompare(a.addedAt) || byName(a, b);
      case "added-asc": return a.addedAt.localeCompare(b.addedAt) || byName(a, b);
      case "name-asc": return byName(a, b);
      case "name-desc": return byName(b, a);
      default: return 0;
    }
  });
}

/** The menu buttons walk focus with the arrow keys (Home/End jump to the ends). */
