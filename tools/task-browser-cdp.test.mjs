// ADR 0035 raw CDP sessions: Target.* stays routed through the task browser root (user tab stays
// open, new pages stay bounded) and a model-closed CDPSession releases the session the host made.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);

const { TaskBrowser } = await import("../apps/desktop/src/main/task-browser.ts");

function fakeContents() {
  const calls = [];
  return {
    calls,
    isDestroyed: () => false,
    isCrashed: () => false,
    getURL: () => "https://example.com/",
    getTitle: () => "Example",
    debugger: {
      sendCommand: async (method, params) => {
        calls.push({ method, params });
        return { echo: method };
      },
    },
  };
}

async function withBrowser(run) {
  // tabs is only read for task roles in the snapshot; the dispatch path under test never uses it.
  const browser = new TaskBrowser({ tab: () => undefined }, null, () => [], () => () => {});
  const contents = fakeContents();
  const target = { id: "T1", tabId: 1, contents, primary: "P1", removeDestroyedListener() {} };
  browser.targets.set("T1", target);
  browser.sessions.set("P1", { target });
  const sent = [];
  const send = (message) => sent.push(message);
  const call = async (message) => {
    await browser.receive(1, "task", message, send);
    const reply = sent.find((entry) => entry.id === message.id);
    assert.notEqual(reply, undefined, `no reply for ${message.method}`);
    return reply;
  };
  try {
    await run({ browser, contents, call });
  } finally {
    browser.closeConnection();
  }
}

test("a raw session reaches page capabilities but Target.* stays at the task browser root", async () => {
  await withBrowser(async ({ contents, call }) => {
    const opened = await call({ id: 1, method: "Target.attachToTarget", params: { targetId: "T1", flatten: true } });
    const rawId = opened.result.sessionId;
    assert.equal(typeof rawId, "string");

    const outside = await call({ id: 2, method: "Browser.getVersion", sessionId: rawId });
    assert.deepEqual(outside.result, { echo: "Browser.getVersion" }, "a raw session keeps the lifted allowlist");
    assert.equal(contents.calls.at(-1).method, "Browser.getVersion");

    for (const [id, sessionId, method] of [
      [3, rawId, "Target.closeTarget"],
      [4, rawId, "Target.createTarget"],
      [5, rawId, "Target.activateTarget"],
      [6, "P1", "Target.closeTarget"],
    ]) {
      const refused = await call({ id, method, params: { targetId: "OTHER" }, sessionId });
      assert.match(refused.error.message, /CDP command unavailable on a task page session: Target\./, `${method} stays at the root`);
      assert.equal(contents.calls.some((entry) => entry.method.startsWith("Target.") && entry.method !== "Target.setAutoAttach"), false, `${method} never reaches Chromium from a page session`);
    }

    // Playwright's own page-session Target traffic keeps working.
    const info = await call({ id: 7, method: "Target.getTargetInfo", sessionId: "P1" });
    assert.equal(info.result.targetInfo.targetId, "T1");
    const attach = await call({ id: 8, method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId: rawId });
    assert.deepEqual(attach.result, { echo: "Target.setAutoAttach" });

    // setVisibleSize would resize the native view past its bounds on every session kind.
    for (const [id, sessionId] of [[9, "P1"], [10, rawId]]) {
      const refused = await call({ id, method: "Emulation.setVisibleSize", params: { width: 1400, height: 900 }, sessionId });
      assert.match(refused.error.message, /cannot resize the native view/, `session ${sessionId}`);
    }
    assert.equal(contents.calls.some((entry) => entry.method === "Emulation.setVisibleSize"), false, "setVisibleSize never reaches Chromium");
  });
});

test("closing a raw or browser-level CDPSession through the root forgets the host session", async () => {
  await withBrowser(async ({ browser, call }) => {
    const raw = await call({ id: 1, method: "Target.attachToTarget", params: { targetId: "T1", flatten: true } });
    const rawId = raw.result.sessionId;
    const detachedRaw = await call({ id: 2, method: "Target.detachFromTarget", params: { sessionId: rawId } });
    assert.deepEqual(detachedRaw.result, {});
    assert.equal(browser.sessions.has(rawId), false, "the raw session entry is released");
    assert.match((await call({ id: 3, method: "Runtime.evaluate", params: { expression: "1" }, sessionId: rawId })).error.message, /Unknown task page session/);

    const browserLevel = await call({ id: 4, method: "Target.attachToBrowserTarget" });
    const browserId = browserLevel.result.sessionId;
    assert.equal(browser.browserSessions.has(browserId), true);
    // Playwright closes a CDPSession on the session itself, which the host dispatches as the root.
    const detachedBrowser = await call({ id: 5, method: "Target.detachFromTarget", params: { sessionId: browserId }, sessionId: browserId });
    assert.deepEqual(detachedBrowser.result, {});
    assert.equal(browser.browserSessions.has(browserId), false);

    const hostPage = await call({ id: 6, method: "Target.detachFromTarget", params: { sessionId: "P1" } });
    assert.match(hostPage.error.message, /Unknown CDP session/);
    assert.equal(browser.sessions.has("P1"), true, "a page session the host opened for Playwright cannot be detached");
    assert.match((await call({ id: 7, method: "Target.detachFromTarget", params: {} })).error.message, /needs a sessionId/);
  });
});

test("a target that leaves the task stops forwarding its debugger events and re-attaches once", async () => {
  const browser = new TaskBrowser({ tab: () => undefined }, null, () => [], () => () => {});
  const listeners = new Set();
  const contents = {
    isDestroyed: () => false,
    isCrashed: () => false,
    getURL: () => "https://example.com/",
    getTitle: () => "Example",
    debugger: {
      sendCommand: async () => ({}),
      on: (event, listener) => { if (event === "message") listeners.add(listener); },
      removeListener: (event, listener) => { if (event === "message") listeners.delete(listener); },
    },
  };
  const sent = [];
  await browser.receive(1, "task", { id: 1, method: "Target.getTargetInfo" }, (message) => sent.push(message));
  const active = browser.connection;
  const target = { id: "T1", tabId: 1, contents, primary: "P1", removeDestroyedListener() {} };
  browser.targets.set("T1", target);
  const fire = () => { for (const listener of listeners) listener({}, "Network.requestWillBeSent", { requestId: "r1" }, undefined); };
  try {
    browser.attach(target, active);
    assert.equal(listeners.size, 1);
    const owned = sent.length;
    fire();
    assert.ok(sent.length > owned, "an owned target's page events reach the worker");

    // The user takes a claimed tab back (dropClaimed) or an adopted popup closes: ownership ends here.
    browser.detachTarget(target);
    assert.equal(listeners.size, 0, "the listener is removed with the target");
    const detached = sent.length;
    fire();
    assert.equal(sent.length, detached, "a page the task no longer owns sends nothing to the worker");

    // A second claim of the same tab in one connection registers one listener, not a stacked pair.
    browser.attach(target, active);
    assert.equal(listeners.size, 1);
  } finally {
    browser.closeConnection();
  }
});

test("finishing a task gives its kept pages back to the user for the sidebar", () => {
  const opened = [];
  const tabs = {
    tab: () => undefined,
    clearPopupHooks: () => {},
    setOpenedByTask: (id, value) => opened.push([id, value]),
    releaseTaskTab: () => {},
    retainResult: () => {},
  };
  const browser = new TaskBrowser(tabs, null, () => [], () => () => {});
  const contents = { isDestroyed: () => false, isCrashed: () => false, getURL: () => "https://example.com/", getTitle: () => "Example", debugger: { sendCommand: async () => ({}) } };
  browser.targets.set("T1", { id: "T1", tabId: "tab-1", contents, primary: "P1", removeDestroyedListener() {} });
  browser.finish();
  assert.deepEqual(opened, [["tab-1", false]]);
});
