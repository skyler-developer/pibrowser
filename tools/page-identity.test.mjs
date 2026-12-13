import assert from "node:assert/strict";
import { test } from "node:test";
import { PageIdentity } from "../packages/agent-core/src/page-identity.ts";

/** A fake wire-and-page fixture: each page answers evaluates on its own session, exactly like
 * Playwright's server side does over the worker's transport. */
function fixture() {
  const identity = new PageIdentity();
  const attach = (page, targetId) =>
    identity.observeEvent({ method: "Target.attachedToTarget", params: { sessionId: page.sessionId, targetInfo: { targetId } } });
  const attachTarget = (targetId) => {
    const sessionId = `session-${targetId}`;
    let evaluates = 0;
    const page = {
      sessionId,
      evaluate: async (expression) => {
        evaluates += 1;
        // As on the real wire, Playwright passes a string expression as an argument to its
        // utility-script wrapper on Runtime.callFunctionOn.
        identity.observeCommand({ method: "Runtime.callFunctionOn", params: { functionDeclaration: "(utilityScript, ...args) => utilityScript.evaluate(...args)", arguments: [{ objectId: "o" }, { value: false }, { value: true }, { value: expression }] }, sessionId });
        return "ok";
      },
      evaluateCount: () => evaluates,
    };
    attach(page, targetId);
    return page;
  };
  return { identity, attachTarget, attach };
}

test("a page asked over the wire resolves to its target id and is cached", async () => {
  const { identity, attachTarget } = fixture();
  const page = attachTarget("target-1");
  assert.equal(await identity.targetIdOf(page, 100), "target-1");
  assert.equal(identity.cachedTargetId(page), "target-1");
  // A second ask settles from the cache without evaluating again.
  assert.equal(await identity.targetIdOf(page, 100), "target-1");
  assert.equal(page.evaluateCount(), 1);
});

test("a plain Runtime.evaluate carrying the token also names the session", async () => {
  const { identity } = fixture();
  identity.observeEvent({ method: "Target.attachedToTarget", params: { sessionId: "session-plain", targetInfo: { targetId: "target-plain" } } });
  const page = {
    evaluate: async (expression) => {
      identity.observeCommand({ method: "Runtime.evaluate", params: { expression }, sessionId: "session-plain" });
      return "ok";
    },
  };
  assert.equal(await identity.targetIdOf(page, 100), "target-plain");
});

test("an expression without a pending token never claims a session", () => {
  const { identity } = fixture();
  const page = { sessionId: "session-x", evaluate: async () => "ok" };
  identity.observeCommand({ method: "Runtime.evaluate", params: { expression: "1 + 1" }, sessionId: "session-x" });
  assert.equal(identity.cachedTargetId(page), undefined);
});

test("a page whose wire stays silent resolves undefined within the wait and can be asked again", async () => {
  const { identity } = fixture();
  // The evaluate runs but the wire never shows the command to the identity (message dropped).
  const page = { evaluate: async () => "ok" };
  identity.observeEvent({ method: "Target.attachedToTarget", params: { sessionId: "session-hush", targetInfo: { targetId: "target-hush" } } });
  const started = Date.now();
  assert.equal(await identity.targetIdOf(page, 50), undefined);
  assert.ok(Date.now() - started < 5_000);
  // The retry talks to the wire this time and identifies the page under its session.
  identity.observeEvent({ method: "Target.attachedToTarget", params: { sessionId: "session-two", targetInfo: { targetId: "target-two" } } });
  const recovered = {
    evaluate: async (expression) => {
      identity.observeCommand({ method: "Runtime.evaluate", params: { expression }, sessionId: "session-two" });
      return "ok";
    },
  };
  assert.equal(await identity.targetIdOf(recovered, 100), "target-two");
});

test("a page whose evaluate hangs resolves undefined and frees the page for retry", async () => {
  const { identity } = fixture();
  const hanging = { evaluate: () => new Promise(() => {}) };
  assert.equal(await identity.targetIdOf(hanging, 40), undefined);
  const recovered = {
    evaluate: async (expression) => {
      identity.observeCommand({ method: "Runtime.evaluate", params: { expression }, sessionId: "session-later" });
      return "ok";
    },
  };
  identity.observeEvent({ method: "Target.attachedToTarget", params: { sessionId: "session-later", targetInfo: { targetId: "target-later" } } });
  assert.equal(await identity.targetIdOf(recovered, 100), "target-later");
});

test("the same page asked concurrently evaluates once", async () => {
  const { identity, attachTarget } = fixture();
  const page = attachTarget("target-shared");
  const [first, second] = await Promise.all([identity.targetIdOf(page, 100), identity.targetIdOf(page, 100)]);
  assert.equal(first, "target-shared");
  assert.equal(second, "target-shared");
  assert.equal(page.evaluateCount(), 1);
});

test("detaching a session forgets its pairing", async () => {
  const { identity, attachTarget, attach } = fixture();
  const page = attachTarget("target-gone");
  assert.equal(await identity.targetIdOf(page, 100), "target-gone");
  identity.observeEvent({ method: "Target.detachedFromTarget", params: { sessionId: "session-target-gone" } });
  // A fresh page on the same session id now maps elsewhere.
  const moved = {
    sessionId: "session-target-gone",
    evaluate: async (expression) => {
      identity.observeCommand({ method: "Runtime.evaluate", params: { expression }, sessionId: "session-target-gone" });
      return "ok";
    },
  };
  attach(moved, "target-moved");
  assert.equal(await identity.targetIdOf(moved, 100), "target-moved");
});
