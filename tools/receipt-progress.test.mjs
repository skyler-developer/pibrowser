// What a browser receipt means for the task's outcome: a failed read run is a failed observation and
// does not downgrade the task, a failed mutating run does. Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { applyReceipt, newTaskProgress } = await import("../apps/desktop/src/main/receipt-progress.ts");

const evidence = {
  issues: [],
  outcome: { url: "https://example.com/", urlChanged: false, openedPages: [], closedPages: [], pageRoles: [] },
  recovery: { pageStillResponsive: true, retainedTabIds: [] },
};

function receipt(status, effect, issues = []) {
  return { kind: "browser-receipt", requestId: "r1", status, ...(effect ? { effect } : {}), ...evidence, issues };
}

function issue(code) {
  return { code, severity: "warning", recoverable: true, timestamp: "2026-12-30T00:00:00.000Z" };
}

test("a failed read run leaves the task done, a failed mutating run warns", () => {
  const read = newTaskProgress(false);
  applyReceipt(read, receipt("error", "read"));
  assert.deepEqual(read, newTaskProgress(false), "a failed observation changes nothing about the task");

  const mutate = newTaskProgress(false);
  applyReceipt(mutate, receipt("error", "mutate"));
  assert.equal(mutate.warnings, true);

  const undeclared = newTaskProgress(false);
  applyReceipt(undeclared, receipt("error"));
  assert.equal(undeclared.warnings, true, "a receipt that does not say what it declared keeps the old behaviour");
});

test("a mutating failure still warns after an earlier read failure, in either order", () => {
  for (const order of [["read", "mutate"], ["mutate", "read"]]) {
    const progress = newTaskProgress(false);
    for (const effect of order) applyReceipt(progress, receipt("error", effect));
    assert.equal(progress.warnings, true);
  }
});

test("a finished run of either kind is not a failure, and an uncertain one needs review", () => {
  for (const effect of ["read", "mutate"]) {
    const progress = newTaskProgress(false);
    applyReceipt(progress, receipt("ok", effect));
    applyReceipt(progress, receipt("running", effect));
    assert.deepEqual(progress, newTaskProgress(false));
    applyReceipt(progress, receipt("uncertain", effect));
    assert.equal(progress.review, true);
    assert.equal(progress.warnings, false);
  }
});

test("issues keep their weight whatever the run declared", () => {
  const noise = newTaskProgress(false);
  applyReceipt(noise, receipt("ok", "read", [issue("REQUEST_FAILED"), issue("PAGE_SCRIPT_ERROR")]));
  assert.equal(noise.warnings, true, "what a finished read found is still a task-level fact");

  const handoff = newTaskProgress(false);
  applyReceipt(handoff, receipt("ok", "read", [issue("AUTHENTICATION_REQUIRED")]));
  assert.equal(handoff.handoff, true);
  assert.equal(handoff.warnings, false);

  const review = newTaskProgress(false);
  applyReceipt(review, receipt("ok", "read", [issue("TARGET_NOT_READY")]));
  assert.equal(review.review, true);
  assert.equal(review.warnings, false);
});

test("the companion's waiting state follows the latest action issue", () => {
  const companion = newTaskProgress(true);
  applyReceipt(companion, receipt("running", "read", [issue("WAITING_FOR_USER")]));
  assert.equal(companion.waitingForUser, true);
  applyReceipt(companion, receipt("ok", "read", [issue("WAITING_FOR_USER"), issue("USER_ACTION")]));
  assert.equal(companion.waitingForUser, false);
  assert.equal(companion.warnings, true, "the answered prompt is still an issue the task reports");

  const solo = newTaskProgress(false);
  applyReceipt(solo, receipt("running", "read", [issue("WAITING_FOR_USER")]));
  assert.equal(solo.waitingForUser, false, "without a companion nothing waits for the user");
});
