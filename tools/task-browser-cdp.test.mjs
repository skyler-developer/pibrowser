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

test("a task page that never left its blank document is closed instead of left in the rail", () => {
  const closed = [];
  const released = [];
  const tabs = {
    tab: (id) => ({ taskRole: id === "tab-5" ? "result" : "scratch" }),
    clearPopupHooks: () => {},
    releaseTaskTab: (id) => released.push(id),
    retainResult: () => {},
    closeTaskPage: (id) => closed.push(id),
  };
  const browser = new TaskBrowser(tabs, null, () => [], () => () => {});
  const page = (url) => ({ isDestroyed: () => false, isCrashed: () => false, getURL: () => url, getTitle: () => "", debugger: { sendCommand: async () => ({}) } });
  const target = (id, tabId, url, extra = {}) => ({ id, tabId, contents: page(url), primary: `P-${id}`, removeDestroyedListener() {}, ...extra });
  // The implicit page of a task that never navigated it, and one whose first navigation never committed.
  browser.targets.set("T1", target("T1", "tab-1", "about:blank"));
  browser.targets.set("T2", target("T2", "tab-2", ""));
  // A page with content, one that committed a document before going blank, one a receipt kept, and
  // a tab the task only borrowed: all of them stay with the user.
  browser.targets.set("T3", target("T3", "tab-3", "https://example.com/"));
  browser.targets.set("T4", target("T4", "tab-4", "about:blank", { navigated: true }));
  browser.targets.set("T5", target("T5", "tab-5", "about:blank"));
  browser.targets.set("T6", target("T6", "tab-6", "about:blank", { claimed: true }));
  browser.finish();
  assert.deepEqual(closed, ["tab-1", "tab-2"], "only the pages that never showed anything are closed");
  assert.deepEqual(released, ["tab-3", "tab-4", "tab-5", "tab-6"], "every other page goes back to the user");
});

test("a task page counts as navigated only once it commits a document other than about:blank", () => {
  const listeners = new Map();
  const contents = {
    isDestroyed: () => false,
    once: (event, listener) => listeners.set(event, listener),
    on: (event, listener) => listeners.set(event, listener),
    removeListener: (event) => listeners.delete(event),
  };
  const browser = new TaskBrowser({ tab: () => undefined }, null, () => [], () => () => {});
  const target = browser.trackTarget("T1", "tab-1", contents, () => {});
  assert.equal(target.navigated, undefined);
  listeners.get("did-navigate")({}, "about:blank");
  assert.equal(target.navigated, undefined, "the blank document a task page starts on does not count");
  listeners.get("did-navigate")({}, "https://example.com/");
  assert.equal(target.navigated, true);
  target.removeDestroyedListener();
  assert.equal(listeners.size, 0, "a target that leaves the task stops being watched");
});

test("--claim reserves the user's tabs before the task's first page exists", async () => {
  const activated = [];
  const tabs = {
    tab: (id) => ({ taskRole: undefined, view: { webContents: { getURL: () => `https://example.com/${id}` } } }),
    taskClaimBlock: (id) => (id === "tab-9" ? "Only regular web pages can be claimed" : undefined),
    setTaskGroup: () => {},
    activate: (id) => activated.push(id),
  };
  const browser = new TaskBrowser(tabs, null, () => [], () => () => {});
  // One refused claim refuses the whole command: a half-claimed task would work on pages the
  // caller never asked for.
  const mixed = await browser.claimTabs(["tab:9", "tab:7"]);
  assert.deepEqual(mixed.claimed, []);
  assert.deepEqual(mixed.refused, [{ claim: "tab:9", reason: "Only regular web pages can be claimed" }]);
  assert.deepEqual(browser.claimedTabIds, [], "nothing is reserved while one claim is refused");
  const unknown = await browser.claimTabs(["window:3"]);
  assert.deepEqual(unknown.refused.map((entry) => entry.reason), ['"window:3" is not a tab:<id> value']);
  const taken = await browser.claimTabs(["tab:7"]);
  assert.deepEqual(taken.claimed, [{ claim: "tab:7", tabId: "tab-7", url: "https://example.com/tab-7" }]);
  assert.deepEqual(taken.refused, []);
  assert.deepEqual(browser.claimedTabIds, ["tab-7"], "the tab is lent when the worker connects");
  assert.deepEqual(activated, [], "a claimed tab stays where the user left it");
});

test("a task whose claims all fail still gets the blank page its first script expects", async () => {
  const created = [];
  const page = () => ({
    isDestroyed: () => false,
    isCrashed: () => false,
    getURL: () => "about:blank",
    getTitle: () => "",
    backgroundThrottling: true,
    setBackgroundThrottling: () => {},
    once: () => {},
    on: () => {},
    removeListener: () => {},
    debugger: { isAttached: () => true, sendCommand: async () => ({}), on: () => {}, removeListener: () => {} },
  });
  const tabs = {
    tab: (id) => (id === "tab-7"
      ? { id, targetId: "T7", taskRole: undefined, view: { webContents: page() } }
      : id === "tab-20" ? { id, targetId: "T20", taskRole: "scratch", view: { webContents: page() } } : undefined),
    taskClaimBlock: () => undefined,
    setTaskGroup: () => {},
    setPopupHooks: () => {},
    clearPopupHooks: () => {},
    activate: () => {},
    borrowTaskTab: () => { throw new Error("the user closed the tab meanwhile"); },
    createTaskTab: async (url) => { created.push(url); return { id: "tab-20" }; },
  };
  const browser = new TaskBrowser(tabs, null, () => [], () => () => {});
  await browser.claimTabs(["tab:7"]);
  const sent = [];
  await browser.receive(1, "task", { id: 1, method: "Browser.getVersion" }, (message) => sent.push(message));
  await browser.initialize(browser.connection);
  assert.deepEqual(created, ["about:blank"], "the implicit page is opened only after every claim failed");
  assert.deepEqual(browser.claimedTabIds, [], "a claim that could not be lent is dropped");
  assert.ok(sent.some((message) => message.method === "Target.attachedToTarget"), "the new page joins the connection");
});

test("a claimed tab the model closes is closed, through both close paths", async () => {
  // The fake never destroys a tab, so the claim bookkeeping a real close triggers (the destroyed
  // listener → revokeClaim → dropClaimed) is covered by verify:task-browser, not here; both close
  // paths are asked for once each, which a real host refuses the second time.
  const closed = [];
  const tabs = { tab: () => undefined, closeTaskPage: (id) => closed.push(id) };
  const browser = new TaskBrowser(tabs, null, () => [], () => () => {});
  const page = () => ({
    isDestroyed: () => false,
    isCrashed: () => false,
    getURL: () => "https://example.com/",
    getTitle: () => "Example",
    mainFrame: { framesInSubtree: [] },
    debugger: { sendCommand: async () => ({}) },
  });
  const claimed = { id: "T2", tabId: "tab-2", contents: page(), primary: "P2", removeDestroyedListener() {}, claimed: true };
  const taskPage = { id: "T3", tabId: "tab-3", contents: page(), primary: "P3", removeDestroyedListener() {} };
  browser.targets.set("T2", claimed);
  browser.targets.set("T3", taskPage);
  browser.sessions.set("P2", { target: claimed });
  browser.sessions.set("P3", { target: taskPage });
  const sent = [];
  const call = async (message) => {
    await browser.receive(1, "task", message, (reply) => sent.push(reply));
    return sent.find((entry) => entry.id === message.id);
  };
  try {
    assert.deepEqual((await call({ id: 1, method: "Page.close", sessionId: "P2" })).result, {}, "the beforeunload close path answers like any close");
    assert.deepEqual((await call({ id: 2, method: "Target.closeTarget", params: { targetId: "T2" } })).result, { success: true });
    assert.deepEqual(closed, ["tab-2", "tab-2"], "a claimed tab closes the way a task page does");
    assert.deepEqual((await call({ id: 3, method: "Page.close", sessionId: "P3" })).result, {});
    assert.deepEqual(closed, ["tab-2", "tab-2", "tab-3"], "a task page still closes");
    const outside = await call({ id: 4, method: "Target.closeTarget", params: { targetId: "OTHER" } });
    assert.match(outside.error.message, /Target is not owned by this task/, "a tab the task does not hold stays out of reach");
  } finally {
    browser.closeConnection();
  }
});

// A child iframe can die between Target.attachedToTarget and the Service Worker bypass command; the
// rejection does not say why, so the host resumes the session as a probe before giving the page up.
async function attachIframe(alive) {
  const closed = [];
  const tabs = { tab: () => undefined, closeTaskPage: (id) => closed.push(id) };
  const browser = new TaskBrowser(tabs, null, () => [], () => () => {});
  const listeners = new Set();
  const childCalls = [];
  const contents = {
    isDestroyed: () => false,
    isCrashed: () => false,
    getURL: () => "https://example.com/",
    getTitle: () => "Example",
    debugger: {
      sendCommand: (method, _params, sessionId) => {
        if (sessionId === undefined) return Promise.resolve({});
        childCalls.push(method);
        if (method === "Network.setBypassServiceWorker") return Promise.reject(new Error("bypass failed"));
        return alive ? Promise.resolve({}) : Promise.reject(new Error("No target with given id found"));
      },
      on: (event, listener) => { if (event === "message") listeners.add(listener); },
      removeListener: (event, listener) => { if (event === "message") listeners.delete(listener); },
    },
  };
  const sent = [];
  await browser.receive(1, "task", { id: 1, method: "Target.getTargetInfo" }, (message) => sent.push(message));
  const target = { id: "T1", tabId: "tab-1", contents, primary: "P1", removeDestroyedListener() {} };
  browser.targets.set("T1", target);
  browser.attach(target, browser.connection);
  for (const listener of listeners) listener({}, "Target.attachedToTarget", { sessionId: "child-1", targetInfo: { type: "iframe" } }, undefined);
  await new Promise((resolve) => setImmediate(resolve));
  return { browser, closed, childCalls, sent };
}

test("a command from a replaced connection is answered instead of dropped", async () => {
  const browser = new TaskBrowser({ tab: () => undefined }, null, () => [], () => () => {});
  try {
    await browser.receive(1, "task", { id: 1, method: "Target.getTargetInfo" }, () => {});
    await browser.receive(2, "task", { id: 2, method: "Target.getTargetInfo" }, () => {});
    const sent = [];
    await browser.receive(1, "task", { id: 3, method: "Target.getTargetInfo" }, (message) => sent.push(message));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, 3);
    assert.match(sent[0].error.message, /connection has been replaced/);
  } finally {
    browser.closeConnection();
  }
});

test("an iframe that dies before its Service Worker bypass leaves the task page open", async () => {
  const { browser, closed, childCalls, sent } = await attachIframe(false);
  try {
    assert.deepEqual(childCalls, ["Network.setBypassServiceWorker", "Runtime.runIfWaitingForDebugger"], "the dead session is probed once");
    assert.deepEqual(closed, [], "a vanished iframe never costs the task page");
    assert.equal(browser.sessions.size, 1, "the dead child's alias is dropped");
    assert.equal(sent.some((message) => message.method === "Target.attachedToTarget" && message.params.sessionId !== "P1"), false, "the dead child is never announced to the worker");
  } finally {
    browser.closeConnection();
  }
});

test("a live iframe whose Service Worker bypass fails still gives the task page up", async () => {
  const { browser, closed, sent } = await attachIframe(true);
  try {
    assert.deepEqual(closed, ["tab-1"], "a live child without the bypass is a policy failure");
    assert.equal(sent.some((message) => message.method === "Target.attachedToTarget" && message.params.sessionId !== "P1"), false, "the unbypassed child is never announced to the worker");
  } finally {
    browser.closeConnection();
  }
});

test("a task page whose task finishes while it is being created is closed, not left blank", async () => {
  let finishCreate;
  const calls = [];
  const tabs = {
    tab: () => undefined,
    createTaskTab: () => new Promise((resolve) => { finishCreate = resolve; }),
    releaseTaskTab: (id) => calls.push(["release", id]),
    closeTaskPage: (id) => calls.push(["close", id]),
  };
  const browser = new TaskBrowser(tabs, null, () => [], () => () => {});
  const opening = browser.openInitialPage();
  assert.equal(typeof finishCreate, "function", "the page creation started");
  browser.finish();
  finishCreate({ id: "tab-9" });
  await opening;
  assert.deepEqual(calls, [["close", "tab-9"]], "the blank page is closed instead of handed to the user");
});

test("a source connection refused while the original tab loads is not poisoned", async () => {
  // The worker keeps one connection for the whole run, so a setup refusal must not be replayed
  // to every later command: the first browser_js may arrive while the user's page is still loading.
  let loading = true;
  const contents = {
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => loading,
    getURL: () => "https://example.com/page",
    getTitle: () => "Example",
    mainFrame: { framesInSubtree: [] },
    on: () => {},
    once: () => {},
    removeListener: () => {},
    debugger: { isAttached: () => true, sendCommand: async () => ({}), on: () => {}, removeListener: () => {} },
  };
  const tab = { id: "tab-3", targetId: "T3", navigationVersion: 2, pendingUrl: "https://example.com/page", taskRole: undefined, view: { webContents: contents } };
  const tabs = {
    tab: (id) => (id === tab.id ? tab : undefined),
    setPopupHooks: () => {},
    clearPopupHooks: () => {},
    borrowTaskTab: () => () => {},
    syncTaskViewport: () => {},
  };
  const browser = new TaskBrowser(tabs, { tabId: tab.id, url: "https://example.com/page", title: "Example", navigationVersion: 2 }, () => [], () => () => {});
  const sent = [];
  const call = async (message) => {
    await browser.receive(1, "source", message, (reply) => sent.push(reply));
    return sent.find((entry) => entry.id === message.id);
  };
  const attach = { method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } };
  try {
    const first = await call({ ...attach, id: 1 });
    assert.match(first.error.message, /original tab is navigating/, "the loading page refuses the first command");
    loading = false;
    tab.pendingUrl = undefined;
    const second = await call({ ...attach, id: 2 });
    assert.notEqual(second, undefined, "the retried command is answered");
    assert.equal(second.error, undefined, "the next command retries once the page has loaded");
    assert.equal(browser.connection.ready, true);
  } finally {
    browser.closeConnection();
  }
});

test("a source setup that fails after borrowing the page gives it back and retries cleanly", async () => {
  let bypassFails = true;
  const contents = {
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => "https://example.com/page",
    getTitle: () => "Example",
    mainFrame: { framesInSubtree: [] },
    on: () => {},
    once: () => {},
    removeListener: () => {},
    debugger: {
      isAttached: () => true,
      sendCommand: async (method) => {
        if (method === "Network.setBypassServiceWorker" && bypassFails) {
          bypassFails = false;
          throw new Error("not attached");
        }
        return {};
      },
      on: () => {},
      removeListener: () => {},
    },
  };
  let borrows = 0;
  let releases = 0;
  let clearedHooks = 0;
  const tab = { id: "tab-4", targetId: "T4", navigationVersion: 1, taskRole: undefined, view: { webContents: contents } };
  const tabs = {
    tab: (id) => (id === tab.id ? tab : undefined),
    setPopupHooks: () => {},
    clearPopupHooks: () => { clearedHooks++; },
    borrowTaskTab: () => {
      borrows++;
      return () => { releases++; };
    },
    syncTaskViewport: () => {},
  };
  const browser = new TaskBrowser(tabs, { tabId: tab.id, url: "https://example.com/page", title: "Example", navigationVersion: 1 }, () => [], () => () => {});
  const sent = [];
  const call = async (message) => {
    await browser.receive(1, "source", message, (reply) => sent.push(reply));
    return sent.find((entry) => entry.id === message.id);
  };
  const attach = { method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } };
  try {
    const first = await call({ ...attach, id: 1 });
    assert.match(first.error.message, /not attached/, "the policy failure refuses the first command");
    assert.deepEqual({ borrows, releases, clearedHooks }, { borrows: 1, releases: 1, clearedHooks: 1 }, "the failed attempt gives the borrow and the hooks back");
    const second = await call({ ...attach, id: 2 });
    assert.notEqual(second, undefined, "the retried command is answered");
    assert.equal(second.error, undefined, "the retry lends the page again and succeeds");
    assert.deepEqual({ borrows, releases }, { borrows: 2, releases: 1 }, "the page is borrowed once per attempt and released once for the failed one");
    assert.equal(sent.filter((message) => message.method === "Target.attachedToTarget").length, 1, "only the successful attempt attaches the page");
  } finally {
    browser.closeConnection();
  }
});
