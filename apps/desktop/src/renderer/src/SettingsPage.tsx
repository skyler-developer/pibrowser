import { t } from "./ui-text";
import { DOWNLOADS_SHORTCUT, HISTORY_SHORTCUT, MOD_KEY, MOD_SHIFT_KEY, SHIFT_MOD_KEY, TAB_CYCLE_KEYS } from "./platform";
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

type Section = "ai" | "appearance" | "privacy" | "import" | "shortcuts" | "plugins";
/** 插件设置暂时不展示（2026-12-28 用户要求）：插件实现的 UI 体验差，待优化。恢复展示时改回 true。 */
const SHOW_PLUGIN_SETTINGS = false;
/** A typed edit saves itself after a short pause, so no field needs an explicit commit. */
const AUTO_SAVE_DELAY_MS = 600;
/** Another part of the shell asks the page to open on one section; `sequence` tells a new request from one already handled. */
export type SettingsSectionRequest = { sequence: number; section: "import" };
type SaveState = "saved" | "dirty" | "saving" | "error";
type Notice = { scope: "directory" | "privacy"; tone: "success" | "error"; text: string };
/** A result either scrolls to a setting in a section or leaves the page through `open`. */
type SearchItem = { title: string; detail: string; keywords: string } & (
  | { target: string; section: Section; open?: undefined }
  | { target?: undefined; section?: undefined; open: () => void; label: string }
);

const SECTIONS: Array<{ id: Section; label: string; description: string; icon: string }> = [
  { id: "ai", label: t("AI 与 Agent", "AI and agent"), description: t("配置模型、API Key 和 Agent 的默认行为。", "Configure models, API keys and the agent's defaults."), icon: "sparkles" },
  { id: "appearance", label: t("外观与行为", "Appearance and behavior"), description: t("调整浏览器外观、标签布局和搜索方式。", "Adjust the browser's appearance, tab layout and search."), icon: "appearance" },
  { id: "privacy", label: t("隐私与安全", "Privacy and security"), description: t("管理 Agent 的网站访问范围和本机浏览数据。", "Manage which sites the agent may use and this computer's browsing data."), icon: "shield" },
  { id: "import", label: t("从 Chrome 导入", "Import from Chrome"), description: t("把 Chrome 的书签、历史记录、扩展和登录状态带到 PI 浏览器。", "Bring Chrome's bookmarks, history, extensions and logins to PI Browser."), icon: "import" },
  { id: "shortcuts", label: t("快捷键与手势", "Shortcuts and gestures"), description: t("查找浏览器和 Agent 面板的键盘快捷键。", "Look up the keyboard shortcuts of the browser and the agent panel."), icon: "keyboard" },
  { id: "plugins", label: t("插件", "Plugins"), description: t("管理内置功能开关与本地开发者插件。", "Manage built-in feature switches and local developer plugins."), icon: "puzzle" },
];

/** Read-only shortcut reference (matrix S1); the source of truth is the app menu + matrix C9/D3/E2. */
const SHORTCUTS: Array<[string, string]> = [
  [`${MOD_KEY}T / ${MOD_KEY}W`, t("新建标签 / 关闭标签", "New tab / close tab")],
  [`${SHIFT_MOD_KEY}T`, t("恢复最近关闭的标签", "Reopen the last closed tab")],
  [`${MOD_KEY}1–${MOD_KEY}8 / ${MOD_KEY}9`, t("选择第 n 个标签 / 最后一个标签", "Select the nth tab / the last tab")],
  [TAB_CYCLE_KEYS, t("切换到下一个 / 上一个标签", "Switch to the next / previous tab")],
  [`${MOD_KEY}L`, t("聚焦地址栏", "Focus the address bar")],
  [`${MOD_KEY},`, t("打开设置", "Open settings")],
  [`${MOD_SHIFT_KEY}L`, t("折叠标签栏（垂直布局）", "Collapse the tab rail (vertical layout)")],
  [`${MOD_KEY}\\`, t("显示 / 隐藏 Agent 面板", "Show / hide the agent panel")],
  [`${MOD_KEY}F / ${MOD_KEY}G`, t("页内查找 / 下一个匹配", "Find in page / next match")],
  [`${MOD_KEY}D / ${SHIFT_MOD_KEY}B`, t("收藏当前页 / 显示书签栏", "Bookmark this page / show the bookmarks bar")],
  [`${HISTORY_SHORTCUT.text} / ${DOWNLOADS_SHORTCUT.text}`, t("历史记录 / 下载内容", "History / downloads")],
  [`${MOD_KEY}P`, t("打印", "Print")],
  [`${MOD_KEY}R / ${SHIFT_MOD_KEY}R`, t("刷新 / 硬刷新", "Reload / hard reload")],
  [`${MOD_KEY}[ / ${MOD_KEY}]`, t("后退 / 前进", "Back / forward")],
  [`${MOD_KEY}+ / ${MOD_KEY}- / ${MOD_KEY}0`, t("放大 / 缩小 / 实际大小", "Zoom in / zoom out / actual size")],
];

const SEARCH_ITEMS: SearchItem[] = [
  { target: "settings-provider", section: "ai", title: t("模型与供应商", "Models and providers"), detail: t("从内置目录选择或添加自定义端点", "Choose from the built-in catalog or add a custom endpoint"), keywords: "provider 模型 供应商 deepseek openai anthropic google groq 目录" },
  { target: "settings-model", section: "ai", title: t("模型", "Model"), detail: t("搜索并选择对话使用的模型", "Search for and choose the model used for chats"), keywords: "model 模型 上下文 推理 图像 搜索" },
  { target: "settings-api-key", section: "ai", title: "API Key", detail: t("按供应商加密保存密钥", "Keys are encrypted and saved per provider"), keywords: "key 密钥 钥匙串 api token 密码" },
  { target: "settings-custom-providers", section: "ai", title: t("自定义供应商", "Custom providers"), detail: t("添加 OpenAI / Anthropic 兼容端点", "Add an OpenAI / Anthropic compatible endpoint"), keywords: "custom baseUrl base url 端点 endpoint openai anthropic 兼容 自定义 添加 删除 编辑" },
  { target: "settings-default-mode", section: "ai", title: t("Agent 默认模式", "Default agent mode"), detail: t("本机或对话（只读）模式", "Local or chat (read-only) mode"), keywords: "agent mode 对话 本机 权限" },
  { target: "settings-agent-backends", section: "ai", title: t("Agent 后端", "Agent backends"), detail: t("连接本机的 Codex、Claude Code 等 Agent CLI", "Connect local agent CLIs such as Codex and Claude Code"), keywords: "agent backend 后端 codex claude code cli 外部 连接" },
  { target: "settings-workspace", section: "ai", title: t("交付目录", "Deliverables folder"), detail: t("选择任务产物的保存位置", "Choose where task deliverables are saved"), keywords: "workspace 文件夹 路径 下载 交付" },
  { target: "settings-mobile-endpoint", section: "ai", title: t("手机连接", "Mobile connection"), detail: t("配对手机并管理已授权的设备", "Pair a phone and manage authorized devices"), keywords: "phone mobile tailscale relay 移动端 手机 配对 远程 中继" },
  { target: "settings-theme", section: "appearance", title: t("主题", "Theme"), detail: t("跟随系统、浅色或深色", "System, light or dark"), keywords: "theme dark light 深色 浅色 外观" },
  { target: "settings-tab-layout", section: "appearance", title: t("标签页布局", "Tab layout"), detail: t("水平标签栏或垂直标签栏", "Horizontal or vertical tabs"), keywords: "tabs 水平 垂直 标签" },
  { target: "settings-search-engine", section: "appearance", title: t("默认搜索引擎", "Default search engine"), detail: t("Google、DuckDuckGo 或 Bing", "Google, DuckDuckGo or Bing"), keywords: "search google bing 搜索" },
  { target: "settings-full-urls", section: "appearance", title: t("显示完整 URL", "Show full URLs"), detail: t("在地址栏中始终显示完整网址", "Always show full addresses in the address bar"), keywords: "url 地址栏 网址" },
  { target: "settings-warn-quit", section: "appearance", title: t("退出前确认", "Warn before quitting"), detail: t("退出应用前要求确认", "Ask for confirmation before quitting the app"), keywords: "quit 关闭 退出 确认" },
  { target: "settings-blocked-sites", section: "privacy", title: t("AI 不可访问的网站", "Sites the AI cannot access"), detail: t("按域名禁止 Agent 打开或读取网站", "Block the agent from opening or reading sites by domain"), keywords: "blocked 域名 网站 权限 隐私 安全" },
  { target: "settings-clear-data", section: "privacy", title: t("清除浏览数据", "Clear browsing data"), detail: t("清除网站登录状态、存储与缓存", "Clear site logins, storage and cache"), keywords: "cookie cache 登录 缓存 删除 清除" },
  { target: "settings-chrome-import-profile", section: "import", title: t("从 Chrome 导入", "Import from Chrome"), detail: t("导入书签、历史记录、扩展和登录状态", "Import bookmarks, history, extensions and logins"), keywords: "chrome import 导入 书签 历史 扩展 迁移 bookmarks history" },
  { target: "settings-plugins", section: "plugins", title: t("插件管理", "Manage plugins"), detail: t("内置可选插件与本地开发者插件", "Optional built-in plugins and local developer plugins"), keywords: "plugin 插件" },
];

function editableSettings(view: AppSettingsView): ModelSettingsDraft {
  return {
    defaultMode: view.defaultMode,
    workspaceDir: view.workspaceDir,
    blockedSites: [...view.blockedSites],
    warnBeforeQuit: view.warnBeforeQuit,
    externalAgentCli: view.externalAgentCli,
    searchEngine: view.searchEngine,
    alwaysShowFullUrls: view.alwaysShowFullUrls,
    tabLayout: view.tabLayout,
    selectedModel: { ...view.selectedModel },
    modelByProvider: { ...view.modelByProvider },
    customProviders: view.customProviders.map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model })) })),
  };
}

function validationMessage(settings: ModelSettingsDraft): string {
  if (!settings.selectedModel.providerId.trim() || !settings.selectedModel.modelId.trim()) return t("请先选择供应商和模型。", "Choose a provider and a model first.");
  if (settings.selectedModel.providerId.startsWith("custom") && !settings.customProviders.some((provider) => provider.id === settings.selectedModel.providerId)) {
    return t("所选自定义供应商不存在，请重新选择供应商。", "The chosen custom provider no longer exists. Choose a provider again.");
  }
  if (!settings.workspaceDir.trim()) return t("交付目录不能为空。", "The deliverables folder cannot be empty.");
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
      if (request === themeRequest.current) setThemeStatus(t("主题已保存到本机。", "Theme saved on this computer."));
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
                onChange={(event) => { setQuery(event.target.value); setActiveResult(0); }}
                onKeyDown={onSearchKeyDown}
              />
              {query ? <button className="settings-search-clear" aria-label={t("清除设置搜索", "Clear settings search")} onClick={() => { setQuery(""); searchRef.current?.focus(); }}><SettingsIcon name="close" /></button> : null}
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
                    onMouseEnter={() => setActiveResult(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => goToSetting(item)}
                  >
                    <strong>{item.title}</strong>
                    <span>{item.open ? item.label : `${SECTIONS.find((entry) => entry.id === item.section)?.label} · ${item.detail}`}</span>
                  </button>
                )) : <p className="settings-search-empty">{t(`未找到与“${query}”匹配的设置`, `No settings match “${query}”`)}</p>}
              </div>
            ) : null}
          </div>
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
                  <SettingRow id="settings-default-mode" title={t("默认模式", "Default mode")} description={t("对话模式只读；本机模式可操作本机文件与浏览器，登录、支付等终点动作按行为契约交给你处理。", "Chat mode is read-only; local mode can act on local files and the browser and hands sign-in, payment and similar end actions back to you.")}>
                    <SettingsSelect
                      id="settings-default-mode"
                      describedBy="settings-default-mode-description"
                      value={draft.defaultMode}
                      options={[
                        { value: "local", label: t("本机", "Local"), description: t("可操作本机文件与浏览器，登录、支付等终点动作交给你处理", "Can use local files and the browser; sign-in and payment are left to you") },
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
                  <SettingRow id="settings-external-cli" title={t("外部 Agent 命令行（pibrowser-cli）", "External agent CLI (pibrowser-cli)")} description={t("允许本机其他 Agent（Codex、Claude Code 等）通过命令行复用本浏览器的登录态执行网页任务，权限与面板本机任务相同。开启后会把 pibrowser-cli 启动器安装到 ~/.local/bin（Windows 为 %USERPROFILE%\\.local\\bin\\pibrowser-cli.cmd）；给外部 Agent 安装使用说明需运行一次 pibrowser-cli skill install。", "Lets other agents on this computer (Codex, Claude Code, …) drive this browser's logins over the CLI, with the same permissions as panel local tasks. Turning this on installs the pibrowser-cli launcher in ~/.local/bin (%USERPROFILE%\\.local\\bin\\pibrowser-cli.cmd on Windows); run pibrowser-cli skill install once to give those agents the usage skill.")} stacked>
                    <div className="settings-cli-row">
                      <SettingToggle id="settings-external-cli" checked={draft.externalAgentCli} onChange={(externalAgentCli) => updateDraft({ externalAgentCli }, true)} />
                      <div className="settings-cli-install">
                        <p className="settings-status-line">
                          {t("可执行文件：", "Command: ")}<code>{view.externalAgentCliInstall.path}</code>{view.externalAgentCliInstall.installed ? t("（已安装）", " (installed)") : t("（未安装）", " (not installed)")}
                        </p>
                        {view.externalAgentCliInstall.installed ? (
                          <p className="settings-status-line">{t("验证：", "Verify: ")}<code>{view.externalAgentCliInstall.verifyCommand}</code></p>
                        ) : null}
                        <p className="settings-status-line">{t("安装版默认开启：开启期间本机会常驻一个只监听本机的控制面（unix socket / 命名管道，每次启动轮换令牌），同一用户下的其他进程可凭令牌驱动浏览器；关闭开关只停控制面，启动器保留。", "On by default in installed builds: while it is on, a local-only control plane keeps running (unix socket / named pipe, token rotated at every start), so other processes of the same user can drive the browser with that token; turning it off stops the control plane and keeps the launcher.")}</p>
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
                  <SettingRow id="settings-theme" title={t("主题", "Theme")} description={t("主题选择会立即生效，并保存到本机。", "The theme takes effect at once and is saved on this computer.")}>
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
                  <div className="settings-group-heading"><h4 id="settings-privacy-ai-group">{t("AI 不可访问的网站", "Sites the AI cannot access")}</h4><p>{t("名单在对话和本机模式下都会生效。", "The list applies in both chat and local mode.")}</p></div>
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
