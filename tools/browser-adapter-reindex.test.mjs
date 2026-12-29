// BrowserAdapter's page-index rebuild (reindexNow): a page that fails mid-pass (closed page, CDP
// session error) is skipped for that round while the remaining pages are still indexed, and the
// failed page is picked up again by the next reindex.
// Run: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// index.ts imports its sibling as ./page-context.js; plain Node needs the hook to find the .ts source.
register("./ts-resolve.mjs", import.meta.url);

const { BrowserAdapter } = await import("../packages/browser-adapter/src/index.ts");

/** CDP doubles just wide enough to drive reindex: one context whose pages answer Target.getTargetInfo. */
function adapterWithPages(pages) {
  const context = {
    pages: () => pages,
    newCDPSession: async (page) => {
      if (page.failsCdp) throw new Error("Target closed");
      if (page.wedgedCdp) return { send: () => new Promise(() => {}), detach: async () => {} };
      return {
        send: async (method) => (method === "Target.getTargetInfo" ? { targetInfo: { targetId: page.targetId } } : {}),
        detach: async () => {},
      };
    },
  };
  for (const page of pages) page.context = () => context;
  // The constructor is private to TypeScript only; a plain-JS test can hand it a fake browser.
  return new BrowserAdapter({ contexts: () => [context] });
}

function tab(id, targetId) {
  return { id, targetId, url: `https://${id}.example/`, title: id };
}

test("a page that fails mid-pass is skipped while pages after it are still indexed", async () => {
  // The failing page comes first, so a loop that aborts on its error would never reach the good one.
  const bad = { targetId: "target-bad", failsCdp: true, on: () => {} };
  const good = { targetId: "target-good", on: () => {} };
  const adapter = adapterWithPages([bad, good]);
  adapter.setTabs([tab("bad", "target-bad"), tab("good", "target-good")], "good");

  await adapter.reindex();

  assert.equal(await adapter.pageFor("good"), good, "the healthy page behind the failing one is indexed");
  assert.equal(await adapter.pageFor("bad"), null, "the failing page stays out of this round's index");
});

test("the page skipped for failing is retried by the next reindex", async () => {
  const flaky = { targetId: "target-flaky", failsCdp: true, on: () => {} };
  const adapter = adapterWithPages([flaky]);
  adapter.setTabs([tab("flaky", "target-flaky")], "flaky");

  await adapter.reindex();
  assert.equal(await adapter.pageFor("flaky"), null, "the failing page is not indexed");

  flaky.failsCdp = false;
  await adapter.reindex();
  assert.equal(await adapter.pageFor("flaky"), flaky, "the next round retries and indexes the page");
});

test("a round where every page fails keeps the previous index instead of emptying it", async () => {
  const good = { targetId: "target-good", on: () => {} };
  const adapter = adapterWithPages([good]);
  adapter.setTabs([tab("good", "target-good")], "good");
  await adapter.reindex();
  assert.equal(await adapter.pageFor("good"), good, "the first round indexes the page");

  good.failsCdp = true;
  await adapter.reindex();
  assert.equal(await adapter.pageFor("good"), good, "an all-failure round keeps the known-good index");

  good.failsCdp = false;
  await adapter.reindex();
  assert.equal(await adapter.pageFor("good"), good, "a later healthy round still swaps in a fresh index");
});

test("a wedged page's silent session cannot stall the pass", async () => {
  // A crashed page's target never answers, and raw CDP calls carry no timeout: without the
  // deadline this pass hangs forever and pageFor never returns for any later tab.
  const wedged = { targetId: "target-wedged", wedgedCdp: true, on: () => {} };
  const good = { targetId: "target-good", on: () => {} };
  const adapter = adapterWithPages([wedged, good]);
  adapter.setTabs([tab("wedged", "target-wedged"), tab("good", "target-good")], "good");

  await adapter.reindex();

  assert.equal(await adapter.pageFor("good"), good, "the page behind the wedged one is still indexed");
  assert.equal(await adapter.pageFor("wedged"), null, "the wedged page stays out of this round's index");
});

test("a tab leaving the registry releases its emulated focus exactly once", async () => {
  const page = { targetId: "target-focus", on: () => {} };
  const sends = [];
  const context = {
    pages: () => [page],
    newCDPSession: async () => ({
      send: async (method, params) => {
        sends.push({ method, params });
        return method === "Target.getTargetInfo" ? { targetInfo: { targetId: "target-focus" } } : {};
      },
      detach: async () => { sends.push({ method: "session.detach" }); },
    }),
  };
  page.context = () => context;
  const adapter = new BrowserAdapter({ contexts: () => [context] });
  adapter.setTabs([tab("focus", "target-focus")], "focus");
  await adapter.reindex();
  await adapter.pageFor("focus");
  assert.equal(sends.some(({ method }) => method === "Emulation.setFocusEmulationEnabled"), false, "reading a tab leaves its real focus alone");
  assert.equal(await adapter.pageForAction("focus"), page, "the action path resolves the same page");
  assert.ok(sends.some(({ method, params }) => method === "Emulation.setFocusEmulationEnabled" && params.enabled === true), "an action that needs actionability grants focus emulation");

  adapter.setTabs([], null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(sends.some(({ method, params }) => method === "Emulation.setFocusEmulationEnabled" && params.enabled === false), "leaving the registry turns emulation off");
  assert.ok(sends.some(({ method }) => method === "session.detach"), "the released session is detached");

  adapter.setTabs([], null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sends.filter(({ params }) => params?.enabled === false).length, 1, "a repeated push does not release twice");

  adapter.setTabs([tab("focus", "target-focus")], "focus");
  await adapter.pageForAction("focus");
  assert.equal(sends.filter(({ params }) => params?.enabled === true).length, 2, "re-entering the registry grants a fresh session");
});
