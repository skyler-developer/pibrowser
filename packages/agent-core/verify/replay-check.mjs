// End-to-end sidebar and history regression. Uses a disposable Electron profile and a local mock model.
// Run from the repo root: pnpm build && node packages/agent-core/verify/replay-check.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(import.meta.url);
const desktop = new URL("../../../apps/desktop/", import.meta.url);

if (process.versions.electron) {
  // Set paths before loading the product entry point; never open the user's profile.
  const { app } = await import("electron");
  assert.ok(process.env.PI_BROWSER_HISTORY_TEST_PROFILE);
  app.setPath("userData", process.env.PI_BROWSER_HISTORY_TEST_PROFILE);
  app.on("browser-window-created", (_event, win) => {
    win.once("ready-to-show", () => { win.focus(); app.focus({ steal: true }); });
  });
  await import(new URL("out/main/index.js", desktop));
} else {
  await verify();
}

async function verify() {
  const require = createRequire(import.meta.url);
  const { composerInstall, composerText } = require("../../../apps/desktop/verify/composer.cjs");
  const desktopRequire = createRequire(new URL("package.json", desktop));
  const electron = desktopRequire("electron");
  const { chromium } = createRequire(require.resolve("@pibrowser/browser-adapter"))("playwright");
  const profile = mkdtempSync(join(tmpdir(), "pibrowser-history-"));
  const requests = [];
  let slowResponse = Promise.withResolvers();
  let slowRequest = Promise.withResolvers();
  let stoppedRequests = 0;
  const closeRequest = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>Sidebar test page</title><p id=\"selectable\" style=\"user-select:text;margin:40px;font:16px/1.5 sans-serif\">我们团队在在推行远程办公，沟通成本明显的增加了。</p>");
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const users = messages.filter((message) => message.role === "user").map(({ content }) =>
      typeof content === "string" ? content : content.map((part) => part.text ?? "").join(""),
    );
    requests.push(users);
    // Local-mode prompts carry the source-tab metadata block after the typed text, so the slow
    // scenarios match by prefix rather than equality.
    const question = users.at(-1);
    const slowQuestion = question.startsWith("Keep running until stopped");
    if (slowQuestion || question.startsWith("Keep running until window closes")) {
      const streamDuringQueue = slowQuestion && ++stoppedRequests > 1;
      const chunk = { id: "mock-response", object: "chat.completion.chunk", created: 1, model: "history-fixture" };
      if (streamDuringQueue) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: "Still streaming" } }] })}\n\n`);
      }
      (slowQuestion ? slowRequest : closeRequest).resolve();
      await slowResponse.promise;
      if (res.destroyed) return;
      if (streamDuringQueue) {
        res.end(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
    }
    if (users.at(-1) === "Trigger a model error") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Mock model rejected the request" } }));
      return;
    }
    const chunk = {
      id: "mock-response",
      object: "chat.completion.chunk",
      created: 1,
      model: "history-fixture",
    };
    const callTool = users.at(-1) === "First question" && messages.at(-1).role === "user";
    const delta = callTool
      ? { role: "assistant", tool_calls: [{ index: 0, id: "mock-tool", type: "function", function: { name: "list_tabs", arguments: "{}" } }] }
      : { role: "assistant", content: `Mock reply ${requests.length}` };
    const promptTokens = question === "Third question" ? 47_000 : 11_000;
    const usage = {
      prompt_tokens: promptTokens,
      completion_tokens: 1_000,
      total_tokens: promptTokens + 1_000,
      prompt_tokens_details: { cached_tokens: question === "Third question" ? 12_000 : 0 },
    };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: callTool ? "tool_calls" : "stop" }], usage })}\n\ndata: [DONE]\n\n`);
  });

  let child;
  let exited;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    writeFileSync(join(profile, "settings.json"), JSON.stringify({
      // The disposable profile has no dismissed-import marker; on machines with Chrome installed
      // the first-launch import prompt would modal over the composer and block every click.
      chromeImportPromptDismissed: true,
      selectedModel: { providerId: "custom-history-mock", modelId: "history-fixture" },
      customProviders: [{
        id: "custom-history-mock",
        name: "History Mock",
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        api: "openai-completions",
        models: [{ id: "history-fixture", name: "History Fixture", contextWindow: 96_000 }],
      }],
      workspaceDir: join(profile, "workspace"),
    }));
    // Two similar failures without a session must remain two independent history rows.
    const conversationsDir = join(profile, "conversations");
    mkdirSync(conversationsDir);
    for (let i = 1; i <= 2; i++) {
      const id = `standalone-${i}`;
      const dir = join(profile, "tasks", id);
      mkdirSync(dir, { recursive: true });
      const startedAt = `2026-01-01T00:00:0${i}.000Z`;
      writeFileSync(join(conversationsDir, id + ".json"), JSON.stringify({ id, createdAt: startedAt, nextSequence: 1, title: "Standalone failure", mode: "chat", starred: false }));
      writeFileSync(join(dir, "task.json"), JSON.stringify({ id, conversationId: id, sequence: 0, startedAt, endedAt: startedAt, text: "Standalone failure", mode: "chat", outcome: "failed" }));
      const events = [
        { at: startedAt, kind: "usage", input: 12, output: 4, cacheRead: 0, cacheWrite: 0 },
        { at: startedAt, kind: "error", id: i, message: "No session was saved" },
      ];
      writeFileSync(join(dir, "task.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
    }

    const env = { ...process.env, PI_BROWSER_HISTORY_TEST_PROFILE: profile, DEEPSEEK_API_KEY: "test-key" };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(electron, [here], { env, stdio: "inherit" });
    exited = once(child, "exit");
    const portFile = join(profile, "debug-port");
    // The shell writes JSON ({port, pid}); a bare port number is the legacy form.
    const readPort = () => {
      const text = readFileSync(portFile, "utf8").trim();
      try {
        const parsed = JSON.parse(text);
        return typeof parsed?.port === "number" ? String(parsed.port) : text;
      } catch {
        return text;
      }
    };
    const deadline = Date.now() + 15_000;
    let endpointURL;
    while (!endpointURL && Date.now() < deadline && child.exitCode === null) {
      if (existsSync(portFile)) {
        const url = `http://127.0.0.1:${readPort()}`;
        if (await fetch(`${url}/json/version`).then((response) => response.ok, () => false)) endpointURL = url;
      }
      if (!endpointURL) await delay(50);
    }
    assert.ok(endpointURL, "isolated shell did not expose its debug port");
    const browser = await chromium.connectOverCDP({ endpointURL });
    const context = browser.contexts()[0];
    // CDP also exposes an initial about:blank and the status-bubble renderer; select the actual shell.
    const isShell = (page) => page.url().endsWith("/renderer/index.html");
    const ui = context.pages().find(isShell) ?? await context.waitForEvent("page", { predicate: isShell });
    const screenshotDir = process.env.PI_BROWSER_PANEL_SCREENSHOT_DIR;
    if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
    const capture = async (name) => {
      if (screenshotDir) await ui.locator(".sidebar").screenshot({ path: join(screenshotDir, `${name}.png`), animations: "disabled" });
    };
    const composer = ui.getByRole("textbox", { name: "输入任务", exact: true });
    const modeGroup = ui.getByRole("group", { name: "权限模式", exact: true });
    const modeButton = (value) => ui.getByRole("button", { name: value === "local" ? "本地" : "对话", exact: true });
    const selectMode = async (value) => {
      await modeButton(value).click();
      await ui.waitForFunction((value) => document.querySelector(".mode-pills")?.getAttribute("data-mode") === value, value);
    };
    const sendButton = ui.getByRole("button", { name: "发送", exact: true });
    const historyButton = ui.getByRole("button", { name: "历史会话", exact: true });
    const historyRows = ui.locator(".history-item-main");
    const userTexts = async () => (await ui.locator(".agent-log .entry.user .user-bubble").allInnerTexts()).map((text) => text.trim());
    const draftText = async () => {
      await ui.evaluate(composerInstall);
      return ui.evaluate(composerText, "[role='textbox'][aria-label='输入任务']");
    };
    const list = () => ui.evaluate(() => window.piBrowser.history.list());
    const get = (id) => ui.evaluate((key) => window.piBrowser.history.get(key), id);

    async function send(text, outcome) {
      const results = ui.locator(".agent-log .entry.result");
      const before = await results.count();
      await composer.fill(text);
      await composer.press("Enter");
      await ui.waitForFunction((count) => document.querySelectorAll(".agent-log .entry.result").length === count + 1, before);
      const errorText = await ui.locator(".agent-log .entry.agent.error").last().textContent().catch(() => "");
      assert.match(await results.last().textContent(), outcome === "failed" ? /失败/ : /完成/, `task "${text}" ended unexpectedly; last error: ${errorText}`);
      if (await ui.locator(".agent-panel:not(.new-tab)").isVisible()) {
        await ui.waitForFunction(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="新对话"]')?.disabled === false);
      }
    }

    await composer.waitFor();
    // A fresh profile may start in local mode (ADR 0034); this sidebar flow is the chat mode's.
    await selectMode("chat");
    const initialTab = await ui.waitForFunction(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id);
    const blankTabId = await initialTab.jsonValue();
    await initialTab.dispose();
    const activeTabId = (id) => ui.waitForFunction(async (expected) => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id === expected, id);
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("01-empty-light-360");
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("02-empty-dark-360");
    await ui.emulateMedia({ colorScheme: null });
    assert.equal(await sendButton.isDisabled(), true);
    assert.equal(await ui.locator(".agent-page").count(), 0, "no page row on the blank new tab");
    const referenceButton = ui.getByRole("button", { name: "添加引用内容", exact: true });
    await referenceButton.waitFor();
    assert.equal(await modeGroup.locator("button").count(), 2, "the blank tab exposes both mode pills beside reference and send");
    await referenceButton.click();
    const picker = ui.getByRole("dialog", { name: "添加引用内容", exact: true });
    await picker.waitFor();
    assert.match(await picker.textContent(), /暂无可引用的标签页/);
    await ui.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    assert.equal(await referenceButton.evaluate((button) => button === document.activeElement), true, "Escape closes an empty reference picker back to its trigger");
    const fixtureUrl = `http://127.0.0.1:${server.address().port}/sidebar?detail=${"x".repeat(240)}`;
    const fixtureTab = await ui.evaluate((url) => window.piBrowser.tabs.create(url), fixtureUrl);
    const pageTitle = ui.locator(".agent-page-title").filter({ hasText: /^Sidebar test page$/ });
    await pageTitle.waitFor();
    // The chip shows favicon/glyph plus the title only (Tabbit side-panel form); the URL lives in the tooltip.
    assert.match(await ui.locator(".agent-page").getAttribute("title"), new RegExp(fixtureUrl.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    // The unbind affordance (B-020) only renders in local mode — the panel runs in chat here, where
    // no page grant exists to revoke, so the chip has no button (DESIGN §7.7 记录的偏差).
    assert.equal(await ui.locator(".agent-page").getByRole("button", { name: "取消引用" }).count(), 0);
    await ui.evaluate(() => window.piBrowser.tabs.create());
    await pageTitle.waitFor({ state: "detached" });
    await ui.evaluate((id) => window.piBrowser.tabs.activate(id), fixtureTab.id);
    await pageTitle.waitFor();
    // The chat panel offers summary, explain and polish above the composer (Tabbit's capsules, verbatim
    // prompts). Picking one inserts a chip (icon + label, the prompt as its tooltip) rather than typing
    // the prompt, does not send, and focuses the composer (UI 与交互规范「侧栏空会话建议」).
    const capsule = ui.locator("[role='textbox'][aria-label='输入任务'] .composer-capsule-chip");
    const chatSuggestions = ui.locator(".agent-suggestions");
    const messages = ui.locator(".agent-log .entry");
    await chatSuggestions.waitFor();
    assert.equal(await chatSuggestions.locator(".agent-suggestion").count(), 3);
    const capsuleLabel = () => capsule.locator(".composer-capsule-label").innerText();
    const sendEnabled = (enabled) => ui.waitForFunction((value) => document.querySelector('button[aria-label="发送"]')?.disabled === !value, enabled);
    await ui.getByRole("button", { name: "总结", exact: true }).click();
    assert.equal(await capsuleLabel(), "总结");
    assert.equal(await capsule.getAttribute("title"), "请阅读当前网页内容，扮演一位高效的信息分析师进行总结。\n请输出：\n1. 核心主旨：用一句话概括这篇文章/页面讲了什么。\n2. 关键要点：提取 3-5 个最重要的信息点，使用无序列表展示。\n3. 结论/建议：如果有，简述作者的结论或对读者的建议。\n要求：语言精炼、客观中立，便于我快速获取信息。");
    assert.equal(await draftText(), "", "the prompt is not typed into the draft");
    assert.equal(await composer.evaluate((editor) => editor === document.activeElement), true, "choosing a suggestion focuses the composer");
    assert.equal(await messages.count(), 0, "choosing a suggestion does not send it");
    await sendEnabled(true);
    await ui.getByRole("button", { name: "解释", exact: true }).click();
    assert.equal(await capsule.count(), 1, "a new capsule replaces the previous one");
    assert.equal(await capsuleLabel(), "解释");
    await capsule.getByRole("button", { name: "移除建议 解释", exact: true }).click();
    assert.equal(await capsule.count(), 0, "the capsule chip can be removed");
    await sendEnabled(false);
    // Tabbit's hover card: the full prompt fades in above the row after a 500ms dwell. Pointer hover is
    // best effort here (a real pointer moving over the test window clears it); keyboard focus drives the
    // same rule and is asserted unconditionally.
    const summaryCard = ui.locator("#suggestion-summary");
    const cardVisibility = () => summaryCard.evaluate((card) => getComputedStyle(card).visibility);
    const summaryButton = ui.getByRole("button", { name: "总结", exact: true });
    assert.equal(await summaryCard.getAttribute("role"), "tooltip");
    assert.equal(await cardVisibility(), "hidden");
    await summaryButton.hover();
    let pointerShown = false;
    for (let i = 0; i < 15 && !pointerShown; i++) { await delay(100); pointerShown = await cardVisibility() === "visible"; }
    if (pointerShown) {
      await ui.mouse.move(1, 1);
      await delay(300);
      assert.equal(await cardVisibility(), "hidden", "hover card hides after the pointer leaves");
    } else {
      console.log("SKIP: pointer hover was not registered in the test window; the hover card is verified through keyboard focus only");
    }
    for (let i = 0; i < 3; i++) await ui.keyboard.press("Shift+Tab");
    assert.equal(await summaryButton.evaluate((row) => row === document.activeElement), true, "Shift+Tab from the composer reaches the summary capsule");
    await delay(250);
    assert.equal(await cardVisibility(), "hidden", "the card waits 500ms after focus");
    await delay(500);
    assert.equal(await cardVisibility(), "visible", "focus shows the hover card after 500ms");
    assert.equal(await summaryCard.locator(".agent-suggestion-card-prompt").textContent(), await summaryButton.locator(".agent-suggestion-prompt").textContent(), "hover card carries the full prompt");
    await ui.keyboard.press("Tab");
    await delay(300);
    assert.equal(await cardVisibility(), "hidden", "hover card hides when focus leaves");
    // A page selection quoted into the composer (F1) survives picking a suggestion: 润色 after a
    // drag-selection sends the selection with the prompt instead of dropping it.
    const fixturePage = context.pages().find((page) => page.url().startsWith(fixtureUrl));
    assert.ok(fixturePage, "the fixture page is a debuggable target");
    const selectable = await fixturePage.locator("#selectable").boundingBox();
    await fixturePage.mouse.move(selectable.x + 2, selectable.y + 8);
    await fixturePage.mouse.down();
    for (let step = 1; step <= 8; step++) { await fixturePage.mouse.move(selectable.x + 2 + (selectable.width - 4) * step / 8, selectable.y + 8 + (selectable.height - 12) * step / 8); await delay(16); }
    await fixturePage.mouse.up();
    const liveQuote = ui.locator("[role='textbox'][aria-label='输入任务'] .quote-chip");
    await liveQuote.waitFor();
    assert.match(await liveQuote.innerText(), /我们团队在在推行远程办公/);
    await ui.getByRole("button", { name: "润色", exact: true }).click();
    assert.equal(await liveQuote.count(), 1, "choosing a suggestion keeps the page selection quote");
    assert.equal(await capsuleLabel(), "润色");
    assert.ok(await composer.evaluate((editor) => [...editor.querySelectorAll(".composer-capsule-chip, .quote-chip")].map((node) => node.className).join(",").startsWith("composer-capsule-chip")), "the capsule leads, the quoted selection follows");
    assert.ok(await liveQuote.evaluate((node) => { const editor = node.closest("[role='textbox']"); const quote = node.getBoundingClientRect(); const box = editor.getBoundingClientRect(); return quote.top >= box.top && quote.bottom <= box.bottom; }), "the quoted selection stays in view beside the capsule");
    await capsule.getByRole("button", { name: "移除建议 润色", exact: true }).click();
    assert.equal(await capsule.count(), 0, "the capsule chip can be removed");
    await liveQuote.getByRole("button", { name: "移除选中文本引用", exact: true }).click();
    assert.equal(await liveQuote.count(), 0, "the quoted selection can be removed");
    await referenceButton.click();
    await picker.waitFor();
    await picker.getByRole("button", { name: /Sidebar test page/ }).click();
    const referenceChip = ui.locator(".composer-chip-reference");
    await referenceChip.waitFor();
    assert.match(await referenceChip.textContent(), /Sidebar test page/);
    await referenceChip.hover();
    await ui.getByRole("button", { name: "移除对 Sidebar test page 的引用", exact: true }).click();
    await referenceChip.waitFor({ state: "detached" });
    assert.equal(await composer.evaluate((editor) => editor === document.activeElement), true, "removing a reference preserves composer focus");

    assert.equal(await modeGroup.getAttribute("data-mode"), "chat");
    await selectMode("local");
    assert.equal(await modeButton("local").getAttribute("aria-pressed"), "true");
    assert.equal(await ui.evaluate(() => window.piBrowser.agent.mode()), "local");
    assert.equal(await messages.count(), 0, "switching to local mode leaves the conversation empty");
    assert.equal(await chatSuggestions.count(), 0, "local mode has no empty-state suggestions");
    // In local mode the chip grows its unbind button (B-020): one button reading 取消引用 while attached.
    assert.equal(await ui.locator(".agent-page").getByRole("button", { name: "取消引用" }).count(), 1);
    await selectMode("chat");
    assert.equal(await modeButton("chat").getAttribute("aria-pressed"), "true");
    assert.equal(await ui.evaluate(() => window.piBrowser.agent.mode()), "chat");
    assert.equal(await messages.count(), 0, "switching back to chat mode leaves the conversation empty");
    await chatSuggestions.waitFor();

    // The two mode pills use the native button keyboard path. Choosing one returns to the composer,
    // matching Tabbit and avoiding the old menu trigger's focus loss while the preference saves.
    await modeButton("chat").focus();
    // Pills render in local→chat order, so Shift+Tab walks back to local.
    await ui.keyboard.press("Shift+Tab");
    assert.equal(await modeButton("local").evaluate((button) => button === document.activeElement), true);
    await modeButton("local").press("Enter");
    await ui.waitForFunction(() => document.querySelector('.mode-pills button[aria-label="本地"]')?.getAttribute("aria-pressed") === "true");
    assert.equal(await composer.evaluate((editor) => editor === document.activeElement), true, "mode selection returns focus to the composer");
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("03-mode-pills-dark-360");
    await selectMode("chat");
    await ui.emulateMedia({ colorScheme: null });

    for (const [width, colorScheme] of [[280, "dark"], [560, "light"]]) {
      await ui.emulateMedia({ colorScheme });
      await ui.evaluate((next) => window.piBrowser.shell.setPanelWidth(next), width);
      // No left border on the right-panel sidebar, so the measured width is the full panel width.
      await ui.waitForFunction((expected) => document.querySelector(".sidebar").clientWidth === expected, width);
      assert.equal(await ui.locator(".agent-input").evaluate((card) => card.scrollWidth <= card.clientWidth), true);
      assert.equal(await ui.locator(".agent-page").evaluate((row) => row.scrollWidth <= row.clientWidth), true);
      const firstSuggestion = chatSuggestions.locator(".agent-suggestion").first();
      assert.equal(await chatSuggestions.locator(".agent-suggestion").evaluateAll((rows) => rows.every((row) => row.scrollWidth <= row.clientWidth)), true);
      assert.equal(await firstSuggestion.evaluate((row) => row.getBoundingClientRect().height), 30);
      await firstSuggestion.evaluate(async (row) => { await Promise.all(row.getAnimations().map((animation) => animation.finished)); });
      const palette = await ui.evaluate(() => {
        const panel = document.querySelector(".agent-panel:not(.new-tab)");
        const sidebarStyle = getComputedStyle(document.querySelector(".sidebar"));
        return {
          panel: getComputedStyle(panel).backgroundColor,
          composer: getComputedStyle(document.querySelector(".agent-input")).backgroundColor,
          suggestion: getComputedStyle(document.querySelector(".agent-suggestion")).backgroundColor,
          title: getComputedStyle(document.querySelector(".agent-suggestion-label")).color,
          suggestionIcon: getComputedStyle(document.querySelector(".agent-suggestion > .panel-icon")).color,
          accent: sidebarStyle.getPropertyValue("--agent-accent").trim(),
        };
      });
      const expected = colorScheme === "dark"
        ? { panel: "rgb(35, 35, 36)", composer: "rgba(178, 178, 178, 0.35)", suggestion: "rgba(255, 255, 255, 0.07)", title: "rgba(255, 255, 255, 0.9)", suggestionIcon: "rgb(0, 199, 209)", accent: "light-dark(#1d4ed8, #60a5fa)" }
        : { panel: "rgb(244, 244, 246)", composer: "rgba(255, 255, 255, 0.9)", suggestion: "rgba(0, 0, 0, 0.05)", title: "rgb(0, 0, 0)", suggestionIcon: "rgb(0, 199, 209)", accent: "light-dark(#1d4ed8, #60a5fa)" };
      assert.deepEqual(palette, expected, `Tabbit neutral palette, capsule icon colour and PIB accent in ${colorScheme} mode`);
      await capture(`04-empty-${colorScheme}-${width}`);
      await firstSuggestion.hover();
      await firstSuggestion.evaluate(async (row) => { await Promise.all(row.getAnimations().map((animation) => animation.finished)); });
      assert.notEqual(await firstSuggestion.evaluate((row) => getComputedStyle(row).backgroundColor), palette.suggestion, "suggestion hover follows Tabbit's stronger fill");
      await capture(`04-hover-${colorScheme}-${width}`);
      await ui.locator(".session-reference").hover();
      await ui.locator(".session-reference").evaluate(async (button) => { await Promise.all(button.getAnimations().map((animation) => animation.finished)); });
      assert.equal(await ui.locator(".session-reference").evaluate((button) => getComputedStyle(button).backgroundColor), palette.suggestion, "reference hover uses Tabbit's neutral fill");
      const modelTrigger = ui.locator(".model-switcher .settings-select-trigger");
      await modelTrigger.hover();
      await modelTrigger.evaluate(async (button) => { await Promise.all(button.getAnimations().map((animation) => animation.finished)); });
      assert.equal(await modelTrigger.evaluate((button) => getComputedStyle(button).backgroundColor), palette.suggestion, "model hover uses Tabbit's neutral fill");
      await ui.mouse.move(1, 1);
    }
    await ui.emulateMedia({ colorScheme: null });

    const tokenMeter = ui.locator(".bar-pill.static");
    const tokenFill = tokenMeter.locator(".token-meter-fill");
    await send("First question", "done");
    assert.match(await tokenMeter.getAttribute("aria-label"), /12\.5%.*12,000 \/ 96,000.*22,000 in \/ 2,000 out/s);
    assert.equal(await tokenFill.evaluate((fill) => fill.style.transform), "scaleY(0.125)");
    await send("Trigger a model error", "failed");
    await send("Third question", "done");
    const filledTokenLabel = await tokenMeter.getAttribute("aria-label");
    assert.match(filledTokenLabel, /50\.0%.*57,000 in \/ 3,000 out/s, "cached tokens count towards the context level");
    assert.equal(await tokenFill.evaluate((fill) => fill.style.transform), "scaleY(0.5)");
    for (const [width, colorScheme, color] of [[280, "dark", "rgb(255, 255, 255)"], [360, "dark", "rgb(255, 255, 255)"], [560, "light", "rgb(0, 0, 0)"]]) {
      await ui.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await ui.evaluate((next) => window.piBrowser.shell.setPanelWidth(next), width);
      await ui.waitForFunction((expected) => document.querySelector(".sidebar").clientWidth === expected, width);
      assert.equal(await ui.locator(".session-bar").evaluate((bar) => bar.scrollWidth <= bar.clientWidth), true);
      assert.deepEqual(await tokenFill.evaluate((fill) => {
        const box = fill.getBoundingClientRect();
        const circle = fill.parentElement;
        const bottom = circle.getBoundingClientRect().top + circle.clientTop + circle.clientHeight;
        return { color: getComputedStyle(fill).backgroundColor, ratio: box.height / circle.clientHeight, bottomAligned: box.bottom === bottom };
      }), { color, ratio: 0.5, bottomAligned: true }, `half-full meter at ${width}px in ${colorScheme} mode`);
    }
    await tokenMeter.focus();
    await ui.waitForFunction((label) => document.querySelector(".tooltip-ruler").textContent === label, filledTokenLabel);
    await tokenMeter.press("Escape");
    await ui.evaluate(() => window.piBrowser.shell.setPanelWidth(360));
    await ui.emulateMedia({ colorScheme: "dark", reducedMotion: null });
    await capture("05-conversation-dark-360");
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await capture("06-tool-group-dark-360");
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("07-conversation-light-360");
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await capture("08-tool-group-light-360");
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await ui.locator(".agent-log .tool-group-head").first().click();

    const conversationSearch = ui.getByRole("button", { name: "搜索对话", exact: true });
    await conversationSearch.click();
    const conversationSearchInput = ui.getByRole("textbox", { name: "搜索对话内容", exact: true });
    await conversationSearchInput.fill("Third question");
    await ui.locator(".agent-search .hint").filter({ hasText: "1 条匹配" }).waitFor();
    assert.equal(await ui.locator(".agent-log .entry.user .user-bubble").count(), 1);
    await conversationSearchInput.fill("No matching message");
    await ui.locator(".agent-no-match").waitFor();
    await ui.locator(".agent-no-match").getByRole("button", { name: "清除搜索", exact: true }).click();
    assert.equal(await ui.locator(".agent-log .entry.user .user-bubble").count(), 3);
    await conversationSearchInput.press("Escape");
    await ui.locator(".agent-search").waitFor({ state: "detached" });
    assert.equal(await conversationSearch.evaluate((button) => button === document.activeElement), true);

    const userCopy = ui.getByRole("button", { name: "复制这条消息", exact: true }).first();
    await userCopy.click();
    await ui.waitForFunction(() => document.querySelector('.entry.user button[aria-label="已复制"]') !== null);
    await ui.waitForFunction(() => document.querySelector('.entry.user button[aria-label="已复制"]') === null);
    await ui.getByRole("button", { name: "复制回答", exact: true }).first().click();
    await ui.getByRole("button", { name: "已复制", exact: true }).waitFor();
    await ui.emulateMedia({ colorScheme: null });
    assert.deepEqual((await list()).map(({ title, turnCount }) => [title, turnCount]), [
      ["First question", 3], ["Standalone failure", 1], ["Standalone failure", 1],
    ]);
    const [conversation, standalone] = await list();
    assert.deepEqual(conversation.sourceUrls, [fixtureUrl], "the conversation records its source page");
    assert.equal(standalone.sourceUrls, undefined, "tasks without a source stay outside page-related history");
    const detail = await get(conversation.id);
    assert.ok(detail.sessionFile);
    assert.deepEqual(detail.turns.map(({ text, outcome }) => [text, outcome]), [
      ["First question", "done"], ["Trigger a model error", "failed"], ["Third question", "done"],
    ]);
    assert.ok(detail.turns.every((turn) => turn.sessionFile === detail.sessionFile && turn.sourceUrl === fixtureUrl));
    assert.deepEqual((await get(standalone.id)).turns.map((turn) => turn.id), [standalone.id]);
    assert.equal(await get("unknown-conversation"), null);

    // Reload so the displayed rounds come from history. Hash navigation keeps the conversation related.
    await ui.reload();
    await ui.evaluate((url) => window.piBrowser.tabs.navigate(url), `${fixtureUrl}#history`);
    await historyButton.click();
    const history = ui.locator(".history-overlay");
    const historyFilters = history.getByRole("group", { name: "按模式筛选历史会话", exact: true });
    // The overlay opens on the default local filter; the fixture chats below ran in chat mode.
    assert.equal(await historyFilters.getByRole("button", { name: "本地", exact: true }).getAttribute("aria-pressed"), "true");
    await historyFilters.getByRole("button", { name: "对话", exact: true }).click();
    const relatedHistory = history.getByRole("region", { name: "与当前页面相关对话", exact: true });
    const allHistory = history.getByRole("region", { name: "全部对话", exact: true });
    const relatedRows = relatedHistory.locator(".history-item-main");
    const allRows = allHistory.locator(".history-item-main");
    await relatedRows.first().waitFor();
    assert.equal(await relatedRows.count(), 1);
    assert.equal(await allRows.count(), 3);
    assert.equal(await history.locator(".history-dot").count(), 0, "Tabbit history rows have no status dots or pseudo-element substitutes");
    assert.equal(await history.locator(".history-mode").count(), 0, "history rows carry no mode glyph; the filter above layers the mode");
    const firstRow = allRows.first();
    const firstTitle = (await firstRow.locator(".history-text").textContent()) ?? "";
    assert.equal(await firstRow.getAttribute("title"), null, "a history row carries no native title");
    assert.equal(await firstRow.getAttribute("data-tooltip-overflow"), firstTitle || null, "a history row's only tooltip text is its full title");
    assert.match(await relatedRows.first().getAttribute("aria-label"), /First question/);
    assert.match(await relatedRows.first().getAttribute("aria-label"), /3 轮/);
    assert.equal(await historyRows.count(), 4, "a related conversation also appears in all chats");
    assert.equal(await history.getAttribute("aria-modal"), "true");
    assert.equal(await ui.locator(".history-backdrop").count(), 1);
    assert.equal(await history.evaluate((dialog) => {
      // B-027: the overlay is an anchored popover — 288px wide, 16px off the panel's right edge,
      // opening under the 32px agent head. Offset metrics ignore the in-flight entrance transform.
      const parent = dialog.offsetParent.clientWidth;
      return dialog.offsetWidth === 288 && dialog.offsetTop === 32 && parent - dialog.offsetLeft - dialog.offsetWidth === 16;
    }), true, "the history popover keeps its anchored 288px geometry");
    const relatedToggle = relatedHistory.getByRole("button", { name: "与当前页面相关对话", exact: true });
    await relatedToggle.click();
    assert.equal(await relatedToggle.getAttribute("aria-expanded"), "false");
    assert.equal(await relatedRows.count(), 0);
    assert.equal(await allRows.count(), 3, "folding related chats leaves all chats expanded");
    await relatedToggle.click();
    await relatedRows.first().waitFor();
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("12-history-dark-360");
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("13-history-light-360");
    await ui.emulateMedia({ colorScheme: null });

    const historySearch = history.getByRole("textbox", { name: "搜索项目或会话", exact: true });
    await historyFilters.getByRole("button", { name: "本地", exact: true }).click();
    assert.equal(await history.getByText("暂无历史", { exact: true }).count(), 2);
    assert.equal(await historyRows.count(), 0);
    await historyFilters.getByRole("button", { name: "对话", exact: true }).click();
    assert.equal(await relatedRows.count(), 1);
    assert.equal(await allRows.count(), 3);
    await historySearch.fill("Standalone");
    assert.equal(await relatedRows.count(), 0);
    assert.equal(await allRows.count(), 2);
    await historySearch.press("Escape");
    assert.equal(await allRows.count(), 3, "the first Escape clears search without closing history");
    await historySearch.fill("No matching conversation");
    assert.equal(await history.getByText("没有匹配的历史会话。", { exact: true }).count(), 2);
    await history.locator(".history-clear").click();
    assert.equal(await allRows.count(), 3);

    const rowMenu = history.getByRole("menu", { name: "会话操作", exact: true });
    const firstMore = () => history.getByRole("button", { name: "更多操作 First question", exact: true }).first();
    assert.equal(await history.locator(".history-item-actions, .history-action").count(), 0, "row actions live in one ellipsis menu");
    await firstMore().click();
    await rowMenu.waitFor();
    assert.equal(await firstMore().getAttribute("aria-expanded"), "true");
    assert.deepEqual(await rowMenu.getByRole("menuitem").allTextContents(), ["置顶", "重命名", "分叉", "导出回放", "删除"]);
    await ui.keyboard.press("Escape");
    await rowMenu.waitFor({ state: "detached" });
    assert.equal(await firstMore().evaluate((button) => button === document.activeElement), true, "Escape closes the row menu and returns focus to its trigger");

    await firstMore().focus();
    await ui.keyboard.press("Enter");
    await rowMenu.waitFor();
    await rowMenu.getByRole("menuitem", { name: "置顶", exact: true }).waitFor();
    assert.equal(await ui.evaluate(() => document.activeElement?.getAttribute("role") === "menuitem" && document.activeElement?.textContent?.trim() === "置顶"), true, "keyboard opening the row menu focuses its first action");
    await ui.keyboard.press("Enter");
    await rowMenu.waitFor({ state: "detached" });
    assert.equal(await firstMore().getAttribute("data-more-for"), conversation.id);
    assert.equal(await ui.evaluate((id) => document.activeElement?.getAttribute("data-more-for") === id, conversation.id), true,
      "keyboard pin keeps focus on the moved row's more button");
    assert.equal(await history.getByRole("button", { name: "更多操作 First question", exact: true }).count(), 2);
    const persistedStarred = async () => (await list()).find((item) => item.id === conversation.id)?.starred;
    for (let i = 0; i < 50 && !(await persistedStarred()); i++) await delay(20);
    assert.equal(await persistedStarred(), true, "pinning a chat persists on the task record");
    await firstMore().click();
    await rowMenu.waitFor();
    await rowMenu.getByRole("menuitem", { name: "取消置顶", exact: true }).click();
    await rowMenu.waitFor({ state: "detached" });
    assert.equal(await history.getByRole("button", { name: "更多操作 First question", exact: true }).count(), 2);
    for (let i = 0; i < 50 && (await persistedStarred()); i++) await delay(20);
    assert.equal(await persistedStarred(), false, "unpinning clears the persisted flag");

    const deleteStandalone = history.getByRole("button", { name: "更多操作 Standalone failure", exact: true }).first();
    // The confirm dialog mounts through a portal on the panel root, not inside the history overlay.
    const confirmDelete = ui.locator(".history-confirm");
    const openDeleteConfirm = async () => {
      await deleteStandalone.click();
      await rowMenu.waitFor();
      await rowMenu.getByRole("menuitem", { name: "删除", exact: true }).click();
      await rowMenu.waitFor({ state: "detached" });
      await confirmDelete.waitFor();
    };
    await openDeleteConfirm();
    assert.equal(await confirmDelete.getByRole("button", { name: "取消", exact: true }).evaluate((button) => button === document.activeElement), true);
    await confirmDelete.getByRole("button", { name: "取消", exact: true }).press("Escape");
    await confirmDelete.waitFor({ state: "detached" });
    assert.equal(await deleteStandalone.evaluate((button) => button === document.activeElement), true, "cancel returns focus to the row more trigger");
    await openDeleteConfirm();
    await confirmDelete.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(await allRows.count(), 3, "cancelling deletion keeps the conversation");
    await openDeleteConfirm();
    // A real pointer click on the backdrop must both close the dialog and hand focus back to the
    // row more trigger; a synthetic event cannot catch the native focus that follows the unmount.
    // pointerdown unmounts the layer, so the trailing pointerup/click dispatch to a detached node —
    // this relies on Playwright tolerating detached targets.
    await ui.locator(".history-confirm-layer").click({ position: { x: 30, y: 30 } });
    await confirmDelete.waitFor({ state: "detached" });
    assert.equal(await deleteStandalone.evaluate((button) => button === document.activeElement), true,
      "backdrop click closes the confirm and returns focus to the row more trigger");
    await openDeleteConfirm();
    await confirmDelete.getByRole("button", { name: "删除", exact: true }).click();
    await confirmDelete.waitFor({ state: "detached" });
    assert.equal(await relatedRows.count(), 1);
    assert.equal(await allRows.count(), 2);
    assert.equal((await list()).length, 2);

    await history.getByRole("button", { name: "更多操作 First question", exact: true }).first().click();
    await rowMenu.waitFor();
    await rowMenu.getByRole("menuitem", { name: "分叉", exact: true }).click();
    await ui.locator(".history").waitFor({ state: "detached" });
    assert.deepEqual(await userTexts(), detail.turns.map(({ text }) => text), "history fork opens the whole conversation");
    assert.equal((await list()).length, 3);
    assert.equal((await get(conversation.id)).turns.length, 3, "history fork leaves its source unchanged");
    await historyButton.click();
    await historyFilters.getByRole("button", { name: "对话", exact: true }).click();
    await historyRows.filter({ hasText: "First question" }).last().click();
    await ui.locator(".history").waitFor({ state: "detached" });
    assert.equal(await tokenMeter.getAttribute("aria-label"), filledTokenLabel, "history restores the latest context level and cumulative totals");
    assert.equal(await tokenFill.evaluate((fill) => fill.style.transform), "scaleY(0.5)");
    assert.deepEqual(await userTexts(), detail.turns.map(({ text }) => text));
    assert.match(await ui.locator(".entry.agent.error").textContent(), /Mock model rejected the request/);
    assert.equal(await ui.locator(".entry.result").count(), 0);
    await ui.waitForFunction(() => document.activeElement === document.querySelector('.agent-input [role="textbox"][aria-label="输入任务"]'));
    const groupHead = ui.locator(".agent-log .tool-group-head").first();
    await groupHead.focus();
    await groupHead.press("Enter");
    assert.equal(await groupHead.getAttribute("aria-expanded"), "true");
    const stageHead = ui.locator(".agent-log .tool-stage-head").first();
    await stageHead.focus();
    await stageHead.press("Enter");
    assert.equal(await stageHead.getAttribute("aria-expanded"), "true");
    const toolRow = ui.locator(".agent-log .entry.tool").first();
    await toolRow.locator(".tool-toggle").focus();
    await toolRow.locator(".tool-toggle").press("Space");
    assert.equal(await toolRow.locator(".tool-toggle").getAttribute("aria-expanded"), "true");
    // The node keeps the raw tool name verifiable and shows the call as command / return / exit code.
    // TooltipLayer borrows the focused toggle's `title` while it is focused and gives it back on
    // focusout, but a node that is simultaneously hovered is only concealed, not returned. Park the
    // pointer away from the row first, then blur, so the attribute is back before reading.
    await ui.mouse.move(2, 2);
    await toolRow.locator(".tool-toggle").blur();
    await ui.waitForFunction(() => /list_tabs/.test(document.querySelector(".agent-log .entry.tool .tool-toggle")?.getAttribute("title") ?? ""));
    assert.match(await toolRow.locator(".tool-toggle").getAttribute("title"), /list_tabs/);
    assert.equal(await toolRow.locator(".tool-command").count(), 1);
    assert.match(await toolRow.locator(".tool-output").innerText(), /\S/);

    await send("Follow-up question", "done");
    const resumed = await get(conversation.id);
    assert.equal(resumed.sessionFile, detail.sessionFile);
    assert.equal(resumed.turns.length, 4);
    assert.ok(requests.at(-1).includes("First question"), "model receives earlier turns on resume");
    assert.equal((await list())[0].id, conversation.id);

    const regenerateRequests = requests.length;
    // The tooltip names only the action, never the model. The layer borrows the title while it
    // shows, so the text is read from the tooltip it renders.
    await ui.locator(".entry.agent:not(.error) .model-trigger").last().hover();
    await ui.waitForFunction(() => (document.querySelector("#pi-browser-tooltip")?.textContent ?? "").trim().length > 0);
    assert.equal(
      await ui.evaluate(() => (document.querySelector("#pi-browser-tooltip")?.textContent ?? "").trim()),
      "重新或换模型回答",
      "the model control's tooltip names only the action, never the model",
    );
    // The regen menu closes on Tab the way it does on Esc, returning focus to its trigger.
    await ui.locator(".entry.agent:not(.error) .model-trigger").last().click();
    await ui.locator(".regen-menu").press("Tab");
    await ui.waitForFunction(() => !document.querySelector(".regen-menu"));
    assert.ok(
      await ui.evaluate(() => document.activeElement?.classList.contains("model-trigger")),
      "Tab close returns focus to the regen trigger",
    );
    // Keyboard opens land on the first item, arrows move between items, and the popover keeps
    // Tabbit's 120px glass panel with 112×32 rows (B-065).
    const regenTrigger = ui.locator(".entry.agent:not(.error) .model-trigger").last();
    await regenTrigger.focus();
    await ui.keyboard.press("Enter");
    await ui.locator(".regen-menu").waitFor();
    assert.deepEqual(
      await ui.evaluate(() => {
        const menu = document.querySelector(".regen-menu");
        const items = [...menu.querySelectorAll('[role="menuitem"]')];
        const style = getComputedStyle(menu);
        const box = menu.getBoundingClientRect();
        const row = items[0].getBoundingClientRect();
        const log = menu.closest(".agent-log").getBoundingClientRect();
        return {
          focused: document.activeElement === items[0],
          width: Math.round(box.width),
          radius: style.borderRadius,
          pad: style.padding,
          gap: style.rowGap,
          row: [Math.round(row.width), Math.round(row.height)],
          labels: items.map((item) => item.textContent.trim()),
          inLog: box.top >= log.top - 0.5 && box.bottom <= log.bottom + 0.5,
        };
      }),
      { focused: true, width: 120, radius: "28px", pad: "4px", gap: "2px", row: [112, 32], labels: ["重新回答", "切换模型"], inLog: true },
      "keyboard opens the regen popover on its first item with Tabbit's 120px panel and 112×32 rows inside the message log",
    );
    // The row's fill belongs to the pointer (2026-12-28): an opened popover paints no row, the
    // keyboard position reads as a focus ring, and a real pointer paints only the row it is over.
    const rowPaint = () => ui.evaluate(() => [...document.querySelector(".regen-menu").querySelectorAll('[role="menuitem"]')]
      .map((item) => `${getComputedStyle(item).backgroundColor}|${getComputedStyle(item).outlineStyle}`));
    assert.deepEqual(await rowPaint(), ["rgba(0, 0, 0, 0)|solid", "rgba(0, 0, 0, 0)|none"],
      "an opened popover paints no row: the focused one shows its focus ring, the other stays plain");
    await ui.locator(".regen-menu [role='menuitem']").first().hover();
    // The fill fades in, so the row counts as painted once its transition has settled.
    await ui.waitForFunction(() => getComputedStyle(document.querySelector(".regen-menu [role='menuitem']")).backgroundColor !== "rgba(0, 0, 0, 0)");
    const hovered = await rowPaint();
    assert.notEqual(hovered[0].split("|")[0], "rgba(0, 0, 0, 0)", "hovering a row paints it");
    assert.equal(hovered[1], "rgba(0, 0, 0, 0)|none", "the row next to the hovered one stays plain");
    await ui.keyboard.press("ArrowDown");
    assert.equal(await ui.evaluate(() => document.activeElement?.textContent?.trim()), "切换模型", "ArrowDown moves to the next regen menu item");
    await ui.keyboard.press("Escape");
    await ui.waitForFunction(() => !document.querySelector(".regen-menu"));
    // 切换模型 swaps the popover to the model list (B-065, Tabbit's 可用模型 dialog); Esc closes it
    // back to the trigger before the regeneration click below reopens the main view. A 280px panel
    // covers the narrow case: the 304px list clamps to the remaining width instead of clipping.
    await ui.evaluate(() => window.piBrowser.shell.setPanelWidth(280));
    await ui.waitForFunction(() => document.querySelector(".sidebar").clientWidth === 280);
    await regenTrigger.click();
    await ui.locator(".regen-menu").waitFor();
    // A click-opened popover paints nothing: the pointer sits on the trigger, not on a row, and
    // the focused first row shows neither the fill nor the ring.
    assert.deepEqual(await rowPaint(), ["rgba(0, 0, 0, 0)|none", "rgba(0, 0, 0, 0)|none"],
      "a pointer-opened popover paints no row at all");
    await ui.keyboard.press("ArrowDown");
    assert.deepEqual(await rowPaint(), ["rgba(0, 0, 0, 0)|none", "rgba(0, 0, 0, 0)|solid"],
      "the first key press hands the focus ring to the keyboard");
    await ui.locator(".regen-menu").getByRole("menuitem", { name: "切换模型", exact: true }).click();
    await ui.locator(".regen-menu.models").getByRole("menuitem").first().waitFor();
    // The click that swapped the view left the pointer over the first model row; with the pointer
    // away, the focused first row of the model list is plain too.
    await ui.mouse.move(1, 1);
    await ui.waitForFunction(() => getComputedStyle(document.querySelector(".regen-menu.models [role='menuitem']")).backgroundColor === "rgba(0, 0, 0, 0)");
    assert.equal(
      await ui.locator(".regen-menu.models [role='menuitem']").first().evaluate((item) => `${getComputedStyle(item).backgroundColor}|${getComputedStyle(item).outlineStyle}`),
      "rgba(0, 0, 0, 0)|none",
      "the model list opens with its first row plain once the pointer is off it",
    );
    assert.equal(
      await ui.locator(".regen-menu.models").evaluate((menu) => {
        const panel = document.querySelector(".agent-panel").getBoundingClientRect();
        const log = menu.closest(".agent-log").getBoundingClientRect();
        const box = menu.getBoundingClientRect();
        return box.left >= panel.left - 0.5 && box.right <= panel.right + 0.5 && box.top >= log.top - 0.5 && box.bottom <= log.bottom + 0.5;
      }),
      true,
      "the model list stays inside the 280px panel and the visible message log",
    );
    await ui.keyboard.press("Escape");
    await ui.waitForFunction(() => !document.querySelector(".regen-menu"));
    await ui.evaluate(() => window.piBrowser.shell.setPanelWidth(360));
    await ui.waitForFunction(() => document.querySelector(".sidebar").clientWidth === 360);
    assert.equal(
      await ui.evaluate(() => document.activeElement?.classList.contains("model-trigger")),
      true,
      "Esc in the model list closes the popover and returns focus to the trigger",
    );
    await ui.locator(".entry.agent:not(.error) .model-trigger").last().click();
    await ui.getByRole("menuitem", { name: "重新回答", exact: true }).click();
    await ui.waitForFunction((prior) => {
      const result = document.querySelector(".agent-log .entry.result");
      const replies = [...document.querySelectorAll(".agent-log .entry.agent")];
      return Boolean(result && replies.at(-1)?.textContent.includes(prior));
    }, "Mock reply " + (regenerateRequests + 1));
    assert.match(await ui.locator(".entry.result").textContent(), /完成/);
    assert.equal(requests.length, regenerateRequests + 1);
    assert.ok(requests.at(-1).at(-1).startsWith("Follow-up question"), "regeneration resends the selected turn");
    assert.ok(requests.at(-1).includes("Third question"), "regeneration keeps the turns before the regenerated reply");
    assert.equal((await get(conversation.id)).turns.length, 4, "regeneration forks instead of rewriting its source");
    await ui.locator(".entry.agent:not(.error)").first().locator('button[aria-label^="从回复"]').click();
    await ui.waitForFunction(() => document.querySelectorAll(".agent-log .entry.user").length === 1);
    assert.deepEqual(await userTexts(), ["First question"], "reply fork retains only that turn and its predecessors");
    assert.equal((await list()).length, 5);
    assert.equal((await get(conversation.id)).turns.length, 4);

    // Regenerating a single-turn conversation has no earlier turn to fork from, so it starts a new
    // conversation with the same user message instead of calling fork with turn 0.
    const singleSource = (await list()).find((item) => item.title === "First question" && item.turnCount === 1);
    assert.ok(singleSource, "the reply fork is a single-turn conversation");
    const singleRequests = requests.length;
    await ui.locator(".entry.agent:not(.error) .model-trigger").last().click();
    await ui.getByRole("menuitem", { name: "重新回答", exact: true }).click();
    await ui.waitForFunction((expected) => {
      const result = document.querySelector(".agent-log .entry.result");
      const replies = [...document.querySelectorAll(".agent-log .entry.agent")];
      return Boolean(result && replies.at(-1)?.textContent.includes(expected));
    }, "Mock reply " + (singleRequests + 2));
    assert.match(await ui.locator(".entry.result").textContent(), /完成/);
    // The fixture's "First question" requests a list_tabs tool call, so one regenerated turn
    // reaches the mock model twice: the tool-call request and the follow-up carrying its result.
    assert.equal(requests.length, singleRequests + 2);
    assert.ok(requests.at(-1).at(-1).startsWith("First question"), "single-turn regeneration resends its only user message");
    assert.equal((await list()).length, 6, "single-turn regeneration starts a new conversation");
    assert.equal((await get(singleSource.id)).turns.length, 1, "single-turn regeneration leaves its source untouched");

    await composer.fill("Unsent source draft");
    await historyButton.click();
    await historyFilters.getByRole("button", { name: "对话", exact: true }).click();
    await historyRows.filter({ hasText: "Standalone failure" }).first().click();
    await ui.locator(".history").waitFor({ state: "detached" });
    assert.deepEqual(await userTexts(), ["Standalone failure"]);
    assert.match(await tokenMeter.getAttribute("aria-label"), /(?:暂无上下文用量|Context usage unavailable).*12 in \/ 4 out/s);
    assert.equal(await tokenFill.evaluate((fill) => fill.style.transform), "scaleY(0)", "older task logs still show their totals with an empty meter");
    assert.match(await ui.locator(".entry.mode").last().textContent(), /新的提问会开启新对话/);
    assert.equal(await draftText(), "", "opening history does not leak the source conversation's draft");
    const requestCount = requests.length;
    await composer.fill("Fresh question");
    await composer.press("End");
    await composer.press("Shift+Enter");
    await composer.pressSequentially("Second line");
    assert.equal(await draftText(), "Fresh question\nSecond line");
    await composer.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    assert.equal(await draftText(), "Fresh question\nSecond line", "IME confirmation leaves the draft intact");
    assert.equal(requests.length, requestCount);
    await composer.press("Enter");
    const result = ui.locator(".agent-log .entry.result");
    await result.waitFor();
    assert.match(await result.textContent(), /完成/);
    assert.deepEqual(requests.at(-1), ["Fresh question\nSecond line"]);
    assert.equal(await ui.locator(".agent-log .entry.user .user-bubble").last().innerText(), "Fresh question\nSecond line");
    assert.equal((await list()).length, 7);
    assert.equal((await get(conversation.id)).turns.length, 4);

    await composer.fill("Keep running until stopped");
    await sendButton.click();
    const stopButton = ui.getByRole("button", { name: "停止当前任务" });
    await stopButton.waitFor();
    await Promise.race([slowRequest.promise, delay(5_000, false, { ref: false }).then(() => assert.fail("mock model did not receive the slow request"))]);
    assert.equal(await modeGroup.locator("button").evaluateAll((buttons) => buttons.every((button) => button.disabled === true)), true);
    const draft = "Draft\nSecond line\nThird line\nFourth line";
    const shortHeight = (await composer.boundingBox()).height;
    await composer.fill(draft);
    assert.ok((await composer.boundingBox()).height > shortHeight);
    const blankOpenedWhileRunning = await ui.evaluate(() => window.piBrowser.tabs.create());
    await ui.locator(".agent-panel.new-tab.empty").waitFor();
    assert.equal(blankOpenedWhileRunning.id === blankTabId, false, "opening a blank tab keeps the running conversation on its original tab");
    await ui.evaluate((id) => window.piBrowser.tabs.activate(id), fixtureTab.id);
    await activeTabId(fixtureTab.id);
    assert.equal(await draftText(), draft, "switching back preserves the running conversation's unsubmitted draft");
    await stopButton.click();
    await stopButton.waitFor({ state: "detached" });
    await result.filter({ hasText: "已暂停生成" }).waitFor();
    await ui.waitForFunction(() => document.querySelector('button[aria-label="新对话"]')?.disabled === false);
    assert.equal(await draftText(), draft, "stopping keeps the unsubmitted draft");
    assert.deepEqual(await userTexts(), ["Standalone failure", "Fresh question\nSecond line", "Keep running until stopped"]);

    await ui.evaluate((id) => window.piBrowser.tabs.activate(id), blankOpenedWhileRunning.id);
    await ui.locator(".agent-panel.new-tab.empty").waitFor();
    assert.equal(await draftText(), "", "the other blank tab stays untouched by the stopped conversation");
    await ui.evaluate((id) => window.piBrowser.tabs.activate(id), fixtureTab.id);
    await pageTitle.waitFor();
    await ui.locator(".agent-panel:not(.new-tab) .agent-thread").waitFor();
    await send("Follow up after switching tabs", "done");
    assert.ok(requests.at(-1).includes("Fresh question\nSecond line"), "selecting an existing blank tab preserves the model conversation");

    // Tabbit parity (2026-12-17 CDP): follow-ups while generating are a local-mode feature; switch
    // the conversation to local for the queue scenarios and back to chat when they finish.
    await selectMode("local");
    const stoppedBeforeQueue = await result.filter({ hasText: "已暂停生成" }).count();
    slowRequest = Promise.withResolvers();
    await composer.fill("Keep running until stopped");
    await sendButton.click();
    await stopButton.waitFor();
    await Promise.race([slowRequest.promise, delay(5_000, false, { ref: false }).then(() => assert.fail("mock model did not receive the queued scenario's slow request"))]);
    await composer.fill(draft);
    await composer.press("Enter");
    const queue = ui.locator(".agent-queue");
    await queue.waitFor();
    assert.match(await queue.textContent(), /将在本轮结束后发送/);
    assert.equal(await draftText(), "", "a running task accepts the follow-up into its queue");
    assert.equal(await queue.locator(".agent-queue-item").count(), 1);
    assert.equal((await userTexts()).includes(draft), false, "a queued follow-up stays out of the transcript while the task streams");
    await ui.evaluate((id) => window.piBrowser.tabs.activate(id), blankOpenedWhileRunning.id);
    await ui.locator(".agent-panel.new-tab.empty").waitFor();
    assert.equal(await draftText(), "", "a queued message does not appear in another tab");
    assert.equal(await ui.locator(".agent-queue").count(), 0, "a queued message does not appear in another tab");
    await ui.evaluate((id) => window.piBrowser.tabs.activate(id), fixtureTab.id);
    await pageTitle.waitFor();
    await ui.locator(".entry.agent").filter({ hasText: "Still streaming" }).waitFor();
    await queue.waitFor();
    await composer.fill("Second queued");
    await composer.press("Enter");
    await ui.waitForFunction(() => document.querySelectorAll(".agent-queue-item").length === 2);
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("12-local-queue-dark");
    await ui.emulateMedia({ colorScheme: null });
    await queue.locator(".agent-queue-item").nth(1).getByRole("button", { name: "删除待发送消息" }).click();
    await ui.waitForFunction(() => document.querySelectorAll(".agent-queue-item").length === 1);
    assert.equal(await draftText(), "", "deleting a queued message does not put it back into the composer");
    assert.equal((await userTexts()).includes("Second queued"), false);
    await stopButton.click();
    await stopButton.waitFor({ state: "detached" });
    // The stop result row renders after the stop button detaches (state flips before the cancelled
    // result entry mounts), so wait for the row instead of racing it (same pattern as the tooltip title).
    await ui.waitForFunction((n) => [...document.querySelectorAll(".agent-log .entry.result")].filter((row) => row.textContent?.includes("已暂停生成")).length >= n, stoppedBeforeQueue + 1);
    assert.equal(await result.filter({ hasText: "已暂停生成" }).count(), stoppedBeforeQueue + 1);
    await ui.locator(".agent-action-error").filter({ hasText: "排队中的消息未发送" }).waitFor();
    await queue.waitFor({ state: "detached" });
    assert.deepEqual(await userTexts(), ["Standalone failure", "Fresh question\nSecond line", "Keep running until stopped", "Follow up after switching tabs", "Keep running until stopped"], "stopping withdraws the queued follow-up instead of logging it");
    await composer.fill(draft);

    // 立即追问 adds the queued follow-up to the running turn (pi steering): the user row appears at
    // once, the queue row disappears and the same task continues until the follow-up is answered.
    slowRequest = Promise.withResolvers();
    await composer.fill("Keep running until stopped");
    await sendButton.click();
    await stopButton.waitFor();
    await Promise.race([slowRequest.promise, delay(5_000, false, { ref: false }).then(() => assert.fail("mock model did not receive the steer scenario's slow request"))]);
    await composer.fill(draft);
    await composer.press("Enter");
    await queue.waitFor();
    await queue.getByRole("button", { name: "立即追问" }).click();
    await ui.waitForFunction((expected) => [...document.querySelectorAll(".agent-log .entry.user .user-bubble")].some((node) => node.innerText.trim() === expected), draft);
    await queue.waitFor({ state: "detached" });
    assert.equal(await draftText(), "", "立即追问 does not restore the queued text into the composer");
    // Release the stream so pi finishes the current turn, receives the steered message and answers.
    const resultsBeforeSteer = await result.count();
    slowResponse.resolve();
    slowResponse = Promise.withResolvers();
    await ui.waitForFunction((count) => document.querySelectorAll(".agent-log .entry.result").length === count + 1, resultsBeforeSteer);
    assert.match(await result.last().textContent(), /完成/);
    assert.ok(requests.at(-1).some((text) => text.startsWith(draft)), "the steered message reaches the model in the same task");
    assert.equal(await stopButton.count(), 0);
    const steeredSource = (await list())[0];
    const steeredDetail = await get(steeredSource.id);
    const steeredTask = steeredDetail.turns.at(-1);
    assert.ok(steeredTask.sessionEndId && steeredTask.sessionStartId);
    assert.ok(steeredTask.events.some(({ kind, text }) => kind === "steered" && text === draft));
    await send("Later prompt excluded from fork", "done");
    const branch = await ui.evaluate(({ sessionFile, taskId }) => window.piBrowser.history.fork(sessionFile, { taskId }), { sessionFile: steeredSource.sessionFile, taskId: steeredTask.id });
    assert.equal(branch.turns.length, steeredDetail.turns.length);
    assert.ok(branch.turns.at(-1).events.some(({ kind, text }) => kind === "steered" && text === draft));
    const forkEntries = readFileSync(branch.sessionFile, "utf8").trim().split("\n").map(JSON.parse);
    const forkUserTexts = forkEntries.filter((entry) => entry.type === "message" && entry.message.role === "user")
      .flatMap(({ message }) => message.content.map(({ text }) => text));
    assert.ok(forkUserTexts.some((text) => text?.startsWith(draft)));
    assert.ok(!forkUserTexts.some((text) => text?.startsWith("Later prompt excluded from fork")));
    assert.equal((await get(steeredSource.id)).turns.at(-1).text, "Later prompt excluded from fork");
    await selectMode("chat");

    await ui.evaluate(() => window.piBrowser.tabs.create());
    await ui.locator(".agent-panel.new-tab.empty").waitFor();
    assert.equal(await draftText(), "", "a newly created tab starts a fresh conversation and draft");
    assert.equal(await composer.count(), 1, "the new tab owns the only composer");
    assert.equal(await ui.locator(".chat-toggle").count(), 0);
    assert.equal(await ui.locator(".agent-panel.new-tab.empty .agent-thread").isVisible(), false);
    const emptyComposer = await ui.locator(".agent-panel.new-tab.empty .agent-input").boundingBox();
    const surface = await ui.locator(".sidebar.new-tab-surface").boundingBox();
    const expectedWidth = Math.min(824, surface.width - 48);
    assert.ok(Math.abs(emptyComposer.width - expectedWidth) <= 1, `empty composer follows the 824px Tabbit card contract: ${emptyComposer.width} vs ${expectedWidth}`);
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("09-new-tab-empty-dark");
    await send("New tab full-page question", "done");
    await ui.locator(".agent-panel.new-tab:not(.empty)").waitFor();
    assert.equal(await composer.count(), 1, "sending does not mount a second sidebar composer");
    assert.equal(await ui.locator(".agent-panel.new-tab .agent-head").count(), 0, "the session surface has no page header");
    await referenceButton.waitFor();
    assert.equal(await modeGroup.locator("button").count(), 2, "the session page keeps the same reference and mode controls");
    assert.equal(await ui.locator(".session-bar .model-switcher").count(), 1, "the session page keeps the model switcher");
    assert.match(await ui.locator(".entry.user").last().textContent(), /New tab full-page question/);
    assert.deepEqual(requests.at(-1), ["New tab full-page question"], "creating a blank tab while idle resets the model conversation");
    assert.match(await ui.locator(".entry.agent").last().textContent(), /Mock reply/);
    await capture("10-new-tab-conversation-dark");
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("11-new-tab-conversation-light");
    // Renaming the session open on the new-tab surface (B-067) retitles its history row and the
    // tab strip entry without reopening the conversation, the way Tabbit syncs its title.
    await ui.locator(".sidebar-toggle").click();
    await ui.locator(".history-column").waitFor();
    await ui.locator(".history-column .history-tabs").getByRole("button", { name: "对话", exact: true }).click();
    const columnMore = ui.locator(".history-column").getByRole("button", { name: "更多操作 New tab full-page question", exact: true }).first();
    await columnMore.waitFor();
    await columnMore.click();
    await ui.locator(".history-row-menu").waitFor();
    await ui.locator(".history-row-menu").getByRole("menuitem", { name: "重命名", exact: true }).click();
    const columnDialog = ui.locator(".history-rename-dialog");
    await columnDialog.waitFor();
    const columnField = columnDialog.locator(".history-rename-field input");
    assert.equal(await columnField.inputValue(), "New tab full-page question");
    await columnField.fill("Renamed full-page question");
    await columnDialog.getByRole("button", { name: "保存", exact: true }).click();
    await columnDialog.waitFor({ state: "detached" });
    await ui.waitForFunction(() => document.querySelector(".strip-tab.active .title")?.textContent?.trim() === "Renamed full-page question");
    assert.equal(await ui.locator(".history-column").getByRole("button", { name: "更多操作 Renamed full-page question", exact: true }).count() > 0, true, "the history row takes the new name");
    await ui.getByRole("button", { name: "收起侧边栏", exact: true }).click();
    await ui.locator(".history-column").waitFor({ state: "detached" });
    await composer.fill("Keep running until window closes");
    await sendButton.click();
    await Promise.race([closeRequest.promise, delay(5_000, false, { ref: false }).then(() => assert.fail("mock model did not receive the closing window's request"))]);
    // Tabbit chat-mode busy contract: Enter during generation keeps the draft and hints to wait;
    // no queue section exists in chat mode.
    await composer.fill("Chat draft while generating");
    await composer.press("Enter");
    await ui.locator(".agent-status").filter({ hasText: "正在生成中，请稍后尝试" }).waitFor();
    assert.equal(await draftText(), "Chat draft while generating", "chat mode keeps the draft while the task is still generating");
    assert.equal(await ui.locator(".agent-queue").count(), 0, "chat mode does not queue follow-ups");
    await ui.evaluate(() => window.piBrowser.shell.newTemporaryWindow());
    const isOtherShell = (page) => page !== ui && page.url().endsWith("/renderer/index.html");
    const otherWindow = context.pages().find(isOtherShell) ?? await context.waitForEvent("page", { predicate: isOtherShell, timeout: 5_000 });
    assert.ok(otherWindow, "the temporary shell window is open");
    const lastTabId = await ui.evaluate(async () => {
      const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
      await window.piBrowser.tabs.closeOthers(active.id);
      return active.id;
    });
    await ui.waitForFunction(async () => (await window.piBrowser.tabs.list()).length === 1);
    const closed = ui.waitForEvent("close", { timeout: 5_000 });
    // The final tab destroys this shell; observe closure from Playwright, not the IPC reply.
    await Promise.all([
      closed,
      ui.evaluate((id) => { void window.piBrowser.tabs.close(id); }, lastTabId).catch(() => closed),
    ]);
    const failed = await otherWindow.waitForFunction(async () => {
      const history = await window.piBrowser.history.list();
      for (const row of history) {
        const detail = await window.piBrowser.history.get(row.id);
        if (detail?.turns.some((turn) => turn.text === "Keep running until window closes" && turn.outcome === "failed")) return true;
      }
      return false;
    }, undefined, { timeout: 5_000 });
    await failed.dispose();
    assert.equal(child.exitCode, null, "closing a window with a running Agent leaves the other window alive");
    // Sending a capsule beside a page selection (Tabbit): the user row shows the capsule chip and the
    // quoted selection as chips instead of the prompt text, and the model receives the prompt first
    // with the selection as a reference after it. The window that survived the scenario is the shell.
    const alive = otherWindow;
    const aliveComposer = alive.getByRole("textbox", { name: "输入任务", exact: true });
    await alive.evaluate((url) => window.piBrowser.tabs.create(url), fixtureUrl);
    await alive.locator(".agent-page-title").filter({ hasText: /^Sidebar test page$/ }).waitFor();
    const againPage = context.pages().filter((page) => page.url().startsWith(fixtureUrl) && !page.isClosed()).at(-1);
    assert.ok(againPage, "the fixture page opens again in the surviving window");
    await alive.locator(".agent-panel:not(.new-tab) .agent-thread").waitFor();
    await alive.getByRole("button", { name: "对话", exact: true }).click();
    await alive.locator(".agent-suggestions").waitFor();
    const aliveQuote = alive.locator("[role='textbox'][aria-label='输入任务'] .quote-chip");
    const aliveCapsule = alive.locator("[role='textbox'][aria-label='输入任务'] .composer-capsule-chip");
    await againPage.waitForSelector("#selectable");
    const selectableAgain = await againPage.locator("#selectable").boundingBox();
    await againPage.mouse.move(selectableAgain.x + 2, selectableAgain.y + 8);
    await againPage.mouse.down();
    for (let step = 1; step <= 8; step++) { await againPage.mouse.move(selectableAgain.x + 2 + (selectableAgain.width - 4) * step / 8, selectableAgain.y + 8 + (selectableAgain.height - 12) * step / 8); await delay(16); }
    await againPage.mouse.up();
    await aliveQuote.waitFor();
    await alive.getByRole("button", { name: "润色", exact: true }).click();
    await aliveCapsule.waitFor();
    const aliveResults = alive.locator(".agent-log .entry.result");
    const resultsBefore = await aliveResults.count();
    await aliveComposer.press("Enter");
    await alive.waitForFunction((count) => document.querySelectorAll(".agent-log .entry.result").length === count + 1, resultsBefore);
    await alive.waitForFunction(() => document.querySelector('button[aria-label="新对话"]')?.disabled === false);
    const sentChips = alive.locator(".agent-log .entry.user .user-capsule-chip");
    assert.equal(await sentChips.count(), 2, "the user row shows the capsule and the quoted selection as chips");
    assert.match(await sentChips.nth(0).innerText(), /润色/);
    assert.match(await sentChips.nth(1).innerText(), /我们团队在在推行远程办公/);
    assert.equal((await alive.locator(".agent-log .entry.user .user-bubble").last().innerText()).includes("你是一位专业的文字编辑"), false, "the user row does not spell out the prompt");
    const sent = requests.at(-1).at(-1);
    assert.ok(sent.startsWith("你是一位专业的文字编辑"), "the prompt leads what the model receives");
    assert.ok(sent.indexOf("我们团队在在推行远程办公") > sent.indexOf("你是一位专业的文字编辑"), "the quoted selection follows the prompt");
    await browser.close();
    console.log("PASS: sidebar composer, stop and draft, page context, mode selector, grouped history, replay, session resume, safe new-tab flow and active-task window shutdown");
  } finally {
    slowResponse.resolve();
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (exited) await exited;
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
}
