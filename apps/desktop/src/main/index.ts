// Shell main process. Each window owns its tabs and one agent process; settings and task history are
// global. Remote debugging is turned on for loopback only so the agent processes can drive tabs over CDP.

import { BrowserWindow, Menu, MenuItem, WebContentsView, app, clipboard, dialog, globalShortcut, nativeTheme, powerMonitor, safeStorage, session, shell, type WebContents } from "electron";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMode, AgentSettings } from "@pibrowser/agent-core";
import type { ProductMenuItem } from "@pibrowser/plugin-sdk";
import {
  IPC,
  LAYOUT,
  clampPanelWidth,
  INTERNAL_PAGES,
  internalPageForUrl,
  maxPanelWidth,
  type AgentState,
  type AgentPanelTransfer,
  type SequencedAgentEvent,
  type AppSettingsView,
  type AreaCaptureResult,
  type BookmarkEntry,
  type BrowserMenuState,
  type ConversationDetail,
  type HistoryForkBoundary,
  type InternalPage,
  type LayoutState,
  type OmniboxPopupRow,
  type OmniboxPopupState,
  type OmniboxSuggestion,
  type PermissionDecision,
  type PermissionKind,
  type ProjectRef,
  type ProjectsView,
  type ShellTooltipState,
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
import { isTaskPageUrl } from "./task-page-url";
import { engineSearchUrl, resolveInput } from "./address";
import { IMAGE_SEARCH_URL, isWebUrl, pageMenuItems, type PageMenuTarget, type PageTranslateItem } from "./page-menu";
import { BookmarkStore } from "./bookmarks";
import { ChromeExtensionHost } from "./chrome-extensions";
import { chromeUserDataDir, sweepHistoryCopies } from "./chrome-import";
import { ChromeImportService } from "./chrome-import-service";
import type { ChromeCookieSeed } from "./chrome-import";
import { readChromeCookieKey } from "./chrome-keychain";
import { DownloadManager } from "./downloads";
import { HistoryStore } from "./history-store";
import { safeFileName } from "./file-name";
import { safeStorageKeyEncryption } from "./keychain";
import { SettingsStore, loadDevEnv, resolveAgentProvider, type AppSettings } from "./settings";
import { SerializedQueue } from "./serialized-queue";
import { isManagedSessionFilePath } from "./session-file";
import { decisionKeys } from "./permission-decision";
import { HOME_URL, TabManager, type PageContextMenu, type TabManagerOptions } from "./tabs";
import { attachFaviconProtocol } from "./favicons";
import { StatusBubble } from "./status-bubble";
import { ShellTooltip } from "./shell-tooltip";
import { TranslateBubble } from "./translate-bubble";
import { TranslateManager } from "./translate";
import { readTranslationPreferences, type TranslationPreferences } from "../shared/translation";
import { TaskStore } from "./task-store";
import { ScheduledTasks } from "./scheduled-tasks";
import { buildAppMenu } from "./menu";
import { NetworkLog } from "./network-log";
import { ConsoleLog } from "./console-log";
import { loadOverlayView } from "./overlay-view";
import { createFloatingPanel, floatingPanelBounds, parseAgentPanelTransfer, type FloatingPanelRecord } from "./floating-panel";
import { ENGINE_SEARCH_NAMES, fetchSuggestions } from "./search";
import { ZoomStore } from "./zoom-store";
import { PluginHost } from "./plugin-host";
import { ProjectStore } from "./project-store";
import { uiLanguage, t } from "./ui-text";
import type { PluginAction, PluginResult, PluginToolbarItem, PluginView } from "../shared/plugins";
import type { ScheduleDraft } from "../shared/scheduled-tasks";
import { MAIN_PARTITION, type BrowserMenuResult, type BrowserMenuView, type Shell } from "./shell";
import { finitePoint, parseProductMenu, parseProductMenuItems } from "./shell-input";
import { registerAgentIpc } from "./ipc/agent";
import { registerBrowserDataIpc } from "./ipc/browser-data";
import { registerChromeExtensionsIpc } from "./ipc/chrome-extensions";
import { registerChromeImportIpc } from "./ipc/chrome-import";
import { registerCompanionIpc } from "./ipc/companion";
import { registerConversationsIpc } from "./ipc/conversations";
import { registerDownloadsIpc } from "./ipc/downloads";
import { registerOmniboxIpc } from "./ipc/omnibox";
import { registerPermissionsIpc } from "./ipc/permissions";
import { registerPluginsIpc } from "./ipc/plugins";
import { registerProjectsIpc } from "./ipc/projects";
import { registerScheduledTasksIpc } from "./ipc/scheduled-tasks";
import { registerSettingsIpc } from "./ipc/settings";
import { registerShellIpc } from "./ipc/shell";
import { registerTabsIpc } from "./ipc/tabs";
import { registerTranslationIpc } from "./ipc/translation";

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
/** Sidebar show/hide transition: one eased width sweep, re-laid out at roughly display rate. */
const PANEL_TOGGLE_MS = 220;
const PANEL_TOGGLE_FRAME_MS = 16;
const AGENT_EVENT_TRANSFER_LIMIT = 2_000;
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

export class ShellApp {
  readonly shells = new Map<number, Shell>();
  /** Floating renderer webContents id -> its owning shell and native window. The primary `shells`
   * map stays unique so window-wide commands never run twice for a floating alias. */
  readonly floatingPanels = new Map<number, { owner: Shell; record: FloatingPanelRecord }>();
  private readonly floatingPanelOpens = new Map<Shell, Promise<void>>();
  private readonly agentEventFeeds = new Map<Shell, { cursor: number; recent: SequencedAgentEvent[] }>();
  readonly translationCache = new Map<string, string>();
  readonly areaCapture = new AreaCapture();
  private lastFocusedShell?: Shell;
  private readonly closingAgents = new Set<AgentProcess>();
  readonly settingsStore: SettingsStore;
  readonly tasks: TaskStore;
  readonly companion: CompanionService;
  readonly scheduledTasks: ScheduledTasks;
  readonly history: HistoryStore;
  readonly bookmarks: BookmarkStore;
  readonly chromeImport: ChromeImportService;
  readonly downloads = new DownloadManager();
  private readonly zoom: ZoomStore;
  readonly plugins: PluginHost;
  readonly projects: ProjectStore;
  private chromeExtensions: ChromeExtensionHost | null = null;
  private chromeExtensionsReady: Promise<void> | null = null;
  settings!: AppSettings;
  readonly settingsUpdates = new SerializedQueue();
  /** Prevents the quit dialog from re-triggering once the user already confirmed. */
  private quitConfirmed = false;
  private quitPromptOpen = false;
  /** Sessions that already have download/permission handlers attached. */
  private readonly attachedSessions = new WeakSet<Electron.Session>();
  /** "allow-always"/"deny" decisions per origin+permission kind (session lifetime; Chrome persists theirs). */
  readonly permissionDecisions = new Map<string, PermissionDecision>();
  /** Native project picker is shared by all windows; only one may wait for a folder at a time. */
  projectPickerActive = false;
  private nextPermissionId = 1;
  /** Debounces panel-width persistence: a drag sends a width every frame. */
  panelWidthSaveTimer: NodeJS.Timeout | null = null;
  historyColumnWidthSaveTimer: NodeJS.Timeout | null = null;
  readonly pendingPermissions = new Map<number, { webContentsId: number; tabId: string; win: BrowserWindow; origin: string; host: string; kinds: PermissionKind[]; permission: string; callback: (granted: boolean) => void }>();
  readonly pendingAuth = new Map<number, { webContentsId: number; win: BrowserWindow; answer: (credentials: string[] | null) => void }>();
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
        for (const shell of this.shells.values()) if (!shell.temporary) this.publishToShell(shell, IPC.COMPANION_CHANGED, view);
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
        for (const shell of this.shells.values()) if (!shell.temporary) this.publishToShell(shell, IPC.SCHEDULED_TASKS_CHANGED);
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

  runScheduledTask(owner: Shell, task: ScheduleDraft): Promise<string> {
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
      for (const shell of this.shells.values()) this.publishToShell(shell, IPC.DOWNLOADS_CHANGED, this.downloads.list());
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
  async syncExternalAgentCli(): Promise<void> {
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
      return new Response(`<!doctype html><meta charset=utf-8><title>${t(INTERNAL_PAGES[page].title, INTERNAL_PAGES[page].titleEn)}</title>`, {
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
  notifyTaskHostEvent(webContentsId: number, event: { kind: "http-auth" | "permission" | "external-protocol"; state: "pending" | "resolved" | "blocked"; origin?: string; detail?: string }): void {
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
  allowInsecureHost(url: string): void {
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
  dropPermission(id: number, reason: "ignored" | "superseded" | "navigated" | "page closed"): void {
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
  closePermissionBubble(win: BrowserWindow, notify: boolean, onlyForId?: number): Shell | undefined {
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
  togglePanel(shell: Shell, animate = true, fromFloating = false): void {
    const floating = [...this.floatingPanels].find(([, candidate]) => candidate.owner === shell);
    if (!fromFloating && floating) {
      floating[1].record.win.close();
      return;
    }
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

  async captureArea(owner: Shell, tabId: unknown, fromFloating = false): Promise<AreaCaptureResult> {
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
    if (!isNewTab && !owner.panelVisible && !fromFloating) this.togglePanel(owner, false);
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

  panelMaxWidth(shell: Shell): number {
    return maxPanelWidth(shell.win.getContentBounds().width, this.railWidth(shell));
  }

  layoutState(shell: Shell): LayoutState {
    const panelMaxWidth = this.panelMaxWidth(shell);
    return {
      temporary: shell.temporary,
      tabLayout: this.settings.tabLayout,
      railCollapsed: shell.railCollapsed,
      showFullUrls: this.settings.alwaysShowFullUrls,
      showBookmarksBar: this.settings.showBookmarksBar,
      panelVisible: shell.panelVisible,
      panelFloating: [...this.floatingPanels.values()].some(({ owner }) => owner === shell),
      panelWidth: clampPanelWidth(this.settings.panelWidth, panelMaxWidth),
      panelSidebarWidth: this.panelSidebarWidth(shell),
      panelMaxWidth,
      fullScreen: shell.fullScreen,
      windowControlsOverlay: IS_WINDOWS,
      historyColumnWidth: this.settings.historyColumnWidth,
    };
  }

  /** Opens the independent native panel and hides the docked surface without touching the agent
   * process. The floating renderer asks for its transfer once it mounts. */
  openFloatingPanel(owner: Shell, input: unknown): Promise<void> {
    const previous = this.floatingPanelOpens.get(owner) ?? Promise.resolve();
    const next = previous.catch((error: unknown) => {
      // A failed earlier open must not block the next queued open for the same shell.
      void error;
    }).then(() => this.openFloatingPanelNow(owner, input));
    this.floatingPanelOpens.set(owner, next);
    const settled = () => {
      if (this.floatingPanelOpens.get(owner) === next) this.floatingPanelOpens.delete(owner);
    };
    void next.then(settled, settled);
    return next;
  }

  private async openFloatingPanelNow(owner: Shell, input: unknown): Promise<void> {
    const transfer = parseAgentPanelTransfer(input);
    if (!transfer) throw new Error(t("无法切换到浮窗模式", "The panel could not be floated"));
    const existing = [...this.floatingPanels.values()].find((candidate) => candidate.owner === owner);
    if (existing?.record.settling && !existing.record.win.isDestroyed()) {
      // A fast attach→detach can ask for the next float while the previous native close is still
      // in flight. Do not focus that dying window; continue after its close has completed.
      await new Promise<void>((resolve) => existing.record.win.once("closed", resolve));
    }
    if (existing && !existing.record.settling && !existing.record.win.isDestroyed()) {
      existing.record.win.focus();
      return;
    }
    const reopenOnFailure = owner.panelVisible;
    if (owner.panelVisible) this.togglePanel(owner, false);
    const record = createFloatingPanel({
      transfer,
      bounds: floatingPanelBounds(transfer.anchor, owner.floatingBounds),
      onBounds: (bounds) => { owner.floatingBounds = bounds; },
      onClosed: () => {
        this.floatingPanels.delete(record.id);
        if (!owner.win.isDestroyed() && !owner.win.webContents.isDestroyed()) owner.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(owner));
      },
    });
    const id = record.win.webContents.id;
    this.floatingPanels.set(id, { owner, record });
    owner.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(owner));
    record.win.on("focus", () => {
      this.lastFocusedShell = owner;
      this.rebuildMenu();
    });
    if (!await record.ready) {
      this.floatingPanels.delete(id);
      if (reopenOnFailure && !owner.panelVisible && !owner.win.isDestroyed()) this.togglePanel(owner, false);
      throw new Error(t("无法切换到浮窗模式", "The panel could not be floated"));
    }
  }

  floatingPanelTransfer(senderId: number): AgentPanelTransfer | null {
    const found = this.floatingPanels.get(senderId);
    return found ? this.withAgentEventsAfterCursor(found.owner, found.record.transfer) : null;
  }

  private withAgentEventsAfterCursor(owner: Shell, transfer: AgentPanelTransfer): AgentPanelTransfer {
    const feed = this.agentEventFeeds.get(owner);
    const cursor = transfer.eventCursor;
    if (!feed || cursor === undefined) return transfer;
    const eventsAfterCursor = feed.recent.filter(({ sequence }) => sequence > cursor);
    return { ...transfer, eventsAfterCursor };
  }

  /** Attach returns the same conversation to its source tab; close leaves the docked panel closed. */
  settleFloatingPanel(senderId: number, input: unknown, attach: boolean): void {
    const found = this.floatingPanels.get(senderId);
    if (!found || found.record.settling) return;
    const { owner, record } = found;
    record.settling = true;
    const transfer = parseAgentPanelTransfer(input) ?? record.transfer;
    if (!owner.win.isDestroyed() && !owner.win.webContents.isDestroyed()) owner.win.webContents.send(IPC.SHELL_FLOATING_PANEL_TRANSFER, this.withAgentEventsAfterCursor(owner, transfer), attach);
    if (attach) {
      if (transfer.sourceTabId && owner.tabs.list().some(({ id }) => id === transfer.sourceTabId)) owner.tabs.activate(transfer.sourceTabId);
      if (!owner.panelVisible) {
        this.togglePanel(owner, true, true);
      } else {
        owner.tabs.layout();
        owner.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(owner));
      }
      owner.win.focus();
    }
    if (!record.win.isDestroyed()) record.win.close();
  }

  private publishToShell(owner: Shell, channel: string, ...args: unknown[]): void {
    if (!owner.win.isDestroyed() && !owner.win.webContents.isDestroyed()) owner.win.webContents.send(channel, ...args);
    for (const floating of this.floatingPanels.values()) {
      if (floating.owner !== owner || floating.record.win.isDestroyed() || floating.record.win.webContents.isDestroyed()) continue;
      floating.record.win.webContents.send(channel, ...args);
    }
  }

  showTooltipFor(senderId: number, state: ShellTooltipState): boolean {
    const floating = this.floatingPanels.get(senderId);
    if (floating) return floating.record.tooltip.show(state);
    return this.shellFor(senderId).tooltip?.show(state) ?? false;
  }

  hideTooltipFor(senderId: number): void {
    const floating = this.floatingPanels.get(senderId);
    if (floating) floating.record.tooltip.hide();
    else this.shellFor(senderId).tooltip?.hide();
  }

  /**
   * Height of the bookmarks bar band (matrix H5); page views start below it when shown. The bar is
   * only drawn with a bookmark in it (as the renderer decides too); a reserved empty band would show
   * the window background above the page.
   */
  private bookmarksBand(): number {
    return this.settings.showBookmarksBar && this.bookmarks.list().length > 0 ? 32 : 0;
  }

  async openWindow(options: { partition: string; initialUrls?: string[]; bounds?: { x: number; y: number } }): Promise<Shell> {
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
    const agentEventFeed = { cursor: 0, recent: [] as SequencedAgentEvent[] };
    this.agentEventFeeds.set(shellRecord, agentEventFeed);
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
    const sendToShell = (channel: string, ...args: unknown[]) => {
      // Agent events can arrive after closing the last tab has destroyed the window.
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args);
      for (const floating of this.floatingPanels.values()) {
        if (floating.owner !== shellRecord || floating.record.win.isDestroyed() || floating.record.win.webContents.isDestroyed()) continue;
        floating.record.win.webContents.send(channel, ...args);
      }
    };
    shellRecord.statusBubble = new StatusBubble({
      win,
      contentView: win.contentView,
      preload: join(import.meta.dirname, "../preload/index.js"),
      contentBounds: () => this.contentBounds(shellRecord),
      // The query names the view; the harness finds it by this marker.
      load: (contents) => loadOverlayView(contents, { view: "status-bubble" }),
    });
    shellRecord.statusBubble.load();
    shellRecord.translateBubble = new TranslateBubble({
      win,
      contentView: win.contentView,
      preload: join(import.meta.dirname, "../preload/index.js"),
      contentBounds: () => this.contentBounds(shellRecord),
      load: (contents) => loadOverlayView(contents, { view: "translate-bubble" }),
      onAction: async (token, kind, value) => { await shellRecord.translate?.overlayAction(token, kind, value); },
    });
    shellRecord.tooltip = new ShellTooltip({
      contentView: win.contentView,
      preload: join(import.meta.dirname, "../preload/index.js"),
      load: (contents) => loadOverlayView(contents, { view: "shell-tooltip" }),
      concealed: () => {
        if (!win.webContents.isDestroyed()) win.webContents.send(IPC.SHELL_TOOLTIP_CONCEALED);
      },
    });
    shellRecord.tooltip.load();
    // The toolbar menu's view is built with the window, so the first press already finds it loaded.
    this.ensureBrowserMenuView(shellRecord);
    let previousActiveId: string | undefined;
    const tabs = new TabManager(this.tabOptionsFor(shellRecord, {
      win, partition: options.partition, temporary, networkLog, consoleLog, onBrowserKey, sendToShell, windowTitle, isClosing: () => closing,
    }));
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
    const windowId = win.webContents.id;
    const agent = this.createShellAgent(shellRecord, { win, tabs, networkLog, consoleLog, elementPicker, sendToShell, temporary, windowId, agentEventFeed });
    this.shells.set(windowId, shellRecord);
    if (!this.lastFocusedShell || win.isFocused()) this.lastFocusedShell = shellRecord;
    win.on("focus", () => {
      this.lastFocusedShell = shellRecord;
      this.rebuildMenu();
    });
    win.on("closed", () => {
      this.agentEventFeeds.delete(shellRecord);
      for (const [id, floating] of this.floatingPanels) {
        if (floating.owner !== shellRecord) continue;
        floating.record.win.destroy();
        this.floatingPanels.delete(id);
      }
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

  /** The page views' callbacks for one shell window: what a page view reports goes to the
   * shell's renderer, to the translation overlay or to the app's own stores. */
  /** The agent process and the translation overlay for one shell window: both drive the
   * shell's page views and report to the shell's renderer. */
  private createShellAgent(shellRecord: Shell, ctx: {
    win: BrowserWindow;
    tabs: TabManager;
    networkLog: NetworkLog;
    consoleLog: ConsoleLog;
    elementPicker: PageElementPicker;
    sendToShell: (channel: string, ...args: unknown[]) => void;
    agentEventFeed: { cursor: number; recent: SequencedAgentEvent[] };
    temporary: boolean;
    /** This window's webContents id: the agent claims its conversations by it. */
    windowId: number;
  }): AgentProcess {
    const { win, tabs, networkLog, consoleLog, elementPicker, sendToShell, temporary, windowId, agentEventFeed } = ctx;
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
        const sequenced = { sequence: ++agentEventFeed.cursor, taskId, event };
        agentEventFeed.recent.push(sequenced);
        if (agentEventFeed.recent.length > AGENT_EVENT_TRANSFER_LIMIT) agentEventFeed.recent.splice(0, agentEventFeed.recent.length - AGENT_EVENT_TRANSFER_LIMIT);
        sendToShell(IPC.AGENT_EVENT, taskId, event, sequenced.sequence);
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
    return agent;
  }

  private tabOptionsFor(shellRecord: Shell, ctx: {
    win: BrowserWindow;
    partition: string;
    temporary: boolean;
    networkLog: NetworkLog;
    consoleLog: ConsoleLog;
    onBrowserKey: (event: Electron.Event, input: Electron.Input) => boolean;
    sendToShell: (channel: string, ...args: unknown[]) => void;
    windowTitle: () => string;
    isClosing: () => boolean;
  }): TabManagerOptions {
    const { win, partition, temporary, networkLog, consoleLog, onBrowserKey, sendToShell, windowTitle, isClosing } = ctx;
    return {
      contentView: win.contentView,
      partition,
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
        if (title) return t(`任务：${title}`, `Task: ${title}`);
        // An external CLI task's group is keyed by its task name (ADR 0028, B-075); the name stays
        // resolvable past finish for the pages the task left behind in the group.
        return shellRecord.agent && shellRecord.agent.cliGroupedTask(conversation) ? t(`任务：${conversation}`, `Task: ${conversation}`) : undefined;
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
        if (!isClosing() && !win.isDestroyed()) win.close();
      },
      onExtensionTabCreated: (contents) => this.chromeExtensions?.addTab(contents, win),
      onExtensionTabActivated: (contents) => this.chromeExtensions?.selectTab(contents),
      newTabOverride: () => temporary ? null : this.chromeExtensions?.newTabOverride() ?? null,
      openExternal: (url, ask) => this.openExternal(url, ask),
      requestAuth: (webContentsId, server, realm, answer) => this.requestAuth(webContentsId, server, realm, answer),
      cancelAuth: (webContentsId) => this.cancelAuth(webContentsId),
      taskHostEvent: (webContentsId, event) => this.notifyTaskHostEvent(webContentsId, event),
      onTargetUrl: (url) => {
        if (!shellRecord.elementPicker?.activeFor(shellRecord.tabs.activeTabId() ?? "")) shellRecord.statusBubble?.setUrl(url);
      },
      onMainFrameNavigated: (tabId) => {
        if (tabId === shellRecord.tabs.activeTabId()) {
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
    };
  }

  /** Stack the toolbar menu over native pages without changing their bounds or visibility. */
  async popupBrowserMenu(owner: Shell, right: unknown, bottom: unknown, focusLast: unknown, canFindInPage: unknown, pointerOpen: unknown): Promise<BrowserMenuResult> {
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
    void loadOverlayView(contents, { view: "browser-menu" }).catch((error: unknown) => {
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

  temporaryPartition(): string {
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
  async toggleSiteInfo(owner: Shell, tabId: unknown, url: unknown, x: unknown, y: unknown): Promise<void> {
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
      await loadOverlayView(contents, query);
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
  async setOmniboxPopup(owner: Shell, input: unknown): Promise<void> {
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
        await loadOverlayView(contents, { view: "omnibox-popup" });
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
  dismissOmniboxPopup(owner: Shell, pressedActivePage = false): void {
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
  relayOmniboxPopupIntent(event: Electron.IpcMainEvent, channel: string, version: unknown, index: unknown, disposition?: unknown): void {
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

  shellFor(senderId: number): Shell {
    const found = this.shells.get(senderId) ?? this.floatingPanels.get(senderId)?.owner;
    if (!found) throw new Error("unknown window");
    return found;
  }

  pluginView(shell: Shell): PluginView {
    return this.plugins.view(!shell.temporary);
  }

  private publishPlugins(): void {
    this.rebuildMenu();
    for (const shell of this.shells.values()) {
      shell.browserMenu?.close("restore-focus");
      if (!shell.win.isDestroyed() && !shell.temporary) shell.win.webContents.send(IPC.PLUGINS_CHANGED, this.pluginView(shell));
    }
  }

  runPlugin(shell: Shell, action: unknown, target?: unknown): Promise<PluginResult> {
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

  async readyExtensionHost(): Promise<ChromeExtensionHost> {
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
  popupTabMenu(shell: Shell, id: string, contributed?: unknown): Promise<string | null> {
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
  async dropTab(shell: Shell, id: unknown, x: unknown, y: unknown): Promise<void> {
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
  async navigateFromOmnibox(shell: Shell, input: string, disposition: unknown): Promise<TabSummary | void> {
    const { url } = resolveInput(input, this.settings.searchEngine);
    if (disposition === "new-window") {
      const target = await this.openWindow({ partition: shell.partition, initialUrls: [url] });
      this.grantPageKeyboard(target, target.tabs.activeTabId() ?? "");
      return;
    }
    if (disposition === "new-tab" || disposition === "foreground-tab") {
      const created = await shell.tabs.create(url, {
        activate: disposition === "foreground-tab",
        atIndex: shell.tabs.indexOf(shell.tabs.activeTabId() ?? "") + 1,
        onRegistered: disposition === "new-tab" ? (tabId) => this.keepOmniboxFocusOnBackgroundOpen(shell, tabId) : undefined,
      });
      if (disposition !== "new-tab") shell.backgroundOpen = undefined;
      if (disposition === "foreground-tab") this.grantPageKeyboard(shell, created.id);
      return created;
    }
    shell.tabs.navigateUrl(url);
    this.grantPageKeyboard(shell, shell.tabs.activeTabId() ?? "");
  }

  /** Chromium hands the keyboard to a newly attached view even when its tab opens in the
   * background, and does so asynchronously around registration and commit. Answer the address
   * bar's blur resolution as a background open right away and hand the keyboard back whenever
   * that view takes it, until the tab is activated, the window loses focus or the open settles. */
  private keepOmniboxFocusOnBackgroundOpen(shell: Shell, tabId: string): void {
    if (shell.win.isDestroyed()) return;
    const contents = shell.tabs.tab(tabId)?.view.webContents;
    if (!contents || contents.isDestroyed()) return;
    shell.backgroundOpen = { tabId, bounced: true };
    let stopped = false;
    const restore = () => {
      if (stopped) return;
      if (shell.win.isDestroyed() || shell.win.webContents.isDestroyed() || shell.tabs.activeTabId() === tabId || !shell.win.isFocused()) {
        stop();
        return;
      }
      shell.win.webContents.focus();
    };
    const onFocus = () => {
      if (stopped || shell.tabs.activeTabId() === tabId) { stop(); return; }
      restore();
      // Windows applies the attaching view's native focus after this event returns, so the
      // synchronous call is overwritten; hand the keyboard back on the next timer turn too.
      if (process.platform === "win32") setTimeout(restore, 0);
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      contents.off("focus", onFocus);
      shell.win.off("blur", stop);
      clearTimeout(timer);
      if (shell.backgroundOpen?.tabId === tabId) shell.backgroundOpen = undefined;
    };
    const timer = setTimeout(stop, 2000);
    contents.on("focus", onFocus);
    shell.win.on("blur", stop);
    restore();
    if (process.platform === "win32") setTimeout(restore, 0);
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
  async pasteAndGo(shell: Shell): Promise<void> {
    const text = (await clipboard.readText()).trim();
    if (text) await this.navigateFromOmnibox(shell, text, undefined);
  }

  private async openWindowWithUrl(url: string): Promise<void> {
    const target = await this.openWindow({ partition: MAIN_PARTITION });
    void target.tabs.navigateUrl(url);
  }

  async downloadAction(id: number, action: string): Promise<void> {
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

  async settingsView(): Promise<AppSettingsView> {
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
  async refreshAgentSettings(): Promise<void> {
    const refreshed = await Promise.allSettled([...this.shells.values()].map((shell) => shell.agent.updateSettings()));
    for (const result of refreshed) {
      if (result.status === "rejected") console.error("[agent] could not refresh settings");
    }
  }

  /** Omnibox dropdown rows (D4): history matches, answered instantly without network. */
  omniboxSuggest(query: string): OmniboxSuggestion[] {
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
  async omniboxSearchSuggest(query: string): Promise<OmniboxSuggestion[]> {
    const text = query.trim();
    if (!text) return [];
    const engine = this.settings.searchEngine;
    const description = ` - ${t(`${ENGINE_SEARCH_NAMES[engine]} 搜索`, `${ENGINE_SEARCH_NAMES[engine]} Search`)}`;
    return (await fetchSuggestions(text, engine, 5, true)).map((suggestion, index) =>
      index === 0 ? { kind: "suggest", text: suggestion, detail: description } : { kind: "suggest", text: suggestion });
  }

  /** The omnibox right-click menu (D5): act on the clipboard, Chrome-style. */
  async popupOmniboxMenu(shell: Shell): Promise<void> {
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
  popupReloadMenu(shell: Shell): void {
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
  popupProductMenu(shell: Shell, value: unknown): Promise<string | null> {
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
  projectsView(): ProjectsView {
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

  publishProjects(): ProjectsView {
    const view = this.projectsView();
    for (const shell of this.shells.values()) this.publishToShell(shell, IPC.PROJECTS_CHANGED, view);
    return view;
  }

  async resolvePromptProject(projectId: string, conversationFile?: string): Promise<ProjectRef | null> {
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
  deleteConversation(id: string): { sessionFile: string | null } | null {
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
  async forkConversation(agent: AgentProcess, sessionFile: string, boundary?: HistoryForkBoundary): Promise<ConversationDetail | null> {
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
    // Every channel group is its own module under ./ipc and names the members it reaches; the shell
    // only wires them up, so a handler never grows a dependency the group did not declare.
    registerCompanionIpc(this);
    registerTranslationIpc(this);
    registerScheduledTasksIpc(this);
    registerPluginsIpc(this);
    registerChromeExtensionsIpc(this);
    registerTabsIpc(this);
    registerOmniboxIpc(this);
    registerBrowserDataIpc(this);
    registerChromeImportIpc(this);
    registerDownloadsIpc(this);
    registerPermissionsIpc(this);
    registerShellIpc(this);
    registerAgentIpc(this);
    registerConversationsIpc(this);
    registerSettingsIpc(this);
    registerProjectsIpc(this);
  }

  publishSettingsChange(): void {
    for (const shell of this.shells.values()) this.publishToShell(shell, IPC.SETTINGS_CHANGED);
  }

  updateTranslationPreferences(update: (current: TranslationPreferences) => unknown) {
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
  popupBookmarkFolder(shell: Shell, folderId: number | null, x: number, y: number, onlyIds: readonly number[] | null): void {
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
  popupBookmarkItemMenu(shell: Shell, id: number, x: number, y: number): void {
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
