// Verifies local-file links and the image preview through the real agent path: renderer markdown ->
// IPC -> main process -> a file inside the workspace root, with a local fake OpenAI-compatible model
// answering with markdown links to fixture files. Disposable profile; no real provider is contacted.
// Covers: file links only in local-mode replies (a chat-mode reply keeps plain labels), the click
// preview (image bytes, fit, zoom, keyboard, focus hand-back, reveal), the notes for a path outside
// the roots, a non-image and a missing file, and the 280 / 360 / 560px panel widths.
//
// Run: pnpm build && pnpm --filter @pibrowser/desktop verify:local-file-preview
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdirSync, mkdtempSync, realpathSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { deflateSync } = require("node:zlib");
const { app, BrowserWindow, nativeTheme, shell } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const { COMPOSER, composerInstall } = require("./composer.cjs");

async function until(label, predicate, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await delay(30);
  }
  assert.fail(`timed out: ${label}`);
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/** CRC-32 of a buffer, as PNG chunks carry it. */
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A solid-colour PNG of the given size, built here so the fixture needs no image library. */
function png(width, height, [red, green, blue]) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    for (let x = 0; x < width; x += 1) {
      raw[row + 1 + x * 3] = red;
      raw[row + 2 + x * 3] = green;
      raw[row + 3 + x * 3] = blue;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A PNG header that announces a picture far larger than the panel may decode; the bytes stay small. */
function hugePngHeader(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), length, Buffer.from("IHDR", "latin1"), header]);
}

/** Records every chat request and answers with the same markdown reply. */
function startModelServer(reply) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}"));
      const chunks = [
        { id: "chatcmpl-e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null }] },
        { id: "chatcmpl-e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    server,
    requests,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
  })));
}

// The fixtures live in the profile: the workspace root holds the files the preview may read, and a
// sibling of that root is the path the preview has to refuse.
const profile = mkdtempSync(join(tmpdir(), "pibrowser-local-file-preview-"));
const shots = join(tmpdir(), "pibrowser-local-file-preview-shots");
mkdirSync(shots, { recursive: true });
const workspace = join(profile, "workspace");
mkdirSync(workspace, { recursive: true });
const IMAGE_NAME = "校园全景 preview.png";
const imageFile = join(workspace, IMAGE_NAME);
const textFile = join(workspace, "notes.txt");
const outsideFile = join(profile, "outside.png");
const missingFile = join(workspace, "missing.png");
const folderPath = join(workspace, "folder");
const hugeFile = join(workspace, "huge.png");
const pixelFile = join(workspace, "pixels.png");
writeFileSync(imageFile, png(600, 400, [20, 87, 173]));
writeFileSync(outsideFile, png(64, 64, [200, 30, 30]));
writeFileSync(textFile, "just text, not an image\n");
mkdirSync(folderPath, { recursive: true });
// A real PNG header followed by padding, one byte over the cap: only the size can refuse it.
writeFileSync(hugeFile, Buffer.concat([png(64, 64, [10, 20, 30]), Buffer.alloc(17 * 1024 * 1024)]));
// Small bytes that announce 20000 x 20000 pixels: the decoded bitmap is what the panel must refuse.
writeFileSync(pixelFile, Buffer.concat([hugePngHeader(20_000, 20_000), Buffer.from(" and the rest")]));
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir: workspace, chromeImportPromptDismissed: true }));
const REPLY = [
  `已生成图片：[${IMAGE_NAME}](<${imageFile}>)`,
  "",
  `保存位置：${imageFile}`,
  "",
  `- [目录外](<${outsideFile}>)`,
  `- [文本文件](<${textFile}>)`,
  `- [已删除](<${missingFile}>)`,
  `- [目录](<${folderPath}>)`,
  `- [超大](<${hugeFile}>)`,
  `- [像素过多](<${pixelFile}>)`,
  "- [官网](https://example.com/docs)",
  "",
  "| 文件 | 说明 |",
  "|---|---|",
  `| [表内](<${imageFile}>) | 表格里的文件链接 |`,
].join("\n");

app.setPath("userData", profile);
app.getLocale = () => "zh-CN";
app.on("before-quit", (event) => event.preventDefault());
// Pin the debug port during synchronous evaluation: Chromium ignores --remote-debugging-port once
// "ready" has fired, so the in-process import below must never race browser startup for it.
const debugPort = 20000 + Math.floor(Math.random() * 20000);
process.env.PI_BROWSER_DEBUG_PORT = String(debugPort);
app.commandLine.appendSwitch("remote-debugging-port", String(debugPort));
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
require("../out/main/index.js");

async function main() {
  const sourceTheme = nativeTheme.themeSource;
  const model = await startModelServer(REPLY);
  // Revealing a file opens a file manager window; the call itself is what this verifies.
  const revealed = [];
  const showItemInFolder = shell.showItemInFolder;
  shell.showItemInFolder = (path) => { revealed.push(path); };
  try {
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1280, 800);
    window.show();
    window.focus();
    app.focus({ steal: true });
    window.webContents.on("console-message", (_event, _level, message) => { if (message.includes("Error")) console.log(`[renderer] ${message}`); });
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`).catch((error) => {
      console.error(`[js] ${error.message} in: ${String(fn).slice(0, 160)}`);
      throw error;
    });
    await js(composerInstall);
    const capture = async (name) => {
      if (process.platform === "win32") return;
      // A capture taken in the same frame as a DOM change can still show the previous paint.
      await delay(250);
      writeFileSync(join(shots, name), (await window.capturePage()).toPNG());
    };

    await until("model view ready", () => js(() => Boolean(document.querySelector("#agent-model-switcher"))));
    await js((settings) => window.piBrowser.settings.save(settings), {
      selectedModel: { providerId: "custom-e2e", modelId: "e2e-text" },
      customProviders: [{
        id: "custom-e2e",
        name: "本地验证端点",
        baseUrl: model.baseUrl,
        api: "openai-completions",
        models: [{ id: "e2e-text", name: "E2E Text", input: ["text"] }],
      }],
    });
    await until("the model switcher reflects the saved selection", () => js(() => document.querySelector("#agent-model-switcher")?.dataset.value === "custom-e2e\ne2e-text"));

    await js(() => window.piBrowser.tabs.create());
    await until("new-tab composer ready", () => js((field) => Boolean(document.querySelector(`.agent-panel.new-tab.empty ${field}`)), COMPOSER));
    await until("the agent process answers the catalog", () => js(async () => (await window.piBrowser.settings.modelCatalog()).providers.length > 0), 30_000);

    const modeNow = () => js(() => document.querySelector(".mode-pills")?.dataset.mode);
    const chooseMode = async (value) => {
      if (await modeNow() === value) return;
      // The pills are [本地, 对话] in that order; clicking one is the user's own switch.
      await js((index) => document.querySelectorAll(".mode-pills .bar-pill")[index].click(), value === "local" ? 0 : 1);
      await until(`${value} mode`, async () => (await modeNow()) === value);
    };
    const type = async (text) => {
      await js((field) => document.querySelector(field).focus(), COMPOSER);
      await delay(60);
      window.webContents.insertText(text);
      await delay(60);
    };
    const pressEnter = () => js((field) => document.querySelector(field).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })), COMPOSER);
    const replied = (count) => js((expected) => {
      const rows = [...document.querySelectorAll(".entry.agent")];
      const row = rows.at(-1);
      return rows.length === expected && Boolean(row?.querySelector(".md")) && row.textContent.includes("已生成图片") && !document.querySelector("button.stop");
    }, count);
    const openLink = (label) => js((wanted) => {
      const button = [...document.querySelectorAll(".entry.agent button.md-file-link")].find((candidate) => candidate.textContent === wanted);
      if (!button) throw new Error(`no file link labelled ${wanted}`);
      button.focus();
      button.click();
    }, label);
    // Keys reach the focused element, as the browser delivers them: a preview opened on top of the
    // expanded-table dialog takes them in the capture phase, before the layer below sees them.
    const pressKey = (key) => js((wanted) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: wanted, bubbles: true, cancelable: true })), key);
    const pressEscape = async () => {
      await pressKey("Escape");
      await until("the preview closes", () => js(() => !document.querySelector(".local-preview")));
    };
    const imageReady = () => js(() => {
      const image = document.querySelector(".local-preview img.local-preview-image");
      return Boolean(image && image.naturalWidth > 0);
    });
    const noteReady = () => js(() => {
      const note = document.querySelector(".local-preview .local-preview-note");
      return Boolean(note) && !note.textContent.includes("正在读取");
    });
    const dialogState = () => js(() => {
      const dialog = document.querySelector(".local-preview");
      if (!dialog) return null;
      const image = dialog.querySelector("img.local-preview-image");
      const scroller = dialog.querySelector(".local-preview-scroll");
      const body = dialog.querySelector(".local-preview-body");
      const head = dialog.querySelector(".md-table-dialog-head");
      const zoom = dialog.querySelector(".local-preview-zoom");
      const title = dialog.querySelector(".md-table-dialog-title");
      const note = dialog.querySelector(".local-preview-note");
      const revealLabel = dialog.querySelector(".local-preview-reveal-label");
      const active = document.activeElement;
      return {
        role: dialog.getAttribute("role"),
        modal: dialog.getAttribute("aria-modal"),
        label: dialog.getAttribute("aria-label"),
        title: title?.textContent ?? null,
        titleAttr: title?.getAttribute("title") ?? null,
        image: image ? {
          natural: [image.naturalWidth, image.naturalHeight],
          width: Math.round(image.getBoundingClientRect().width),
          height: Math.round(image.getBoundingClientRect().height),
          src: image.getAttribute("src").slice(0, 22),
        } : null,
        scroller: scroller ? { client: [scroller.clientWidth, scroller.clientHeight] } : null,
        body: body ? { client: body.clientWidth, scroll: body.scrollWidth, rect: body.getBoundingClientRect().toJSON() } : null,
        head: head ? { client: head.clientWidth, scroll: head.scrollWidth } : null,
        zoom: zoom ? [...zoom.querySelectorAll("button")].map((button) => ({ label: button.getAttribute("aria-label"), text: button.textContent, disabled: button.disabled, ariaDisabled: button.getAttribute("aria-disabled") })) : null,
        note: note?.textContent ?? null,
        noteRole: note?.getAttribute("role") ?? null,
        focus: active?.getAttribute("aria-label") ?? active?.className ?? null,
        inside: dialog.contains(active),
        reveal: dialog.querySelector(".local-preview-reveal")?.getAttribute("aria-label") ?? null,
        revealLabel: revealLabel ? getComputedStyle(revealLabel).display : null,
        panel: document.querySelector(".agent-panel").getBoundingClientRect().toJSON(),
      };
    });

    // A local-mode turn: the reply's local-file links become preview buttons.
    await chooseMode("local");
    await type("生成预览图");
    await pressEnter();
    await until("the local reply is shown", () => replied(1), 30_000);
    const links = await js(() => {
      const row = [...document.querySelectorAll(".entry.agent")].at(-1);
      return {
        buttons: [...row.querySelectorAll("button.md-file-link")].map((button) => ({
          tag: button.tagName,
          path: button.dataset.localFilePath,
          title: button.title,
          label: button.textContent,
          aria: button.getAttribute("aria-label"),
          target: button.getAttribute("target"),
          href: button.getAttribute("href"),
          decoration: getComputedStyle(button).textDecorationLine,
        })),
        anchors: [...row.querySelectorAll("a")].map((anchor) => ({ href: anchor.getAttribute("href"), cls: anchor.className, target: anchor.getAttribute("target") })),
        prose: [...row.querySelectorAll("p")].filter((paragraph) => paragraph.textContent.includes("保存位置")).map((paragraph) => ({ text: paragraph.textContent, buttons: paragraph.querySelectorAll("button").length })),
      };
    });
    const expectedLinks = {
      [IMAGE_NAME]: imageFile,
      "目录外": outsideFile,
      "文本文件": textFile,
      "已删除": missingFile,
      "目录": folderPath,
      "超大": hugeFile,
      "像素过多": pixelFile,
      "表内": imageFile,
    };
    assert.equal(links.buttons.length, Object.keys(expectedLinks).length, "every local-file link in the reply is a preview button");
    assert.deepEqual(Object.fromEntries(links.buttons.map((button) => [button.label, button.path])), expectedLinks);
    for (const button of links.buttons) {
      assert.equal(button.tag, "BUTTON");
      assert.equal(button.target, null, "a local-file link never opens a tab");
      assert.equal(button.href, null);
      assert.equal(button.title, button.path, "the path stays in the tooltip");
      assert.equal(button.aria, `${button.label} · 预览本地文件`);
      assert.equal(button.decoration, "underline");
    }
    assert.deepEqual(links.anchors, [{ href: "https://example.com/docs", cls: "md-link", target: null }], "a web link keeps its own shape");
    assert.deepEqual(links.prose, [{ text: `保存位置：${imageFile}`, buttons: 0 }], "a bare path in prose stays text");

    // The preview itself: the bytes arrive as a data URL, fitted into the dialog.
    await openLink(IMAGE_NAME);
    await until("the preview shows the image", imageReady);
    const preview = await dialogState();
    assert.equal(preview.role, "dialog");
    assert.equal(preview.modal, "true");
    assert.equal(preview.label, "预览本地文件");
    assert.equal(preview.title, IMAGE_NAME, "the header names the file");
    assert.equal(preview.titleAttr, realpathSync(imageFile), "the tooltip carries the canonical path");
    assert.deepEqual(preview.image.natural, [600, 400]);
    assert.equal(preview.image.src, "data:image/png;base64,", "the renderer gets a data URL, never file://");
    assert.equal(preview.focus, "关闭", "the dialog takes focus");
    assert.equal(preview.inside, true);
    assert.equal(preview.reveal, process.platform === "darwin" ? "在 Finder 中显示" : "在文件夹中显示");
    assert.ok(preview.image.width <= preview.scroller.client[0] && preview.image.height <= preview.scroller.client[1], "the whole image fits the dialog");
    assert.equal(preview.zoom[0].label, "缩小");
    assert.equal(preview.zoom[2].label, "放大");
    assert.equal(preview.zoom[1].label, "恢复原比例 100%", "the reset announces the zoom it would restore");
    assert.deepEqual(preview.zoom.map((button) => button.disabled), [false, false, false], "no zoom control leaves the keyboard at the fitted size");
    assert.equal(preview.zoom[1].ariaDisabled, "true", "the reset reads as disabled at the fitted size");
    assert.equal(preview.zoom[1].text, "100%");
    await capture("01-preview-image.png");

    // Zoom: one step up, back to the fitted size, then down to the smallest step.
    const imageWidth = () => js(() => Math.round(document.querySelector(".local-preview img.local-preview-image").getBoundingClientRect().width));
    const zoomClick = async (label) => {
      // The reset announces the zoom it would restore, so its name starts with the label.
      await js((wanted) => document.querySelector(`.local-preview-zoom button[aria-label^='${wanted}']`).click(), label);
      await delay(120); // the scroller's own resize (a scrollbar) lands on the next frame
    };
    const scrollerWidth = () => js(() => document.querySelector(".local-preview-scroll").clientWidth);
    const fitted = await imageWidth();
    const fittedBox = await scrollerWidth();
    await zoomClick("放大");
    const zoomed = await imageWidth();
    // A classic scrollbar (Windows) narrows the box the image fits into, so the step is exactly 150%
    // of the previous width only when that box itself did not change.
    assert.ok(zoomed > fitted, `one step up enlarges the image (${fitted} -> ${zoomed})`);
    if ((await scrollerWidth()) === fittedBox) assert.ok(Math.abs(zoomed - fitted * 1.5) <= 2, `one step up is 150% of the fitted size (${fitted} -> ${zoomed})`);
    await zoomClick("恢复原比例");
    assert.equal(await imageWidth(), fitted, "reset returns to the fitted size");
    await zoomClick("缩小");
    await zoomClick("缩小");
    assert.ok(await imageWidth() < fitted, "zooming out shrinks the image");
    assert.equal(await js(() => document.querySelector(".local-preview-zoom button[aria-label='缩小']").disabled), true, "the smallest step disables zoom out");
    await zoomClick("恢复原比例");

    // Keyboard: Tab stays inside the dialog, Escape closes it and hands focus back to the link.
    for (let step = 0; step < 6; step += 1) {
      await pressKey("Tab");
      assert.equal(await js(() => document.querySelector(".local-preview").contains(document.activeElement)), true, "Tab cycles inside the dialog");
    }
    await pressEscape();
    assert.equal(await js(() => document.activeElement?.matches("button.md-file-link")), true, "closing hands focus back to the link");

    // A click on the backdrop closes it too.
    await openLink(IMAGE_NAME);
    await until("the preview reopens", imageReady);
    await js(() => document.querySelector(".local-preview").click());
    await until("a backdrop click closes the preview", () => js(() => !document.querySelector(".local-preview")));

    // The read has a 30 s deadline: a preview that already answered has to outlive it.
    await openLink(IMAGE_NAME);
    await until("the preview shows the image once more", imageReady);
    await delay(31_000);
    const later = await dialogState();
    assert.ok(later.image && later.image.natural[0] > 0, "a preview that already answered outlives the read deadline");
    assert.equal(later.note, null, "the read deadline never replaces an answered preview");
    assert.equal(later.zoom?.length, 3, "the zoom row stays with the image");
    await pressEscape();

    // A file link inside the expanded table opens the preview on top of that dialog; one Escape closes
    // the preview only, and focus goes back to the link inside the table dialog.
    await js(() => document.querySelector(".entry.agent .md-table-action[aria-label='展开表格']").click());
    await until("the table dialog opens", () => js(() => Boolean(document.querySelector(".md-table-dialog"))));
    await js(() => {
      const button = [...document.querySelectorAll(".md-table-dialog button.md-file-link")].find((candidate) => candidate.textContent === "表内");
      if (!button) throw new Error("no file link inside the table dialog");
      button.focus();
      button.click();
    });
    await until("the preview opens on top of the table dialog", () => js(() => Boolean(document.querySelector(".local-preview img.local-preview-image")) && Boolean(document.querySelector(".md-table-dialog"))));
    await capture("02-preview-over-table.png");
    await pressKey("Escape");
    await until("only the preview closes", () => js(() => !document.querySelector(".local-preview") && Boolean(document.querySelector(".md-table-dialog"))));
    assert.equal(await js(() => document.activeElement?.textContent), "表内", "focus returns to the link inside the table dialog");
    await pressKey("Escape");
    await until("the table dialog closes", () => js(() => !document.querySelector(".md-table-dialog")));

    // Revealing the file goes through the same roots: allowed inside, refused outside.
    await openLink(IMAGE_NAME);
    await until("the preview shows the image again", imageReady);
    await js(() => document.querySelector(".local-preview .local-preview-reveal").click());
    await until("the file is revealed", async () => revealed.length === 1);
    assert.equal(revealed[0], realpathSync(imageFile));
    await pressEscape();

    // Files without a preview say why, and a reveal outside the roots reports its own failure.
    const failure = async (label, expected, shot) => {
      await openLink(label);
      await until(`the note for ${label}`, noteReady);
      const state = await dialogState();
      assert.equal(state.note, expected);
      assert.equal(state.noteRole, "status");
      assert.equal(state.image, null, "no image element without a preview");
      assert.equal(state.zoom, null, "no zoom row without an image");
      await capture(shot);
      return state;
    };
    const outside = await failure("目录外", "这个文件不在交付目录或项目目录内，无法预览。", "02-note-outside.png");
    assert.equal(outside.title, "outside.png");
    await js(() => document.querySelector(".local-preview .local-preview-reveal").click());
    await until("the reveal failure note", () => js(() => Boolean(document.querySelector(".local-preview .local-preview-reveal-error"))));
    assert.equal(await js(() => document.querySelector(".local-preview-reveal-error").textContent), process.platform === "darwin" ? "无法在 Finder 中显示这个文件，请检查文件是否仍存在。" : "无法在文件夹中显示这个文件，请检查文件是否仍存在。");
    assert.deepEqual(revealed, [realpathSync(imageFile)], "nothing outside the roots is revealed");
    await pressEscape();
    await failure("文本文件", "当前文件不支持预览（仅支持图片）。", "03-note-not-image.png");
    await pressEscape();
    await failure("已删除", "文件已不存在，可能已被移动或删除。", "04-note-missing.png");
    await pressEscape();
    await failure("目录", "这不是一个文件，无法预览。", "05-note-not-file.png");
    await pressEscape();
    await failure("超大", "图片超过 16 MB，无法预览。", "06-note-too-large.png");
    await pressEscape();
    await failure("像素过多", "图片像素过多（超过 3200 万像素），无法预览。", "06b-note-too-many-pixels.png");
    await pressEscape();

    // A chat-mode turn keeps the same markdown as plain labels; the local turn above keeps its links.
    await chooseMode("chat");
    await type("对话里也贴一次");
    await pressEnter();
    await until("the chat reply is shown", () => replied(2), 30_000);
    const chatLinks = await js((paths) => {
      const row = [...document.querySelectorAll(".entry.agent")].at(-1);
      return {
        buttons: row.querySelectorAll("button.md-file-link").length,
        // A path on this machine must not reach the DOM of a reply that cannot open it: not as a link,
        // not as a tooltip, a data attribute or an accessible name.
        leaked: [...row.querySelectorAll("[title], [aria-label], [data-local-file-path]")].filter((node) =>
          [node.getAttribute("title"), node.getAttribute("aria-label"), node.getAttribute("data-local-file-path")]
            .some((value) => value && paths.some((path) => value.includes(path)))).length,
        text: row.querySelector(".md").textContent,
        anchors: row.querySelectorAll("a").length,
        localButtons: document.querySelectorAll(".entry.agent")[0].querySelectorAll("button.md-file-link").length,
      };
    }, [imageFile, outsideFile, textFile, missingFile, folderPath, hugeFile, pixelFile]);
    assert.equal(chatLinks.buttons, 0, "a chat-mode reply keeps local paths as plain labels");
    assert.equal(chatLinks.leaked, 0, "a chat-mode reply carries no path in the DOM at all");
    for (const label of Object.keys(expectedLinks)) assert.ok(chatLinks.text.includes(label), `the label ${label} stays visible as text`);
    assert.equal(chatLinks.anchors, 1);
    assert.equal(chatLinks.localButtons, 8, "the earlier local turn keeps its file links");
    assert.equal(model.requests.some((body) => JSON.stringify(body).includes("base64,")), false, "the preview never enters the model context");
    await capture("07-chat-reply.png");

    // The sidebar widths: the dialog stays inside the panel, nothing overflows, the image fits.
    await js(() => window.piBrowser.tabs.navigate("data:text/html,<title>page</title><h1>page</h1>"));
    await until("the side panel composer replaces the full-page one", () => js((field) => Boolean(document.querySelector(`.agent-panel:not(.new-tab) ${field}`)), COMPOSER));
    for (const width of [280, 360, 560]) {
      await js((value) => window.piBrowser.shell.setPanelWidth(value), width);
      await until(`the panel is ${width}px wide`, () => js((value) => Math.abs(document.querySelector(".agent-panel").getBoundingClientRect().width - value) <= 1, width));
      await openLink(IMAGE_NAME);
      await until(`the preview shows the image at ${width}px`, imageReady);
      await delay(150);
      const state = await dialogState();
      assert.ok(state.body.rect.left >= state.panel.left - 0.5 && state.body.rect.right <= state.panel.right + 0.5, `the dialog stays inside the ${width}px panel`);
      assert.ok(state.body.scroll <= state.body.client + 1 && state.head.scroll <= state.head.client + 1, `no horizontal overflow at ${width}px`);
      assert.ok(state.image.width <= state.scroller.client[0] + 1, `the image fits the ${width}px dialog`);
      assert.equal(state.revealLabel === "none", width < 360, `the reveal action ${width < 360 ? "falls back to its icon" : "keeps its label"} at ${width}px`);
      await capture(`08-preview-${width}px.png`);
      await pressEscape();
    }

    // The same dialog in the light theme.
    nativeTheme.themeSource = "light";
    await until("light theme applies", () => js(() => matchMedia("(prefers-color-scheme: light)").matches));
    await openLink(IMAGE_NAME);
    await until("the preview shows the image in the light theme", imageReady);
    await delay(150);
    const light = await dialogState();
    assert.ok(light.image.width <= light.scroller.client[0] + 1, "the image fits the light-theme dialog too");
    await capture("09-preview-light-560px.png");
    await pressEscape();

    // The preview belongs to the conversation on screen: a new conversation closes it, and focus goes
    // to the composer instead of falling back to the document body.
    await openLink(IMAGE_NAME);
    await until("the preview opens before the switch", imageReady);
    await js(() => document.querySelector(".agent-panel .nav[aria-label='新对话']").click());
    await until("the new conversation closes the preview", () => js(() => !document.querySelector(".local-preview") && document.querySelectorAll(".entry.agent").length === 0));
    // The composer is asked for in an effect on the next frame, so wait for it rather than racing it.
    await until("the composer takes focus after the switch", () => js(() => document.activeElement?.getAttribute("role") === "textbox"));
    console.log("PASS: local-file links open an in-panel image preview (data URL, fit, zoom, keyboard, reveal) in local-mode replies only, with a note for every file without a preview and no overflow at 280 / 360 / 560px");
  } finally {
    nativeTheme.themeSource = sourceTheme;
    shell.showItemInFolder = showItemInFolder;
    model.server.closeAllConnections();
    model.server.close();
  }
}

// The run waits out a 30 s read deadline on purpose, so the watchdog leaves room for a slow machine.
const watchdog = setTimeout(() => { console.error("local file preview verification timed out"); app.exit(1); }, 300_000);
main().then(async () => {
  clearTimeout(watchdog);
  try { await removeProfile(profile); }
  catch (error) { console.error("Could not remove verification profile:", error); }
  app.exit(0);
}).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
