// Chrome Web Store update discovery and the load/commit/rollback transaction. Electron-free so the
// version, permission and failure semantics can be tested without a browser window.

import { randomUUID } from "node:crypto";

export interface StoreExtensionSnapshot {
  id: string;
  version: string;
  permissions: readonly string[];
}

export interface StoreExtensionUpdate extends StoreExtensionSnapshot {
  addedPermissions: string[];
  removedPermissions: string[];
}

export function compareExtensionVersions(left: string, right: string): number {
  const a = extensionVersionParts(left);
  const b = extensionVersionParts(right);
  for (let index = 0; index < 4; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference < 0 ? -1 : 1;
  }
  return 0;
}

export function extensionPermissionDiff(current: readonly string[], next: readonly string[]): Pick<StoreExtensionUpdate, "addedPermissions" | "removedPermissions"> {
  const before = new Set(current);
  const after = new Set(next);
  return {
    addedPermissions: [...after].filter((permission) => !before.has(permission)).sort(),
    removedPermissions: [...before].filter((permission) => !after.has(permission)).sort(),
  };
}

export async function fetchStoreExtensionUpdates(installed: readonly StoreExtensionSnapshot[], options: {
  fetch?: typeof globalThis.fetch;
  chromeVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
} = {}): Promise<StoreExtensionUpdate[]> {
  if (!installed.length) return [];
  const ids = installed.map(({ id }) => id);
  const chromeVersion = options.chromeVersion ?? "131.0.6778.109";
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher("https://update.googleapis.com/service/update2/json", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Goog-Update-Interactivity": "bg",
      "X-Goog-Update-AppId": ids.join(","),
      "X-Goog-Update-Updater": `chromiumcrx-${chromeVersion}`,
    },
    body: JSON.stringify({
      request: {
        "@updater": "pibrowser",
        acceptformat: "crx3",
        app: installed.map(({ id }) => ({ appid: id, updatecheck: {} })),
        os: { platform: updatePlatform(options.platform ?? process.platform), arch: updateArch(options.arch ?? process.arch) },
        prodversion: chromeVersion,
        protocol: "3.1",
        requestid: randomUUID(),
        sessionid: randomUUID(),
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Chrome extension update check failed with HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 2_000_000) throw new Error("Chrome extension update response is too large");
  const match = /^\)\]\}'\r?\n/u.exec(text);
  if (!match) throw new Error("Chrome extension update response has an invalid prefix");
  const payload = JSON.parse(text.slice(match[0].length)) as { response?: { app?: unknown } };
  const apps = payload.response?.app;
  if (!Array.isArray(apps)) throw new Error("Chrome extension update response has no app list");
  const current = new Map(installed.map((extension) => [extension.id, extension]));
  const updates: StoreExtensionUpdate[] = [];
  for (const candidate of apps) {
    if (!candidate || typeof candidate !== "object") throw new Error("Invalid extension update entry");
    const app = candidate as { appid?: unknown; updatecheck?: { status?: unknown; manifest?: { version?: unknown } } };
    if (app.updatecheck?.status !== "ok") continue;
    const extension = typeof app.appid === "string" ? current.get(app.appid) : undefined;
    if (!extension) continue;
    const version = app.updatecheck.manifest?.version;
    if (typeof version !== "string") throw new Error("Extension update is missing its version");
    extensionVersionParts(version);
    if (compareExtensionVersions(extension.version, version) >= 0) continue;
    // Discovery carries no remote manifest: the permission diff is unknown until the CRX is
    // downloaded, which is where the runtime computes it before deciding on automatic approval.
    updates.push({ id: extension.id, version, permissions: extension.permissions, addedPermissions: [], removedPermissions: [] });
  }
  return updates;
}

/** Loads and commits a new bundle without deleting the approved one. Any failure before the atomic
 * commit reloads the old bundle; disabled extensions never load or run just because they updated. */
export async function runStoreExtensionUpdateTransaction<T>({ enabled, currentPath, nextPath, unload, load, commit, start, cleanupCurrent }: {
  enabled: boolean;
  currentPath: string;
  nextPath: string;
  unload(id: string): void;
  load(path: string): Promise<T>;
  commit(): Promise<void>;
  start(extension: T): Promise<void>;
  cleanupCurrent(): Promise<void>;
}): Promise<T | undefined> {
  let currentUnloaded = false;
  let next: T | undefined;
  try {
    if (enabled) {
      unload("current");
      currentUnloaded = true;
      next = await load(nextPath);
    }
    await commit();
  } catch (error) {
    if (next) unload("next");
    if (currentUnloaded) {
      try {
        const restored = await load(currentPath);
        await start(restored);
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "Extension update and rollback both failed");
      }
    }
    throw error;
  }
  if (next) await start(next);
  await cleanupCurrent();
  return next;
}

function extensionVersionParts(version: string): number[] {
  if (!/^\d{1,10}(?:\.\d{1,10}){0,3}$/u.test(version)) throw new Error(`Invalid Chrome extension version: ${version}`);
  const parts = version.split(".").map(Number);
  if (parts.some((part) => !Number.isSafeInteger(part))) throw new Error(`Invalid Chrome extension version: ${version}`);
  return parts;
}

function updatePlatform(platform: NodeJS.Platform): string {
  if (platform === "win32") return "win";
  if (platform === "darwin") return "mac";
  return platform;
}

function updateArch(arch: string): string {
  if (arch === "ia32") return "x86";
  return arch;
}
