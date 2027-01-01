// What the settings page is made of besides its own state: the sections it shows, the shortcut
// reference, the search index, and the small controls every section shares.

import { t } from "./ui-text";
import { DOWNLOADS_SHORTCUT, HISTORY_SHORTCUT, MOD_KEY, MOD_SHIFT_KEY, SHIFT_MOD_KEY, TAB_CYCLE_KEYS } from "./platform";
import type { AppSettingsView } from "../../shared/ipc";
import type { ModelSettingsDraft } from "./ModelSettings";

export type Section = "ai" | "appearance" | "privacy" | "import" | "shortcuts" | "plugins";
/** 插件设置暂时不展示（2026-12-28 用户要求）：插件实现的 UI 体验差，待优化。恢复展示时改回 true。 */
export const SHOW_PLUGIN_SETTINGS = false;

export type Notice = { scope: "directory" | "privacy"; tone: "success" | "error"; text: string };

/** A result either scrolls to a setting in a section or leaves the page through `open`. */
export type SearchItem = { title: string; detail: string; keywords: string } & (
  | { target: string; section: Section; open?: undefined }
  | { target?: undefined; section?: undefined; open: () => void; label: string }
);

export const SECTIONS: Array<{ id: Section; label: string; description: string; icon: string }> = [
  { id: "ai", label: t("AI 与 Agent", "AI and agent"), description: t("配置模型、API Key 和 Agent 的默认行为。", "Configure models, API keys and the agent's defaults."), icon: "sparkles" },
  { id: "appearance", label: t("外观与行为", "Appearance and behavior"), description: t("调整浏览器外观、标签布局和搜索方式。", "Adjust the browser's appearance, tab layout and search."), icon: "appearance" },
  { id: "privacy", label: t("隐私与安全", "Privacy and security"), description: t("管理 Agent 的网站访问范围和本地浏览数据。", "Manage which sites the agent may use and this computer's browsing data."), icon: "shield" },
  { id: "import", label: t("从 Chrome 导入", "Import from Chrome"), description: t("把 Chrome 的书签、历史记录、扩展和登录状态带到 PI 浏览器。", "Bring Chrome's bookmarks, history, extensions and logins to PI Browser."), icon: "import" },
  { id: "shortcuts", label: t("快捷键与手势", "Shortcuts and gestures"), description: t("查找浏览器和 Agent 面板的键盘快捷键。", "Look up the keyboard shortcuts of the browser and the agent panel."), icon: "keyboard" },
  { id: "plugins", label: t("插件", "Plugins"), description: t("管理内置功能开关与本地开发者插件。", "Manage built-in feature switches and local developer plugins."), icon: "puzzle" },
];

export const SHORTCUTS: Array<[string, string]> = [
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

export const SEARCH_ITEMS: SearchItem[] = [
  { target: "settings-provider", section: "ai", title: t("模型与供应商", "Models and providers"), detail: t("从内置目录选择或添加自定义端点", "Choose from the built-in catalog or add a custom endpoint"), keywords: "provider 模型 供应商 deepseek openai anthropic google groq 目录" },
  { target: "settings-model", section: "ai", title: t("模型", "Model"), detail: t("搜索并选择对话使用的模型", "Search for and choose the model used for chats"), keywords: "model 模型 上下文 推理 图像 搜索" },
  { target: "settings-api-key", section: "ai", title: "API Key", detail: t("按供应商加密保存密钥", "Keys are encrypted and saved per provider"), keywords: "key 密钥 钥匙串 api token 密码" },
  { target: "settings-custom-providers", section: "ai", title: t("自定义供应商", "Custom providers"), detail: t("添加 OpenAI / Anthropic 兼容端点", "Add an OpenAI / Anthropic compatible endpoint"), keywords: "custom baseUrl base url 端点 endpoint openai anthropic 兼容 自定义 添加 删除 编辑" },
  { target: "settings-default-mode", section: "ai", title: t("Agent 默认模式", "Default agent mode"), detail: t("本地或对话（只读）模式", "Local or chat (read-only) mode"), keywords: "agent mode 对话 本地 本机 权限" },
  { target: "settings-agent-backends", section: "ai", title: t("Agent 后端", "Agent backends"), detail: t("连接本地的 Codex、Claude Code 等 Agent CLI", "Connect local agent CLIs such as Codex and Claude Code"), keywords: "agent backend 后端 codex claude code cli 外部 连接" },
  { target: "settings-workspace", section: "ai", title: t("交付目录", "Deliverables folder"), detail: t("选择任务产物的保存位置", "Choose where task deliverables are saved"), keywords: "workspace 文件夹 路径 下载 交付" },
  { target: "settings-mobile-endpoint", section: "ai", title: t("手机连接", "Mobile connection"), detail: t("配对手机并管理已授权的设备", "Pair a phone and manage authorized devices"), keywords: "phone mobile relay 移动端 手机 配对 远程 中继" },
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

export function editableSettings(view: AppSettingsView): ModelSettingsDraft {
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

export function validationMessage(settings: ModelSettingsDraft): string {
  if (!settings.selectedModel.providerId.trim() || !settings.selectedModel.modelId.trim()) return t("请先选择供应商和模型。", "Choose a provider and a model first.");
  if (settings.selectedModel.providerId.startsWith("custom") && !settings.customProviders.some((provider) => provider.id === settings.selectedModel.providerId)) {
    return t("所选自定义供应商不存在，请重新选择供应商。", "The chosen custom provider no longer exists. Choose a provider again.");
  }
  if (!settings.workspaceDir.trim()) return t("交付目录不能为空。", "The deliverables folder cannot be empty.");
  return "";
}

export function SettingsIcon({ name }: { name: string }) {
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

export function SettingToggle({ id, checked, onChange, disabled = false }: {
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

export function NoticeText({ notice, scope }: { notice: Notice | null; scope: Notice["scope"] }) {
  if (!notice || notice.scope !== scope) return null;
  return <p className={`settings-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</p>;
}
