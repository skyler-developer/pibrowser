// Project registry behavior: canonical-directory validation, stable ids, recency, persistence,
// bounded history, serialized mutations and the reveal-root boundary. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

// project-store's own relative imports are extensionless (the app bundler resolves them); plain
// Node needs the hook to retry with a .ts suffix.
register("./ts-resolve.mjs", import.meta.url);
const { ProjectStore, MAX_PROJECTS, allowedRevealPath } = await import("../apps/desktop/src/main/project-store.ts");

function directories() {
  const root = mkdtempSync(join(tmpdir(), "pibrowser-projects-test-"));
  const userData = join(root, "user-data");
  const a = join(root, "alpha");
  const b = join(root, "beta");
  mkdirSync(a);
  mkdirSync(b);
  return { root, userData, a, b };
}

test("opening a directory selects it, persists it and reuses its id on reopen", async () => {
  const { userData, a, b } = directories();
  const store = new ProjectStore(userData);
  assert.deepEqual(store.view(), { selectedProjectId: null, projects: [] });

  const first = await store.open(a);
  assert.equal(first.selectedProjectId, first.projects[0].id);
  assert.equal(first.projects[0].name, "alpha");
  assert.equal(first.projects[0].path, realpathSync(a));

  await store.open(b);
  const reopened = await store.open(a);
  assert.equal(reopened.projects.length, 2);
  assert.equal(reopened.projects[0].id, first.projects[0].id);
  assert.equal(reopened.projects[0].name, "alpha");
  assert.equal(reopened.selectedProjectId, first.projects[0].id);

  const restored = new ProjectStore(userData);
  assert.deepEqual(restored.view(), reopened);
});

test("resolve validates a prompt id without changing the default or recent order", async () => {
  const { userData, a, b } = directories();
  const store = new ProjectStore(userData);
  const alpha = (await store.open(a)).projects[0];
  const before = await store.open(b);
  const resolved = await store.resolve(alpha.id);
  assert.equal(resolved.path, realpathSync(a));
  assert.deepEqual(store.view(), before);
  await assert.rejects(() => store.resolve("missing"), /项目已不在列表中/u);
});

test("selecting no project persists the fallback and invalid directories fail loudly", async () => {
  const { root, userData, a } = directories();
  const store = new ProjectStore(userData);
  await store.open(a);
  const cleared = await store.select(null);
  assert.equal(cleared.selectedProjectId, null);
  assert.equal(cleared.projects.length, 1, "clearing the default does not delete recent projects");
  assert.equal(new ProjectStore(userData).view().selectedProjectId, null);
  await assert.rejects(() => store.open(join(root, "missing")), /项目目录不存在或不可用/u);
  const file = join(root, "plain.txt");
  writeFileSync(file, "not a directory");
  await assert.rejects(() => store.open(file), /项目目录不存在或不可用/u);
});

test("mutations are serialized and recents are bounded", async () => {
  const { root, userData, a, b } = directories();
  const store = new ProjectStore(userData);
  const [alphaOpened] = await Promise.all([store.open(a), store.open(b)]);
  const alpha = alphaOpened.projects[0];
  assert.equal(store.view().projects[0].name, "beta", "the later request wins regardless of realpath timing");

  for (let index = 0; index <= MAX_PROJECTS; index += 1) {
    const directory = join(root, `project-${index}`);
    mkdirSync(directory);
    await store.open(directory);
  }
  const view = store.view();
  assert.equal(view.projects.length, MAX_PROJECTS);
  assert.equal(view.projects[0].name, `project-${MAX_PROJECTS}`);
  assert.equal(view.selectedProjectId, view.projects[0].id);
  await assert.rejects(() => store.resolve(alpha.id), /项目已不在列表中/u);
  const restored = await store.restore({ id: alpha.id, name: alpha.name, path: alpha.path });
  assert.equal(restored.id, alpha.id);
  assert.equal((await store.resolve(alpha.id)).path, realpathSync(a));
  assert.equal(store.view().selectedProjectId, view.selectedProjectId, "history restoration does not change the default project");
});

test("reveal accepts only the delivery root or registered project directories", async () => {
  const { root, a, b } = directories();
  const delivery = join(root, "delivery");
  mkdirSync(delivery);
  const roots = [delivery, a];
  assert.notEqual(await allowedRevealPath(join(delivery, "report.md"), roots), null);
  assert.notEqual(await allowedRevealPath(join(a, "nested", "table.xlsx"), roots), null);
  assert.notEqual(await allowedRevealPath(join(a, "..inside-name"), roots), null, "an inside name may begin with dots");
  assert.equal(await allowedRevealPath(join(b, "secret.txt"), roots), null);
  assert.equal(await allowedRevealPath(`${a}-sibling/file.txt`, roots), null);
  assert.equal(await allowedRevealPath(join(a, "..", "beta", "secret.txt"), roots), null);

  // A symlink inside a project must not let the renderer reveal a file outside the roots.
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "secret");
  let fileLink = true;
  try {
    symlinkSync(outside, join(a, "link.txt"));
  } catch (error) {
    // Standard Windows users may only create junctions. Still exercise a real file across the boundary.
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    fileLink = false;
    writeFileSync(join(b, "secret.txt"), "secret");
  }
  if (fileLink) assert.equal(await allowedRevealPath(join(a, "link.txt"), roots), null);
  symlinkSync(b, join(a, "linked-dir"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(await allowedRevealPath(join(a, "linked-dir", "secret.txt"), roots), null);
});

test("resolve waits for a pending removal instead of accepting the id", async () => {
  const { userData, a } = directories();
  const store = new ProjectStore(userData);
  const alpha = (await store.open(a)).projects[0];
  const removal = store.remove(alpha.id);
  await assert.rejects(() => store.resolve(alpha.id), /项目已不在列表中/u);
  await removal;
});

test("pins stay in the recent order, removal hides the project and picking the folder again revives its id", async () => {
  const { userData, a, b } = directories();
  const store = new ProjectStore(userData);
  const alpha = (await store.open(a)).projects[0];
  const betaView = await store.open(b);
  const beta = betaView.projects[0];
  const alphaEntry = betaView.projects.find((project) => project.id === alpha.id);
  assert.equal(alphaEntry.pinned, false);
  assert.ok(alphaEntry.addedAt.length > 0);

  const pinned = await store.setPinned(alpha.id, true);
  assert.deepEqual(pinned.projects.map((project) => project.id), [beta.id, alpha.id], "pinning does not change the recent order");
  assert.equal(pinned.projects.find((project) => project.id === alpha.id).pinned, true);
  const reopened = await store.open(a);
  const reopenedAlpha = reopened.projects.find((project) => project.id === alpha.id);
  assert.equal(reopenedAlpha.pinned, true, "reopening keeps the pin");
  assert.equal(reopenedAlpha.addedAt, alphaEntry.addedAt, "reopening keeps addedAt");

  const removed = await store.remove(alpha.id);
  assert.equal(removed.selectedProjectId, null, "removing the selected project clears the default");
  assert.deepEqual(removed.projects.map((project) => project.id), [beta.id]);
  assert.equal(removed.projects.some((project) => project.id === alpha.id), false);
  await assert.rejects(() => store.resolve(alpha.id), /项目已不在列表中/u);
  assert.equal(store.directories().includes(realpathSync(a)), false);
  assert.deepEqual(new ProjectStore(userData).view().projects.map((project) => project.id), [beta.id], "removal persists");

  const restored = await store.restore({ id: alpha.id, name: alpha.name, path: alpha.path });
  assert.equal(restored.id, alpha.id);
  assert.equal(restored.path, realpathSync(a));
  assert.deepEqual(store.view().projects.map((project) => project.id), [beta.id], "continuing hidden history does not revive the removed record");
  assert.equal(store.directories().includes(realpathSync(a)), false, "a hidden project is not a reveal root");
  await assert.rejects(() => store.resolve(alpha.id), /项目已不在列表中/u);

  const revived = await store.open(a);
  assert.equal(revived.projects[0].id, alpha.id, "picking the removed folder again revives the same id");
  assert.equal(revived.selectedProjectId, alpha.id);
  const saved = JSON.parse(readFileSync(join(userData, "projects.json"), "utf8"));
  assert.equal(saved.projects.some((project) => project.id === alpha.id && project.removed === true), false, "the revived record is visible again");
});

test("a project without addedAt is dropped; one with the full shape loads", () => {
  const { userData, a } = directories();
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "projects.json"), JSON.stringify({
    selectedProjectId: "legacy",
    projects: [
      { id: "legacy", name: "alpha", path: realpathSync(a), lastOpenedAt: "2026-12-01T00:00:00.000Z" },
      { id: "current", name: "beta", path: realpathSync(a), lastOpenedAt: "2026-12-02T00:00:00.000Z", addedAt: "2026-12-01T00:00:00.000Z", pinned: false },
    ],
  }));
  const store = new ProjectStore(userData);
  assert.deepEqual(store.view(), {
    selectedProjectId: null,
    projects: [{ id: "current", name: "beta", path: realpathSync(a), lastOpenedAt: "2026-12-02T00:00:00.000Z", addedAt: "2026-12-01T00:00:00.000Z", pinned: false }],
  });
});

test("a truncated or foreign-shaped projects.json is moved aside instead of failing startup", async () => {
  const { userData, a } = directories();
  mkdirSync(userData, { recursive: true });
  const file = join(userData, "projects.json");
  writeFileSync(file, "{ \"projects\": [");
  assert.deepEqual(new ProjectStore(userData).view(), { selectedProjectId: null, projects: [] });
  assert.equal(readFileSync(`${file}.corrupt`, "utf8"), "{ \"projects\": [");

  writeFileSync(file, "null");
  assert.deepEqual(new ProjectStore(userData).view(), { selectedProjectId: null, projects: [] });
  assert.equal(readFileSync(`${file}.corrupt`, "utf8"), "null");

  writeFileSync(file, "[]");
  assert.deepEqual(new ProjectStore(userData).view(), { selectedProjectId: null, projects: [] });
  assert.equal(readFileSync(`${file}.corrupt`, "utf8"), "[]");

  const store = new ProjectStore(userData);
  const opened = await store.open(a);
  assert.equal(opened.projects.length, 1);
  assert.equal(opened.selectedProjectId, opened.projects[0].id);
});
