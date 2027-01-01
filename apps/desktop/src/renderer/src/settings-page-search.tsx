// The settings search: a field that filters the search index and a result list that scrolls to the
// setting it names. The page owns the query and decides what reaching a setting does.

import { t } from "./ui-text";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { SECTIONS, SettingsIcon, type SearchItem } from "./settings-page-parts";

export function SettingsSearch({ query, onQueryChange, results, activeResult, onActiveResult, searchRef, onGoToSetting, onKeyDown }: {
  query: string;
  onQueryChange: (query: string) => void;
  results: readonly SearchItem[];
  activeResult: number;
  onActiveResult: (index: number) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  onGoToSetting: (item: SearchItem) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="settings-search">
        <div className="search-pill settings-search-field">
          <SettingsIcon name="search" />
          <input
        ref={searchRef}
        type="text"
        value={query}
        placeholder={t("搜索设置", "Search settings")}
        aria-label={t("搜索设置", "Search settings")}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={Boolean(query)}
        aria-controls="settings-search-results"
        aria-activedescendant={query && results[activeResult] ? `settings-result-${activeResult}` : undefined}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={onKeyDown}
          />
          {query ? <button className="settings-search-clear" aria-label={t("清除设置搜索", "Clear settings search")} onClick={() => { onQueryChange(""); searchRef.current?.focus(); }}><SettingsIcon name="close" /></button> : null}
        </div>
        {query ? (
          <div className="settings-search-results" id="settings-search-results" role="listbox" aria-label={t("设置搜索结果", "Settings search results")}>
        {results.length ? results.map((item, index) => (
          <button
            id={`settings-result-${index}`}
            key={item.target ?? item.title}
            role="option"
            aria-selected={activeResult === index}
            className={activeResult === index ? "active" : ""}
            onMouseEnter={() => onActiveResult(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onGoToSetting(item)}
          >
            <strong>{item.title}</strong>
            <span>{item.open ? item.label : `${SECTIONS.find((entry) => entry.id === item.section)?.label} · ${item.detail}`}</span>
          </button>
        )) : <p className="settings-search-empty">{t(`未找到与“${query}”匹配的设置`, `No settings match “${query}”`)}</p>}
          </div>
        ) : null}
    </div>
  );
}
