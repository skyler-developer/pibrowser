// Verify translation in the built Electron shell with a disposable profile, fixture pages and a
// local OpenAI-compatible streaming endpoint. Requests pass through the production utility process.
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, clipboard, Menu, nativeTheme, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const watchdog = setTimeout(() => { console.error("translate verification timed out"); app.exit(1); }, 180_000);

const targetLanguage = "中文";
const fakeModelId = "translation-fixture";
const supersededText = "A slow request that will be replaced.";
const translatedText = (text) => `[stub] ${text.split("").reverse().join("")}`;

// 24 unique long paragraphs (plus interference and two computed-display cases) make three batches
// of 10/10/6 at the plan's limits.
const SENTENCE = "这是页面翻译验证用的长句，用来确认提取、分批、插入与还原的每个环节。";
const paragraphText = (n) => `第${n}段落的正文。${SENTENCE.repeat(5)}`;
const interference = "干扰长文本同样超过十个字符的长度，出现在导航页脚隐藏等位置，不应被翻译。";
const paragraphs = Array.from({ length: 24 }, (_unused, n) => {
  // One paragraph carries an inline link: its text is still translatable, but a right-click on the
  // link itself must not offer the page-translation item.
  const body = paragraphText(n);
  return n === 10 ? `<p id="p${n}">${body.slice(0, 20)}<a id="inline" href="/target">行内链接</a>${body.slice(20)}</p>` : `<p id="p${n}">${body}</p>`;
}).join("\n");
const page = `<!doctype html><html lang="zh-CN"><title>Translate fixture</title><body style="margin:0;font:16px sans-serif">
<nav><p id="nav">${interference}</p></nav><div id="menu-space" style="height:24px"></div>
<div id="hero" style="display:flex;flex-direction:column"><span id="heroTitle">What can I help with today?</span><form><input id="heroInput" placeholder="Ask anything"><input id="password" type="password" autocomplete="current-password"></form></div>
<div style="display:contents"><div id="card"><span id="cardTitle">A card heading that is long enough to translate</span></div></div>
<span id="sr" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">screen reader text that is long enough</span>
${paragraphs}
<p id="duplicate">${paragraphText(23)}</p>
<p id="hidden" style="display:none">${interference}</p>
<p id="short">太短</p>
<p id="notranslate" translate="no">${interference}</p>
<footer><p id="foot">${interference}</p></footer>
</body>`;
const englishPost = "The timeline shows messages from the people you follow. Here is a new post about the weather this weekend.";
const secondPage = `<!doctype html><html lang="zh-CN"><title>Second page</title><body style="margin:0;font:16px sans-serif">
<nav><p>${paragraphText(1)}</p></nav><div id="menu-space" style="height:24px"></div>
<main><p id="only">${englishPost}</p></main>
<form><input id="draft" value="An editable draft"><input id="password" type="password" value="testing-only"></form>
</body></html>`;
const farText = "This paragraph is below the initial viewport. It should translate when it becomes visible.";
const extraText = "The page inserted this additional paragraph after the first translation completed.";
const rulesPage = `<!doctype html><html lang="en"><title>Rules fixture</title><body style="margin:0;font:16px sans-serif">
<div id="menu-space" style="height:24px"></div><main><p id="near">${englishPost}</p><div style="height:2400px"></div>
${Array.from({ length: 305 }, (_unused, index) => `<p>This is paragraph ${index}, above the viewport fixture.</p>`).join("")}
<div style="height:1200px"></div><p id="far">${farText}</p><div style="height:1200px"></div></main>
</body></html>`;

async function until(label, predicate, budget = 8000) {
  const end = Date.now() + budget;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

const profile = mkdtempSync(join(tmpdir(), "pibrowser-translate-"));
const workspaceDir = join(profile, "workspace");
mkdirSync(workspaceDir);
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true }));
app.setPath("userData", profile);
app.getLocale = () => "zh-CN";
app.on("before-quit", (event) => event.preventDefault());
// Start before app.ready so Chromium receives the loopback DevTools switch during startup.
const originalPopup = Menu.prototype.popup;
let popup;
Menu.prototype.popup = function () { popup = this; };
require("../out/main/index.js");

async function main() {
  const requests = [];
  const server = createServer(async (request, response) => {
    if (request.method === "POST" && request.url === "/v1/chat/completions") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const prompt = body.messages?.at(-1)?.content ?? "";
      const items = JSON.parse(prompt.split("Paragraphs to translate (JSON array):\n").at(-1));
      const receipt = { body, items, prompt, closed: false };
      requests.push(receipt);
      response.on("close", () => { receipt.closed = true; });
      if (requests.length === 1) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "translation fixture rejects the first request" } }));
        return;
      }
      const chunk = (delta, finishReason = null) => `data: ${JSON.stringify({
        id: "translate-test", object: "chat.completion.chunk", created: 1, model: fakeModelId,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`;
      const explanation = body.messages[0].content.startsWith("Explain selected text");
      const full = JSON.stringify(items.map((text) => explanation ? JSON.stringify({ translation: translatedText(text), meaning: "Meaning of the sample selection.", notes: ["A local fixture note."] }) : translatedText(text)));
      const prefix = explanation ? '["' : '["[stub] ';
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ role: "assistant", content: "" }) + chunk({ content: prefix }));
      // This request stays open until the user replaces the draft, which should abort the fetch.
      if (items.includes(supersededText)) return;
      const timer = setTimeout(() => response.end(chunk({ content: full.slice(prefix.length) }) + chunk({}, "stop") + "data: [DONE]\n\n"), 400);
      response.on("close", () => clearTimeout(timer));
      return;
    }
    request.on("error", () => {});
    response.on("error", () => {});
    // A main-frame navigation that stays pending long enough to drive the shell while it waits.
    if (request.url.startsWith("/slow")) await new Promise((resolve) => setTimeout(resolve, 8000));
    response.setHeader("content-type", "text/html; charset=utf-8");
    const sameLanguagePage = `<!doctype html><html lang="${app.getLocale()}"><title>Same language</title><body style="margin:0;font:16px sans-serif"><div id="menu-space" style="height:24px"></div><p id="only">${paragraphText(0)}</p></body></html>`;
    response.end(request.url === "/same-language" ? sameLanguagePage : request.url === "/second" ? secondPage : request.url.startsWith("/rules/") ? rulesPage : page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1160, 760);
    const originalTheme = nativeTheme.themeSource;
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    await js((url, modelId) => window.piBrowser.settings.save({
      selectedModel: { providerId: "custom-translation", modelId },
      customProviders: [{ id: "custom-translation", name: "Local translation fixture", baseUrl: url, api: "openai-completions", models: [{ id: modelId }] }],
    }), `${base}/v1`, fakeModelId);
    /** Opens a tab and returns its contents and the tab summary. */
    const openTab = async (url) => {
      const summary = await js((target) => window.piBrowser.tabs.create(target), url);
      await until("page loads", () => webContents.getAllWebContents().some((contents) => contents.getURL() === url && !contents.isLoadingMainFrame()));
      return { summary, contents: webContents.getAllWebContents().find((candidate) => candidate.getURL() === url) };
    };
    /** A real right-click at a page point; returns the menu it opened. */
    const rightClick = async (contents, x, y) => {
      popup = undefined;
      for (let attempt = 0; attempt < 3 && !popup; attempt++) {
        contents.sendInputEvent({ type: "mouseDown", x, y, button: "right", clickCount: 1 });
        contents.sendInputEvent({ type: "mouseUp", x, y, button: "right", clickCount: 1 });
        const end = Date.now() + 1500;
        while (!popup && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 30));
      }
      await until("context menu over the page", () => Boolean(popup));
      return popup;
    };
    /** A right-click on an element by id, at its center (scrolled into view so the click lands on it). */
    const rightClickElement = async (contents, id) => {
      const rect = await contents.executeJavaScript(`(() => { const node = document.getElementById(${JSON.stringify(id)}); node.scrollIntoView({ block: "center" }); const r = node.getBoundingClientRect(); return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) }; })()`);
      return rightClick(contents, rect.x, rect.y);
    };
    const menuItem = (menu, predicate, label) => {
      const item = menu.items.find(predicate);
      assert(item, `menu has "${label}": ${menu.items.map((entry) => entry.label).filter(Boolean).join(", ")}`);
      return item;
    };
    const isPageTranslate = (entry) => entry.label === "翻译";
    const translateItem = (menu) => menuItem(menu, isPageTranslate, "翻译");
    const clickItem = (menu, predicate, label) => {
      const item = menuItem(menu, predicate, label);
      assert.notEqual(item.enabled, false, `"${label}" is enabled`);
      item.click();
      return item;
    };
    const blocks = async (contents) => contents.executeJavaScript("document.querySelectorAll('.pibrowser-translation-block').length");
    /** The one webContents whose URL marks the translate bubble view. */
    const bubbleContents = () => webContents.getAllWebContents().find((candidate) => candidate.getURL().includes("view=translate-bubble"));
    const bubbleText = async () => {
      const bubble = bubbleContents();
      assert(bubble, "the translate bubble view exists");
      return bubble.executeJavaScript("document.getElementById('root').textContent.trim()");
    };
    const bubbleJs = (fn, ...args) => bubbleContents().executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    const bubbleView = () => window.contentView.children.find((view) => view.webContents === bubbleContents());
    async function chooseControl(run, name, value) {
      const custom = await run((label, next) => {
        const scope = document.querySelector(".translation-page:not([hidden])") ?? document;
        const control = [...scope.querySelectorAll("button, select")].find((element) => element.getAttribute("aria-label") === label);
        if (!control) throw Error("missing control: " + label);
        if (control instanceof HTMLSelectElement) {
          control.value = next;
          control.dispatchEvent(new Event("change", { bubbles: true }));
          return false;
        }
        if (control.dataset.value === next) return false;
        control.click();
        return true;
      }, name, value);
      if (!custom) return;
      await until("the custom choice for " + name + " is open", async () => run((label) =>
        [...document.querySelectorAll('[role="listbox"]')].some((menu) => menu.getAttribute("aria-label") === label), name));
      assert.equal(await run((label, next) => {
        const menu = [...document.querySelectorAll('[role="listbox"]')].find((element) => element.getAttribute("aria-label") === label);
        const option = [...menu.querySelectorAll('[role="option"]')].find((element) => element.dataset.value === next);
        option?.click();
        return !!option;
      }, name, value), true, "an option in the themed list is applied");
    }
    const chooseInPanel = (label, value) => chooseControl(bubbleJs, label, value);
    const openSection = async (title) => {
      assert.equal(await js((name) => {
        const nav = document.querySelector(".translation-page:not([hidden]) nav");
        const link = [...nav.querySelectorAll("a")].find((element) => element.innerText.trim() === name);
        link?.click();
        return !!link;
      }, title), true);
      await until("the " + title + " section is shown", async () => js((text) =>
        [...document.querySelectorAll(".translation-page:not([hidden]) .translation-page-header h1")].some((heading) => heading.offsetHeight && heading.textContent === text), title));
    };
    const bubbleClick = (label) => bubbleJs((name) => {
      const button = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent.trim() === name || candidate.getAttribute("aria-label") === name);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }, label);
    const openPanel = async () => {
      assert.equal(await js(() => {
        const button = document.querySelector('[aria-label="翻译此页"]');
        if (!button) return false;
        if (button.getAttribute("aria-expanded") !== "true") button.click();
        return true;
      }), true, "the address bar offers Translate this page");
      await until("address bar translation panel opens", async () => Boolean(bubbleContents() && await bubbleJs(() => document.querySelector(".translation-popup") !== null)));
    };
    const changeMode = (value) => chooseInPanel("翻译模式", value);

    // Not an http(s) page: no entry, even though the data page is a real document.
    const dataTab = await openTab("data:text/html,<html><body><p>hello world</p></body></html>");
    const dataMenu = await rightClick(dataTab.contents, 60, 20);
    assert(!dataMenu.items.some(isPageTranslate), "no translate item on a data page");
    await openPanel();
    const panelMetrics = await bubbleJs(() => {
      const root = document.querySelector(".translation-popup");
      const box = root.getBoundingClientRect();
      const rows = [...root.querySelectorAll(".translation-popup-row")].map((row) => Math.round(row.getBoundingClientRect().y));
      return { width: box.width, height: Math.round(box.height), rows, auto: root.querySelector('[aria-label="自动翻译"]').getAttribute("aria-checked") };
    });
    assert.deepEqual(panelMetrics, { width: 320, height: 372, rows: [8, 52, 96, 140, 184, 228, 280, 324], auto: "true" }, "a page that cannot be translated says so in the panel's own row");
    await js(() => window.piBrowser.translation.updatePreferences({ minimumLength: 3, preloadDistance: 5000 }));

    // Mixed-language content can be translated even when the document declares the target language.
    const tab = await openTab(`${base}/page`);
    try {
      let targets;
      for (const [width, theme, layout] of [[1160, "light", "horizontal"], [640, "dark", "vertical"]]) {
        window.setContentSize(width, 760);
        nativeTheme.themeSource = theme;
        await js((tabLayout) => window.piBrowser.settings.save({ tabLayout }), layout);
        await until("the address bar follows the window size, theme, and tab layout", () => js((width, theme, layout) =>
          innerWidth === width && matchMedia("(prefers-color-scheme: " + theme + ")").matches &&
          document.documentElement.dataset.tabLayout === layout, width, theme, layout));
        targets = await js(() => {
          const pill = document.querySelector(".omnibox");
          const field = pill.querySelector(".input").getBoundingClientRect();
          const box = pill.getBoundingClientRect();
          const buttons = [pill.querySelector(".star"), pill.querySelector(".translation-trigger")];
          return buttons.map((button, index) => {
            const rect = button.getBoundingClientRect();
            const x = Math.round(rect.left + rect.width / 2);
            const y = Math.round(rect.top + rect.height / 2);
            const previous = index === 0 ? field : buttons[index - 1].getBoundingClientRect();
            return {
              x, y,
              fits: rect.left >= previous.right && rect.right <= box.right &&
                rect.top >= box.top && rect.bottom <= box.bottom && rect.width >= 24 && rect.height >= 24,
              hit: button.contains(document.elementFromPoint(x, y)),
            };
          });
        });
        assert(targets.every(({ fits, hit }) => fits && hit), "omnibox actions fit and are individually clickable in " + layout + " layout");
      }
      const clickTarget = ({ x, y }) => {
        window.webContents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
        window.webContents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
      };
      window.webContents.focus();
      clickTarget(targets[0]);
      await until("the bookmark button saves the current page", () => js(() => document.querySelector(".omnibox .star").getAttribute("aria-pressed") === "true"));
      clickTarget(targets[0]);
      await until("the bookmark button removes the current page", () => js(() => document.querySelector(".omnibox .star").getAttribute("aria-pressed") === "false"));
      clickTarget(targets[1]);
      await until("clicking the separate translation button opens its panel", async () =>
        bubbleView()?.getVisible() && await bubbleJs(() => Boolean(document.querySelector(".translation-popup"))));
      await js(() => window.piBrowser.translation.closePanel());
    } finally {
      window.setContentSize(1160, 760);
      nativeTheme.themeSource = originalTheme;
      await js(() => window.piBrowser.settings.save({ tabLayout: "horizontal" }));
    }
    assert.equal(await blocks(tab.contents), 0, "nothing is translated yet");
    clickItem(await rightClick(tab.contents, 6, 6), isPageTranslate, "翻译");

    // The model rejects the first batch. The panel reports the error and the menu offers retry.
    await until("the first batch reaches the fixture", () => requests.length > 0);
    await openPanel();
    await until("the panel reports the model failure", async () => (await bubbleText()).includes("translation fixture rejects the first request")).catch(async (error) => {
      console.error("translation failure evidence", { panel: await bubbleText(), requests: requests.map(({ items }) => items.length) });
      throw error;
    });
    await until("the failed state shows in the menu", async () => {
      const menu = await rightClick(tab.contents, 6, 6);
      return menu.items.some((entry) => entry.label === "翻译失败，重试");
    }, 4000);
    await until("nothing was inserted by the failed run", async () => (await blocks(tab.contents)) === 0);

    clickItem(await rightClick(tab.contents, 6, 6), (entry) => entry.label === "翻译失败，重试", "翻译失败，重试");
    await until("every paragraph is translated", async () => (await blocks(tab.contents)) === 26, 15_000);

    // What the blocks are: the stub's marker plus the reversed source, as the paragraph's last
    // child, so the parent's own text is the source with the translation appended to it.
    const wrongBlocks = await tab.contents.executeJavaScript(`(() => {
      const blocks = [...document.querySelectorAll(".pibrowser-translation-block")];
      return blocks.filter((block) => {
        const parent = block.parentElement;
        if (!parent || block.closest("nav,footer,pre,code")) return true;
        const text = block.textContent;
        if (!text.startsWith("[stub] ")) return true;
        const joined = parent.innerText.trim();
        if (!joined.endsWith(text)) return true;
        const original = joined.slice(0, joined.length - text.length).trim();
        return text !== "[stub] " + original.split("").reverse().join("");
      }).length;
    })()`);
    assert.equal(wrongBlocks, 0, "every block is the stub translation of the paragraph that contains it");
    const interferenceBlocks = await tab.contents.executeJavaScript(`(() => {
      const ids = ["nav", "duplicate", "hidden", "short", "notranslate", "foot", "sr"];
      return ids.filter((id) => {
        const node = document.getElementById(id);
        const inside = Boolean(node.querySelector(".pibrowser-translation-block"));
        const after = node.nextElementSibling && node.nextElementSibling.classList.contains("pibrowser-translation-block");
        return inside || after;
      }).length;
    })()`);
    assert.equal(interferenceBlocks, 0, "nav, footer, duplicate, hidden, short, translate=no and sr-only stay untranslated");
    // The computed-display path: the flex hero's span title is a paragraph, and its block lands
    // right under the title text, inside the title itself; the form inside is untouched.
    const heroBlocks = await tab.contents.executeJavaScript(`(() => {
      const title = document.getElementById("heroTitle");
      const hero = document.getElementById("hero");
      const insideTitle = title.lastElementChild && title.lastElementChild.classList.contains("pibrowser-translation-block");
      const underHero = hero.nextElementSibling && hero.nextElementSibling.classList.contains("pibrowser-translation-block");
      return { insideTitle, underHero };
    })()`);
    assert.deepEqual(heroBlocks, { insideTitle: true, underHero: false }, "the span hero title translates in place, the hero container does not");
    // The plain-block card is the true deepestCarrier case: the span is inline (no blockification),
    // so only the carrier descent can put the block right inside the title.
    const cardTitleBlock = await tab.contents.executeJavaScript(`(() => {
      const title = document.getElementById("cardTitle");
      return Boolean(title.lastElementChild && title.lastElementChild.classList.contains("pibrowser-translation-block"));
    })()`);
    assert.equal(cardTitleBlock, true, "the inline card title translates right inside itself via deepestCarrier");
    await openPanel();
    await until("the panel reports the finished translation", async () => /已翻译 26 段|26 paragraphs translated/.test(await bubbleText()));
    assert.deepEqual(await bubbleJs(() => {
      const panel = document.querySelector(".translation-popup");
      const progress = panel.querySelector(".translation-progress-row");
      const label = progress.querySelector('[role="status"]');
      return [Math.round(panel.getBoundingClientRect().height), progress.getBoundingClientRect().top, label.getBoundingClientRect().left];
    }), [364, 140, 12], "progress has its own left-aligned row below the action");

    await changeMode("translation-only");
    await until("translation-only mode hides the originals and inline links", async () => tab.contents.executeJavaScript(`
      document.querySelectorAll('[data-pibrowser-translation-only]').length === 26 &&
      getComputedStyle(document.getElementById('p0')).fontSize === '0px' &&
      getComputedStyle(document.getElementById('inline')).display === 'none'
    `));
    await changeMode("bilingual");
    await until("bilingual mode returns the originals and links without retranslating", async () => tab.contents.executeJavaScript(`
      document.querySelectorAll('[data-pibrowser-translation-only]').length === 0 &&
      document.querySelectorAll('.pibrowser-translation-block').length === 26 &&
      getComputedStyle(document.getElementById('inline')).display !== 'none'
    `));
    const mixedText = "A new mixed container has readable content that should be translated.";
    const beforeMutation = requests.length;
    await tab.contents.executeJavaScript(`(() => {
      const node = document.createElement("div");
      node.id = "mixed-content";
      node.append(${JSON.stringify(mixedText)});
      for (const tag of ["aside", "code"]) {
        const skipped = document.createElement(tag);
        skipped.textContent = " Omit this sidebar or code label from the primary content. ";
        node.append(skipped);
      }
      document.getElementById("card").after(node);
    })()`);
    await until("a changed page adds only the new paragraph", async () => (await blocks(tab.contents)) === 27);
    assert.deepEqual(requests.slice(beforeMutation).flatMap(({ items }) => items), [mixedText], "mutation neither retranslates inline carriers nor includes skipped descendants");
    await tab.contents.executeJavaScript("document.getElementById('mixed-content').remove()");

    // Restore: the blocks are removed and starting over is available in the address bar panel.
    clickItem(await rightClickElement(tab.contents, "menu-space"), (entry) => entry.label === "显示原文", "显示原文");
    await until("restore removes every block", async () => (await blocks(tab.contents)) === 0);
    await openPanel();
    assert.match(await bubbleText(), /快速翻译/);

    // A cancelled run keeps what landed and stops there.
    await js(() => window.piBrowser.translation.clearCache());
    clickItem(await rightClickElement(tab.contents, "menu-space"), isPageTranslate, "翻译");
    await until("the first batch landed", async () => (await blocks(tab.contents)) >= 1, 4000);
    clickItem(await rightClickElement(tab.contents, "menu-space"), (entry) => entry.label.startsWith("取消翻译"), "取消翻译…");
    await until("the cancelled run settles", async () => (await rightClickElement(tab.contents, "menu-space")).items.some((entry) => entry.label === "显示原文"), 4000);
    const partial = await blocks(tab.contents);
    assert.ok(partial >= 1 && partial < 26, `a cancelled run keeps a partial translation (${partial} of 26)`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(await blocks(tab.contents), partial, "no further batch lands after the cancel");
    clickItem(await rightClickElement(tab.contents, "menu-space"), (entry) => entry.label === "显示原文", "显示原文");
    await until("restore clears the partial translation", async () => (await blocks(tab.contents)) === 0);

    // A right-click on an inline link offers no page translation.
    const linkMenu = await rightClickElement(tab.contents, "inline");
    assert(!linkMenu.items.some(isPageTranslate), "no page translation item in a link context");

    // A page already in the target language offers the entry greyed out, not removed.
    const sameTab = await openTab(`${base}/same-language`);
    const greyed = menuItem(await rightClickElement(sameTab.contents, "menu-space"), (entry) => entry.label === `页面已是${targetLanguage}`, `页面已是${targetLanguage}`);
    assert.equal(greyed.enabled, false, "the already-in-this-language entry is disabled");

    // A stalled sample must still open the menu with manual translation available.
    const readSample = sameTab.contents.executeJavaScriptInIsolatedWorld;
    sameTab.contents.executeJavaScriptInIsolatedWorld = () => new Promise(() => {});
    try {
      assert.equal(translateItem(await rightClickElement(sameTab.contents, "menu-space")).enabled, true, "a missing sample leaves translation available");
    } finally {
      sameTab.contents.executeJavaScriptInIsolatedWorld = readSample;
    }

    // A client-rendered feed can switch languages without changing the document or its lang tag.
    await sameTab.contents.executeJavaScript(`document.getElementById("only").textContent = ${JSON.stringify(englishPost)}`);
    assert.equal(translateItem(await rightClickElement(sameTab.contents, "menu-space")).enabled, true, "the updated feed can be translated");

    // A main-frame navigation resets the tab: the new document starts idle again.
    await js((id) => window.piBrowser.tabs.activate(id), tab.summary.id);
    clickItem(await rightClickElement(tab.contents, "menu-space"), isPageTranslate, "翻译");
    await until("every paragraph is translated again", async () => (await blocks(tab.contents)) === 26, 15_000);
    await tab.contents.executeJavaScript("location.href = '/second'");
    await until("the second page loads", () => webContents.getAllWebContents().some((candidate) => candidate.getURL() === `${base}/second` && !candidate.isLoadingMainFrame()));
    await until("the navigation reset the tab state", async () => {
      const menu = await rightClickElement(tab.contents, "menu-space");
      return menu.items.some(isPageTranslate);
    });
    assert.equal(await blocks(tab.contents), 0, "the new document holds no translation");
    clickItem(await rightClickElement(tab.contents, "menu-space"), isPageTranslate, "翻译");
    await until("the English post translates on a Chinese-interface page", async () => (await blocks(tab.contents)) === 1);

    // The omnibox opens the scoped panel and the two selectors drive the real renderer action.
    await until("the second page translation has settled", async () => (await rightClickElement(tab.contents, "menu-space")).items.some((entry) => entry.label === "显示原文"));
    await openPanel();
    await chooseInPanel("来源语言", "en");
    await chooseInPanel("目标语言", "ja");
    await until("the new source and target apply to the same tab", async () => bubbleJs(() =>
      document.querySelector('[aria-label="来源语言"]').dataset.value === "en" && document.querySelector('[aria-label="目标语言"]').dataset.value === "ja" && document.body.innerText.includes("显示原文")));
    assert.equal(await bubbleClick("显示原文"), true);
    await until("the panel restores the second page", async () => (await blocks(tab.contents)) === 0);

    // Holding Ctrl over a paragraph sends just that paragraph. Turning the setting off is immediate.
    await bubbleJs(() => document.querySelector('[aria-label="启用悬停翻译"]').click());
    await until("hover translation is enabled", async () => js(async () => (await window.piBrowser.translation.preferences()).hover));
    await bubbleJs(() => document.querySelector(".translation-popup").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await until("Escape closes the panel and restores the omnibox trigger", async () => (await bubbleText()) === "" &&
      await js(() => document.querySelector('[aria-label="翻译此页"]').getAttribute("aria-expanded") === "false"));
    const point = await tab.contents.executeJavaScript(`(() => { const rect = document.getElementById('only').getBoundingClientRect(); return { x: rect.left + 42, y: rect.top + rect.height / 2 }; })()`);
    tab.contents.focus();
    let sawPointer = false;
    tab.contents.once("before-mouse-event", () => { sawPointer = true; });
    tab.contents.sendInputEvent({ type: "mouseMove", x: Math.floor(point.x), y: Math.floor(point.y), modifiers: ["ctrl"] });
    await until("the page receives the hover pointer", () => sawPointer, 2000);
    tab.contents.sendInputEvent({ type: "keyDown", keyCode: "Control", modifiers: ["ctrl"] });
    try {
      await until("hover inserts exactly one paragraph", async () => (await blocks(tab.contents)) === 1);
    } finally {
      tab.contents.sendInputEvent({ type: "keyUp", keyCode: "Control" });
    }
    await openPanel();
    assert.equal(await bubbleClick("显示原文"), true);
    await until("show original clears hover translations", async () => (await blocks(tab.contents)) === 0);
    await bubbleJs(() => document.querySelector('[aria-label="启用悬停翻译"]').click());
    await until("hover translation can be disabled", async () => js(async () => !(await window.piBrowser.translation.preferences()).hover));
    assert.equal(await bubbleClick("选项"), true);
    await until("options open in an internal tab", async () => js(() => document.querySelector(".translation-page-header h1")?.textContent === "通用设置"));
    await openSection("翻译网页");
    await until("the web page translation settings are shown", async () => js(() => document.querySelector(".translation-page-header h1")?.textContent === "翻译网页"));
    await chooseControl(js, "悬停翻译修饰键", "Alt");
    await until("the hover modifier preference is saved", async () => js(async () => (await window.piBrowser.translation.preferences()).hoverKey === "Alt"));
    await js((id) => window.piBrowser.tabs.activate(id), tab.summary.id);
    await openPanel();
    await until("the panel shows the configured hover modifier", async () => /Option|Alt/.test(await bubbleText()));
    await bubbleJs(() => document.querySelector('[aria-label="启用悬停翻译"]').click());
    await until("hover has been re-enabled with the new modifier", async () => js(async () => (await window.piBrowser.translation.preferences()).hover));
    await bubbleJs(() => document.querySelector(".translation-popup").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await until("the panel closes before testing the custom modifier", async () => (await bubbleText()) === "");
    tab.contents.focus();
    sawPointer = false;
    tab.contents.once("before-mouse-event", () => { sawPointer = true; });
    tab.contents.sendInputEvent({ type: "mouseMove", x: Math.floor(point.x), y: Math.floor(point.y), modifiers: ["alt"] });
    await until("the page receives the custom hover gesture", () => sawPointer, 2000);
    tab.contents.sendInputEvent({ type: "keyDown", keyCode: "Alt", modifiers: ["alt"] });
    try {
      await until("the custom modifier translates the hovered paragraph", async () => (await blocks(tab.contents)) === 1);
    } finally {
      tab.contents.sendInputEvent({ type: "keyUp", keyCode: "Alt" });
    }
    await openPanel();
    assert.equal(await bubbleClick("显示原文"), true);
    await until("the custom hover translation can be restored", async () => (await blocks(tab.contents)) === 0);
    await bubbleJs(() => document.querySelector('[aria-label="启用悬停翻译"]').click());
    await until("hover is off before selection tests", async () => js(async () => !(await window.piBrowser.translation.preferences()).hover));
    assert.equal(await bubbleClick("选项"), true);
    await until("the translation options tab is active again", async () => js(() => Boolean(document.querySelector(".translation-page:not([hidden]) .translation-settings"))));
    await openSection("划词翻译");
    await until("selection settings are available", async () => js(() => document.querySelectorAll('.translation-settings button[role="switch"]').length === 2));
    assert.deepEqual(await js(() => [...document.querySelectorAll('.translation-settings button[role="switch"]')].map((element) => [element.getAttribute("aria-checked"), element.disabled])), [["false", false], ["false", false]]);
    await js((id) => window.piBrowser.tabs.activate(id), tab.summary.id);
    await tab.contents.executeJavaScript("getSelection().selectAllChildren(document.getElementById('only'))");
    const selectedMenu = await rightClickElement(tab.contents, "only");
    clickItem(selectedMenu, (item) => item.label.startsWith("翻译为 "), "翻译所选文字");
    await until("right-click translation works with the selection toolbar disabled", async () => bubbleJs(() => Boolean(document.querySelector(".translation-selection-card"))));
    assert.equal(await bubbleClick("关闭"), true);
    await js(() => window.piBrowser.translation.open("translation"));
    await until("selection settings retain their section after switching tabs", async () => js(() => document.querySelector(".translation-page:not([hidden]) .translation-page-header h1")?.textContent === "划词翻译"));
    await js(() => document.querySelector('.translation-settings button[role="switch"]').click());
    await until("the selection toolbar preference is saved", async () => js(async () => (await window.piBrowser.translation.preferences()).selectionToolbar));

    // Real page input gestures show the browser-owned card and never add a model API to the site.
    await js((id) => window.piBrowser.tabs.activate(id), tab.summary.id);
    const selectParagraph = async () => {
      await tab.contents.executeJavaScript(`(() => { document.activeElement?.blur(); const range = document.createRange(); range.selectNodeContents(document.getElementById('only')); window.getSelection().removeAllRanges(); window.getSelection().addRange(range); })()`);
      tab.contents.sendInputEvent({ type: "mouseUp", button: "left", x: Math.floor(point.x), y: Math.floor(point.y) });
    };
    await selectParagraph();
    await until("selection toolbar appears by the selection", async () => bubbleJs(() => Boolean(document.querySelector(".translation-selection-tool"))));
    assert.deepEqual(await bubbleJs(() => {
      const { width, height } = document.querySelector(".translation-selection-tool").getBoundingClientRect();
      return [width, height];
    }), [36, 36]);
    assert.equal(await tab.contents.executeJavaScript("typeof window.piBrowser"), "undefined");
    const openSelectionMenu = async () => {
      assert.equal(await bubbleClick("关闭"), true);
      await until("the selection toolbar options open", async () => bubbleJs(() =>
        document.querySelector('.translation-selection-options').getAttribute('aria-expanded') === 'true' && Boolean(document.querySelector('.translation-selection-menu'))));
      // The menu is an in-flow sibling of the 42px button, so the native overlay must grow past
      // 42px for the options to be visible and clickable on screen, not just present in the DOM.
      // Allow 1px for fractional layout vs the integer offsetHeight reported to the host.
      await until("the selection options menu fits inside the native overlay", () => {
        const { width, height } = bubbleView().getBounds();
        return bubbleJs(() => {
          const menu = document.querySelector(".translation-selection-menu").getBoundingClientRect();
          return menu.left >= -1 && menu.top >= -1 && menu.right <= innerWidth + 1 && menu.bottom <= innerHeight + 1;
        }).then((fits) => fits && width >= 128 && height >= 42);
      });
    };
    await openSelectionMenu();
    assert.equal(await bubbleClick("在此网站禁用"), true);
    await until("disabling the toolbar for this site dismisses it", async () => (await bubbleText()) === "");
    assert.deepEqual(await js(async () => (await window.piBrowser.translation.preferences()).selectionExcludedSites), ["127.0.0.1"]);
    clickItem(await rightClickElement(tab.contents, "only"), (item) => item.label.startsWith("翻译为 "), "翻译所选文字");
    await until("the manual context menu still opens a selection card", async () => bubbleJs(() => Boolean(document.querySelector(".translation-selection-card"))));
    assert.equal(await bubbleClick("关闭"), true);
    await js(() => window.piBrowser.translation.updatePreferences({ selectionExcludedSites: [] }));
    await selectParagraph();
    await until("toolbar returns after removing the site rule", async () => bubbleJs(() => Boolean(document.querySelector(".translation-selection-tool"))));
    await openSelectionMenu();
    assert.equal(await bubbleClick("在所有网站禁用"), true);
    await until("globally disabling the toolbar dismisses it", async () => (await bubbleText()) === "");
    assert.equal(await js(async () => (await window.piBrowser.translation.preferences()).selectionToolbar), false);
    await js(() => window.piBrowser.translation.updatePreferences({ selectionToolbar: true }));
    await selectParagraph();
    await until("toolbar is available again", async () => bubbleJs(() => Boolean(document.querySelector(".translation-selection-tool"))));
    assert.equal(await bubbleClick("翻译"), true);
    await until("selection card shows its translation and enables copy", async () => bubbleJs((expected) => {
      const text = document.querySelector(".translation-selection-output p");
      const copy = [...document.querySelectorAll("button")].find((button) => button.textContent === "复制译文");
      return text?.textContent === expected && copy && !copy.disabled;
    }, translatedText(englishPost)));
    const beforeDrag = bubbleView().getBounds();
    bubbleContents().focus();
    const dragPoint = { x: 65, y: 20 };
    const windowOrigin = window.getContentBounds();
    const dragInput = (type, dx, dy) => {
      const { x, y } = bubbleView().getBounds();
      const globalX = windowOrigin.x + beforeDrag.x + dragPoint.x + dx;
      const globalY = windowOrigin.y + beforeDrag.y + dragPoint.y + dy;
      bubbleContents().sendInputEvent({ type, globalX, globalY, x: globalX - windowOrigin.x - x, y: globalY - windowOrigin.y - y,
        button: "left", clickCount: 1, modifiers: type === "mouseMove" ? ["leftButtonDown"] : [] });
    };
    dragInput("mouseDown", 0, 0);
    try {
      dragInput("mouseMove", -24, 32);
      await until("dragging the card header moves the native overlay", () => {
        const afterDrag = bubbleView().getBounds();
        return afterDrag.x === beforeDrag.x - 24 && afterDrag.y === beforeDrag.y + 32;
      });
    } finally {
      dragInput("mouseUp", -24, 32);
    }
    await tab.contents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: 8, y: 80, deltaY: -100, deltaX: 0 });
    assert.equal(await bubbleJs(() => Boolean(document.querySelector(".translation-selection-card"))), true, "scrolling the source leaves the result card open");
    const writeClipboard = clipboard.writeText;
    let selectedClipboard = "";
    clipboard.writeText = (text) => { selectedClipboard = text; };
    try {
      assert.equal(await bubbleClick("复制译文"), true);
      await until("copy passes the translated selection to the native clipboard", () => selectedClipboard === translatedText(englishPost));
      assert.equal(await bubbleJs(() => document.querySelector(".translation-selection-card").getBoundingClientRect().width), 420);
      const readExplanation = () => bubbleJs(() => document.querySelector(".translation-explanation")?.innerText ?? "");
      assert.equal(await bubbleClick("语境解释"), true);
      await until("the explanation includes its meaning and notes", async () => {
        const explanation = await readExplanation();
        return explanation.includes("Meaning of the sample selection.") && explanation.includes("A local fixture note.");
      });
      const firstExplanation = requests.find(({ prompt }) => prompt.startsWith("Explain the meaning of the selection"));
      assert.ok(firstExplanation?.prompt.includes("context only: " + JSON.stringify(englishPost)), "the explanation receives the paragraph context");
      const beforeRegeneration = requests.length;
      assert.equal(await bubbleClick("重新生成"), true);
      await until("regenerate bypasses the cached explanation and updates the card", async () =>
        requests.length === beforeRegeneration + 1 && (await readExplanation()).includes("A local fixture note."));
      assert.equal(requests.at(-1).prompt, firstExplanation.prompt);
      selectedClipboard = "";
      assert.equal(await bubbleClick("复制译文"), true);
      await until("copy from the explanation yields the translation text", () => selectedClipboard === translatedText(englishPost));
      const beforeReturnToTranslation = requests.length;
      assert.equal(await bubbleClick("译文"), true);
      await until("the existing translation is available when returning from the explanation", async () => bubbleJs(() =>
        document.querySelector('[data-view="translation"]').getAttribute("aria-selected") === "true" && !document.querySelector(".translation-explanation")));
      assert.equal(requests.length, beforeReturnToTranslation);
    } finally {
      clipboard.writeText = writeClipboard;
    }
    const beforeTargetChange = requests.length;
    await chooseInPanel("目标语言", "fr");
    await until("changing a selection card language translates the same text into the new language", () =>
      requests.slice(beforeTargetChange).some(({ items, prompt }) => items[0] === englishPost && /into French/.test(prompt)));
    await until("the selection card adopts the new translation language", async () => bubbleJs(() => Boolean(document.querySelector('.translation-selection-output [lang="fr"]')?.textContent.startsWith("[stub]"))));
    assert.equal(await bubbleClick("关闭"), true);
    await until("selection card closes", async () => (await bubbleText()) === "");
    await js(() => window.piBrowser.translation.updatePreferences({ automaticSelection: true }));
    await selectParagraph();
    await until("automatic selection opens the translated card", async () => (await bubbleText()).includes("[stub]"));
    assert.equal(await bubbleClick("关闭"), true);
    const selectInput = async (id) => {
      const rect = await tab.contents.executeJavaScript(`(() => {
        const field = document.getElementById(${JSON.stringify(id)});
        window.getSelection().removeAllRanges();
        field.focus();
        field.select();
        const bounds = field.getBoundingClientRect();
        return { x: Math.floor(bounds.left + 10), y: Math.floor(bounds.top + 8) };
      })()`);
      tab.contents.sendInputEvent({ type: "mouseUp", button: "left", ...rect });
    };
    await selectInput("draft");
    await until("editable text still shows the manual toolbar", async () => bubbleJs(() => Boolean(document.querySelector(".translation-selection-tool"))));
    tab.contents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await until("the page can dismiss its selection toolbar", async () => (await bubbleText()) === "");
    let passwordInput = false;
    tab.contents.once("before-mouse-event", () => { passwordInput = true; });
    await selectInput("password");
    await until("the page receives the password selection gesture", () => passwordInput);
    assert.equal(await tab.contents.executeJavaScript(`document.getElementById('password').selectionEnd`), "testing-only".length);
    assert.equal(await bubbleText(), "", "password text never appears in the browser-owned overlay");
    await selectParagraph();
    await until("selection is available again after leaving the input", async () => (await bubbleText()).includes("[stub]"));
    await js((id) => window.piBrowser.tabs.activate(id), sameTab.summary.id);
    await until("switching tabs dismisses the selection overlay", async () => (await bubbleText()) === "");

    // Quick translation is its own internal tab. A partial result is visible before the final
    // pairs, a new draft wins over the old response and either side highlights the other.
    await openPanel();
    assert.equal(await bubbleClick("快速翻译"), true);
    await until("quick translation opens in a separate tab", async () => js(() => !!document.querySelector(".quick-translation textarea")));
    const quickTab = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active && tab.internalPage === "quick-translate"));
    assert.ok(quickTab, "quick translation has its own tab identifier");
    const setQuickText = (value) => js((text) => {
      const field = document.querySelector(".quick-translation textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    const sendQuick = () => js(() => {
      const mac = navigator.platform.startsWith("Mac");
      const field = document.querySelector(".quick-translation textarea");
      return !field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", metaKey: mac, ctrlKey: !mac }));
    });
    const quickLanguages = () => js(() => [...document.querySelectorAll('.quick-translation [role="combobox"]')].map((element) => element.dataset.value));
    const swapQuick = () => js(() => document.querySelector('.quick-translation [aria-label="互换语言"]').click());
    assert.equal(await js(() => document.querySelector('.quick-translation [aria-label="互换语言"]').disabled), true, "auto detection needs text before it can swap");
    await chooseControl(js, "来源语言", "en");
    await chooseControl(js, "目标语言", "en");
    assert.equal(await js(() => document.querySelector('.quick-translation [aria-label="互换语言"]').disabled), false, "explicit languages can swap even when equal");
    const sameLanguageText = "Bonjour. Le texte saisi reste traduisible même avec deux langues identiques.";
    await setQuickText(sameLanguageText);
    await until("identical language choices still translate the entered text", async () => js(() =>
      document.querySelector(".quick-translation-output").getAttribute("aria-busy") === "false" && Boolean(document.querySelector('[data-sentence="1"]'))));
    assert.ok(requests.some(({ items, prompt }) => items.includes("Bonjour.") && prompt.startsWith("Translate every entry below into English.")));
    await js(() => document.querySelector('.quick-translation [aria-label="清空"]').click());
    await chooseControl(js, "目标语言", "ja");
    await swapQuick();
    assert.deepEqual(await quickLanguages(), ["ja", "en"], "the languages can swap with an empty draft");
    assert.equal(await js(() => document.querySelector(".quick-translation textarea").value), "");
    await chooseControl(js, "来源语言", "auto");
    await chooseControl(js, "目标语言", "ja");
    await setQuickText(supersededText);
    assert.equal(await sendQuick(), true, "the platform shortcut submits without inserting a newline");
    await until("the quick translation starts rendering a streamed reply", async () => js(() => document.querySelector("[data-sentence]")?.textContent === "[stub] "));
    assert.equal(await js(() => document.querySelector('.quick-translation [aria-label="互换语言"]').disabled), true, "the swap waits until the stream is done");
    const superseded = requests.find(({ items }) => items.includes(supersededText));
    assert.ok(superseded && !superseded.closed, "the partial translation appeared before the model response ended");
    const quickText = "The first sample sentence. The second example follows.";
    await setQuickText(quickText);
    assert.equal(await js(() => document.querySelector('.quick-translation [aria-label="复制译文"]').disabled), true, "a cancelled partial result cannot be copied");
    await until("superseding a draft aborts the provider connection", () => superseded.closed);
    await until("idle input translates the replacement draft", async () => js(() => {
      const lines = [...document.querySelectorAll("[data-sentence]")].map((line) => line.textContent);
      return document.querySelector(".quick-translation-output").getAttribute("aria-busy") === "false" &&
        lines.length === 2 && lines[0] === "[stub] .ecnetnes elpmas tsrif ehT" && lines[1] === "[stub] .swollof elpmaxe dnoces ehT";
    }));
    assert(await js(() => !document.querySelector(".quick-translation-swap").hasAttribute("title") &&
      !document.querySelector(".quick-translation-copy button").hasAttribute("title")), "quick translation controls skip redundant tooltips");
    let quickClipboard = "";
    clipboard.writeText = (text) => { quickClipboard = text; };
    try {
      const displayedTranslation = await js(() => document.querySelector(".quick-translation-output").textContent);
      await js(() => document.querySelector(".quick-translation-copy button").click());
      await until("copying the translation confirms success beside the button", () => js(() =>
        document.querySelector(".quick-translation-copy [role=status]")?.textContent === "已复制"));
      assert.equal(quickClipboard, displayedTranslation);
    } finally {
      clipboard.writeText = writeClipboard;
    }
    await js(() => {
      const field = document.querySelector(".quick-translation textarea");
      field.focus();
      field.setSelectionRange(0, 8);
      field.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await until("selecting source highlights the corresponding translation", async () => js(() => document.querySelector('[data-sentence="0"]').classList.contains("translation-highlight")));
    await js(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('[data-sentence="1"]'));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await until("selecting translation highlights the corresponding source", async () => js(() => document.querySelector('[data-source-sentence="1"]').classList.contains("translation-highlight")));
    await js(() => document.querySelector(".quick-translation textarea").dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    assert.equal(await sendQuick(), false, "the quick translation shortcut is ignored during IME composition");
    await js(() => document.querySelector(".quick-translation textarea").dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
    await js((id) => window.piBrowser.tabs.activate(id), tab.summary.id);
    await js(() => window.piBrowser.translation.open("quick-translate"));
    assert.equal(await js(() => document.querySelector(".quick-translation textarea").value), quickText, "switching tabs preserves the quick translation draft");
    assert.equal(await js(() => document.querySelector(".quick-translation textarea").maxLength), 10000);
    await until("automatic source detection is shown", async () => js(() => document.querySelector('.quick-translation button[aria-label="来源语言"]').textContent.includes("English")));
    await js(() => document.querySelector('[aria-label="互换语言"]').click());
    await until("swap exchanges languages and uses the finished translation as input", async () => js(() =>
      document.querySelector('.quick-translation button[aria-label="来源语言"]').dataset.value === "ja" &&
      document.querySelector('.quick-translation button[aria-label="目标语言"]').dataset.value === "en" &&
      document.querySelector(".quick-translation textarea").value.startsWith("[stub]")));
    await setQuickText("A new draft preserves the last result while the next translation starts.");
    assert.equal(await js(() => document.querySelector('[data-sentence="0"]').textContent), translatedText("The first sample sentence."));
    await js(() => document.querySelector('[aria-label="清空"]').click());
    await until("clear resets the draft and translation", async () => js(() => document.querySelector(".quick-translation textarea").value === "" && !document.querySelector("[data-sentence]")));

    const inFlightRequest = async (label) => {
      const before = requests.length;
      await setQuickText(supersededText);
      assert.equal(await sendQuick(), true);
      const match = () => requests.slice(before).find(({ items, closed }) => items.includes(supersededText) && !closed);
      await until(label, () => Boolean(match()));
      return match();
    };
    const navigatingDraft = await inFlightRequest("the draft is translating before going to another section");
    await openSection("通用设置");
    await until("leaving quick translate aborts its provider request", () => navigatingDraft.closed);
    await openSection("快速翻译");
    assert.deepEqual(await quickLanguages(), ["ja", "en"], "both languages survive same-tab navigation");
    assert.equal(await js(() => document.querySelector(".quick-translation textarea").value), "", "returning from settings starts a blank draft");
    assert.equal(await js(async (id) => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id === id, quickTab.id), true);

    const reloadedDraft = await inFlightRequest("the draft is translating before reloading");
    await js(() => window.piBrowser.tabs.reload());
    await until("reloading cancels the pending draft", () => reloadedDraft.closed);
    await until("the reloaded draft is empty", async () => js(() => document.querySelector(".quick-translation textarea").value === ""));
    assert.deepEqual(await quickLanguages(), ["ja", "en"], "refresh keeps both chosen languages");
    assert.deepEqual(await js(async () => {
      const { quickSource, quickTarget, target } = await window.piBrowser.translation.preferences();
      return [quickSource, quickTarget, target];
    }), ["ja", "en", "ja"], "the persisted quick languages are independent of the page target");

    // The quick translation tab fits on both themes and keeps the two text panes usable at narrow widths.
    const quickMetrics = () => js(() => {
      const page = document.querySelector(".translation-page:not([hidden])");
      const input = document.querySelector(".quick-translation textarea");
      const output = document.querySelector(".quick-translation-output");
      const area = page.getBoundingClientRect();
      const first = input.getBoundingClientRect();
      const second = output.getBoundingClientRect();
      return {
        mode: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
        color: getComputedStyle(page).color,
        background: getComputedStyle(page).backgroundColor,
        navigationWidth: page.querySelector("nav").getBoundingClientRect().width,
        heights: [first.height, second.height],
        fits: page.scrollWidth <= page.clientWidth + 1 && first.left >= area.left && second.right <= area.right && first.width >= 140 && second.width >= 140,
        sideBySide: Math.abs(first.top - second.top) < 2 && second.left >= first.right - 2,
      };
    });
    let light;
    try {
      nativeTheme.themeSource = "light";
      await until("quick translation follows light theme", async () => (await quickMetrics()).mode === "light");
      light = await quickMetrics();
      assert.ok(light.fits && light.sideBySide, "the source and output are side by side at normal width");
      assert.deepEqual([light.navigationWidth, ...light.heights], [256, 288, 288], "the navigation and empty text areas match the measured Tabbit dimensions");
      await js(() => document.querySelector(".quick-translation textarea").dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
      await setQuickText(Array.from({ length: 20 }, (_unused, index) => `Line ${index + 1} has more text.`).join("\n"));
      await until("long drafts grow both columns together", async () => {
        const { heights } = await quickMetrics();
        return heights[0] > 288 && Math.abs(heights[0] - heights[1]) < 1;
      });
      await js(() => document.querySelector('.quick-translation [aria-label="清空"]').click());
      await js(() => document.querySelector(".quick-translation textarea").dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
      nativeTheme.themeSource = "dark";
      window.setContentSize(640, 560);
      await until("quick translation follows the dark theme and new window width", async () => js(() =>
        innerWidth <= 650 && matchMedia("(prefers-color-scheme: dark)").matches));
      const dark = await quickMetrics();
      assert.ok(dark.fits && !dark.sideBySide, "both panes fit in a narrow window");
      assert.notEqual(dark.color, light.color);
      assert.notEqual(dark.background, light.background);
    } finally {
      nativeTheme.themeSource = originalTheme;
      window.setContentSize(1160, 760);
    }

    const closedTabRequest = await inFlightRequest("the quick translation tab has a request in flight");
    await js((id) => window.piBrowser.tabs.close(id), quickTab.id);
    await until("closing a quick translation tab aborts its provider request", () => closedTabRequest.closed);

    await js((id) => window.piBrowser.tabs.activate(id), tab.summary.id);
    await until("the source page is active again", async () => js((id) => window.piBrowser.tabs.list().then((tabs) => tabs.some((tab) => tab.active && tab.id === id)), tab.summary.id));
    await openPanel();
    await until("the panel's initial keyboard focus is within the native surface", async () => bubbleJs(() => document.activeElement?.classList.contains("translation-popup")));
    await bubbleJs(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await until("the omnibox trigger regains focus", async () => js(() => document.activeElement?.getAttribute("aria-label") === "翻译此页"));
    await openPanel();
    await js(() => window.piBrowser.settings.save({ blockedSites: ["127.0.0.1"] }));
    await until("blocking the site removes the panel and its address-bar trigger", async () => (await bubbleText()) === "" &&
      await js(() => !document.querySelector('[aria-label="翻译此页"]')));
    const blockedMenu = await rightClickElement(tab.contents, "only");
    assert.ok(!blockedMenu.items.some(isPageTranslate), "the blocked page has no translation action");
    await js(() => window.piBrowser.settings.save({ blockedSites: [] }));

    assert.deepEqual(await js(async () => {
      const { editList, preferences } = window.piBrowser.translation;
      await Promise.all([
        editList({ list: "selectionExcludedSites", add: true, values: ["first.example"] }),
        editList({ list: "selectionExcludedSites", add: true, values: ["second.example"] }),
      ]);
      const added = (await preferences()).selectionExcludedSites;
      await editList({ list: "selectionExcludedSites", add: false, values: added });
      return added;
    }), ["first.example", "second.example"], "concurrent list additions both persist");

    // Overlapping rules are checked through actual page loads. Only the allowed site requests
    // translation on its own, and off-screen and newly inserted content is handled incrementally.
    await js((url) => window.piBrowser.translation.updatePreferences({
      target: "zh-CN", preloadDistance: 0,
      alwaysSites: [url + "/rules/*"], neverSites: [url + "/rules/never", url + "/rules/disabled"],
      excludedSites: [url + "/rules/disabled"], alwaysLanguages: ["en"],
    }), base);
    const disabledWebsite = await openTab(`${base}/rules/disabled`);
    await openPanel();
    assert.deepEqual(await bubbleJs(() => [document.querySelector('[aria-label="站点规则"]').dataset.value, document.querySelector(".translation-primary").disabled]), ["disabled", true]);
    assert.ok(!(await rightClickElement(disabledWebsite.contents, "menu-space")).items.some(isPageTranslate), "the excluded site has no manual action");
    const neverWebsite = await openTab(`${base}/rules/never`);
    await openPanel();
    assert.deepEqual(await bubbleJs(() => [document.querySelector('[aria-label="站点规则"]').dataset.value, document.querySelector(".translation-primary").disabled]), ["never", false]);
    assert.equal(translateItem(await rightClickElement(neverWebsite.contents, "menu-space")).enabled, true, "never auto translate leaves the manual action available");
    const alwaysWebsite = await openTab(`${base}/rules/always`);
    const pageBlock = (id) => alwaysWebsite.contents.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).querySelector('.pibrowser-translation-block')?.textContent ?? null`);
    const addParagraph = (id, text) => alwaysWebsite.contents.executeJavaScript(`(() => {
      const added = document.createElement('p');
      added.id = ${JSON.stringify(id)};
      added.textContent = ${JSON.stringify(text)};
      document.getElementById('far').after(added);
    })()`);
    await until("a matching site translates automatically", async () => (await pageBlock("near")) === translatedText(englishPost));
    assert.equal(await pageBlock("far"), null);
    assert.equal(await blocks(disabledWebsite.contents), 0);
    assert.equal(await blocks(neverWebsite.contents), 0);
    const initialRuleRequests = requests.filter(({ prompt }) => prompt.includes(base + "/rules/"));
    assert.ok(initialRuleRequests.length > 0 && initialRuleRequests.every(({ prompt, items }) =>
      prompt.includes("/rules/always") && !items.includes(farText)), "rule priority and viewport bounds limit the initial requests");
    await alwaysWebsite.contents.executeJavaScript("document.getElementById('far').scrollIntoView({block:'center'})");
    await until("scrolling makes the next paragraph eligible", async () => (await pageBlock("far")) === translatedText(farText));
    await addParagraph("new", extraText);
    assert.equal(await alwaysWebsite.contents.executeJavaScript("document.getElementById('new').getBoundingClientRect().bottom <= innerHeight"), true, "the dynamic paragraph is already in the viewport");
    await until("a dynamic paragraph is translated on the same page", async () => (await pageBlock("new")) === translatedText(extraText));
    assert.equal(await blocks(alwaysWebsite.contents), 3, "the viewport can reach a paragraph beyond the first 300 candidates");
    await addParagraph("short-dynamic", "Good morning.");
    const thresholdWitness = extraText + " It is a separate entry.";
    await addParagraph("threshold-witness", thresholdWitness);
    await until("a second dynamic paragraph passes through the same viewport scan", async () => (await pageBlock("threshold-witness")) === translatedText(thresholdWitness));
    assert.equal(await pageBlock("short-dynamic"), null, "the current minimum length skips a short paragraph");
    await js(() => window.piBrowser.translation.updatePreferences({ minimumLength: 0 }));
    await until("changing the length filter reconsiders the already visible paragraph", async () => (await pageBlock("short-dynamic")) === translatedText("Good morning."));
    await addParagraph("pending", supersededText);
    await until("the current page has an outstanding translation", () => requests.some(({ prompt, items, closed }) =>
      prompt.includes("/rules/always") && items.includes(supersededText) && !closed));
    const pageRequest = requests.find(({ prompt, items }) => prompt.includes("/rules/always") && items.includes(supersededText));
    await alwaysWebsite.contents.executeJavaScript("history.pushState(null, '', '/rules/disabled')");
    await until("a same-document navigation to a disabled route aborts translation", () => pageRequest.closed);
    await until("the disabled route is restored", async () => (await blocks(alwaysWebsite.contents)) === 0);
    await alwaysWebsite.contents.executeJavaScript("document.getElementById('pending').remove(); window.scrollTo(0, 0)");
    await openPanel();
    await until("the panel follows the disabled route", async () => bubbleJs(() => document.querySelector('[aria-label="站点规则"]').dataset.value === "disabled"));
    assert.ok(!requests.some(({ prompt }) => prompt.includes(base + "/rules/disabled")));
    await alwaysWebsite.contents.executeJavaScript("history.replaceState(null, '', '/rules/always'); window.scrollTo(0, 0)");
    await until("the allowed route is active again", () => alwaysWebsite.contents.getURL() === base + "/rules/always");
    await until("returning to an allowed route re-applies its rule", async () => (await pageBlock("near")) === translatedText(englishPost));
    await js(() => window.piBrowser.translation.updatePreferences({ alwaysSites: [], neverSites: [], excludedSites: [], alwaysLanguages: [] }));

    // A main-frame navigation that has not committed holds the command back: the document on screen
    // is about to be replaced, and whatever the pending navigation left behind goes with the commit.
    const slowUrl = `${base}/slow`;
    const slowTab = await openTab(`${base}/page`);
    const settled = (url) => js((id, target) => window.piBrowser.tabs.list().then((tabs) =>
      tabs.some((tab) => tab.id === id && !tab.loading && tab.url === target)), slowTab.summary.id, url);
    const spentBeforePending = requests.length;
    await slowTab.contents.executeJavaScript(`location.href = ${JSON.stringify(slowUrl)}`);
    await until("the navigation is pending", async () => js((id, url) => window.piBrowser.tabs.list().then((tabs) =>
      tabs.some((tab) => tab.id === id && tab.active && tab.loading && tab.url === url)), slowTab.summary.id, slowUrl));
    await openPanel();
    assert.deepEqual(await bubbleJs(() => ({
      disabled: document.querySelector(".translation-primary").disabled,
      message: document.querySelector(".translation-message-row .translation-status")?.textContent ?? null,
    })), { disabled: true, message: "页面即将跳转，新页面打开后可翻译" }, "a pending navigation disables the command and says why");
    assert.equal(await bubbleClick("翻译"), false, "the held-back command cannot start a translation");
    assert.equal(await blocks(slowTab.contents).catch(() => 0), 0, "the outgoing document is left alone while the navigation is pending");
    assert.equal(requests.length, spentBeforePending, "nothing is spent on the document that is about to be replaced");
    await until("the pending navigation commits", () => settled(slowUrl), 20_000);
    await until("the panel goes with the commit", async () => (await bubbleText()) === "");
    assert.equal(await blocks(slowTab.contents), 0, "the committed document carries no translation");
    await openPanel();
    assert.equal(await bubbleJs(() => document.querySelector(".translation-primary").disabled), false, "the committed page can be translated");
    assert.deepEqual(await bubbleJs(() => {
      const root = document.querySelector(".translation-popup");
      const box = root.getBoundingClientRect();
      return { width: box.width, height: Math.round(box.height), rows: [...root.querySelectorAll(".translation-popup-row")].map((row) => Math.round(row.getBoundingClientRect().y)) };
    }), { width: 320, height: 328, rows: [8, 52, 96, 140, 184, 236, 280] }, "an idle panel on a translatable page keeps the measured rows");

    // Stopping the pending navigation (Esc) leaves the document in place: the panel follows it back.
    const stoppedUrl = `${slowUrl}?stopped`;
    const spentBeforeStop = requests.length;
    await slowTab.contents.executeJavaScript(`location.href = ${JSON.stringify(stoppedUrl)}`);
    await until("the second navigation is pending", async () => js((id, url) => window.piBrowser.tabs.list().then((tabs) =>
      tabs.some((tab) => tab.id === id && tab.loading && tab.url === url)), slowTab.summary.id, stoppedUrl));
    await openPanel();
    assert.equal(await bubbleJs(() => document.querySelector(".translation-primary").disabled), true, "the open panel still reports the pending navigation");
    let stopped = false;
    for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
      slowTab.contents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      slowTab.contents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      const end = Date.now() + 1200;
      while (Date.now() < end && !stopped) {
        stopped = await settled(slowUrl);
        if (!stopped) await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.equal(stopped, true, "Esc stops the pending navigation and leaves the document in place");
    await until("the panel follows the document that stayed", async () => bubbleJs(() => document.querySelector(".translation-primary")?.disabled === false));
    assert.equal(await bubbleJs(() => document.querySelector(".translation-message-row .translation-status")?.textContent ?? null), null, "no loading message is left behind");
    assert.equal(await blocks(slowTab.contents), 0, "the stopped navigation translated nothing");
    assert.equal(requests.length, spentBeforeStop, "a stopped navigation spends nothing either");
    await js(() => window.piBrowser.translation.closePanel());

    const scratch = await js(() => window.piBrowser.tabs.create("about:blank"));
    await until("the new tab is active", async () => js((id) => window.piBrowser.tabs.list().then((tabs) => tabs.some((tab) => tab.id === id && tab.active)), scratch.id));
    await openPanel();
    assert.deepEqual(await bubbleJs(() => ({
      text: document.querySelector(".translation-primary").textContent,
      disabled: document.querySelector(".translation-primary").disabled,
      message: document.querySelector(".translation-message-row .translation-status")?.textContent ?? null,
    })), { text: "翻译", disabled: true, message: "当前页面不支持整页翻译" }, "a blank tab says the page cannot be translated instead of offering a dead command");
    assert.equal(await bubbleClick("快速翻译"), true);
    await until("quick translation is reachable directly from a new tab", async () => js(() => Boolean(document.querySelector(".translation-page:not([hidden]) .quick-translation"))));
    assert.ok(requests.some(({ body, prompt }) => body.model === fakeModelId && /from English into Japanese/.test(prompt)), "explicit page languages reach the configured provider");
    const quickRequest = requests.find(({ items }) => items.includes("The first sample sentence."));
    assert.ok(quickRequest && !quickRequest.prompt.includes("Page:"), "standalone quick translation sends no page metadata");

    console.log("translate verification passed");
  } finally {
    Menu.prototype.popup = originalPopup;
    server.closeAllConnections();
    server.close();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await removeProfile(profile);
  }
}

app.whenReady().then(() => main().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); }));
