import { t } from "./ui-text";
import { MOD_SHIFT_KEY } from "./platform";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AppSettingsUpdate, AppSettingsView, ThemePreference } from "../../shared/ipc";

import { ModelSettings, type ModelSettingsDraft } from "./ModelSettings";
import { BackendSettings } from "./BackendSettings";
import { SettingRow } from "./SettingRow";
import { SettingsSelect } from "./SettingsSelect";
import { PluginSettings } from "./installed-plugin-ui/PluginUi";
import { ChromeImportSettings } from "./ChromeImportSettings";
import { CompanionSettings } from "./CompanionSettings";
import { NoticeText, SECTIONS, SEARCH_ITEMS, SettingToggle, SettingsIcon, SHORTCUTS, SHOW_PLUGIN_SETTINGS, editableSettings, validationMessage, type Notice, type SearchItem, type Section } from "./settings-page-parts";
import { SettingsSearch } from "./settings-page-search";

/** A typed edit saves itself after a short pause, so no field needs an explicit commit. */
const AUTO_SAVE_DELAY_MS = 600;
/** Another part of the shell asks the page to open on one section; `sequence` tells a new request from one already handled. */
export type SettingsSectionRequest = { sequence: number; section: "import" };
type SaveState = "saved" | "dirty" | "saving" | "error";


/** Read-only shortcut reference (matrix S1); the source of truth is the app menu + matrix C9/D3/E2. */







// The settings tab is drawn by the shell. Preferences apply immediately; typed text saves itself
// after a short pause, and blur/Enter or leaving the tab still commits whatever is pending.
export function SettingsPage({ tabId, visible, temporary, productPluginOptions, sectionRequest, onOpenExtensions }: {
  tabId: string;
  visible: boolean;
  temporary: boolean;
  /** Undefined when no other surface asked for a section; then the page opens on the first one. */
  sectionRequest?: SettingsSectionRequest;
  productPluginOptions: readonly { id: string; label: string; description: string; enabled: boolean; toggle: () => void }[];
  /** Opens the extensions tab; the search result for Chrome extensions leaves this page. */
  onOpenExtensions: () => void;
}) {
  const [navigation, setNavigation] = useState<{ section: Section; handledRequest: number }>(() => ({
    section: sectionRequest ? sectionRequest.section : "ai", handledRequest: sectionRequest?.sequence ?? 0,
  }));
  const requestSequence = sectionRequest?.sequence ?? 0;
  const section = sectionRequest && navigation.handledRequest !== requestSequence ? sectionRequest.section : navigation.section;
  const setSection = (next: Section) => setNavigation({ section: next, handledRequest: requestSequence });
  const [view, setView] = useState<AppSettingsView | null>(null);
  const [draft, setDraft] = useState<ModelSettingsDraft | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState("");
  const [blockedText, setBlockedText] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pendingTheme, setPendingTheme] = useState<ThemePreference | null>(null);
  const [themeStatus, setThemeStatus] = useState("");
  const [query, setQuery] = useState("");
  const [activeResult, setActiveResult] = useState(0);
  const [highlight, setHighlight] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const draftRef = useRef<ModelSettingsDraft | null>(null);
  const savedDraft = useRef<ModelSettingsDraft | null>(null);
  const savePromise = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(true);
  const actionPending = useRef(false);
  const themeRequest = useRef(0);
  const autoSaveTimer = useRef<number | null>(null);
  const bodyRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const clearTriggerRef = useRef<HTMLButtonElement>(null);
  const cancelClearRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    let latestTheme: ThemePreference | undefined;
    const offTheme = window.piBrowser.settings.onThemeChanged((theme) => {
      latestTheme = theme;
      setView((current) => current && { ...current, theme });
    });
    void window.piBrowser.settings.get().then((value) => {
      if (!active) return;
      const next = editableSettings(value);
      setView({ ...value, theme: latestTheme ?? value.theme });
      draftRef.current = next;
      savedDraft.current = next;
      setDraft(next);
      setBlockedText(value.blockedSites.join("\n"));
      setSaveState("saved");
      setSaveError("");
    }).catch(() => {
      if (active) setLoadError(t("设置加载失败，请重试。插件和快捷键仍可查看。", "Settings could not be loaded. Try again; plugins and shortcuts can still be viewed."));
    });
    return () => {
      active = false;
      offTheme();
    };
  }, [loadAttempt]);

  useEffect(() => {
    let request = 0;
    const refresh = () => {
      const previous = draftRef.current;
      if (!previous || JSON.stringify(previous) !== JSON.stringify(savedDraft.current)) return;
      const id = ++request;
      void window.piBrowser.settings.get().then((value) => {
        // A newer edit or reload owns the form now. Don't reset it with an older snapshot.
        if (id !== request || previous !== draftRef.current || previous !== savedDraft.current) return;
        const next = editableSettings(value);
        draftRef.current = next;
        savedDraft.current = next;
        setDraft(next);
        setView((current) => current ? { ...value, theme: current.theme } : current);
        if (JSON.stringify(previous.blockedSites) !== JSON.stringify(next.blockedSites)) setBlockedText(next.blockedSites.join("\n"));
      }).catch(() => undefined);
    };
    const off = window.piBrowser.settings.onChanged(refresh);
    if (visible) refresh();
    return () => { ++request; off(); };
  }, [visible]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [section]);

  useLayoutEffect(() => {
    if (visible && !document.querySelector(".permission-pop")) searchRef.current?.focus({ preventScroll: true });
  }, [visible]);

  useEffect(() => {
    if (!highlight) return;
    const target = document.getElementById(highlight);
    const highlighted = target?.closest("[data-setting-row]") ?? target;
    highlighted?.classList.add("settings-search-hit");
    const timer = window.setTimeout(() => setHighlight(""), 1800);
    return () => {
      window.clearTimeout(timer);
      highlighted?.classList.remove("settings-search-hit");
    };
  }, [highlight]);

  useEffect(() => {
    if (confirmClear) cancelClearRef.current?.focus({ preventScroll: true });
  }, [confirmClear]);

  const persist = useCallback(async (reportValidation = false): Promise<boolean> => {
    if (!draftRef.current) return false;
    if (autoSaveTimer.current !== null) {
      window.clearTimeout(autoSaveTimer.current);
      autoSaveTimer.current = null;
    }
    while (savePromise.current) {
      const pending = savePromise.current;
      const saved = await pending;
      if (!saved) return false;
      if (savePromise.current === pending) savePromise.current = null;
      if (!draftRef.current) return false;
      if (JSON.stringify(draftRef.current) === JSON.stringify(savedDraft.current)) {
        if (mounted.current) {
          setSaveState("saved");
          setSaveError("");
        }
        return true;
      }
    }
    const task = (async () => {
      while (draftRef.current) {
        const current = draftRef.current;
        const next: ModelSettingsDraft = {
          ...current,
          selectedModel: { ...current.selectedModel },
          modelByProvider: { ...current.modelByProvider },
          customProviders: current.customProviders.map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model })) })),
          blockedSites: [...current.blockedSites],
        };
        const snapshot = JSON.stringify(next);
        if (snapshot === JSON.stringify(savedDraft.current)) {
          if (mounted.current) {
            setSaveState("saved");
            setSaveError("");
          }
          return true;
        }
        const invalid = validationMessage(next);
        if (invalid) {
          if (mounted.current) {
            setSaveState(reportValidation ? "error" : "dirty");
            setSaveError(reportValidation ? invalid : "");
          }
          return false;
        }
        if (mounted.current) {
          setSaveState("saving");
          setSaveError("");
        }
        try {
          // A background settings tab may hold older values; write only the fields the user changed.
          const patch = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
            JSON.stringify(value) !== JSON.stringify(savedDraft.current?.[key as keyof ModelSettingsDraft]),
          )) as Partial<AppSettingsUpdate>;
          await window.piBrowser.settings.save(patch);
          savedDraft.current = next;
        } catch {
          if (mounted.current) {
            setSaveState("error");
            setSaveError(t("设置保存失败，修改仍保留在当前页面。请重试。", "Settings could not be saved; your changes are kept on this page. Try again."));
          }
          return false;
        }
      }
      return true;
    })();
    savePromise.current = task;
    try {
      return await task;
    } finally {
      if (savePromise.current === task) savePromise.current = null;
    }
  }, []);

  const updateDraft = (patch: Partial<AppSettingsUpdate>, saveImmediately = false, commitOnly = false) => {
    if (!draftRef.current) return;
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    setSaveState("dirty");
    setSaveError("");
    if (autoSaveTimer.current !== null) window.clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = null;
    // Every edit saves by default (2026-12-28): switches and selects at once, typed text after a pause.
    // A field whose value has a side effect on disk (the deliverables folder is created for it) is
    // committed by the user instead: a half-typed path must not become a folder after a pause.
    if (saveImmediately) void persist();
    else if (!commitOnly) autoSaveTimer.current = window.setTimeout(() => { autoSaveTimer.current = null; void persist(); }, AUTO_SAVE_DELAY_MS);
  };

  const commitOnEnter = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.blur();
      void persist(true);
    }
  };

  useLayoutEffect(() => {
    if (!visible) return;
    return () => {
      // Closing, navigating away or switching with the keyboard can remove focus without a blur event.
      if (draftRef.current && JSON.stringify(draftRef.current) !== JSON.stringify(savedDraft.current)) void persist(true);
    };
  }, [visible, persist]);

  useEffect(() => window.piBrowser.settings.onReload((id) => {
    if (id !== tabId) return;
    void (async () => {
      if (draftRef.current && !await persist(true)) return;
      if (mounted.current) {
        setLoadError("");
        setLoadAttempt((attempt) => attempt + 1);
      }
    })();
  }), [tabId, persist]);

  const runAction = async (scope: Notice["scope"], label: string, action: () => Promise<void>) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(label);
    setNotice(null);
    try {
      await action();
    } catch {
      setNotice({ scope, tone: "error", text: t(`${label}失败，请重试。输入和现有设置已保留。`, `${label} failed. Try again; your input and existing settings are kept.`) });
    } finally {
      actionPending.current = false;
      setBusy("");
    }
  };

  const changeTheme = async (theme: ThemePreference) => {
    const request = ++themeRequest.current;
    setPendingTheme(theme);
    setThemeStatus(t("正在保存主题…", "Saving theme…"));
    try {
      await window.piBrowser.settings.setTheme(theme);
      if (request === themeRequest.current) setThemeStatus(t("主题已保存到本地。", "Theme saved on this computer."));
    } catch {
      if (request === themeRequest.current) setThemeStatus(t("主题切换失败，请重新选择。", "The theme could not be changed. Choose it again."));
    } finally {
      if (request === themeRequest.current) setPendingTheme(null);
    }
  };

  // Key storage changes made inside the model section flow back into the page-level view state.
  const patchView = useCallback((patch: Partial<AppSettingsView>) => {
    setView((current) => current ? { ...current, ...patch } : current);
  }, []);

  const pickDirectory = () => runAction("directory", t("选择交付目录", "Choose the deliverables folder"), async () => {
    const originalDir = draftRef.current?.workspaceDir;
    const directory = await window.piBrowser.settings.pickDirectory();
    if (directory && draftRef.current?.workspaceDir === originalDir) updateDraft({ workspaceDir: directory }, true);
  });

  const clearBrowsingData = () => runAction("privacy", t("清除浏览数据", "Clear browsing data"), async () => {
    await window.piBrowser.settings.clearBrowsingData();
    setConfirmClear(false);
    setNotice({ scope: "privacy", tone: "success", text: t("浏览数据已清除，网站登录状态已移除。", "Browsing data was cleared and site logins were removed.") });
    requestAnimationFrame(() => clearTriggerRef.current?.focus({ preventScroll: true }));
  });

  const searchItems = useMemo(() => [
    ...SEARCH_ITEMS.filter((item) => (!temporary || item.target !== "settings-mobile-endpoint") && (SHOW_PLUGIN_SETTINGS || item.section !== "plugins")),
    {
      open: onOpenExtensions,
      label: t("扩展管理页", "Extensions page"),
      title: t("Chrome 扩展", "Chrome extensions"),
      detail: t("安装、启用、停用或移除 Chrome 扩展", "Install, enable, disable or remove Chrome extensions"),
      keywords: "chrome extension 扩展 商店 广告 翻译", // not-ui-text: search keywords in both languages
    },
    ...SHORTCUTS.map(([keys, title], index): SearchItem => ({
      target: `settings-shortcut-${index}`,
      section: "shortcuts",
      title,
      detail: keys,
      keywords: `${keys} 快捷键 keyboard shortcut`, // not-ui-text: search keywords in both languages
    })),
  ], [onOpenExtensions, temporary]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const results = normalizedQuery ? searchItems.filter((item) =>
    `${item.title} ${item.detail} ${item.keywords}`.toLocaleLowerCase().includes(normalizedQuery),
  ).slice(0, 8) : [];

  const selectSection = (next: Section) => {
    setSection(next);
    setQuery("");
    setHighlight("");
  };

  const goToSetting = (item: SearchItem) => {
    setQuery("");
    setHighlight("");
    if (item.open) {
      item.open();
      return;
    }
    setSection(item.section);
    setHighlight(item.target);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const target = document.getElementById(item.target);
      if (!target?.closest(".settings:not([hidden])")) return;
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
    }));
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && results.length) {
      event.preventDefault();
      setActiveResult((current) => (current + 1) % results.length);
    } else if (event.key === "ArrowUp" && results.length) {
      event.preventDefault();
      setActiveResult((current) => (current - 1 + results.length) % results.length);
    } else if (event.key === "Enter" && results[activeResult] && !event.nativeEvent.isComposing) {
      event.preventDefault();
      goToSetting(results[activeResult]);
    }
  };

  const onSurfaceKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!confirmClear && !(query && (event.target as HTMLElement).closest(".settings-search"))) return;
    event.preventDefault();
    event.stopPropagation();
    if (confirmClear) {
      setConfirmClear(false);
      clearTriggerRef.current?.focus({ preventScroll: true });
    } else {
      setQuery("");
      searchRef.current?.focus({ preventScroll: true });
    }
  };

  const currentSection = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0]!;

  return (
    <div className="settings" hidden={!visible} onKeyDown={onSurfaceKeyDown}>
      <div className="settings-layout">
        <aside className="settings-sidebar">
          <SettingsSearch
            query={query}
            onQueryChange={(next) => { setQuery(next); setActiveResult(0); }}
            results={results}
            activeResult={activeResult}
            onActiveResult={setActiveResult}
            searchRef={searchRef}
            onGoToSetting={goToSetting}
            onKeyDown={onSearchKeyDown}
          />
          <nav className="settings-nav" aria-label={t("设置分组", "Settings sections")}>
            {SECTIONS.filter((item) => item.id !== "plugins" || SHOW_PLUGIN_SETTINGS).map((item) => (
              <button key={item.id} className={section === item.id ? "on" : ""} aria-current={section === item.id ? "page" : undefined} onClick={() => selectSection(item.id)}>
                <SettingsIcon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>
        <main className="settings-body" ref={bodyRef} aria-label={t("设置", "Settings")} tabIndex={-1}>
          <div className="settings-content" key={section}>
            <header className="settings-page-heading">
              <h3>{currentSection.label}</h3>
              <p>{currentSection.description}</p>
            </header>

            {saveState === "error" ? (
              <div className="settings-save-error" role="alert">
                <span>{saveError}</span>
                <button className="settings-button" onClick={() => void persist(true)}>{t("重试保存", "Retry saving")}</button>
              </div>
            ) : null}

            {!view && section !== "plugins" && section !== "shortcuts" && section !== "import" ? (
              <div className="surface-state" role={loadError ? "alert" : "status"} aria-busy={!loadError}>
                <p className="surface-state-title">{loadError ? t("设置加载失败", "Settings could not be loaded") : t("正在加载设置…", "Loading settings…")}</p>
                {loadError ? <><p>{loadError}</p><button className="surface-state-action" onClick={() => { setLoadError(""); setLoadAttempt((attempt) => attempt + 1); }}>{t("重新加载设置", "Reload settings")}</button></> : null}
              </div>
            ) : null}

            {view && draft && section === "ai" ? (
              <>
                <ModelSettings view={view} draft={draft} updateDraft={updateDraft} onViewPatch={patchView} />

                <section className="settings-group" aria-labelledby="settings-agent-group">
                  <div className="settings-group-heading"><h4 id="settings-agent-group">Agent</h4><p>{t("这些默认值用于新任务，不会改变正在运行的任务。", "These defaults apply to new tasks; running tasks are not changed.")}</p></div>
                  <SettingRow id="settings-default-mode" title={t("默认模式", "Default mode")} description={t("对话模式只读；本地模式可操作本地文件与浏览器，登录、支付等终点动作按行为契约交给你处理。", "Chat mode is read-only; local mode can act on local files and the browser and hands sign-in, payment and similar end actions back to you.")}>
                    <SettingsSelect
                      id="settings-default-mode"
                      describedBy="settings-default-mode-description"
                      value={draft.defaultMode}
                      options={[
                        { value: "local", label: t("本地", "Local"), description: t("可操作本地文件与浏览器，登录、支付等终点动作交给你处理", "Can use local files and the browser; sign-in and payment are left to you") },
                        { value: "chat", label: t("对话（只读）", "Chat (read-only)"), description: t("问答与搜索，只读浏览网页", "Questions and search; browses pages read-only") },
                      ]}
                      onChange={(defaultMode) => updateDraft({ defaultMode }, true)}
                    />
                  </SettingRow>
                  <SettingRow id="settings-workspace" title={t("交付目录", "Deliverables folder")} description={t("Agent 生成的文件保存在这里。任务发起时，此目录路径会作为工作目录信息提供给所选模型。", "Files the agent produces are saved here. When a task starts, this folder is given to the chosen model as the working directory.")} stacked>
                    <div className="settings-directory-editor">
                      <input id="settings-workspace" aria-describedby="settings-workspace-description" value={draft.workspaceDir} spellCheck={false} onChange={(event) => updateDraft({ workspaceDir: event.target.value }, false, true)} onBlur={() => void persist(true)} onKeyDown={commitOnEnter} />
                      <button className="settings-button" onClick={() => void pickDirectory()} disabled={!!busy}>{busy === t("选择交付目录", "Choose the deliverables folder") ? t("正在选择…", "Choosing…") : t("选择目录…", "Choose folder…")}</button>
                    </div>
                    <NoticeText notice={notice} scope="directory" />
                  </SettingRow>
                  {!temporary ? <CompanionSettings /> : null}
                  <BackendSettings visible={visible} />
                  <SettingRow id="settings-external-cli" title={t("外部 Agent 命令行（pibrowser-cli）", "External agent CLI (pibrowser-cli)")} description={t("允许本地其他 Agent（Codex、Claude Code 等）通过命令行复用本浏览器的登录态执行网页任务，权限与面板本地任务相同。开启后会把 pibrowser-cli 启动器安装到 ~/.local/bin（Windows 为 %USERPROFILE%\\.local\\bin\\pibrowser-cli.cmd）；给外部 Agent 安装使用说明需运行一次 pibrowser-cli skill install。", "Lets other agents on this computer (Codex, Claude Code, …) drive this browser's logins over the CLI, with the same permissions as panel local tasks. Turning this on installs the pibrowser-cli launcher in ~/.local/bin (%USERPROFILE%\\.local\\bin\\pibrowser-cli.cmd on Windows); run pibrowser-cli skill install once to give those agents the usage skill.")} stacked>
                    <div className="settings-cli-row">
                      <SettingToggle id="settings-external-cli" checked={draft.externalAgentCli} onChange={(externalAgentCli) => updateDraft({ externalAgentCli }, true)} />
                      <div className="settings-cli-install">
                        <p className="settings-status-line">
                          {t("可执行文件：", "Command: ")}<code>{view.externalAgentCliInstall.path}</code>{view.externalAgentCliInstall.installed ? t("（已安装）", " (installed)") : t("（未安装）", " (not installed)")}
                        </p>
                        {view.externalAgentCliInstall.installed ? (
                          <p className="settings-status-line">{t("验证：", "Verify: ")}<code>{view.externalAgentCliInstall.verifyCommand}</code></p>
                        ) : null}
                        <p className="settings-status-line">{t("安装版默认开启：开启期间会在本地常驻一个只监听本地的控制面（unix socket / 命名管道，每次启动轮换令牌），同一用户下的其他进程可凭令牌驱动浏览器；关闭开关只停控制面，启动器保留。", "On by default in installed builds: while it is on, a local-only control plane keeps running (unix socket / named pipe, token rotated at every start), so other processes of the same user can drive the browser with that token; turning it off stops the control plane and keeps the launcher.")}</p>
                      </div>
                    </div>
                  </SettingRow>
                </section>
              </>
            ) : null}

            {view && draft && section === "appearance" ? (
              <>
                <section className="settings-group" aria-labelledby="settings-appearance-group">
                  <div className="settings-group-heading"><h4 id="settings-appearance-group">{t("外观", "Appearance")}</h4></div>
                  <SettingRow id="settings-theme" title={t("主题", "Theme")} description={t("主题选择会立即生效，并保存到本地。", "The theme takes effect at once and is saved on this computer.")}>
                    <SettingsSelect
                      id="settings-theme"
                      describedBy="settings-theme-description"
                      value={pendingTheme ?? view.theme}
                      options={[
                        { value: "system", label: t("跟随系统", "System") },
                        { value: "light", label: t("浅色", "Light") },
                        { value: "dark", label: t("深色", "Dark") },
                      ]}
                      onChange={(theme) => void changeTheme(theme)}
                    />
                  </SettingRow>
                  <p className="settings-inline-status" id="settings-theme-status" role="status">{themeStatus}</p>
                </section>
                <section className="settings-group" aria-labelledby="settings-browser-group">
                  <div className="settings-group-heading"><h4 id="settings-browser-group">{t("浏览器", "Browser")}</h4></div>
                  <SettingRow id="settings-tab-layout" title={t("标签页布局", "Tab layout")} description={t(`垂直布局下可按 ${MOD_SHIFT_KEY}L 折叠为图标栏。`, `In the vertical layout, ${MOD_SHIFT_KEY}L collapses it to an icon rail.`)}>
                    <SettingsSelect
                      id="settings-tab-layout"
                      describedBy="settings-tab-layout-description"
                      value={draft.tabLayout}
                      options={[
                        { value: "horizontal", label: t("水平标签栏", "Horizontal tab strip") },
                        { value: "vertical", label: t("垂直标签栏", "Vertical tab rail") },
                      ]}
                      onChange={(tabLayout) => updateDraft({ tabLayout }, true)}
                    />
                  </SettingRow>
                  <SettingRow id="settings-search-engine" title={t("默认搜索引擎", "Default search engine")} description={t("用于地址栏输入和新标签页的搜索。", "Used for searches from the address bar and the new tab page.")}>
                    <SettingsSelect
                      id="settings-search-engine"
                      describedBy="settings-search-engine-description"
                      value={draft.searchEngine}
                      options={[
                        { value: "google", label: "Google" },
                        { value: "duckduckgo", label: "DuckDuckGo" },
                        { value: "bing", label: "Bing" },
                      ]}
                      onChange={(searchEngine) => updateDraft({ searchEngine }, true)}
                    />
                  </SettingRow>
                  <SettingRow id="settings-full-urls" title={t("始终显示完整 URL", "Always show full URLs")} description={t("在地址栏中显示协议等完整网址，与「显示」菜单同步。", "Shows full addresses, including the scheme, in the address bar; in sync with the View menu.")}>
                    <SettingToggle id="settings-full-urls" checked={draft.alwaysShowFullUrls} onChange={(alwaysShowFullUrls) => updateDraft({ alwaysShowFullUrls }, true)} />
                  </SettingRow>
                  <SettingRow id="settings-warn-quit" title={t("退出前确认", "Warn before quitting")} description={t("退出应用、关闭最后一个窗口或最后一个标签页时要求确认。", "Asks for confirmation when quitting the app or closing the last window or tab.")}>
                    <SettingToggle id="settings-warn-quit" checked={draft.warnBeforeQuit} onChange={(warnBeforeQuit) => updateDraft({ warnBeforeQuit }, true)} />
                  </SettingRow>
                </section>
              </>
            ) : null}

            {view && draft && section === "privacy" ? (
              <>
                <section className="settings-group" aria-labelledby="settings-privacy-ai-group">
                  <div className="settings-group-heading"><h4 id="settings-privacy-ai-group">{t("AI 不可访问的网站", "Sites the AI cannot access")}</h4><p>{t("名单在对话和本地模式下都会生效。", "The list applies in both chat and local mode.")}</p></div>
                  <SettingRow id="settings-blocked-sites" title={t("域名名单", "Domain list")} description={t("每行一个域名，包含其子域名。Agent 不会打开或读取这些网站。", "One domain per line, subdomains included. The agent will not open or read these sites.")} stacked>
                    <textarea id="settings-blocked-sites" className="settings-textarea" aria-describedby="settings-blocked-sites-description" value={blockedText} onChange={(event) => {
                      const text = event.target.value;
                      setBlockedText(text);
                      updateDraft({ blockedSites: text.split("\n").map((site) => site.trim()).filter(Boolean) });
                    }} onBlur={() => void persist(true)} rows={5} placeholder={"bank.example.com\ninternal.example.com"} />
                  </SettingRow>
                </section>
                <section className="settings-group" aria-labelledby="settings-data-group">
                  <div className="settings-group-heading"><h4 id="settings-data-group">{t("浏览数据", "Browsing data")}</h4></div>
                  <SettingRow id="settings-clear-data" title={t("清除浏览数据", "Clear browsing data")} description={t("清除 Cookie、网站存储和缓存，所有网站将退出登录。任务历史与浏览历史会保留。", "Clears cookies, site storage and cache; all sites are signed out. Task history and browsing history are kept.")}>
                    <button ref={clearTriggerRef} id="settings-clear-data" aria-describedby="settings-clear-data-description" className="settings-button danger" onClick={() => setConfirmClear(true)} disabled={!!busy}>{busy === t("清除浏览数据", "Clear browsing data") ? t("正在清除…", "Clearing…") : t("清除浏览数据", "Clear browsing data")}</button>
                  </SettingRow>
                  {confirmClear ? (
                    <div className="settings-confirm" role="group" aria-labelledby="settings-clear-confirm-title">
                      <p id="settings-clear-confirm-title"><strong>{t("确定清除浏览数据？", "Clear browsing data?")}</strong><br />{t("此操作无法撤销，所有网站都会退出登录。", "This cannot be undone; all sites are signed out.")}</p>
                      <div className="settings-confirm-actions">
                        <button ref={cancelClearRef} className="settings-button" onClick={() => { setConfirmClear(false); clearTriggerRef.current?.focus({ preventScroll: true }); }}>{t("取消", "Cancel")}</button>
                        <button className="settings-button danger-filled" onClick={() => void clearBrowsingData()} disabled={!!busy}>{busy === t("清除浏览数据", "Clear browsing data") ? t("正在清除…", "Clearing…") : t("确认清除", "Clear")}</button>
                      </div>
                    </div>
                  ) : null}
                  <NoticeText notice={notice} scope="privacy" />
                </section>
              </>
            ) : null}

            {section === "import" ? <ChromeImportSettings lastImport={view?.lastChromeImport ?? null} /> : null}

            {section === "plugins" ? (
              <div className="settings-plugin-list" id="settings-plugins" tabIndex={-1}>
                {productPluginOptions.length > 0 ? (
                  <section className="settings-group" aria-labelledby="settings-plugins-heading">
                    <div className="settings-group-heading"><h4 id="settings-plugins-heading">{t("内置可选插件", "Optional built-in plugins")}</h4><p>{t("开关仅影响当前窗口，不改变标签和任务数据。", "Switches affect only this window; tabs and task data are not changed.")}</p></div>
                    {productPluginOptions.map(({ id, label, description, enabled, toggle }) => (
                      <SettingRow key={id} id={`settings-plugin-${id}`} title={label} description={description}>
                        <SettingToggle id={`settings-plugin-${id}`} checked={enabled} onChange={toggle} />
                      </SettingRow>
                    ))}
                  </section>
                ) : null}
                <PluginSettings />
              </div>
            ) : null}

            {section === "shortcuts" ? (
              <section className="settings-group shortcuts-group" aria-labelledby="settings-shortcuts-group">
                <div className="settings-group-heading"><h4 id="settings-shortcuts-group">{t("键盘快捷键", "Keyboard shortcuts")}</h4><p>{t("使用设置搜索可按操作名称快速定位。", "Use settings search to find an action by name.")}</p></div>
                <table className="shortcut-table" aria-label={t("浏览器快捷键参考", "Browser shortcut reference")}>
                  <tbody>
                    {SHORTCUTS.map(([keys, description], index) => (
                      <tr key={keys} id={`settings-shortcut-${index}`} tabIndex={-1}>
                        <th scope="row">{description}</th>
                        <td><kbd>{keys}</kbd></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ) : null}
          </div>
        </main>
      </div>
    </div>
  );
}
