// macOS application menu (matrix C11), aligned with Chrome 157's menu structure on macOS. Labels follow
// the UI language; items with a role keep the name Electron gives them.
// Menu accelerators are the primary keyboard path for browser shortcuts; the page-level
// Cmd+1..9 / Ctrl-Tab equivalents are handled per-window in TabManager instead (Chrome keeps
// those out of its menus too).

import { Menu, app } from "electron";
import { CAPTURE_ACCELERATOR } from "./area-capture";
import { platformShortcuts } from "../shared/shortcuts";
import { t } from "./ui-text";

export interface MenuActions {
  warnBeforeQuit: boolean;
  pluginItems: Electron.MenuItemConstructorOptions[];
  onWarnBeforeQuitToggle: (value: boolean) => void;
  onNewTab: () => void;
  onReopenTab: () => void;
  onNewWindow: () => void;
  onNewTempWindow: () => void;
  onToggleRail: () => void;
  verticalTabs: boolean;
  onToggleVerticalTabs: () => void;
  onCloseTab: () => void;
  onCloseWindow: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onReload: () => void;
  onHardReload: () => void;
  onStop: () => void;
  onNextTab: () => void;
  onPreviousTab: () => void;
  onDevTools: () => void;
  onBack: () => void;
  onForward: () => void;
  onFocusAddressBar: () => void;
  showFullUrls: boolean;
  onToggleShowFullUrls: () => void;
  showBookmarksBar: boolean;
  onToggleBookmarksBar: () => void;
  onFind: () => void;
  onFindNext: () => void;
  onFindPrevious: () => void;
  onPrint: () => void;
  onOpenSettings: () => void;
  onOpenHistory: () => void;
  onOpenDownloads: () => void;
  onToggleBookmark: () => void;
  onTogglePanel: () => void;
  onCaptureArea: () => void;
}

export function buildAppMenu(actions: MenuActions): Menu {
  // The app-name menu and its services/hide roles are macOS-only; Windows gets a File menu with Exit
  // and no app menu, since its name and About already live in the window frame and Help.
  const isMac = process.platform === "darwin";
  const shortcuts = platformShortcuts(isMac);
  const appMenu: Electron.MenuItemConstructorOptions = {
    label: app.getName(),
    submenu: [
      { role: "about" },
      { label: t("设置…", "Settings…"), accelerator: "CmdOrCtrl+,", click: actions.onOpenSettings },
      { type: "separator" },
      // Chrome hides this option in its app menu. Chrome's press-and-hold confirm cannot be
      // reproduced with Electron (it needs raw NSEvent monitoring), so the setting drives a
      // confirmation dialog at quit time instead; noted as a known deviation in the matrix.
      { label: t("退出前确认", "Warn Before Quitting"), type: "checkbox", checked: actions.warnBeforeQuit, click: (item) => actions.onWarnBeforeQuitToggle(item.checked) },
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      { type: "separator" },
      { role: "quit" },
    ],
  };
  const items: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [appMenu] : []),
    {
      label: t("文件", "File"),
      submenu: [
        { label: t("新建标签页", "New Tab"), accelerator: "CmdOrCtrl+T", click: actions.onNewTab },
        { label: t("新建窗口", "New Window"), accelerator: "CmdOrCtrl+N", click: actions.onNewWindow },
        { label: t("新建临时窗口", "New Temporary Window"), accelerator: "CmdOrCtrl+Shift+N", click: actions.onNewTempWindow },
        { type: "separator" },
        { label: t("打开位置…", "Open Location…"), accelerator: "CmdOrCtrl+L", click: actions.onFocusAddressBar },
        { type: "separator" },
        { label: t("打印…", "Print…"), accelerator: "CmdOrCtrl+P", click: actions.onPrint },
        { type: "separator" },
        { label: t("关闭标签页", "Close Tab"), accelerator: "CmdOrCtrl+W", click: actions.onCloseTab },
        { label: t("关闭窗口", "Close Window"), accelerator: "CmdOrCtrl+Shift+W", click: actions.onCloseWindow },
        // Windows/Linux have no app menu, so the settings accelerator lives in File instead.
        ...(isMac ? [] : [
          { type: "separator" as const },
          { label: t("设置…", "Settings…"), accelerator: "CmdOrCtrl+,", click: actions.onOpenSettings },
          { type: "separator" as const },
          { role: "quit" as const },
        ]),
      ],
    },
    {
      label: t("编辑", "Edit"),
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: t("查找", "Find"),
          submenu: [
            { label: t("查找…", "Find…"), accelerator: "CmdOrCtrl+F", click: actions.onFind },
            { label: t("查找下一个", "Find Next"), accelerator: "CmdOrCtrl+G", click: actions.onFindNext },
            { label: t("查找上一个", "Find Previous"), accelerator: "CmdOrCtrl+Shift+G", click: actions.onFindPrevious },
          ],
        },
      ],
    },
    {
      label: t("查看", "View"),
      submenu: [
        { label: t("重新加载", "Reload"), accelerator: "CmdOrCtrl+R", click: actions.onReload },
        { label: t("强制重新加载", "Hard Reload"), accelerator: "CmdOrCtrl+Shift+R", click: actions.onHardReload },
        { label: t("停止", "Stop"), accelerator: "CmdOrCtrl+.", click: actions.onStop },
        { type: "separator" },
        { label: t("放大", "Zoom In"), accelerator: "CmdOrCtrl+Plus", click: actions.onZoomIn },
        { label: t("放大", "Zoom In"), accelerator: "CmdOrCtrl+=", visible: false, click: actions.onZoomIn },
        { label: t("缩小", "Zoom Out"), accelerator: "CmdOrCtrl+-", click: actions.onZoomOut },
        { label: t("实际大小", "Actual Size"), accelerator: "CmdOrCtrl+0", click: actions.onZoomReset },
        { type: "separator" },
        // Chrome 158 exposes vertical tabs from the tab strip's context menu; a View checkbox keeps
        // the choice discoverable and lets us default to the horizontal Chrome-like strip.
        { label: t("显示垂直标签页", "Show Vertical Tabs"), type: "checkbox", checked: actions.verticalTabs, click: actions.onToggleVerticalTabs },
        { label: t("折叠标签栏", "Collapse Tab Rail"), accelerator: "CmdOrCtrl+Shift+L", enabled: actions.verticalTabs, click: actions.onToggleRail },
        { label: t("切换代理面板", "Toggle Agent Panel"), accelerator: "CmdOrCtrl+\\", click: actions.onTogglePanel },
        { label: t("截图对话", "Screenshot Chat"), accelerator: CAPTURE_ACCELERATOR, click: actions.onCaptureArea },
        { label: t("显示下一个标签页", "Show Next Tab"), accelerator: shortcuts.nextTab.accelerator, click: actions.onNextTab },
        { label: t("显示上一个标签页", "Show Previous Tab"), accelerator: shortcuts.previousTab.accelerator, click: actions.onPreviousTab },
        { type: "separator" },
        { label: t("始终显示完整网址", "Always Show Full URLs"), type: "checkbox", checked: actions.showFullUrls, click: actions.onToggleShowFullUrls },
        { type: "separator" },
        { label: t("切换开发者工具", "Toggle Developer Tools"), accelerator: shortcuts.devTools.accelerator, click: actions.onDevTools },
      ],
    },
    {
      label: t("历史记录", "History"),
      submenu: [
        { label: t("后退", "Back"), accelerator: "CmdOrCtrl+[", click: actions.onBack },
        { label: t("前进", "Forward"), accelerator: "CmdOrCtrl+]", click: actions.onForward },
        { label: t("后退", "Back"), accelerator: shortcuts.back.accelerator, visible: false, click: actions.onBack },
        { label: t("前进", "Forward"), accelerator: shortcuts.forward.accelerator, visible: false, click: actions.onForward },
        { type: "separator" },
        { label: t("重新打开已关闭的标签页", "Reopen Closed Tab"), accelerator: "CmdOrCtrl+Shift+T", click: actions.onReopenTab },
        { type: "separator" },
        { label: t("显示完整历史记录", "Show Full History"), accelerator: shortcuts.history.accelerator, click: actions.onOpenHistory },
        { label: t("下载内容", "Downloads"), accelerator: shortcuts.downloads.accelerator, click: actions.onOpenDownloads },
      ],
    },
    {
      label: t("书签", "Bookmarks"),
      submenu: [
        { label: t("为此页面添加书签", "Bookmark This Page"), accelerator: "CmdOrCtrl+D", click: actions.onToggleBookmark },
        { label: t("显示书签栏", "Show Bookmarks Bar"), type: "checkbox", checked: actions.showBookmarksBar, accelerator: "CmdOrCtrl+Shift+B", click: actions.onToggleBookmarksBar },
      ],
    },
    {
      label: t("窗口", "Window"),
      role: "windowMenu",
    },
  ];
  if (actions.pluginItems.length) items.push({ label: t("插件", "Plugins"), submenu: actions.pluginItems });
  items.push({ label: t("帮助", "Help"), role: "help" });
  return Menu.buildFromTemplate(items);
}
