// Verify page translation (ExecPlan 2026-12-14 P1) in Electron: the built shell, a disposable
// profile and a loopback fixture page, with the agent's translate.batch stubbed in the main process
// (PI_BROWSER_VERIFY_TRANSLATE_STUB: each paragraph comes back marked and reversed, the first batch
// is scripted to fail so the retry path runs, and each batch is delayed so the cancel path is
// reachable). Real right-clicks drive the menu items; the assertions cover the inserted blocks, the
// batching, the interference that must stay untranslated, the bubble's three states, restore, the
// failed-then-retry run, the cancelled partial run, the already-in-this-language menu entry and the
// no-entry pages.
const assert = require("node:assert/strict");
const { mkdtemp, mkdir, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, Menu, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const watchdog = setTimeout(() => { console.error("translate verification timed out"); app.exit(1); }, 120_000);

/** The shell's locale -> target-language name mapping, mirrored so menu labels can be asserted. */
const targetLanguage = () => {
  const locale = app.getLocale().toLowerCase();
  if (locale.startsWith("zh")) return "中文";
  if (locale.startsWith("en")) return "English";
  const base = /^[a-z]{2,3}/.exec(locale)?.[0];
  try {
    return (base && new Intl.DisplayNames(["en"], { type: "language" }).of(base)) || locale;
  } catch {
    return locale;
  }
};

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
const page = `<!doctype html><title>Translate fixture</title><body style="margin:0;font:16px sans-serif">
<nav><p id="nav">${interference}</p></nav>
<div id="hero" style="display:flex;flex-direction:column"><span id="heroTitle">What can I help with today?</span><form><input id="heroInput" placeholder="Ask anything"></form></div>
<div style="display:contents"><div id="card"><span id="cardTitle">A card heading that is long enough to translate</span></div></div>
<span id="sr" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">screen reader text that is long enough</span>
${paragraphs}
<p id="duplicate">${paragraphText(23)}</p>
<p id="hidden" style="display:none">${interference}</p>
<p id="short">太短</p>
<p id="notranslate" translate="no">${interference}</p>
<footer><p id="foot">${interference}</p></footer>
</body>`;
const secondPage = `<!doctype html><title>Second page</title><body style="margin:0;font:16px sans-serif"><p id="only">${paragraphText(1)}</p></body>`;

async function until(label, predicate, budget = 8000) {
  const end = Date.now() + budget;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-translate-"));
  app.on("before-quit", (event) => event.preventDefault());
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    // The same-language page is built after app.ready: app.getLocale() is only settled then.
    const sameLanguagePage = `<!doctype html><html lang="${app.getLocale()}"><title>Same language</title><body style="margin:0;font:16px sans-serif"><p id="only">${paragraphText(0)}</p></body></html>`;
    response.end(request.url === "/same-language" ? sameLanguagePage : request.url === "/second" ? secondPage : page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const originalPopup = Menu.prototype.popup;
  let popup;
  try {
    // The stub seam: no agent process, no model, no key; the first batch fails once.
    process.env.PI_BROWSER_VERIFY_TRANSLATE_STUB = "1";
    process.env.PI_BROWSER_VERIFY_TRANSLATE_FAIL_ONCE = "1";
    process.env.PI_BROWSER_VERIFY_TRANSLATE_DELAY = "400";
    app.setPath("userData", profile);
    const workspaceDir = join(profile, "workspace");
    await mkdir(workspaceDir);
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true }));
    Menu.prototype.popup = function () { popup = this; };
    // The UI language is pinned, so menu and dialog labels can be looked up by name on any machine.
    app.getLocale = () => "zh-CN";
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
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
      const rect = await contents.executeJavaScript(`(() => { const node = document.getElementById("${id}"); node.scrollIntoView({ block: "center" }); const r = node.getBoundingClientRect(); return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) }; })()`);
      return rightClick(contents, rect.x, rect.y);
    };
    const menuItem = (menu, predicate, label) => {
      const item = menu.items.find(predicate);
      assert(item, `menu has "${label}"`);
      return item;
    };
    const translateItem = (menu) => menuItem(menu, (entry) => entry.label.startsWith("翻译为"), "翻译为…");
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
      return bubble.executeJavaScript("document.body.innerText");
    };

    // Not an http(s) page: no entry, even though the data page is a real document.
    const dataTab = await openTab("data:text/html,<html><body><p>hello world</p></body></html>");
    const dataMenu = await rightClick(dataTab.contents, 60, 20);
    assert(!dataMenu.items.some((entry) => entry.label.startsWith("翻译为")), "no translate item on a data page");

    // The page itself.
    const tab = await openTab(`${base}/page`);
    assert.equal(await blocks(tab.contents), 0, "nothing is translated yet");
    clickItem(await rightClickElement(tab.contents, "p0"), (entry) => entry.label.startsWith("翻译为"), "翻译为…");

    // The stubbed first batch fails: the state becomes failed, the menu offers the retry.
    await until("the failed state shows in the menu", async () => {
      const menu = await rightClickElement(tab.contents, "p1");
      return menu.items.some((entry) => entry.label === "翻译失败，重试");
    }, 4000);
    await until("the bubble reports the failure", async () => /翻译失败：stub|Translation failed/.test(await bubbleText()));
    await until("nothing was inserted by the failed run", async () => (await blocks(tab.contents)) === 0);

    clickItem(await rightClickElement(tab.contents, "p1"), (entry) => entry.label === "翻译失败，重试", "翻译失败，重试");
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
    await until("the bubble reports the finished translation", async () => /翻译完成|Translation finished/.test(await bubbleText()));

    // Restore: the blocks are removed and the bubble goes empty.
    clickItem(await rightClickElement(tab.contents, "p2"), (entry) => entry.label === "显示原文", "显示原文");
    await until("restore removes every block", async () => (await blocks(tab.contents)) === 0);
    await until("the bubble shows nothing after the restore", async () => (await bubbleText()) === "");

    // A cancelled run keeps what landed and stops there.
    clickItem(await rightClickElement(tab.contents, "p0"), (entry) => entry.label.startsWith("翻译为"), "翻译为…");
    await until("the first batch landed", async () => (await blocks(tab.contents)) >= 1, 4000);
    clickItem(await rightClickElement(tab.contents, "p1"), (entry) => entry.label.startsWith("取消翻译"), "取消翻译…");
    await until("the cancelled run settles", async () => /翻译完成|Translation finished/.test(await bubbleText()), 4000);
    const partial = await blocks(tab.contents);
    assert.ok(partial >= 1 && partial < 26, `a cancelled run keeps a partial translation (${partial} of 26)`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(await blocks(tab.contents), partial, "no further batch lands after the cancel");
    clickItem(await rightClickElement(tab.contents, "p2"), (entry) => entry.label === "显示原文", "显示原文");
    await until("restore clears the partial translation", async () => (await blocks(tab.contents)) === 0);

    // A right-click on an inline link offers no page translation.
    const linkMenu = await rightClickElement(tab.contents, "inline");
    assert(!linkMenu.items.some((entry) => entry.label.startsWith("翻译为")), "no translate item in a link context");

    // A page already in the target language offers the entry greyed out, not removed.
    const sameTab = await openTab(`${base}/same-language`);
    const greyed = menuItem(await rightClickElement(sameTab.contents, "only"), (entry) => entry.label === `页面已是${targetLanguage()}`, `页面已是${targetLanguage()}`);
    assert.equal(greyed.enabled, false, "the already-in-this-language entry is disabled");

    // A main-frame navigation resets the tab: the new document starts idle again.
    await js((id) => window.piBrowser.tabs.activate(id), tab.summary.id);
    clickItem(await rightClickElement(tab.contents, "p0"), (entry) => entry.label.startsWith("翻译为"), "翻译为…");
    await until("every paragraph is translated again", async () => (await blocks(tab.contents)) === 26, 15_000);
    await tab.contents.executeJavaScript("location.href = '/second'");
    await until("the second page loads", () => webContents.getAllWebContents().some((candidate) => candidate.getURL() === `${base}/second` && !candidate.isLoadingMainFrame()));
    await until("the navigation reset the tab state", async () => {
      const menu = await rightClickElement(tab.contents, "only");
      return menu.items.some((entry) => entry.label.startsWith("翻译为"));
    });
    assert.equal(await blocks(tab.contents), 0, "the new document holds no translation");

    console.log("translate verification passed");
  } finally {
    Menu.prototype.popup = originalPopup;
    server.close();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await removeProfile(profile);
  }
}

app.whenReady().then(() => main().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); }));
