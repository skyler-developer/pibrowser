import { constants } from "node:fs";
import { lstat, mkdtemp, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import type { TabSummary } from "../shared/ipc";
import type { PluginAction, PluginInfo, PluginResult, PluginView } from "../shared/plugins";
import { actionSchema, manifestSchema, MAX_PLUGIN_INPUT, MAX_PLUGIN_OUTPUT, MAX_PLUGIN_SOURCE, outputSchema, pluginId, targetSchema, type CommandTarget, type PluginManifest, type PluginMenu } from "./plugin-contract";
import { SerializedQueue } from "./serialized-queue";

const MAX_PLUGINS = 12;
const MAX_MANIFEST = 16 * 1024;
const catalogSchema = z.array(z.strictObject({
  manifest: z.object({ id: pluginId, name: z.string().min(1).max(48), version: z.string().max(80) }).passthrough(),
  source: z.string().min(1).max(MAX_PLUGIN_SOURCE),
  enabled: z.boolean(),
})).max(MAX_PLUGINS);
type SavedPlugin = z.infer<typeof catalogSchema>[number];
type Installed = Omit<SavedPlugin, "manifest"> & { manifest: PluginManifest };
type Tab = Pick<TabSummary, "id" | "active" | "pinned">;
interface Running {
  worker: Worker;
  windows: Map<number, unknown>;
  pending?: { id: number; finish: (value?: string) => void } | undefined;
  next: number;
}
interface Entry extends Installed {
  runtime?: Running | undefined;
  error?: string | undefined;
}

const ok: PluginResult = { ok: true };
const failure = (error: string): PluginResult => ({ ok: false, error });

/** Bounded regular files only. Reject symlinks, devices and pipes even if selected by the user. */
async function readPluginFile(path: string, max: number): Promise<string> {
  // Windows does not define O_NOFOLLOW/O_NONBLOCK. Check the directory entry explicitly so a
  // symlink cannot be silently opened as its target; O_NOFOLLOW still closes the race on Unix.
  const pathInfo = await lstat(path);
  if (!pathInfo.isFile() || pathInfo.size > max) throw new Error("插件文件必须是普通文件且未超过大小上限");
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > max) throw new Error("插件文件必须是普通文件且未超过大小上限");
    const bytes = Buffer.alloc(max + 1);
    let total = 0;
    while (total <= max) {
      const { bytesRead } = await file.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > max) throw new Error("插件文件超过大小上限");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total));
  } finally {
    await file.close();
  }
}

export class PluginHost {
  private readonly entries = new Map<string, Entry>();
  private readonly incompatible = new Map<string, SavedPlugin>();
  private readonly catalog: string;
  private readonly mutations = new SerializedQueue();
  private catalogUnreadable = false;

  constructor(userData: string, private readonly changed: () => void) {
    this.catalog = join(userData, "plugins-v1.json");
  }

  async load(): Promise<void> {
    let saved: SavedPlugin[];
    try {
      const maxCatalog = MAX_PLUGINS * (MAX_PLUGIN_SOURCE * 6 + MAX_MANIFEST + 128);
      saved = catalogSchema.parse(JSON.parse(await readPluginFile(this.catalog, maxCatalog)));
      if (new Set(saved.map(({ manifest }) => manifest.id)).size !== saved.length) throw new Error("duplicate plugin ID");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.catalogUnreadable = true;
        console.warn("[plugins] invalid installed plugin catalog; leaving the file untouched");
      }
      return;
    }
    for (const item of saved) {
      const manifest = manifestSchema.safeParse(item.manifest);
      if (!manifest.success) {
        this.incompatible.set(item.manifest.id, { ...item, enabled: false });
        continue;
      }
      this.entries.set(item.manifest.id, { ...item, manifest: manifest.data, enabled: false });
    }
    await Promise.all(saved.filter(({ enabled }) => enabled).map(async ({ manifest }) => {
      const entry = this.entries.get(manifest.id);
      if (!entry) return;
      const result = await this.start(entry);
      entry.enabled = result.ok && Boolean(entry.runtime);
    }));
    // Keep incompatible plugins visible and removable without loading their code.
    if (saved.some((item) => item.enabled && !this.entries.get(item.manifest.id)?.enabled)) await this.persist().catch(() => undefined);
  }

  install(directory: string): Promise<PluginResult> {
    return this.edit(async () => {
      if (this.catalogUnreadable) return failure("插件配置无法读取，原文件已保留；请备份并修复 plugins-v1.json 后重启");
      if (this.entries.size + this.incompatible.size >= MAX_PLUGINS) return failure("已达到插件安装上限");
      try {
        const manifest = manifestSchema.parse(JSON.parse(await readPluginFile(join(directory, "plugin.json"), MAX_MANIFEST)));
        if (this.entries.has(manifest.id) || this.incompatible.has(manifest.id)) return failure("同 ID 插件已安装，请先卸载");
        const source = await readPluginFile(join(directory, manifest.entry), MAX_PLUGIN_SOURCE);
        if (!source.trim()) return failure("插件入口为空");
        const installed = { manifest, source, enabled: false };
        await this.persist({ id: manifest.id, replacement: installed });
        this.entries.set(manifest.id, installed);
        this.changed();
        return ok;
      } catch (error) {
        return failure(error instanceof z.ZodError ? `清单不符合 API v1：${error.issues[0]?.message ?? "格式错误"}` : "无法安装：检查插件目录、文件格式或配置目录写入权限");
      }
    });
  }

  setEnabled(id: unknown, enabled: unknown): Promise<PluginResult> {
    return this.edit(async () => {
      const entry = this.find(id);
      if (!entry || typeof enabled !== "boolean") return failure("插件不存在或请求无效");
      if (enabled && entry.runtime && entry.enabled) return ok;
      if (enabled) {
        const result = await this.start(entry);
        if (!result.ok) { this.changed(); return result; }
        try {
          await this.persist({ id: entry.manifest.id, replacement: { ...entry, enabled: true } });
          if (!entry.runtime) {
            await this.persist().catch(() => undefined);
            return failure("插件运行环境已关闭");
          }
          entry.enabled = true;
        } catch {
          this.stop(entry);
          this.changed();
          return failure("无法保存启用状态");
        }
      } else {
        try { await this.persist({ id: entry.manifest.id, replacement: { ...entry, enabled: false } }); }
        catch { return failure("无法保存停用状态"); }
        this.stop(entry);
        entry.error = undefined;
      }
      this.changed();
      return ok;
    });
  }

  uninstall(id: unknown): Promise<PluginResult> {
    return this.edit(async () => {
      const parsed = pluginId.safeParse(id);
      if (!parsed.success) return failure("插件不存在");
      const entry = this.entries.get(parsed.data);
      if (!entry && !this.incompatible.has(parsed.data)) return failure("插件不存在");
      try { await this.persist({ id: parsed.data }); } catch { return failure("无法保存卸载状态"); }
      this.entries.delete(parsed.data);
      this.incompatible.delete(parsed.data);
      if (entry) this.stop(entry);
      this.changed();
      return ok;
    });
  }

  dispose(): void { for (const entry of this.entries.values()) this.stop(entry); }

  forgetWindow(id: number): void {
    for (const entry of this.entries.values()) entry.runtime?.windows.delete(id);
  }

  view(available: boolean): PluginView {
    const installed: PluginInfo[] = [];
    const toolbar: PluginView["toolbar"] = [];
    if (available) for (const { manifest } of this.incompatible.values()) {
      installed.push({ id: manifest.id, name: manifest.name, version: manifest.version, capabilities: [], status: "failed", error: "插件使用不兼容的清单，请卸载后安装新版本" });
    }
    if (available) for (const { manifest, enabled, error, runtime } of this.entries.values()) {
      installed.push({ id: manifest.id, name: manifest.name, version: manifest.version, capabilities: manifest.capabilities, status: enabled ? "enabled" : error ? "failed" : "disabled", error });
      if (!runtime || !enabled) continue;
      const ui = manifest.contributes.ui;
      for (const { command, label } of ui?.toolbar ?? []) {
        toolbar.push({ pluginId: manifest.id, command, label, needsTab: this.commandKind(manifest, command) === "tab" });
      }
    }
    return { installed, toolbar, managementAvailable: available };
  }

  menus(slot: PluginMenu["slot"]): Array<PluginMenu & PluginAction & { needsTab: boolean }> {
    return [...this.entries.values()].flatMap(({ manifest, enabled, runtime }) =>
      enabled && runtime ? (manifest.contributes.ui?.menus ?? []).filter((menu) => menu.slot === slot).map((menu) => ({
        ...menu, pluginId: manifest.id, needsTab: this.commandKind(manifest, menu.command) !== "none",
      })) : [],
    );
  }

  async run(windowId: number, getTabs: () => Tab[] | undefined, rawAction: unknown, rawTarget: unknown): Promise<PluginResult> {
    const action = actionSchema.safeParse(rawAction);
    const target = targetSchema.safeParse(rawTarget === undefined ? {} : rawTarget);
    if (!action.success || !target.success) return failure("插件命令或参数无效");
    const { pluginId, command } = action.data;
    const entry = this.entries.get(pluginId);
    const runtime = entry?.runtime;
    const tabs = getTabs();
    if (!entry?.enabled || !runtime || !tabs) return failure("插件未启用");
    if (runtime.pending) return failure("插件正在处理另一条命令，请稍后再试");
    const kind = this.commandKind(entry.manifest, command);
    const usesTabs = entry.manifest.capabilities.includes("tabs.read");
    if (!this.validTarget(kind, target.data, tabs)) return failure("插件命令目标不存在或不再可用");
    const tabData = usesTabs ? tabs.map(({ id, active, pinned }) => ({ id, active, pinned })) : [];
    const request = JSON.stringify({ command, target: target.data, tabs: tabData, state: runtime.windows.get(windowId) ?? null });
    if (Buffer.byteLength(request) > MAX_PLUGIN_INPUT) return failure("标签或插件状态超过处理上限");
    const wire = await this.request(runtime, request);
    if (this.entries.get(pluginId) !== entry || entry.runtime !== runtime || !entry.enabled) return failure("插件已停止");
    const output = this.parseOutput(wire);
    if (!output) {
      this.failRuntime(entry);
      return failure("插件运行失败，已停用");
    }
    const latest = getTabs();
    if (!latest) return failure("浏览器窗口已关闭");
    if (!this.validTarget(kind, target.data, latest)) return failure("插件命令目标已变化");
    runtime.windows.set(windowId, output.state);
    return ok;
  }

  private async start(entry: Entry): Promise<PluginResult> {
    this.stop(entry);
    entry.error = undefined;
    let runtime: Running;
    try {
      const worker = new Worker(new URL("./plugin-worker.js", import.meta.url), {
        workerData: entry.source, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 32 },
      });
      runtime = { worker, windows: new Map(), next: 0 };
      entry.runtime = runtime;
      worker.on("message", (data: { id: number; output?: string }) => {
        if (runtime.pending?.id === data.id) runtime.pending.finish(data.output);
      });
      worker.on("error", () => { if (entry.runtime === runtime) this.failRuntime(entry); });
      worker.on("exit", () => { if (entry.runtime === runtime) this.failRuntime(entry); });
    } catch {
      entry.error = "无法启动插件运行环境";
      return failure(entry.error);
    }
    const wire = await this.request(runtime, '{"command":null,"target":{},"tabs":[],"state":null}');
    if (entry.runtime !== runtime || !this.parseOutput(wire)) {
      this.stop(entry);
      entry.error = "插件入口未通过启动检查";
      return failure(entry.error);
    }
    return ok;
  }

  private request(runtime: Running, input: string): Promise<string | undefined> {
    return new Promise((resolve) => {
      const id = ++runtime.next;
      const finish = (value?: string) => {
        clearTimeout(timer);
        runtime.pending = undefined;
        resolve(value);
      };
      const timer = setTimeout(() => finish(), 1500);
      runtime.pending = { id, finish };
      try { runtime.worker.postMessage({ id, input }); } catch { finish(); }
    });
  }

  private parseOutput(wire: string | undefined) {
    if (typeof wire !== "string" || Buffer.byteLength(wire) > MAX_PLUGIN_OUTPUT) return;
    try { return outputSchema.parse(JSON.parse(wire)); } catch { return; }
  }

  private commandKind(manifest: PluginManifest, command: string) {
    return manifest.contributes.commands.find(({ id }) => id === command)?.target;
  }

  private validTarget(kind: ReturnType<PluginHost["commandKind"]>, { tabId }: CommandTarget, tabs: Tab[]): boolean {
    if (kind === "none") return tabId === undefined;
    return kind === "tab" && tabs.some((tab) => tab.id === tabId);
  }

  private find(input: unknown): Entry | undefined {
    const result = pluginId.safeParse(input);
    return result.success ? this.entries.get(result.data) : undefined;
  }

  private failRuntime(entry: Entry): void {
    const wasEnabled = entry.enabled;
    this.stop(entry);
    entry.error = "插件运行失败，已撤回其界面和命令";
    if (wasEnabled) void this.edit(() => this.persist()).catch(() => undefined);
    this.changed();
  }

  private stop(entry: Entry): void {
    const runtime = entry.runtime;
    entry.runtime = undefined;
    entry.enabled = false;
    if (!runtime) return;
    runtime.pending?.finish();
    void runtime.worker.terminate().catch(() => undefined);
  }

  private edit<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.run(operation);
  }

  private async persist(change?: { id: string; replacement?: Installed }): Promise<void> {
    const snapshot = new Map<string, SavedPlugin>(this.incompatible);
    for (const [id, entry] of this.entries) snapshot.set(id, entry);
    if (change?.replacement) snapshot.set(change.id, change.replacement);
    else if (change) snapshot.delete(change.id);
    const saved: SavedPlugin[] = [...snapshot.values()].map(({ manifest, source, enabled }) => ({ manifest, source, enabled }));
    const tempDir = await mkdtemp(join(dirname(this.catalog), ".plugins-v1-"));
    const temp = join(tempDir, "catalog");
    try {
      const file = await open(temp, "wx", 0o600);
      try {
        await file.writeFile(JSON.stringify(saved));
        await file.sync();
      } finally { await file.close(); }
      await rename(temp, this.catalog);
    } finally { await rm(tempDir, { recursive: true, force: true }).catch(() => undefined); }
  }
}
