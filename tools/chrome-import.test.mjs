// The Chrome import reads a profile without touching it: profiles, bookmarks, history (through a
// temporary copy of the locked database) and extensions are classified, and the service turns them
// into a report through the stores and the extension host. Run with: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const reader = await import("../apps/desktop/src/main/chrome-import.ts");
const { ChromeImportService, HISTORY_IMPORT_LIMIT } = await import("../apps/desktop/src/main/chrome-import-service.ts");
const { BookmarkStore } = await import("../apps/desktop/src/main/bookmarks.ts");
const { HistoryStore } = await import("../apps/desktop/src/main/history-store.ts");

const CHROME_EPOCH_MS = Date.UTC(1601, 0, 1);
/** The keychain password of the synthetic profile; real ones come from the user's keychain. */
const KEYCHAIN_PASSWORD = "test-password";
/** Encrypts the way Chrome does on macOS, so the reader is tested against real ciphertext. */
function encrypt(value) {
  const cipher = createCipheriv("aes-128-cbc", reader.deriveChromeCookieKey(KEYCHAIN_PASSWORD), Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from("v10"), cipher.update(value, "utf8"), cipher.final()]);
}
const COOKIES_SCHEMA = "CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, last_access_utc INTEGER, has_expires INTEGER, is_persistent INTEGER, priority INTEGER, samesite INTEGER, source_scheme INTEGER, source_port INTEGER, last_update_utc INTEGER, source_type INTEGER, has_cross_site_ancestor INTEGER);";
const ID = (letter) => letter.repeat(32);
const macCipher = () => ({ scheme: "darwin-cbc", key: reader.deriveChromeCookieKey(KEYCHAIN_PASSWORD) });

/** A Chrome user data directory with two profiles; only Default holds data. */
function chromeDir() {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-chrome-import-"));
  const profile = join(dir, "Default");
  mkdirSync(profile);
  mkdirSync(join(dir, "Profile 1"));
  writeFileSync(join(dir, "Local State"), JSON.stringify({ profile: { last_used: "Default", info_cache: { Default: { name: "用户 1" }, "Profile 1": { name: "工作" } } } }));
  const date = (day) => String((Date.UTC(2026, 0, day) - CHROME_EPOCH_MS) * 1000);
  writeFileSync(join(profile, "Bookmarks"), JSON.stringify({
    roots: {
      bookmark_bar: { name: "书签栏", children: [
        { type: "url", name: "Bar", url: "https://bar.example/", date_added: date(2) },
        { type: "folder", name: "News", date_added: date(1), children: [{ type: "url", name: "Nested", url: "javascript:alert(1)" }, { type: "url", name: "Nested ok", url: "https://nested.example/" }] },
      ] },
      other: { name: "其他书签", children: [{ type: "url", name: "Other", url: "https://other.example/" }] },
      synced: { name: "移动设备书签", children: [] },
    },
  }));
  const db = new DatabaseSync(join(profile, "History"));
  db.exec("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT); CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER);");
  for (const [id, url, title] of [[1, "https://a.example/", "A"], [2, "https://b.example/", "B"], [3, "file:///tmp/x", "File"]]) {
    db.prepare("INSERT INTO urls VALUES (?, ?, ?)").run(id, url, title);
  }
  for (const [id, url, day] of [[1, 1, 3], [2, 2, 5], [3, 1, 4], [4, 3, 6]]) {
    db.prepare("INSERT INTO visits VALUES (?, ?, ?)").run(id, url, (Date.UTC(2026, 0, day) - CHROME_EPOCH_MS) * 1000);
  }
  db.close();
  mkdirSync(join(profile, "Network"));
  const cookies = new DatabaseSync(join(profile, "Network", "Cookies"));
  cookies.exec("CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, last_access_utc INTEGER, has_expires INTEGER, is_persistent INTEGER, priority INTEGER, samesite INTEGER, source_scheme INTEGER, source_port INTEGER, last_update_utc INTEGER, source_type INTEGER, has_cross_site_ancestor INTEGER);");
  const insert = cookies.prepare("INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, has_expires, is_secure, is_httponly, samesite) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?)");
  const future = (Date.UTC(2999, 0, 1) - CHROME_EPOCH_MS) * 1000;
  const past = (Date.UTC(2000, 0, 1) - CHROME_EPOCH_MS) * 1000;
  insert.run(".example.com", "sid", encrypt("session-value"), "/", future, 1, 1, 1, 1);
  insert.run("host.example", "theme", encrypt("dark"), "/", 0, 0, 0, 0, -1);
  insert.run("gone.example", "old", encrypt("stale"), "/", past, 1, 0, 0, 0);
  insert.run("odd.example", "raw", encrypt("v10-looking"), "/", future, 1, 0, 0, 2);
  cookies.prepare("UPDATE cookies SET encrypted_value = ? WHERE name = 'raw'").run(Buffer.concat([Buffer.from("v11"), encrypt("x").subarray(3)]));
  cookies.close();
  const unpacked = join(dir, "unpacked-extension");
  mkdirSync(join(unpacked, "_locales", "en"), { recursive: true });
  writeFileSync(join(unpacked, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "__MSG_name__", default_locale: "en" }));
  writeFileSync(join(unpacked, "_locales", "en", "messages.json"), JSON.stringify({ name: { message: "Local tool" } }));
  writeFileSync(join(profile, "Secure Preferences"), JSON.stringify({ extensions: { settings: {
    [ID("a")]: { location: 1, from_webstore: true, manifest: { name: "Store ext", manifest_version: 3 } },
    [ID("b")]: { location: 1, from_webstore: true, disable_reasons: [1], manifest: { name: "Disabled ext", manifest_version: 3 } },
    [ID("c")]: { location: 5, manifest: { name: "Built-in", manifest_version: 3 } },
    [ID("d")]: { location: 4, path: unpacked },
    [ID("e")]: { location: 4, path: join(dir, "gone") },
    [ID("f")]: { location: 1, from_webstore: true, manifest: { name: "Old ext", manifest_version: 2 } },
    [ID("g")]: { manifest: { name: "Uninstalled leftover" } },
  } } }));
  return dir;
}

test("profiles come from Local State and an absent Chrome is reported as not installed", () => {
  const dir = chromeDir();
  assert.deepEqual(reader.listChromeProfiles(dir), { profiles: [{ id: "Default", name: "用户 1" }, { id: "Profile 1", name: "工作" }], lastProfile: "Default" });
  assert.equal(reader.chromeUserDataDir(join(dir, "missing"), "darwin"), null);
  assert.equal(reader.chromeUserDataDir(dir, "win32", {}), null);
});

test("Windows Chrome discovery follows a redirected LOCALAPPDATA directory", () => {
  const root = mkdtempSync(join(tmpdir(), "pibrowser-chrome-redirect-"));
  try {
    const local = join(root, "redirected-local");
    const userData = join(local, "Google", "Chrome", "User Data");
    mkdirSync(userData, { recursive: true });
    writeFileSync(join(userData, "Local State"), "{}");
    assert.equal(reader.chromeUserDataDir(join(root, "unused-home"), "win32", { LOCALAPPDATA: local }), userData);
    assert.equal(reader.chromeUserDataDir(join(root, "unused-home"), "win32", {}), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bookmarks keep the bar at the root and other folders as folders, dropping non-http pages", () => {
  const tree = reader.readChromeBookmarks(join(chromeDir(), "Default"));
  assert.deepEqual(tree.map((item) => item.kind === "folder" ? `folder:${item.title}` : item.url), [
    "https://bar.example/", "folder:News", "folder:其他书签",
  ]);
  const news = tree[1];
  assert.equal(news.createdAt, new Date(Date.UTC(2026, 0, 1)).toISOString());
  assert.deepEqual(news.children.map((child) => child.url), ["https://nested.example/"]);
  assert.deepEqual(reader.countBookmarks(tree), { bookmarks: 3, folders: 2 });
  assert.deepEqual(reader.readChromeBookmarks(join(chromeDir(), "Profile 1")), []);
});

test("account bookmarks are read when a signed-in profile has no local Bookmarks file", () => {
  const profile = join(mkdtempSync(join(tmpdir(), "pibrowser-chrome-account-")), "Default");
  mkdirSync(profile);
  writeFileSync(join(profile, "AccountBookmarks"), JSON.stringify({
    roots: {
      bookmark_bar: { children: [] },
      other: { name: "其他书签", children: [{ type: "url", name: "Saved", url: "https://saved.example/" }] },
      synced: { children: [] },
    },
  }));
  const tree = reader.readChromeBookmarks(profile);
  assert.deepEqual(tree.map((item) => item.kind === "folder" ? `folder:${item.title}` : item.url), ["folder:其他书签"]);
  assert.deepEqual(reader.countBookmarks(tree), { bookmarks: 1, folders: 1 });
  // A local Bookmarks tree still wins when the profile has one.
  writeFileSync(join(profile, "Bookmarks"), JSON.stringify({ roots: { bookmark_bar: { children: [{ type: "url", name: "Local", url: "https://local.example/" }] } } }));
  assert.deepEqual(reader.readChromeBookmarks(profile).map((item) => item.url), ["https://local.example/"]);
});

test("history is read from a copy: distinct http pages, newest first, capped, and the copy is removed", async () => {
  const before = new Set(readdirSync(tmpdir()));
  const rows = await reader.readChromeHistory(join(chromeDir(), "Default"), 10);
  assert.deepEqual(rows.map((row) => row.url), ["https://b.example/", "https://a.example/"]);
  assert.equal(rows[0].visitedAt, new Date(Date.UTC(2026, 0, 5)).toISOString());
  assert.equal((await reader.readChromeHistory(join(chromeDir(), "Default"), 1)).length, 1);
  assert.deepEqual(await reader.readChromeHistory(join(chromeDir(), "Profile 1"), 10), []);
  const created = readdirSync(tmpdir()).filter((name) => !before.has(name));
  assert.equal(created.some((name) => name.startsWith("pibrowser-chrome-history-")), false);
});

test("extensions are classified by location, state, manifest version and files", () => {
  const list = reader.listChromeExtensions(join(chromeDir(), "Default"));
  const byId = Object.fromEntries(list.map((entry) => [entry.id[0], entry]));
  assert.deepEqual(byId.a, { id: ID("a"), name: "Store ext", source: "store", status: "installable" });
  assert.equal(byId.b.reason, "disabled");
  assert.equal(byId.c.reason, "builtin");
  assert.equal(byId.d.name, "Local tool");
  assert.equal(byId.d.source, "unpacked");
  assert.equal(byId.e.reason, "missing");
  assert.equal(byId.f.reason, "manifest-v2");
  assert.equal("g" in byId, false);
  // Listed by name, so the report reads the same way on every run.
  assert.equal(list.map((entry) => entry.name)[0], "Built-in");
});

test("cookies are decrypted through the derived key, with expired and unreadable ones left out", async () => {
  const profile = join(chromeDir(), "Default");
  assert.equal(await reader.countChromeCookies(profile), 4);
  assert.equal(await reader.countChromeCookies(join(chromeDir(), "Profile 1")), 0);
  const key = macCipher();
  const read = await reader.readChromeCookies(profile, key);
  assert.deepEqual([read.cookies.length, read.expired, read.failed, read.appBound], [2, 1, 1, 0]);
  assert.deepEqual(read.cookies[0], { name: "sid", value: "session-value", domain: ".example.com", path: "/", secure: true, httpOnly: true, expiresAt: Date.UTC(2999, 0, 1) / 1000, sameSite: "lax" });
  assert.deepEqual([read.cookies[1].domain, read.cookies[1].expiresAt, read.cookies[1].sameSite], ["host.example", null, "unspecified"]);
  assert.equal(reader.decryptChromeCookieValue(Buffer.from("v11abc"), key), null);
  assert.deepEqual(await reader.readChromeCookies(join(chromeDir(), "Profile 1"), key), { cookies: [], expired: 0, failed: 0, appBound: 0 });
});

test("version 24 cookies require and strip the SHA-256(host_key) value prefix", async () => {
  const profile = join(mkdtempSync(join(tmpdir(), "pibrowser-chrome-v24-")), "Default");
  mkdirSync(join(profile, "Network"), { recursive: true });
  const db = new DatabaseSync(join(profile, "Network", "Cookies"));
  db.exec(COOKIES_SCHEMA);
  db.exec("CREATE TABLE meta (key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '24');");
  const key = macCipher();
  const encryptFor = (host) => {
    const cipher = createCipheriv("aes-128-cbc", key.key, Buffer.alloc(16, 0x20));
    const digest = createHash("sha256").update(host, "utf8").digest();
    return Buffer.concat([Buffer.from("v10"), cipher.update(Buffer.concat([digest, Buffer.from("v24-value", "utf8")])), cipher.final()]);
  };
  const future = (Date.UTC(2999, 0, 1) - CHROME_EPOCH_MS) * 1000;
  const insert = db.prepare("INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, has_expires, is_secure, is_httponly, samesite) VALUES (?, ?, '', ?, '/', ?, 1, 0, 0, -1)");
  insert.run("good.example", "sid", encryptFor("good.example"), future);
  insert.run("bad.example", "sid", encryptFor("other.example"), future);
  db.close();
  const read = await reader.readChromeCookies(profile, key);
  assert.deepEqual([read.cookies.length, read.failed], [1, 1]);
  assert.deepEqual(read.cookies.map((cookie) => [cookie.domain, cookie.name, cookie.value]), [["good.example", "sid", "v24-value"]]);
  assert.equal(reader.decryptChromeCookieValue(encryptFor("good.example"), key, "good.example"), "v24-value");
  assert.equal(reader.decryptChromeCookieValue(encryptFor("good.example"), key, "bad.example"), null);
});

test("windows cookies decrypt AES-256-GCM v10 and count app-bound v20 separately", async () => {
  const profile = join(mkdtempSync(join(tmpdir(), "pibrowser-chrome-win-")), "Default");
  mkdirSync(join(profile, "Network"), { recursive: true });
  const key = randomBytes(32);
  const cipher = { scheme: "windows-gcm", key };
  const db = new DatabaseSync(join(profile, "Network", "Cookies"));
  db.exec(COOKIES_SCHEMA);
  const future = (Date.UTC(2999, 0, 1) - CHROME_EPOCH_MS) * 1000;
  const insert = db.prepare("INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, has_expires, is_secure, is_httponly, samesite) VALUES (?, ?, ?, ?, '/', ?, 1, 0, 0, -1)");
  const nonce = randomBytes(12);
  const gcm = createCipheriv("aes-256-gcm", key, nonce);
  const sealed = Buffer.concat([Buffer.from("v10"), nonce, gcm.update("chrome-win", "utf8"), gcm.final(), gcm.getAuthTag()]);
  insert.run("win.example", "sid", "", sealed, future);
  insert.run("bound.example", "abe", "", Buffer.concat([Buffer.from("v20"), randomBytes(12), randomBytes(24)]), future);
  insert.run("plain.example", "plain", "light", Buffer.alloc(0), future);
  db.close();
  assert.equal(await reader.countChromeCookies(profile), 3);
  const read = await reader.readChromeCookies(profile, cipher);
  assert.deepEqual([read.cookies.length, read.expired, read.failed, read.appBound], [2, 0, 0, 1]);
  assert.deepEqual(read.cookies.map((cookie) => [cookie.domain, cookie.name, cookie.value]).sort(), [["plain.example", "plain", "light"], ["win.example", "sid", "chrome-win"]]);
  assert.equal(reader.decryptChromeCookieValue(Buffer.concat([Buffer.from("v20"), randomBytes(28)]), cipher), null);
  const tampered = Buffer.from(sealed);
  tampered[tampered.length - 1] ^= 1;
  assert.equal(reader.decryptChromeCookieValue(tampered, cipher), null);
});

/** Protects a blob for the current Windows user the way Chrome wraps its Local State key. */
function protectWithDpapi(data) {
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String('${data.toString("base64")}'); $p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($p))`;
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 30_000 });
  return Buffer.from(out.trim(), "base64");
}

test("windows reads Chrome's legacy Local State cookie key through DPAPI", { skip: process.platform !== "win32" }, async () => {
  const { readChromeCookieKey } = await import("../apps/desktop/src/main/chrome-keychain.ts");
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-chrome-state-"));
  const key = randomBytes(32);
  writeFileSync(join(dir, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: Buffer.concat([Buffer.from("DPAPI"), protectWithDpapi(key)]).toString("base64") } }));
  assert.deepEqual(await readChromeCookieKey(dir), { scheme: "windows-gcm", key });
  writeFileSync(join(dir, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: Buffer.concat([Buffer.from("DPAPI"), randomBytes(24)]).toString("base64") } }));
  await assert.rejects(() => readChromeCookieKey(dir), /DPAPI/);
});

test("the import service reports app-bound cookies separately from decryption failures", async () => {
  const chrome = chromeDir();
  const db = new DatabaseSync(join(chrome, "Default", "Network", "Cookies"));
  db.exec("DELETE FROM cookies;");
  const future = (Date.UTC(2999, 0, 1) - CHROME_EPOCH_MS) * 1000;
  db.prepare("INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, has_expires, is_secure, is_httponly, samesite) VALUES (?, ?, '', ?, '/', ?, 1, 1, 1, 1)").run("bound.example", "abe", Buffer.concat([Buffer.from("v20"), randomBytes(12), randomBytes(24)]), future);
  db.close();
  let wrote = 0;
  const service = new ChromeImportService({
    chromeUserDataDir: () => chrome,
    bookmarks: new BookmarkStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))),
    history: new HistoryStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))),
    extensionHost: async () => { throw new Error("unused"); },
    cookieKey: async () => ({ scheme: "windows-gcm", key: randomBytes(32) }),
    setCookie: async () => { wrote++; },
    settings: () => ({ chromeImportPromptDismissed: true, lastChromeImport: null }),
    saveSettings: () => {},
  });
  const report = await service.run({}, "Default", { bookmarks: false, history: false, cookies: true, extensions: false });
  assert.deepEqual(report.cookies, { added: 0, expired: 0, failed: 0, appBound: 1 });
  assert.equal(wrote, 0);
});

test("a legacy cookie database at the profile root is still read when Network/Cookies is absent", async () => {
  const profile = join(mkdtempSync(join(tmpdir(), "pibrowser-chrome-legacy-")), "Default");
  mkdirSync(profile);
  const db = new DatabaseSync(join(profile, "Cookies"));
  db.exec("CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, last_access_utc INTEGER, has_expires INTEGER, is_persistent INTEGER, priority INTEGER, samesite INTEGER, source_scheme INTEGER, source_port INTEGER, last_update_utc INTEGER, source_type INTEGER, has_cross_site_ancestor INTEGER);");
  db.prepare("INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, has_expires, is_secure, is_httponly, samesite) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?)").run("legacy.example", "sid", encrypt("legacy-value"), "/", 0, 0, 0, 0, -1);
  db.close();
  const key = macCipher();
  assert.equal(await reader.countChromeCookies(profile), 1);
  const read = await reader.readChromeCookies(profile, key);
  assert.deepEqual(read.cookies.map((cookie) => [cookie.domain, cookie.name, cookie.value]), [["legacy.example", "sid", "legacy-value"]]);
  // When both locations exist, the newer Network/Cookies database is the one read.
  const dir = chromeDir();
  const older = new DatabaseSync(join(dir, "Default", "Cookies"));
  older.exec("CREATE TABLE cookies (host_key TEXT);");
  older.close();
  assert.equal(await reader.countChromeCookies(join(dir, "Default")), 4);
});

test("the service previews, imports through the stores and host, and records the outcome", async () => {
  const chrome = chromeDir();
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-import-service-"));
  const bookmarks = new BookmarkStore(userData);
  const history = new HistoryStore(userData);
  let settings = { chromeImportPromptDismissed: false, lastChromeImport: null };
  const calls = [];
  const host = {
    view: async () => ({ entries: [{ id: ID("z") }] }),
    installFromStore: async (_owner, id) => { calls.push(`store:${id[0]}`); return id !== ID("a") ; },
    installUnpacked: async (_owner, path) => { calls.push(`unpacked:${path}`); throw new Error("disk full"); },
  };
  const service = new ChromeImportService({
    chromeUserDataDir: () => chrome,
    bookmarks,
    history,
    extensionHost: async () => host,
    cookieKey: async () => macCipher(),
    setCookie: async (cookie) => { if (cookie.domain === "host.example") throw new Error("rejected"); calls.push(`cookie:${cookie.domain}`); },
    settings: () => settings,
    saveSettings: (next) => { settings = next; },
  });
  assert.equal(service.promptPending(), true);
  const preview = await service.preview("Default");
  assert.deepEqual([preview.bookmarks, preview.folders, preview.history], [3, 2, 2]);
  assert.equal(preview.extensions.length, 6);
  assert.equal(preview.cookies, 4);

  const report = await service.run({}, "Default", { bookmarks: true, history: true, cookies: true, extensions: true });
  // One cookie could not be decrypted and one was rejected by the session; both are counted.
  assert.deepEqual(report.cookies, { added: 1, expired: 1, failed: 2 });
  assert.deepEqual(report.bookmarks, { added: 3, folders: 2, skipped: 0 });
  assert.deepEqual(report.history, { added: 2 });
  // Skipped extensions are reported too, so the user can see why each was left out.
  assert.deepEqual(report.extensions.map((entry) => [entry.id[0], entry.status]), [["c", "skipped"], ["b", "skipped"], ["e", "skipped"], ["d", "failed"], ["f", "skipped"], ["a", "cancelled"]]);
  assert.deepEqual(report.extensions.filter((entry) => entry.status === "skipped").map((entry) => entry.reason), ["builtin", "disabled", "missing", "manifest-v2"]);
  assert.equal(report.extensions.find((entry) => entry.status === "failed").error, "disk full");
  // Extensions are handled by name order; the cancelled store extension still lets the next one start.
  assert.deepEqual(calls, ["cookie:.example.com", `unpacked:${join(chrome, "unpacked-extension")}`, "store:a"]);
  assert.equal(bookmarks.list().filter((entry) => entry.kind === "folder").length, 2);
  assert.equal(history.list().length, 2);
  assert.equal(settings.chromeImportPromptDismissed, true);
  assert.equal(settings.lastChromeImport.profileName, "用户 1");
  assert.equal(service.promptPending(), false);

  // A second import adds nothing; extensions the host already lists are not offered again.
  const again = await service.run({}, "Default", { bookmarks: true, history: true, extensions: true });
  assert.deepEqual(again.bookmarks, { added: 0, folders: 0, skipped: 3 });
  assert.deepEqual(again.history, { added: 0 });
  assert.deepEqual(again.extensions.filter((entry) => entry.status !== "skipped").map((entry) => [entry.id[0], entry.status]), [["d", "failed"], ["a", "cancelled"]]);
  const listed = await new ChromeImportService({
    chromeUserDataDir: () => chrome, bookmarks, history, settings: () => settings, saveSettings: () => {},
    extensionHost: async () => ({ ...host, view: async () => ({ entries: [{ id: ID("a") }] }) }),
    cookieKey: async () => null,
    setCookie: async () => {},
  }).run({}, "Default", { bookmarks: false, history: false, cookies: false, extensions: true });
  assert.deepEqual(listed.extensions.filter((entry) => entry.id === ID("a")).map((entry) => entry.status), ["already-installed"]);

  await assert.rejects(service.preview("Profile 2"), /未找到该 Chrome 配置文件/);
  assert.equal(HISTORY_IMPORT_LIMIT, 500);
  assert.equal(existsSync(join(userData, "history.json")), true);
});

test("declining the first-launch offer persists it once", async () => {
  let settings = { chromeImportPromptDismissed: false, lastChromeImport: null };
  let saves = 0;
  const service = new ChromeImportService({
    chromeUserDataDir: () => null,
    bookmarks: new BookmarkStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))),
    history: new HistoryStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))),
    extensionHost: async () => { throw new Error("unused"); },
    settings: () => settings,
    saveSettings: (next) => { saves++; settings = next; },
  });
  assert.equal(service.promptPending(), false);
  // Without the keychain key the logins are reported as unreadable, not silently skipped.
  const denied = new ChromeImportService({
    chromeUserDataDir: () => chromeDir(), bookmarks: new BookmarkStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))), history: new HistoryStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))),
    extensionHost: async () => { throw new Error("unused"); }, settings: () => settings, saveSettings: () => {},
    cookieKey: async () => { throw new Error("未获得钥匙串授权，无法导入登录状态"); }, setCookie: async () => {},
  });
  const report = await denied.run({}, "Default", { bookmarks: false, history: false, cookies: true, extensions: false });
  assert.deepEqual(report.cookies, { added: 0, expired: 0, failed: 0, error: "未获得钥匙串授权，无法导入登录状态" });
  assert.deepEqual(service.scan(), { profiles: [], lastProfile: null });
  service.dismissPrompt();
  service.dismissPrompt();
  assert.equal(saves, 1);
  assert.equal(settings.chromeImportPromptDismissed, true);
});

test("preview keeps the readable kinds when the cookie database cannot be copied", async () => {
  const chrome = chromeDir();
  // Chrome on Windows keeps Network/Cookies locked while it runs; a directory at that path makes
  // the copy fail on every platform, standing in for the lock.
  const cookies = join(chrome, "Default", "Network", "Cookies");
  rmSync(cookies, { force: true });
  mkdirSync(cookies);
  const service = new ChromeImportService({
    chromeUserDataDir: () => chrome,
    bookmarks: new BookmarkStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))),
    history: new HistoryStore(mkdtempSync(join(tmpdir(), "pibrowser-import-"))),
    extensionHost: async () => { throw new Error("unused"); },
    settings: () => ({ chromeImportPromptDismissed: true, lastChromeImport: null }),
    saveSettings: () => {},
  });
  const preview = await service.preview("Default");
  assert.deepEqual([preview.bookmarks, preview.folders, preview.history, preview.cookies], [3, 2, 2, 0]);
  assert.equal(preview.extensions.length, 6);
});
