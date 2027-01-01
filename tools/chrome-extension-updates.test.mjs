import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);
const { compareExtensionVersions, extensionPermissionDiff, fetchStoreExtensionUpdates, runStoreExtensionUpdateTransaction } = await import("../apps/desktop/src/main/chrome-extension-updates.ts");

const INSTALLED = [{ id: "a".repeat(32), version: "1.2.3", permissions: ["tabs", "storage"] }];

test("Chrome versions compare all four numeric components and reject invalid values", () => {
  assert.equal(compareExtensionVersions("1.2.3", "1.2.3.0"), 0);
  assert.equal(compareExtensionVersions("1.2.3", "1.2.4"), -1);
  assert.equal(compareExtensionVersions("2.0", "1.9.9.9"), 1);
  assert.equal(compareExtensionVersions("1.0.0.1", "1"), 1);
  assert.throws(() => compareExtensionVersions("1.2-beta", "1.2.4"), /Invalid Chrome extension version/);
});

test("permission changes are explicit and sorted", () => {
  assert.deepEqual(extensionPermissionDiff(["tabs", "storage", "cookies"], ["storage", "scripting"]), {
    addedPermissions: ["scripting"], removedPermissions: ["cookies", "tabs"],
  });
});

test("official update responses become versioned updates and preserve the request boundary", async () => {
  let request;
  const other = "b".repeat(32);
  const updates = await fetchStoreExtensionUpdates([...INSTALLED, { id: other, version: "2.0.0", permissions: [] }], {
    chromeVersion: "145.0.0.0", platform: "win32", arch: "ia32",
    fetch: async (url, init) => {
      request = { url, init };
      return new Response(`)]}'\n${JSON.stringify({ response: { app: [
        { appid: INSTALLED[0].id, updatecheck: { status: "ok", manifest: { version: "1.3.0" } } },
        { appid: other, updatecheck: { status: "noupdate" } },
      ] } })}`, { status: 200 });
    },
  });
  assert.deepEqual(updates, [{ ...INSTALLED[0], version: "1.3.0", addedPermissions: [], removedPermissions: [] }]);
  assert.equal(request.url, "https://update.googleapis.com/service/update2/json");
  const body = JSON.parse(request.init.body);
  assert.deepEqual(body.request.os, { platform: "win", arch: "x86" });
  assert.deepEqual(body.request.app.map((app) => app.appid), [INSTALLED[0].id, other]);
});

test("update transport and payload failures are reported rather than silently disabling updates", async () => {
  await assert.rejects(fetchStoreExtensionUpdates(INSTALLED, { fetch: async () => new Response("no", { status: 503 }) }), /HTTP 503/);
  await assert.rejects(fetchStoreExtensionUpdates(INSTALLED, { fetch: async () => new Response("not json", { status: 200 }) }), /invalid prefix/);
  await assert.rejects(fetchStoreExtensionUpdates(INSTALLED, { fetch: async () => new Response(`)]}'\n{"response":{"app":{}}}`, { status: 200 }) }), /no app list/);
});

test("an enabled update keeps the old version until commit, then starts the new worker and cleans up", async () => {
  const events = [];
  const result = await runStoreExtensionUpdateTransaction({
    enabled: true, currentPath: "/old", nextPath: "/new",
    unload: (which) => events.push(`unload:${which}`),
    load: async (path) => { events.push(`load:${path}`); return path; },
    commit: async () => events.push("commit"),
    start: async (path) => events.push(`start:${path}`),
    cleanupCurrent: async () => events.push("cleanup:/old"),
  });
  assert.equal(result, "/new");
  assert.deepEqual(events, ["unload:current", "load:/new", "commit", "start:/new", "cleanup:/old"]);
});

test("a new-bundle load failure restores the old bundle and never commits or deletes it", async () => {
  const events = [];
  await assert.rejects(runStoreExtensionUpdateTransaction({
    enabled: true, currentPath: "/old", nextPath: "/new",
    unload: (which) => events.push(`unload:${which}`),
    load: async (path) => { events.push(`load:${path}`); if (path === "/new") throw new Error("bad bundle"); return path; },
    commit: async () => events.push("commit"),
    start: async (path) => events.push(`start:${path}`),
    cleanupCurrent: async () => events.push("cleanup"),
  }), /bad bundle/);
  assert.deepEqual(events, ["unload:current", "load:/new", "load:/old", "start:/old"]);
});

test("a registry commit failure unloads the new bundle and rolls back to the old one", async () => {
  const events = [];
  await assert.rejects(runStoreExtensionUpdateTransaction({
    enabled: true, currentPath: "/old", nextPath: "/new",
    unload: (which) => events.push(`unload:${which}`),
    load: async (path) => { events.push(`load:${path}`); return path; },
    commit: async () => { events.push("commit"); throw new Error("disk full"); },
    start: async (path) => events.push(`start:${path}`),
    cleanupCurrent: async () => events.push("cleanup"),
  }), /disk full/);
  assert.deepEqual(events, ["unload:current", "load:/new", "commit", "unload:next", "load:/old", "start:/old"]);
});

test("a disabled update commits without loading or running either version", async () => {
  const events = [];
  await runStoreExtensionUpdateTransaction({
    enabled: false, currentPath: "/old", nextPath: "/new",
    unload: (which) => events.push(`unload:${which}`),
    load: async (path) => { events.push(`load:${path}`); return path; },
    commit: async () => events.push("commit"),
    start: async () => events.push("start"),
    cleanupCurrent: async () => events.push("cleanup"),
  });
  assert.deepEqual(events, ["commit", "cleanup"]);
});
