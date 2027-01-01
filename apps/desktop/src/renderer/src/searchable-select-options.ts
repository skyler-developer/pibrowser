// The option model a searchable select draws: one pickable row, the text that matches a query, and
// the grouping that puts consecutive rows under their section heading.

import type { ReactNode } from "react";

/** One pickable row of a searchable select. Consecutive options sharing a `section` render under
 * that non-interactive group heading (e.g. 已配置 / 常用 / 全部 / 自定义). */
export type SearchableOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  /** Second line under the label: model id, provider model count, etc. */
  description?: string;
  /** Extra match text that is never rendered (ids, aliases). */
  keywords?: string;
  /** Right-aligned muted annotation (context window sizes, model counts). */
  meta?: string;
  /** Small status chip rendered before the check mark (已配置 / 自定义). */
  badge?: string;
  section?: string;
};

export type SearchableGroup = { section?: string; options: Array<{ option: SearchableOption; index: number }> };

/** Filters by label, value and keywords; empty query keeps the full list. */
export function filterSearchableOptions(options: ReadonlyArray<SearchableOption>, normalizedQuery: string): SearchableOption[] {
  return normalizedQuery
    ? options.filter((option) => `${option.label} ${option.value} ${option.keywords ?? ""}`.toLocaleLowerCase().includes(normalizedQuery))
    : [...options];
}

export const OPEN_KEYS = ["ArrowDown", "ArrowUp", "Enter", " "];

/** Groups consecutive options sharing a `section`; indices are positions in the filtered list. */
export function groupSearchableOptions(filtered: ReadonlyArray<SearchableOption>): SearchableGroup[] {
  const groups: SearchableGroup[] = [];
  filtered.forEach((option, index) => {
    const last = groups[groups.length - 1];
    if (last && last.section === option.section) last.options.push({ option, index });
    else groups.push({ section: option.section, options: [{ option, index }] });
  });
  return groups;
}
