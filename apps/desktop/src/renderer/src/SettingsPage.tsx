import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AppSettingsUpdate, AppSettingsView, ThemePreference } from "../../shared/ipc";

import { ModelSettings, type ModelSettingsDraft } from "./ModelSettings";
import { SettingRow } from "./SettingRow";
import { SettingsSelect } from "./SettingsSelect";
import { PluginSettings } from "./installed-plugin-ui/PluginUi";
import { ChromeExtensionSettings } from "./ChromeExtensions";
import { ChromeImportSettings } from "./ChromeImportSettings";

type Section = "ai" | "appearance" | "privacy" | "import" | "shortcuts" | "plugins";
/** Another part of the shell asks the page to open on one section; `sequence` tells a new request from one already handled. */
export type SettingsSectionRequest = { sequence: number; section: "plugins" | "import" };
type SaveState = "saved" | "dirty" | "saving" | "error";
type Notice = { scope: "directory" | "privacy"; tone: "success" | "error"; text: string };
type SearchItem = { target: string; section: Section; title: string; detail: string; keywords: string };

const SECTIONS: Array<{ id: Section; label: string; description: string; icon: string }> = [
  { id: "ai", label: "AI 与 Agent", description: "配置模型、API Key 和 Agent 的默认行为。", icon: "sparkles" },
  { id: "appearance", label: "外观与行为", description: "调整浏览器外观、标签布局和搜索方式。", icon: "appearance" },
  { id: "privacy", label: "隐私与安全", description: "管理 Agent 的网站访问范围和本机浏览数据。", icon: "shield" },
  { id: "import", label: "从 Chrome 导入", description: "把 Chrome 的书签、历史记录、扩展和登录状态带到 PI 浏览器。", icon: "import" },
  { id: "shortcuts", label: "快捷键与手势", description: "查找浏览器和 Agent 面板的键盘快捷键。", icon: "keyboard" },
  { id: "plugins", label: "插件", description: "管理内置功能开关与本地开发者插件。", icon: "puzzle" },
];

/** Read-only shortcut reference (matrix S1); the source of truth is the app menu + matrix C9/D3/E2. */
const SHORTCUTS: Array<[string, string]> = [
  ["⌘T / ⌘W", "新建标签 / 关闭标签"],
  ["⇧⌘T", "恢复最近关闭的标签"],
  ["⌘1–⌘8 / ⌘9", "选择第 n 个标签 / 最后一个标签"],
  ["⌃⇥ / ⌃⇧⇥", "切换到下一个 / 上一个标签"],
  ["⌘L", "聚焦地址栏"],
  ["⌘,", "打开设置"],
  ["⌘⇧L", "折叠标签栏（垂直布局）"],
  ["⌘\\", "显示 / 隐藏 Agent 面板"],
  ["⌘F / ⌘G", "页内查找 / 下一个匹配"],
  ["⌘D / ⇧⌘B", "收藏当前页 / 显示书签栏"],
  ["⌘Y / ⌘⇧J", "历史记录 / 下载内容"],
  ["⌘P", "打印"],
  ["⌘R / ⇧⌘R", "刷新 / 硬刷新"],
  ["⌘[ / ⌘]", "后退 / 前进"],
  ["⌘+ / ⌘- / ⌘0", "放大 / 缩小 / 实际大小"],
];

const SEARCH_ITEMS: SearchItem[] = [
  { target: "settings-provider", section: "ai", title: "模型与供应商", detail: "从内置目录选择或添加自定义端点", keywords: "provider 模型 供应商 deepseek openai anthropic google groq 目录" },
  { target: "settings-model", section: "ai", title: "模型", detail: "搜索并选择对话使用的模型", keywords: "model 模型 上下文 推理 图像 搜索" },
  { target: "settings-api-key", section: "ai", title: "API Key", detail: "按供应商加密保存密钥", keywords: "key 密钥 钥匙串 api token 密码" },
  { target: "settings-custom-providers", section: "ai", title: "自定义供应商", detail: "添加 OpenAI / Anthropic 兼容端点", keywords: "custom baseUrl base url 端点 endpoint openai anthropic 兼容 自定义 添加 删除 编辑" },
  { target: "settings-default-mode", section: "ai", title: "Agent 默认模式", detail: "对话（只读）或本机模式", keywords: "agent mode 对话 本机 权限" },
  { target: "settings-workspace", section: "ai", title: "交付目录", detail: "选择任务产物的保存位置", keywords: "workspace 文件夹 路径 下载 交付" },
  { target: "settings-theme", section: "appearance", title: "主题", detail: "跟随系统、浅色或深色", keywords: "theme dark light 深色 浅色 外观" },
  { target: "settings-tab-layout", section: "appearance", title: "标签页布局", detail: "水平标签栏或垂直标签栏", keywords: "tabs 水平 垂直 标签" },
  { target: "settings-search-engine", section: "appearance", title: "默认搜索引擎", detail: "Google、DuckDuckGo 或 Bing", keywords: "search google bing 搜索" },
  { target: "settings-full-urls", section: "appearance", title: "显示完整 URL", detail: "在地址栏中始终显示完整网址", keywords: "url 地址栏 网址" },
  { target: "settings-warn-quit", section: "appearance", title: "退出前确认", detail: "按 ⌘Q 退出时显示确认", keywords: "quit 关闭 退出 确认" },
  { target: "settings-blocked-sites", section: "privacy", title: "AI 不可访问的网站", detail: "按域名禁止 Agent 打开或读取网站", keywords: "blocked 域名 网站 权限 隐私 安全" },
  { target: "settings-clear-data", section: "privacy", title: "清除浏览数据", detail: "清除网站登录状态、存储与缓存", keywords: "cookie cache 登录 缓存 删除 清除" },
  { target: "settings-chrome-import-profile", section: "import", title: "从 Chrome 导入", detail: "导入书签、历史记录、扩展和登录状态", keywords: "chrome import 导入 书签 历史 扩展 迁移 bookmarks history" },
  { target: "settings-plugins", section: "plugins", title: "插件管理", detail: "内置可选插件与本地开发者插件", keywords: "plugin extension 插件 扩展" },
  { target: "settings-chrome-extensions", section: "plugins", title: "Chrome 扩展", detail: "安装、启用、停用或移除 Chrome 扩展", keywords: "chrome extension 扩展 商店 广告 翻译" },
];

function editableSettings(view: AppSettingsView): ModelSettingsDraft {
  return {
    defaultMode: view.defaultMode,
    workspaceDir: view.workspaceDir,
    blockedSites: [...view.blockedSites],
    warnBeforeQuit: view.warnBeforeQuit,
    searchEngine: view.searchEngine,
    alwaysShowFullUrls: view.alwaysShowFullUrls,
    tabLayout: view.tabLayout,
    selectedModel: { ...view.selectedModel },
    modelByProvider: { ...view.modelByProvider },
    customProviders: view.customProviders.map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model })) })),
  };
}

function validationMessage(settings: ModelSettingsDraft): string {
  if (!settings.selectedModel.providerId.trim() || !settings.selectedModel.modelId.trim()) return "请先选择供应商和模型。";
  if (settings.selectedModel.providerId.startsWith("custom") && !settings.customProviders.some((provider) => provider.id === settings.selectedModel.providerId)) {
    return "所选自定义供应商不存在，请重新选择供应商。";
  }
  if (!settings.workspaceDir.trim()) return "交付目录不能为空。";
  return "";
}

function SettingsIcon({ name }: { name: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === "sparkles" ? <><path d="m12 3 1.4 4.1L17.5 8.5l-4.1 1.4L12 14l-1.4-4.1-4.1-1.4 4.1-1.4L12 3Z" /><path d="m18.5 14 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" /><path d="m5 14 .7 1.8 1.8.7-1.8.7L5 19l-.7-1.8-1.8-.7 1.8-.7L5 14Z" /></> : null}
      {name === "appearance" ? <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17V3.5Z" fill="currentColor" stroke="none" /></> : null}
      {name === "shield" ? <><path d="M12 3 5 6v5c0 4.6 2.9 8 7 10 4.1-2 7-5.4 7-10V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></> : null}
      {name === "keyboard" ? <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M18 10h.01M7 14h.01M10 14h7" /></> : null}
      {name === "puzzle" ? <path d="M9 4.5a2 2 0 0 1 4 0V6h3.5A1.5 1.5 0 0 1 18 7.5V11h-1.5a2 2 0 0 0 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9V4.5Z" /> : null}
      {name === "search" ? <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 4 4" /></> : null}
      {name === "close" ? <path d="m6 6 12 12M18 6 6 18" /> : null}
      {name === "eye" ? <><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.5" /></> : null}
      {name === "eye-off" ? <><path d="m4 4 16 16M10 6.2c.6-.1 1.3-.2 2-.2 6 0 9.5 6 9.5 6a17 17 0 0 1-2.2 2.8M6.2 7.3A16 16 0 0 0 2.5 12s3.5 6 9.5 6c1.4 0 2.6-.3 3.7-.8M9.8 9.8a3 3 0 0 0 4.4 4.4" /></> : null}
      {name === "import" ? <><path d="M12 4v10" /><path d="m8 10 4 4 4-4" /><path d="M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" /></> : null}
    </svg>
  );
}

function SettingToggle({ id, checked, onChange, disabled = false }: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <input
      id={id}
      className="settings-switch"
      type="checkbox"
      role="switch"
      checked={checked}
      disabled={disabled}
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-description`}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

function NoticeText({ notice, scope }: { notice: Notice | null; scope: Notice["scope"] }) {
  if (!notice || notice.scope !== scope) return null;
  return <p className={`settings-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</p>;
}

// The settings tab is drawn by the shell. Preferences apply immediately; text fields commit on
// blur/Enter or when the user leaves the tab.
export function SettingsPage({ tabId, visible, productPluginOptions, sectionRequest }: {
  tabId: string;
  visible: boolean;
  /** Undefined when no other surface asked for a section; then the page opens on the first one. */
  sectionRequest?: SettingsSectionRequest;
  productPluginOptions: readonly { id: string; label: string; description: string; enabled: boolean; toggle: () => void }[];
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
      if (active) setLoadError("设置加载失败，请重试。插件和快捷键仍可查看。");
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
            setSaveError("设置保存失败，修改仍保留在当前页面。请重试。");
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

  const updateDraft = (patch: Partial<AppSettingsUpdate>, saveImmediately = false) => {
    if (!draftRef.current) return;
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    setSaveState("dirty");
    setSaveError("");
    if (saveImmediately) void persist();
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
      setNotice({ scope, tone: "error", text: `${label}失败，请重试。输入和现有设置已保留。` });
    } finally {
      actionPending.current = false;
      setBusy("");
    }
  };

  const changeTheme = async (theme: ThemePreference) => {
    const request = ++themeRequest.current;
    setPendingTheme(theme);
    setThemeStatus("正在保存主题…");
    try {
      await window.piBrowser.settings.setTheme(theme);
      if (request === themeRequest.current) setThemeStatus("主题已保存到本机。");
    } catch {
      if (request === themeRequest.current) setThemeStatus("主题切换失败，请重新选择。");
    } finally {
      if (request === themeRequest.current) setPendingTheme(null);
    }
  };

  // Key storage changes made inside the model section flow back into the page-level view state.
  const patchView = useCallback((patch: Partial<AppSettingsView>) => {
    setView((current) => current ? { ...current, ...patch } : current);
  }, []);

  const pickDirectory = () => runAction("directory", "选择交付目录", async () => {
    const originalDir = draftRef.current?.workspaceDir;
    const directory = await window.piBrowser.settings.pickDirectory();
    if (directory && draftRef.current?.workspaceDir === originalDir) updateDraft({ workspaceDir: directory }, true);
  });

  const clearBrowsingData = () => runAction("privacy", "清除浏览数据", async () => {
    await window.piBrowser.settings.clearBrowsingData();
    setConfirmClear(false);
    setNotice({ scope: "privacy", tone: "success", text: "浏览数据已清除，网站登录状态已移除。" });
    requestAnimationFrame(() => clearTriggerRef.current?.focus({ preventScroll: true }));
  });

  const searchItems = useMemo(() => [
    ...SEARCH_ITEMS,
    ...SHORTCUTS.map(([keys, title], index): SearchItem => ({
      target: `settings-shortcut-${index}`,
      section: "shortcuts",
      title,
      detail: keys,
      keywords: `${keys} 快捷键 keyboard shortcut`,
    })),
  ], []);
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
    setSection(item.section);
    setQuery("");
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
  const saveText = saveState === "saving" ? "正在保存…" : saveState === "dirty" ? "有未保存的更改" : saveState === "error" ? "设置未保存" : "所有更改已保存";

  return (
    <div className="settings" hidden={!visible} onKeyDown={onSurfaceKeyDown}>
      <header className="settings-head">
        <h1 id="settings-title">设置</h1>
        <span className={`settings-save-state ${saveState}`} role="status" aria-live="polite">{saveText}</span>
      </header>
      <div className="settings-layout">
        <aside className="settings-sidebar">
          <div className="settings-search">
            <div className="settings-search-field">
              <SettingsIcon name="search" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                placeholder="搜索设置"
                aria-label="搜索设置"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={Boolean(query)}
                aria-controls="settings-search-results"
                aria-activedescendant={query && results[activeResult] ? `settings-result-${activeResult}` : undefined}
                onChange={(event) => { setQuery(event.target.value); setActiveResult(0); }}
                onKeyDown={onSearchKeyDown}
              />
              {query ? <button className="settings-search-clear" aria-label="清除设置搜索" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><SettingsIcon name="close" /></button> : null}
            </div>
            {query ? (
              <div className="settings-search-results" id="settings-search-results" role="listbox" aria-label="设置搜索结果">
                {results.length ? results.map((item, index) => (
                  <button
                    id={`settings-result-${index}`}
                    key={`${item.section}-${item.target}`}
                    role="option"
                    aria-selected={activeResult === index}
                    className={activeResult === index ? "active" : ""}
                    onMouseEnter={() => setActiveResult(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => goToSetting(item)}
                  >
                    <strong>{item.title}</strong>
                    <span>{SECTIONS.find((entry) => entry.id === item.section)?.label} · {item.detail}</span>
                  </button>
                )) : <p className="settings-search-empty">未找到与“{query}”匹配的设置</p>}
              </div>
            ) : null}
          </div>
          <nav className="settings-nav" aria-label="设置分组">
            {SECTIONS.map((item) => (
              <button key={item.id} className={section === item.id ? "on" : ""} aria-current={section === item.id ? "page" : undefined} onClick={() => selectSection(item.id)}>
                <SettingsIcon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>
        <main className="settings-body" ref={bodyRef} aria-labelledby="settings-title" tabIndex={-1}>
          <div className="settings-content" key={section}>
            <header className="settings-page-heading">
              <h3>{currentSection.label}</h3>
              <p>{currentSection.description}</p>
            </header>

            {saveState === "error" ? (
              <div className="settings-save-error" role="alert">
                <span>{saveError}</span>
                <button className="settings-button" onClick={() => void persist(true)}>重试保存</button>
              </div>
            ) : null}

            {!view && section !== "plugins" && section !== "shortcuts" && section !== "import" ? (
              <div className="surface-state" role={loadError ? "alert" : "status"} aria-busy={!loadError}>
                <p className="surface-state-title">{loadError ? "设置加载失败" : "正在加载设置…"}</p>
                {loadError ? <><p>{loadError}</p><button className="surface-state-action" onClick={() => { setLoadError(""); setLoadAttempt((attempt) => attempt + 1); }}>重新加载设置</button></> : null}
              </div>
            ) : null}

            {view && draft && section === "ai" ? (
              <>
                <ModelSettings view={view} draft={draft} updateDraft={updateDraft} onViewPatch={patchView} />

                <section className="settings-group" aria-labelledby="settings-agent-group">
                  <div className="settings-group-heading"><h4 id="settings-agent-group">Agent</h4><p>这些默认值用于新任务，不会改变正在运行的任务。</p></div>
                  <SettingRow id="settings-default-mode" title="默认模式" description="对话模式只读；本机模式仍保留登录、支付和破坏性操作等终点动作限制。">
                    <SettingsSelect
                      id="settings-default-mode"
                      describedBy="settings-default-mode-description"
                      value={draft.defaultMode}
                      options={[
                        { value: "chat", label: "对话（只读）", description: "问答与搜索，只读浏览网页" },
                        { value: "local", label: "本机", description: "可操作本机文件与浏览器，终点动作仍会拦截" },
                      ]}
                      onChange={(defaultMode) => updateDraft({ defaultMode }, true)}
                    />
                  </SettingRow>
                  <SettingRow id="settings-workspace" title="交付目录" description="Agent 生成的文件保存在这里。任务发起时，此目录路径会作为工作目录信息提供给所选模型。" stacked>
                    <div className="settings-directory-editor">
                      <input id="settings-workspace" aria-describedby="settings-workspace-description" value={draft.workspaceDir} spellCheck={false} onChange={(event) => updateDraft({ workspaceDir: event.target.value })} onBlur={() => void persist(true)} onKeyDown={commitOnEnter} />
                      <button className="settings-button" onClick={() => void pickDirectory()} disabled={!!busy}>{busy === "选择交付目录" ? "正在选择…" : "选择目录…"}</button>
                    </div>
                    <NoticeText notice={notice} scope="directory" />
                  </SettingRow>
                </section>
              </>
            ) : null}

            {view && draft && section === "appearance" ? (
              <>
                <section className="settings-group" aria-labelledby="settings-appearance-group">
                  <div className="settings-group-heading"><h4 id="settings-appearance-group">外观</h4></div>
                  <SettingRow id="settings-theme" title="主题" description="主题选择会立即生效，并保存到本机。">
                    <SettingsSelect
                      id="settings-theme"
                      describedBy="settings-theme-description"
                      value={pendingTheme ?? view.theme}
                      options={[
                        { value: "system", label: "跟随系统" },
                        { value: "light", label: "浅色" },
                        { value: "dark", label: "深色" },
                      ]}
                      onChange={(theme) => void changeTheme(theme)}
                    />
                  </SettingRow>
                  <p className="settings-inline-status" id="settings-theme-status" role="status">{themeStatus}</p>
                </section>
                <section className="settings-group" aria-labelledby="settings-browser-group">
                  <div className="settings-group-heading"><h4 id="settings-browser-group">浏览器</h4></div>
                  <SettingRow id="settings-tab-layout" title="标签页布局" description="垂直布局下可按 ⌘⇧L 折叠为图标栏。">
                    <SettingsSelect
                      id="settings-tab-layout"
                      describedBy="settings-tab-layout-description"
                      value={draft.tabLayout}
                      options={[
                        { value: "horizontal", label: "水平标签栏" },
                        { value: "vertical", label: "垂直标签栏" },
                      ]}
                      onChange={(tabLayout) => updateDraft({ tabLayout }, true)}
                    />
                  </SettingRow>
                  <SettingRow id="settings-search-engine" title="默认搜索引擎" description="用于地址栏输入和新标签页的搜索。">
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
                  <SettingRow id="settings-full-urls" title="始终显示完整 URL" description="在地址栏中显示协议等完整网址，与「显示」菜单同步。">
                    <SettingToggle id="settings-full-urls" checked={draft.alwaysShowFullUrls} onChange={(alwaysShowFullUrls) => updateDraft({ alwaysShowFullUrls }, true)} />
                  </SettingRow>
                  <SettingRow id="settings-warn-quit" title="退出前确认" description="按 ⌘Q 时显示确认框，与「显示」菜单中的选项同步。">
                    <SettingToggle id="settings-warn-quit" checked={draft.warnBeforeQuit} onChange={(warnBeforeQuit) => updateDraft({ warnBeforeQuit }, true)} />
                  </SettingRow>
                </section>
              </>
            ) : null}

            {view && draft && section === "privacy" ? (
              <>
                <section className="settings-group" aria-labelledby="settings-privacy-ai-group">
                  <div className="settings-group-heading"><h4 id="settings-privacy-ai-group">AI 不可访问的网站</h4><p>名单在对话和本机模式下都会生效。</p></div>
                  <SettingRow id="settings-blocked-sites" title="域名名单" description="每行一个域名，包含其子域名。Agent 不会打开或读取这些网站。" stacked>
                    <textarea id="settings-blocked-sites" className="settings-textarea" aria-describedby="settings-blocked-sites-description" value={blockedText} onChange={(event) => {
                      const text = event.target.value;
                      setBlockedText(text);
                      updateDraft({ blockedSites: text.split("\n").map((site) => site.trim()).filter(Boolean) });
                    }} onBlur={() => void persist(true)} rows={5} placeholder={"bank.example.com\ninternal.example.com"} />
                  </SettingRow>
                </section>
                <section className="settings-group" aria-labelledby="settings-data-group">
                  <div className="settings-group-heading"><h4 id="settings-data-group">浏览数据</h4></div>
                  <SettingRow id="settings-clear-data" title="清除浏览数据" description="清除 Cookie、网站存储和缓存，所有网站将退出登录。任务历史与浏览历史会保留。">
                    <button ref={clearTriggerRef} id="settings-clear-data" aria-describedby="settings-clear-data-description" className="settings-button danger" onClick={() => setConfirmClear(true)} disabled={!!busy}>{busy === "清除浏览数据" ? "正在清除…" : "清除浏览数据"}</button>
                  </SettingRow>
                  {confirmClear ? (
                    <div className="settings-confirm" role="group" aria-labelledby="settings-clear-confirm-title">
                      <p id="settings-clear-confirm-title"><strong>确定清除浏览数据？</strong><br />此操作无法撤销，所有网站都会退出登录。</p>
                      <div className="settings-confirm-actions">
                        <button ref={cancelClearRef} className="settings-button" onClick={() => { setConfirmClear(false); clearTriggerRef.current?.focus({ preventScroll: true }); }}>取消</button>
                        <button className="settings-button danger-filled" onClick={() => void clearBrowsingData()} disabled={!!busy}>{busy === "清除浏览数据" ? "正在清除…" : "确认清除"}</button>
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
                <ChromeExtensionSettings />
                {productPluginOptions.length > 0 ? (
                  <section className="settings-group" aria-labelledby="settings-plugins-heading">
                    <div className="settings-group-heading"><h4 id="settings-plugins-heading">内置可选插件</h4><p>开关仅影响当前窗口，不改变标签和任务数据。</p></div>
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
                <div className="settings-group-heading"><h4 id="settings-shortcuts-group">键盘快捷键</h4><p>使用设置搜索可按操作名称快速定位。</p></div>
                <table className="shortcut-table" aria-label="浏览器快捷键参考">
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
