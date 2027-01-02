// Chrome extensions belong to the persistent browser profile. PI 浏览器 product plugins are a separate
// trust and execution model; no product-plugin API is reused here.

import { dialog, ipcMain, session, webContents, type BrowserWindow, type ContextMenuParams, type MenuItem, type WebContents } from "electron";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
import { downloadExtension, installChromeWebStore } from "electron-chrome-web-store";
import { createHash, randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ChromeExtensionEntry, ChromeExtensionsView } from "../shared/ipc";
import { SerializedQueue } from "./serialized-queue";
import { compareExtensionVersions, extensionPermissionDiff, fetchStoreExtensionUpdates, runStoreExtensionUpdateTransaction, type StoreExtensionUpdate } from "./chrome-extension-updates";
import { t } from "./ui-text";

const STORE_URL = "https://chromewebstore.google.com/";
const STORE_ORIGIN = new URL(STORE_URL).origin;
const STORE_UNINSTALL = "chrome.management.uninstall";
const EXTENSION_ID = /^[a-p]{32}$/;
const STORE_VERSION_DIRECTORY = /^\d+(?:\.\d+){0,3}_0$/;
const LOCAL_DIRECTORY = /^[\da-f]{64}$/;
const MANIFEST_VERSIONS = new Set([2, 3]);

interface ExtensionRecord {
  id: string;
  source: "store" | "unpacked";
  /** The approved bundle, not a version discovered by scanning the filesystem. */
  path: string;
  enabled: boolean;
  error?: string;
}

interface ExtensionManifest {
  manifest_version?: number;
  name?: string;
  version?: string;
  description?: string;
  default_locale?: string;
  key?: string;
  permissions?: string[];
  host_permissions?: string[];
  content_scripts?: Array<{ matches?: string[] }>;
  options_page?: string;
  options_ui?: { page?: string };
  action?: { default_popup?: string };
  browser_action?: { default_popup?: string };
}

export interface ChromeExtensionHostOptions {
  userData: string;
  partition: string;
  onChanged(): void;
  promptOwner(contents?: WebContents): BrowserWindow | undefined;
  createTab(details: chrome.tabs.CreateProperties): Promise<[WebContents, BrowserWindow]>;
  selectTab(tab: WebContents, window: BrowserWindow): void;
  removeTab(tab: WebContents, window: BrowserWindow): void;
  createWindow(details: chrome.windows.CreateData): Promise<BrowserWindow>;
  removeWindow(window: BrowserWindow): void;
  assignTabDetails(details: chrome.tabs.Tab, tab: WebContents): void;
  compatibilityPreload?: string;
  /** Seams for the deterministic Electron update suite; production always uses the official clients. */
  fetchUpdates?: typeof fetchStoreExtensionUpdates;
  downloadStoreExtension?: typeof downloadExtension;
}

export class ChromeExtensionHost {
  private readonly browserSession: Electron.Session;
  private readonly extensionsPath: string;
  private readonly recordsFile: string;
  private readonly localPath: string;
  private records = new Map<string, ExtensionRecord>();
  private readonly mutations = new SerializedQueue();
  private revision = 0;
  private api: ElectronChromeExtensions | null = null;
  private started = false;
  private startError: string | null = null;
  private readonly availableUpdates = new Map<string, StoreExtensionUpdate>();
  private readonly deferredAutomaticUpdates = new Set<string>();
  private readonly fetchUpdates: typeof fetchStoreExtensionUpdates;
  private readonly downloadStoreExtension: typeof downloadExtension;
  private updateCheck: Promise<void> | null = null;
  private updateTimer: NodeJS.Timeout | null = null;
  private checkingUpdates = false;
  private updatesError: string | null = null;

  constructor(private readonly options: ChromeExtensionHostOptions) {
    this.browserSession = session.fromPartition(options.partition);
    this.extensionsPath = join(options.userData, "Extensions");
    this.localPath = join(this.extensionsPath, "unpacked");
    this.recordsFile = join(options.userData, "chrome-extensions.json");
    this.fetchUpdates = options.fetchUpdates ?? fetchStoreExtensionUpdates;
    this.downloadStoreExtension = options.downloadStoreExtension ?? downloadExtension;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      await mkdir(this.extensionsPath, { recursive: true });
      await this.checkManagedDirectory(this.extensionsPath);
      await mkdir(this.localPath, { recursive: true });
      await this.checkManagedDirectory(this.localPath);
      await this.readRecords();
      this.api = new ElectronChromeExtensions({
        session: this.browserSession,
        createTab: this.options.createTab,
        selectTab: this.options.selectTab,
        removeTab: this.options.removeTab,
        createWindow: this.options.createWindow,
        removeWindow: this.options.removeWindow,
        assignTabDetails: this.options.assignTabDetails,
        requestPermissions: async (extension, permissions) => {
          const owner = this.options.promptOwner();
          if (!owner) return false;
          const requested = [...(permissions.permissions ?? []), ...(permissions.origins ?? [])];
          const { response } = await dialog.showMessageBox(owner, {
            type: "warning",
            buttons: [t("拒绝", "Deny"), t("允许", "Allow")],
            defaultId: 0,
            cancelId: 0,
            message: t(`允许“${extension.name}”使用额外权限？`, `Allow ${extension.name} to use additional permissions?`),
            detail: permissionDetails(requested),
          });
          return response === 1;
        },
      });
      const compatibilityPreload = this.options.compatibilityPreload ?? join(import.meta.dirname, "../preload/extension-compat.js");
      this.browserSession.registerPreloadScript({ id: "pibrowser-crx-browser-alias", type: "frame", filePath: compatibilityPreload });
      this.browserSession.registerPreloadScript({ id: "pibrowser-crx-browser-alias-worker", type: "service-worker", filePath: compatibilityPreload });
      // The shell renderer lives in the default session but requests icons for the main partition.
      ElectronChromeExtensions.handleCRXProtocol(session.defaultSession);

      await installChromeWebStore({
        session: this.browserSession,
        extensionsPath: this.extensionsPath,
        // Restore selectively below so a disabled extension never runs briefly during startup.
        loadExtensions: false,
        // The upstream updater removes the old version outside our registry transaction.
        autoUpdate: false,
        minimumManifestVersion: 3,
        beforeInstall: (details) => this.serializeMutation(async () => {
          const { frame, id } = details;
          if (frame.isDestroyed()) return { action: "deny" };
          const sender = webContents.fromFrame(frame);
          if (!sender) return { action: "deny" };
          const owner = this.storeOwner(sender, frame);
          if (!owner || !EXTENSION_ID.test(id)) return { action: "deny" };
          // The pinned dependency patch treats handled as success without a second install.
          const accepted = await this.installStore(id, owner, () => this.storeOwner(sender, frame) === owner);
          return { action: accepted ? "handled" : "deny" };
        }),
      });
      // v0.13.0 ignores the store's showConfirmDialog flag. Route removal through the same
      // confirmation and durable state transitions as Settings. No other session/frame may use it.
      ipcMain.removeHandler(STORE_UNINSTALL);
      ipcMain.handle(STORE_UNINSTALL, async ({ sender, senderFrame }, id: unknown) => {
        const owner = senderFrame && this.storeOwner(sender, senderFrame);
        if (!owner || !senderFrame) return "unknown_error";
        const stillOnStore = () => this.storeOwner(sender, senderFrame) === owner;
        try {
          if (!await this.serializeMutation(() => this.uninstallExclusive(owner, id, stillOnStore))) return "user_cancelled";
          try {
            if (stillOnStore()) senderFrame.send("chrome.management.onUninstalled", id);
          } catch { /* The initiating frame can disappear after the uninstall commits. */ }
          return "success";
        } catch (error) {
          console.error("[extensions] store uninstall failed:", error);
          return "unknown_error";
        }
      });
      await this.serializeMutation(() => this.restore());
      if (process.env.PI_BROWSER_DISABLE_EXTENSION_UPDATES !== "1") {
        this.updateTimer = setInterval(() => void this.checkForUpdates().catch((error) => console.error("[extensions] scheduled update check failed:", error)), 5 * 60 * 60 * 1000);
        this.updateTimer.unref();
        void this.checkForUpdates().catch((error) => console.error("[extensions] startup update check failed:", error));
      }
    } catch (error) {
      // Extension startup must never keep the browser from launching: a bad extensions directory
      // degrades to a session without extensions (every entry point guards on `api`), while the
      // failure stays visible here and in the settings page's host error.
      this.startError = error instanceof Error ? error.message : String(error);
      console.error("[extensions] startup failed; extensions are disabled for this session:", error);
    }
  }

  /** Why startup degraded to a session without extensions, for surfaces that report host state. */
  startupError(): string | null {
    return this.startError;
  }

  addTab(tab: WebContents, window: BrowserWindow): void {
    if (tab.session === this.browserSession) this.api?.addTab(tab, window);
  }

  selectTab(tab: WebContents): void {
    if (tab.session === this.browserSession) this.api?.selectTab(tab);
  }

  contextMenuItems(tab: WebContents, params: ContextMenuParams): MenuItem[] {
    return tab.session === this.browserSession ? this.api?.getContextMenuItems(tab, params) ?? [] : [];
  }

  newTabOverride(): string | null {
    const url = this.api?.getURLOverrides().newtab;
    if (!url) return null;
    const id = new URL(url).hostname;
    return this.records.get(id)?.enabled && this.browserSession.extensions.getExtension(id) ? url : null;
  }

  private storeOwner(sender: WebContents, frame: Electron.WebFrameMain): BrowserWindow | undefined {
    if (sender.isDestroyed() || sender.session !== this.browserSession || frame.isDestroyed() ||
      frame !== sender.mainFrame || frame.origin !== STORE_ORIGIN) return undefined;
    return this.options.promptOwner(sender);
  }

  async view(managementAvailable: boolean): Promise<ChromeExtensionsView> {
    const revision = this.revision;
    if (!managementAvailable) return { managementAvailable, revision, storeUrl: STORE_URL, checkingUpdates: false, entries: [] };
    const loaded = new Map(this.browserSession.extensions.getAllExtensions().map((extension) => [extension.id, extension]));
    const entries = await Promise.all([...this.records.values()].map(async (record): Promise<ChromeExtensionEntry> => {
      const extension = loaded.get(record.id);
      const manifest = (extension?.manifest ?? await this.manifestForRecord(record)) as ExtensionManifest | null;
      const optionsPage = manifest?.options_ui?.page ?? manifest?.options_page;
      const update = this.availableUpdates.get(record.id);
      return {
        id: record.id,
        name: extension?.name ?? manifest?.name ?? record.id,
        version: extension?.version ?? manifest?.version ?? t("未知版本", "Unknown version"),
        description: manifest?.description ?? "",
        manifestVersion: manifest?.manifest_version ?? 0,
        source: record.source,
        enabled: Boolean(extension && record.enabled),
        permissions: manifest ? manifestPermissions(manifest) : [],
        hasOptions: Boolean(optionsPage),
        hasAction: Boolean(manifest?.action || manifest?.browser_action),
        ...(update ? { update: { version: update.version, addedPermissions: [...update.addedPermissions], removedPermissions: [...update.removedPermissions] } } : {}),
        error: record.error,
      };
    }));
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return { managementAvailable, revision, storeUrl: STORE_URL, checkingUpdates: this.checkingUpdates, ...(this.updatesError ? { updateError: this.updatesError } : {}), entries };
  }

  installUnpacked(owner: BrowserWindow, sourcePath: string): Promise<boolean> {
    return this.serializeMutation(() => this.installUnpackedExclusive(owner, sourcePath));
  }

  /** Downloads a store extension by id and installs it after the same permission confirmation a store
   * page install shows. Resolves false when the user declines. Used by the Chrome import. */
  installFromStore(owner: BrowserWindow, idValue: unknown): Promise<boolean> {
    const id = validId(idValue);
    return this.serializeMutation(() => this.installStore(id, owner, () => !owner.isDestroyed()));
  }

  /** Checks official updates and safely applies every update whose downloaded manifest adds no
   * permissions. An expanded-permission update stays visible until the user reviews it. */
  checkForUpdates(): Promise<void> {
    if (this.updateCheck) return this.updateCheck;
    this.checkingUpdates = true;
    this.publishChange();
    const check = this.performUpdateCheck().catch((error) => {
      this.updatesError = friendlyError(error);
      throw error;
    }).finally(() => {
      this.checkingUpdates = false;
      this.updateCheck = null;
      this.publishChange();
    });
    this.updateCheck = check;
    return check;
  }

  updateFromStore(owner: BrowserWindow, idValue: unknown): Promise<boolean> {
    const id = validId(idValue);
    return this.serializeMutation(async () => {
      const updated = await this.updateStoreExclusive(id, owner);
      if (updated) {
        this.updatesError = null;
        this.publishChange();
      }
      return updated;
    });
  }

  private async performUpdateCheck(): Promise<void> {
    const installed = [];
    for (const record of this.records.values()) {
      if (record.source !== "store") continue;
      const manifest = await this.manifestForRecord(record);
      if (manifest?.version) installed.push({ id: record.id, version: manifest.version, permissions: manifestPermissions(manifest) });
    }
    const updates = await this.fetchUpdates(installed, { chromeVersion: process.versions.chrome });
    const reviewedUpdates = new Map<string, StoreExtensionUpdate>(updates.map((update): [string, StoreExtensionUpdate] => {
      const previous = this.availableUpdates.get(update.id);
      const key = `${update.id}@${update.version}`;
      // Discovery has no permission manifest. Keep the verified diff across later checks, especially
      // when automatic retry is deferred, so the button never loses its review-required wording.
      return [update.id, previous?.version === update.version && this.deferredAutomaticUpdates.has(key) ? previous : update];
    }));
    this.availableUpdates.clear();
    for (const [id, update] of reviewedUpdates) this.availableUpdates.set(id, update);
    this.updatesError = null;
    this.publishChange();
    for (const update of updates) {
      if (this.deferredAutomaticUpdates.has(`${update.id}@${update.version}`)) continue;
      try {
        await this.serializeMutation(() => this.updateStoreExclusive(update.id));
      } catch (error) {
        // One broken update must not prevent other extensions from updating. The old version stays
        // active and the management page carries the reason beside the still-available update.
        this.updatesError = friendlyError(error);
        this.publishChange();
      }
    }
  }

  /** Runs inside the mutation queue. The owner is present only for a user-initiated update, where
   * newly requested permissions get a confirmation; an automatic update never opens a prompt. */
  private async updateStoreExclusive(id: string, owner?: BrowserWindow): Promise<boolean> {
    const record = this.records.get(id);
    const update = this.availableUpdates.get(id);
    if (!record || record.source !== "store" || !update) return false;
    const currentManifest = await this.manifestForRecord(record);
    if (!currentManifest?.version) throw new Error(t("无法读取当前扩展版本，请重新安装", "The current extension version could not be read. Reinstall the extension."));
    if (compareExtensionVersions(currentManifest.version, update.version) >= 0) {
      this.availableUpdates.delete(id);
      this.publishChange();
      return false;
    }
    await this.pathForRecord(record);
    const staging = join(this.extensionsPath, `.updating-${randomUUID()}`);
    const root = join(this.extensionsPath, id);
    let nextPath: string | undefined;
    try {
      const staged = await this.downloadStoreExtension(id, staging);
      const name = basename(staged);
      if (!STORE_VERSION_DIRECTORY.test(name) || staged !== join(staging, id, name)) throw new Error(t("商店扩展更新路径无效", "The store extension update path is invalid"));
      const manifest = await localizeManifest(await readManifest(staged), staged);
      validateManifest(manifest);
      if (manifest.manifest_version !== 3 || !manifest.version) throw new Error(t("商店扩展更新必须使用 Manifest V3", "Store extension updates must use Manifest V3"));
      if (compareExtensionVersions(currentManifest.version, manifest.version) >= 0) return false;
      const currentPermissions = manifestPermissions(currentManifest);
      const nextPermissions = manifestPermissions(manifest);
      const actual = { ...update, version: manifest.version, permissions: nextPermissions, ...extensionPermissionDiff(currentPermissions, nextPermissions) };
      this.availableUpdates.set(id, actual);
      if (actual.addedPermissions.length && !owner) {
        this.deferredAutomaticUpdates.add(`${id}@${actual.version}`);
        this.publishChange();
        return false;
      }
      if (actual.addedPermissions.length && owner && !await this.confirmUpdate(owner, currentManifest.name ?? id, actual)) return false;
      await this.checkManagedDirectory(this.extensionsPath);
      await mkdir(root, { recursive: true });
      await this.checkManagedDirectory(root);
      nextPath = join(root, name);
      if (await this.checkManagedDirectory(nextPath, { allowMissing: true })) await rm(nextPath, { recursive: true, force: true });
      await rename(staged, nextPath);
      const nextRecord: ExtensionRecord = { ...record, path: nextPath, enabled: record.enabled, error: undefined };
      await runStoreExtensionUpdateTransaction({
        enabled: record.enabled,
        currentPath: record.path,
        nextPath,
        unload: (which) => {
          const target = which === "current" ? record.path : nextPath;
          const loaded = this.browserSession.extensions.getAllExtensions().find((extension) => extension.id === id && extension.path === target);
          if (loaded) this.browserSession.extensions.removeExtension(id);
        },
        load: (path) => this.loadRecord({ ...record, path }),
        commit: () => this.commitRecord(id, nextRecord),
        start: (extension) => this.startWorker(extension),
        cleanupCurrent: async () => {
          await rm(record.path, { recursive: true, force: true }).catch((error) => console.error(`[extensions] failed to clean old version ${id}:`, error));
        },
      });
      this.availableUpdates.delete(id);
      this.deferredAutomaticUpdates.delete(`${id}@${actual.version}`);
      this.publishChange();
      return true;
    } catch (error) {
      if (nextPath) await rm(nextPath, { recursive: true, force: true }).catch(() => undefined);
      this.updatesError = friendlyError(error);
      this.publishChange();
      throw error;
    } finally {
      await this.cleanStaging(staging);
    }
  }

  private async confirmUpdate(owner: BrowserWindow, name: string, update: StoreExtensionUpdate): Promise<boolean> {
    if (owner.isDestroyed()) return false;
    const { response } = await dialog.showMessageBox(owner, {
      type: "warning",
      buttons: [t("取消", "Cancel"), t("复核并更新", "Review and update")],
      defaultId: 0,
      cancelId: 0,
      message: t(`更新“${name}”到 ${update.version}？`, `Update ${name} to ${update.version}?`),
      detail: `${t("新版本请求额外权限：", "The new version requests additional permissions:")}\n\n${update.addedPermissions.map((permission) => `• ${permissionLabel(permission)}`).join("\n")}\n\n${t("取消会继续使用当前已批准的版本。", "Cancel keeps using the currently approved version.")}`,
    });
    return response === 1 && !owner.isDestroyed();
  }

  private async installUnpackedExclusive(owner: BrowserWindow, sourcePath: string): Promise<boolean> {
    const source = await realpath(sourcePath);
    const destination = join(this.localPath, createHash("sha256").update(source).digest("hex"));
    if ([...this.records.values()].some((record) => record.path === destination)) {
      throw new Error(t("该扩展已安装；请先卸载现有版本", "This extension is already installed. Uninstall the existing version first."));
    }
    await this.checkManagedDirectory(this.extensionsPath);
    await this.checkManagedDirectory(this.localPath);
    await readManifest(source);
    const staging = join(this.localPath, `.installing-${randomUUID()}`);
    let destinationCreated = false;
    let loaded: Electron.Extension | undefined;
    try {
      await cp(source, staging, {
        recursive: true, errorOnExist: true, force: false,
        filter: async (path) => {
          const item = await lstat(path);
          if (!item.isDirectory() && !item.isFile()) throw new Error(t("本地扩展目录只能包含普通文件和目录", "Unpacked extension directories may contain only regular files and directories"));
          return true;
        },
      });
      const manifest = await localizeManifest(await readManifest(staging), staging);
      validateManifest(manifest);
      const id = extensionIdFromHash(manifest.key ? Buffer.from(manifest.key, "base64") : destination);
      const isDuplicate = () => this.records.has(id) || Boolean(this.browserSession.extensions.getExtension(id));
      if (isDuplicate()) throw new Error(t("该扩展已安装；请先卸载现有版本", "This extension is already installed. Uninstall the existing version first."));
      if (!await this.confirmInstall(owner, manifest.name!, manifestPermissions(manifest))) return false;
      if (isDuplicate()) throw new Error(t("该扩展已安装；请先卸载现有版本", "This extension is already installed. Uninstall the existing version first."));
      await rename(staging, destination);
      destinationCreated = true;
      loaded = await this.browserSession.extensions.loadExtension(destination);
      if (loaded.path !== destination || this.records.has(loaded.id)) throw new Error(t("该扩展已安装；请先卸载现有版本", "This extension is already installed. Uninstall the existing version first."));
      await this.commitRecord(loaded.id, { id: loaded.id, source: "unpacked", path: destination, enabled: true });
    } catch (error) {
      if (loaded?.path === destination) this.browserSession.extensions.removeExtension(loaded.id);
      if (destinationCreated) await rm(destination, { recursive: true, force: true });
      throw error;
    } finally {
      await this.cleanStaging(staging);
    }
    await this.startWorker(loaded);
    return true;
  }

  setEnabled(idValue: unknown, enabled: boolean): Promise<void> {
    return this.serializeMutation(() => this.setEnabledExclusive(idValue, enabled));
  }

  private async setEnabledExclusive(idValue: unknown, enabled: boolean): Promise<void> {
    const id = validId(idValue);
    const record = this.requiredRecord(id);
    if (enabled) {
      if (this.browserSession.extensions.getExtension(id) && record.enabled) return;
      try {
        const extension = await this.loadRecord(record);
        try {
          await this.commitRecord(id, { ...record, enabled: true, error: undefined });
        } catch (error) {
          this.browserSession.extensions.removeExtension(id);
          throw error;
        }
        await this.startWorker(extension);
      } catch (error) {
        this.records.set(id, { ...record, error: friendlyError(error) });
        this.publishChange();
        throw error;
      }
    } else {
      if (record.enabled || record.error) await this.commitRecord(id, { ...record, enabled: false, error: undefined });
      if (this.browserSession.extensions.getExtension(id)) this.browserSession.extensions.removeExtension(id);
    }
  }

  uninstall(owner: BrowserWindow, idValue: unknown): Promise<boolean> {
    return this.serializeMutation(() => this.uninstallExclusive(owner, idValue));
  }

  private async uninstallExclusive(owner: BrowserWindow, idValue: unknown, stillAllowed = () => true): Promise<boolean> {
    if (!stillAllowed()) return false;
    const id = validId(idValue);
    const record = this.requiredRecord(id);
    const current = this.browserSession.extensions.getExtension(id);
    const name = current?.name ?? (await this.manifestForRecord(record))?.name ?? id;
    if (owner.isDestroyed() || !stillAllowed()) return false;
    const { response } = await dialog.showMessageBox(owner, {
      type: "warning",
      buttons: [t("取消", "Cancel"), t("移除扩展", "Remove extension")],
      defaultId: 0,
      cancelId: 0,
      message: t(`移除“${name}”？`, `Remove ${name}?`),
      detail: t("扩展将被停用，其本地扩展数据也可能被删除。此操作无法撤销。", "The extension will be disabled and its local extension data may also be deleted. This cannot be undone."),
    });
    if (response !== 1 || owner.isDestroyed() || !stillAllowed()) return false;
    // Make the disabled state durable before unloading or touching bundle files. If cleanup
    // is interrupted, the record can be removed again but cannot run on the next launch.
    const disabled = { ...record, enabled: false, error: undefined };
    await this.commitRecord(id, disabled);
    try {
      if (current) this.browserSession.extensions.removeExtension(id);
      const path = record.source === "store" ? join(this.extensionsPath, id) : this.ownedLocalPath(record.path);
      await this.checkManagedDirectory(this.extensionsPath);
      if (record.source === "unpacked") await this.checkManagedDirectory(this.localPath);
      if (await this.checkManagedDirectory(path, { allowMissing: true })) await rm(path, { recursive: true, force: true });
      await this.commitRecord(id, null);
      return true;
    } catch (error) {
      this.records.set(id, { ...disabled, error: friendlyError(error) });
      this.publishChange();
      throw error;
    }
  }

  async openOptions(idValue: unknown, windowId: number): Promise<void> {
    const id = validId(idValue);
    const extension = this.browserSession.extensions.getExtension(id);
    if (!extension || !this.records.get(id)?.enabled) throw new Error(t("请先启用扩展", "Enable the extension first"));
    const manifest = extension.manifest as ExtensionManifest;
    const page = manifest.options_ui?.page ?? manifest.options_page;
    if (!page) throw new Error(t("该扩展没有选项页", "This extension has no options page"));
    const url = new URL(page, extension.url);
    if (url.protocol !== "chrome-extension:" || url.hostname !== id) throw new Error(t("扩展选项页地址无效", "The extension options page URL is invalid"));
    await this.options.createTab({ url: url.href, active: true, windowId });
  }

  private async restore(): Promise<void> {
    // Register the whole enabled set in one burst, and only then start the workers. Chromium
    // re-installs the `chrome` API accessors in every already-running extension context whenever the
    // extension set grows, and each pass fails on the objects electron-chrome-extensions injects into
    // those contexts ("Failed to create API on Chrome object.", once per running extension per new
    // one). A service worker starts as soon as its extension is registered, so the registrations have
    // to stay ahead of the workers' preload, which is what fills those objects in.
    const registrations: Promise<Electron.Extension | null>[] = [];
    for (const record of this.records.values()) {
      if (!record.enabled) continue;
      registrations.push(this.loadRecord(record).catch((error) => {
        this.records.set(record.id, { ...record, error: friendlyError(error) });
        console.error(`[extensions] failed to restore ${record.id}:`, error);
        return null;
      }));
    }
    for (const extension of await Promise.all(registrations)) {
      if (extension) await this.startWorker(extension);
    }
    this.publishChange();
  }

  private async loadRecord(record: ExtensionRecord): Promise<Electron.Extension> {
    const path = await this.pathForRecord(record);
    const extension = await this.browserSession.extensions.loadExtension(path);
    if (extension.id !== record.id || extension.path !== path) {
      if (extension.path === path) this.browserSession.extensions.removeExtension(extension.id);
      throw new Error(t("扩展文件与已确认的安装记录不匹配，请重新安装", "The extension files do not match the approved installation record. Reinstall the extension."));
    }
    return extension;
  }

  private async installStore(id: string, owner: BrowserWindow, stillOnStore: () => boolean): Promise<boolean> {
    if (this.records.has(id) || this.browserSession.extensions.getExtension(id)) {
      throw new Error(t("该扩展已安装；请前往设置管理扩展", "This extension is already installed. Manage it in Settings."));
    }
    await this.checkManagedDirectory(this.extensionsPath);
    const staging = join(this.extensionsPath, `.installing-${randomUUID()}`);
    const root = join(this.extensionsPath, id);
    let destination: string | undefined;
    let loaded: Electron.Extension | undefined;
    try {
      const staged = await this.downloadStoreExtension(id, staging);
      const name = basename(staged);
      if (!STORE_VERSION_DIRECTORY.test(name) || staged !== join(staging, id, name)) throw new Error(t("商店扩展安装路径无效", "The store extension installation path is invalid"));
      const manifest = await localizeManifest(await readManifest(staged), staged);
      validateManifest(manifest);
      if (manifest.manifest_version !== 3) throw new Error(t("商店扩展必须使用 Manifest V3", "Store extensions must use Manifest V3"));
      if (!stillOnStore() || !await this.confirmInstall(owner, manifest.name!, manifestPermissions(manifest)) || !stillOnStore()) return false;
      await this.checkManagedDirectory(this.extensionsPath);
      await mkdir(root, { recursive: true });
      await this.checkManagedDirectory(root);
      const path = join(root, name);
      // An interrupted install can leave an unregistered version, but it is never restored.
      if (await this.checkManagedDirectory(path, { allowMissing: true })) await rm(path, { recursive: true, force: true });
      await rename(staged, path);
      destination = path;
      const record: ExtensionRecord = { id, source: "store", path, enabled: true };
      loaded = await this.loadRecord(record);
      await this.commitRecord(id, record);
    } catch (error) {
      if (loaded) this.browserSession.extensions.removeExtension(id);
      if (destination) await rm(destination, { recursive: true, force: true });
      throw error;
    } finally {
      await this.cleanStaging(staging);
    }
    await this.startWorker(loaded);
    return true;
  }

  private async cleanStaging(path: string): Promise<void> {
    await rm(path, { recursive: true, force: true }).catch((error) => {
      console.error("[extensions] failed to remove temporary install directory:", error);
    });
  }

  private async readRecords(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.recordsFile, "utf8")) as { extensions?: ExtensionRecord[] };
      this.records = new Map((parsed.extensions ?? []).filter((record) =>
        record && typeof record.id === "string" && EXTENSION_ID.test(record.id) && (record.source === "store" || record.source === "unpacked") &&
        typeof record.path === "string" && typeof record.enabled === "boolean",
      ).map(({ id, source, path, enabled }) => [id, { id, source, path, enabled }]));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("[extensions] invalid registry:", error);
      this.records = new Map();
    }
  }

  /** Called only within the mutation queue. Publish a new map only after its atomic write. */
  private async commitRecord(id: string, record: ExtensionRecord | null): Promise<void> {
    const next = new Map(this.records);
    if (record) next.set(id, record);
    else next.delete(id);
    const extensions = [...next.values()].map(({ id, source, path, enabled }) => ({ id, source, path, enabled }));
    const temporary = `${this.recordsFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ extensions }, null, 2), { flag: "wx" });
      await rename(temporary, this.recordsFile);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    this.records = next;
    this.publishChange();
  }

  private publishChange(): void {
    this.revision++;
    this.options.onChanged();
  }

  /** Electron loads MV3 bundles lazily; starting the worker runs its installation hooks. */
  private async startWorker(extension: Electron.Extension): Promise<void> {
    if (extension.manifest.manifest_version !== 3 || !extension.manifest.background?.service_worker) return;
    await this.startWorkerWhenReady(extension).catch((error) => {
      console.error(`[extensions] failed to start worker ${extension.id}:`, error);
    });
  }

  private async startWorkerWhenReady(extension: Electron.Extension): Promise<void> {
    const workers = this.browserSession.serviceWorkers;
    const scope = `chrome-extension://${extension.id}/`;
    let lastError: unknown;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        await workers.startWorkerForScope(scope);
        return;
      } catch (error) {
        // loadExtension resolves before Chromium publishes the registration on some versions.
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    throw lastError;
  }

  private requiredRecord(id: string): ExtensionRecord {
    const record = this.records.get(id);
    if (!record) throw new Error(t("扩展不存在或已被移除", "The extension does not exist or has been removed"));
    return record;
  }

  private async pathForRecord(record: ExtensionRecord): Promise<string> {
    await this.checkManagedDirectory(this.extensionsPath);
    if (record.source === "unpacked") {
      this.ownedLocalPath(record.path);
      await this.checkManagedDirectory(this.localPath);
    } else {
      if (!this.isStorePath(record.id, record.path)) throw new Error(t("商店扩展安装路径无效", "The store extension installation path is invalid"));
      await this.checkManagedDirectory(join(this.extensionsPath, record.id));
    }
    await this.checkManagedDirectory(record.path);
    return record.path;
  }

  private async manifestForRecord(record: ExtensionRecord): Promise<ExtensionManifest | null> {
    try {
      const path = await this.pathForRecord(record);
      return await localizeManifest(await readManifest(path), path);
    } catch {
      return null;
    }
  }

  private isStorePath(id: string, path: string): boolean {
    const version = basename(path);
    return EXTENSION_ID.test(id) && STORE_VERSION_DIRECTORY.test(version) && path === join(this.extensionsPath, id, version);
  }

  private ownedLocalPath(path: string): string {
    const name = basename(path);
    if (!LOCAL_DIRECTORY.test(name) || path !== join(this.localPath, name)) throw new Error(t("本地扩展安装路径无效", "The unpacked extension installation path is invalid"));
    return path;
  }

  /** Call from parent to child to reject symlinks at every level of the managed tree. */
  private async checkManagedDirectory(path: string, { allowMissing = false } = {}): Promise<boolean> {
    try {
      if (!(await lstat(path)).isDirectory()) throw new Error(t("扩展安装目录必须是普通目录，不能使用符号链接", "The extension installation directory must be a regular directory, not a symbolic link"));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (allowMissing) return false;
      throw new Error(t("扩展文件不存在，请重新安装", "The extension files are missing. Reinstall the extension."));
    }
  }

  private async confirmInstall(owner: BrowserWindow, name: string, permissions: string[]): Promise<boolean> {
    if (owner.isDestroyed()) return false;
    const { response } = await dialog.showMessageBox(owner, {
      type: "warning",
      buttons: [t("取消", "Cancel"), t("添加扩展", "Add extension")],
      defaultId: 0,
      cancelId: 0,
      message: t(`添加“${name}”？`, `Add ${name}?`),
      detail: permissionDetails(permissions),
    });
    return response === 1 && !owner.isDestroyed();
  }

  private serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.run(operation);
  }
}

async function readManifest(path: string): Promise<ExtensionManifest> {
  const info = await stat(path);
  if (!info.isDirectory()) throw new Error(t("请选择包含 manifest.json 的扩展目录", "Select an extension directory containing manifest.json"));
  return JSON.parse(await readFile(join(path, "manifest.json"), "utf8")) as ExtensionManifest;
}

/** Disabled store extensions are read from disk, where name/description are still __MSG_* tokens. */
async function localizeManifest(manifest: ExtensionManifest, path: string): Promise<ExtensionManifest> {
  if (!manifest?.default_locale || !/^[a-zA-Z0-9_-]+$/.test(manifest.default_locale)) return manifest;
  try {
    const messages = JSON.parse(await readFile(
      join(path, "_locales", manifest.default_locale, "messages.json"), "utf8",
    )) as Record<string, { message?: string }>;
    const resolve = (value?: string) => value?.replace(/__MSG_([\w@]+)__/gi, (token: string, key: string) =>
      messages[key]?.message ?? messages[key.toLowerCase()]?.message ?? token);
    return { ...manifest, name: resolve(manifest.name), description: resolve(manifest.description) };
  } catch {
    return manifest;
  }
}

function validateManifest(manifest: ExtensionManifest): void {
  if (!manifest || !MANIFEST_VERSIONS.has(manifest.manifest_version ?? 0) || typeof manifest.name !== "string" || !manifest.name.trim() ||
    typeof manifest.version !== "string" || !manifest.version.trim() || (manifest.key !== undefined && typeof manifest.key !== "string")) {
    throw new Error(t("manifest.json 无效：需要 Manifest V2/V3、名称和版本", "Invalid manifest.json: Manifest V2/V3, a name and a version are required"));
  }
}

function validId(value: unknown): string {
  if (typeof value !== "string" || !EXTENSION_ID.test(value)) throw new Error(t("无效的扩展 ID", "Invalid extension ID"));
  return value;
}

/** Chromium uses the key, or the canonical bundle path for unkeyed unpacked extensions. */
function extensionIdFromHash(input: string | Buffer): string {
  const digest = createHash("sha256").update(input).digest();
  return [...digest.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
    .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

function manifestPermissions(manifest: ExtensionManifest): string[] {
  const declared = (value: unknown) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  const scriptMatches = Array.isArray(manifest.content_scripts)
    ? manifest.content_scripts.flatMap((script) => declared(script?.matches)) : [];
  return [...new Set([...declared(manifest.permissions), ...declared(manifest.host_permissions), ...scriptMatches])];
}

function permissionDetails(permissions: string[]): string {
  const unique = [...new Set(permissions)];
  if (!unique.length) return t("此扩展未声明特殊权限。仅安装你信任的扩展。", "This extension declares no special permissions. Install only extensions you trust.");
  const details = unique.map((permission) => `• ${permissionLabel(permission)}`).join("\n");
  return `${t("此扩展请求以下权限：", "This extension requests the following permissions:")}\n\n${details}\n\n${t("仅安装你信任的扩展。", "Install only extensions you trust.")}`;
}

const PERMISSION_LABELS: Record<string, () => string> = {
  activeTab: () => t("临时访问当前标签页", "Temporarily access the active tab"),
  tabs: () => t("读取所有标签页的网址和标题", "Read the URLs and titles of all tabs"),
  cookies: () => t("读取和修改网站 Cookie", "Read and modify site cookies"),
  storage: () => t("在本地保存扩展数据", "Store extension data locally"),
  unlimitedStorage: () => t("不受限制地使用本地存储", "Use unlimited local storage"),
  contextMenus: () => t("添加快捷菜单", "Add context menu items"),
  scripting: () => t("向网站注入脚本", "Inject scripts into websites"),
  webNavigation: () => t("观察网页导航", "Observe web navigation"),
  webRequest: () => t("观察和分析网络请求", "Observe and analyze network requests"),
  declarativeNetRequest: () => t("拦截或修改网络请求", "Block or modify network requests"),
  declarativeNetRequestWithHostAccess: () => t("在授权网站上拦截或修改网络请求", "Block or modify network requests on permitted sites"),
  downloads: () => t("管理下载", "Manage downloads"),
  history: () => t("读取和修改浏览历史", "Read and modify browsing history"),
  bookmarks: () => t("读取和修改书签", "Read and modify bookmarks"),
  notifications: () => t("显示系统通知", "Show system notifications"),
  clipboardRead: () => t("读取剪贴板", "Read the clipboard"),
  clipboardWrite: () => t("写入剪贴板", "Write to the clipboard"),
  nativeMessaging: () => t("与本地应用通信", "Communicate with native applications"),
  debugger: () => t("使用浏览器调试接口", "Use browser debugging interfaces"),
  "<all_urls>": () => t("访问所有网站的数据", "Access data on all websites"),
};

function permissionLabel(permission: string): string {
  const label = PERMISSION_LABELS[permission];
  if (label) return `${label()} (${permission})`;
  if (permission.includes("://")) return t(`访问网站：${permission}`, `Access site: ${permission}`);
  return permission;
}

function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 240);
}
