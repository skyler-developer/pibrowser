// Shell main process. Each window owns its tabs and one agent process; settings and task history are
// global. Remote debugging is turned on for loopback only so the agent processes can drive tabs over CDP.

import { BrowserWindow, Menu, MenuItem, WebContentsView, app, clipboard, dialog, globalShortcut, ipcMain, nativeTheme, powerMonitor, safeStorage, session, shell, type WebContents } from "electron";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMode, AgentSettings } from "@pibrowser/agent-core";
import type { ProductMenuItem, ProductMenuRequest } from "@pibrowser/plugin-sdk";
import {
  IPC,
  LAYOUT,
  clampPanelWidth,
  INTERNAL_PAGES,
  internalPageForUrl,
  maxPanelWidth,
  type AgentState,
  type AppSettingsView,
  type AreaCaptureResult,
  type BookmarkEntry,
  type BrowserMenuPageAction,
  type BrowserMenuState,
  type ChromeImportOptions,
  type ConversationDetail,
  type HistoryForkBoundary,
  type InternalPage,
  type LayoutState,
  type ModelProviderSettings,
  type OmniboxPopupRow,
  type OmniboxPopupState,
  type OmniboxSuggestion,
  type PermissionDecision,
  type PermissionKind,
  type ProjectRef,
  type ProjectsView,
  parseShellTooltipState,
  type SiteInfoPopupState,
  type TabSummary,
} from "../shared/ipc";
import { AgentProcess } from "./agent";
import { AreaCapture, CAPTURE_ACCELERATOR, isCaptureShortcut } from "./area-capture";
import { PageElementPicker } from "./page-element-picker";
import { ConversationClaims } from "./conversation-claims";
import { CompanionService } from "./companion";
import { CliBridge } from "./cli-bridge";
import { removeControlState, removeEndpoint, writeControlState } from "./cli-endpoint";
import { cliLauncherStatus, installCliLauncher } from "./cli-install";
import { CliService } from "./cli-service";
import { blockedTaskHost } from "../shared/blocked-host";
import { isTaskPageUrl } from "./task-browser";
import { engineSearchUrl, resolveInput } from "./address";
import { IMAGE_SEARCH_URL, isWebUrl, pageMenuItems, type PageMenuTarget, type PageTranslateItem } from "./page-menu";
import { BookmarkStore } from "./bookmarks";
import { ChromeExtensionHost } from "./chrome-extensions";
import { chromeUserDataDir, sweepHistoryCopies } from "./chrome-import";
import { ChromeImportService } from "./chrome-import-service";
import type { ChromeCookieSeed } from "./chrome-import";
import { readChromeCookieKey } from "./chrome-keychain";
import { resolveDiscoverRequest } from "./discovery-request";
import { DownloadManager } from "./downloads";
import { HistoryStore } from "./history-store";
import { safeFileName } from "./file-name";
import { previewLocalImage } from "./local-file-preview";
import { replayFileName, replayHtml } from "./replay-export-file";
import { safeStorageKeyEncryption } from "./keychain";
import { SettingsStore, isThemePreference, loadDevEnv, resolveAgentProvider, type AppSettings } from "./settings";
import { SerializedQueue } from "./serialized-queue";
import { isManagedSessionFilePath } from "./session-file";
import { clampHistoryColumnWidth } from "../shared/history-column";
import { HOME_URL, TabManager, type PageContextMenu } from "./tabs";
import { attachFaviconProtocol, favicons } from "./favicons";
import { StatusBubble } from "./status-bubble";
import { ShellTooltip } from "./shell-tooltip";
import { PermissionPromptView } from "./permission-prompt-view";
import { TranslateBubble } from "./translate-bubble";
import { detectTranslationLanguage, TranslateManager } from "./translate";
import { editTranslationList, isTranslationSection, readTranslationPreferences, TRANSLATION_LIMIT, type TranslationPreferences } from "../shared/translation";
import { TaskStore } from "./task-store";
import { ScheduledTasks } from "./scheduled-tasks";
import { buildAppMenu } from "./menu";
import { NetworkLog } from "./network-log";
import { ConsoleLog } from "./console-log";
import { ENGINE_SEARCH_NAMES, fetchSuggestions } from "./search";
import { ZoomStore } from "./zoom-store";
import { PluginHost } from "./plugin-host";
import { allowedRevealPath, canonicalProjectDirectory, ProjectStore } from "./project-store";
import { parsePromptImages, parsePromptMarkup } from "./prompt-images";
import { uiLanguage, t } from "./ui-text";
import { isElementPickId, parsePromptHtmlContent, parsePromptReferences } from "./prompt-references";
import type { PluginAction, PluginResult, PluginToolbarItem, PluginView } from "../shared/plugins";
import type { ScheduleDraft } from "../shared/scheduled-tasks";

/** The persistent partition keeps logins across launches (ADR 0007). */
const MAIN_PARTITION = "persist:pibrowser-main";
/** Display name for the Dock, app menu and window titles. The userData path follows this name
 * (derived by Electron before whenReady). */
const APP_NAME = "PI 浏览器";
const IS_MAC = process.platform === "darwin";
const IS_WINDOWS = process.platform === "win32";
const BROWSER_MENU_WIDTH = 288;
const BROWSER_MENU_SHADOW = 12;
/** How long an open menu may take to report its size before it counts as failed and its view is replaced. */
const BROWSER_MENU_TIMEOUT_MS = 3000;
/** ⌘R on a shell-drawn internal page re-reads its data instead of reloading the empty document. */
const INTERNAL_PAGE_RELOAD: Partial<Record<InternalPage, string>> = {
  settings: IPC.SETTINGS_RELOAD,
  projects: IPC.PROJECTS_RELOAD,
  "scheduled-tasks": IPC.SCHEDULED_TASKS_CHANGED,
  downloads: IPC.DOWNLOADS_RELOAD,
  history: IPC.BROWSER_HISTORY_RELOAD,
  extensions: IPC.CHROME_EXTENSIONS_RELOAD,
  "quick-translate": IPC.TRANSLATION_RELOAD,
};
type BrowserMenuResult = BrowserMenuPageAction | "restore-focus" | null;
/** Sidebar show/hide transition: one eased width sweep, re-laid out at roughly display rate. */
const PANEL_TOGGLE_MS = 220;
const PANEL_TOGGLE_FRAME_MS = 16;
// Must run before whenReady: Electron derives the userData path from this name.
app.setName(APP_NAME);
const SHELL_USER_AGENT = app.userAgentFallback;
// Some web IDEs use the Electron UA token to select a desktop provider that needs a preload IPC
// bridge. Web tabs lack that bridge. Chromium also uses the global fallback for the first
// navigation of page-opened tabs, so strip the token before Electron creates any sessions.
app.userAgentFallback = SHELL_USER_AGENT.replace(/\s+Electron\/\d+(?:\.\d+)*(?=\s|$)/, "");

function shellBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? "#1f1f23" : "#f4f4f5";
}

/** Windows keeps only the system caption buttons over the tab strip; their box takes the strip's
 * `--chrome` background and `--fg` glyphs (app.css) so the top row reads as one band. */
function windowControlsOverlay() {
  return nativeTheme.shouldUseDarkColors
    ? { color: "#2d2c2d", symbolColor: "#f4f4f5", height: LAYOUT.tabStripHeight }
    : { color: "#f8f8f8", symbolColor: "#18181b", height: LAYOUT.tabStripHeight };
}

/** Row height and inner padding of the suggestions view, from the `.suggestions` and `.suggest-row`
 * rules in app.css; the view's height follows from the row count. */
const OMNIBOX_POPUP_ROW = 38;
const OMNIBOX_POPUP_FRAME = 8;
/** The most rows and text the suggestions view accepts; the shell shows at most 8 rows. */
const OMNIBOX_POPUP_MAX_ROWS = 8;
const OMNIBOX_POPUP_MAX_TEXT = 2048;

/** Checks the shell's suggestions state at the IPC boundary: bounded rows, an in-range selection
 * and finite geometry. Returns null for anything else, which the caller treats as "hide". */
function parseOmniboxPopupState(input: unknown): OmniboxPopupState | null {
  if (typeof input !== "object" || input === null) return null;
  const value = input as Record<string, unknown>;
  const { version, rows, selected, draft, bounds } = value;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) return null;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > OMNIBOX_POPUP_MAX_ROWS) return null;
  if (typeof selected !== "number" || !Number.isInteger(selected) || selected < -1 || selected >= rows.length) return null;
  if (typeof draft !== "string" || draft.length > OMNIBOX_POPUP_MAX_TEXT) return null;
  if (typeof bounds !== "object" || bounds === null) return null;
  const { x, y, width } = bounds as Record<string, unknown>;
  if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" ||
    ![x, y, width].every((n) => Number.isFinite(n)) || width <= 0) return null;
  const parsed: OmniboxPopupRow[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) return null;
    const { kind, text, detail, open } = row as Record<string, unknown>;
    if ((kind !== "search" && kind !== "url" && kind !== "history" && kind !== "suggest") || typeof text !== "string" || text.length > OMNIBOX_POPUP_MAX_TEXT) return null;
    if (detail !== undefined && (typeof detail !== "string" || detail.length > OMNIBOX_POPUP_MAX_TEXT)) return null;
    if (open !== undefined && typeof open !== "boolean") return null;
    const parsedRow: OmniboxPopupRow = { kind, text };
    if (detail) parsedRow.detail = detail;
    if (open) parsedRow.open = true;
    parsed.push(parsedRow);
  }
  return { version, rows: parsed, selected, draft, bounds: { x, y, width } };
}

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

// Chromium reads --remote-debugging-port once, during browser startup; appending the switch after
// "ready" has fired is silently ignored, and after the first await inside main() "ready" may
// already have fired. An embedder that imports this module from an in-process harness therefore
// appends the switches itself during its own synchronous entry evaluation and hands the port over
// through this environment variable; the app then reuses it instead of picking a free port. The
// default path (no variable set) is unchanged.
const pinnedDebugPortEnv = Number(process.env.PI_BROWSER_DEBUG_PORT);
const pinnedDebugPort = Number.isInteger(pinnedDebugPortEnv) && pinnedDebugPortEnv > 0 && pinnedDebugPortEnv < 65536 ? pinnedDebugPortEnv : null;

/** The window's browser menu view, created with the window and kept loaded. A menu that builds a
 * renderer process and parses the shell bundle on every click needs hundreds of milliseconds to
 * appear, and whatever happens in that window (a second press, the window losing focus) cancels a
 * menu the user never saw. One view per window makes an open a state push, a size report and a show. */
interface BrowserMenuView {
  view: WebContentsView;
  contents: WebContents;
  /** The renderer subscribed to its state; a state pushed before that is sent when it arrives. */
  ready: boolean;
  /** Whether the view is in the window's content view. */
  attached: boolean;
  /** The state the open menu draws; null while no menu is open. */
  state: BrowserMenuState | null;
  /** The open menu's size report; null while no menu is open. */
  measure: ((height: number) => void) | null;
  /** Reports that the view itself is gone (it crashed, was destroyed or failed to load). */
  fail: ((error: Error) => void) | null;
  /** What the open menu's rows act on: the plugin commands and the active tab when it opened. */
  toolbar: PluginToolbarItem[];
  active: TabSummary | undefined;
}

interface Shell {
  win: BrowserWindow;
  recordingTranslationShortcut?: boolean;
  tabs: TabManager;
  agent: AgentProcess;
  elementPicker?: PageElementPicker;
  /** Rail collapse is per-window state, mirrored to the renderer. */
  railCollapsed: boolean;
  /** Agent sidebar visibility (A6); the user's own switch (Cmd-\, the View menu, the toolbar button).
   * Task tabs never change it: nothing closes it for a task page and nothing reopens it afterwards. */
  panelVisible: boolean;
  /** In-flight show/hide transition of the sidebar: the width currently applied and its timer. */
  panelAnim?: { from: number; to: number; current: number; start: number; timer: NodeJS.Timeout } | null;
  /** Native fullscreen is published only once the title and traffic-light state have been updated. */
  fullScreen: boolean;
  temporary: boolean;
  /** Session partition of the window's tabs; a window opened from it keeps the same login state. */
  partition: string;
  siteInfo?: { context: string; close(focus?: SiteInfoPopupState["focus"]): void };
  /** The permission bubble under the omnibox chip (E4), created on first use and reused per window. */
  permissionPrompt?: PermissionPromptView;
  /** The open toolbar menu; `action` runs after it is taken off the window and settles its promise. */
  browserMenu?: { close(result?: BrowserMenuResult, action?: () => Promise<unknown>): void };
  /** The menu view the open menu lives in; it outlives the menu and is replaced when it fails. */
  browserMenuView?: BrowserMenuView;
  /** The omnibox suggestions view (D4), kept per window and shown while the shell has rows for it.
   * `request` numbers the latest show or hide so a load finishing late cannot show rows the shell closed;
   * `attached` says whether the view is in the window's content view (it is attached only once loaded). */
  omniboxPopup?: { view: WebContentsView; state: OmniboxPopupState | null; request: number; attached: boolean };
  /** The background tab last opened from the address bar, and whether its view has taken the
   * native focus since that open (the shell returns it right back); see resolveOmniboxBlur. */
  backgroundOpen?: { tabId: string; bounced: boolean };
  /** The link-under-pointer bubble (main/status-bubble.ts), one per window, shown above the page views. */
  statusBubble?: StatusBubble;
  /** The page-translation bubble (main/translate-bubble.ts), one per window, shown above the page views. */
  translateBubble?: TranslateBubble;
  /** The shell tooltip (main/shell-tooltip.ts), one per window, shown above the page views. */
  tooltip?: ShellTooltip;
  /** Page translation state machine (main/translate.ts): one entry per tab, driven by the page menu. */
  translate?: TranslateManager;
  /** Identifies the latest page context menu request while its translation entry is prepared. */
  pageMenuRequest?: symbol;
  /** The canonical folder this window's native project picker just returned. `projects.create` may
   * register only this path, so the renderer cannot turn an arbitrary directory into a project cwd
   * (ADR 0016 decision 2: the renderer names projects by id, never by filesystem path). */
  pickedProjectPath?: string;
  /** The folder this window's native deliverables picker just returned; a settings save may switch
   * the deliverables directory to it even when it did not exist before. A one-time token: the next
   * successful save from this window clears it, whether or not that save carried the directory. */
  pickedWorkspaceDir?: string;
}

export class ShellApp {
  private readonly shells = new Map<number, Shell>();
  private readonly translationCache = new Map<string, string>();
  private readonly areaCapture = new AreaCapture();
  private lastFocusedShell?: Shell;
  private readonly closingAgents = new Set<AgentProcess>();
  private readonly settingsStore: SettingsStore;
  private readonly tasks: TaskStore;
  private readonly companion: CompanionService;
  private readonly scheduledTasks: ScheduledTasks;
  private readonly history: HistoryStore;
  private readonly bookmarks: BookmarkStore;
  private readonly chromeImport: ChromeImportService;
  private readonly downloads = new DownloadManager();
  private readonly zoom: ZoomStore;
  private readonly plugins: PluginHost;
  private readonly projects: ProjectStore;
  private chromeExtensions: ChromeExtensionHost | null = null;
  private chromeExtensionsReady: Promise<void> | null = null;
  private settings!: AppSettings;
  private readonly settingsUpdates = new SerializedQueue();
  /** Prevents the quit dialog from re-triggering once the user already confirmed. */
  private quitConfirmed = false;
  private quitPromptOpen = false;
  /** Sessions that already have download/permission handlers attached. */
  private readonly attachedSessions = new WeakSet<Electron.Session>();
  /** "allow-always"/"deny" decisions per origin+permission kind (session lifetime; Chrome persists theirs). */
  private readonly permissionDecisions = new Map<string, PermissionDecision>();
  /** Native project picker is shared by all windows; only one may wait for a folder at a time. */
  private projectPickerActive = false;
  private nextPermissionId = 1;
  /** Debounces panel-width persistence: a drag sends a width every frame. */
  private panelWidthSaveTimer: NodeJS.Timeout | null = null;
  private historyColumnWidthSaveTimer: NodeJS.Timeout | null = null;
  private readonly pendingPermissions = new Map<number, { webContentsId: number; tabId: string; win: BrowserWindow; origin: string; host: string; kinds: PermissionKind[]; permission: string; callback: (granted: boolean) => void }>();
  private readonly pendingAuth = new Map<number, { webContentsId: number; win: BrowserWindow; answer: (credentials: string[] | null) => void }>();
  private nextAuthId = 1;
  /** Hosts whose certificate error the user chose to ignore; forgotten when the app quits. */
  private readonly insecureHosts = new Set<string>();
  /** Distinguishes the network log directories of successive windows (tab ids restart at tab-1 in each). */
  private windowSeq = 0;
  /** Numbers the toolbar menu's opens, so each one mounts a fresh list in its view (BrowserMenuState.visit). */
  private browserMenuVisit = 0;

  constructor(
    private readonly debuggingPort: number,
    private readonly userData: string,
  ) {
    // app.getPath("downloads") follows the OS's real Downloads folder, including Windows folder redirection.
    // A packaged build defaults the external Agent CLI on; unpackaged dev and verify runs stay off
    // so a throwaway profile never installs a dev launcher over ~/.local/bin/pibrowser-cli.
    this.settingsStore = new SettingsStore(userData, safeStorageKeyEncryption, join(app.getPath("downloads"), "PI 浏览器"), app.isPackaged);
    this.tasks = new TaskStore(userData, () => this.runningTaskIds());
    this.companion = new CompanionService({
      userData,
      development: !app.isPackaged,
      encryption: safeStorageKeyEncryption,
      tasks: this.tasks,
      agentFor: (file) => {
        const holder = file ? this.conversationClaims.owner(file) : undefined;
        if (holder !== undefined) {
          const owner = this.shells.get(holder);
          return owner && !owner.temporary && !owner.win.isDestroyed() ? owner.agent : undefined;
        }
        const normal = [...this.shells.values()].filter(({ win, temporary }) => !temporary && !win.isDestroyed());
        return (normal.find(({ win }) => win.isFocused()) ?? normal[0])?.agent;
      },
      activeAgent: (taskId) => [...this.shells.values()].find(({ win, temporary, agent }) => !temporary && !win.isDestroyed() && agent.runningTaskIds().has(taskId))?.agent,
      onChange: (view) => {
        for (const { win, temporary } of this.shells.values()) {
          if (!temporary && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.COMPANION_CHANGED, view);
        }
      },
    });
    this.scheduledTasks = new ScheduledTasks(userData, {
      runner: () => {
        const windows = [...this.shells.values()].filter((window) => !window.temporary && !window.win.isDestroyed());
        const owner = windows.find((window) => window.win.isFocused()) ?? windows[0];
        return owner ? (task) => this.runScheduledTask(owner, task) : undefined;
      },
      cancel: (taskId) => {
        for (const { agent } of this.shells.values()) if (agent.runningTaskIds().has(taskId)) agent.cancel(taskId);
      },
      taskOutcome: (taskId) => this.tasks.outcome(taskId),
      changed: () => {
        for (const { win, temporary } of this.shells.values()) {
          if (!temporary && !win.isDestroyed()) win.webContents.send(IPC.SCHEDULED_TASKS_CHANGED);
        }
      },
    });
    this.history = new HistoryStore(userData);
    this.bookmarks = new BookmarkStore(userData);
    this.chromeImport = new ChromeImportService({
      chromeUserDataDir: () => chromeUserDataDir(),
      bookmarks: this.bookmarks,
      history: this.history,
      extensionHost: () => this.readyExtensionHost(),
      cookieKey: (chromeUserDataDir) => readChromeCookieKey(chromeUserDataDir),
      setCookie: (cookie) => setImportedCookie(cookie),
      settings: () => this.settings,
      saveSettings: (next) => {
        // Settings writes run one at a time; the import owns only its two fields, so a save it
        // passed over keeps whatever another writer stored while the import was running.
        void this.settingsUpdates.run(async () => {
          const merged: AppSettings = {
            ...this.settings,
            chromeImportPromptDismissed: next.chromeImportPromptDismissed,
            ...(next.lastChromeImport ? { lastChromeImport: next.lastChromeImport } : {}),
          };
          this.settingsStore.save(merged);
          this.settings = merged;
          this.publishSettingsChange();
        }).catch((error) => console.warn("[settings] failed to save the Chrome import state:", error));
      },
    });
    this.zoom = new ZoomStore(userData);
    this.plugins = new PluginHost(userData, () => this.publishPlugins());
    this.projects = new ProjectStore(userData);
  }

  get agentDir(): string {
    return join(this.userData, "agent");
  }

  private runScheduledTask(owner: Shell, task: ScheduleDraft): Promise<string> {
    return owner.agent.prompt(task.prompt, {
      title: task.name, mode: "local", source: null, sourceDetached: true, taskPagesOnly: true, builtinByDesign: true,
    });
  }

  /** Settings as the agent process needs them: one provider, one model, and that provider's key —
   * never the whole key map. */
  async agentSettings(): Promise<AgentSettings> {
    const settings = this.settings;
    const provider = resolveAgentProvider(settings);
    const apiKey = (await this.settingsStore.loadApiKey(provider.id)) ?? "";
    return {
      provider,
      apiKey,
      workspaceDir: settings.workspaceDir,
      blockedSites: settings.blockedSites,
    };
  }

  async start(): Promise<void> {
    this.settings = this.settingsStore.load();
    nativeTheme.themeSource = this.settings.theme;
    const applyColorScheme = () => {
      for (const { win, tabs } of this.shells.values()) {
        win.setBackgroundColor(shellBackgroundColor());
        if (IS_WINDOWS) win.setTitleBarOverlay(windowControlsOverlay());
        // The scheme also decides the task group home's icon, which the summaries carry.
        tabs.refresh();
      }
    };
    nativeTheme.on("updated", applyColorScheme);
    app.once("will-quit", () => nativeTheme.off("updated", applyColorScheme));
    // Network logs die with their tabs; whatever is on disk is from a crashed or killed previous run.
    await NetworkLog.purge(this.userData);
    await ConsoleLog.purge(this.userData);
    await sweepHistoryCopies();
    await this.plugins.load();
    app.once("will-quit", () => this.plugins.dispose());
    this.registerQuitGuard();
    this.registerCertificateOverride();
    // Downloads and permission prompts are per-session (main profile plus every temporary window).
    app.on("session-created", (created) => this.attachSession(created));
    this.downloads.onChange(() => {
      for (const shell of this.shells.values()) shell.win.webContents.send(IPC.DOWNLOADS_CHANGED, this.downloads.list());
    });
    this.bookmarks.onChange(() => {
      for (const shell of this.shells.values()) {
        shell.browserMenu?.close();
        // The first or last bookmark adds or removes the band the page views sit below.
        shell.tabs.layout();
        shell.win.webContents.send(IPC.BOOKMARKS_CHANGED, this.bookmarks.list());
        shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
      }
    });
    const browserSession = session.fromPartition(MAIN_PARTITION);
    this.attachSession(browserSession);
    // The shell's own views use the default session, separate from the browser-tab partitions.
    session.defaultSession.setUserAgent(SHELL_USER_AGENT);
    attachFaviconProtocol(session.defaultSession);
    this.chromeExtensions = new ChromeExtensionHost({
      userData: this.userData,
      partition: MAIN_PARTITION,
      onChanged: () => this.publishChromeExtensions(),
      promptOwner: (contents) => {
        const candidates = [...this.shells.values()].filter((candidate) => !candidate.temporary && !candidate.win.isDestroyed());
        if (contents) return candidates.find((candidate) => candidate.tabs.findByWebContentsId(contents.id))?.win;
        return (candidates.find((candidate) => candidate.win.isFocused()) ?? candidates[0])?.win;
      },
      createTab: (details) => this.extensionCreateTab(details),
      selectTab: (tab, window) => this.extensionSelectTab(tab, window),
      removeTab: (tab, window) => this.extensionRemoveTab(tab, window),
      createWindow: async (details) => {
        if (details.incognito) throw new Error("扩展不能在临时窗口中创建标签");
        const urls = details.url ? Array.isArray(details.url) ? details.url : [details.url] : undefined;
        return (await this.openWindow({ partition: MAIN_PARTITION, initialUrls: urls })).win;
      },
      removeWindow: (window) => {
        for (const shellRecord of this.shells.values()) if (shellRecord.win === window) shellRecord.win.close();
      },
      assignTabDetails: (details, contents) => {
        const shellRecord = [...this.shells.values()].find((candidate) => candidate.tabs.findByWebContentsId(contents.id));
        const id = shellRecord?.tabs.findByWebContentsId(contents.id);
        if (!shellRecord || !id) return;
        details.index = shellRecord.tabs.indexOf(id);
        details.pinned = Boolean(shellRecord.tabs.tab(id)?.pinned);
        details.incognito = shellRecord.temporary;
      },
    });
    // A restored extension can request windows.create before the default window exists.
    this.registerIpc();
    this.chromeExtensionsReady = this.chromeExtensions.start();
    await this.chromeExtensionsReady;
    // External Agent CLI control plane (ADR 0028): failing to start never blocks the browser, the
    // CLI just reports it down.
    app.once("will-quit", () => {
      this.cliShuttingDown = true;
      this.stopExternalAgentCli();
      removeControlState(this.userData);
    });
    await this.settingsUpdates.run(() => this.syncExternalAgentCli());
    try {
      if (globalShortcut.register(CAPTURE_ACCELERATOR, () => this.requestAreaCapture())) {
        app.once("will-quit", () => globalShortcut.unregister(CAPTURE_ACCELERATOR));
      }
    } catch {
      // The application menu still supplies the accelerator when the OS cannot register it globally.
    }
    this.rebuildMenu();
    await this.openWindow({ partition: MAIN_PARTITION });
    await this.companion.restore().catch(() => console.warn("[companion] could not start mobile connection"));
    const resumeSchedules = () => this.scheduledTasks.wake();
    powerMonitor.on("resume", resumeSchedules);
    // Stop admitting new work as quit starts. An initial quit cancelled by the confirmation
    // dialog has already set defaultPrevented and leaves the scheduler running.
    app.on("before-quit", (event) => {
      if (!event.defaultPrevented) {
        this.scheduledTasks.dispose();
        this.companion.close();
      }
    });
    app.once("will-quit", () => {
      powerMonitor.off("resume", resumeSchedules);
    });
    this.scheduledTasks.start();
  }

  private cli?: CliService;
  private cliShuttingDown = false;

  private stopExternalAgentCli(): void {
    const service = this.cli;
    this.cli = undefined;
    try {
      if (service) service.stop();
      else removeEndpoint(this.userData);
    } catch (error) {
      console.error("[cli] control plane cleanup failed:", error);
    }
  }

  /** Reconciles the CLI with the saved switch within the settings queue, so a start and stop
   * cannot race to publish the shared endpoint. */
  private async syncExternalAgentCli(): Promise<void> {
    if (this.cliShuttingDown) return;
    const enabled = this.settings.externalAgentCli;
    try {
      writeControlState(this.userData, enabled, process.pid);
    } catch (error) {
      console.error("[cli] could not publish the control-plane switch:", error);
    }
    if (!enabled) {
      this.stopExternalAgentCli();
      return;
    }
    this.ensureCliLauncher();
    if (this.cli) return;
    removeEndpoint(this.userData);
    const service = new CliService({
      cliDir: this.cliDirectory(),
      onFailure: (error) => {
        if (this.cli === service) this.cli = undefined;
        console.error("[cli] local listener stopped:", error);
      },
      userData: this.userData,
      browserPid: process.pid,
      delegate: new CliBridge({ shells: () => [...this.shells.values()].filter((shell) => !shell.temporary && !shell.win.isDestroyed()).map((shell) => ({ agent: shell.agent })) }),
    });
    this.cli = service;
    try {
      await service.start();
    } catch (error) {
      this.cli = undefined;
      if (!this.cliShuttingDown) console.error("[cli] control plane failed to start:", error);
    }
  }

  private cliDirectory(): string {
    return app.isPackaged ? join(process.resourcesPath, "cli") : join(dirname(fileURLToPath(import.meta.url)), "..", "cli");
  }

  /** Best-effort refresh of the launcher (~/.local/bin/pibrowser-cli, or .cmd on Windows); a failure never blocks the browser. */
  private ensureCliLauncher(): void {
    const mainDir = dirname(fileURLToPath(import.meta.url));
    const bundled = join(this.cliDirectory(), "pibrowser-cli.js");
    const entry = app.isPackaged || existsSync(bundled) ? bundled : resolve(mainDir, "../../../../packages/cli/bin/pibrowser-cli.mjs");
    // Packaged: the app executable starts the browser directly. Development: Electron needs the app directory.
    const appPath = app.isPackaged ? undefined : resolve(mainDir, "../..");
    try {
      installCliLauncher({ executable: process.execPath, entry, ...(appPath !== undefined ? { appPath } : {}) });
    } catch (error) {
      console.error("[cli] launcher install failed:", error);
    }
  }

  private readonly taskPagePolicies = new Map<number, (host: string) => void>();

  /** Which window holds each conversation session file in its agent process (one conversation,
   * one window); all windows' agent processes claim and release through this shared registry. */
  private readonly conversationClaims = new ConversationClaims();
  private readonly forkingSessionFiles = new Set<string>();

  /** Wires download tracking and the custom permission prompts onto one session. */
  private attachSession(target: Electron.Session): void {
    if (this.attachedSessions.has(target)) return;
    this.attachedSessions.add(target);
    // The response is only a history entry for Chromium. Its native view has no privileged preload.
    target.protocol.handle("pibrowser", ({ url }) => {
      const page = internalPageForUrl(url);
      if (!page) return new Response(null, { status: 404 });
      return new Response(`<!doctype html><meta charset=utf-8><title>${INTERNAL_PAGES[page].title}</title>`, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" },
      });
    });
    this.downloads.attach(target, (id, urlChain) => {
      const owner = this.shells.get(id) ?? [...this.shells.values()].find((shell) => shell.tabs.findByWebContentsId(id));
      if (!owner) return;
      const { win, tabs } = owner;
      // Capture the window now so closing or switching the source tab doesn't lose the result.
      return (feedback) => {
        if (win.isDestroyed() || win.webContents.isDestroyed()) return;
        win.webContents.send(IPC.DOWNLOADS_FEEDBACK, feedback);
        if (feedback.state === "started") tabs.dismissDownloadPopup(id, urlChain);
      };
    });
    target.webRequest.onBeforeRequest((request, callback) => {
      const policy = request.webContentsId === undefined ? undefined : this.taskPagePolicies.get(request.webContentsId);
      if (!policy) return callback({});
      const host = blockedTaskHost(request.url, this.settings.blockedSites);
      if (host) policy(host);
      const scheme = URL.parse(request.url)?.protocol;
      const allowed = scheme === "ws:" || scheme === "wss:" || isTaskPageUrl(request.url) || scheme === "blob:" || scheme === "data:";
      callback({ cancel: Boolean(host) || !allowed });
    });
    // Service/shared workers do not always carry a WebContents id. Existing registrations are
    // bypassed by the task debugger; prevent new workers in task documents without changing normal tabs.
    target.webRequest.onHeadersReceived((request, callback) => {
      if (request.webContentsId === undefined || !this.taskPagePolicies.has(request.webContentsId) || (request.resourceType !== "mainFrame" && request.resourceType !== "subFrame")) return callback({});
      const responseHeaders = { ...request.responseHeaders };
      const key = Object.keys(responseHeaders).find((name) => name.toLowerCase() === "content-security-policy") ?? "Content-Security-Policy";
      responseHeaders[key] = [...(responseHeaders[key] ?? []), "worker-src 'none'"];
      callback({ responseHeaders });
    });
    target.setPermissionRequestHandler((webContents, permission, callback, details) => {
      this.requestPermission(webContents.id, permission, details, callback);
    });
    target.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      if (!webContents) return false;
      // A permission the shell grants without asking also reads as granted here, so pages see one answer.
      if (SILENT_PERMISSIONS.has(permission)) return true;
      // A media check names the camera, the microphone or neither; an unnamed one passes only when both are allowed.
      const kinds: PermissionKind[] = permission === "media"
        ? details.mediaType === "video" ? ["camera"] : details.mediaType === "audio" ? ["microphone"] : ["camera", "microphone"]
        : permissionKindsOf(permission, []);
      const requestingUrl = details.requestingUrl || webContents.getURL();
      const reported = details.securityOrigin || requestingOrigin || originOf(requestingUrl);
      // requestPermission keys a local file as "file://" from its request URL. A check that reports
      // the local file's origin as "null" reads the same decision only with the same normalization;
      // an opaque embedded frame (about:srcdoc, sandboxed iframe) has a non-file URL and stays "null".
      const origin = reported === "null" && requestingUrl.startsWith("file:") ? "file://" : reported;
      return decisionKeys(kinds, permission).every((key) => this.permissionDecisions.get(`${origin}|${key}`) === "allow-always");
    });
  }

  /** Opens a mailto:, tel: or app link in its application. When a page asked for it, the user confirms
   * first, as Chrome does; an address the user typed opens directly. */
  private openExternal(url: string, ask: boolean): void {
    // The question is asynchronous: the main process keeps serving every window while it is up.
    const open = () => void shell.openExternal(url).catch(() => { /* No application claims the scheme; nothing opens. */ });
    if (!ask) {
      open();
      return;
    }
    void dialog.showMessageBox({
      type: "warning",
      message: t("要打开外部应用吗？", "Open in an external app?"),
      detail: `${url}\n${t("此链接将由其他应用打开。", "This link will be opened by another app.")}`,
      buttons: [t("取消", "Cancel"), t("打开", "Open")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }).then(({ response }) => {
      if (response === 1) open();
    });
  }

  /** Shows a server's login form in the strip of the window that owns the tab. */
  private requestAuth(webContentsId: number, server: string, realm: string, answer: (credentials: string[] | null) => void): void {
    const owner = [...this.shells.values()].find((s) => s.tabs.findByWebContentsId(webContentsId));
    if (!owner || owner.win.isDestroyed()) {
      answer(null);
      return;
    }
    const { win } = owner;
    owner.browserMenu?.close();
    // A second request from the same page (a rejected retry) replaces the form; the first is
    // cancelled so its request does not wait forever.
    this.cancelAuth(webContentsId, "superseded");
    const id = this.nextAuthId++;
    this.pendingAuth.set(id, { webContentsId, win, answer });
    win.webContents.send(IPC.AUTH_REQUEST, {
      id,
      title: realm ? t(`登录到“${realm}”`, `Sign in to "${realm}"`) : t(`登录到 ${server}`, `Sign in to ${server}`),
      message: t(`${server} 要求输入用户名和密码。`, `${server} requires a username and password.`),
    });
    this.notifyTaskHostEvent(webContentsId, { kind: "http-auth", state: "pending", origin: server });
  }

  /** Tells the task owning this page about a shell prompt the agent cannot see (ADR 0036), so the
   * task's receipts say why an action is waiting on the user instead of only timing out. */
  private notifyTaskHostEvent(webContentsId: number, event: { kind: "http-auth" | "permission" | "external-protocol"; state: "pending" | "resolved" | "blocked"; origin?: string; detail?: string }): void {
    const shellRecord = [...this.shells.values()].find((s) => s.tabs.findByWebContentsId(webContentsId));
    shellRecord?.agent?.notifyHostEvent(webContentsId, event);
  }

  /** System-side cancellation, not a user answer: the page that asked left (runs after the tab has
   * left its manager, hence the window is kept with the request) or a newer request replaced the form. */
  private cancelAuth(webContentsId: number, reason: "superseded" | "page closed" = "page closed"): void {
    for (const [id, pending] of this.pendingAuth) {
      if (pending.webContentsId !== webContentsId) continue;
      this.pendingAuth.delete(id);
      pending.answer(null);
      if (pending.win.isDestroyed()) continue;
      pending.win.webContents.send(IPC.AUTH_CANCEL, id);
      this.notifyTaskHostEvent(webContentsId, { kind: "http-auth", state: "resolved", detail: reason });
    }
  }

  /** Chromium refuses to load a page whose certificate fails verification. No blocking dialog
   * (ADR 0036): the default is deny and the shell navigation-error surface offers 仍要访问 for
   * bypassable errors; proceeding is remembered for the host until the app quits, as Chrome
   * remembers it for the session. */
  private registerCertificateOverride(): void {
    app.on("certificate-error", (event, _webContents, url, _error, _certificate, callback) => {
      event.preventDefault();
      let host = url;
      try { host = new URL(url).host || url; } catch { /* A URL Chromium rejected has no host to remember. */ }
      callback(this.insecureHosts.has(host));
    });
  }

  /** The navigation-error surface's 仍要访问: trust this page's host until the app quits. */
  private allowInsecureHost(url: string): void {
    try {
      const host = new URL(url).host;
      if (host) this.insecureHosts.add(host);
    } catch {
      // A URL that does not parse has no host to trust; reject the request.
    }
  }

  /** E4: turns a Chromium permission request into Chrome's prompt in the owning window: a chip in the omnibox
   * with the request bubble under it. Decisions made for every visit, and blocks, are applied without asking. */
  private requestPermission(webContentsId: number, permission: string, details: Electron.PermissionRequest, callback: (granted: boolean) => void): void {
    const shellRecord = [...this.shells.values()].find((s) => s.tabs.findByWebContentsId(webContentsId));
    const kinds = permissionKindsOf(permission, requestedMediaTypes(details));
    if (!shellRecord) {
      callback(false);
      return;
    }
    if (SILENT_PERMISSIONS.has(permission)) {
      callback(true);
      return;
    }
    const tabId = shellRecord.tabs.findByWebContentsId(webContentsId) ?? "";
    const requestingUrl = details.requestingUrl || shellRecord.tabs.tab(tabId)?.view.webContents?.getURL() || "";
    let origin = originOf(requestingUrl);
    // A URL whose origin does not parse (data:, about:blank, blob: with a null origin) is not a site a decision
    // can belong to, and Chrome refuses it; a local file shares one key with every other local file.
    if (origin === "null") {
      if (!requestingUrl.startsWith("file:")) {
        callback(false);
        return;
      }
      origin = "file://";
    }
    const stored = decisionKeys(kinds, permission).map((key) => this.permissionDecisions.get(`${origin}|${key}`));
    if (stored.every((decision) => decision === "allow-always")) {
      callback(true);
      return;
    }
    if (stored.some((decision) => decision === "deny")) {
      callback(false);
      return;
    }
    const host = origin === "file://" ? fileNameOf(requestingUrl) : hostOf(origin);
    const id = this.nextPermissionId++;
    this.pendingPermissions.set(id, { webContentsId, tabId, win: shellRecord.win, origin, host, kinds, permission, callback });
    shellRecord.browserMenu?.close();
    shellRecord.win.webContents.send(IPC.PERMISSION_REQUEST, { id, host, kinds, permission, tabId });
    this.notifyTaskHostEvent(webContentsId, { kind: "permission", state: "pending", origin, detail: kinds.join("+") });
  }

  /** The request is over without a user decision (the prompt expired or was superseded, the page that asked
   * navigated away or its tab closed): the page is refused, nothing is recorded, and the shell drops the prompt. */
  private dropPermission(id: number, reason: "ignored" | "superseded" | "navigated" | "page closed"): void {
    const pending = this.pendingPermissions.get(id);
    if (!pending) return;
    this.pendingPermissions.delete(id);
    pending.callback(false);
    this.notifyTaskHostEvent(pending.webContentsId, { kind: "permission", state: "resolved", origin: pending.origin, detail: reason });
    this.closePermissionBubble(pending.win, false, id);
    if (pending.win.isDestroyed()) return;
    pending.win.webContents.send(IPC.PERMISSION_CANCEL, id);
  }

  /** A tab's page is gone: every request it still has pending is dropped. */
  private cancelPermissions(tabId: string, reason: "navigated" | "page closed"): void {
    for (const [id, pending] of this.pendingPermissions) {
      if (pending.tabId === tabId) this.dropPermission(id, reason);
    }
  }

  /** Closes the window's permission bubble if it shows one, or only when it shows request `onlyForId`; returns
   * the window's shell record. */
  private closePermissionBubble(win: BrowserWindow, notify: boolean, onlyForId?: number): Shell | undefined {
    const shellRecord = [...this.shells.values()].find((s) => s.win === win);
    shellRecord?.permissionPrompt?.close(notify, onlyForId);
    return shellRecord;
  }

  /** With Warn Before Quitting on, Cmd-Q asks for confirmation first (C11; dialog instead of
   * Chrome's press-and-hold, which Electron cannot reproduce). */
  private registerQuitGuard(): void {
    app.on("before-quit", (event) => {
      if (!this.needsQuitConfirmation()) return;
      event.preventDefault();
      this.confirmQuit();
    });
  }

  private needsQuitConfirmation(): boolean {
    return !this.quitConfirmed && (this.quitPromptOpen || this.settings.warnBeforeQuit);
  }

  private confirmQuit(): void {
    if (this.quitPromptOpen) return;
    this.quitPromptOpen = true;
    const options: Electron.MessageBoxOptions = {
      type: "question",
      buttons: [t("取消", "Cancel"), t("退出", "Quit")],
      defaultId: 1,
      cancelId: 0,
      message: t(`退出 ${APP_NAME}？`, `Quit ${APP_NAME}?`),
      detail: t("所有窗口和进行中的任务都会关闭。", "All windows and running tasks will be closed."),
    };
    const owner = this.focusedShell()?.win;
    const prompt = owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options);
    void prompt.then(({ response }) => {
      if (response === 1) {
        this.quitConfirmed = true;
        app.quit();
      }
    }).catch((error) => console.error("[main] quit confirmation failed:", error)).finally(() => {
      this.quitPromptOpen = false;
    });
  }

  private confirmLastWindowClose(): boolean {
    if (this.shells.size !== 1 || !this.needsQuitConfirmation()) return false;
    this.confirmQuit();
    return true;
  }

  /** Dock activation and relaunches bring back the browser, including when no shell window remains. */
  async activate(): Promise<void> {
    if (this.quitConfirmed) return;
    const shell = this.focusedShell();
    if (!shell) {
      if (!this.quitPromptOpen) await this.openWindow({ partition: MAIN_PARTITION });
    } else {
      if (shell.win.isMinimized()) shell.win.restore();
      shell.win.show();
    }
  }

  /** Sidebar width applied right now: the animated width while a show/hide transition runs, so the
   * page area and the renderer sidebar move together instead of the page snapping. */
  private panelSidebarWidth(shell: Shell): number {
    if (shell.panelAnim) return Math.round(shell.panelAnim.current);
    if (!shell.panelVisible) return 0;
    const { width } = shell.win.getContentBounds();
    return clampPanelWidth(this.settings.panelWidth, maxPanelWidth(width, this.railWidth(shell)));
  }

  /** Content bounds: right of the tab rail, left of the sidebar, below the top bar. */
  private contentBounds(shell: Shell): Electron.Rectangle {
    const { width, height } = shell.win.getContentBounds();
    const rail = this.railWidth(shell);
    const sidebar = this.panelSidebarWidth(shell);
    const header = this.headerHeight();
    return {
      x: rail,
      y: header + this.bookmarksBand(),
      width: Math.max(0, width - rail - sidebar),
      height: Math.max(0, height - header - this.bookmarksBand()),
    };
  }

  /** Shows or hides the sidebar with a width transition (A6): the page area and the renderer sidebar
   * move together, so the panel never snaps in or out. */
  private togglePanel(shell: Shell, animate = true): void {
    // Read the current width before flipping visibility: the resting width depends on that flag.
    // Keeping the in-flight value also makes a quick reversal continue from the visible frame.
    const from = this.panelSidebarWidth(shell);
    if (shell.panelAnim) clearInterval(shell.panelAnim.timer);
    shell.panelAnim = null;
    shell.panelVisible = !shell.panelVisible;
    if (!shell.panelVisible) shell.elementPicker?.cancel();
    const { width } = shell.win.getContentBounds();
    const target = shell.panelVisible ? clampPanelWidth(this.settings.panelWidth, maxPanelWidth(width, this.railWidth(shell))) : 0;
    const publish = () => {
      if (shell.win.isDestroyed()) return;
      shell.tabs.layout();
      shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
    };
    // Visibility flips at once (the toggle's icon follows the click); the width eases after it.
    if (from === target || !animate) {
      publish();
      return;
    }
    const anim = { from, to: target, current: from, start: Date.now(), timer: setInterval(() => {
      const progress = Math.min(1, (Date.now() - anim.start) / PANEL_TOGGLE_MS);
      // Ease-out cubic: the panel leaves fast and settles, so the motion reads as one gesture.
      anim.current = anim.from + (anim.to - anim.from) * (1 - Math.pow(1 - progress, 3));
      if (progress >= 1) {
        clearInterval(anim.timer);
        if (shell.panelAnim === anim) shell.panelAnim = null;
      }
      publish();
    }, PANEL_TOGGLE_FRAME_MS) };
    // Install the animation before the first publish so that frame keeps `from`, not the new
    // visibility flag's resting width. Otherwise the first paint snaps to `target`, then jumps back.
    shell.panelAnim = anim;
    publish();
  }

  private requestAreaCapture(): void {
    if (this.areaCapture.isOpen) return;
    const owner = BrowserWindow.getFocusedWindow();
    const target = [...this.shells.values()].find(({ win }) => win === owner) ?? this.lastFocusedShell;
    if (target && !target.win.isDestroyed()) target.win.webContents.send(IPC.SHELL_CAPTURE_SHORTCUT);
  }

  private async captureArea(owner: Shell, tabId: unknown): Promise<AreaCaptureResult> {
    const { win, tabs } = owner;
    const tab = tabs.list().find((item) => item.active);
    if (!tab || tab.internalPage || tab.navigationError) return { kind: "unavailable" };
    if (tab.id !== tabId) return { kind: "cancelled" };
    const contents = tabs.tab(tab.id)?.view.webContents;
    if (!contents || contents.isDestroyed()) return { kind: "unavailable" };
    if (blockedTaskHost(tab.url, this.settings.blockedSites) || blockedTaskHost(contents.getURL(), this.settings.blockedSites)) return { kind: "blocked" };
    owner.elementPicker?.cancel();
    owner.browserMenu?.close();
    owner.tooltip?.hide();
    const result = await this.areaCapture.open(win);
    if (result.kind !== "image" || win.isDestroyed()) return result;
    const current = tabs.list().find((item) => item.active);
    if (!current || current.id !== tab.id || current.url !== tab.url) return { kind: "cancelled" };
    if (blockedTaskHost(current.url, this.settings.blockedSites)) return { kind: "blocked" };
    const isNewTab = !current.fromPage && (current.url === "" || current.url === HOME_URL);
    if (!isNewTab && !owner.panelVisible) this.togglePanel(owner, false);
    return result;
  }

  /** Height of the rows above the page area: the omnibox row, plus the horizontal tab strip. */
  private headerHeight(): number {
    return this.settings.tabLayout === "vertical" ? LAYOUT.stripHeight : LAYOUT.tabStripHeight + LAYOUT.stripHeight;
  }

  private railWidth(shell: Shell): number {
    if (this.settings.tabLayout !== "vertical") return 0;
    return shell.railCollapsed ? LAYOUT.railCollapsedWidth : LAYOUT.railWidth;
  }

  private panelMaxWidth(shell: Shell): number {
    return maxPanelWidth(shell.win.getContentBounds().width, this.railWidth(shell));
  }

  private layoutState(shell: Shell): LayoutState {
    const panelMaxWidth = this.panelMaxWidth(shell);
    return {
      temporary: shell.temporary,
      tabLayout: this.settings.tabLayout,
      railCollapsed: shell.railCollapsed,
      showFullUrls: this.settings.alwaysShowFullUrls,
      showBookmarksBar: this.settings.showBookmarksBar,
      panelVisible: shell.panelVisible,
      panelWidth: clampPanelWidth(this.settings.panelWidth, panelMaxWidth),
      panelSidebarWidth: this.panelSidebarWidth(shell),
      panelMaxWidth,
      fullScreen: shell.fullScreen,
      windowControlsOverlay: IS_WINDOWS,
      historyColumnWidth: this.settings.historyColumnWidth,
    };
  }

  /**
   * Height of the bookmarks bar band (matrix H5); page views start below it when shown. The bar is
   * only drawn with a bookmark in it (as the renderer decides too); a reserved empty band would show
   * the window background above the page.
   */
  private bookmarksBand(): number {
    return this.settings.showBookmarksBar && this.bookmarks.list().length > 0 ? 32 : 0;
  }

  private async openWindow(options: { partition: string; initialUrls?: string[]; bounds?: { x: number; y: number } }): Promise<Shell> {
    // The main partition's session may exist before start() registered session-created; attach here too.
    this.attachSession(session.fromPartition(options.partition));
    const temporary = !options.partition.startsWith("persist:");
    const win = new BrowserWindow({
      width: 1400,
      height: 900,
      ...(options.bounds ? { x: options.bounds.x, y: options.bounds.y } : {}),
      title: APP_NAME,
      // hiddenInset keeps the traffic lights while letting the top bar run underneath them (C12).
      // That chrome and vibrancy are macOS-only. Windows hides the native frame the same way but
      // keeps the system caption buttons as a Window Controls Overlay inside the tab strip, so the
      // top row shows the tabs and the window controls once, like Chrome; autoHideMenuBar keeps
      // accelerators without a permanent menu strip.
      ...(IS_MAC
        ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 12, y: 14 }, vibrancy: "sidebar" as const }
        : IS_WINDOWS
          ? { titleBarStyle: "hidden" as const, titleBarOverlay: windowControlsOverlay(), autoHideMenuBar: true }
          : { autoHideMenuBar: true }),
      backgroundColor: shellBackgroundColor(),
      webPreferences: {
        preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true,
      },
    });
    const windowTitle = () => (temporary ? `${APP_NAME} — ${t("临时窗口", "Temporary Window")}` : APP_NAME);
    win.setTitle(windowTitle());
    const shellRecord: Shell = { win, tabs: null as unknown as TabManager, agent: null as unknown as AgentProcess, railCollapsed: false, panelVisible: true, fullScreen: false, temporary, partition: options.partition };
    // Native accelerators may be taken by another app. Handle the focused shell and page too.
    const onCaptureKey = (event: Electron.Event, input: Electron.Input) => {
      if (!isCaptureShortcut(input)) return false;
      event.preventDefault();
      if (!this.areaCapture.isOpen && !win.isDestroyed()) win.webContents.send(IPC.SHELL_CAPTURE_SHORTCUT);
      return true;
    };
    const onBrowserKey = (event: Electron.Event, input: Electron.Input) => {
      if (shellRecord.recordingTranslationShortcut && win.webContents.isFocused()) return false;
      const tabId = shellRecord.tabs?.activeTabId();
      if (tabId && shellRecord.translate?.handleShortcut(tabId, input)) {
        event.preventDefault();
        return true;
      }
      return onCaptureKey(event, input);
    };
    win.webContents.on("before-input-event", onBrowserKey);
    const networkLog = new NetworkLog(join(this.userData, "network", `w-${++this.windowSeq}`));
    const consoleLog = new ConsoleLog(join(this.userData, "console", `w-${this.windowSeq}`));
    let closing = false;
    shellRecord.statusBubble = new StatusBubble({
      win,
      contentView: win.contentView,
      preload: join(import.meta.dirname, "../preload/index.js"),
      contentBounds: () => this.contentBounds(shellRecord),
      load: (contents) => {
        // The query names the view; the harness finds it by this marker.
        const query = { view: "status-bubble" };
        const rendererUrl = process.env.ELECTRON_RENDERER_URL;
        if (rendererUrl) {
          const target = new URL(rendererUrl);
          for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
          return contents.loadURL(target.href);
        }
        return contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
      },
    });
    shellRecord.statusBubble.load();
    shellRecord.translateBubble = new TranslateBubble({
      win,
      contentView: win.contentView,
      preload: join(import.meta.dirname, "../preload/index.js"),
      contentBounds: () => this.contentBounds(shellRecord),
      load: (contents) => {
        const query = { view: "translate-bubble" };
        const rendererUrl = process.env.ELECTRON_RENDERER_URL;
        if (rendererUrl) {
          const target = new URL(rendererUrl);
          for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
          return contents.loadURL(target.href);
        }
        return contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
      },
      onAction: async (token, kind, value) => { await shellRecord.translate?.overlayAction(token, kind, value); },
    });
    shellRecord.tooltip = new ShellTooltip({
      contentView: win.contentView,
      preload: join(import.meta.dirname, "../preload/index.js"),
      load: (contents) => {
        const query = { view: "shell-tooltip" };
        const rendererUrl = process.env.ELECTRON_RENDERER_URL;
        if (rendererUrl) {
          const target = new URL(rendererUrl);
          for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
          return contents.loadURL(target.href);
        }
        return contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
      },
      concealed: () => {
        if (!win.webContents.isDestroyed()) win.webContents.send(IPC.SHELL_TOOLTIP_CONCEALED);
      },
    });
    shellRecord.tooltip.load();
    // The toolbar menu's view is built with the window, so the first press already finds it loaded.
    this.ensureBrowserMenuView(shellRecord);
    let previousActiveId: string | undefined;
    const tabs = new TabManager({
      contentView: win.contentView,
      partition: options.partition,
      // A task page's network policy also decides which icons the shell may fetch for it: the icon
      // request is the host's own, so nothing else would apply the site's blocklist to it.
      // Only web addresses serve a tab icon; a task page's icon must also not name a blocked host.
      faviconAllowed: (contents, url) => {
        const protocol = URL.parse(url)?.protocol;
        if (protocol !== "http:" && protocol !== "https:") return false;
        return !this.taskPagePolicies.has(contents.id) || !blockedTaskHost(url, this.settings.blockedSites);
      },
      // Tabbit names the group 任务：<conversation title>; without a title the strips fall back.
      taskGroupName: (conversation) => {
        const title = this.tasks.titleForSession(conversation);
        if (title) return `任务：${title}`;
        // An external CLI task's group is keyed by its task name (ADR 0028, B-075); the name stays
        // resolvable past finish for the pages the task left behind in the group.
        return shellRecord.agent && shellRecord.agent.cliGroupedTask(conversation) ? `任务：${conversation}` : undefined;
      },
      bounds: () => this.contentBounds(shellRecord),
      onLayout: () => {
        shellRecord.statusBubble?.layout();
        shellRecord.translate?.layout();
      },
      engine: () => this.settings.searchEngine,
      onVisit: (url, title) => this.history.record(url, title),
      onContextMenu: (tabId, payload) => void this.showPageContextMenu(shellRecord, tabId, payload),
      zoomLevel: (host) => this.zoom.get(host),
      onZoomChange: (host, level) => this.zoom.set(host, level),
      onFindResult: (result) => win.webContents.send(IPC.TABS_FIND_RESULT, result),
      onReloadInternalPage: (page, tabId) => {
        const channel = INTERNAL_PAGE_RELOAD[page];
        if (channel) sendToShell(channel, tabId);
      },
      networkLog,
      consoleLog,
      onPageInteract: (pressedActivePage) => {
        shellRecord.pageMenuRequest = undefined;
        shellRecord.browserMenu?.close();
        shellRecord.translate?.closePanel();
        shellRecord.translate?.dismissSelection();
        this.dismissOmniboxPopup(shellRecord, pressedActivePage);
      },
      onPageScroll: () => {
        shellRecord.translate?.pageScrolled();
        shellRecord.translate?.scheduleViewport();
      },
      onPageLoaded: (tabId) => {
        void shellRecord.translate?.documentReady(tabId);
        // A stopped navigation (Esc) leaves the overlay's loading state stale.
        shellRecord.translate?.refresh(tabId);
      },
      onPageSelectionGesture: (tabId) => shellRecord.translate?.selectionGesture(tabId),
      onPageModifier: (tabId, input) => {
        if (!input.isAutoRepeat && !input.isComposing) shellRecord.translate?.hoverKey(input.code === "Backquote" ? "Backquote" : input.key, input.type === "keyDown");
        if (input.type === "keyUp" && (input.shift || input.key === "Shift" || (input.key.toLowerCase() === "a" && (input.meta || input.control)))) {
          shellRecord.translate?.selectionGesture(tabId);
        }
        if (input.type === "keyDown" && input.key === "Escape") shellRecord.translate?.dismissSelection();
      },
      onPageKey: onBrowserKey,
      beforeCloseLastTab: () => this.confirmLastWindowClose(),
      onEmpty: () => {
        if (!closing) win.close();
      },
      onExtensionTabCreated: (contents) => this.chromeExtensions?.addTab(contents, win),
      onExtensionTabActivated: (contents) => this.chromeExtensions?.selectTab(contents),
      newTabOverride: () => temporary ? null : this.chromeExtensions?.newTabOverride() ?? null,
      openExternal: (url, ask) => this.openExternal(url, ask),
      requestAuth: (webContentsId, server, realm, answer) => this.requestAuth(webContentsId, server, realm, answer),
      cancelAuth: (webContentsId) => this.cancelAuth(webContentsId),
      taskHostEvent: (webContentsId, event) => this.notifyTaskHostEvent(webContentsId, event),
      onTargetUrl: (url) => {
        if (!shellRecord.elementPicker?.activeFor(tabs.activeTabId() ?? "")) shellRecord.statusBubble?.setUrl(url);
      },
      onMainFrameNavigated: (tabId) => {
        if (tabId === tabs.activeTabId()) {
          this.areaCapture.cancel(win);
          shellRecord.browserMenu?.close();
          // The link under the pointer belonged to the previous document; an internal page loaded
          // into the same tab is drawn by the shell, which the native bubble would otherwise cover.
          shellRecord.statusBubble?.hide();
        }
        shellRecord.translate?.navigated(tabId);
        this.cancelPermissions(tabId, "navigated");
      },
      onPageCommitted: (tabId) => shellRecord.translate?.committed(tabId),
      onMainFrameUrlChanged: (tabId) => shellRecord.translate?.urlChanged(tabId),
      onTabClosed: (tabId) => {
        shellRecord.translate?.closed(tabId);
        this.cancelPermissions(tabId, "page closed");
      },
      onNavigationError: () => {
        if (!shellRecord.win.isDestroyed()) shellRecord.win.webContents.focus();
      },
      onPagePointer: (tabId, event) => {
        if (shellRecord.elementPicker?.activeFor(tabId)) return;
        if (event.type === "move") {
          shellRecord.statusBubble?.pointerMoved(event.x, event.y);
          shellRecord.translate?.pointerMoved(tabId, event.x, event.y, event.modifiers);
        } else {
          shellRecord.statusBubble?.pointerLeft();
          shellRecord.translate?.pointerLeft();
        }
      },
      interceptPageInput: {
        mouse: (tabId, input) => shellRecord.elementPicker?.handleMouse(tabId, input) ?? false,
        key: (tabId, input) => shellRecord.elementPicker?.handleKey(tabId, input) ?? false,
      },
      onSelection: (tabId, text, url) => sendToShell(IPC.TABS_SELECTION, tabId, text, url),
      onTitle: (title) => {
        // Chrome titles a window after its page; native fullscreen leaves the bar to the system.
        if (win.isDestroyed() || win.isFullScreen()) return;
        win.setTitle(title ? (temporary ? `${title} — ${t("临时窗口", "Temporary Window")}` : title) : windowTitle());
      },
    });
    shellRecord.tabs = tabs;
    const elementPicker = shellRecord.elementPicker = new PageElementPicker(win, tabs, () => this.settings.blockedSites);
    // macOS hides the native traffic lights in native fullscreen. The renderer draws stand-ins in
    // the strip's clearance, and a blank title keeps the revealed title bar free of the app name.
    const syncLayout = () => {
      shellRecord.browserMenu?.close("restore-focus");
      win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shellRecord));
    };
    win.on("enter-full-screen", () => {
      win.setTitle("");
      shellRecord.fullScreen = IS_MAC;
      syncLayout();
    });
    win.on("leave-full-screen", () => {
      win.setTitle(tabs.activeTitle() ?? windowTitle());
      shellRecord.fullScreen = false;
      syncLayout();
    });
    win.on("resize", () => {
      shellRecord.siteInfo?.close();
      tabs.layout();
      syncLayout();
    });
    // Two-finger swipe goes back and forward between pages, as in Chrome. macOS reports it only when
    // Trackpad Settings is set to "Swipe with two or three fingers".
    win.on("swipe", (_event, direction) => tabs.swipe(direction));
    win.on("blur", () => {
      elementPicker.cancel();
      shellRecord.pageMenuRequest = undefined;
      shellRecord.browserMenu?.close();
      shellRecord.siteInfo?.close();
      shellRecord.statusBubble?.hide();
      shellRecord.translate?.closePanel();
      shellRecord.translate?.dismissSelection();
      shellRecord.translate?.pointerLeft();
      shellRecord.tooltip?.hide();
    });
    win.on("close", (event) => {
      if (this.confirmLastWindowClose()) {
        event.preventDefault();
        return;
      }
      closing = true;
      elementPicker.cancel();
      shellRecord.browserMenu?.close();
      shellRecord.siteInfo?.close();
    });
    win.webContents.on("render-process-gone", () => {
      elementPicker.cancel();
      shellRecord.browserMenu?.close();
      shellRecord.siteInfo?.close();
      this.hideOmniboxPopup(shellRecord);
      // The shell tracked the tooltip; its replacement starts without one.
      shellRecord.tooltip?.hide();
      // The prompt that would answer them lived in the gone renderer: drop them instead of leaving
      // the page's permission request waiting for a decision that can no longer arrive.
      for (const [id, pending] of this.pendingPermissions) {
        if (pending.win === win) this.dropPermission(id, "ignored");
      }
    });
    win.webContents.on("did-start-navigation", ({ isMainFrame }) => {
      if (isMainFrame) {
        elementPicker.cancel();
        shellRecord.browserMenu?.close();
        shellRecord.siteInfo?.close();
        shellRecord.tooltip?.hide();
      }
    });
    // Keep the window title ours; the renderer document title would otherwise overwrite it.
    win.webContents.on("page-title-updated", (event) => event.preventDefault());
    // The shell preload is only for the app UI; site navigation belongs in TabManager views.
    win.webContents.on("will-frame-navigate", (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const sendToShell = (channel: string, ...args: unknown[]) => {
      // Agent events can arrive after closing the last tab has destroyed the window.
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args);
    };
    const windowId = win.webContents.id;
    const agent = new AgentProcess({
      debuggingPort: this.debuggingPort,
      temporary,
      agentDir: this.agentDir,
      networkDir: networkLog.root,
      consoleDir: consoleLog.root,
      settings: () => this.agentSettings(),
      savedBackend: () => ({ id: this.settings.agentBackend, model: this.settings.agentBackendModel }),
      tabs,
      tasks: this.tasks,
      verifyElementReferences: (references, detached) => elementPicker.verifyReferences(references, detached),
      claims: this.conversationClaims,
      claimKey: windowId,
      blockedSites: () => this.settings.blockedSites,
      isForkingSession: (file) => this.forkingSessionFiles.has(file),
      removeUnusedFork: (file) => this.removeUnusedFork(file),
      ownTaskPage: (contents, onBlocked) => {
        const id = contents.id;
        const seen = new Set<string>();
        this.taskPagePolicies.set(id, (host) => {
          if (seen.has(host) || seen.size >= 64) return;
          seen.add(host);
          onBlocked(host);
        });
        const cleanup = () => {
          this.taskPagePolicies.delete(id);
          contents.removeListener("destroyed", cleanup);
        };
        contents.once("destroyed", cleanup);
        return cleanup;
      },
      onEvent: (taskId, event) => {
        this.companion.taskEvent(taskId, event);
        sendToShell(IPC.AGENT_EVENT, taskId, event);
      },
      onCompanionTaskStarted: (deviceId, conversationId, task, remote) => {
        this.companion.taskStarted(deviceId, conversationId, task, remote);
        sendToShell(IPC.HISTORY_COMPANION_TASK, conversationId, task, remote);
      },
      onTaskFinished: (taskId, outcome) => {
        this.companion.taskFinished(taskId, outcome);
        this.scheduledTasks.finish(taskId, outcome);
      },
      onState: (state: AgentState) => sendToShell(IPC.AGENT_STATE_CHANGED, state),
      onMode: (mode: AgentMode) => sendToShell(IPC.AGENT_MODE_CHANGED, mode),
    });
    agent.setMode(this.settings.defaultMode);
    shellRecord.agent = agent;
    shellRecord.translate = new TranslateManager({
      agent,
      tabs,
      locale: () => app.getLocale(),
      preferences: () => this.settings.translation,
      blockedSites: () => this.settings.blockedSites,
      savePreferences: (update) => this.updateTranslationPreferences(update),
      bounds: () => this.contentBounds(shellRecord),
      publish: (state, anchor) => shellRecord.translateBubble?.setState(state, anchor),
      panelChanged: (tabId, focusTrigger) => {
        if (focusTrigger && !win.isDestroyed() && win.isFocused()) win.webContents.focus();
        sendToShell(IPC.TRANSLATION_PANEL_CHANGED, tabId, focusTrigger);
      },
      open: (page) => tabs.openInternalPage(page),
      copy: async (text) => { await clipboard.writeText(text); },
      modelKey: () => {
        const { providerId, modelId } = this.settings.selectedModel;
        const custom = this.settings.customProviders.find((provider) => provider.id === providerId);
        return JSON.stringify([providerId, modelId, custom?.baseUrl]);
      },
      cache: temporary ? new Map() : this.translationCache,
    });
    this.shells.set(windowId, shellRecord);
    if (!this.lastFocusedShell || win.isFocused()) this.lastFocusedShell = shellRecord;
    win.on("focus", () => {
      this.lastFocusedShell = shellRecord;
      this.rebuildMenu();
    });
    win.on("closed", () => {
      shellRecord.browserMenu?.close();
      shellRecord.siteInfo?.close();
      shellRecord.statusBubble?.destroy();
      shellRecord.translateBubble?.destroy();
      shellRecord.tooltip?.destroy();
      this.destroyBrowserMenuView(shellRecord);
      this.destroyOmniboxPopup(shellRecord);
      this.closingAgents.add(agent);
      void agent.dispose().then(() => this.closingAgents.delete(agent));
      this.shells.delete(windowId);
      if (this.lastFocusedShell === shellRecord) this.lastFocusedShell = this.focusedShell();
      this.plugins.forgetWindow(windowId);
      this.rebuildMenu();
    });

    let previousMembership: string | undefined;
    let focusedInternalContext: string | undefined;
    tabs.onChange(() => {
      if (win.isDestroyed()) return;
      elementPicker.update();
      const list = tabs.list() satisfies TabSummary[];
      const active = list.find((tab) => tab.active);
      // Chrome drops the bubble at once on a tab switch: the link belonged to the page that was in front.
      if (active?.id !== previousActiveId) {
        shellRecord.recordingTranslationShortcut = false;
        shellRecord.pageMenuRequest = undefined;
        this.areaCapture.cancel(win);
        if (active && !active.loading && !active.navigationError) void shellRecord.translate?.documentReady(active.id);
        shellRecord.statusBubble?.hide();
        shellRecord.browserMenu?.close();
      }
      previousActiveId = active?.id;
      if (shellRecord.siteInfo && (active?.navigationError || shellRecord.siteInfo.context !== `${active?.id}:${active?.url}`)) shellRecord.siteInfo.close();
      const internalContext = active?.internalPage ? `${active.id}:${active.internalPage}` : undefined;
      if (internalContext && internalContext !== focusedInternalContext) {
        this.dismissOmniboxPopup(shellRecord);
        win.webContents.focus();
      }
      focusedInternalContext = internalContext;
      win.webContents.send(IPC.TABS_CHANGED, list);
      const membership = JSON.stringify(list.map(({ id, pinned }) => [id, pinned]));
      if (membership !== previousMembership) win.webContents.send(IPC.PLUGINS_CHANGED, this.pluginView(shellRecord));
      previousMembership = membership;
    });
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;
    if (rendererUrl) await win.loadURL(rendererUrl);
    else await win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
    const initialUrls = options.initialUrls?.length ? options.initialUrls : [HOME_URL];
    for (let index = 0; index < initialUrls.length; index++) {
      await tabs.create(initialUrls[index] ?? HOME_URL, { activate: index === initialUrls.length - 1 });
    }
    return shellRecord;
  }

  /** Stack the toolbar menu over native pages without changing their bounds or visibility. */
  private async popupBrowserMenu(owner: Shell, right: unknown, bottom: unknown, focusLast: unknown, canFindInPage: unknown, pointerOpen: unknown): Promise<BrowserMenuResult> {
    const anchor = finitePoint(right, bottom);
    if (!anchor || owner.browserMenu) return null;
    const { win, tabs } = owner;
    const { width, height } = win.getContentBounds();
    const menuWidth = Math.min(BROWSER_MENU_WIDTH, width - BROWSER_MENU_SHADOW * 2);
    const y = Math.max(0, Math.min(height - 1, Math.round(anchor[1])));
    const x = Math.max(0, Math.min(width - menuWidth - BROWSER_MENU_SHADOW * 2, Math.round(anchor[0]) - menuWidth - BROWSER_MENU_SHADOW));
    const maxHeight = height - y - BROWSER_MENU_SHADOW;
    if (menuWidth < 1 || maxHeight < 24) return null;

    owner.translate?.closePanel();
    owner.translate?.dismissSelection();
    owner.siteInfo?.close();
    this.dismissOmniboxPopup(owner);
    owner.tooltip?.hide();
    const active = tabs.list().find((tab) => tab.active);
    const toolbar = this.pluginView(owner).toolbar;
    const state: BrowserMenuState = {
      mac: IS_MAC,
      bookmarksBar: this.settings.showBookmarksBar,
      canFindInPage: canFindInPage === true,
      extensions: owner.temporary ? null : { tabId: active?.webContentsId ?? -1, x, y },
      pluginCommands: toolbar.map(({ label, needsTab }) => ({ label, enabled: !needsTab || Boolean(active) })),
      focusLast: focusLast === true,
      pointerOpen: pointerOpen === true,
      maxHeight,
      visit: ++this.browserMenuVisit,
    };
    const placement = { x, y, width: menuWidth + BROWSER_MENU_SHADOW * 2, maxHeight };
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.openBrowserMenu(owner, placement, state, toolbar, active);
      } catch (error) {
        // A view that never showed the menu is replaced once, so a load that failed on the first
        // try does not cost the user a second click; a menu that was already on screen fails as it
        // is, and a second failure reaches the trigger as an error.
        if ((error as { shown?: boolean }).shown || attempt > 0) throw error;
        this.destroyBrowserMenuView(owner);
      }
    }
  }

  /** Shows one menu in the window's menu view and settles when it closes. The view outlives the menu,
   * so an open is a state push, a size report and a show. */
  private openBrowserMenu(owner: Shell, placement: { x: number; y: number; width: number; maxHeight: number }, state: BrowserMenuState, toolbar: PluginToolbarItem[], active: TabSummary | undefined): Promise<BrowserMenuResult> {
    const { win } = owner;
    const record = this.ensureBrowserMenuView(owner);
    const { contents } = record;
    return new Promise<BrowserMenuResult>((resolve, reject) => {
      let settled = false;
      let shown = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (settle: () => void) => {
        if (settled) return;
        settled = true;
        settle();
      };
      /** Takes the menu off the window and releases everything this open kept in the view, so a later
       * open in the same view cannot be touched by this one. Returns whether the view held the keyboard. */
      const hide = () => {
        if (owner.browserMenu !== popup) return false;
        owner.browserMenu = undefined;
        if (timer) clearTimeout(timer);
        record.state = null;
        record.measure = null;
        record.fail = null;
        record.toolbar = [];
        record.active = undefined;
        const heldFocus = !contents.isDestroyed() && contents.isFocused();
        if (!contents.isDestroyed()) contents.send(IPC.BROWSER_MENU_STATE, null);
        if (!win.isDestroyed()) {
          if (record.view.getVisible()) record.view.setVisible(false);
          if (!win.webContents.isDestroyed()) win.webContents.send(IPC.SHELL_BROWSER_MENU_SHOWN, false);
        }
        return heldFocus;
      };
      /** The shell takes the keyboard back from a view that is hidden while it held the focus. */
      const returnFocus = () => {
        if (win.isDestroyed() || !win.isFocused() || win.webContents.isDestroyed()) return;
        win.webContents.focus();
      };
      const popup = {
        close: (result: BrowserMenuResult = null, action?: () => Promise<unknown>) => {
          if (owner.browserMenu !== popup) return;
          const heldFocus = hide();
          // A hidden view that still holds the keyboard would swallow typing, so the shell takes it back.
          if (result || heldFocus) returnFocus();
          if (action) void action().then(() => finish(() => resolve(result)), (error: unknown) => finish(() => reject(error)));
          else finish(() => resolve(result));
        },
      };
      owner.browserMenu = popup;
      record.state = state;
      record.toolbar = toolbar;
      record.active = active;
      record.measure = (measured: number) => {
        if (owner.browserMenu !== popup || win.isDestroyed()) return;
        record.view.setBounds({ x: placement.x, y: placement.y, width: placement.width, height: Math.min(placement.maxHeight, Math.ceil(measured)) + BROWSER_MENU_SHADOW });
        if (shown) return;
        shown = true;
        if (timer) clearTimeout(timer);
        // Page views and other shell views created since the last open stack above it; re-attach on top.
        if (record.attached) win.contentView.removeChildView(record.view);
        win.contentView.addChildView(record.view);
        record.attached = true;
        record.view.setVisible(true);
        contents.focus();
        if (!win.webContents.isDestroyed()) win.webContents.send(IPC.SHELL_BROWSER_MENU_SHOWN, true);
      };
      record.fail = (error: Error) => {
        if (owner.browserMenu !== popup) return;
        const failure = error as Error & { shown?: boolean };
        failure.shown = shown;
        // A menu that was on screen leaves the keyboard nowhere when its view dies, so the shell takes it back.
        if (hide() || shown) returnFocus();
        finish(() => reject(failure));
      };
      record.view.setBounds({ x: placement.x, y: placement.y, width: placement.width, height: placement.maxHeight + BROWSER_MENU_SHADOW });
      if (record.ready && !contents.isDestroyed()) contents.send(IPC.BROWSER_MENU_STATE, state);
      timer = setTimeout(() => record.fail?.(new Error("浏览器菜单没有在限定时间内显示")), BROWSER_MENU_TIMEOUT_MS);
    });
  }

  /** Creates the window's menu view once and keeps it loaded; every open afterwards only shows it. */
  private ensureBrowserMenuView(owner: Shell): BrowserMenuView {
    const existing = owner.browserMenuView;
    if (existing) return existing;
    const { win } = owner;
    const view = new WebContentsView({ webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true,
      additionalArguments: ["--pibrowser-browser-menu", ...(owner.temporary ? [] : ["--pibrowser-extension-actions"])],
    } });
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    const contents = view.webContents;
    const record: BrowserMenuView = { view, contents, ready: false, attached: false, state: null, measure: null, fail: null, toolbar: [], active: undefined };
    owner.browserMenuView = record;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    contents.ipc.on(IPC.BROWSER_MENU_READY, () => {
      record.ready = true;
      if (record.state && !contents.isDestroyed()) contents.send(IPC.BROWSER_MENU_STATE, record.state);
    });
    contents.ipc.on(IPC.BROWSER_MENU_RESIZE, (_event, measured: unknown) => {
      if (typeof measured !== "number" || !Number.isFinite(measured) || measured < 24) return;
      record.measure?.(measured);
    });
    contents.ipc.on(IPC.BROWSER_MENU_CLOSE, (_event, restore: unknown) => owner.browserMenu?.close(restore === true ? "restore-focus" : null));
    contents.ipc.handle(IPC.BROWSER_MENU_SELECT, (_event, action: unknown) => this.selectBrowserMenuAction(owner, record, action));
    contents.on("render-process-gone", () => {
      if (owner.browserMenuView === record) this.destroyBrowserMenuView(owner, new Error("浏览器菜单视图进程已退出"));
    });
    contents.on("destroyed", () => {
      if (owner.browserMenuView === record) this.destroyBrowserMenuView(owner, new Error("浏览器菜单视图已销毁"));
    });
    if (!win.isDestroyed()) {
      win.contentView.addChildView(view);
      record.attached = true;
    }
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;
    const query = { view: "browser-menu" };
    const load = rendererUrl
      ? contents.loadURL(new URL("?view=browser-menu", rendererUrl).href)
      : contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
    void load.catch((error: unknown) => {
      console.error("browser menu view failed to load", error);
      if (owner.browserMenuView === record) this.destroyBrowserMenuView(owner, error instanceof Error ? error : new Error(String(error)));
    });
    return record;
  }

  /** Drops the window's menu view; an open menu that lived in it is reported as failed, so the
   * trigger can retry with a fresh view or show the failure. The next open builds a new one. */
  private destroyBrowserMenuView(owner: Shell, error = new Error("浏览器菜单视图不可用")): void {
    const record = owner.browserMenuView;
    if (!record) return;
    owner.browserMenuView = undefined;
    record.fail?.(error);
    if (!owner.win.isDestroyed()) {
      if (record.attached) owner.win.contentView.removeChildView(record.view);
      if (!owner.win.webContents.isDestroyed()) owner.win.webContents.send(IPC.SHELL_BROWSER_MENU_SHOWN, false);
    }
    if (!record.contents.isDestroyed()) record.contents.close();
  }

  /** Acts on a row the open menu reported; the rows of a closed menu are ignored. */
  private selectBrowserMenuAction(owner: Shell, record: BrowserMenuView, action: unknown): void {
    const popup = owner.browserMenu;
    if (!popup || !record.state) return;
    switch (action) {
      case "history": case "downloads": case "settings":
        popup.close(action);
        return;
      case "find":
        if (record.state.canFindInPage) popup.close(action);
        return;
      case "manage-extensions":
        if (!owner.temporary) popup.close(action);
        return;
      case "new-tab":
        popup.close(null, () => this.newTabNextToActive(owner));
        return;
      case "new-window": case "temporary-window":
        popup.close(null, () => this.openWindow({ partition: action === "new-window" ? MAIN_PARTITION : this.temporaryPartition() }));
        return;
      case "bookmarks-bar":
        popup.close("restore-focus");
        this.toggleBookmarksBar();
        return;
    }
    if (typeof action !== "number" || !Number.isInteger(action)) return;
    const command = record.toolbar[action];
    if (!command || (command.needsTab && !record.active)) return;
    popup.close("restore-focus");
    this.clickPlugin(owner, command, command.needsTab ? { tabId: record.active?.id } : undefined);
  }

  private newTabNextToActive(shell: Shell): Promise<TabSummary> {
    return shell.tabs.create(HOME_URL, { atIndex: shell.tabs.indexOf(shell.tabs.activeTabId() ?? "") + 1 });
  }

  private temporaryPartition(): string {
    return `pibrowser-temp-${randomUUID()}`;
  }

  private toggleBookmarksBar(): void {
    void this.settingsUpdates.run(async () => {
      const next = { ...this.settings, showBookmarksBar: !this.settings.showBookmarksBar };
      this.settingsStore.save(next);
      this.settings = next;
      this.rebuildMenu();
      for (const shell of this.shells.values()) {
        shell.tabs.layout();
        shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
      }
    }).catch((error) => console.warn("[settings] failed to save the bookmarks bar switch:", error));
  }

  /** Site info must be stacked above the tab's native view, not merely above the shell DOM. */
  private async toggleSiteInfo(owner: Shell, tabId: unknown, url: unknown, x: unknown, y: unknown): Promise<void> {
    owner.translate?.closePanel();
    const { win, tabs } = owner;
    if (typeof tabId !== "string" || typeof url !== "string" || typeof x !== "number" || typeof y !== "number" ||
      !Number.isFinite(x) || !Number.isFinite(y) || tabs.activeTabId() !== tabId) return;
    const tab = tabs.tab(tabId);
    const page = tab?.view.webContents;
    if (tab?.navigationError || !page || page.getURL() !== url || !/^https?:\/\//i.test(url)) return;
    if (owner.siteInfo) {
      owner.siteInfo.close("trigger");
      return;
    }

    const { host, protocol } = new URL(url);
    const query = { view: "site-info", host, secure: String(protocol === "https:") };
    const { width, height } = win.getContentBounds();
    const popupWidth = Math.min(300, width);
    const popupHeight = Math.min(168, height);
    const view = new WebContentsView({ webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true,
      additionalArguments: ["--pibrowser-site-info"],
    } });
    view.setBorderRadius(12);
    view.setBackgroundColor(shellBackgroundColor());
    view.setBounds({
      x: Math.max(0, Math.min(width - popupWidth, Math.round(x))),
      y: Math.max(0, Math.min(height - popupHeight, Math.round(y))),
      width: popupWidth, height: popupHeight,
    });
    const contents = view.webContents;
    const notify = (state: SiteInfoPopupState) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.SHELL_SITE_INFO_CHANGED, state);
    };
    const outside = () => popup.close();
    const onPagePointer = (_event: Electron.Event, mouse: Electron.MouseInputEvent) => {
      if (mouse.type === "mouseDown" || mouse.type === "contextMenu") outside();
    };
    const popup = {
      context: `${tabId}:${url}`,
      close: (focus?: SiteInfoPopupState["focus"]) => {
        if (owner.siteInfo !== popup) return;
        owner.siteInfo = undefined;
        page.off("before-mouse-event", onPagePointer);
        page.off("focus", outside);
        if (!win.isDestroyed()) win.contentView.removeChildView(view);
        if (!contents.isDestroyed()) contents.close();
        if (focus && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.focus();
        notify({ open: false, focus });
      },
    };
    owner.siteInfo = popup;
    contents.on("destroyed", outside);
    contents.on("render-process-gone", outside);
    page.on("before-mouse-event", onPagePointer);
    page.on("focus", outside);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    contents.ipc.on(IPC.SITE_INFO_CLOSE, (_event, focusAddress: unknown) => popup.close(focusAddress === true ? "address" : "trigger"));
    contents.on("before-input-event", (event, input) => {
      if (input.key !== "Escape" || input.type !== "keyDown" || input.isAutoRepeat || input.isComposing || input.control || input.meta || input.alt) return;
      event.preventDefault();
      popup.close("trigger");
    });
    notify({ open: true });
    try {
      const rendererUrl = process.env.ELECTRON_RENDERER_URL;
      if (rendererUrl) {
        const target = new URL(rendererUrl);
        for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
        await contents.loadURL(target.href);
      } else {
        await contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
      }
      if (owner.siteInfo !== popup || win.isDestroyed()) return;
      win.contentView.addChildView(view);
      contents.focus();
    } catch {
      popup.close();
    }
  }

  /** The suggestions dropdown hangs below the address bar into the page area, which the tab's native
   * view covers regardless of DOM z-order. It therefore lives in its own native view stacked above the
   * tab views. The shell keeps the rows, the selection and keyboard focus; this process places the view
   * and relays the view's pointer intent back by row index, dropping reports about rows it no longer shows. */
  private async setOmniboxPopup(owner: Shell, input: unknown): Promise<void> {
    const state = parseOmniboxPopupState(input);
    const { win } = owner;
    if (win.isDestroyed()) return;
    if (!state) {
      if (owner.omniboxPopup) this.hideOmniboxPopup(owner);
      return;
    }
    let popup = owner.omniboxPopup;
    if (!popup) {
      const view = new WebContentsView({ webPreferences: {
        preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true,
        additionalArguments: ["--pibrowser-omnibox-popup"],
      } });
      view.setBorderRadius(12);
      view.setBackgroundColor(shellBackgroundColor());
      const contents = view.webContents;
      const created: NonNullable<Shell["omniboxPopup"]> = { view, state: null, request: 0, attached: false };
      popup = created;
      owner.omniboxPopup = created;
      const request = ++created.request;
      contents.on("render-process-gone", () => this.destroyOmniboxPopup(owner));
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-frame-navigate", (event) => event.preventDefault());
      // The view's state may arrive before its renderer subscribed; it asks for the current state then.
      contents.ipc.on(IPC.OMNIBOX_POPUP_READY, (event) => {
        if (created.state && !event.sender.isDestroyed()) event.sender.send(IPC.OMNIBOX_POPUP_STATE, created.state);
      });
      try {
        // The view query marks this target in CDP /json/list, like every other hidden shell view.
        const query = { view: "omnibox-popup" };
        const rendererUrl = process.env.ELECTRON_RENDERER_URL;
        if (rendererUrl) {
          const target = new URL(rendererUrl);
          for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
          await contents.loadURL(target.href);
        } else await contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
      } catch {
        this.destroyOmniboxPopup(owner);
        return;
      }
      if (owner.omniboxPopup !== popup || win.isDestroyed()) return;
      // Attached only once loaded, so the first keystrokes never show an empty rectangle. A show or hide that
      // arrived meanwhile has already placed the view, so only this request's own state is applied below.
      win.contentView.addChildView(view);
      popup.attached = true;
      if (popup.request !== request) return;
    } else if (popup.attached && popup.state === null) {
      // Tab views created since the last show stack above it; re-attach so the suggestions stay on top.
      win.contentView.removeChildView(popup.view);
      win.contentView.addChildView(popup.view);
    }
    popup.request++;
    popup.state = state;
    const { width: windowWidth, height: windowHeight } = win.getContentBounds();
    const width = Math.min(Math.round(state.bounds.width), windowWidth);
    const height = Math.min(OMNIBOX_POPUP_FRAME + OMNIBOX_POPUP_ROW * state.rows.length, windowHeight);
    popup.view.setBounds({
      x: Math.max(0, Math.min(windowWidth - width, Math.round(state.bounds.x))),
      y: Math.max(0, Math.min(windowHeight - height, Math.round(state.bounds.y))),
      width, height,
    });
    // The view is reused between opens, so the new rows arrive before it is shown; otherwise the
    // previous rows could paint for a frame at the new position.
    popup.view.webContents.send(IPC.OMNIBOX_POPUP_STATE, state);
    popup.view.setVisible(true);
  }

  private hideOmniboxPopup(owner: Shell): void {
    const popup = owner.omniboxPopup;
    if (!popup) return;
    popup.request++;
    popup.state = null;
    if (!owner.win.isDestroyed()) popup.view.setVisible(false);
  }

  /** A press on the active page ends address editing even if there are no suggestions. A native
   * focus event by itself can come from a background view attaching and only dismisses open suggestions. */
  private dismissOmniboxPopup(owner: Shell, pressedActivePage = false): void {
    if (!pressedActivePage && !owner.omniboxPopup?.state) return;
    this.hideOmniboxPopup(owner);
    if (!owner.win.isDestroyed()) owner.win.webContents.send(IPC.SHELL_OMNIBOX_POPUP_DISMISS);
  }

  private destroyOmniboxPopup(owner: Shell): void {
    const popup = owner.omniboxPopup;
    if (!popup) return;
    owner.omniboxPopup = undefined;
    if (!owner.win.isDestroyed()) owner.win.contentView.removeChildView(popup.view);
    if (!popup.view.webContents.isDestroyed()) popup.view.webContents.close();
  }

  /** The suggestions view's sender is not the shell renderer, so it is resolved by its own contents. */
  private shellForOmniboxPopup(senderId: number): Shell | undefined {
    for (const shell of this.shells.values()) if (shell.omniboxPopup?.view.webContents.id === senderId) return shell;
    return undefined;
  }

  /** Relays one pointer report from the suggestions view to the shell, unless the shell has since
   * changed the rows (a different `version`), so a click can never land on a row the user did not see. */
  private relayOmniboxPopupIntent(event: Electron.IpcMainEvent, channel: string, version: unknown, index: unknown, disposition?: unknown): void {
    const owner = this.shellForOmniboxPopup(event.sender.id);
    const state = owner?.omniboxPopup?.state;
    if (!owner || !state || version !== state.version) return;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= state.rows.length) return;
    if (channel === IPC.SHELL_OMNIBOX_POPUP_CHOOSE &&
      disposition !== null && disposition !== "new-tab" && disposition !== "foreground-tab" && disposition !== "new-window") return;
    // The version travels on, so the shell can also drop a report about rows it has since replaced.
    if (owner.win.isDestroyed()) return;
    owner.win.webContents.send(channel, version, index, disposition ?? undefined);
    // The press that carried the report moved native keyboard focus onto the dropdown view. The
    // shell keeps the rows and the keyboard (a chosen row blurs the field from the shell itself),
    // so choosing and removing hand focus straight back instead of leaving it on the hidden view.
    if (channel === IPC.SHELL_OMNIBOX_POPUP_CHOOSE || channel === IPC.SHELL_OMNIBOX_POPUP_REMOVE ||
      channel === IPC.SHELL_OMNIBOX_POPUP_SWITCH) owner.win.webContents.focus();
  }

  private shellFor(senderId: number): Shell {
    const found = this.shells.get(senderId);
    if (!found) throw new Error("unknown window");
    return found;
  }

  private pluginView(shell: Shell): PluginView {
    return this.plugins.view(!shell.temporary);
  }

  private publishPlugins(): void {
    this.rebuildMenu();
    for (const shell of this.shells.values()) {
      shell.browserMenu?.close("restore-focus");
      if (!shell.win.isDestroyed() && !shell.temporary) shell.win.webContents.send(IPC.PLUGINS_CHANGED, this.pluginView(shell));
    }
  }

  private runPlugin(shell: Shell, action: unknown, target?: unknown): Promise<PluginResult> {
    if (shell.temporary || shell.win.isDestroyed()) return Promise.resolve({ ok: false, error: "此窗口不支持插件" });
    return this.plugins.run(shell.win.webContents.id, () => shell.win.isDestroyed() ? undefined : shell.tabs.list(), action, target);
  }

  private clickPlugin(shell: Shell, action: PluginAction, target?: { tabId?: string }): void {
    void this.runPlugin(shell, { pluginId: action.pluginId, command: action.command }, target).then((result) => {
      if (!result.ok && !shell.win.isDestroyed()) shell.win.webContents.send(IPC.PLUGINS_ERROR, result.error);
    });
  }

  private extensionHost(): ChromeExtensionHost {
    if (!this.chromeExtensions) throw new Error("扩展宿主尚未就绪");
    const startError = this.chromeExtensions.startupError();
    if (startError) throw new Error(`扩展宿主启动失败：${startError}`);
    return this.chromeExtensions;
  }

  private async readyExtensionHost(): Promise<ChromeExtensionHost> {
    await this.chromeExtensionsReady;
    return this.extensionHost();
  }

  private publishChromeExtensions(): void {
    for (const shellRecord of this.shells.values()) {
      if (shellRecord.temporary || shellRecord.win.isDestroyed()) continue;
      void this.extensionHost().view(true).then((view) => {
        if (!shellRecord.win.isDestroyed()) shellRecord.win.webContents.send(IPC.CHROME_EXTENSIONS_CHANGED, view);
      }).catch(() => undefined);
    }
  }

  private extensionOwner(contents: WebContents, window: BrowserWindow): Shell | undefined {
    if (contents.isDestroyed()) return undefined;
    return [...this.shells.values()].find((candidate) =>
      !candidate.temporary && candidate.win === window && candidate.tabs.findByWebContentsId(contents.id));
  }

  /** A URL another application asked the browser to open: a new foreground tab in the focused main window,
   * or the first main window when none exists; the main partition keeps the user's logins. */
  async openExternalUrl(url: string): Promise<void> {
    const mainWindows = [...this.shells.values()].filter((candidate) => !candidate.temporary && !candidate.win.isDestroyed());
    const target = mainWindows.find((candidate) => candidate.win.isFocused()) ?? mainWindows[0];
    if (!target) {
      await this.openWindow({ partition: MAIN_PARTITION, initialUrls: [url] });
      return;
    }
    await target.tabs.create(url, { activate: true });
    if (target.win.isMinimized()) target.win.restore();
    target.win.show();
  }

  private async extensionCreateTab(details: chrome.tabs.CreateProperties): Promise<[WebContents, BrowserWindow]> {
    const requested = typeof details.windowId === "number" && details.windowId >= 0
      ? [...this.shells.values()].find((candidate) => candidate.win.id === details.windowId)
      : undefined;
    // An explicit invalid or temporary window must not silently redirect the request elsewhere.
    if (typeof details.windowId === "number" && details.windowId >= 0 && (!requested || requested.temporary)) {
      throw new Error("扩展请求的窗口不存在或是临时窗口");
    }
    const owner = requested ?? [...this.shells.values()].find((candidate) => !candidate.temporary && candidate.win.isFocused())
        ?? [...this.shells.values()].find((candidate) => !candidate.temporary);
    if (!owner) throw new Error("扩展只能在主窗口中创建标签");
    const index = typeof details.index === "number" && details.index >= 0 && details.index <= owner.tabs.count() ? details.index : undefined;
    const summary = await owner.tabs.create(details.url || HOME_URL, { atIndex: index, activate: details.active !== false });
    const tab = owner.tabs.tab(summary.id);
    const contents = tab?.view.webContents;
    if (!tab || !contents) throw new Error("扩展标签创建失败");
    return [contents, owner.win];
  }

  private extensionSelectTab(contents: WebContents, window: BrowserWindow): void {
    const owner = this.extensionOwner(contents, window);
    const id = owner?.tabs.findByWebContentsId(contents.id);
    if (id && owner) owner.tabs.activate(id);
  }

  private extensionRemoveTab(contents: WebContents, window: BrowserWindow): void {
    const owner = this.extensionOwner(contents, window);
    const id = owner?.tabs.findByWebContentsId(contents.id);
    if (id && owner) owner.tabs.close(id);
  }

  private pluginTabMenu(shell: Shell, id: string): Electron.MenuItemConstructorOptions[] {
    if (shell.temporary) return [];
    const items = this.plugins.menus("tabContext").map((item) => ({
      label: item.label,
      click: () => this.clickPlugin(shell, item, item.needsTab ? { tabId: id } : undefined),
    }));
    return items.length ? [{ type: "separator" }, ...items] : [];
  }

  /** The native tab context menu (C3), at the mouse position, acting on one tab. Trusted product
   * providers can contribute bounded presentation items; only their opaque selection id returns. */
  private popupTabMenu(shell: Shell, id: string, contributed?: unknown): Promise<string | null> {
    const tab = shell.tabs.tab(id);
    if (!tab) return Promise.resolve(null);
    const contributedItems = contributed === undefined ? [] : parseProductMenuItems(contributed);
    let selected: string | null = null;
    const url = shell.tabs.urlForTab(id);
    const host = hostOf(url);
    const muted = shell.tabs.isSiteMuted(host);
    const index = shell.tabs.indexOf(id);
    const last = index === shell.tabs.count() - 1;
    // A narrow-ahead const: the click closure below runs after the narrowing is gone.
    const taskGroupConversationId = tab.taskGroupId;
    const additions = this.productMenuTemplate(contributedItems, (itemId) => { selected = itemId; });
    const template: Electron.MenuItemConstructorOptions[] = [
      { label: t("向右侧新建标签页", "New Tab to the Right"), accelerator: "CmdOrCtrl+T", click: () => void shell.tabs.create(HOME_URL, { atIndex: index + 1 }) },
      ...additions,
      ...(additions.length ? [{ type: "separator" } as Electron.MenuItemConstructorOptions] : []),
      { label: t("重新加载", "Reload"), accelerator: "CmdOrCtrl+R", click: () => shell.tabs.reloadTab(id) },
      { type: "separator" },
      { label: t("复制", "Duplicate"), click: () => void shell.tabs.duplicate(id) },
      { label: tab.pinned ? t("取消固定标签页", "Unpin Tab") : t("固定标签页", "Pin Tab"), click: () => shell.tabs.togglePin(id) },
      { label: muted ? t("取消将网站静音", "Unmute Site") : t("将网站静音", "Mute Site"), enabled: tab.audible || muted, click: () => shell.tabs.toggleMuteSite(id) },
      { label: t("将标签页移到新窗口", "Move Tab to New Window"), click: () => void this.moveTabToNewWindow(shell, id) },
      { type: "separator" },
      { label: t("复制链接", "Copy Link"), enabled: url.startsWith("http"), click: () => clipboard.writeText(url) },
      // Tabbit's upgraded strip toggles the group from the chip, so the group home (B-034) lost its
      // strip entry; the host menu keeps the page reachable for a conversation's own tabs.
      ...(taskGroupConversationId ? [{ type: "separator" } as Electron.MenuItemConstructorOptions, { label: t("打开任务组主页", "Open Task Group Home"), click: () => void shell.tabs.openTaskGroupPage(taskGroupConversationId) }] : []),
      { type: "separator" },
      { label: t("关闭标签页", "Close Tab"), accelerator: "CmdOrCtrl+W", click: () => shell.tabs.close(id) },
      { label: t("关闭其他标签页", "Close Other Tabs"), enabled: shell.tabs.count() > 1, click: () => shell.tabs.closeOthers(id) },
      { label: this.settings.tabLayout === "vertical" ? t("关闭下方的标签页", "Close Tabs Below") : t("关闭右侧的标签页", "Close Tabs to the Right"), enabled: !last, click: () => shell.tabs.closeTabsBelow(id) },
      ...this.pluginTabMenu(shell, id),
    ];
    const menu = Menu.buildFromTemplate(template);
    return new Promise((resolve) => {
      menu.popup({ window: shell.win, callback: () => resolve(selected) });
    });
  }

  /** Moves a tab into a window of its own, placed at `at` when the tab was dragged there. The page
   * is reopened from its address: Chromium tears a page down when its view leaves the window. */
  private async moveTabToNewWindow(shell: Shell, id: string, at?: { x: number; y: number }): Promise<void> {
    const url = this.addressOfTab(shell, id);
    if (!url) return;
    // The page closes only once its address is open elsewhere, so a failed window loses nothing.
    await this.openWindow({ partition: shell.partition, initialUrls: [url], bounds: at });
    shell.tabs.detach(id);
  }

  /** E1: Chrome's page context menu from the click context; page-menu.ts owns the items. */
  private async showPageContextMenu(shell: Shell, tabId: string, payload: PageContextMenu): Promise<void> {
    const tab = shell.tabs.tab(tabId);
    if (!tab || shell.win.isDestroyed() || !shell.tabs.pageViewPaints(tabId) || tab.pendingUrl) return;
    const wc = tab.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    const url = wc.getURL();
    const translate = !payload.isEditable && !payload.selectionText.trim() && !payload.linkURL && !(payload.mediaType === "image" && payload.srcURL) && shell.translate?.canTranslate(wc)
      ? shell.translate : undefined;
    let matchesTarget = false;
    if (translate && !translate.stateOf(tabId)) {
      const request = Symbol();
      const version = tab.navigationVersion;
      shell.pageMenuRequest = request;
      matchesTarget = await translate.pageMatchesTarget(wc, tabId);
      if (shell.pageMenuRequest !== request) return;
      shell.pageMenuRequest = undefined;
      if (shell.win.isDestroyed() || wc.isDestroyed() || !shell.tabs.pageViewPaints(tabId) || tab.navigationVersion !== version) return;
    } else {
      shell.pageMenuRequest = undefined;
    }
    const beside = shell.tabs.indexOf(tabId) + 1;
    const engine = this.settings.searchEngine;
    const target: PageMenuTarget = {
      language: uiLanguage(),
      engine,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      canViewSource: isWebUrl(url),
      undo: () => wc.undo(),
      redo: () => wc.redo(),
      cut: () => wc.cut(),
      copy: () => wc.copy(),
      paste: () => wc.paste(),
      selectAll: () => wc.selectAll(),
      search: (text) => void shell.tabs.create(engineSearchUrl(engine, text), { atIndex: beside }),
      openInNewTab: (link) => void shell.tabs.create(link, { atIndex: beside }),
      openInNewWindow: (link) => void this.openWindowWithUrl(link),
      copyText: (text) => void clipboard.writeText(text),
      copyImage: () => wc.copyImageAt(payload.x, payload.y),
      saveUrlAs: (address) => void this.saveUrlAs(shell, wc, address),
      searchImage: (image) => void shell.tabs.create(`${IMAGE_SEARCH_URL}${encodeURIComponent(image)}`, { atIndex: beside }),
      back: () => wc.navigationHistory.goBack(),
      forward: () => wc.navigationHistory.goForward(),
      reload: () => wc.reload(),
      savePage: () => void this.savePageAs(shell, wc),
      print: () => wc.print({}),
      viewSource: () => void shell.tabs.create(`view-source:${url}`, { atIndex: beside }),
      inspect: () => wc.inspectElement(payload.x, payload.y),
    };
    const translation = translate?.canTranslate(wc) ? this.translateMenuEntry(translate, tabId, matchesTarget) : undefined;
    const selection = shell.translate?.canTranslateSelection(wc, payload) ? this.selectionTranslateMenuEntry(shell.translate, tabId, payload) : undefined;
    const menu = Menu.buildFromTemplate(pageMenuItems(payload, target, translation, selection));
    const extensionItems = this.chromeExtensions?.contextMenuItems(wc, payload.raw) ?? [];
    if (extensionItems.length) {
      menu.append(new MenuItem({ type: "separator" }));
      for (const item of extensionItems) menu.append(item);
    }
    menu.popup({ window: shell.win });
  }

  private selectionTranslateMenuEntry(translate: TranslateManager, tabId: string, payload: PageContextMenu): PageTranslateItem {
    const language = translate.selectionTargetLanguage();
    return { label: t(`翻译为 ${language}`, `Translate selection to ${language}`), enabled: true, click: () => void translate.readSelection(tabId, payload) };
  }

  /** The translation state takes precedence over the language of the document it came from. */
  private translateMenuEntry(translate: TranslateManager, tabId: string, matchesTarget: boolean): PageTranslateItem {
    const state = translate.stateOf(tabId);
    if (state && state.phase !== "failed") {
      // Translating or settled: the state's own action. An extraction (0 done) or a just-started
      // run cancels without a count to show.
      return state.phase === "translated"
        ? { label: t("显示原文", "Show original"), enabled: true, click: () => void translate.restore(tabId) }
        : { label: state.done > 0 ? t(`取消翻译（已翻译 ${state.done} 段）`, `Cancel translation (${state.done} translated)`) : t("取消翻译", "Cancel translation"), enabled: true, click: () => void translate.cancel(tabId) };
    }
    if (state) return { label: t("翻译失败，重试", "Translation failed, retry"), enabled: true, click: () => void translate.retry(tabId) };
    if (translate.hasHover(tabId)) return { label: t("显示原文", "Show original"), enabled: true, click: () => void translate.restore(tabId) };
    const language = translate.targetLanguage(tabId);
    if (matchesTarget) {
      return { label: t(`页面已是${language}`, `Page is already in ${language}`), enabled: false, click: () => {} };
    }
    return { label: t("翻译", "Translate"), enabled: true, click: () => void translate.start(tabId) };
  }

  /** Save Link As… / Save Image As…: ask where first, as Chrome does, then download to the chosen file. */
  private async saveUrlAs(shell: Shell, wc: WebContents, address: string): Promise<void> {
    const options = { defaultPath: join(app.getPath("downloads"), DownloadManager.fileNameOf(address)) };
    const { canceled, filePath } = await dialog.showSaveDialog(shell.win, options);
    if (canceled || !filePath || wc.isDestroyed()) return;
    this.downloads.saveTo(address, wc, filePath);
    wc.downloadURL(address);
  }

  /** Save As…: the page as one HTML file where the user chooses (Chromium's complete-page save). */
  private async savePageAs(shell: Shell, wc: WebContents): Promise<void> {
    const name = `${safeFileName(wc.getTitle(), "page")}.html`;
    const { canceled, filePath } = await dialog.showSaveDialog(shell.win, { defaultPath: join(app.getPath("downloads"), name) });
    if (canceled || !filePath || wc.isDestroyed()) return;
    try {
      await wc.savePage(filePath, "HTMLComplete");
    } catch (error) {
      if (shell.win.isDestroyed()) return;
      void dialog.showMessageBox(shell.win, { type: "error", message: t("无法保存页面", "The page could not be saved"), detail: error instanceof Error ? error.message : String(error) });
    }
  }

  /** A tab strip drag that ends off every window gives the tab a window of its own there, as in
   * Chrome; one that ends on another window moves the tab into that window. */
  private async dropTab(shell: Shell, id: unknown, x: unknown, y: unknown): Promise<void> {
    if (typeof id !== "string" || typeof x !== "number" || typeof y !== "number") return;
    const target = [...this.shells.values()].find((candidate) => {
      if (candidate.win.isDestroyed()) return false;
      const bounds = candidate.win.getBounds();
      return x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height;
    });
    if (!target) return this.moveTabToNewWindow(shell, id, { x: x - 160, y: y - 20 });
    if (target === shell) return;
    const url = this.addressOfTab(shell, id);
    if (!url) return;
    await target.tabs.create(url);
    shell.tabs.detach(id);
  }

  /** An omnibox entry opens in the active tab, or in a new tab or window when the user held a
   * modifier (⌘-Enter, ⌘⇧-Enter, ⌥-Enter), as in Chrome. Chrome hands the keyboard to the page the
   * navigation lands on — unless the shell itself draws that surface (an internal page, the error
   * page of a failed navigation) or covers the page area with a window overlay (the history
   * panel); then the keyboard stays with the shell. A background tab keeps it with the address bar. */
  private async navigateFromOmnibox(shell: Shell, input: string, disposition: unknown): Promise<TabSummary | void> {
    const { url } = resolveInput(input, this.settings.searchEngine);
    if (disposition === "new-window") {
      const target = await this.openWindow({ partition: shell.partition, initialUrls: [url] });
      this.grantPageKeyboard(target, target.tabs.activeTabId() ?? "");
      return;
    }
    if (disposition === "new-tab" || disposition === "foreground-tab") {
      const created = await shell.tabs.create(url, { activate: disposition === "foreground-tab", atIndex: shell.tabs.indexOf(shell.tabs.activeTabId() ?? "") + 1 });
      shell.backgroundOpen = disposition === "new-tab" ? { tabId: created.id, bounced: false } : undefined;
      if (disposition === "foreground-tab") this.grantPageKeyboard(shell, created.id);
      else if (!shell.win.isDestroyed()) {
        // Chromium hands the keyboard to the newly attached view even though this tab opens in the
        // background, asynchronously at attach; return it straight back when that happens, while
        // the tab stays in the background, so a later user activation of the tab keeps the
        // keyboard. That bounce is also what the omnibox blur resolution answers "background" for.
        const contents = shell.tabs.tab(created.id)?.view.webContents;
        contents?.once("focus", () => {
          if (shell.backgroundOpen?.tabId !== created.id) return;
          shell.backgroundOpen.bounced = true;
          if (!shell.win.isDestroyed() && shell.tabs.activeTabId() !== created.id) shell.win.webContents.focus();
        });
        shell.win.webContents.focus();
      }
      return created;
    }
    shell.tabs.navigateUrl(url);
    this.grantPageKeyboard(shell, shell.tabs.activeTabId() ?? "");
  }

  /** Hands the keyboard to the page a navigation lands on. Until that page commits the tab shows
   * what was there before (for a new view: nothing), and a navigation that fails ends on the
   * shell-drawn error page, so each attempt applies only when the tab's view paints the page area
   * at that moment. The first attempt covers a page view that already paints; the later ones, on
   * the page's dom-ready and did-finish-load, cover a new view — which has no renderer yet — or a
   * start from a surface the shell draws itself. */
  private grantPageKeyboard(shell: Shell, tabId: string): void {
    const contents = shell.tabs.tab(tabId)?.view.webContents;
    if (!contents) return;
    const grant = (): boolean => {
      if (shell.win.isDestroyed() || !shell.tabs.pageViewPaints(tabId)) return false;
      contents.focus();
      return true;
    };
    // A view that attaches for this navigation commits its empty document first, so one commit
    // event is not enough: listen until the page paints the area or the navigation fails.
    const onLanded = (): void => {
      if (grant()) stop();
    };
    const stop = (): void => {
      contents.removeListener("dom-ready", onLanded);
      contents.removeListener("did-finish-load", onLanded);
      contents.removeListener("did-fail-load", onFailed);
    };
    const onFailed = (_event: Electron.Event, _code: number, _description: string, _url: string, isMainFrame: boolean): void => {
      if (isMainFrame) stop();
    };
    contents.on("dom-ready", onLanded);
    contents.on("did-finish-load", onLanded);
    contents.on("did-fail-load", onFailed);
    if (grant()) stop();
  }

  /** The tab's full address: the rail shows addresses without their scheme, which loading needs. */
  private addressOfTab(shell: Shell, id: string): string | undefined {
    const shown = shell.tabs.list().find((tab) => tab.id === id)?.url;
    return shown ? resolveInput(shown, this.settings.searchEngine).url : undefined;
  }

  /** Shift-Cmd-V: the clipboard's address or search opens in the active tab. */
  private async pasteAndGo(shell: Shell): Promise<void> {
    const text = (await clipboard.readText()).trim();
    if (text) await this.navigateFromOmnibox(shell, text, undefined);
  }

  private async openWindowWithUrl(url: string): Promise<void> {
    const target = await this.openWindow({ partition: MAIN_PARTITION });
    void target.tabs.navigateUrl(url);
  }

  private async downloadAction(id: number, action: string): Promise<void> {
    const row = this.downloads.get(id);
    if (!row) throw new Error("Download record not found");
    switch (action) {
      case "open":
      case "show":
        if (row.state !== "completed" || !row.savePath || !existsSync(row.savePath)) throw new Error("Downloaded file is unavailable");
        if (action === "show") shell.showItemInFolder(row.savePath);
        else if (await shell.openPath(row.savePath)) throw new Error("Could not open downloaded file");
        break;
      case "copyLink":
        if (!/^https?:\/\//i.test(row.url)) throw new Error("Download link is unavailable");
        await clipboard.writeText(row.url);
        break;
      case "remove":
        this.downloads.remove(id);
        break;
      case "pause":
      case "resume":
      case "cancel":
        this.downloads.control(id, action);
        break;
      default:
        throw new Error("Unknown download action");
    }
  }

  private async settingsView(): Promise<AppSettingsView> {
    const hasApiKeys: Record<string, boolean> = {};
    for (const providerId of this.settingsStore.listStoredKeys()) hasApiKeys[providerId] = true;
    if (process.env.DEEPSEEK_API_KEY) hasApiKeys.deepseek = true;
    return {
      selectedModel: this.settings.selectedModel,
      modelByProvider: this.settings.modelByProvider,
      customProviders: this.settings.customProviders,
      defaultMode: this.settings.defaultMode,
      workspaceDir: this.settings.workspaceDir,
      blockedSites: this.settings.blockedSites,
      warnBeforeQuit: this.settings.warnBeforeQuit,
      externalAgentCli: this.settings.externalAgentCli,
      agentBackend: this.settings.agentBackend,
      agentBackendModel: this.settings.agentBackendModel,
      externalAgentCliInstall: this.cliInstallView(),
      searchEngine: this.settings.searchEngine,
      alwaysShowFullUrls: this.settings.alwaysShowFullUrls,
      tabLayout: this.settings.tabLayout,
      theme: this.settings.theme,
      hasApiKeys,
      keyStorageAvailable: await safeStorage.isAsyncEncryptionAvailable(),
      chromeImportPrompt: this.chromeImport.promptPending(),
      lastChromeImport: this.settings.lastChromeImport ? { profileName: this.settings.lastChromeImport.profileName, at: this.settings.lastChromeImport.at } : null,
    };
  }

  private cliInstallView(): AppSettingsView["externalAgentCliInstall"] {
    const { path, installed } = cliLauncherStatus();
    return { path, installed, verifyCommand: `"${path}" --help` };
  }

  /** Pushes committed preferences to workers. A refresh failure does not roll back the disk write. */
  private async refreshAgentSettings(): Promise<void> {
    const refreshed = await Promise.allSettled([...this.shells.values()].map((shell) => shell.agent.updateSettings()));
    for (const result of refreshed) {
      if (result.status === "rejected") console.error("[agent] could not refresh settings");
    }
  }

  /** Omnibox dropdown rows (D4): history matches, answered instantly without network. */
  private omniboxSuggest(query: string): OmniboxSuggestion[] {
    const text = query.trim();
    if (!text) return [];
    return this.history.search(text, 5).map((entry) => ({
      kind: "history",
      text: entry.title || entry.url,
      url: entry.url,
      id: entry.id,
    }));
  }

  /** The search engine's suggestions for the same input. Chrome shows the engine on the first
   * suggestion only ("... - Microsoft Bing 搜索"), whether or not the input reads as an address. */
  private async omniboxSearchSuggest(query: string): Promise<OmniboxSuggestion[]> {
    const text = query.trim();
    if (!text) return [];
    const engine = this.settings.searchEngine;
    const description = ` - ${t(`${ENGINE_SEARCH_NAMES[engine]} 搜索`, `${ENGINE_SEARCH_NAMES[engine]} Search`)}`;
    return (await fetchSuggestions(text, engine, 5, true)).map((suggestion, index) =>
      index === 0 ? { kind: "suggest", text: suggestion, detail: description } : { kind: "suggest", text: suggestion });
  }

  /** The omnibox right-click menu (D5): act on the clipboard, Chrome-style. */
  private async popupOmniboxMenu(shell: Shell): Promise<void> {
    const text = (await clipboard.readText()).trim();
    const resolved = text ? resolveInput(text, this.settings.searchEngine) : null;
    const menu = Menu.buildFromTemplate([
      {
        label: resolved ? t(`粘贴并转到 ${resolved.url}`, `Paste and Go to ${resolved.url}`) : t("粘贴并转到", "Paste and Go"),
        enabled: resolved?.kind === "url",
        click: () => resolved && shell.tabs.navigateUrl(resolved.url),
      },
      {
        label: text
          ? t(`粘贴并搜索“${text.length > 32 ? `${text.slice(0, 32)}…` : text}”`, `Paste and Search for "${text.length > 32 ? `${text.slice(0, 32)}…` : text}"`)
          : t("粘贴并搜索", "Paste and Search"),
        enabled: resolved?.kind === "search",
        click: () => resolved && shell.tabs.navigateUrl(resolved.url),
      },
    ]);
    menu.popup({ window: shell.win });
  }

  /** The reload button's menu (D6). */
  private popupReloadMenu(shell: Shell): void {
    const menu = Menu.buildFromTemplate([
      { label: t("正常重新加载", "Normal Reload"), click: () => shell.tabs.reload() },
      { label: t("强制重新加载", "Hard Reload"), click: () => shell.tabs.hardReload() },
      { label: t("清空缓存并强制重新加载", "Empty Cache and Hard Reload"), click: () => shell.tabs.emptyCacheHardReload() },
    ]);
    menu.popup({ window: shell.win });
  }

  /** Generic native menus let trusted product plugins stay inside the shell without React overlays
   * crossing the native page view. The host validates presentation data but knows nothing about
   * the plugin's business model or the meaning of the returned selection. */
  private popupProductMenu(shell: Shell, value: unknown): Promise<string | null> {
    const request = parseProductMenu(value);
    let selected: string | null = null;
    const menu = Menu.buildFromTemplate(this.productMenuTemplate(request.items, (itemId) => { selected = itemId; }));
    return new Promise((resolve) => {
      menu.popup({
        window: shell.win,
        x: request.x,
        y: request.y,
        callback: () => resolve(selected),
      });
    });
  }

  private productMenuTemplate(items: readonly ProductMenuItem[], select: (id: string) => void): Electron.MenuItemConstructorOptions[] {
    const template = (entries: readonly ProductMenuItem[]): Electron.MenuItemConstructorOptions[] => entries.map((item) => {
      if ("type" in item) return { type: "separator" };
      return {
        label: item.label,
        enabled: item.enabled !== false,
        type: item.checked === undefined ? "normal" : item.kind ?? "checkbox",
        checked: item.checked,
        submenu: item.submenu ? template(item.submenu) : undefined,
        click: () => select(item.id),
      };
    });
    return template(items);
  }

  /** The renderer-facing view: the registry plus each project's local-task count. */
  private projectsView(): ProjectsView {
    const snapshot = this.projects.view();
    const counts = new Map<string, number>();
    const lastTaskAt = new Map<string, string>();
    for (const conversation of this.tasks.listConversations()) {
      if (!conversation.projectId || conversation.mode !== "local") continue;
      counts.set(conversation.projectId, (counts.get(conversation.projectId) ?? 0) + 1);
      const seen = lastTaskAt.get(conversation.projectId);
      if (!seen || conversation.updatedAt.localeCompare(seen) > 0) lastTaskAt.set(conversation.projectId, conversation.updatedAt);
    }
    return {
      selectedProjectId: snapshot.selectedProjectId,
      projects: snapshot.projects.map((project) => ({ ...project, localTaskCount: counts.get(project.id) ?? 0, lastTaskAt: lastTaskAt.get(project.id) ?? null })),
    };
  }

  private publishProjects(): ProjectsView {
    const view = this.projectsView();
    for (const { win } of this.shells.values()) win.webContents.send(IPC.PROJECTS_CHANGED, view);
    return view;
  }

  private async resolvePromptProject(projectId: string, conversationFile?: string): Promise<ProjectRef | null> {
    try {
      return await this.projects.resolve(projectId);
    } catch (error) {
      const recorded = conversationFile ? this.tasks.projectForSession(conversationFile, projectId) : null;
      if (!recorded) throw error;
      const restored = await this.projects.restore(recorded);
      this.publishProjects();
      return restored;
    }
  }

  /** True for `.jsonl` session files directly under the agent session directory tree; the only
   * paths delete/fork are ever allowed to touch outside userData. */
  private isManagedSessionFile(path: string): boolean {
    return isManagedSessionFilePath(this.agentDir, path);
  }

  /** Task ids every window's agent process is executing right now. */
  private runningTaskIds(): Set<string> {
    const running = new Set<string>();
    for (const shell of this.shells.values()) for (const id of shell.agent.runningTaskIds()) running.add(id);
    for (const agent of this.closingAgents) for (const id of agent.runningTaskIds()) running.add(id);
    return running;
  }

  private assertConversationIdle(file: string): void {
    if (this.forkingSessionFiles.has(file)) throw new Error("该会话正在分叉，请稍候再试。");
    if ([...this.shells.values()].some(({ agent }) => agent.isRunningConversation(file)) ||
        [...this.closingAgents].some((agent) => agent.isRunningConversation(file))) {
      throw new Error("该会话正在执行任务，请等它结束或先停止后再试。");
    }
  }

  /** Releases the idle session across windows after the store accepts deletion. */
  private deleteConversation(id: string): { sessionFile: string | null } | null {
    const sessionFile = this.tasks.conversationSessionFile(id);
    if (sessionFile) {
      if (!this.isManagedSessionFile(sessionFile)) throw new Error("refusing to delete a session file outside the agent session directory");
      this.assertConversationIdle(sessionFile);
    }
    const removed = this.tasks.deleteConversation(id);
    if (!removed) return null;
    this.companion.refreshReaders(id, true);
    if (removed.sessionFile) {
      for (const { agent } of this.shells.values()) agent.releaseConversation(removed.sessionFile);
      rmSync(resolve(removed.sessionFile), { force: true });
    }
    return removed;
  }

  private removeUnusedFork(file: string): void {
    if (!this.isManagedSessionFile(file) || this.tasks.titleForSession(file) !== undefined) return;
    try { rmSync(file, { force: true }); } catch (error) { console.warn("[agent] failed to remove an unused fork:", error); }
  }

  /** The task boundary selects both the pi prefix and the task records copied to history. */
  private async forkConversation(agent: AgentProcess, sessionFile: string, boundary?: HistoryForkBoundary): Promise<ConversationDetail | null> {
    const source = resolve(sessionFile);
    if (!this.isManagedSessionFile(source)) throw new Error("refusing to fork a session file outside the agent session directory");
    this.assertConversationIdle(source);
    const conversation = this.tasks.conversationBySession(source);
    if (!conversation) return null;
    const task = boundary ? this.tasks.taskForSession(source, boundary.taskId) : null;
    const entryId = boundary?.before ? task?.sessionStartId : task?.sessionEndId;
    if (boundary && !entryId) throw new Error("该轮次的分叉位置已不可用，请刷新历史后重试。");

    this.forkingSessionFiles.add(source);
    let forkedFile: string | undefined;
    try {
      forkedFile = resolve(await agent.forkConversation({ sourceFile: source, mode: conversation.mode, projectPath: conversation.projectPath, entryId: entryId ?? undefined }));
      if (forkedFile === source || !this.isManagedSessionFile(forkedFile)) throw new Error("无效的分叉会话路径。");
      const forkedId = this.tasks.forkCopy(source, forkedFile, boundary);
      const detail = forkedId ? this.tasks.readConversation(forkedId) : null;
      if (!detail) throw new Error("无法保存分叉会话。");
      return detail;
    } catch (error) {
      if (forkedFile) this.removeUnusedFork(forkedFile);
      throw error;
    } finally {
      this.forkingSessionFiles.delete(source);
    }
  }

  private registerIpc(): void {
    // Per-window handlers resolve the window from the sender.
    const perWindow = <T>(fn: (shell: Shell, ...args: unknown[]) => T | Promise<T>) =>
      (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => fn(this.shellFor(event.sender.id), ...args);

    const companionSettings = <T>(fn: (...args: unknown[]) => T | Promise<T>) =>
      (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => {
        const owner = this.shellFor(event.sender.id);
        if (owner.temporary || event.senderFrame !== event.sender.mainFrame) throw new Error(t("请在普通窗口管理手机连接。", "Manage mobile connection in a regular window."));
        return fn(...args);
      };
    ipcMain.handle(IPC.COMPANION_GET, companionSettings(() => this.companion.view()));
    ipcMain.handle(IPC.COMPANION_ENABLE, companionSettings((endpoint, accessKey) => this.companion.enable(endpoint, accessKey)));
    ipcMain.handle(IPC.COMPANION_DISABLE, companionSettings(() => this.companion.disable()));
    ipcMain.handle(IPC.COMPANION_INVITE, companionSettings(() => this.companion.invite()));
    ipcMain.handle(IPC.COMPANION_COPY_INVITE, companionSettings(() => this.companion.copyInvitation((link) => clipboard.writeText(link))));
    ipcMain.handle(IPC.COMPANION_DECIDE, companionSettings((comparison, allow) => this.companion.decide(comparison, allow)));
    ipcMain.handle(IPC.COMPANION_REVOKE, companionSettings((id) => this.companion.revoke(id)));

    const pluginWindow = (event: Electron.IpcMainInvokeEvent): Shell => {
      const owner = this.shellFor(event.sender.id);
      if (event.senderFrame !== event.sender.mainFrame) throw new Error("plugins require the shell's main frame");
      return owner;
    };
    const scheduleWindow = (event: Electron.IpcMainInvokeEvent): Shell => {
      const owner = this.shellFor(event.sender.id);
      if (owner.temporary || event.senderFrame !== event.sender.mainFrame) throw new Error(t("请在普通窗口管理定时任务。", "Manage scheduled tasks in a regular window."));
      return owner;
    };
    const translationWindow = (event: Electron.IpcMainInvokeEvent) => {
      const owner = this.shellFor(event.sender.id);
      if (event.senderFrame !== event.sender.mainFrame || !owner.translate) throw new Error("translation requires the shell's main frame");
      return { owner, translate: owner.translate };
    };
    const quickIsOpen = (owner: Shell, id: unknown): id is string =>
      typeof id === "string" && owner.tabs.list().some((tab) => tab.id === id && tab.internalPage === "quick-translate");
    ipcMain.handle(IPC.TRANSLATION_TOGGLE_PANEL, (event, tabId: unknown, right: unknown, top: unknown) => {
      const { owner, translate } = translationWindow(event);
      const anchor = finitePoint(right, top);
      if (typeof tabId !== "string" || !anchor || owner.tabs.activeTabId() !== tabId || blockedTaskHost(owner.tabs.urlForTab(tabId), this.settings.blockedSites)) return;
      owner.browserMenu?.close();
      owner.siteInfo?.close();
      owner.tooltip?.hide();
      this.dismissOmniboxPopup(owner);
      translate.togglePanel(tabId, anchor[0], anchor[1]);
    });
    ipcMain.handle(IPC.TRANSLATION_CLOSE_PANEL, (event) => translationWindow(event).translate.closePanel());
    ipcMain.handle(IPC.TRANSLATION_OPEN, (event, page: unknown) => {
      const { owner } = translationWindow(event);
      if (page !== "translation" && page !== "quick-translate") throw new Error("unknown translation page");
      return owner.tabs.openInternalPage(page);
    });
    ipcMain.handle(IPC.TRANSLATION_NAVIGATE, (event, tabId: unknown, section: unknown) => {
      const { owner } = translationWindow(event);
      if (typeof tabId !== "string" || !isTranslationSection(section)) return;
      return owner.tabs.navigateTranslation(tabId, section);
    });
    ipcMain.on(IPC.TRANSLATION_RECORD_SHORTCUT, (event, active: unknown) => {
      const owner = this.shells.get(event.sender.id);
      if (!owner || event.senderFrame !== event.sender.mainFrame) return;
      const tabId = owner.tabs.activeTabId();
      owner.recordingTranslationShortcut = active === true && !!tabId && internalPageForUrl(owner.tabs.urlForTab(tabId)) === "translation";
    });
    ipcMain.handle(IPC.TRANSLATION_PREFERENCES, (event) => ({ ...this.settings.translation, defaultTarget: translationWindow(event).translate.defaultTarget() }));
    ipcMain.handle(IPC.TRANSLATION_SAVE_PREFERENCES, (event, update: unknown) => {
      translationWindow(event);
      return this.updateTranslationPreferences(() => update);
    });
    ipcMain.handle(IPC.TRANSLATION_EDIT_LIST, (event, change: unknown) => {
      translationWindow(event);
      return this.updateTranslationPreferences((current) => editTranslationList(change, current));
    });
    ipcMain.handle(IPC.TRANSLATION_CLEAR_CACHE, (event) => {
      translationWindow(event);
      this.translationCache.clear();
      for (const owner of this.shells.values()) owner.translate?.clearCache();
    });
    ipcMain.handle(IPC.TRANSLATION_DETECT, (event, text: unknown) => {
      translationWindow(event);
      return typeof text === "string" ? detectTranslationLanguage(text) : null;
    });
    ipcMain.handle(IPC.TRANSLATION_QUICK, (event, tabId: unknown, request: unknown) => {
      const { owner, translate } = translationWindow(event);
      if (!quickIsOpen(owner, tabId)) return { ok: false, error: t("快速翻译页已关闭", "The quick translation tab has closed") };
      return translate.quickTranslate(tabId, request, (progress) => {
        if (!owner.win.isDestroyed()) owner.win.webContents.send(IPC.TRANSLATION_QUICK_PROGRESS, progress);
      });
    });
    ipcMain.handle(IPC.TRANSLATION_QUICK_CANCEL, (event, tabId: unknown, id: unknown) => {
      const { translate } = translationWindow(event);
      if (typeof tabId === "string") translate.cancelQuick(tabId, id);
    });
    ipcMain.handle(IPC.TRANSLATION_COPY, async (event, text: unknown) => {
      translationWindow(event);
      if (typeof text !== "string" || text.length > TRANSLATION_LIMIT * 6) throw new Error("invalid translation clipboard content");
      await clipboard.writeText(text);
    });
    ipcMain.handle(IPC.SCHEDULED_TASKS_OPEN, (event) => scheduleWindow(event).tabs.openInternalPage("scheduled-tasks"));
    ipcMain.handle(IPC.SCHEDULED_TASKS_LIST, (event) => { scheduleWindow(event); return this.scheduledTasks.list(); });
    ipcMain.handle(IPC.SCHEDULED_TASKS_SAVE, (event, id: unknown, draft: unknown) => { scheduleWindow(event); this.scheduledTasks.save(id, draft); });
    ipcMain.handle(IPC.SCHEDULED_TASKS_PAUSE, (event, id: unknown, paused: unknown) => { scheduleWindow(event); this.scheduledTasks.setPaused(id, paused); });
    ipcMain.handle(IPC.SCHEDULED_TASKS_REMOVE, (event, id: unknown) => { scheduleWindow(event); this.scheduledTasks.remove(id); });
    ipcMain.handle(IPC.SCHEDULED_TASKS_RUN, (event, id: unknown) => {
      const owner = scheduleWindow(event);
      this.scheduledTasks.runNow(id, (task) => this.runScheduledTask(owner, task));
    });
    ipcMain.handle(IPC.SCHEDULED_TASKS_STOP, (event, id: unknown) => { scheduleWindow(event); this.scheduledTasks.stop(id); });
    ipcMain.handle(IPC.PLUGINS_VIEW, (event) => this.pluginView(pluginWindow(event)));
    ipcMain.handle(IPC.PLUGINS_RUN, (event, action: unknown, target: unknown) => this.runPlugin(pluginWindow(event), action, target));
    ipcMain.handle(IPC.PLUGINS_INSTALL, async (event): Promise<PluginResult | null> => {
      const owner = pluginWindow(event);
      if (owner.temporary) return { ok: false, error: "临时窗口不支持安装插件" };
      const selected = await dialog.showOpenDialog(owner.win, { title: "安装本地插件：选择包含 plugin.json 的目录", properties: ["openDirectory"] });
      const path = selected.filePaths[0];
      return selected.canceled || !path || owner.win.isDestroyed() ? null : this.plugins.install(path);
    });
    ipcMain.handle(IPC.PLUGINS_ENABLE, (event, id: unknown, enabled: unknown) => pluginWindow(event).temporary
      ? { ok: false, error: "临时窗口不能管理插件" } : this.plugins.setEnabled(id, enabled));
    ipcMain.handle(IPC.PLUGINS_UNINSTALL, (event, id: unknown) => pluginWindow(event).temporary
      ? { ok: false, error: "临时窗口不能管理插件" } : this.plugins.uninstall(id));

    const extensionWindow = (event: Electron.IpcMainInvokeEvent): Shell => {
      const owner = pluginWindow(event);
      if (owner.temporary) throw new Error("临时窗口不加载或管理 Chrome 扩展");
      return owner;
    };
    ipcMain.handle(IPC.CHROME_EXTENSIONS_VIEW, async (event) => {
      const owner = pluginWindow(event);
      return (await this.readyExtensionHost()).view(!owner.temporary);
    });
    ipcMain.handle(IPC.CHROME_EXTENSIONS_OPEN_TAB, perWindow((s) => s.tabs.openInternalPage("extensions")));
    ipcMain.handle(IPC.CHROME_EXTENSIONS_RELOAD, perWindow((s, tabId) => s.win.webContents.send(IPC.CHROME_EXTENSIONS_RELOAD, tabId)));
    ipcMain.handle(IPC.CHROME_EXTENSIONS_INSTALL, async (event) => {
      const owner = extensionWindow(event);
      const selected = await dialog.showOpenDialog(owner.win, {
        title: "安装 Chrome 扩展：选择包含 manifest.json 的目录",
        properties: ["openDirectory"],
      });
      const path = selected.filePaths[0];
      if (selected.canceled || !path || owner.win.isDestroyed()) return null;
      const host = await this.readyExtensionHost();
      const installed = await host.installUnpacked(owner.win, path);
      return installed ? host.view(true) : null;
    });
    ipcMain.handle(IPC.CHROME_EXTENSIONS_ENABLE, async (event, id: unknown, enabled: unknown) => {
      extensionWindow(event);
      if (typeof enabled !== "boolean") throw new Error("扩展启用状态必须是布尔值");
      const host = await this.readyExtensionHost();
      await host.setEnabled(id, enabled);
      return host.view(true);
    });
    ipcMain.handle(IPC.CHROME_EXTENSIONS_UNINSTALL, async (event, id: unknown) => {
      const owner = extensionWindow(event);
      const host = await this.readyExtensionHost();
      await host.uninstall(owner.win, id);
      return host.view(true);
    });
    ipcMain.handle(IPC.CHROME_EXTENSIONS_OPTIONS, async (event, id: unknown) => {
      const owner = extensionWindow(event);
      const host = await this.readyExtensionHost();
      if (!owner.win.isDestroyed()) await host.openOptions(id, owner.win.id);
    });
    ipcMain.handle(IPC.CHROME_EXTENSIONS_OPEN_STORE, async (event) => {
      const owner = extensionWindow(event);
      const view = await (await this.readyExtensionHost()).view(true);
      if (!owner.win.isDestroyed()) await owner.tabs.create(view.storeUrl);
    });

    ipcMain.handle(IPC.TABS_LIST, perWindow((s) => s.tabs.list()));
    ipcMain.handle(IPC.TABS_CREATE, perWindow((s, url) => s.tabs.create(typeof url === "string" && url ? url : HOME_URL)));
    ipcMain.handle(IPC.TABS_OPEN_WORKSPACE, perWindow((s) => s.tabs.create(HOME_URL, { useNewTabOverride: false })));
    ipcMain.handle(IPC.TABS_ACTIVATE, perWindow((s, id) => s.tabs.activate(String(id))));
    ipcMain.handle(IPC.TABS_OPEN_TASK_GROUP, perWindow((s, conversationId) => {
      if (typeof conversationId !== "string" || !conversationId) throw new Error("openTaskGroupPage expects the conversation's session file");
      return s.tabs.openTaskGroupPage(conversationId);
    }));
    ipcMain.handle(IPC.TABS_CLOSE, perWindow((s, id) => s.tabs.close(String(id))));
    ipcMain.handle(IPC.TABS_NAVIGATE, perWindow((s, input, disposition) => this.navigateFromOmnibox(s, String(input), disposition)));
    ipcMain.handle(IPC.TABS_DRAG_END, perWindow((s, id, x, y) => this.dropTab(s, id, x, y)));
    ipcMain.handle(IPC.SHELL_PASTE_AND_GO, perWindow((s) => this.pasteAndGo(s)));
    ipcMain.handle(IPC.TABS_BACK, perWindow((s) => s.tabs.back()));
    ipcMain.handle(IPC.TABS_FORWARD, perWindow((s) => s.tabs.forward()));
    ipcMain.handle(IPC.TABS_RELOAD, perWindow((s) => s.tabs.reload()));
    ipcMain.handle(IPC.TABS_ALLOW_INSECURE_HOST, (event, url) => {
      // Only the shell window whose active tab currently shows this exact bypassable certificate
      // error may grant the host (ADR 0036): no trusting arbitrary hosts off a bare URL.
      const shellRecord = [...this.shells.values()].find((s) => s.win.webContents.id === event.sender.id);
      const error = shellRecord?.tabs.activeNavigationError();
      const pageUrl = String(url);
      let https = false;
      try { https = new URL(pageUrl).protocol === "https:"; } catch { /* rejected below */ }
      if (error?.certificate !== true || error.url !== pageUrl || !https) return;
      this.allowInsecureHost(pageUrl);
    });
    ipcMain.handle(IPC.TABS_REOPEN_CLOSED, perWindow((s) => s.tabs.reopenClosedTab()));
    ipcMain.handle(IPC.TABS_DUPLICATE, perWindow((s, id) => s.tabs.duplicate(String(id))));
    ipcMain.handle(IPC.TABS_MOVE, perWindow((s, id, toIndex) => s.tabs.moveTab(String(id), Number(toIndex))));
    ipcMain.handle(IPC.TABS_TOGGLE_PIN, perWindow((s, id) => s.tabs.togglePin(String(id))));
    ipcMain.handle(IPC.TABS_TOGGLE_MUTE_SITE, perWindow((s, id) => s.tabs.toggleMuteSite(String(id))));
    ipcMain.handle(IPC.TABS_CLOSE_OTHERS, perWindow((s, id) => s.tabs.closeOthers(String(id))));
    ipcMain.handle(IPC.TABS_CLOSE_BELOW, perWindow((s, id) => s.tabs.closeTabsBelow(String(id))));
    ipcMain.handle(IPC.TABS_ZOOM_IN, perWindow((s) => s.tabs.zoomIn()));
    ipcMain.handle(IPC.TABS_ZOOM_OUT, perWindow((s) => s.tabs.zoomOut()));
    ipcMain.handle(IPC.TABS_ZOOM_RESET, perWindow((s) => s.tabs.zoomReset()));
    ipcMain.handle(IPC.OMNIBOX_SUGGEST, (_e, query: string) => this.omniboxSuggest(String(query)));
    ipcMain.handle(IPC.OMNIBOX_SEARCH_SUGGEST, (_e, query: string) => this.omniboxSearchSuggest(String(query)));
    ipcMain.handle(IPC.OMNIBOX_REMOVE_HISTORY, (_e, id: number) => this.history.remove(Number(id)));
    ipcMain.handle(IPC.SHELL_NEW_TAB_SEARCH_SUGGEST, perWindow((s, tabId, draft) => {
      if (typeof draft !== "string" || draft.length > 256 || typeof tabId !== "string" || tabId !== s.tabs.activeTabId()) return [];
      if (s.tabs.urlForTab(tabId) !== HOME_URL) return [];
      return fetchSuggestions(draft, "bing", 2);
    }));
    ipcMain.handle(IPC.SHELL_POPUP_OMNIBOX_MENU, perWindow((s) => this.popupOmniboxMenu(s)));
    ipcMain.handle(IPC.SHELL_POPUP_RELOAD_MENU, perWindow((s) => this.popupReloadMenu(s)));
    ipcMain.handle(IPC.SHELL_TOGGLE_SITE_INFO, perWindow((s, tabId, url, x, y) => this.toggleSiteInfo(s, tabId, url, x, y)));
    ipcMain.handle(IPC.SHELL_DISMISS_SITE_INFO, perWindow((s) => s.siteInfo?.close()));
    ipcMain.handle(IPC.SHELL_SET_OMNIBOX_POPUP, perWindow((s, state) => this.setOmniboxPopup(s, state)));
    // A press in the suggestions view moves native keyboard focus to it; the shell keeps editing, so
    // focus goes straight back and the shell is told the blur was only that. The same holds when the
    // view of a background tab the address bar just opened takes the native focus as it attaches:
    // only that recorded bounce answers "background" — any other blur (a click in the page, a
    // switch to another window) belongs to the user and keeps its usual meaning.
    ipcMain.handle(IPC.SHELL_RESOLVE_OMNIBOX_BLUR, perWindow((s): "popup" | "background" | "other" => {
      if (!s.omniboxPopup?.state || !s.omniboxPopup.view.webContents.isFocused()) {
        const bounced = s.backgroundOpen?.bounced === true;
        s.backgroundOpen = undefined;
        return bounced ? "background" : "other";
      }
      if (!s.win.isDestroyed()) s.win.webContents.focus();
      return "popup";
    }));
    ipcMain.on(IPC.UI_LANGUAGE, (event) => { event.returnValue = uiLanguage(); });
    ipcMain.on(IPC.OMNIBOX_POPUP_HOVER, (event, version, index) => this.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_HOVER, version, index));
    ipcMain.on(IPC.OMNIBOX_POPUP_CHOOSE, (event, version, index, disposition) => this.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_CHOOSE, version, index, disposition));
    ipcMain.on(IPC.OMNIBOX_POPUP_REMOVE, (event, version, index) => this.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_REMOVE, version, index));
    ipcMain.on(IPC.OMNIBOX_POPUP_SWITCH, (event, version, index) => this.relayOmniboxPopupIntent(event, IPC.SHELL_OMNIBOX_POPUP_SWITCH, version, index));
    ipcMain.handle(IPC.TABS_FIND, perWindow((s, text, forward) => s.tabs.find(String(text), Boolean(forward))));
    ipcMain.handle(IPC.TABS_FIND_STOP, perWindow((s) => s.tabs.stopFind()));
    ipcMain.handle(IPC.BROWSER_HISTORY_LIST, () => this.history.list());
    ipcMain.handle(IPC.BROWSER_HISTORY_REMOVE, (_e, id: number) => this.history.remove(Number(id)));
    ipcMain.handle(IPC.BROWSER_HISTORY_CLEAR, () => this.history.clear());
    ipcMain.handle(IPC.BROWSER_HISTORY_OPEN_TAB, perWindow((s) => s.tabs.openInternalPage("history")));
    ipcMain.handle(IPC.BROWSER_HISTORY_RELOAD, perWindow((s, tabId) => s.win.webContents.send(IPC.BROWSER_HISTORY_RELOAD, tabId)));
    ipcMain.handle(IPC.BOOKMARKS_LIST, () => this.bookmarks.list());
    ipcMain.handle(IPC.BOOKMARKS_ADD, (_e, title: string, url: string, favicon: string | null) =>
      // A tab's icon address only means something while its bytes are cached, so a bookmark keeps
      // the bytes instead of the address (favicons.ts).
      this.bookmarks.add(String(title), String(url), favicon ? favicons.selfContained(String(favicon)) : null),
    );
    ipcMain.handle(IPC.BOOKMARKS_REMOVE, (_e, id: number) => this.bookmarks.remove(Number(id)));
    // The bookmarks bar sits above the page views, so its menus are native menus the main process opens.
    ipcMain.handle(IPC.BOOKMARKS_POPUP_FOLDER, perWindow((s, id: unknown, x: unknown, y: unknown, onlyIds: unknown) => {
        const at = finitePoint(x, y);
        const ids = Array.isArray(onlyIds) && onlyIds.every((value) => typeof value === "number") ? onlyIds : null;
        if (!at || (id !== null && typeof id !== "number")) return;
        this.popupBookmarkFolder(s, typeof id === "number" ? id : null, at[0], at[1], ids);
    }));
    ipcMain.handle(IPC.BOOKMARKS_POPUP_ITEM_MENU, perWindow((s, id: unknown, x: unknown, y: unknown) => {
        const at = finitePoint(x, y);
        if (typeof id !== "number" || !at) return;
        this.popupBookmarkItemMenu(s, id, at[0], at[1]);
    }));
    // Temporary windows never import: their settings page shares the shell bundle but has no profile to fill.
    const importWindow = (event: Electron.IpcMainInvokeEvent): Shell => {
      const owner = pluginWindow(event);
      if (owner.temporary) throw new Error("临时窗口不能导入 Chrome 数据");
      return owner;
    };
    ipcMain.handle(IPC.CHROME_IMPORT_SCAN, (event) => {
      importWindow(event);
      return this.chromeImport.scan();
    });
    ipcMain.handle(IPC.CHROME_IMPORT_PREVIEW, async (event, profileId: unknown) => {
      importWindow(event);
      if (typeof profileId !== "string") throw new Error("无效的 Chrome 配置文件");
      return this.chromeImport.preview(profileId);
    });
    ipcMain.handle(IPC.CHROME_IMPORT_RUN, async (event, profileId: unknown, options: unknown) => {
      const owner = importWindow(event);
      if (typeof profileId !== "string") throw new Error("无效的 Chrome 配置文件");
      const raw = (options ?? {}) as Record<string, unknown>;
      const parsed: ChromeImportOptions = { bookmarks: raw.bookmarks === true, history: raw.history === true, cookies: raw.cookies === true, extensions: raw.extensions === true };
      if (!parsed.bookmarks && !parsed.history && !parsed.cookies && !parsed.extensions) throw new Error("请选择至少一项要导入的内容");
      if (owner.win.isDestroyed()) throw new Error("窗口已关闭");
      return this.chromeImport.run(owner.win, profileId, parsed);
    });
    ipcMain.handle(IPC.CHROME_IMPORT_DISMISS_PROMPT, (event) => {
      importWindow(event);
      this.chromeImport.dismissPrompt();
    });
    ipcMain.handle(IPC.DOWNLOADS_OPEN_TAB, perWindow((s) => s.tabs.openInternalPage("downloads")));
    ipcMain.handle(IPC.DOWNLOADS_OPEN_FOLDER, perWindow(async () => {
      const folder = app.getPath("downloads");
      mkdirSync(folder, { recursive: true });
      if (await shell.openPath(folder)) throw new Error("Could not open downloads folder");
    }));
    ipcMain.handle(IPC.DOWNLOADS_CLEAR_FINISHED, perWindow(() => this.downloads.clearFinished()));
    ipcMain.handle(IPC.DOWNLOADS_LIST, () => this.downloads.list());
    ipcMain.handle(IPC.DOWNLOADS_ACTION, perWindow((_s, id, action) => this.downloadAction(Number(id), String(action))));
    ipcMain.handle(IPC.PERMISSION_RESPOND, (_e, id: number, decision: PermissionDecision) => {
      const pending = this.pendingPermissions.get(Number(id));
      if (!pending || (decision !== "allow-once" && decision !== "allow-always" && decision !== "deny")) return;
      this.pendingPermissions.delete(Number(id));
      if (decision !== "allow-once") for (const key of decisionKeys(pending.kinds, pending.permission)) this.permissionDecisions.set(`${pending.origin}|${key}`, decision);
      pending.callback(decision !== "deny");
      this.notifyTaskHostEvent(pending.webContentsId, { kind: "permission", state: "resolved", origin: pending.origin, detail: decision });
      // The bubble goes with its answer; the shell's chip then confirms the decision, as Chrome's does, and
      // the page gets the keyboard back.
      const shellRecord = this.closePermissionBubble(pending.win, false);
      const page = shellRecord?.tabs.tab(pending.tabId)?.view.webContents;
      if (page && !page.isDestroyed() && shellRecord?.tabs.activeTabId() === pending.tabId) page.focus();
      if (!pending.win.isDestroyed()) pending.win.webContents.send(IPC.PERMISSION_BUBBLE_CLOSED, { id: Number(id), decision });
    });
    ipcMain.handle(IPC.PERMISSION_DISMISS, (_e, input: unknown) => {
      // The shell names the request and why it ended without an answer; a superseded request is not an expired one.
      const { id, reason } = (input ?? {}) as { id?: unknown; reason?: unknown };
      if (typeof id === "number" && Number.isInteger(id) && (reason === "ignored" || reason === "superseded")) this.dropPermission(id, reason);
    });
    ipcMain.handle(IPC.PERMISSION_BUBBLE_OPEN, perWindow(async (s, input: unknown) => {
      const open = parsePermissionBubbleOpen(input);
      const pending = open ? this.pendingPermissions.get(open.id) : undefined;
      if (!open || !pending || s.win.isDestroyed()) return false;
      // The bubble draws what the main process holds about the request, not what the shell sends.
      s.permissionPrompt ??= new PermissionPromptView({
        contentView: s.win.contentView,
        onClose: (id) => {
          if (s.win.isDestroyed()) return;
          // A bubble the user closed hands the keyboard back to the shell, whose chip stays reachable.
          s.win.webContents.send(IPC.PERMISSION_BUBBLE_CLOSED, { id });
          s.win.webContents.focus();
        },
      });
      await s.permissionPrompt.show({ id: open.id, host: pending.host, kinds: pending.kinds, permission: pending.permission }, open.x, open.y);
      return true;
    }));
    ipcMain.on(IPC.PERMISSION_BUBBLE_CLOSE, perWindow((s) => s.permissionPrompt?.close(false)));
    ipcMain.on(IPC.PERMISSION_BUBBLE_MOVE, perWindow((s, x: unknown, y: unknown) => {
      if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) s.permissionPrompt?.move(x, y);
    }));
    ipcMain.handle(IPC.AUTH_RESPOND, (event, id: unknown, credentials: unknown) => {
      // Only the window showing the form may answer it, with a username and a password or nothing.
      const valid = credentials === null || (Array.isArray(credentials) && credentials.length === 2 && credentials.every((entry) => typeof entry === "string"));
      const pending = typeof id === "number" ? this.pendingAuth.get(id) : undefined;
      if (!pending || !valid || pending.win.webContents.id !== event.sender.id) return;
      this.pendingAuth.delete(id as number);
      pending.answer(credentials as string[] | null);
      this.notifyTaskHostEvent(pending.webContentsId, { kind: "http-auth", state: "resolved", detail: credentials === null ? "cancelled" : "submitted" });
    });
    ipcMain.handle(IPC.SHELL_PICK_REFERENCE_PATHS, perWindow(async (s, kind) => {
      if (kind !== "file" && kind !== "folder") throw new Error("无效的本地引用类型");
      const result = await dialog.showOpenDialog(s.win, {
        properties: kind === "file" ? ["openFile", "multiSelections"] : ["openDirectory"],
      });
      return result.canceled ? [] : result.filePaths;
    }));
    // The replay export (PRD §10 第 78 项): the renderer renders the conversation, the shell decides
    // where it lands. Name and document are validated before the dialog, so a bad export never asks.
    ipcMain.handle(IPC.SHELL_SAVE_REPLAY, perWindow(async (s, rawName, rawHtml) => {
      const replay = replayHtml(rawHtml);
      if (!replay.ok) throw new Error(replay.reason === "too-large"
        ? t("回放文件超过 64 MB，无法保存。", "The replay is over 64 MB and cannot be saved.")
        : t("回放文件不是有效的文本，无法保存。", "The replay is not valid text and cannot be saved."));
      const name = replayFileName(rawName, t("回放", "replay"));
      const { canceled, filePath } = await dialog.showSaveDialog(s.win, {
        title: t("导出回放", "Export replay"),
        defaultPath: join(this.settings.workspaceDir, name),
        filters: [{ name: "HTML", extensions: ["html"] }],
      });
      if (canceled || !filePath) return { saved: false };
      writeFileSync(filePath, replay.html, { mode: 0o644 });
      shell.showItemInFolder(filePath);
      return { saved: true, path: filePath };
    }));
    ipcMain.handle(IPC.SHELL_CAPTURE_AREA, (event, tabId: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame) return { kind: "unavailable" };
      return this.captureArea(this.shellFor(event.sender.id), tabId);
    });
    ipcMain.handle(IPC.SHELL_PICK_PAGE_ELEMENT, (event, tabId: unknown, requestId: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame || typeof tabId !== "string" || !isElementPickId(requestId)) return { kind: "unavailable" };
      const owner = this.shellFor(event.sender.id);
      if (!owner.panelVisible || !owner.win.isFocused() || this.areaCapture.isOpen || !owner.elementPicker) return { kind: "unavailable" };
      owner.browserMenu?.close();
      owner.statusBubble?.hide();
      owner.tooltip?.hide();
      owner.translate?.dismissSelection();
      return owner.elementPicker.open(tabId, requestId);
    });
    ipcMain.on(IPC.SHELL_CANCEL_PAGE_ELEMENT_PICK, (event, requestId: unknown, restoreFocus: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame || !isElementPickId(requestId)) return;
      this.shells.get(event.sender.id)?.elementPicker?.cancel(requestId, restoreFocus === true);
    });
    ipcMain.handle(IPC.SHELL_TOOLTIP_SHOW, perWindow((s, input) => {
      const state = parseShellTooltipState(input);
      if (!state) console.error("shell tooltip: invalid state from the shell renderer");
      return state ? (s.tooltip?.show(state) ?? false) : false;
    }));
    ipcMain.on(IPC.SHELL_TOOLTIP_HIDE, perWindow((s) => { s.tooltip?.hide(); }));
    ipcMain.handle(IPC.SHELL_SET_TAB_TITLE, perWindow((s, tabId, title) => {
      if (typeof tabId === "string" && (typeof title === "string" || title === null)) s.tabs.setSessionTitle(tabId, title);
    }));

    ipcMain.handle(IPC.SHELL_POPUP_TAB_MENU, perWindow((s, id, items) => this.popupTabMenu(s, String(id), items)));
    ipcMain.handle(IPC.SHELL_POPUP_PRODUCT_MENU, perWindow((s, request) => this.popupProductMenu(s, request)));
    ipcMain.handle(IPC.SHELL_POPUP_BROWSER_MENU, perWindow((s, right, bottom, focusLast, canFindInPage, pointerOpen) => this.popupBrowserMenu(s, right, bottom, focusLast, canFindInPage, pointerOpen)));
    ipcMain.handle(IPC.SHELL_DISMISS_BROWSER_MENU, perWindow((s, restore) => s.browserMenu?.close(restore === true ? "restore-focus" : null)));
    ipcMain.handle(IPC.SHELL_GET_LAYOUT, perWindow((s) => this.layoutState(s)));
    ipcMain.handle(IPC.SHELL_SET_RAIL_COLLAPSED, perWindow((s, collapsed) => {
      s.railCollapsed = Boolean(collapsed);
      s.tabs.layout();
      s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(s));
    }));
    ipcMain.handle(IPC.SHELL_SET_PANEL_WIDTH, perWindow((s, width) => {
      if (typeof width !== "number" || !Number.isFinite(width)) return;
      // A drag during a show/hide transition wins: drop the transition so it cannot fight the drag.
      if (s.panelAnim) {
        clearInterval(s.panelAnim.timer);
        s.panelAnim = null;
      }
      const clamped = clampPanelWidth(width, this.panelMaxWidth(s));
      if (clamped === this.settings.panelWidth) {
        s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(s));
        return;
      }
      this.settings.panelWidth = clamped;
      if (this.panelWidthSaveTimer) clearTimeout(this.panelWidthSaveTimer);
      // The timer saves whatever this.settings holds when it fires, so a queued settings write
      // that snapshots the object in between still carries this width. The save itself joins the
      // settings queue, so it runs after the writes already submitted instead of beside them, and
      // a failed save is logged like the other fire-and-forget settings writes instead of escaping
      // the timer callback as an uncaught exception.
      this.panelWidthSaveTimer = setTimeout(() => {
        void this.settingsUpdates.run(async () => this.settingsStore.save(this.settings))
          .catch((error) => console.warn("[settings] failed to save the panel width:", error));
      }, 300);
      // The preference is shared, but each window clamps it to its own bounds.
      for (const shell of this.shells.values()) {
        shell.tabs.layout();
        shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
      }
    }));
    ipcMain.handle(IPC.SHELL_TOGGLE_PANEL, perWindow((s, animate) => this.togglePanel(s, animate !== false)));
    ipcMain.handle(IPC.SHELL_SET_HISTORY_COLUMN_WIDTH, perWindow((_s, width) => {
      this.settings.historyColumnWidth = clampHistoryColumnWidth(width);
      if (this.historyColumnWidthSaveTimer) clearTimeout(this.historyColumnWidthSaveTimer);
      // Debounced and queued like the panel width above.
      this.historyColumnWidthSaveTimer = setTimeout(() => {
        void this.settingsUpdates.run(async () => this.settingsStore.save(this.settings))
          .catch((error) => console.warn("[settings] failed to save the history column width:", error));
      }, 300);
    }));
    ipcMain.handle(IPC.SHELL_WINDOW_CONTROL, perWindow((s, action) => {
      const value = String(action);
      if (value === "close") s.win.close();
      else if (value === "minimize") s.win.minimize();
      else if (value === "toggleFullScreen") s.win.setFullScreen(!s.win.isFullScreen());
      else throw new Error(`unknown window control: ${value}`);
    }));

    ipcMain.handle(IPC.AGENT_STATE, perWindow((s) => s.agent.currentState()));
    ipcMain.handle(IPC.AGENT_MODE, perWindow((s) => s.agent.currentMode()));
    ipcMain.handle(IPC.AGENT_SET_MODE, perWindow((s, mode) => {
      if (mode !== "chat" && mode !== "local") throw new Error("无效的模式");
      s.agent.setMode(mode);
    }));
    ipcMain.handle(IPC.AGENT_RESET, perWindow((s) => s.agent.reset()));
    ipcMain.handle(IPC.AGENT_BACKENDS, perWindow((s) => s.agent.listBackends()));
    ipcMain.handle(IPC.AGENT_BACKEND_MODELS, perWindow((s, backendId) => {
      if (typeof backendId !== "string" || !backendId) throw new Error("无效的 Agent 后端");
      return s.agent.listBackendModels(backendId);
    }));
    ipcMain.handle(IPC.AGENT_PROMPT, async (event, text, options) => {
      const { agent, elementPicker, temporary } = this.shellFor(event.sender.id);
      elementPicker?.cancel();
      if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options))) throw new Error("无效的任务选项");
      const raw = (options ?? {}) as Record<string, unknown>;
      if (raw.sourceDetached !== undefined && typeof raw.sourceDetached !== "boolean") throw new Error("无效的页面引用状态");
      const sourceDetached = raw.sourceDetached === true;
      const source = sourceDetached ? null : agent.captureSourceTab();
      if (raw.projectId !== undefined && raw.projectId !== null && typeof raw.projectId !== "string") throw new Error("无效的项目 ID");
      const conversation = typeof raw.conversation === "string" && raw.conversation ? resolve(raw.conversation) : undefined;
      if (raw.companionId !== undefined && typeof raw.companionId !== "string") throw new Error("无效的手机会话 ID");
      const companionId = typeof raw.companionId === "string" && raw.companionId ? raw.companionId : undefined;
      if (temporary && (companionId || (conversation && this.tasks.companionForSession(conversation)))) {
        throw new Error(t("请在普通窗口继续手机会话。", "Continue mobile chats in a regular window."));
      }
      const project = typeof raw.projectId === "string" ? await this.resolvePromptProject(raw.projectId, conversation) : null;
      const images = parsePromptImages(raw.images);
      const markup = parsePromptMarkup(raw.markup);
      const references = parsePromptReferences(raw.references);
      const htmlContent = parsePromptHtmlContent(raw.htmlContent);
      // The conversation's sticky mode (F5); validated like every other field at the boundary.
      const promptMode: AgentMode | undefined = raw.mode === "chat" || raw.mode === "local" ? raw.mode : undefined;
      // External Agent backend (ADR 0040): ids only; the agent process owns the CLI and its account.
      let backend: { id: string; model?: string; effort?: string } | undefined;
      const rawBackend = raw.backend as { id?: unknown; model?: unknown; effort?: unknown } | undefined;
      if (rawBackend !== undefined && rawBackend !== null) {
        if (typeof rawBackend !== "object" || Array.isArray(rawBackend)) throw new Error("无效的 Agent 后端");
        const id = typeof rawBackend.id === "string" && rawBackend.id ? rawBackend.id : undefined;
        if (!id) throw new Error("无效的 Agent 后端");
        const model = typeof rawBackend.model === "string" && rawBackend.model ? rawBackend.model : undefined;
        const effort = typeof rawBackend.effort === "string" && rawBackend.effort ? rawBackend.effort : undefined;
        backend = { id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
      }
      // Only provider/model ids cross the IPC boundary; the full provider settings and the key are
      // resolved here, from the trusted settings store, never from the renderer.
      let modelOverride: { provider: ModelProviderSettings; apiKey: string } | undefined;
      const selection = raw.model as { providerId?: unknown; modelId?: unknown } | undefined;
      if (selection !== undefined && selection !== null) {
        const providerId = typeof selection.providerId === "string" ? selection.providerId : undefined;
        const modelId = typeof selection.modelId === "string" ? selection.modelId : undefined;
        if (!providerId || !modelId) throw new Error("无效的模型选择");
        const candidate: AppSettings = { ...this.settings, selectedModel: { providerId, modelId } };
        const provider = resolveAgentProvider(candidate);
        const apiKey = (await this.settingsStore.loadApiKey(provider.id)) ?? "";
        modelOverride = { provider, apiKey };
      }
      if (typeof text !== "string") throw new Error("任务内容须为文本");
      const typed = text;
      if (!typed.trim() && !images.length && !references.length) throw new Error("请输入任务或粘贴一张图片");
      const promptText = !typed.trim() && images.length ? images.map(({ name }) => `@${name}`).join("") : typed;
      const promptOptions = {
        ...(conversation ? { conversation } : {}),
        ...(companionId ? { companionId } : {}),
        ...(raw.continued === true ? { continued: true } : {}),
        project,
        ...(images.length ? { images, ...(markup ? { markup } : {}) } : {}),
        ...(references.length ? { references } : {}),
        ...(raw.matchReferenceUrls === true ? { matchReferenceUrls: true } : {}),
        ...(htmlContent ? { htmlContent } : {}),
        ...(modelOverride ? { modelOverride } : {}),
        ...(backend ? { backend } : {}),
        // The conversation's sticky mode (F5), validated above.
        ...(promptMode ? { mode: promptMode } : {}),
        // Goal mode (ADR 0029) is a local-mode feature; in chat mode the flag is dropped here.
        ...(raw.goal === true && promptMode === "local" ? { goal: true } : {}),
        // Renderer id of a queued follow-up; opaque and only echoed back on its events.
        ...(typeof raw.queueId === "string" && raw.queueId ? { queueId: raw.queueId } : {}),
        ...(typeof raw.afterTaskId === "string" && raw.afterTaskId ? { afterTaskId: raw.afterTaskId } : {}),
      };
      return agent.prompt(promptText, { ...promptOptions, source, sourceDetached });
    });
    ipcMain.handle(IPC.AGENT_DEQUEUE, perWindow((s, conversation, queueId) => s.agent.dequeue(String(conversation), String(queueId))));
    ipcMain.handle(IPC.AGENT_STEER, perWindow((s, conversation, queueId) => s.agent.steerQueued(String(conversation), String(queueId))));
    ipcMain.handle(IPC.AGENT_CANCEL, perWindow((s, taskId) => s.agent.cancel(String(taskId))));
    ipcMain.handle(IPC.AGENT_REVEAL, perWindow(async (s, requested) => {
      const roots = [this.settings.workspaceDir, ...this.projects.directories()];
      const allowed = await allowedRevealPath(String(requested), roots);
      if (!allowed) throw new Error("refusing to reveal a path outside the deliverables or project directories");
      shell.showItemInFolder(allowed);
    }));
    // The preview reads one image behind the same roots as reveal, and answers with a reason
    // instead of throwing, so the panel can say why a file has no preview.
    ipcMain.handle(IPC.AGENT_PREVIEW_FILE, perWindow((_s, requested) => {
      const roots = [this.settings.workspaceDir, ...this.projects.directories()];
      return previewLocalImage(requested, roots);
    }));

    // The handler result crosses IPC, so only plain data may be returned (never the shell record).
    ipcMain.handle(IPC.SHELL_NEW_TEMP_WINDOW, async () => {
      await this.openWindow({ partition: this.temporaryPartition() });
    });

    ipcMain.handle(IPC.HISTORY_LIST, (event) => {
      const { temporary } = this.shellFor(event.sender.id);
      const items = this.tasks.listConversations();
      return temporary ? items.filter(({ companion }) => !companion) : items;
    });
    ipcMain.handle(IPC.HISTORY_GET, (event, id: string) => {
      const detail = this.tasks.readConversation(id);
      if (!detail) return null;
      const owner = this.shellFor(event.sender.id);
      if (owner.temporary) return detail.companion ? null : detail;
      const running = owner.agent.runningTaskIds();
      const runningTaskId = detail.turns.findLast((task) => running.has(task.id) && (detail.companion || this.tasks.isRemoteCompanionTask(task.id)))?.id;
      return runningTaskId ? { ...detail, runningTaskId } : detail;
    });
    ipcMain.handle(IPC.HISTORY_SET_STARRED, (_e, id: unknown, starred: unknown) => {
      this.tasks.setStarred(String(id), starred === true);
    });
    ipcMain.handle(IPC.HISTORY_RENAME, (_e, id: unknown, title: unknown) => {
      if (typeof title !== "string") throw new Error("会话名称须为文本。");
      const conversationId = String(id);
      const renamed = this.tasks.renameConversation(conversationId, title);
      this.companion.refreshReaders(conversationId);
      return renamed;
    });
    ipcMain.handle(IPC.HISTORY_DELETE, perWindow((s, id) => this.deleteConversation(String(id))));
    ipcMain.handle(IPC.HISTORY_FORK, perWindow((s, sessionFile, boundary) => {
      if (typeof sessionFile !== "string") throw new Error("无效的会话文件。");
      if (boundary === undefined) return this.forkConversation(s.agent, sessionFile);
      const { taskId, before } = (boundary ?? {}) as Record<string, unknown>;
      if (typeof taskId !== "string" || !taskId || (before !== undefined && typeof before !== "boolean")) throw new Error("无效的分叉位置。");
      return this.forkConversation(s.agent, sessionFile, { taskId, before });
    }));

    ipcMain.handle(IPC.SETTINGS_OPEN, perWindow((s) => s.tabs.openInternalPage("settings")));
    ipcMain.handle(IPC.SETTINGS_GET, () => this.settingsView());
    ipcMain.handle(IPC.SETTINGS_SAVE, perWindow((s, next, expect) => this.settingsUpdates.run(async () => {
      const previousMode = this.settings.defaultMode;
      this.settings = this.settingsStore.update(this.settings, next, expect, { ...(s.pickedWorkspaceDir !== undefined ? { pickedWorkspaceDir: s.pickedWorkspaceDir } : {}) });
      s.pickedWorkspaceDir = undefined;
      this.rebuildMenu();
      // A changed default mode applies to every window's new conversations now (the settings page's
      // defaults are for new tasks); a save that leaves it alone keeps each window's composer choice.
      if (this.settings.defaultMode !== previousMode) for (const shell of this.shells.values()) shell.agent.setMode(this.settings.defaultMode);
      // The settings page can change the tab layout, which moves every window's page area.
      for (const shell of this.shells.values()) {
        shell.elementPicker?.update();
        shell.tabs.layout();
        shell.translate?.preferencesChanged();
        shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
      }
      // The external CLI switch (ADR 0028) starts/stops the control plane immediately.
      await this.syncExternalAgentCli();
      this.publishSettingsChange();
      await this.refreshAgentSettings();
    })));
    ipcMain.handle(IPC.SETTINGS_SET_THEME, (_e, theme: unknown) => {
      if (!isThemePreference(theme)) throw new Error("Invalid theme preference");
      return this.settingsUpdates.run(async () => {
        if (theme === this.settings.theme) return;
        const next = { ...this.settings, theme };
        this.settingsStore.save(next);
        this.settings = next;
        nativeTheme.themeSource = theme;
        for (const { win } of this.shells.values()) win.webContents.send(IPC.SETTINGS_THEME_CHANGED, theme);
      });
    });
    ipcMain.handle(IPC.SETTINGS_SET_KEY, (_e, providerId: unknown, key: unknown) => this.settingsUpdates.run(async () => {
      if (typeof providerId !== "string" || !providerId || providerId.length > 64) throw new Error("无效的供应商 ID");
      if (typeof key !== "string" || !key) throw new Error("无效的 API Key");
      const result = await this.settingsStore.saveApiKey(providerId, key.trim());
      this.publishSettingsChange();
      await this.refreshAgentSettings();
      return result;
    }));
    ipcMain.handle(IPC.SETTINGS_CLEAR_KEY, (_e, providerId: unknown) => this.settingsUpdates.run(async () => {
      if (typeof providerId !== "string" || !providerId || providerId.length > 64) throw new Error("无效的供应商 ID");
      await this.settingsStore.clearApiKey(providerId);
      this.publishSettingsChange();
      await this.refreshAgentSettings();
    }));
    ipcMain.handle(IPC.SETTINGS_MODEL_CATALOG, perWindow(async (s) => ({ providers: await s.agent.modelCatalog() })));
    ipcMain.handle(IPC.SETTINGS_DISCOVER_MODELS, perWindow(async (s, request: unknown) =>
      s.agent.discoverModels(await resolveDiscoverRequest(request, {
        customProviders: this.settings.customProviders,
        loadApiKey: (providerId) => this.settingsStore.loadApiKey(providerId),
      }))));
    ipcMain.handle(IPC.SETTINGS_CLEAR_DATA, async () => {
      await session.fromPartition(MAIN_PARTITION).clearStorageData();
      await session.fromPartition(MAIN_PARTITION).clearCache();
    });
    ipcMain.handle(IPC.SETTINGS_PICK_DIR, perWindow(async (s) => {
      s.pickedWorkspaceDir = undefined;
      const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
      if (result.canceled || !result.filePaths[0]) return null;
      s.pickedWorkspaceDir = result.filePaths[0];
      return s.pickedWorkspaceDir;
    }));
    ipcMain.handle(IPC.PROJECTS_LIST, () => this.projectsView());
    ipcMain.handle(IPC.PROJECTS_SELECT, async (_event, id: unknown) => {
      if (id !== null && typeof id !== "string") throw new Error("无效的项目 ID");
      await this.projects.select(id);
      return this.publishProjects();
    });
    ipcMain.handle(IPC.PROJECTS_PICK, perWindow(async (s) => {
      if (this.projectPickerActive) throw new Error("正在等待选择项目文件夹，请先完成或取消当前选择。");
      this.projectPickerActive = true;
      try {
        s.pickedProjectPath = undefined;
        const result = await dialog.showOpenDialog(s.win, { properties: ["openDirectory", "createDirectory"] });
        if (result.canceled || !result.filePaths[0]) return null;
        s.pickedProjectPath = await canonicalProjectDirectory(result.filePaths[0]);
        return s.pickedProjectPath;
      } finally {
        this.projectPickerActive = false;
      }
    }));
    ipcMain.handle(IPC.PROJECTS_CREATE, perWindow(async (s, path: unknown) => {
      // Only the folder the native picker handed to this window may be registered; a renderer
      // message naming any other directory is refused rather than trusted as a project cwd.
      if (typeof path !== "string" || !path || path !== s.pickedProjectPath) throw new Error("请先通过目录选择器选择项目文件夹。");
      await this.projects.open(path);
      // Consumed only once the folder is registered, so a failed attempt (folder removed between
      // pick and confirmation) can be retried from the trust dialog without picking again.
      s.pickedProjectPath = undefined;
      return this.publishProjects();
    }));
    ipcMain.handle(IPC.PROJECTS_PIN, async (_event, id: unknown, pinned: unknown) => {
      if (typeof id !== "string" || !id) throw new Error("无效的项目 ID");
      await this.projects.setPinned(id, pinned === true);
      return this.publishProjects();
    });
    ipcMain.handle(IPC.PROJECTS_REMOVE, async (_event, id: unknown) => {
      if (typeof id !== "string" || !id) throw new Error("无效的项目 ID");
      await this.projects.remove(id);
      return this.publishProjects();
    });
    ipcMain.handle(IPC.PROJECTS_OPEN_MANAGER, perWindow((s, reuse: unknown) => s.tabs.openInternalPage("projects", { reuse: reuse === true })));
  }

  private publishSettingsChange(): void {
    for (const { win } of this.shells.values()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.SETTINGS_CHANGED);
    }
  }

  private updateTranslationPreferences(update: (current: TranslationPreferences) => unknown) {
    return this.settingsUpdates.run(async () => {
      const current = this.settings.translation;
      const translation = readTranslationPreferences(update(current), current);
      const settings = { ...this.settings, translation };
      this.settingsStore.save(settings);
      this.settings = settings;
      for (const owner of this.shells.values()) {
        if (owner.win.isDestroyed()) continue;
        owner.translate?.preferencesChanged();
        owner.win.webContents.send(IPC.TRANSLATION_PREFERENCES_CHANGED, translation);
      }
      return translation;
    });
  }

  /** The pages of one folder (or of the bar) as a native menu below `x`/`y`, with nested folders as submenus. */
  private popupBookmarkFolder(shell: Shell, folderId: number | null, x: number, y: number, onlyIds: readonly number[] | null): void {
    const children = this.bookmarks.list().filter((entry) => entry.parentId === folderId && (!onlyIds || onlyIds.includes(entry.id)));
    if (!children.length || shell.win.isDestroyed()) return;
    Menu.buildFromTemplate(children.map((entry) => this.bookmarkMenuItem(shell, entry))).popup({ window: shell.win, x: Math.round(x), y: Math.round(y) });
  }

  private bookmarkMenuItem(shell: Shell, entry: BookmarkEntry): Electron.MenuItemConstructorOptions {
    if (entry.kind === "bookmark") {
      // A menu item opens in the current tab, like clicking the page on the bar.
      return { label: entry.title || entry.url, click: () => void shell.tabs.navigate(entry.url) };
    }
    const children = this.bookmarks.list().filter((child) => child.parentId === entry.id);
    return {
      label: entry.title || t("文件夹", "Folder"),
      submenu: children.length ? children.map((child) => this.bookmarkMenuItem(shell, child)) : [{ label: t("空文件夹", "Empty folder"), enabled: false }],
    };
  }

  /** Right-click menu of one entry on the bar: open it, or delete it (a folder together with its contents). */
  private popupBookmarkItemMenu(shell: Shell, id: number, x: number, y: number): void {
    const entry = this.bookmarks.list().find((candidate) => candidate.id === id);
    if (!entry || shell.win.isDestroyed()) return;
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (entry.kind === "bookmark") {
      template.push(
        { label: t("打开", "Open"), click: () => void shell.tabs.navigate(entry.url) },
        { label: t("在新标签页中打开", "Open in New Tab"), click: () => void shell.tabs.create(entry.url) },
      );
    } else {
      template.push({ label: t("打开文件夹中的书签", "Open bookmarks in folder"), submenu: this.bookmarks.list().filter((child) => child.parentId === entry.id).map((child) => this.bookmarkMenuItem(shell, child)) });
    }
    template.push({ type: "separator" }, {
      label: entry.kind === "folder" ? t("删除文件夹", "Delete folder") : t("删除书签", "Delete bookmark"),
      click: () => void this.removeBookmark(shell, entry),
    });
    Menu.buildFromTemplate(template).popup({ window: shell.win, x: Math.round(x), y: Math.round(y) });
  }

  /** A folder with pages asks first, because deleting it discards every page below it. */
  private async removeBookmark(shell: Shell, entry: BookmarkEntry): Promise<void> {
    const pages = this.bookmarks.countPages(entry.id);
    if (entry.kind === "folder" && pages > 0) {
      if (shell.win.isDestroyed()) return;
      const { response } = await dialog.showMessageBox(shell.win, {
        type: "warning",
        buttons: [t("取消", "Cancel"), t("删除", "Delete")],
        defaultId: 0,
        cancelId: 0,
        message: t(`删除文件夹“${entry.title}”？`, `Delete folder “${entry.title}”?`),
        detail: t(`其中的 ${pages} 个书签会一并删除。此操作无法撤销。`, `Its ${pages} bookmarks will be deleted too. This cannot be undone.`),
      });
      if (response !== 1) return;
    }
    this.bookmarks.remove(entry.id);
  }

    /** Rebuilds the application menu (C11). Re-run when settings that the menu reflects change. */
    rebuildMenu(): void {
      const focused = this.focusedShell();
      const pluginItems = focused && !focused.temporary ? this.plugins.menus("application").map((item) => ({
        label: item.label,
        click: () => {
          const window = this.focusedShell();
          if (!window || window.temporary) return;
          const tab = item.needsTab ? window.tabs.list().find((tab) => tab.active) : undefined;
          if (item.needsTab && !tab) return;
          this.clickPlugin(window, item, tab ? { tabId: tab.id } : undefined);
        },
      })) : [];
      Menu.setApplicationMenu(
        buildAppMenu({
          warnBeforeQuit: this.settings.warnBeforeQuit,
          pluginItems,
          onWarnBeforeQuitToggle: (value) => {
            void this.settingsUpdates.run(async () => {
              const next = { ...this.settings, warnBeforeQuit: value };
              this.settingsStore.save(next);
              this.settings = next;
              this.rebuildMenu();
            }).catch((error) => console.warn("[settings] failed to save the quit guard preference:", error));
          },
          // Cmd-T opens next to the active tab; the strip's "+" button still appends, as in Chrome.
          onNewTab: () => this.forEachShell((s) => this.newTabNextToActive(s)),
          onReopenTab: () => this.forEachShell((s) => void s.tabs.reopenClosedTab()),
          onNewWindow: () => void this.openWindow({ partition: MAIN_PARTITION }),
          onNewTempWindow: () => void this.openWindow({ partition: this.temporaryPartition() }),
          onToggleRail: () => this.forEachShell((s) => this.setRailCollapsed(s, !s.railCollapsed)),
          verticalTabs: this.settings.tabLayout === "vertical",
          onToggleVerticalTabs: () => {
            void this.settingsUpdates.run(async () => {
              const next: AppSettings = { ...this.settings, tabLayout: this.settings.tabLayout === "vertical" ? "horizontal" : "vertical" };
              this.settingsStore.save(next);
              this.settings = next;
              this.rebuildMenu();
              for (const shell of this.shells.values()) {
                shell.tabs.layout();
                shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
              }
            }).catch((error) => console.warn("[settings] failed to save the tab layout switch:", error));
          },
          onCloseTab: () => this.forEachShell((s) => s.tabs.closeActive()),
          onCloseWindow: () => this.forEachShell((s) => s.win.close()),
          onZoomIn: () => this.forEachShell((s) => s.tabs.zoomIn()),
          onZoomOut: () => this.forEachShell((s) => s.tabs.zoomOut()),
          onZoomReset: () => this.forEachShell((s) => s.tabs.zoomReset()),
          onReload: () => this.forEachShell((s) => s.tabs.reload()),
          onHardReload: () => this.forEachShell((s) => s.tabs.hardReload()),
          onStop: () => this.forEachShell((s) => s.tabs.stopLoading()),
          onNextTab: () => this.forEachShell((s) => s.tabs.selectNeighbour(1)),
          onPreviousTab: () => this.forEachShell((s) => s.tabs.selectNeighbour(-1)),
          onDevTools: () => this.forEachShell((s) => s.tabs.activeDevTools()),
          onBack: () => this.forEachShell((s) => s.tabs.back()),
          onForward: () => this.forEachShell((s) => s.tabs.forward()),
          onFocusAddressBar: () => this.forEachShell((s) => {
            if (s.siteInfo) s.siteInfo.close("address");
            else s.win.webContents.send(IPC.SHELL_FOCUS_ADDRESS_BAR);
          }),
          showFullUrls: this.settings.alwaysShowFullUrls,
          onToggleShowFullUrls: () => {
            void this.settingsUpdates.run(async () => {
              const next = { ...this.settings, alwaysShowFullUrls: !this.settings.alwaysShowFullUrls };
              this.settingsStore.save(next);
              this.settings = next;
              this.rebuildMenu();
              for (const shell of this.shells.values()) shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
            }).catch((error) => console.warn("[settings] failed to save the full URL switch:", error));
          },
          showBookmarksBar: this.settings.showBookmarksBar,
          onToggleBookmarksBar: () => this.toggleBookmarksBar(),
          onTogglePanel: () => this.forEachShell((s) => this.togglePanel(s)),
          onCaptureArea: () => this.requestAreaCapture(),
          onFind: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_OPEN_FIND)),
          onFindNext: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_FIND_NEXT)),
          onFindPrevious: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_FIND_PREVIOUS)),
          onPrint: () => this.forEachShell((s) => s.tabs.print()),
          onOpenSettings: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_OPEN_SETTINGS)),
          onOpenHistory: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_OPEN_HISTORY)),
          onOpenDownloads: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_OPEN_DOWNLOADS)),
          onToggleBookmark: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_TOGGLE_BOOKMARK)),
        }),
      );
    }

    private setRailCollapsed(shell: Shell, collapsed: boolean): void {
      shell.railCollapsed = collapsed;
      shell.tabs.layout();
      shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
    }

    private focusedShell(): Shell | undefined {
      return [...this.shells.values()].find((s) => s.win.isFocused()) ?? [...this.shells.values()][0];
    }

    private forEachShell(fn: (shell: Shell) => void): void {
      const focused = this.focusedShell();
      if (focused) {
        if (focused.browserMenu) {
          focused.browserMenu.close();
          // Native shortcuts choose their own focus target after the menu releases the window.
          if (focused.win.isFocused()) focused.win.webContents.focus();
        }
        fn(focused);
      }
    }
  }

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Permissions Chrome grants without a prompt (full screen, clipboard writes, media keys, file-system and
 * persistent storage, wake locks, speaker selection); the shell grants them the same way. */
const SILENT_PERMISSIONS = new Set([
  "fullscreen", "automatic-fullscreen", "clipboard-sanitized-write", "mediaKeySystem", "fileSystem", "persistent-storage",
  "screen-wake-lock", "system-wake-lock", "speaker-selection", "top-level-storage-access",
]);

/** The media types a permission request names; only media requests carry them. */
function requestedMediaTypes(details: Electron.PermissionRequest): readonly string[] {
  const mediaTypes = (details as Electron.MediaAccessPermissionRequest).mediaTypes;
  return Array.isArray(mediaTypes) ? mediaTypes : [];
}

/** The last path segment of a file URL, decoded where it is valid percent-encoding (a name such as `100%.html`
 * is not, and stays as it is). */
function fileNameOf(url: string): string {
  const name = new URL(url).pathname.split("/").pop() || "file";
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The keys a decision is stored under: one per kind, except that the generic kind keeps Chromium's own
 * permission name so allowing one little-known permission never allows another. */
function decisionKeys(kinds: readonly PermissionKind[], permission: string): string[] {
  return kinds.map((kind) => (kind === "other" ? permission : kind));
}

/** Maps a Chromium permission request onto the kinds the prompt names (E4). A media request names the camera,
 * the microphone or both, as Chrome's prompt lists them; anything else is one kind. */
function permissionKindsOf(permission: string, mediaTypes: readonly string[]): PermissionKind[] {
  if (permission === "media") {
    const kinds: PermissionKind[] = [];
    if (mediaTypes.includes("video") || mediaTypes.includes("unsized")) kinds.push("camera");
    if (mediaTypes.includes("audio")) kinds.push("microphone");
    // Without a type list the request is described as both, so the prompt never understates what the page gets.
    return kinds.length ? kinds : ["camera", "microphone"];
  }
  if (permission === "geolocation" || permission === "geolocation-approximate") return ["geolocation"];
  if (permission === "notifications") return ["notifications"];
  if (permission === "clipboard-read") return ["clipboard-read"];
  if (permission === "midi" || permission === "midiSysex") return ["midi"];
  return ["other"];
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/** The shell's request to draw the permission bubble for request `id` below its chip at content coordinates
 * (`x`, `y`), or null when the message is not that. */
function parsePermissionBubbleOpen(value: unknown): { id: number; x: number; y: number } | null {
  if (!value || typeof value !== "object") return null;
  const { id, x, y } = value as { id?: unknown; x?: unknown; y?: unknown };
  if (typeof id !== "number" || !Number.isInteger(id) || typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { id, x, y };
}

function parseProductMenu(value: unknown): ProductMenuRequest {
  if (!value || typeof value !== "object") throw new Error("Invalid product menu");
  const { x, y, items } = value as { x?: unknown; y?: unknown; items?: unknown };
  if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
    throw new Error("Invalid product menu position");
  }
  return {
    x: Math.max(-10_000, Math.min(10_000, Math.round(x))),
    y: Math.max(-10_000, Math.min(10_000, Math.round(y))),
    items: parseProductMenuItems(items),
  };
}

/**
 * Writes one Chrome cookie into the main session. A host_key with a leading dot is sent to
 * subdomains too and needs Electron's `domain`; without the dot the cookie stays host-only, which
 * Electron only keeps when `domain` is left out.
 */
async function setImportedCookie(cookie: ChromeCookieSeed): Promise<void> {
  const host = cookie.domain.replace(/^\./, "");
  const details: Electron.CookiesSetDetails = {
    url: `${cookie.secure ? "https" : "http"}://${host}${cookie.path || "/"}`,
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || "/",
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    ...(cookie.expiresAt !== null ? { expirationDate: cookie.expiresAt } : {}),
    ...(cookie.domain.startsWith(".") ? { domain: host } : {}),
  };
  await session.fromPartition(MAIN_PARTITION).cookies.set(details);
}

/** A finite pair of window coordinates from an IPC call, or null. */
function finitePoint(x: unknown, y: unknown): [number, number] | null {
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}

function parseProductMenuItems(input: unknown): ProductMenuItem[] {
  const parseItems = (entries: unknown, depth: number): ProductMenuItem[] => {
    if (!Array.isArray(entries) || entries.length > 64 || depth > 4) throw new Error("Invalid product menu items");
    return entries.map((raw): ProductMenuItem => {
      if (!raw || typeof raw !== "object") throw new Error("Invalid product menu item");
      const item = raw as Record<string, unknown>;
      if (item.type === "separator") return { type: "separator" };
      if (typeof item.id !== "string" || !item.id || item.id.length > 100 ||
        typeof item.label !== "string" || !item.label.trim() || item.label.length > 200 ||
        (item.enabled !== undefined && typeof item.enabled !== "boolean") ||
        (item.checked !== undefined && typeof item.checked !== "boolean") ||
        (item.kind !== undefined && item.kind !== "checkbox" && item.kind !== "radio")) {
        throw new Error("Invalid product menu item");
      }
      return {
        id: item.id,
        label: item.label,
        enabled: item.enabled as boolean | undefined,
        checked: item.checked as boolean | undefined,
        kind: item.kind as "checkbox" | "radio" | undefined,
        submenu: item.submenu === undefined ? undefined : parseItems(item.submenu, depth + 1),
      };
    });
  };
  return parseItems(input, 0);
}

async function main(): Promise<void> {
  // Two instances on one profile would fight over the partition's databases (logins, storage).
  if (!app.requestSingleInstanceLock()) {
    // The installed app and a dev run share one profile, so this is easy to hit and otherwise looks
    // like the run hanging right after "starting electron app...". Say why the process is leaving.
    console.warn(`[main] another ${APP_NAME} instance already uses ${app.getPath("userData")}; quit it first. This start exits.`);
    app.quit();
    return;
  }
  // Another application (an IM client, the OS "open with") hands URLs over in two ways: `open-url` on
  // macOS, which fires before `ready` on a cold launch, and `second-instance` when a second process was
  // started with the URL as an argument (Windows and Linux start the browser this way too). Both
  // listeners must exist before the first await or the cold-launch URL is lost. The browser is not up
  // yet, so URLs queue until ShellApp has started.
  const queuedExternalUrls: string[] = [];
  let openExternalUrl: (url: string) => void = (url) => { queuedExternalUrls.push(url); };
  let activationQueued = false;
  let activate = () => { activationQueued = true; };
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (isWebUrl(url)) openExternalUrl(url);
  });
  app.on("second-instance", (_event, argv) => {
    const urls = webUrls(argv);
    if (urls.length === 0) activate();
    else for (const url of urls) openExternalUrl(url);
  });
  for (const url of webUrls(process.argv)) openExternalUrl(url);
  // Windows groups taskbar buttons and routes notifications by AppUserModelID; match the installer's appId.
  if (IS_WINDOWS) app.setAppUserModelId("com.pibrowser.desktop");
  loadDevEnv(app);
  // With a pinned port the embedder has already appended the remote-debugging switches before
  // "ready"; appending again here would race browser startup (see pinnedDebugPort above).
  const debuggingPort = pinnedDebugPort ?? (await freeLoopbackPort());
  if (pinnedDebugPort === null) {
    app.commandLine.appendSwitch("remote-debugging-port", String(debuggingPort));
    app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  } else if (!app.commandLine.hasSwitch("remote-debugging-port")) {
    // PI_BROWSER_DEBUG_PORT set without the embedder appending the switch means the port is never
    // listened on and every CDP client fails; fail loud at startup instead of after the fact.
    throw new Error(
      "PI_BROWSER_DEBUG_PORT is set, but remote-debugging-port was not appended before this module loaded; " +
        "the embedder must append the switch itself during synchronous entry evaluation (see pinnedDebugPort).",
    );
  }
  // Verification scripts (verify:bench) find the port here instead of parsing logs. The pid lets
  // readers tell a stale file (the app exited) from the current launch; the file is rewritten on
  // every start, so no cleanup on exit is needed.
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(join(app.getPath("userData"), "debug-port"), JSON.stringify({ port: debuggingPort, pid: process.pid }));
  await app.whenReady();
  // A dev run shows the Electron binary's own icon; only the packaged .app reads build/icon.icns.
  if (!app.isPackaged && IS_MAC) {
    const icon = resolve(app.getAppPath(), "build/icon.iconset/icon_512x512@2x.png");
    // Standalone Electron verification imports the built shell from verify/, not the app root.
    if (existsSync(icon)) app.dock?.setIcon(icon);
  }
  if (!existsSync(join(app.getPath("userData"), "settings.json")) && !process.env.DEEPSEEK_API_KEY) {
    console.error("[main] no API key yet; set one on the settings page");
  }
  const shellApp = new ShellApp(debuggingPort, app.getPath("userData"));
  await shellApp.start();
  openExternalUrl = (url) => { void shellApp.openExternalUrl(url).catch((error) => console.error(error)); };
  activate = () => { void shellApp.activate().catch((error) => console.error(error)); };
  for (const url of queuedExternalUrls.splice(0)) openExternalUrl(url);
  app.on("window-all-closed", () => app.quit());
  if (IS_MAC) app.on("activate", activate);
  if (activationQueued) activate();
}

/** http(s) URLs among command-line arguments; a launch hands them over positionally, mixed with flags. */
function webUrls(argv: string[]): string[] {
  return argv.filter(isWebUrl);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
