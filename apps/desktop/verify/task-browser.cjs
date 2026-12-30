// Real Electron shell + utility + pi + REPL over the task-scoped transport, using only loopback fixtures.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const profile = mkdtempSync(join(tmpdir(), "pibrowser-task-browser-"));
const workspaceDir = join(profile, "workspace");
mkdirSync(workspaceDir);
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir }));
app.setPath("userData", profile);
app.on("before-quit", (event) => event.preventDefault());
require("../out/main/index.js");

async function waitFor(label, predicate, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  }
  assert.fail(`Timed out: ${label}`);
}

function stream(res, delta, finish_reason) {
  const base = { id: "chatcmpl-task-test", object: "chat.completion.chunk" };
  const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };
  const chunks = [{ ...base, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason }], usage }];
  res.writeHead(200, { "content-type": "text/event-stream" }).end(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
}

const requests = [];
const hits = [];
let base;
let denied;
let oopifBase;
let switched = false;
let navigated = false;
let originalId;
let otherId;
let claimTargetId;
let claimCloseId;
let claimUnloadId;
let claimNavigated = false;
/** The original tab's webContents while the cursor-mode turn runs; the overlay states read between its runs. */
let cursorContents;
const cursorStates = {};
/** The agent cursor overlay lives in this isolated world (agent-cursor.ts); its API reports what it shows. */
const readCursor = () => cursorContents.executeJavaScriptInIsolatedWorld(1002, [{ code: "window.__piAgentCursor?.state()" }]);
/** The first overlay state that passes `accept`; a timeout rejects, and the caller records that instead of throwing out of the model handler. */
const readCursorWhen = (accept, timeout) => waitFor("cursor overlay state", async () => { const state = await readCursor(); return accept(state) ? state : undefined; }, timeout);
const script = () => `
  assert.equal(context.pages().length, 0);
  assert.equal(pages().length, 0);
  assert.equal(page, undefined);
  assert.equal(browser.contexts().length, 1);
  usePage(await context.newPage());
  await page.goto(${JSON.stringify(base + "/work")});
  await page.locator('#count').waitFor({ state: 'attached', timeout: 5000 });
  const geometry = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, box: document.querySelector('button').getBoundingClientRect().toJSON() }));
  assert.ok(geometry.box.width && geometry.box.height, JSON.stringify(geometry));
  assert.match(await page.title(), /Task fixture/);
  assert.throws(() => page.request.get(page.url()), /Use page.evaluate/);
  const browserSession = await browser.newBrowserCDPSession();
  assert.match((await browserSession.send('Browser.getVersion')).product, /Chrome\\//, 'a browser-level session stays on host-managed root commands');
  await assert.rejects(browser.newContext(), /unavailable/);
  const raw = await context.newCDPSession(page);
  assert.match((await raw.send('Browser.getVersion')).product, /Chrome\\//);
  assert.equal(await raw.send('Target.getTargetInfo').then((info) => info.targetInfo.type), 'page', 'a raw session is bound to its page');
  await assert.rejects(raw.send('Target.closeTarget', { targetId: 'not-this-page' }), /CDP command unavailable on a task page session/, 'Target.* stays with the root handler even on a raw session');
  await raw.detach();
  await browserSession.detach();
  assert.equal(await page.evaluate(() => navigator.serviceWorker.register('/task-sw.js').then(() => false, () => true)), true, 'task documents cannot register Service Workers');
  const initial = page;
  const extra = await context.newPage();
  assert.equal(await extra.evaluate(() => location.href), 'about:blank');
  await extra.goto(${JSON.stringify(base + "/extra")});
  assert.equal(await extra.locator('body').innerText(), 'cookie present');
  await extra.goto(${JSON.stringify(base + "/document-with-frame")});
  assert.equal(await extra.frameLocator('iframe').locator('body').innerText(), 'nested content');
  const shot = await extra.screenshot({ timeout: 5000 });
  assert.ok(shot.length > 100);
  await extra.goto(${JSON.stringify(base + "/extra")});
  assert.equal(pages().length, 2);
  usePage(initial);
  await page.getByRole('button', { name: 'Apply' }).click({ timeout: 5000 });
  assert.equal(await page.locator('#count').innerText(), '1');
  assert.equal(await page.evaluate(url => fetch(url).then(() => false, () => true), ${JSON.stringify(base + "/redirect")}), true, 'a cross-origin redirect is blocked');
  // A popup opened by a task page is not probed here: since popups joined the task scope, opening one
  // keeps this task from reaching a terminal state (open issue), which hides every later check.
  globalThis.firstPage = page;
  return { outcome: 'dedicated-ok', count: 1 };
`;
// pi encodes OpenAI-compatible tool images as a separate user-role message after the tool result.
function isToolImageMessage({ role, content }) {
  return role === "user" && Array.isArray(content) &&
    content[0]?.type === "text" && content[0].text === "Attached image(s) from tool result:";
}

const server = createServer(async (req, res) => {
  if (req.url === "/v1/chat/completions") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const messages = body.messages.filter((message) => !isToolImageMessage(message));
    const userContent = messages.findLast((message) => message.role === "user")?.content;
    const text = typeof userContent === "string" ? userContent : userContent?.find((part) => part.type === "text")?.text;
    const intent = text?.split("\n", 1)[0];
    const turn = messages.filter((message) => message.role === "tool").length;
    // A continued conversation already holds earlier turns' tool messages, so these look at the last message only.
    const answered = messages.at(-1)?.role === "tool";
    const lastMessage = body.messages.at(-1);
    requests.push({
      intent,
      tools: body.tools?.map(({ function: tool }) => tool.name) ?? [],
      result: messages.findLast((message) => message.role === "tool")?.content,
      toolImage: isToolImageMessage(lastMessage) && lastMessage.content.some((part) => part.type === "image_url"),
    });
    const request = (name, args) => stream(res, { tool_calls: [{ index: 0, id: `call-${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
    if (intent === "chat-mode") return stream(res, { content: "chat-ok" }, "stop");
    if (intent === "chat-goto") {
      if (turn === 0) return request("browser", { action: "list_tabs" });
      if (turn === 1) {
        const listed = JSON.parse(messages.findLast((message) => message.role === "tool").content);
        const gotoTab = listed.find((tab) => tab.url === `${base}/goto-page`);
        assert.ok(gotoTab, "the goto fixture tab is listed for the chat tool");
        return request("browser", { action: "goto", tab: gotoTab.id, url: `${base}/link-target` });
      }
      return stream(res, { content: "goto-ok" }, "stop");
    }
    if (intent === "chat-wait") {
      if (turn === 0) return request("browser", { action: "list_tabs" });
      if (turn === 1) {
        const listed = JSON.parse(messages.findLast((message) => message.role === "tool").content);
        const waitTab = listed.find((tab) => tab.url === `${base}/link-page`);
        assert.ok(waitTab, "the wait fixture tab is listed for the chat tool");
        return request("browser", { action: "wait_for", tab: waitTab.id, selector: "#marker", state: "visible" });
      }
      return stream(res, { content: "wait-ok" }, "stop");
    }
    if (intent === "read-mode") return turn === 0 ? request("browser_js", { action: "read_source" }) : stream(res, { content: "read-ok" }, "stop");
    if (intent === "detached-source") {
      assert.ok(!text.includes("Original tab for this turn (metadata)"), "the detached original does not reach the model prompt");
      return turn === 0 ? request("browser_js", { action: "read_source" }) : stream(res, { content: "detached-ok" }, "stop");
    }
    if (intent === "blocked-source") return turn === 0 ? request("browser_js", { scope: "source", effect: "read", code: "return await page.title();" }) : stream(res, { content: "blocked-ok" }, "stop");
    if (intent.startsWith("source-repeat-read-")) return turn === 0 ? request("browser_js", { scope: "source", effect: "read", request_id: intent, wait_ms: 4000, deadline_ms: 3000, code: "return await page.locator('textarea[name=q], input[name=q], #draft').evaluateAll(els => els.map(e => e.tagName));" }) : stream(res, { content: "source-repeat-ok" }, "stop");
    if (intent.startsWith("source-oopif-read-")) return turn === 0 ? request("browser_js", { scope: "source", effect: "read", request_id: intent, wait_ms: 4000, deadline_ms: 3000, code: `
      let child;
      for (let attempt = 0; attempt < 100 && !child; attempt++) {
        child = page.frames().find((frame) => frame.url().includes('[::1]'));
        if (!child) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(child, 'the OOPIF child joined Playwright');
      await child.locator('#oopif-draft').waitFor({ state: 'attached' });
      return { url: child.url(), tags: await child.locator('#oopif-draft').evaluateAll((elements) => elements.map((element) => element.tagName)) };
    ` }) : stream(res, { content: "source-oopif-ok" }, "stop");
    if (intent === "scope-switch") {
      if (turn === 0) return request("browser_js", { scope: "source", effect: "read", code: `await page.goto(${JSON.stringify(base + "/source-result")}); return 'navigated';` });
      if (turn === 1) return request("browser_js", { effect: "read", code: "assert.equal(pages().length, 0); return 'dedicated-empty';" });
      if (turn === 2) return request("browser_js", { scope: "source", effect: "read", code: `assert.equal(page.url(), ${JSON.stringify(base + "/source-result")}); return 'original-retained';` });
      return stream(res, { content: "scope-ok" }, "stop");
    }
    if (intent === "source-takeover") {
      if (turn === 0) return request("browser_js", { scope: "source", effect: "read", code: "assert.equal(pages().length, 1); return 'attached';" });
      if (turn === 1) {
        await waitFor("user navigates original tab", () => navigated);
        return request("browser_js", { scope: "source", effect: "read", code: "assert.equal(pages().length, 0); return 'released';" });
      }
      return stream(res, { content: "takeover-ok" }, "stop");
    }
    if (intent === "source-mode") {
      if (turn > 0) return stream(res, { content: "source-ok" }, "stop");
      await waitFor("user switches tabs", () => switched);
      return request("browser_js", { scope: "source", effect: "mutate", request_id: "fill-original", code: `
        assert.equal(pages().length, 1);
        assert.equal(page.url(), ${JSON.stringify(base + "/original")});
        assert.equal(await page.locator('#draft').inputValue(), 'user typed');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('draft')), 'original session');
        await assert.rejects(context.newPage(), /task scope/);
        assert.equal(await page.evaluate(url => fetch(url).then(() => false, () => true), ${JSON.stringify(base + "/redirect")}), true);
        await page.locator('#draft').fill('agent filled', { timeout: 5000 });
        await page.getByRole('button', { name: 'Apply' }).click({ timeout: 5000 });
        return await page.locator('#count').innerText();
      ` });
    }
    if (intent === "cursor-mode") {
      // ADR 0038: the agent cursor follows the task's input on the original tab. Each run ends before
      // the next model turn, so the overlay state is read between runs, while the cursor is still shown.
      if (turn === 0) return request("browser_js", { scope: "source", effect: "mutate", request_id: "cursor-click", code: `
        const box = await page.locator('#draft').boundingBox();
        const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        await page.mouse.click(point.x, point.y, { label: 'focus the draft field' });
        return point;
      ` });
      if (turn === 1) {
        cursorStates.click = await readCursorWhen((state) => state?.shown, 5000).catch((error) => ({ error: error.message }));
        return request("browser_js", { scope: "source", effect: "mutate", request_id: "cursor-type", code: `
          agentLabel('type into the draft');
          await page.locator('#draft').fill('cursor typed', { timeout: 5000 });
          return 'typed';
        ` });
      }
      if (turn === 2) {
        cursorStates.type = await readCursorWhen((state) => state?.label === 'type into the draft', 5000).catch((error) => ({ error: error.message, state: null, receipt: requests.findLast((entry) => entry.intent === "cursor-mode")?.result }));
        return request("browser_js", { scope: "source", effect: "mutate", request_id: "cursor-move", code: `
          await page.mouse.move(20, 20, { steps: 3, label: 'move toward the corner' });
        ` });
      }
      if (turn === 3) {
        cursorStates.move = await readCursorWhen((state) => state?.label === 'move toward the corner' && state.x === 20, 5000).catch((error) => ({ error: error.message }));
        return request("browser_js", { scope: "source", effect: "mutate", request_id: "cursor-plain-click", code: `
          const box = await page.locator('#draft').boundingBox();
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        ` });
      }
      if (turn === 4) {
        cursorStates.plainClick = await readCursorWhen((state) => state?.kind === 'release', 5000).catch((error) => ({ error: error.message }));
        return stream(res, { content: "cursor-ok" }, "stop");
      }
    }
    if (intent === "http-errors") return turn === 0 ? request("browser_js", { effect: "read", request_id: "http-errors", code: `
      const p = await context.newPage(); usePage(p);
      const statuses = {};
      for (const path of ['/404', '/500', '/429', '/503-retry', '/503-plain']) {
        statuses[path] = (await p.goto(${JSON.stringify(base)} + path + '?secret=do-not-record')).status();
      }
      await p.goto(${JSON.stringify(base + "/empty")});
      const failedPage = await context.newPage();
      try { await failedPage.goto(${JSON.stringify(base + "/nav-abort")}); } catch {}
      await failedPage.close();
      await p.goto(${JSON.stringify(base + "/empty")});
      const api = await p.evaluate(async (origin) => {
        const http = await fetch(origin + '/api-500?token=do-not-record').then(r => r.status);
        const post = await fetch(origin + '/api-post-500?token=do-not-record', { method: 'POST', body: 'fixture' }).then(r => r.status);
        const auth = await fetch(origin + '/api-401').then(r => r.status);
        const failed = await fetch(origin + '/api-abort').then(() => false, () => true);
        const image = document.createElement('img');
        image.src = origin + '/missing-image?secret=do-not-record';
        const imageDone = new Promise(resolve => { image.onload = () => resolve(false); image.onerror = () => resolve(true); });
        document.body.appendChild(image);
        return { http, post, auth, failed, imageFailed: await imageDone };
      }, ${JSON.stringify(base)});
      return { statuses, api };
    ` }) : stream(res, { content: "http-errors-ok" }, "stop");
    if (intent === "auth-handoff" || intent === "access-handoff") {
      const path = intent === "auth-handoff" ? "/401" : "/403";
      return turn === 0 ? request("browser_js", { effect: "read", request_id: intent, code: `const p = await context.newPage(); usePage(p); const response = await p.goto(${JSON.stringify(base + path)}); return response.status();` }) : stream(res, { content: "handoff-ok" }, "stop");
    }
    if (intent === "timeout-catch") return turn === 0 ? request("browser_js", { effect: "read", request_id: "timeout-catch", deadline_ms: 5000, code: `
      const p = await context.newPage(); usePage(p);
      try { await p.goto(${JSON.stringify(base + "/slow-nav?secret=do-not-record")}, { timeout: 100 }); }
      catch (error) { if (error.name !== 'TimeoutError') throw error; }
      try { await p.waitForURL(${JSON.stringify(base + "/never-ready")}, { timeout: 100 }); }
      catch (error) { if (error.name !== 'TimeoutError') throw error; }
      return 'caught-and-returned';
    ` }) : stream(res, { content: "timeout-ok" }, "stop");
    if (intent === "missing-content") return turn === 0 ? request("browser_js", { effect: "read", request_id: "missing-content", code: `
      const p = await context.newPage(); usePage(p); await p.goto(${JSON.stringify(base + "/empty")});
      if (await p.locator('#required-result').count() === 0) reportIssue('TARGET_NOT_READY');
      return 'missing-reported';
    ` }) : stream(res, { content: "missing-ok" }, "stop");
    if (intent === "async-receipt") {
      const code = "await new Promise(resolve => setTimeout(resolve, 600)); return 'async-finished';";
      if (turn === 0) return request("browser_js", { effect: "read", request_id: "async-job", wait_ms: 30, deadline_ms: 5000, code });
      if (turn === 1) return request("browser_js", { effect: "read", request_id: "async-job", wait_ms: 0, deadline_ms: 5000, code });
      if (turn === 2) return request("browser_js", { action: "query_receipt", request_id: "async-job", wait_ms: 5000 });
      return stream(res, { content: "async-ok" }, "stop");
    }
    if (intent === "deadline-mode") return turn === 0 ? request("browser_js", { effect: "read", request_id: "deadline-job", wait_ms: 5000, deadline_ms: 1500, code: `
      const p = await context.newPage(); usePage(p); await p.goto(${JSON.stringify(base + "/work")}); while (true) {}
    ` }) : stream(res, { content: "deadline-ok" }, "stop");
    if (intent === "worker-exit-mode") return turn === 0 ? request("browser_js", { effect: "read", request_id: "worker-exit-job", code: `
      const p = await context.newPage(); usePage(p); await p.goto(${JSON.stringify(base + "/work")}); process.exit(7);
    ` }) : stream(res, { content: "worker-exit-ok" }, "stop");
    if (intent === "role-mode") return turn === 0 ? request("browser_js", { effect: "read", request_id: "role-job", code: `
      const resultPage = await context.newPage(); await resultPage.goto(${JSON.stringify(base + "/work")}); usePage(resultPage); setPageRole('result');
      const scratch = await context.newPage(); await scratch.goto(${JSON.stringify(base + "/extra")});
      try { return { opened: pages().length, resultUrl: resultPage.url() }; }
      finally { await scratch.close(); }
    ` }) : stream(res, { content: "roles-ok" }, "stop");
    if (intent === "inventory-mode") {
      if (turn === 0 || turn === 2) return request("browser_js", { action: "list_tabs" });
      if (turn >= 3) return stream(res, { content: "inventory-ok" }, "stop");
      return request("browser_js", { effect: "read", request_id: "inventory-open", code: `
        usePage(await context.newPage()); await page.goto(${JSON.stringify(base + "/kept")}); setPageRole('result'); return 'opened';
      ` });
    }
    if (intent === "inventory-stuck") {
      if (turn === 0) return request("browser_js", { scope: "source", effect: "read", request_id: "inventory-stuck-source", wait_ms: 0, deadline_ms: 30000, code: "await new Promise(() => {});" });
      if (turn === 1) return request("browser_js", { action: "list_tabs" });
      if (turn === 2) return request("browser_js", { action: "query_receipt", request_id: "inventory-stuck-source", wait_ms: 2000 });
      if (turn === 3) return request("browser_js", { action: "finish" });
      return stream(res, { content: "inventory-stuck-ok" }, "stop");
    }
    if (intent === "source-popup-inventory") {
      if (turn === 0) return request("browser_js", { scope: "source", effect: "read", request_id: "source-popup-open", code: `
        const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('#open-source-popup').click()]);
        await popup.waitForLoadState('domcontentloaded'); return pages().length;
      ` });
      if (turn === 1 || turn === 3) return request("browser_js", { action: "list_tabs" });
      if (turn === 2) return request("browser_js", { scope: "task", effect: "read", request_id: "source-popup-task", code: "return pages().length;" });
      return stream(res, { content: "source-popup-inventory-ok" }, "stop");
    }
    if (intent === "claim-mode") {
      if (turn === 0) return request("browser_js", { effect: "read", request_id: "claim-refused", code: `
        await assert.rejects(claimTab(${JSON.stringify(otherId)}), /blocklist/, "a tab on the blocklist is not claimed");
        await assert.rejects(claimTab(${JSON.stringify(originalId)}), /use scope 'source'/, "the original tab keeps its own scope");
        return 'refused';
      ` });
      if (turn === 1) return request("browser_js", { effect: "read", request_id: "claim-read", code: `
        const claimed = await claimTab(${JSON.stringify(claimTargetId)}); usePage(claimed);
        return await claimed.locator('p').innerText();
      ` });
      if (turn === 2) return request("browser_js", { effect: "read", request_id: "claim-mix", code: `
        const claimed = pages().find((open) => open.url() === ${JSON.stringify(base + "/claim-target")});
        const task = await context.newPage(); await task.goto(${JSON.stringify(base + "/work")});
        return pages().length;
      ` });
      if (turn === 3) return request("browser_js", { scope: "source", effect: "read", code: "return pages().length;" });
      if (turn === 4) return request("browser_js", { effect: "read", request_id: "claim-reclaim", code: `
        const claimed = await claimTab(${JSON.stringify(claimTargetId)}); usePage(claimed);
        assert.equal(await claimed.locator('p').innerText(), 'Fixture content'); return 'reclaimed:' + pages().length;
      ` });
      if (turn === 5) return request("browser_js", { effect: "read", request_id: "claim-same-address", code: `
        const twin = await context.newPage(); await twin.goto(${JSON.stringify(base + "/claim-target")});
        const list = await tabList();
        setPageRole('result', twin);
        await twin.close();
        return [...new Set(list.tabs.filter((tab) => tab.url === ${JSON.stringify(base + "/claim-target")}).map((tab) => tab.role))].sort().join(',');
      ` });
      if (turn === 6) return request("browser_js", { action: "list_tabs" });
      if (turn === 7) return request("browser_js", { effect: "read", request_id: "claim-kept", code: `
        const claimed = pages().find((open) => open.url() === ${JSON.stringify(base + "/claim-target")});
        const refused = {};
        for (const [name, attempt] of Object.entries({ role: () => setPageRole('result', claimed), settle: () => settleToOriginal(claimed) })) {
          refused[name] = await Promise.resolve().then(attempt).then(() => 'unexpected success', (error) => error.message);
        }
        return refused;
      ` });
      if (turn === 8) {
        await waitFor("user navigates the claimed tab", () => claimNavigated);
        return request("browser_js", { effect: "read", request_id: "claim-revoked", code: "return pages().map((open) => open.url()).join(' ');"});
      }
      if (turn === 9) return request("browser_js", { effect: "read", request_id: "claim-close", code: `
        const claimed = await claimTab(${JSON.stringify(claimCloseId)}); usePage(claimed);
        await claimed.close();
        return pages().length;
      ` });
      if (turn === 10) return request("browser_js", { effect: "read", request_id: "claim-close-unload", code: `
        const claimed = await claimTab(${JSON.stringify(claimUnloadId)}); usePage(claimed);
        // Playwright returns from this close as soon as Page.close is acknowledged, so the script
        // waits for the page's own close event before it counts the pages it left behind.
        const closed = claimed.waitForEvent('close', { timeout: 5000 }).catch(() => {});
        await claimed.close({ runBeforeUnload: true });
        await closed;
        return pages().length;
      ` });
      return stream(res, { content: "claim-ok" }, "stop");
    }
    if (intent === "claim-popup-mode") {
      if (turn === 0) return request("browser_js", { effect: "read", request_id: "claim-popup-open", code: `
        const claimed = await claimTab(${JSON.stringify(claimTargetId)}); usePage(claimed);
        const [popup] = await Promise.all([claimed.waitForEvent('popup'), claimed.locator('#open-source-popup').click()]);
        await popup.waitForLoadState('domcontentloaded');
        return pages().length;
      ` });
      return stream(res, { content: "claim-popup-ok" }, "stop");
    }
    if (intent === "reuse-mode") return answered ? stream(res, { content: "reuse-ok" }, "stop") : request("browser_js", { effect: "read", request_id: "reuse-page", code: `
      assert.equal(pages().length, 1, 'the kept result page rejoins the turn');
      const kept = pages()[0]; assert.equal(kept.url(), ${JSON.stringify(base + "/kept")}); usePage(kept); await kept.reload(); return 'reused';
    ` })
    if (intent === "reuse-moved") return answered ? stream(res, { content: "reuse-moved-ok" }, "stop") : request("browser_js", { effect: "read", request_id: "reuse-moved", code: "assert.equal(pages().length, 0, 'a page the user moved is not taken back'); return 'not-adopted';" })
    if (intent === "settle-mode") {
      if (turn === 0) return request("browser_js", { effect: "read", request_id: "settle-wrong", code: `
        const p = await context.newPage(); usePage(p); await p.goto(${JSON.stringify(base + "/work")});
        try { await settleToOriginal(p); return 'unexpected success'; } catch (error) { return error.message; }
      ` });
      if (turn === 1) return request("browser_js", { effect: "read", request_id: "settle-right", code: `
        const p = pages().find((open) => open.url() === ${JSON.stringify(base + "/work")}); usePage(p);
        await p.goto(${JSON.stringify(base + "/user-navigates")}); setPageRole('result'); return await settleToOriginal(p);
      ` });
      return stream(res, { content: "settle-ok" }, "stop");
    }
    if (intent === "unload-close-mode") {
      if (turn === 0) return request("browser_js", { effect: "read", request_id: "unload-close", code: `
        const guarded = ${JSON.stringify(base + "/guarded")};
        const first = await context.newPage(); usePage(first); await first.goto(guarded);
        await first.close();
        const second = await context.newPage(); usePage(second); await second.goto(guarded);
        await second.close({ runBeforeUnload: true });
        const guarded3 = await context.newPage(); usePage(guarded3); await guarded3.goto(guarded);
        setPageRole('result');
        // The host answers the close command before the page's native view finishes closing, so a
        // page drops out of pages() a beat later; a dialog would have hung the close() itself.
        for (let i = 0; i < 500 && pages().length > 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        const left = pages().map((open) => open.url()).join(" ");
        return left === guarded ? "kept one" : "left over: " + left;
      ` });
      return stream(res, { content: "unload-close-ok" }, "stop");
    }
    if (intent === "unload-close-reuse") return answered ? stream(res, { content: "unload-close-reuse-ok" }, "stop") : request("browser_js", { effect: "read", request_id: "unload-reuse", code: `
      const guarded = ${JSON.stringify(base + "/guarded")};
      if (pages().length !== 1) return "expected the kept result page, got " + pages().map((open) => open.url()).join(" ");
      const kept = pages()[0];
      if (kept.url() !== guarded) return "the reused page is at " + kept.url();
      usePage(kept);
      await kept.close({ runBeforeUnload: true });
      for (let i = 0; i < 500 && pages().length > 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      return pages().map((open) => open.url()).join(" ") || "closed both";
    ` })
    if (intent === "source-role-mode") return answered ? stream(res, { content: "source-role-ok" }, "stop") : request("browser_js", { scope: "source", effect: "read", request_id: "source-role", code: "try { setPageRole('result'); return 'unexpected success'; } catch (error) { return error.message; }" })
    if (intent === "pinned-viewport") return turn === 0 ? request("browser_js", { effect: "read", request_id: "pinned-viewport", code: `
      const p = await context.newPage(); usePage(p);
      await p.setViewportSize({ width: 1440, height: 1100 });
      await p.goto(${JSON.stringify(base + "/pinned")});
      return { width: await p.evaluate(() => innerWidth), viewport: p.viewportSize() };
    ` }) : stream(res, { content: "pinned-viewport-ok" }, "stop");
    if (intent === "page-events") return turn === 0 ? request("browser_js", { effect: "read", request_id: "page-events", code: `
      const p = await context.newPage(); usePage(p); await p.goto(${JSON.stringify(base + "/unstable")}); await p.waitForTimeout(250); return 'events-collected';
    ` }) : stream(res, { content: "events-ok" }, "stop");
    if (intent === "crash-mode") return turn === 0 ? request("browser_js", { effect: "read", request_id: "crash-job", code: `
      const p = await context.newPage(); usePage(p); await p.goto(${JSON.stringify(base + "/crash-ready")}); await p.waitForTimeout(1500); return 'crash-observed';
    ` }) : stream(res, { content: "crash-ok" }, "stop");
    if (intent === "stop-mode") return turn === 0 ? request("browser_js", { effect: "read", code: `const p = await context.newPage(); await p.goto(${JSON.stringify(base + "/stop-ready")}); while (true) {}` }) : stream(res, { content: "unexpected completion" }, "stop");
    if (intent === "helpers-mode") {
      if (turn === 0) return request("browser_js", { effect: "read", request_id: "helpers-write", code: "globalThis.bump = (n) => n + 1; const written = writeHelper('greet.mjs', 'export const greet = (n) => \"v1 \" + n;\\n'); return { suffix: written.endsWith('greet.mjs'), saved: helpers().length };" });
      if (turn === 1) return request("browser_js", { effect: "read", request_id: "helpers-load", code: "const first = await loadHelper('greet.mjs'); writeHelper('greet.mjs', 'export const greet = (n) => \"v2 \" + n;\\n'); const second = await loadHelper('greet.mjs'); return { v1: first.greet(1), v2: second.greet(1), bump: globalThis.bump(41), listed: helpers().map(({ name }) => name) };" });
      return stream(res, { content: "helpers-ok" }, "stop");
    }
    if (intent === "shot-mode") return turn === 0 ? request("browser_js", { effect: "read", request_id: "shot-take", code: "const p = pages()[0] ?? await context.newPage(); usePage(p); await p.goto(" + JSON.stringify(base + "/ordinary") + "); return await p.screenshot();" }) : stream(res, { content: "shot-ok" }, "stop");
    if (intent === "nested-buffer") return turn === 0 ? request("browser_js", { effect: "read", request_id: "nested-buffer", code: `
      const p = pages()[0] ?? await context.newPage(); usePage(p); await p.goto(${JSON.stringify(base + "/ordinary")});
      return { text: "draft", mentions: 5, screenshot: await p.screenshot() };
    ` }) : stream(res, { content: "nested-buffer-ok" }, "stop");
    if (intent === "slow-shot") return turn === 0 ? request("browser_js", { effect: "read", request_id: "slow-shot", wait_ms: 60000, code: "const p = pages()[0] ?? await context.newPage(); usePage(p); const started = Date.now(); await p.goto(" + JSON.stringify(base + "/slow-font") + ", { waitUntil: \"commit\" }); await p.bringToFront(); await p.waitForFunction(() => document.fonts.status === \"loading\", null, { polling: 100 }); const shot = await p.screenshot(); return { elapsed: Date.now() - started, bytes: shot.length };" }) : stream(res, { content: "slow-shot-ok" }, "stop");
    if (turn < 2) return request("browser_js", { effect: "mutate", request_id: "apply-once", code: script() });
    if (turn === 2) return request("browser_js", { effect: "read", code: "assert.equal(await firstPage.locator('#count').innerText(), '1'); return 'retained';" });
    if (turn === 3) return request("browser_js", { action: "finish" });
    return stream(res, { content: "local-ok" }, "stop");
  }
  hits.push(req.url);
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" };
  if (req.url === "/redirect") return res.writeHead(302, { location: `${denied}/deny-target` }).end();
  const path = new URL(req.url, base).pathname;
  if (path === "/404" || path === "/500" || path === "/503-plain") return res.writeHead(path === "/404" ? 404 : path === "/500" ? 500 : 503, headers).end(`fixture ${path}`);
  if (path === "/401" || path === "/403" || path === "/429") return res.writeHead(Number(path.slice(1)), headers).end(`fixture ${path}`);
  if (path === "/503-retry") return res.writeHead(503, { ...headers, "retry-after": "1" }).end("fixture rate limit");
  if (path === "/api-500" || path === "/api-post-500") return res.writeHead(500, { ...headers, "content-type": "application/json" }).end('{"error":"fixture"}');
  if (path === "/api-401") return res.writeHead(401, { ...headers, "content-type": "application/json" }).end('{"error":"signed out"}');
  if (path === "/api-abort" || path === "/nav-abort") { req.socket.destroy(); return; }
  if (path === "/missing-image") return res.writeHead(404, headers).end("missing");
  if (path === "/slow-nav") { setTimeout(() => res.writeHead(200, headers).end("slow fixture"), 800); return; }
  if (path === "/slow-font") return res.writeHead(200, headers).end('<!doctype html><title>Slow font</title><style>@font-face { font-family: "SlowFixture"; src: url("/slow-font.woff2"); } p { font-family: "SlowFixture"; }</style><p>Slow font fixture</p>');
  // A capture waits for fonts, so a font that answers later than the 10s action default shows the
  // capture budget is in force on a real page.
  if (path === "/slow-font.woff2") { setTimeout(() => res.writeHead(200, { "content-type": "font/woff2", "cache-control": "no-store" }).end("fixture font"), 15000); return; }
  if (req.url === "/guarded") return res.writeHead(200, headers).end('<!doctype html><title>Guarded</title><script>window.addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = ""; });</script><p>Guarded fixture</p>');
  if (path === "/unstable") return res.writeHead(200, headers).end("<!doctype html><title>Unstable</title><script>setTimeout(() => alert('fixture dialog'), 0); setTimeout(() => { throw new Error('fixture page error') }, 20)</script>");
  if (req.url === "/task-sw.js") return res.writeHead(200, { ...headers, "content-type": "text/javascript" }).end("self.addEventListener('install', () => self.skipWaiting());");
  if (req.url === "/sign-in") headers["set-cookie"] = "demo=present; HttpOnly; SameSite=Lax; Path=/";
  if (req.url === "/extra") return res.writeHead(200, headers).end(req.headers.cookie?.includes("demo=present") ? "cookie present" : "missing cookie");
  if (req.url === "/document-with-frame") return res.writeHead(200, headers).end('<iframe src="/nested"></iframe>');
  if (req.url === "/nested") return res.writeHead(200, headers).end("nested content");
  if (req.url === "/link-page") return res.writeHead(200, headers).end('<!doctype html><title>Link fixture</title><p id="marker">link fixture page</p>');
  if (req.url === "/goto-page") return res.writeHead(200, headers).end('<!doctype html><title>Goto fixture</title><p>goto fixture page</p>');
  if (req.url === "/link-target") return res.writeHead(200, headers).end('<!doctype html><title>Link target</title><p id="landed">link target content</p>');
  if (req.url === "/source-oopif") return res.writeHead(200, headers).end(`<!doctype html><title>Source OOPIF</title><iframe src="${oopifBase}/nested"></iframe>`);
  return res.writeHead(200, headers).end(`<!doctype html><title>Task fixture</title><button onclick="count.textContent=Number(count.textContent)+1">Apply</button><button id="open-source-popup" onclick="window.open('/source-popup')">Open popup</button><div id=count>0</div><input id=draft><p>${req.url === "/original" ? "Original-only content" : "Fixture content"}</p>`);
});
const oopifServer = createServer((req, res) => {
  if (req.url === "/nested") return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end('<!doctype html><title>OOPIF child</title><input id="oopif-draft"><p>OOPIF child content</p>');
  res.writeHead(404).end();
});

async function main() {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  await new Promise((resolve, reject) => { oopifServer.once("error", reject); oopifServer.listen(0, "::1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  denied = `http://localhost:${server.address().port}`;
  oopifBase = `http://[::1]:${oopifServer.address().port}`;
  const window = await waitFor("shell window", () => BrowserWindow.getAllWindows()[0]);
  const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  // A real hit-tested click: Electron drag regions swallow renderer-synthesized events, so the
  // strip's group chip (which sits inside the strip's drag region) can only be clicked through
  // the input pipeline.
  const clickAt = async (selector) => {
    // The strip's input events are dropped while the window lacks system focus (CI flake).
    window.focus();
    const point = await js((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const box = el.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    }, selector);
    if (!point) throw new Error(`clickAt: ${selector} not found`);
    for (const type of ["mouseDown", "mouseUp"]) window.webContents.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
  };
  await waitFor("shell preload", () => js(() => Boolean(window.piBrowser?.settings)));
  await js((baseUrl) => window.piBrowser.settings.save({ blockedSites: ["localhost"], selectedModel: { providerId: "custom-task-test", modelId: "test" }, customProviders: [{ id: "custom-task-test", name: "Fixture", api: "openai-completions", baseUrl, models: [{ id: "test" }] }] }), `${base}/v1`);
  const original = await js((url) => window.piBrowser.tabs.create(url), `${base}/sign-in`);
  const other = await js((url) => window.piBrowser.tabs.create(url), `${denied}/ordinary`);
  const origContents = await waitFor("signed-in ordinary page", () => webContents.getAllWebContents().find((contents) => contents.getURL() === `${base}/sign-in` && !contents.isLoading()));
  await origContents.loadURL(`${base}/original`);
  await waitFor("ordinary blocked-domain page", () => webContents.getAllWebContents().find((contents) => contents.getURL() === `${denied}/ordinary`));
  originalId = original.id;
  otherId = other.id;
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  const run = (text, mode) => js((text, mode) => window.piBrowser.agent.prompt(text, { mode }), text, mode);
  const readTask = (id) => JSON.parse(readFileSync(join(profile, "tasks", id, "task.json"), "utf8"));
  const outcome = (id) => waitFor(`terminal task ${id}`, () => readTask(id).outcome);
  const readLog = (id, file) => readFileSync(join(profile, "tasks", id, file), "utf8").trim().split("\n").map(JSON.parse);
  const list = () => js(() => window.piBrowser.tabs.list());
  const originalTabs = (await list()).map(({ id }) => id);
  const read = await run("read-mode", "local");
  assert.equal(await outcome(read), "done");
  assert.match(JSON.stringify(requests.find(({ intent, result }) => intent === "read-mode" && result)?.result), /Original-only content/);
  const detached = await js(() => window.piBrowser.agent.prompt("detached-source", { mode: "local", sourceDetached: true }));
  assert.equal(await outcome(detached), "done");
  const detachedReply = requests.find(({ intent, result }) => intent === "detached-source" && result)?.result;
  assert.match(JSON.stringify(detachedReply), /original.*(?:unavailable|not available)/i);
  assert.doesNotMatch(JSON.stringify(detachedReply), /Original-only content/);
  assert.equal(readTask(detached).sourceDetached, true);
  assert.equal(readTask(detached).sourceUrl, undefined);
  const claimChecks = async () => {
    const claimTarget = await js((url) => window.piBrowser.tabs.create(url), `${base}/claim-target`);
    const closeTarget = await js((url) => window.piBrowser.tabs.create(url), `${base}/claim-close`);
    const unloadTarget = await js((url) => window.piBrowser.tabs.create(url), `${base}/claim-close-unload`);
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
    claimTargetId = claimTarget.id;
    claimCloseId = closeTarget.id;
    claimUnloadId = unloadTarget.id;
    const claim = await run("claim-mode", "local");
    await waitFor("model reached the revoke step", () => requests.filter(({ intent }) => intent === "claim-mode").length >= 9, 40000).catch((error) => {
    console.error("claim-mode receipts", JSON.stringify((() => { try { return readLog(claim, "browser-receipts.jsonl").map(({ id, result }) => [id, result?.status, String(result?.message).slice(0, 400)]); } catch { return "none yet"; } })()));
    console.error("claim-mode replies", JSON.stringify(requests.filter(({ intent }) => intent === "claim-mode").map(({ result }) => result)).slice(0, 2000));
    throw error;
  });
  const claimReceipt = readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-read").result;
  assert.equal(claimReceipt.status, "ok", claimReceipt.message);
  assert.equal(claimReceipt.value, "Fixture content", "a claimed tab is read where it is, without reopening it");
  const kept = readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-kept").result;
  assert.equal(kept.status, "ok", kept.message);
  const keptValue = kept.value;
  assert.equal(readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-mix").result.value, 2, "a claimed tab and a task page can be used in one script");
  assert.match(keptValue.role, /setPageRole applies to task pages only/);
  assert.match(keptValue.settle, /not a task page/);
  const twins = readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-same-address").result;
  assert.equal(twins.status, "ok", twins.message);
  assert.equal(twins.value, "scratch,user-original", "a task page at the claimed tab's address keeps its own role");
  assert.deepEqual(kept.outcome.pageRoles.filter((entry) => entry.pageUrl === `${base}/claim-target`).map((entry) => entry.role), ["user-original"], "a receipt never gives a claimed tab a task page's role");
  assert.equal(readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-reclaim").result.value, "reclaimed:2", "a scope change does not drop a claimed tab");
  const claimListings = () => requests.filter(({ intent, result }) => intent === "claim-mode" && result).map(({ result }) => result).filter((result) => typeof result === "string" && result.includes('"tabId"')).map((result) => JSON.parse(result));
  await waitFor("model listed the claimed tab", () => claimListings().length >= 1);
  const claimListing = claimListings().at(-1).tabs.find((tab) => tab.url === `${base}/claim-target`);
  assert.deepEqual({ role: claimListing.role, offered: claimListing.claimable }, { role: "user-original", offered: undefined }, "a claimed tab is listed with the user's role and is not offered again");
  assert.ok(!(await list()).some(({ active, id }) => active && id === claimTarget.id), "claiming a tab leaves it where the user left it");
  assert.ok((await list()).some(({ active, id }) => active && id === original.id), "the user's tab is still in front after a claim");
  // The user takes the tab back by navigating it, which needs that tab in front.
  await js((id) => window.piBrowser.tabs.activate(id), claimTarget.id);
  await js((url) => window.piBrowser.tabs.navigate(url), `${base}/user-moved-claim`);
  claimNavigated = true;
  await waitFor("claim-mode finished", () => readTask(claim).outcome === "done", 40_000);
  if (await outcome(claim) !== "done") {
    console.error({ receipts: readLog(claim, "browser-receipts.jsonl").map(({ id, result }) => [id, result?.status, result?.message]), replies: requests.filter(({ intent, result }) => intent === "claim-mode").map(({ result }) => result) });
    assert.fail("claim-mode did not finish cleanly");
  }
  const moved = (await list()).find(({ id }) => id === claimTarget.id);
    assert.equal(moved?.url, `${base}/user-moved-claim`, "the user's tab stays open where the user navigated it");
    assert.equal(moved.taskRole, undefined, "a tab the user took back carries no task role");
  assert.equal(readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-revoked").result.value, `${base}/work`, "a tab the user navigates leaves the task");
  const claimRevoked = readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-revoked").result;
  assert.deepEqual(claimRevoked.outcome.closedPages, [], "a claim the user took back is not reported as a closed page");
  const claimClose = readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-close").result;
  const claimCloseUnload = readLog(claim, "browser-receipts.jsonl").find(({ id, result }) => result && id === "claim-close-unload").result;
  assert.equal(claimClose.value, 1, "closing a claimed tab leaves the task's own page");
  assert.equal(claimCloseUnload.value, 1, "closing a claimed tab through beforeunload leaves the task's own page");
  assert.ok(claimClose.outcome.closedPages.includes(`${base}/claim-close`), "the receipt reports the claimed tab the model closed");
  assert.ok(claimCloseUnload.outcome.closedPages.includes(`${base}/claim-close-unload`), "the beforeunload close path reports it too");
  await waitFor("the claimed tabs the model closed leave the rail", async () => !(await list()).some(({ id }) => id === closeTarget.id || id === unloadTarget.id));
  assert.ok((await list()).some(({ id, url }) => id === claimTarget.id && url === `${base}/user-moved-claim`), "the tab the user navigated stays open");
  };
  assert.deepEqual((await list()).map(({ id }) => id), originalTabs);
  await origContents.executeJavaScript("document.querySelector('#draft').value='user typed'; sessionStorage.setItem('draft', 'original session');");
  const source = await run("source-mode", "local");
  await js((id) => window.piBrowser.tabs.activate(id), other.id);
  switched = true;
  assert.equal(await outcome(source), "done-warnings");
  const sourceResult = readLog(source, "browser-receipts.jsonl").find(({ result }) => result)?.result;
  assert.equal(sourceResult.status, "ok", sourceResult.message);
  assert.equal(sourceResult.value, "1");
  const sourceTraces = readLog(source, "task.jsonl").filter((event) => event.kind === "browser-trace").map((event) => event.trace);
  for (const stage of ["source.open", "source.policy", "source.attach", "adapter.connect", "cdp.send", "cdp.receive", "host.command", "script"]) {
    assert.ok(sourceTraces.some((event) => event.stage === stage), `source trace includes ${stage}`);
  }
  assert.ok(sourceTraces.some((event) => event.stage === "script" && event.phase === "ok" && event.requestId === "fill-original"));
  const attachCommand = sourceTraces.find((event) => event.stage === "source.attach")?.commandId;
  assert.ok(sourceTraces.some((event) => event.stage === "host.command" && event.commandId === attachCommand && event.method === "Target.setAutoAttach"));
  assert.ok(!JSON.stringify(sourceTraces).includes("agent filled"), "trace excludes script text and CDP payloads");
  assert.equal(await origContents.executeJavaScript("document.querySelector('#draft').value"), "agent filled");
  assert.deepEqual((await list()).map(({ id }) => id), originalTabs);
  assert.equal((await list()).find(({ active }) => active).id, other.id);
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  cursorContents = origContents;
  const cursorRun = await run("cursor-mode", "local");
  assert.equal(await outcome(cursorRun), "done");
  assert.ok(!cursorStates.click?.error && !cursorStates.type?.error, `cursor overlay captures: ${JSON.stringify(cursorStates)}`);
  const cursorLog = readLog(cursorRun, "browser-receipts.jsonl");
  const clickPoint = cursorLog.find(({ id, result }) => result && id === "cursor-click").result.value;
  assert.equal(cursorLog.find(({ id, result }) => result && id === "cursor-type").result.value, "typed");
  assert.deepEqual({ shown: cursorStates.click.shown, label: cursorStates.click.label, kind: cursorStates.click.kind }, { shown: true, label: "focus the draft field", kind: "release" }, "a page.mouse label names the click and the cursor stays on the page");
  assert.ok(Math.abs(cursorStates.click.x - clickPoint.x) <= 1 && Math.abs(cursorStates.click.y - clickPoint.y) <= 1, `cursor at the click point ${JSON.stringify({ cursor: cursorStates.click, clickPoint })}`);
  assert.deepEqual({ shown: cursorStates.type.shown, label: cursorStates.type.label, kind: cursorStates.type.kind }, { shown: true, label: "type into the draft", kind: "text" }, "agentLabel names the locator action that follows it");
  assert.equal(cursorStates.move.label, "move toward the corner", "all steps of a labelled move show the same label");
  assert.equal(cursorStates.plainClick.label, "点击", "a later click uses the default label");
  assert.equal(await origContents.executeJavaScript("document.querySelector('#draft').value"), "cursor typed");
  assert.equal(await origContents.executeJavaScript("document.querySelector('[data-pibrowser-agent-cursor]')?.shadowRoot"), null, "the overlay's shadow root stays closed to the page");
  await waitFor("cursor hidden after the turn", async () => !(await readCursor())?.shown);
  await js((id) => window.piBrowser.tabs.activate(id), other.id);
  const blocked = await run("blocked-source", "local");
  // The refused run only read: a failed observation stays on its own row and does not downgrade the
  // task (a mutating run's failure still does, see local-mode below).
  assert.equal(await outcome(blocked), "done");
  assert.match(readLog(blocked, "browser-receipts.jsonl").find(({ result }) => result)?.result?.message, /localhost.*blocklist/);
  assert.deepEqual((await list()).map(({ id }) => id), originalTabs);
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  for (const intent of ["source-repeat-read-1", "source-repeat-read-2"]) {
    const repeated = await run(intent, "local");
    assert.equal(await outcome(repeated), "done");
    const result = readLog(repeated, "browser-receipts.jsonl").find(({ result }) => result)?.result;
    assert.equal(result.status, "ok", result.message);
    assert.deepEqual(result.value, ["INPUT"]);
  }
  const task = await run("local-mode", "local");
  try { assert.equal(await outcome(task), "done-warnings"); } catch (error) {
    for (const name of ["task.jsonl", "browser-receipts.jsonl"]) {
      const file = join(profile, "tasks", task, name);
      if (existsSync(file)) console.error(readFileSync(file, "utf8"));
    }
    console.error({ requests, hits });
    throw error;
  }
  const receipts = readLog(task, "browser-receipts.jsonl");
  const applyResult = receipts.find(({ id, result }) => id === "apply-once" && result)?.result;
  assert.equal(applyResult.status, "ok", applyResult.message);
  assert.deepEqual(applyResult.value, { outcome: "dedicated-ok", count: 1 });
  assert.equal(receipts.filter(({ id }) => id === "apply-once").length, 3, "queued, running and final are appended in order");
  assert.deepEqual(receipts.filter(({ id }) => id === "apply-once").map((entry) => entry.result?.status ?? entry.phase), ["queued", "running", "ok"]);
  assert.ok(receipts.some(({ result }) => result?.value === "retained"));
  assert.ok(requests.filter(({ intent }) => intent === "local-mode").every(({ tools }) => tools.includes("browser_js") && !tools.some((name) => name.startsWith("page_"))));
  assert.equal(await origContents.executeJavaScript("document.querySelector('#count').textContent"), "1");
  assert.ok(hits.includes("/ordinary") && !hits.includes("/deny-target") && !hits.includes("/task-sw.js"));
  const helpersTask = await run("helpers-mode", "local");
  assert.equal(await outcome(helpersTask), "done");
  const helperRuns = readLog(helpersTask, "browser-receipts.jsonl").filter(({ id, result }) => id.startsWith("helpers-") && result?.value).map(({ result }) => result.value);
  assert.deepEqual(helperRuns[0], { suffix: true, saved: 1 }, "writeHelper saves the module and helpers() sees it");
  assert.deepEqual(helperRuns[1], { v1: "v1 1", v2: "v2 1", bump: 42, listed: ["greet.mjs"] }, "loadHelper returns the latest write, globalThis survives turns, helpers() lists modules");
  assert.equal(readFileSync(join(profile, "tasks", helpersTask, "browser-helpers", "greet.mjs"), "utf8"), 'export const greet = (n) => "v2 " + n;\n', "the helper module lands in the task directory");
  const shotTask = await run("shot-mode", "local");
  assert.equal(await outcome(shotTask), "done");
  assert.deepEqual(requests.filter(({ intent }) => intent === "shot-mode").map(({ toolImage }) => toolImage), [false, true], "the screenshot reaches the model in the follow-up request");
  const shotReceipt = readLog(shotTask, "browser-receipts.jsonl").find(({ id, result }) => id === "shot-take" && result?.value);
  const shot = shotReceipt.result.value;
  assert.ok(shot.screenshot.width > 0 && shot.screenshot.height > 0, "the screenshot receipt reports the image size");
  assert.ok(shot.currentPage && shot.currentPage.devicePixelRatio >= 1 && shot.currentPage.viewport.width > 0, "the screenshot receipt reports devicePixelRatio and the viewport");
  assert.match(shot.note, /page\.mouse\.click\(x \/ devicePixelRatio, y \/ devicePixelRatio\)/);
  const nestedTask = await run("nested-buffer", "local");
  assert.equal(await outcome(nestedTask), "done");
  const nested = readLog(nestedTask, "browser-receipts.jsonl").find(({ id, result }) => id === "nested-buffer" && result)?.result;
  assert.equal(nested.status, "ok", nested.message);
  assert.equal(nested.value.text, "draft");
  assert.equal(nested.value.mentions, 5);
  assert.equal(nested.value.screenshot.type, "Buffer", "a buffer inside the returned value becomes a size marker");
  assert.ok(nested.value.screenshot.bytes > 100, "the marker reports the real size");
  assert.match(nested.value.screenshot.note, /return the buffer itself/);
  const nestedModelResult = String(requests.filter(({ intent }) => intent === "nested-buffer").at(-1).result ?? "");
  assert.ok(nestedModelResult.length < 5_000, `the model reads a small receipt (${nestedModelResult.length} characters)`);
  assert.ok(!nestedModelResult.includes('"data"'), "no byte array reaches the model");
  const tabs = await js(() => window.piBrowser.tabs.list());
  assert.equal(tabs.find(({ active }) => active).id, original.id);
  assert.ok(!tabs.some(({ url, id }) => url === `${base}/original` && id !== original.id), "the original URL is not cloned");
  assert.ok(tabs.some(({ url }) => url === `${base}/work`));
  assert.ok(tabs.some(({ url }) => url === `${base}/extra`));
  assert.ok(tabs.some(({ id }) => id === other.id));
  const scopeSwitch = await run("scope-switch", "local");
  assert.equal(await outcome(scopeSwitch), "done");
  assert.deepEqual(readLog(scopeSwitch, "browser-receipts.jsonl").flatMap(({ result }) => result ? [result.value] : []), ["navigated", "dedicated-empty", "original-retained"]);
  assert.deepEqual((await list()).map(({ id }) => id), tabs.map(({ id }) => id));
  const takeover = await run("source-takeover", "local");
  await waitFor("model received attach result", () => requests.filter(({ intent }) => intent === "source-takeover").length >= 2);
  await js((url) => window.piBrowser.tabs.navigate(url), `${base}/user-navigates`);
  await waitFor("user navigation commits", () => origContents.getURL() === `${base}/user-navigates`);
  navigated = true;
  assert.equal(await outcome(takeover), "done");
  assert.deepEqual(readLog(takeover, "browser-receipts.jsonl").flatMap(({ result }) => result ? [result.value] : []), ["attached", "released"]);
  const kept = await waitFor("retained task page", () => webContents.getAllWebContents().find((contents) => contents.getURL() === `${base}/extra`));
  await kept.loadURL(`${denied}/user-takeover`);
  assert.ok(hits.includes("/user-takeover"), "after finish the tab is released for ordinary browsing");
  const finalReceipt = (taskId, requestId) => readLog(taskId, "browser-receipts.jsonl").find((entry) => entry.id === requestId && entry.result)?.result;
  const taskEvents = (taskId) => readLog(taskId, "task.jsonl");

  const httpTask = await run("http-errors", "local");
  assert.equal(await outcome(httpTask), "done-warnings");
  const httpReceipt = finalReceipt(httpTask, "http-errors");
  assert.equal(httpReceipt.status, "ok", httpReceipt.message);
  const httpIssues = httpReceipt.issues;
  for (const [code, statuses] of [["NAVIGATION_HTTP_ERROR", [404, 500, 503]], ["SITE_RATE_LIMITED", [429, 503]], ["REQUEST_HTTP_ERROR", [401, 500, 500]]]) {
    assert.deepEqual(httpIssues.filter((issue) => issue.code === code).map((issue) => issue.status).sort(), statuses.sort(), code);
  }
  assert.ok(httpIssues.some((issue) => issue.code === "REQUEST_FAILED" && issue.url.endsWith("/api-abort")));
  assert.ok(httpIssues.some((issue) => issue.code === "REQUEST_HTTP_ERROR" && issue.method === "POST" && issue.status === 500 && issue.url.endsWith("/api-post-500")));
  assert.ok(httpIssues.some((issue) => issue.code === "NAVIGATION_FAILED" && issue.url.endsWith("/nav-abort")));
  assert.ok(!httpIssues.some((issue) => issue.code === "AUTHENTICATION_REQUIRED" && issue.url?.endsWith("/api-401")));
  assert.ok(!httpIssues.some((issue) => issue.url?.includes("missing-image")), "non-API resources are not API issues");
  assert.equal(httpIssues.find((issue) => issue.code === "NAVIGATION_HTTP_ERROR" && issue.status === 404)?.severity, "warning");
  assert.equal(httpIssues.find((issue) => issue.code === "NAVIGATION_HTTP_ERROR" && issue.status === 500)?.severity, "error");
  assert.ok(httpReceipt.outcome.pageRoles.every((entry) => !entry.pageUrl.includes("?")));
  assert.equal(httpReceipt.outcome.urlChanged, true);
  assert.equal(httpReceipt.outcome.url, `${base}/empty`);
  assert.ok(!JSON.stringify(httpReceipt).includes("do-not-record"), "queries never become durable evidence");

  const auth = await run("auth-handoff", "local");
  assert.equal(await outcome(auth), "needs-handoff");
  assert.equal(taskEvents(auth).find((event) => event.kind === "done")?.completion, "needs-handoff");
  assert.ok(finalReceipt(auth, "auth-handoff").issues.some((issue) => issue.code === "AUTHENTICATION_REQUIRED"));
  const authTab = (await list()).find((tab) => tab.url === `${base}/401`);
  assert.equal(authTab?.taskRole, "login-handoff");
  // Badges are gone (B-034): the handoff page now shows only through its task group.
  await waitFor("login handoff page in its task group", () => js((id) => Boolean(document.querySelector(`[data-tab-id="${id}"]`)) && Boolean(document.querySelector(".strip-task, .rail-task")), authTab.id));
  const access = await run("access-handoff", "local");
  assert.equal(await outcome(access), "needs-handoff");
  assert.ok(finalReceipt(access, "access-handoff").issues.some((issue) => issue.code === "SITE_ACCESS_BLOCKED"));
  assert.equal((await list()).find((tab) => tab.url === `${base}/403`)?.taskRole, "login-handoff");

  const timeout = await run("timeout-catch", "local");
  assert.equal(await outcome(timeout), "done-warnings");
  const timeoutReceipt = finalReceipt(timeout, "timeout-catch");
  assert.equal(timeoutReceipt.status, "ok");
  assert.equal(timeoutReceipt.value, "caught-and-returned");
  assert.ok(timeoutReceipt.issues.some((issue) => issue.code === "NAVIGATION_TIMEOUT" && issue.operation === "goto"));
  assert.ok(timeoutReceipt.issues.some((issue) => issue.code === "NAVIGATION_TIMEOUT" && issue.operation === "waitForURL"));
  assert.ok(!JSON.stringify(timeoutReceipt).includes("do-not-record"));

  const missing = await run("missing-content", "local");
  assert.equal(await outcome(missing), "needs-review");
  assert.ok(finalReceipt(missing, "missing-content").issues.some((issue) => issue.code === "TARGET_NOT_READY"));

  const asyncTask = await run("async-receipt", "local");
  assert.equal(await outcome(asyncTask), "done");
  const asyncResults = requests.filter((entry) => entry.intent === "async-receipt" && entry.result).map((entry) => JSON.parse(entry.result));
  assert.ok(asyncResults.some((receipt) => receipt.status === "running"), "short wait and duplicate in-flight submission return running without replay");
  assert.equal(asyncResults.filter((receipt) => receipt.status === "running").length, 2);
  assert.equal(asyncResults.at(-1).status, "ok");
  assert.equal(asyncResults.at(-1).value, "async-finished");
  assert.equal(readLog(asyncTask, "browser-receipts.jsonl").filter((entry) => entry.id === "async-job").length, 3, "query does not replay or append new work");
  const asyncEvents = taskEvents(asyncTask).filter((event) => event.kind === "browser-receipt" && event.requestId === "async-job");
  assert.deepEqual(asyncEvents.map((event) => event.status), ["queued", "running", "ok"], "each state is emitted exactly once, including the background final receipt");

  const deadline = await run("deadline-mode", "local");
  assert.equal(await outcome(deadline), "needs-review");
  const deadlineReceipt = finalReceipt(deadline, "deadline-job");
  assert.equal(deadlineReceipt.status, "uncertain");
  assert.deepEqual(deadlineReceipt.recovery.cancellation, { source: "deadline", phase: "running" });
  assert.equal(deadlineReceipt.recovery.pageStillResponsive, null);
  assert.ok(deadlineReceipt.recovery.retainedTabIds.length > 0);

  const workerExit = await run("worker-exit-mode", "local");
  assert.equal(await outcome(workerExit), "needs-review");
  const workerExitReceipt = finalReceipt(workerExit, "worker-exit-job");
  assert.equal(workerExitReceipt.status, "uncertain");
  assert.deepEqual(workerExitReceipt.recovery.cancellation, { source: "worker_exit", phase: "running" });
  assert.ok(workerExitReceipt.recovery.retainedTabIds.length > 0);

  const roles = await run("role-mode", "local");
  assert.equal(await outcome(roles), "done");
  const roleReceipt = finalReceipt(roles, "role-job");
  assert.equal(roleReceipt.outcome.openedPages.length, 2);
  assert.ok(roleReceipt.outcome.closedPages.some((url) => url === `${base}/extra`));
  const resultTab = (await list()).find((tab) => tab.taskRole === "result" && tab.url === `${base}/work`);
  assert.ok(resultTab, "result role survives finish");
  // The result tab carries no badge (B-034); it is a member of the conversation's task group.
  await waitFor("result page in its task group", () => js((id) => Boolean(document.querySelector(`[data-tab-id="${id}"]`)) && Boolean(document.querySelector(".strip-task, .rail-task")), resultTab.id));
  assert.equal(await js((id) => document.querySelector(`[data-tab-id="${id}"]`)?.getAttribute("aria-label")?.includes("任务："), resultTab.id), true, "the member tab names its task group");
  assert.ok((await list()).some((tab) => tab.id === original.id && tab.taskRole === "user-original"));

  // The group home (B-034) keeps its open-or-focus contract, now triggered through the tab menu's
  // host entry (the task tab toggles the group instead, Tabbit parity 2026-12-14).
  const workGroupId = resultTab.taskGroup?.id;
  assert.ok(workGroupId, "the result tab carries its conversation id");
  // The task is one ordinary tab named after its conversation, with its members inline after it.
  // The group id is a session file path, so on Windows it carries backslashes; escape them (and
  // quotes) for the CSS attribute string or the selector swallows the path separator.
  const groupId = workGroupId.replace(/[\\"]/g, "\\$&");
  const taskSel = (part = "") => [".strip-task", ".rail-task"].map((base) => `${base}[data-group-id="${groupId}"]${part ? ` ${part}` : ""}`).join(", ");
  // Tabbit's upgraded strip toggles the group from the task tab itself: member tabs leave the
  // strip until the next click and no page opens. The chevron keeps the same toggle.
  const memberSelector = `[data-tab-id="${resultTab.id}"]`;
  // A toggle opens no page: the tab count around each task-tab click must not change.
  const tabCount = async () => (await list()).length;
  const countBeforeCollapse = await tabCount();
  await clickAt(taskSel());
  await waitFor("task tab click collapses the group", () => js((sel) => !document.querySelector(sel), memberSelector));
  assert.equal(await tabCount(), countBeforeCollapse, "a task tab click opens no page");
  await clickAt(taskSel());
  await waitFor("task tab click expands the group again", () => js((sel) => Boolean(document.querySelector(sel)), memberSelector));
  assert.equal(await tabCount(), countBeforeCollapse, "the expanding task tab click opens no page either");
  await js((id) => window.piBrowser.tabs.openTaskGroupPage(id), workGroupId);
  await waitFor("task group home", () => js(() => document.querySelector(".task-group-page")?.querySelectorAll(".task-group-card").length >= 1));
  assert.equal(await js(() => document.querySelector(".task-group-head h1")?.textContent?.startsWith("任务：") ?? false), true, "the home shows the group's 任务：<title> name");
  // A second open while another tab is active must focus the existing home, not stack copies.
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  await js((id) => window.piBrowser.tabs.openTaskGroupPage(id), workGroupId);
  const refocused = await waitFor("group home refocused", async () => {
    const homes = (await list()).filter((tab) => tab.internalPage === "task-group");
    return homes.length === 1 && homes[0].active ? homes[0] : null;
  });
  assert.ok(refocused, "a second open reuses and focuses the open group home");
  const groupHomeId = (await list()).find((tab) => tab.internalPage === "task-group")?.id;
  if (groupHomeId) await js((id) => window.piBrowser.tabs.close(id), groupHomeId);
  // The chevron collapses the group: member tabs leave the strip until it is expanded again.
  await clickAt(taskSel(".chevron"));
  await waitFor("group collapsed", () => js((sel) => !document.querySelector(sel), memberSelector));
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  await js((id) => window.piBrowser.tabs.activate(id), resultTab.id);
  await waitFor("activating a hidden task tab expands its group", () => js((sel) => document.querySelector(sel)?.getAttribute("aria-selected") === "true", memberSelector));
  await js((id) => window.piBrowser.tabs.activate(id), original.id);

  const inventory = await run("inventory-mode", "local");
  assert.equal(await outcome(inventory), "done");
  const inventories = requests.filter(({ intent, result }) => intent === "inventory-mode" && result).map(({ result }) => JSON.parse(result)).filter((result) => result.tabs);
  assert.equal(inventories.length, 2, "list_tabs runs no model code, so it leaves no receipt to count as a turn");
  const originalEntry = { url: `${base}/user-navigates`, title: "Task fixture", role: "user-original", original: true };
  assert.deepEqual(inventories[0].tabs[0], originalEntry, "the inventory names the original tab first, before any page exists");
  const offered = inventories[0].tabs.find((tab) => tab.tabId === other.id);
  assert.deepEqual({ url: offered.url, claimable: offered.claimable }, { url: `${denied}/ordinary`, claimable: false }, "a tab on the blocklist is listed but not offered");
  assert.match(offered.reason, /blocklist/);
  assert.ok(inventories[0].tabs.slice(1).every((tab) => typeof tab.tabId === "string" && typeof tab.claimable === "boolean" && !tab.original), "every other tab is listed with its id and whether it can be claimed");
  assert.deepEqual(inventories[1].tabs.filter((tab) => tab.tabId === undefined).map(({ url, role, original }) => ({ url, role, original })), [
    { url: originalEntry.url, role: "user-original", original: true },
    { url: `${base}/kept`, role: "result", original: false },
  ]);
  assert.ok(readLog(inventory, "browser-receipts.jsonl").length > 0 && readLog(inventory, "browser-receipts.jsonl").every(({ id }) => id === "inventory-open"), "list_tabs writes no receipt");

  const stuckInventory = await run("inventory-stuck", "local");
  assert.equal(await outcome(stuckInventory), "needs-review");
  const stuckEvents = readLog(stuckInventory, "task.jsonl");
  const stuckListStart = stuckEvents.find((event) => event.kind === "tool" && event.phase === "start" && JSON.parse(event.input ?? '{}').action === "list_tabs");
  const stuckList = stuckEvents.find((event) => event.kind === "tool" && event.phase === "end" && event.callId === stuckListStart?.callId);
  assert.ok(stuckList, "the inventory answered while the source script was still running");
  assert.ok(stuckList.durationMs < 2000, `host inventory must not wait for the source deadline: ${stuckList.durationMs}ms`);
  assert.equal(JSON.parse(stuckList.output).tabs[0].url, `${base}/user-navigates`);
  const stuckTraces = stuckEvents.filter((event) => event.kind === "browser-trace").map((event) => event.trace);
  assert.ok(stuckTraces.some((event) => event.stage === "script" && event.phase === "start" && event.requestId === "inventory-stuck-source"), JSON.stringify({ traces: stuckTraces, events: stuckEvents.map((event) => ({ kind: event.kind, phase: event.phase, input: event.input, output: event.output, status: event.status })) }));
  assert.ok(!stuckTraces.some((event) => event.stage === "script" && event.phase === "ok" && event.requestId === "inventory-stuck-source"));
  assert.ok(!JSON.stringify(stuckTraces).includes("new Promise"), "trace never persists the script body");

  const sourcePopup = await run("source-popup-inventory", "local");
  assert.equal(await outcome(sourcePopup), "done");
  const popupListings = requests.filter(({ intent, result }) => intent === "source-popup-inventory" && result).map(({ result }) => JSON.parse(result)).filter((result) => result.tabs);
  assert.equal(popupListings.length, 2);
  const popupUrl = `${base}/source-popup`;
  assert.deepEqual(popupListings[0].tabs.filter((tab) => tab.url === popupUrl).map((tab) => ({ role: tab.role, original: tab.original, tabId: tab.tabId })), [{ role: "user-original", original: true, tabId: undefined }]);
  assert.deepEqual(popupListings[1].tabs.filter((tab) => tab.url === popupUrl).map((tab) => ({ role: tab.role, original: tab.original, claimable: tab.claimable })), [{ role: "user-original", original: false, claimable: true }], "a source popup never becomes a scratch task page during scope handoff");
  const popupTabId = popupListings[1].tabs.find((tab) => tab.url === popupUrl)?.tabId;
  if (popupTabId) await js((id) => window.piBrowser.tabs.close(id), popupTabId);

  const continueConversation = (text, previous) => js((text, conversation) => window.piBrowser.agent.prompt(text, { mode: "local", conversation }), text, readTask(previous).sessionFile);
  const beforeReuse = (await list()).length;
  const reuse = await continueConversation("reuse-mode", inventory);
  assert.equal(await outcome(reuse), "done");
  const reuseReceipt = finalReceipt(reuse, "reuse-page");
  assert.equal(reuseReceipt.status, "ok", reuseReceipt.message);
  assert.equal(reuseReceipt.outcome.pageRoles.find((entry) => entry.pageUrl === `${base}/kept`)?.role, "result", "a taken-back page keeps its result role");
  assert.equal((await list()).length, beforeReuse, "follow-up work continues in the kept page instead of a new tab");
  const keptResult = await waitFor("kept result page", () => webContents.getAllWebContents().find((contents) => contents.getURL() === `${base}/kept`));
  await keptResult.loadURL(`${base}/moved-result`);
  const reuseMoved = await continueConversation("reuse-moved", inventory);
  assert.equal(await outcome(reuseMoved), "done");
  assert.equal(finalReceipt(reuseMoved, "reuse-moved").value, "not-adopted");
  const originalHits = hits.filter((url) => url === "/user-navigates").length;
  const settle = await run("settle-mode", "local");
  assert.equal(await outcome(settle), "done");
  assert.match(finalReceipt(settle, "settle-wrong").value, /not at the original tab's current address/);
  assert.ok((await list()).some((tab) => tab.url === `${base}/work`), "a page at another address is kept");
  assert.match(finalReceipt(settle, "settle-right").value, /original tab shows this address/);
  await waitFor("original tab reload", () => hits.filter((url) => url === "/user-navigates").length > originalHits);
  assert.ok(!(await list()).some((tab) => tab.url === `${base}/user-navigates` && tab.id !== original.id), "the duplicate page is closed");
  const unloadClose = await run("unload-close-mode", "local");
  assert.equal(await outcome(unloadClose), "done");
  const unloadReceipt = finalReceipt(unloadClose, "unload-close");
  assert.equal(unloadReceipt.status, "ok", unloadReceipt.message);
  assert.equal(unloadReceipt.value, "kept one", "the model closes beforeunload-guarded task pages through both close paths without a dialog");
  const unloadReuse = await continueConversation("unload-close-reuse", unloadClose);
  assert.equal(await outcome(unloadReuse), "done");
  const unloadReuseReceipt = finalReceipt(unloadReuse, "unload-reuse");
  assert.equal(unloadReuseReceipt.status, "ok", unloadReuseReceipt.message);
  assert.equal(unloadReuseReceipt.value, "closed both", "the model closes a beforeunload-guarded page it took back as a kept result without a dialog");
  assert.ok(!(await list()).some((tab) => tab.url === `${base}/guarded`), "no guarded tab is left behind");
  const sourceRole = await run("source-role-mode", "local");
  assert.equal(await outcome(sourceRole), "done");
  assert.match(finalReceipt(sourceRole, "source-role").value, /setPageRole applies to task pages only/);

  await claimChecks();

  // A popup of a claimed tab joins the task in the background, like a task page's popup: the tab
  // the user is on stays in front.
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  const popupsBefore = new Set((await list()).filter((tab) => tab.url === `${base}/source-popup`).map(({ id }) => id));
  const claimPopup = await run("claim-popup-mode", "local");
  assert.equal(await outcome(claimPopup), "done");
  const popupTabs = (await list()).filter((tab) => tab.url === `${base}/source-popup`);
  assert.ok(popupTabs.some((tab) => !popupsBefore.has(tab.id)), "the claimed tab's popup joined the window");
  assert.ok(!(await list()).some(({ active, url }) => active && url === `${base}/source-popup`), "a popup of a claimed tab opens in the background");
  assert.ok((await list()).some(({ active, id }) => active && id === original.id), "the user's tab stays in front after a claimed tab's popup");
  for (const tab of popupTabs.filter((tab) => !popupsBefore.has(tab.id))) await js((id) => window.piBrowser.tabs.close(id), tab.id);

  const pinned = await run("pinned-viewport", "local");
  assert.equal(await outcome(pinned), "done");
  const pinnedReceipt = finalReceipt(pinned, "pinned-viewport");
  assert.equal(pinnedReceipt.status, "ok", pinnedReceipt.message);
  const pinnedValue = pinnedReceipt.value;
  assert.deepEqual({ width: pinnedValue.width, viewport: pinnedValue.viewport }, { width: 1440, viewport: { width: 1440, height: 1100 } }, "the viewport stays pinned while the task runs");
  const pinnedContents = await waitFor("retained pinned page", () => webContents.getAllWebContents().find((contents) => contents.getURL() === `${base}/pinned`));
  const pinnedTab = (await list()).find((tab) => tab.url === `${base}/pinned`);
  await js((id) => window.piBrowser.tabs.activate(id), pinnedTab.id);
  const pageWidth = () => pinnedContents.executeJavaScript("innerWidth");
  const [beforeWidth, beforeSize] = [await pageWidth(), window.getContentSize()];
  window.setContentSize(beforeSize[0] + 120, beforeSize[1]);
  await waitFor("released page follows the window again", async () => (await pageWidth()) !== beforeWidth);
  assert.notEqual(await pageWidth(), 1440, "the pinned viewport does not outlive the task");
  window.setContentSize(beforeSize[0], beforeSize[1]);
  await waitFor("released page restores", async () => (await pageWidth()) === beforeWidth);
  await js((id) => window.piBrowser.tabs.activate(id), original.id);

  const pageEvents = await run("page-events", "local");
  // The agent is operating its task pages while the turn runs (taskOperating): each such tab's
  // hover tooltip carries the mark, and the marks are gone once the turn ends and the task
  // browser is released.
  const markedTabs = () => js(() => [...document.querySelectorAll(".strip-tab, .rail-tab")].filter((tab) => (tab.getAttribute("title") ?? "").includes("Agent 使用中")).length);
  await waitFor("operating mark in the task page's tooltip while the turn runs", async () => (await markedTabs()) > 0);
  assert.equal(await outcome(pageEvents), "done-warnings");
  await waitFor("operating marks cleared after the turn", async () => (await markedTabs()) === 0);
  const pageEventCodes = finalReceipt(pageEvents, "page-events").issues.map((issue) => issue.code);
  assert.ok(pageEventCodes.includes("PAGE_SCRIPT_ERROR"));
  assert.ok(pageEventCodes.includes("BLOCKING_DIALOG"));

  const crash = await run("crash-mode", "local");
  let crashContents;
  await waitFor("crash fixture page", () => {
    crashContents = webContents.getAllWebContents().find((contents) => contents.getURL() === `${base}/crash-ready`);
    return hits.includes("/crash-ready") && crashContents !== undefined;
  });
  crashContents.forcefullyCrashRenderer();
  assert.equal(await outcome(crash), "done-warnings");
  const crashReceipt = finalReceipt(crash, "crash-job");
  assert.ok(crashReceipt.issues.some((issue) => issue.code === "RENDERER_CRASH"));
  assert.equal(crashReceipt.recovery.pageStillResponsive, false);
  assert.ok(crashReceipt.recovery.retainedTabIds.length > 0);

  const stopped = await run("stop-mode", "local");
  await waitFor("busy REPL", () => hits.includes("/stop-ready"));
  await js((id) => window.piBrowser.agent.cancel(id), stopped);
  assert.equal(await outcome(stopped), "cancelled");
  const stoppedReceipt = readLog(stopped, "browser-receipts.jsonl").find(({ result }) => result?.status === "uncertain")?.result;
  assert.ok(stoppedReceipt);
  assert.deepEqual(stoppedReceipt.recovery.cancellation, { source: "stop", phase: "running" });
  assert.equal(stoppedReceipt.recovery.pageStillResponsive, null);
  assert.ok(stoppedReceipt.recovery.retainedTabIds.length > 0);
  assert.ok((await list()).some((tab) => tab.id === original.id), "Stop never closes the user's original tab");
  const chat = await run("chat-mode", "chat");
  assert.equal(await outcome(chat), "done");
  const chatTools = requests.find(({ intent }) => intent === "chat-mode").tools;
  assert.deepEqual([...chatTools].sort(), ["browser", "read"].sort());

  // B-076 regression: the debug-port adapter grants focus emulation per agent-resolved tab for
  // actions that wait on rAF-driven actionability (pageForAction, gated by the tab registry the
  // shell pushes), never blanket, and reading a tab never grants it. The agent worker is connected
  // from the tasks above, so an untouched background tab, a read-only chat navigation and a
  // shell-drawn internal view keep reporting their real focus, the tab a chat wait resolved reports
  // emulated focus, and a tab the user turns internal releases that emulation with the registry.
  const linkTab = await js((url) => window.piBrowser.tabs.create(url), `${base}/link-page`);
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  await waitFor("link fixture page loaded", () => Boolean(webContents.getAllWebContents().find((contents) => contents.getURL() === `${base}/link-page` && !contents.isLoading())));
  const hiddenFocus = async (tabId) => {
    const summary = (await list()).find((tab) => tab.id === tabId);
    const view = summary && webContents.getAllWebContents().find((item) => item.id === summary.webContentsId);
    return view ? await view.executeJavaScript("document.hasFocus()") : undefined;
  };
  assert.equal(await hiddenFocus(linkTab.id), false, "an untouched background tab reports its real focus while the agent is connected");
  const waitTask = await run("chat-wait", "chat");
  assert.equal(await outcome(waitTask), "done");
  assert.equal(await hiddenFocus(linkTab.id), true, "a chat action that waits on the page reports emulated focus");
  const gotoTab = await js((url) => window.piBrowser.tabs.create(url), `${base}/goto-page`);
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  await waitFor("goto fixture page loaded", () => Boolean(webContents.getAllWebContents().find((contents) => contents.getURL() === `${base}/goto-page` && !contents.isLoading())));
  assert.equal(await hiddenFocus(gotoTab.id), false, "a new background tab reports its real focus");
  const gotoTask = await run("chat-goto", "chat");
  assert.equal(await outcome(gotoTask), "done");
  assert.ok((await list()).some((tab) => tab.id === gotoTab.id && tab.url === `${base}/link-target`), "the chat tool navigated a background tab");
  assert.equal(await hiddenFocus(gotoTab.id), false, "a read-only chat navigation leaves the background tab's real focus alone");
  // Window focus is best effort (a background harness process may not get it): emulated focus
  // reports true regardless, so the emulated-tab assertion above and the internal-view assertion
  // below fail together under blanket emulation no matter the real focus state.
  app.focus({ steal: true });
  window.focus();
  const settingsTab = await js((url) => window.piBrowser.tabs.create(url), "pibrowser://settings");
  await waitFor("settings internal page", async () => (await list()).some((tab) => tab.id === settingsTab.id && tab.internalPage === "settings"));
  assert.equal(await hiddenFocus(settingsTab.id), false, "a shell-drawn internal view reports its real focus while the agent is connected");
  await js((id) => window.piBrowser.tabs.activate(id), linkTab.id);
  await js((input) => window.piBrowser.tabs.navigate(input), "pibrowser://settings");
  await waitFor("the link tab turned internal", async () => (await list()).some((tab) => tab.id === linkTab.id && tab.internalPage === "settings"));
  await js((id) => window.piBrowser.tabs.activate(id), original.id);
  await waitFor("emulated focus released with the registry", async () => (await hiddenFocus(linkTab.id)) === false, 8000);

  const oopifRounds = 12;
  const nativeRuntime = [];
  const sendCommand = origContents.debugger.sendCommand.bind(origContents.debugger);
  origContents.debugger.sendCommand = (method, params, sessionId) => {
    if (method === "Runtime.disable" || method === "Runtime.enable") nativeRuntime.push({ method, sessionId });
    return sendCommand(method, params, sessionId);
  };
  try {
    await origContents.loadURL(`${base}/source-oopif`);
    await waitFor("a real out-of-process iframe", () => {
      const main = origContents.mainFrame;
      const child = main.framesInSubtree.find((frame) => frame !== main && frame.url.startsWith(oopifBase));
      return child && child.processId !== main.processId;
    });
    for (let round = 1; round <= oopifRounds; round++) {
      const repeated = await run(`source-oopif-read-${round}`, "local");
      const taskOutcome = await outcome(repeated);
      const result = readLog(repeated, "browser-receipts.jsonl").find(({ result }) => result)?.result;
      assert.equal(result.status, "ok", result.message);
      assert.deepEqual(result.value, { url: `${oopifBase}/nested`, tags: ["INPUT"] });
      assert.equal(taskOutcome, "done", JSON.stringify(result.issues));
    }
    const aliasRuntime = nativeRuntime.filter(({ sessionId }) => typeof sessionId === "string");
    const aliasEnables = aliasRuntime.flatMap((entry, index) => entry.method === "Runtime.enable" ? [index] : []);
    assert.equal(aliasEnables.length, oopifRounds, "every independent source connection initializes the native OOPIF session");
    for (const index of aliasEnables) {
      assert.equal(aliasRuntime[index - 1]?.method, "Runtime.disable", "each alias Runtime.enable resets the same native session first");
      assert.equal(aliasRuntime[index - 1]?.sessionId, aliasRuntime[index]?.sessionId, "the disable and enable target one native child session");
    }
  } finally {
    origContents.debugger.sendCommand = sendCommand;
  }
  const slowShotTask = await run("slow-shot", "local");
  // A read run that fails leaves the task done: the receipt is the record of it.
  assert.equal(await waitFor("terminal slow-shot task", () => readTask(slowShotTask).outcome, 120_000), "done");
  const slowShotEntry = readLog(slowShotTask, "browser-receipts.jsonl").find(({ id, result }) => id === "slow-shot" && result);
  assert.equal(slowShotEntry.effect, "read", "the journal keeps what the run declared");
  const slowShot = slowShotEntry.result;
  // The font answers after 15s, so the capture must run on the capture budget rather than on the
  // 10s action default. A window the system stopped painting hangs the capture itself until that
  // budget, so a failure is pinned by the budget its message names.
  if (slowShot.status === "ok") {
    assert.ok(slowShot.value.bytes > 0, "the capture returned an image");
    assert.ok(slowShot.value.elapsed >= 13000, `the capture waited for the slow font past the 10s action default (${slowShot.value.elapsed}ms)`);
  } else {
    assert.match(slowShot.message, /Timeout 30000ms exceeded/, "a capture that fails names the capture budget, not the 10s action default");
  }
  console.log("PASS real task browser: scoped source/task tabs, HTTP/API/navigation issues, handoff/review/warning outcomes, async receipts, deadline/Stop recovery, persistent roles, tab inventory, reuse of kept result pages, settling a duplicate onto the original tab, listing and claiming other tabs, closing a claimed tab through both close paths, idempotency, receipts without nested buffers, the capture budget and the single-tool chat toolset");
}

main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  if (code) {
    // A failing run must show which task died and why, before the temp profile goes away.
    try {
      const dir = join(profile, "tasks");
      for (const name of existsSync(dir) ? readdirSync(dir).sort().slice(-3) : []) {
        console.error(`--- ${name}/task.json`);
        console.error(readFileSync(join(dir, name, "task.json"), "utf8").slice(0, 1200));
        for (const file of ["task.jsonl", "browser-receipts.jsonl"]) {
          if (existsSync(join(dir, name, file))) console.error(`--- ${name}/${file} (tail)\n${readFileSync(join(dir, name, file), "utf8").trim().split("\n").slice(-6).join("\n")}`);
        }
      }
    } catch (dumpError) {
      console.error(`task diagnostics unavailable: ${dumpError}`);
    }
  }
  server.close();
  server.closeAllConnections();
  oopifServer.close();
  oopifServer.closeAllConnections();
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  try { await removeProfile(profile); } finally { app.exit(code); }
});
