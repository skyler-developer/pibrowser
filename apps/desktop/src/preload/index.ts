// Preload: exposes the shell's operations to the renderer through contextBridge.

import { contextBridge, ipcRenderer, webUtils } from "electron";
import { injectBrowserAction } from "electron-chrome-extensions/browser-action";
import { IPC, type AgentApi, type AgentEvent, type AgentMode, type AgentState, type BookmarksApi, type BrowserHistoryApi, type ChromeExtensionsApi, type ChromeImportApi, type DownloadsApi, type FloatingPanelApi, type HistoryApi, type OmniboxApi, type OmniboxPopupApi, type AuthApi, type PermissionPopupApi, type PermissionsApi, type ProjectsApi, type SettingsApi, type ShellApi, type ShellTooltipApi, type StatusBubbleApi, type TabsApi, type TranslateBubbleApi } from "../shared/ipc";

import type { PluginsApi } from "../shared/plugins";
import type { ScheduledTasksApi } from "../shared/scheduled-tasks";
import type { AreaCaptureApi, BrowserMenuPopupApi } from "../shared/ipc";
import type { TranslationApi } from "../shared/translation";
import type { CompanionSettingsApi } from "../shared/companion";

function on<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: unknown, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

/** Like `on`, for channels that carry several positional arguments. */
function onArgs<A extends unknown[]>(channel: string, listener: (...args: A) => void): () => void {
  const handler = (_event: unknown, ...args: A) => listener(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const tabs: TabsApi = {
  list: () => ipcRenderer.invoke(IPC.TABS_LIST),
  create: (url) => ipcRenderer.invoke(IPC.TABS_CREATE, url),
  openWorkspace: () => ipcRenderer.invoke(IPC.TABS_OPEN_WORKSPACE),
  activate: (id) => ipcRenderer.invoke(IPC.TABS_ACTIVATE, id),
  openTaskGroupPage: (conversationId) => ipcRenderer.invoke(IPC.TABS_OPEN_TASK_GROUP, conversationId),
  close: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE, id),
  navigate: (input, disposition) => ipcRenderer.invoke(IPC.TABS_NAVIGATE, input, disposition ?? null),
  dragEnd: (id, x, y) => ipcRenderer.invoke(IPC.TABS_DRAG_END, id, x, y),
  back: () => ipcRenderer.invoke(IPC.TABS_BACK),
  forward: () => ipcRenderer.invoke(IPC.TABS_FORWARD),
  reload: () => ipcRenderer.invoke(IPC.TABS_RELOAD),
  allowInsecureHost: (url) => ipcRenderer.invoke(IPC.TABS_ALLOW_INSECURE_HOST, url),
  reopenClosedTab: () => ipcRenderer.invoke(IPC.TABS_REOPEN_CLOSED),
  duplicate: (id) => ipcRenderer.invoke(IPC.TABS_DUPLICATE, id),
  moveTab: (id, toIndex) => ipcRenderer.invoke(IPC.TABS_MOVE, id, toIndex),
  togglePin: (id) => ipcRenderer.invoke(IPC.TABS_TOGGLE_PIN, id),
  toggleMuteSite: (id) => ipcRenderer.invoke(IPC.TABS_TOGGLE_MUTE_SITE, id),
  closeOthers: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE_OTHERS, id),
  closeTabsBelow: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE_BELOW, id),
  zoomIn: () => ipcRenderer.invoke(IPC.TABS_ZOOM_IN),
  zoomOut: () => ipcRenderer.invoke(IPC.TABS_ZOOM_OUT),
  zoomReset: () => ipcRenderer.invoke(IPC.TABS_ZOOM_RESET),
  find: (text, forward) => ipcRenderer.invoke(IPC.TABS_FIND, text, forward),
  stopFind: () => ipcRenderer.invoke(IPC.TABS_FIND_STOP),
  onFindResult: (listener) => on(IPC.TABS_FIND_RESULT, listener),
  onSelection: (listener) => onArgs(IPC.TABS_SELECTION, listener),
  onChanged: (listener) => on(IPC.TABS_CHANGED, listener),
};

const omnibox: OmniboxApi = {
  suggest: (query) => ipcRenderer.invoke(IPC.OMNIBOX_SUGGEST, query),
  searchSuggest: (query) => ipcRenderer.invoke(IPC.OMNIBOX_SEARCH_SUGGEST, query),
  removeHistory: (id) => ipcRenderer.invoke(IPC.OMNIBOX_REMOVE_HISTORY, id),
};

const translation: TranslationApi = {
  togglePanel: (tabId, right, bottom) => ipcRenderer.invoke(IPC.TRANSLATION_TOGGLE_PANEL, tabId, right, bottom),
  closePanel: () => ipcRenderer.invoke(IPC.TRANSLATION_CLOSE_PANEL),
  onPanel: (listener) => onArgs(IPC.TRANSLATION_PANEL_CHANGED, listener),
  open: (page) => ipcRenderer.invoke(IPC.TRANSLATION_OPEN, page),
  navigate: (tabId, section) => ipcRenderer.invoke(IPC.TRANSLATION_NAVIGATE, tabId, section),
  recordShortcut: (active) => ipcRenderer.send(IPC.TRANSLATION_RECORD_SHORTCUT, active),
  preferences: () => ipcRenderer.invoke(IPC.TRANSLATION_PREFERENCES),
  updatePreferences: (update) => ipcRenderer.invoke(IPC.TRANSLATION_SAVE_PREFERENCES, update),
  editList: (change) => ipcRenderer.invoke(IPC.TRANSLATION_EDIT_LIST, change),
  onPreferences: (listener) => on(IPC.TRANSLATION_PREFERENCES_CHANGED, listener),
  onReload: (listener) => on(IPC.TRANSLATION_RELOAD, listener),
  clearCache: () => ipcRenderer.invoke(IPC.TRANSLATION_CLEAR_CACHE),
  detect: (text) => ipcRenderer.invoke(IPC.TRANSLATION_DETECT, text),
  quickTranslate: (tabId, request) => ipcRenderer.invoke(IPC.TRANSLATION_QUICK, tabId, request),
  cancelQuick: (tabId, id) => ipcRenderer.invoke(IPC.TRANSLATION_QUICK_CANCEL, tabId, id),
  onQuickProgress: (listener) => on(IPC.TRANSLATION_QUICK_PROGRESS, listener),
  copy: (text) => ipcRenderer.invoke(IPC.TRANSLATION_COPY, text),
};

const agent: AgentApi = {
  state: () => ipcRenderer.invoke(IPC.AGENT_STATE),
  mode: () => ipcRenderer.invoke(IPC.AGENT_MODE),
  setMode: (mode) => ipcRenderer.invoke(IPC.AGENT_SET_MODE, mode),
  prompt: (text, resume) => ipcRenderer.invoke(IPC.AGENT_PROMPT, text, resume),
  backends: () => ipcRenderer.invoke(IPC.AGENT_BACKENDS),
  backendModels: (backendId) => ipcRenderer.invoke(IPC.AGENT_BACKEND_MODELS, backendId),
  reset: () => ipcRenderer.invoke(IPC.AGENT_RESET),
  cancel: (taskId) => ipcRenderer.invoke(IPC.AGENT_CANCEL, taskId),
  dequeue: (conversation, queueId) => ipcRenderer.invoke(IPC.AGENT_DEQUEUE, conversation, queueId),
  steer: (conversation, queueId) => ipcRenderer.invoke(IPC.AGENT_STEER, conversation, queueId),
  onEvent: (listener) => onArgs<[string | null, AgentEvent, number?]>(IPC.AGENT_EVENT, listener),
  onState: (listener) => on<AgentState>(IPC.AGENT_STATE_CHANGED, listener),
  onMode: (listener) => on<AgentMode>(IPC.AGENT_MODE_CHANGED, listener),
  reveal: (path) => ipcRenderer.invoke(IPC.AGENT_REVEAL, path),
  previewFile: (path) => ipcRenderer.invoke(IPC.AGENT_PREVIEW_FILE, path),
};

const history: HistoryApi = {
  list: () => ipcRenderer.invoke(IPC.HISTORY_LIST),
  get: (id) => ipcRenderer.invoke(IPC.HISTORY_GET, id),
  onCompanionTask: (listener) => onArgs(IPC.HISTORY_COMPANION_TASK, listener),
  setStarred: (id, starred) => ipcRenderer.invoke(IPC.HISTORY_SET_STARRED, id, starred),
  rename: (id, title) => ipcRenderer.invoke(IPC.HISTORY_RENAME, id, title),
  delete: (id) => ipcRenderer.invoke(IPC.HISTORY_DELETE, id),
  fork: (sessionFile, boundary) => ipcRenderer.invoke(IPC.HISTORY_FORK, sessionFile, boundary),
};

const browserHistory: BrowserHistoryApi = {
  openTab: () => ipcRenderer.invoke(IPC.BROWSER_HISTORY_OPEN_TAB),
  list: () => ipcRenderer.invoke(IPC.BROWSER_HISTORY_LIST),
  remove: (id) => ipcRenderer.invoke(IPC.BROWSER_HISTORY_REMOVE, id),
  clear: () => ipcRenderer.invoke(IPC.BROWSER_HISTORY_CLEAR),
  onReload: (listener) => on(IPC.BROWSER_HISTORY_RELOAD, listener),
};

const bookmarks: BookmarksApi = {
  list: () => ipcRenderer.invoke(IPC.BOOKMARKS_LIST),
  add: (title, url, favicon) => ipcRenderer.invoke(IPC.BOOKMARKS_ADD, title, url, favicon ?? null),
  remove: (id) => ipcRenderer.invoke(IPC.BOOKMARKS_REMOVE, id),
  popupFolder: (id, x, y, onlyIds) => ipcRenderer.invoke(IPC.BOOKMARKS_POPUP_FOLDER, id, x, y, onlyIds ?? null),
  popupItemMenu: (id, x, y) => ipcRenderer.invoke(IPC.BOOKMARKS_POPUP_ITEM_MENU, id, x, y),
  onChanged: (listener) => on(IPC.BOOKMARKS_CHANGED, listener),
};

const chromeImport: ChromeImportApi = {
  scan: () => ipcRenderer.invoke(IPC.CHROME_IMPORT_SCAN),
  preview: (profileId) => ipcRenderer.invoke(IPC.CHROME_IMPORT_PREVIEW, profileId),
  run: (profileId, options) => ipcRenderer.invoke(IPC.CHROME_IMPORT_RUN, profileId, options),
  dismissPrompt: () => ipcRenderer.invoke(IPC.CHROME_IMPORT_DISMISS_PROMPT),
};

const downloads: DownloadsApi = {
  openTab: () => ipcRenderer.invoke(IPC.DOWNLOADS_OPEN_TAB),
  openFolder: () => ipcRenderer.invoke(IPC.DOWNLOADS_OPEN_FOLDER),
  clearFinished: () => ipcRenderer.invoke(IPC.DOWNLOADS_CLEAR_FINISHED),
  list: () => ipcRenderer.invoke(IPC.DOWNLOADS_LIST),
  action: (id, action) => ipcRenderer.invoke(IPC.DOWNLOADS_ACTION, id, action),
  onChanged: (listener) => on(IPC.DOWNLOADS_CHANGED, listener),
  onFeedback: (listener) => on(IPC.DOWNLOADS_FEEDBACK, listener),
  onReload: (listener) => on(IPC.DOWNLOADS_RELOAD, listener),
};

const permissions: PermissionsApi = {
  respond: (id, decision) => ipcRenderer.invoke(IPC.PERMISSION_RESPOND, id, decision),
  dismiss: (id, reason) => ipcRenderer.invoke(IPC.PERMISSION_DISMISS, { id, reason }),
  onRequest: (listener) => on(IPC.PERMISSION_REQUEST, listener),
  onCancel: (listener) => on(IPC.PERMISSION_CANCEL, listener),
  openBubble: (id, x, y) => ipcRenderer.invoke(IPC.PERMISSION_BUBBLE_OPEN, { id, x, y }).then(() => undefined),
  closeBubble: () => ipcRenderer.send(IPC.PERMISSION_BUBBLE_CLOSE),
  moveBubble: (x, y) => ipcRenderer.send(IPC.PERMISSION_BUBBLE_MOVE, x, y),
  onBubbleClosed: (listener) => on(IPC.PERMISSION_BUBBLE_CLOSED, listener),
};

const auth: AuthApi = {
  respond: (id, credentials) => ipcRenderer.invoke(IPC.AUTH_RESPOND, id, credentials),
  onRequest: (listener) => on(IPC.AUTH_REQUEST, listener),
  onCancel: (listener) => on(IPC.AUTH_CANCEL, listener),
};

const settings: SettingsApi = {
  open: () => ipcRenderer.invoke(IPC.SETTINGS_OPEN),
  get: () => ipcRenderer.invoke(IPC.SETTINGS_GET),
  onChanged: (listener) => on(IPC.SETTINGS_CHANGED, listener),
  onReload: (listener) => on(IPC.SETTINGS_RELOAD, listener),
  save: (next, expect) => ipcRenderer.invoke(IPC.SETTINGS_SAVE, next, expect),
  setTheme: (theme) => ipcRenderer.invoke(IPC.SETTINGS_SET_THEME, theme),
  onThemeChanged: (listener) => on(IPC.SETTINGS_THEME_CHANGED, listener),
  setApiKey: (providerId, key) => ipcRenderer.invoke(IPC.SETTINGS_SET_KEY, providerId, key),
  clearApiKey: (providerId) => ipcRenderer.invoke(IPC.SETTINGS_CLEAR_KEY, providerId),
  modelCatalog: () => ipcRenderer.invoke(IPC.SETTINGS_MODEL_CATALOG),
  discoverModels: (request) => ipcRenderer.invoke(IPC.SETTINGS_DISCOVER_MODELS, request),
  clearBrowsingData: () => ipcRenderer.invoke(IPC.SETTINGS_CLEAR_DATA),
  pickDirectory: () => ipcRenderer.invoke(IPC.SETTINGS_PICK_DIR),
};

const companion: CompanionSettingsApi = {
  get: () => ipcRenderer.invoke(IPC.COMPANION_GET),
  enable: (endpoint, accessKey) => ipcRenderer.invoke(IPC.COMPANION_ENABLE, endpoint, accessKey),
  disable: () => ipcRenderer.invoke(IPC.COMPANION_DISABLE),
  invite: () => ipcRenderer.invoke(IPC.COMPANION_INVITE),
  copyInvitation: () => ipcRenderer.invoke(IPC.COMPANION_COPY_INVITE),
  decide: (comparison, allow) => ipcRenderer.invoke(IPC.COMPANION_DECIDE, comparison, allow),
  revoke: (id) => ipcRenderer.invoke(IPC.COMPANION_REVOKE, id),
  onChanged: (listener) => on(IPC.COMPANION_CHANGED, listener),
};

const projects: ProjectsApi = {
  list: () => ipcRenderer.invoke(IPC.PROJECTS_LIST),
  pickFolder: () => ipcRenderer.invoke(IPC.PROJECTS_PICK),
  create: (path) => ipcRenderer.invoke(IPC.PROJECTS_CREATE, path),
  select: (id) => ipcRenderer.invoke(IPC.PROJECTS_SELECT, id),
  setPinned: (id, pinned) => ipcRenderer.invoke(IPC.PROJECTS_PIN, id, pinned),
  remove: (id) => ipcRenderer.invoke(IPC.PROJECTS_REMOVE, id),
  openManager: (reuse?: boolean) => ipcRenderer.invoke(IPC.PROJECTS_OPEN_MANAGER, reuse),
  onChanged: (listener) => on(IPC.PROJECTS_CHANGED, listener),
  onReload: (listener) => on(IPC.PROJECTS_RELOAD, listener),
};

const scheduledTasks: ScheduledTasksApi = {
  open: () => ipcRenderer.invoke(IPC.SCHEDULED_TASKS_OPEN),
  list: () => ipcRenderer.invoke(IPC.SCHEDULED_TASKS_LIST),
  save: (id, draft) => ipcRenderer.invoke(IPC.SCHEDULED_TASKS_SAVE, id, draft),
  setPaused: (id, paused) => ipcRenderer.invoke(IPC.SCHEDULED_TASKS_PAUSE, id, paused),
  remove: (id) => ipcRenderer.invoke(IPC.SCHEDULED_TASKS_REMOVE, id),
  runNow: (id) => ipcRenderer.invoke(IPC.SCHEDULED_TASKS_RUN, id),
  stop: (id) => ipcRenderer.invoke(IPC.SCHEDULED_TASKS_STOP, id),
  onChanged: (listener) => on(IPC.SCHEDULED_TASKS_CHANGED, listener),
};

const shell: ShellApi = {
  captureArea: (tabId) => ipcRenderer.invoke(IPC.SHELL_CAPTURE_AREA, tabId),
  onCaptureShortcut: (listener) => on(IPC.SHELL_CAPTURE_SHORTCUT, listener),
  pickPageElement: (tabId, requestId) => ipcRenderer.invoke(IPC.SHELL_PICK_PAGE_ELEMENT, tabId, requestId),
  cancelPageElementPick: (requestId, restoreFocus) => ipcRenderer.send(IPC.SHELL_CANCEL_PAGE_ELEMENT_PICK, requestId, restoreFocus),
  pickReferencePaths: (kind) => ipcRenderer.invoke(IPC.SHELL_PICK_REFERENCE_PATHS, kind),
  saveReplay: (name, html) => ipcRenderer.invoke(IPC.SHELL_SAVE_REPLAY, name, html),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  showTooltip: (state) => ipcRenderer.invoke(IPC.SHELL_TOOLTIP_SHOW, state),
  hideTooltip: () => ipcRenderer.send(IPC.SHELL_TOOLTIP_HIDE),
  onTooltipConcealed: (listener) => on(IPC.SHELL_TOOLTIP_CONCEALED, listener),
  setTabTitle: (tabId, title) => ipcRenderer.invoke(IPC.SHELL_SET_TAB_TITLE, tabId, title),
  newTemporaryWindow: () => ipcRenderer.invoke(IPC.SHELL_NEW_TEMP_WINDOW),
  popupBrowserMenu: (right, bottom, focusLast, canFindInPage, pointerOpen) => ipcRenderer.invoke(IPC.SHELL_POPUP_BROWSER_MENU, right, bottom, focusLast, canFindInPage, pointerOpen),
  dismissBrowserMenu: (restoreFocus) => ipcRenderer.invoke(IPC.SHELL_DISMISS_BROWSER_MENU, restoreFocus),
  onBrowserMenuShown: (listener) => on(IPC.SHELL_BROWSER_MENU_SHOWN, listener),
  popupTabMenu: (id, items) => ipcRenderer.invoke(IPC.SHELL_POPUP_TAB_MENU, id, items),
  popupProductMenu: (request) => ipcRenderer.invoke(IPC.SHELL_POPUP_PRODUCT_MENU, request),
  layout: () => ipcRenderer.invoke(IPC.SHELL_GET_LAYOUT),
  performWindowControl: (action) => ipcRenderer.invoke(IPC.SHELL_WINDOW_CONTROL, action),
  setRailCollapsed: (collapsed) => ipcRenderer.invoke(IPC.SHELL_SET_RAIL_COLLAPSED, collapsed),
  onLayoutChanged: (listener) => on(IPC.SHELL_LAYOUT_CHANGED, listener),
  onFocusAddressBar: (listener) => on(IPC.SHELL_FOCUS_ADDRESS_BAR, listener),
  pasteAndGo: () => ipcRenderer.invoke(IPC.SHELL_PASTE_AND_GO),
  popupOmniboxMenu: () => ipcRenderer.invoke(IPC.SHELL_POPUP_OMNIBOX_MENU),
  newTabSearchSuggest: (tabId, draft) => ipcRenderer.invoke(IPC.SHELL_NEW_TAB_SEARCH_SUGGEST, tabId, draft),
  popupReloadMenu: () => ipcRenderer.invoke(IPC.SHELL_POPUP_RELOAD_MENU),
  toggleSiteInfo: (tabId, url, x, y) => ipcRenderer.invoke(IPC.SHELL_TOGGLE_SITE_INFO, tabId, url, x, y),
  dismissSiteInfo: () => ipcRenderer.invoke(IPC.SHELL_DISMISS_SITE_INFO),
  onSiteInfoChanged: (listener) => on(IPC.SHELL_SITE_INFO_CHANGED, listener),
  setOmniboxPopup: (state) => ipcRenderer.invoke(IPC.SHELL_SET_OMNIBOX_POPUP, state),
  onOmniboxPopupHover: (listener) => onArgs(IPC.SHELL_OMNIBOX_POPUP_HOVER, listener),
  onOmniboxPopupChoose: (listener) => onArgs(IPC.SHELL_OMNIBOX_POPUP_CHOOSE, listener),
  onOmniboxPopupRemove: (listener) => onArgs(IPC.SHELL_OMNIBOX_POPUP_REMOVE, listener),
  onOmniboxPopupSwitch: (listener) => onArgs(IPC.SHELL_OMNIBOX_POPUP_SWITCH, listener),
  resolveOmniboxBlur: () => ipcRenderer.invoke(IPC.SHELL_RESOLVE_OMNIBOX_BLUR),
  onOmniboxPopupDismiss: (listener) => on(IPC.SHELL_OMNIBOX_POPUP_DISMISS, listener),
  onOpenSettings: (listener) => on(IPC.SHELL_OPEN_SETTINGS, listener),
  onOpenHistory: (listener) => on(IPC.SHELL_OPEN_HISTORY, listener),
  onOpenDownloads: (listener) => on(IPC.SHELL_OPEN_DOWNLOADS, listener),
  onToggleBookmark: (listener) => on(IPC.SHELL_TOGGLE_BOOKMARK, listener),
  onOpenFind: (listener) => on(IPC.SHELL_OPEN_FIND, listener),
  onFindStep: (listener) => {
    const offNext = on(IPC.SHELL_FIND_NEXT, () => listener(true));
    const offPrev = on(IPC.SHELL_FIND_PREVIOUS, () => listener(false));
    return () => {
      offNext();
      offPrev();
    };
  },
  setPanelWidth: (width) => ipcRenderer.invoke(IPC.SHELL_SET_PANEL_WIDTH, width),
  setHistoryColumnWidth: (width) => ipcRenderer.invoke(IPC.SHELL_SET_HISTORY_COLUMN_WIDTH, width),
  togglePanel: (animate) => ipcRenderer.invoke(IPC.SHELL_TOGGLE_PANEL, animate),
  openFloatingPanel: (transfer) => ipcRenderer.invoke(IPC.SHELL_OPEN_FLOATING_PANEL, transfer),
  onFloatingPanelTransfer: (listener) => onArgs(IPC.SHELL_FLOATING_PANEL_TRANSFER, listener),
};

const plugins: PluginsApi = {
  view: () => ipcRenderer.invoke(IPC.PLUGINS_VIEW),
  install: () => ipcRenderer.invoke(IPC.PLUGINS_INSTALL),
  setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.PLUGINS_ENABLE, id, enabled),
  uninstall: (id) => ipcRenderer.invoke(IPC.PLUGINS_UNINSTALL, id),
  run: (action, target) => ipcRenderer.invoke(IPC.PLUGINS_RUN, action, target),
  onChanged: (listener) => on(IPC.PLUGINS_CHANGED, listener),
  onError: (listener) => on(IPC.PLUGINS_ERROR, listener),
};

const chromeExtensions: ChromeExtensionsApi = {
  openTab: () => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_OPEN_TAB),
  view: () => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_VIEW),
  installUnpacked: () => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_INSTALL),
  installStore: (id) => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_INSTALL_STORE, id),
  setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_ENABLE, id, enabled),
  uninstall: (id) => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_UNINSTALL, id),
  openOptions: (id) => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_OPTIONS, id),
  openStore: () => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_OPEN_STORE),
  checkForUpdates: () => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_CHECK_UPDATES),
  update: (id) => ipcRenderer.invoke(IPC.CHROME_EXTENSIONS_UPDATE, id),
  onChanged: (listener) => on(IPC.CHROME_EXTENSIONS_CHANGED, listener),
  onReload: (listener) => on(IPC.CHROME_EXTENSIONS_RELOAD, listener),
};

// Every renderer window shows UI text, so each one learns the UI language first.
contextBridge.exposeInMainWorld("piBrowserUiLanguage", ipcRenderer.sendSync(IPC.UI_LANGUAGE));
if (process.argv.includes("--pibrowser-area-capture")) {
  const capture: AreaCaptureApi = {
    snapshot: () => ipcRenderer.invoke(IPC.AREA_CAPTURE_SNAPSHOT),
    ready: () => ipcRenderer.send(IPC.AREA_CAPTURE_READY),
    complete: (action, png) => ipcRenderer.invoke(IPC.AREA_CAPTURE_COMPLETE, action, png),
    copyColor: (color) => ipcRenderer.send(IPC.AREA_CAPTURE_COPY_COLOR, color),
    cancel: () => ipcRenderer.send(IPC.AREA_CAPTURE_CANCEL),
  };
  contextBridge.exposeInMainWorld("piBrowserAreaCapture", capture);
} else if (process.argv.includes("--pibrowser-site-info")) {
  // The floating view cannot access the shell's browser, settings, or Agent APIs.
  contextBridge.exposeInMainWorld("piBrowserSiteInfo", { close: (focusAddress = false) => ipcRenderer.send(IPC.SITE_INFO_CLOSE, focusAddress) });
} else if (process.argv.includes("--pibrowser-permission")) {
  // The permission bubble only draws the request it is given and reports its size, closing and decisions.
  const permissionPopup: PermissionPopupApi = {
    onState: (listener) => on(IPC.PERMISSION_POPUP_STATE, listener),
    ready: () => ipcRenderer.send(IPC.PERMISSION_POPUP_READY),
    resize: (width, height) => ipcRenderer.send(IPC.PERMISSION_POPUP_RESIZE, { width, height }),
    close: () => ipcRenderer.send(IPC.PERMISSION_POPUP_CLOSE),
    respond: (id, decision) => ipcRenderer.invoke(IPC.PERMISSION_RESPOND, id, decision),
  };
  contextBridge.exposeInMainWorld("piBrowserPermissionPopup", permissionPopup);
} else if (process.argv.includes("--pibrowser-browser-menu")) {
  if (process.argv.includes("--pibrowser-extension-actions")) injectBrowserAction();
  const menu: BrowserMenuPopupApi = {
    onState: (listener) => on(IPC.BROWSER_MENU_STATE, listener),
    ready: () => ipcRenderer.send(IPC.BROWSER_MENU_READY),
    resize: (height) => ipcRenderer.send(IPC.BROWSER_MENU_RESIZE, height),
    select: (action) => ipcRenderer.invoke(IPC.BROWSER_MENU_SELECT, action),
    close: (restoreFocus) => ipcRenderer.send(IPC.BROWSER_MENU_CLOSE, restoreFocus),
  };
  contextBridge.exposeInMainWorld("piBrowserBrowserMenu", menu);
} else if (process.argv.includes("--pibrowser-omnibox-popup")) {
  // Same restriction for the omnibox suggestions view: it only receives rows and reports pointer intent.
  const omniboxPopup: OmniboxPopupApi = {
    onState: (listener) => on(IPC.OMNIBOX_POPUP_STATE, listener),
    ready: () => ipcRenderer.send(IPC.OMNIBOX_POPUP_READY),
    hover: (version, index) => ipcRenderer.send(IPC.OMNIBOX_POPUP_HOVER, version, index),
    choose: (version, index, disposition) => ipcRenderer.send(IPC.OMNIBOX_POPUP_CHOOSE, version, index, disposition),
    remove: (version, index) => ipcRenderer.send(IPC.OMNIBOX_POPUP_REMOVE, version, index),
    switchTab: (version, index) => ipcRenderer.send(IPC.OMNIBOX_POPUP_SWITCH, version, index),
  };
  contextBridge.exposeInMainWorld("piBrowserOmniboxPopup", omniboxPopup);
} else if (process.argv.includes("--pibrowser-status-bubble")) {
  // The status bubble view only receives the link under the pointer and reports its own size.
  const statusBubble: StatusBubbleApi = {
    ready: () => ipcRenderer.send(IPC.STATUS_BUBBLE_READY),
    onUrl: (listener) => onArgs(IPC.STATUS_BUBBLE_URL, listener),
    onStyle: (listener) => on(IPC.STATUS_BUBBLE_STYLE, listener),
    onHide: (listener) => on(IPC.STATUS_BUBBLE_HIDE, listener),
    resize: (width, height, expand) => ipcRenderer.send(IPC.STATUS_BUBBLE_RESIZE, width, height, expand),
    hidden: () => ipcRenderer.send(IPC.STATUS_BUBBLE_HIDDEN),
    pointer: (x, y) => ipcRenderer.send(IPC.STATUS_BUBBLE_POINTER, x, y),
  };
  contextBridge.exposeInMainWorld("piBrowserStatusBubble", statusBubble);
} else if (process.argv.includes("--pibrowser-shell-tooltip")) {
  // The shell tooltip view only receives the tooltip the shell placed; the shell keeps the pointer,
  // the `title` and the placement. A press that lands inside the view is reported, since the shell
  // document never sees it.
  const shellTooltip: ShellTooltipApi = {
    ready: () => ipcRenderer.send(IPC.SHELL_TOOLTIP_READY),
    onState: (listener) => on(IPC.SHELL_TOOLTIP_STATE, listener),
    pointer: () => ipcRenderer.send(IPC.SHELL_TOOLTIP_POINTER),
  };
  contextBridge.exposeInMainWorld("piBrowserShellTooltip", shellTooltip);
} else if (process.argv.includes("--pibrowser-translate-bubble")) {
  // The translate bubble view only receives the active tab's translation state and reports its card
  // and the card's buttons; the actions belong to the shell's TranslateManager.
  const translateBubble: TranslateBubbleApi = {
    ready: () => ipcRenderer.send(IPC.TRANSLATE_BUBBLE_READY),
    onState: (listener) => on(IPC.TRANSLATE_BUBBLE_STATE, listener),
    resize: (token, width, height) => ipcRenderer.send(IPC.TRANSLATE_BUBBLE_RESIZE, token, width, height),
    move: (token, deltaX, deltaY) => ipcRenderer.send(IPC.TRANSLATE_BUBBLE_MOVE, token, deltaX, deltaY),
    action: (token, kind, value) => ipcRenderer.invoke(IPC.TRANSLATE_BUBBLE_ACTION, token, kind, value),
  };
  contextBridge.exposeInMainWorld("piBrowserTranslateBubble", translateBubble);
} else if (process.argv.includes("--pibrowser-agent-floating")) {
  const floatingPanel: FloatingPanelApi = {
    state: () => ipcRenderer.invoke(IPC.SHELL_FLOATING_PANEL_STATE),
    onCloseRequested: (listener) => on(IPC.SHELL_FLOATING_PANEL_CLOSE_REQUEST, listener),
    attach: (transfer) => ipcRenderer.invoke(IPC.SHELL_ATTACH_FLOATING_PANEL, transfer),
    close: (transfer) => ipcRenderer.invoke(IPC.SHELL_CLOSE_FLOATING_PANEL, transfer),
  };
  contextBridge.exposeInMainWorld("piBrowserFloatingPanel", floatingPanel);
  contextBridge.exposeInMainWorld("piBrowser", { tabs, omnibox, agent, history, browserHistory, bookmarks, downloads, permissions, auth, settings, companion, projects, scheduledTasks, shell, plugins, chromeExtensions, chromeImport, translation });
} else {
contextBridge.exposeInMainWorld("piBrowser", { tabs, omnibox, agent, history, browserHistory, bookmarks, downloads, permissions, auth, settings, companion, projects, scheduledTasks, shell, plugins, chromeExtensions, chromeImport, translation });
}
