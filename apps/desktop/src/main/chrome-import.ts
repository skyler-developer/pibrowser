// Reads one Chrome profile for the import (ExecPlan: chrome-import). Chrome's files are only read: the
// History database is locked while Chrome runs, so a copy in a temporary directory is queried and removed
// again. Electron-free so node:test can drive it with a synthetic profile directory.

import { existsSync, readFileSync, statSync } from "node:fs";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChromeImportCandidate, ChromeProfile } from "../shared/ipc";
import type { ImportedBookmark } from "./bookmarks";
import type { HistorySeed } from "./history-store";

/** Chrome counts time from 1601-01-01 in microseconds; JavaScript dates start at 1970 in milliseconds. */
const CHROME_EPOCH_OFFSET_MS = Date.UTC(1601, 0, 1);
/** Chrome installs store extensions at these `location` values; the others are built in or policy-managed. */
const STORE_LOCATIONS = new Set([1, 2, 3, 6, 8]);
const UNPACKED_LOCATION = 4;
const EXTENSION_ID = /^[a-p]{32}$/;
/** Directory names of Chrome profiles; "." and ".." are not among them. */
const PROFILE_ID = /^(?!\.{1,2}$)[A-Za-z0-9 _.-]+$/;

interface ChromeBookmarkNode {
  type?: string;
  name?: string;
  url?: string;
  date_added?: string;
  children?: ChromeBookmarkNode[];
}

interface ChromeExtensionEntry {
  location?: number;
  state?: number;
  from_webstore?: boolean;
  path?: string;
  disable_reasons?: number[];
  manifest?: { name?: string; version?: string; manifest_version?: number };
}

/** Where Chrome keeps its profiles on this platform, or null when Chrome is not installed. */
export function chromeUserDataDir(home = homedir(), platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | null {
  // Verification scripts name a synthetic directory so they never read the user's own Chrome profile.
  const override = env.PI_BROWSER_CHROME_USER_DATA_DIR;
  if (override) return existsSync(join(override, "Local State")) ? override : null;
  const dir = platform === "darwin" ? join(home, "Library", "Application Support", "Google", "Chrome")
    : platform === "win32" ? join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Google", "Chrome", "User Data")
      : platform === "linux" ? join(home, ".config", "google-chrome")
        : null;
  return dir && existsSync(join(dir, "Local State")) ? dir : null;
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

/** The profiles Chrome lists in `Local State`, and the one it used last. */
export function listChromeProfiles(userDataDir: string): { profiles: ChromeProfile[]; lastProfile: string | null } {
  const cache = (readJson(join(userDataDir, "Local State")) as { profile?: { info_cache?: Record<string, { name?: string }>; last_used?: string } }).profile;
  const profiles = Object.entries(cache?.info_cache ?? {})
    .filter(([id]) => PROFILE_ID.test(id))
    .map(([id, info]) => ({ id, name: info.name?.trim() || (id === "Default" ? "个人资料 1" : id) }));
  const lastUsed = cache?.last_used;
  return { profiles, lastProfile: typeof lastUsed === "string" && profiles.some((profile) => profile.id === lastUsed) ? lastUsed : null };
}

/** A Chrome timestamp (microseconds since 1601) as an ISO date; undefined when it is not one. */
function chromeTime(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
  const ms = Number(value) / 1000;
  return Number.isFinite(ms) ? new Date(ms + CHROME_EPOCH_OFFSET_MS).toISOString() : undefined;
}

/**
 * The profile's bookmarks as one tree: the bookmarks bar's entries at the root, then "其他书签" and
 * "移动设备书签" as folders when they hold anything. Never writes to the file.
 * Signed-in Chrome profiles keep bookmarks in `AccountBookmarks` and may have no local `Bookmarks`
 * file at all; an empty local tree falls through to it so those bookmarks are not missed.
 */
export function readChromeBookmarks(profileDir: string): ImportedBookmark[] {
  for (const file of ["Bookmarks", "AccountBookmarks"]) {
    const path = join(profileDir, file);
    if (!existsSync(path)) continue;
    const items = readChromeBookmarksFile(path);
    if (items.length) return items;
  }
  return [];
}

function readChromeBookmarksFile(file: string): ImportedBookmark[] {
  const roots = (readJson(file) as { roots?: Record<string, ChromeBookmarkNode | undefined> }).roots ?? {};
  const convert = (node: ChromeBookmarkNode): ImportedBookmark | null => {
    const title = node.name ?? "";
    const createdAt = chromeTime(node.date_added);
    if (node.type === "url") {
      return typeof node.url === "string" && /^https?:/i.test(node.url)
        ? { kind: "bookmark", title, url: node.url, ...(createdAt ? { createdAt } : {}) }
        : null;
    }
    if (node.type === "folder") {
      const children = (node.children ?? []).map(convert).filter((child): child is ImportedBookmark => child !== null);
      return { kind: "folder", title, ...(createdAt ? { createdAt } : {}), children };
    }
    return null;
  };
  const bar = roots.bookmark_bar ? (roots.bookmark_bar.children ?? []).map(convert).filter((child): child is ImportedBookmark => child !== null) : [];
  const extras = ["other", "synced"].flatMap((key) => {
    const root = roots[key];
    if (!root) return [];
    const children = (root.children ?? []).map(convert).filter((child): child is ImportedBookmark => child !== null);
    return children.length ? [{ kind: "folder" as const, title: root.name ?? (key === "other" ? "其他书签" : "移动设备书签"), children }] : [];
  });
  return [...bar, ...extras];
}

/** Counts the pages and folders of a bookmark tree. */
export function countBookmarks(items: ImportedBookmark[]): { bookmarks: number; folders: number } {
  const result = { bookmarks: 0, folders: 0 };
  const walk = (nodes: ImportedBookmark[]) => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        result.folders++;
        walk(node.children);
      } else {
        result.bookmarks++;
      }
    }
  };
  walk(items);
  return result;
}

/**
 * The newest visits of the profile as history rows: one per distinct page, newest first, at most `limit`.
 * The database is copied before it is opened, because Chrome holds an exclusive lock while it runs;
 * the copy lives only for this call.
 */
export async function readChromeHistory(profileDir: string, limit: number): Promise<HistorySeed[]> {
  const source = join(profileDir, "History");
  if (!existsSync(source) || limit <= 0) return [];
  const dir = await mkdtemp(join(tmpdir(), HISTORY_COPY_PREFIX));
  try {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      if (existsSync(`${source}${suffix}`)) await copyFile(`${source}${suffix}`, join(dir, `History${suffix}`));
    }
    const db = new DatabaseSync(join(dir, "History"), { readOnly: true });
    try {
      // The raw value exceeds JavaScript's safe integer range; dividing in SQL yields milliseconds.
      const rows = db.prepare(
        "SELECT u.url AS url, u.title AS title, CAST(MAX(v.visit_time) / 1000 AS INTEGER) AS visit_ms FROM visits v JOIN urls u ON u.id = v.url WHERE u.url LIKE 'http://%' OR u.url LIKE 'https://%' GROUP BY u.id ORDER BY MAX(v.visit_time) DESC LIMIT ?",
      ).all(limit) as Array<{ url: string; title: string; visit_ms: number }>;
      // Only web pages become history, so the page filter runs in SQL before the limit applies.
      return rows.map((row) => ({ url: row.url, title: row.title ?? "", visitedAt: new Date(row.visit_ms + CHROME_EPOCH_OFFSET_MS).toISOString() }));
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Removes copies of Chrome databases an interrupted earlier run left in the temporary directory. */
export async function sweepHistoryCopies(): Promise<void> {
  for (const name of await readdir(tmpdir())) {
    if (name.startsWith(HISTORY_COPY_PREFIX) || name.startsWith(COOKIE_COPY_PREFIX)) await rm(join(tmpdir(), name), { recursive: true, force: true });
  }
}

/** A process killed between copying and reading leaves a copy behind; startup removes those. */
const HISTORY_COPY_PREFIX = "pibrowser-chrome-history-";

/** One decrypted cookie of the Chrome profile, ready to be written into the browser session. */
export interface ChromeCookieSeed {
  name: string;
  value: string;
  /** Chrome's `host_key`: a leading dot marks a cookie that is also sent to subdomains. */
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** Expiry in seconds since 1970; null for a session cookie. */
  expiresAt: number | null;
  sameSite: "unspecified" | "no_restriction" | "lax" | "strict";
}

/** How Chrome encrypts its cookie values, with the key material that opens them. */
export type ChromeCookieCipher =
  /** macOS: AES-128-CBC under the key derived from the "Chrome Safe Storage" keychain item. */
  | { scheme: "darwin-cbc"; key: Buffer }
  /** Windows: AES-256-GCM under the DPAPI-protected key in Local State `os_crypt.encrypted_key`. */
  | { scheme: "windows-gcm"; key: Buffer };

/** What became of the profile's cookies; `failed` ones have a value this reader cannot decrypt. */
export interface ChromeCookieRead {
  cookies: ChromeCookieSeed[];
  expired: number;
  failed: number;
  /** Cookies under Chrome's App-Bound Encryption (`v20`, Chrome 127+ on Windows): only Chrome itself can open them. */
  appBound: number;
}

/** The AES key Chrome derives on macOS from the keychain item "Chrome Safe Storage". */
export function deriveChromeCookieKey(keychainPassword: string): Buffer {
  return pbkdf2Sync(keychainPassword, "saltysalt", 1003, 16, "sha1");
}

/**
 * Decrypts one cookie value with the platform scheme. macOS uses AES-128-CBC under a fixed IV;
 * Windows uses AES-256-GCM with a 12-byte nonce and a 16-byte tag after the "v10" prefix. A "v20"
 * blob is App-Bound encrypted and cannot be opened with either legacy key.
 *
 * From Chrome 130 the Cookies database (version 24) prefixes the plaintext value with
 * SHA-256(host_key), so a decrypted value is only accepted when that digest matches `hostKey`
 * (and the digest is stripped). Older databases store the bare value.
 */
export function decryptChromeCookieValue(encrypted: Uint8Array, cipher: ChromeCookieCipher, hostKey?: string): string | null {
  const blob = Buffer.from(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength);
  const prefix = blob.subarray(0, 3).toString("latin1");
  let plain: Buffer;
  if (cipher.scheme === "darwin-cbc") {
    if (prefix !== "v10") return null;
    try {
      const decipher = createDecipheriv("aes-128-cbc", cipher.key, Buffer.alloc(16, 0x20));
      plain = Buffer.concat([decipher.update(blob.subarray(3)), decipher.final()]);
    } catch {
      return null;
    }
  } else {
    if (prefix !== "v10" || blob.length < 3 + 12 + 16) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", cipher.key, blob.subarray(3, 15));
      decipher.setAuthTag(blob.subarray(blob.length - 16));
      plain = Buffer.concat([decipher.update(blob.subarray(15, blob.length - 16)), decipher.final()]);
    } catch {
      return null;
    }
  }
  if (hostKey === undefined) return plain.toString("utf8");
  const digest = createHash("sha256").update(hostKey, "utf8").digest();
  if (plain.length < digest.length || !plain.subarray(0, digest.length).equals(digest)) return null;
  return plain.subarray(digest.length).toString("utf8");
}

/**
 * The profile's cookie database. Chrome 96+ keeps it under Network/Cookies; older profiles have it
 * at the profile root. The newer location wins when both exist.
 */
function cookieDatabasePath(profileDir: string): string | null {
  for (const candidate of [join(profileDir, "Network", "Cookies"), join(profileDir, "Cookies")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** How many cookies the profile holds, without reading any value or touching the keychain. */
export async function countChromeCookies(profileDir: string): Promise<number> {
  const database = cookieDatabasePath(profileDir);
  if (!database) return 0;
  return withCookieCopy(database, (db) => (db.prepare("SELECT count(*) AS count FROM cookies").get() as { count: number }).count);
}

/**
 * The profile's cookies with their values decrypted. The database is copied before it is opened,
 * because Chrome holds an exclusive lock while it runs; the copy lives only for this call. Expired
 * cookies are left out and only counted.
 */
export async function readChromeCookies(profileDir: string, cipher: ChromeCookieCipher): Promise<ChromeCookieRead> {
  const database = cookieDatabasePath(profileDir);
  if (!database) return { cookies: [], expired: 0, failed: 0, appBound: 0 };
  const nowSeconds = Date.now() / 1000;
  return withCookieCopy(database, (db) => {
    const rows = db.prepare(
      // `expires_utc` exceeds JavaScript's safe integer range; dividing in SQL yields whole seconds.
      "SELECT host_key, name, value, encrypted_value, path, CAST(expires_utc / 1000000 AS INTEGER) AS expires_s, has_expires, is_secure, is_httponly, samesite FROM cookies",
    ).all() as Array<{ host_key: string; name: string; value: string; encrypted_value: Uint8Array; path: string; expires_s: number; has_expires: number; is_secure: number; is_httponly: number; samesite: number }>;
    // Chrome 130 stores SHA-256(host_key) in front of each encrypted value once the database is version 24.
    let hostHashPrefixed = false;
    try {
      const versionRow = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: string | number } | undefined;
      hostHashPrefixed = Number(versionRow?.value ?? 0) >= 24;
    } catch {
      // Older or synthetic databases without the meta table keep the bare-value layout.
    }
    const result: ChromeCookieRead = { cookies: [], expired: 0, failed: 0, appBound: 0 };
    for (const row of rows) {
      // Zero or `has_expires` = 0 means a session cookie; otherwise `expires_s` counts from 1601.
      const expiresAt = row.has_expires && row.expires_s > 0 ? row.expires_s + CHROME_EPOCH_OFFSET_MS / 1000 : null;
      if (expiresAt !== null && expiresAt <= nowSeconds) {
        result.expired++;
        continue;
      }
      // Chrome on macOS always stores the value encrypted; the plain column only matters elsewhere.
      const encrypted = row.encrypted_value?.byteLength
        ? Buffer.from(row.encrypted_value.buffer, row.encrypted_value.byteOffset, row.encrypted_value.byteLength)
        : null;
      if (encrypted?.subarray(0, 3).toString("latin1") === "v20") {
        result.appBound++;
        continue;
      }
      const value = encrypted ? decryptChromeCookieValue(encrypted, cipher, hostHashPrefixed ? row.host_key : undefined) : row.value;
      if (value === null) {
        result.failed++;
        continue;
      }
      result.cookies.push({
        name: row.name,
        value,
        domain: row.host_key,
        path: row.path || "/",
        secure: row.is_secure === 1,
        httpOnly: row.is_httponly === 1,
        expiresAt,
        // "None" requires Secure; Chromium treats a "None" cookie without it as "Lax" when it reads one.
        sameSite: row.samesite === 0 && row.is_secure !== 1 ? "lax" : SAME_SITE[row.samesite] ?? "unspecified",
      });
    }
    return result;
  });
}

/** Chromium's `CookieSameSite` values as Electron names them. */
const SAME_SITE: Record<number, ChromeCookieSeed["sameSite"]> = { [-1]: "unspecified", 0: "no_restriction", 1: "lax", 2: "strict" };

/** Runs `read` against a temporary copy of the Cookies database and removes the copy afterwards. */
async function withCookieCopy<T>(source: string, read: (db: DatabaseSync) => T): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), COOKIE_COPY_PREFIX));
  try {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      if (existsSync(`${source}${suffix}`)) await copyFile(`${source}${suffix}`, join(dir, `Cookies${suffix}`));
    }
    const db = new DatabaseSync(join(dir, "Cookies"), { readOnly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A process killed between copying and reading leaves a copy behind; startup removes those. */
const COOKIE_COPY_PREFIX = "pibrowser-chrome-cookies-";

/** A manifest name with `__MSG_key__` tokens replaced from the bundle's default locale. */
function localizedName(manifest: { name?: string; default_locale?: string }, path: string): string | undefined {
  const name = manifest.name;
  if (!name) return undefined;
  if (!/^__MSG_[\w@]+__$/i.test(name) || !manifest.default_locale) return name;
  const key = name.slice(6, -2);
  try {
    const messages = readJson(join(path, "_locales", manifest.default_locale, "messages.json")) as Record<string, { message?: string }>;
    return messages[key]?.message ?? messages[key.toLowerCase()]?.message ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The profile's extensions with what the import can do with each: reinstall from the store, copy the
 * local directory, or leave it out and say why. Entries without files (uninstalled leftovers) are not listed.
 */
export function listChromeExtensions(profileDir: string): ChromeImportCandidate[] {
  const settings: Record<string, ChromeExtensionEntry> = {};
  for (const file of ["Preferences", "Secure Preferences"]) {
    const path = join(profileDir, file);
    if (!existsSync(path)) continue;
    try {
      Object.assign(settings, (readJson(path) as { extensions?: { settings?: Record<string, ChromeExtensionEntry> } }).extensions?.settings ?? {});
    } catch {
      // A file Chrome is rewriting right now is not valid JSON yet; the other file still counts.
    }
  }
  const result: ChromeImportCandidate[] = [];
  for (const [id, entry] of Object.entries(settings)) {
    // An entry without a location is what Chrome keeps after an uninstall; there is nothing to import.
    if (!EXTENSION_ID.test(id) || typeof entry.location !== "number") continue;
    // Disabled store extensions keep their `__MSG_` token in the preferences; the id reads better.
    const recordedName = entry.manifest?.name;
    const skipped = (reason: SkippedReason): ChromeImportCandidate => ({ id, name: recordedName && !/^__MSG_/i.test(recordedName) ? recordedName : id, status: "skipped", reason });
    if (!STORE_LOCATIONS.has(entry.location) && entry.location !== UNPACKED_LOCATION) {
      result.push(skipped("builtin"));
      continue;
    }
    if (Array.isArray(entry.disable_reasons) ? entry.disable_reasons.length > 0 : entry.state === 0) {
      result.push(skipped("disabled"));
      continue;
    }
    if (entry.manifest?.manifest_version === 2) {
      result.push(skipped("manifest-v2"));
      continue;
    }
    if (entry.location !== UNPACKED_LOCATION) {
      result.push(entry.from_webstore === true
        ? { id, name: skipped("unsupported").name, source: "store", status: "installable" }
        : skipped("unsupported"));
      continue;
    }
    // An unpacked extension is identified by its directory, and its name comes from that directory's manifest.
    const path = typeof entry.path === "string" && isDirectory(entry.path) ? entry.path : null;
    const manifest = path ? readUnpackedManifest(path) : null;
    if (!path || !manifest) {
      result.push(skipped("missing"));
      continue;
    }
    if (manifest.manifest_version === 2) {
      result.push({ id, name: localizedName(manifest, path) ?? id, status: "skipped", reason: "manifest-v2" });
      continue;
    }
    result.push({ id, name: localizedName(manifest, path) ?? entry.manifest?.name ?? id, source: "unpacked", path, status: "installable" });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

type SkippedReason = Extract<ChromeImportCandidate, { status: "skipped" }>["reason"];

/** Whether `path` names a directory; a missing, unreadable or looping path counts as absent so one
 * bad entry never fails the whole extension list. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The manifest of an unpacked extension directory, or null when the directory has no readable one. */
function readUnpackedManifest(path: string): { name?: string; default_locale?: string; manifest_version?: number } | null {
  try {
    return readJson(join(path, "manifest.json")) as { name?: string; default_locale?: string; manifest_version?: number };
  } catch {
    return null;
  }
}
