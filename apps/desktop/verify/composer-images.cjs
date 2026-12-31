// Verify pasted images in the built shell through the real agent path: renderer paste -> IPC ->
// main process -> agent utility process -> pi -> a local fake OpenAI-compatible model. Disposable
// profile; no real provider is contacted. Covers: pasted images as inline mention chips (thumbnail
// + file name, Remove control, hover preview, focusable removal), image-only send, the request the
// model receives, the user bubble, the history replay, the text-only-model guard and the narrow sidebar.
//
// Unlike shell-ui.cjs this harness runs the real agent process, so the shell's DevTools endpoint must
// come up: the built shell is required synchronously at start-up, exactly like a normal launch, which
// lets its `remote-debugging-port` switch land before the app is ready.
//
// Run: pnpm build && pnpm --filter @pibrowser/desktop verify:images
const assert = require("node:assert/strict");
const http = require("node:http");
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { mkdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, nativeTheme, screen, systemPreferences, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const { COMPOSER, composerInstall, composerSet, composerText } = require("./composer.cjs");

async function until(label, predicate, timeout = 15_000, diagnose = null) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  const detail = diagnose ? await diagnose() : "";
  assert.fail(`timed out: ${label}${detail ? ` — ${detail}` : ""}`);
}

/** Records every chat request and answers a fixed streamed reply. */
function startModelServer() {
  const requests = [];
  let heldReply;
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url?.startsWith("/element-fixture")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end('<!doctype html><title>Local element fixture</title><section><h2>General</h2><button onclick="window.fired++">Save</button></section><section><h2>Notifications</h2><button data-testid="save-notifications" onclick="window.fired++"><span>Save</span></button></section><script>window.fired = 0</script>');
      return;
    }
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push({ path: req.url, body: JSON.parse(raw || "{}") });
      const chunks = [
        { id: "chatcmpl-e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "收到图片" }, finish_reason: null }] },
        { id: "chatcmpl-e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      const reply = () => res.end(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`);
      const lastUser = requests.at(-1).body.messages?.filter((message) => message.role === "user").at(-1);
      if (lastUser && JSON.stringify(lastUser.content).includes("Hold this turn for the element queue")) heldReply = reply;
      else reply();
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    releaseReply: () => { heldReply?.(); heldReply = undefined; } })));
}

// The profile and the settings the shell reads at start-up must exist before it is required.
const profile = mkdtempSync(join(tmpdir(), "pibrowser-composer-images-"));
const shots = join(tmpdir(), "pibrowser-composer-images-shots");
mkdirSync(shots, { recursive: true });
mkdirSync(join(profile, "workspace"));
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir: join(profile, "workspace") }));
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
  const model = await startModelServer();
  try {
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1280, 800);
    window.show(); window.focus(); app.focus({ steal: true });
    window.webContents.on("console-message", (_event, _level, message) => { if (message.includes("Error")) console.log(`[renderer] ${message}`); });
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`).catch((error) => {
      console.error(`[js] ${error.message} in: ${String(fn).slice(0, 160)}`);
      throw error;
    });
    await js(composerInstall);
    const capture = async (name) => {
      if (process.platform === "win32") return undefined;
      // A capture taken in the same frame as a DOM change can still show the previous paint.
      await new Promise((resolve) => setTimeout(resolve, 250));
      const file = join(shots, name);
      writeFileSync(file, (await window.capturePage()).toPNG());
      return file;
    };
    const settingsFile = join(profile, "settings.json");

    // The model endpoint is only known once the fake server listens, so it is configured after the
    // shell started; the next prompt uses whatever is selected then (ADR 0015).
    await until("model view ready", () => js(() => Boolean(document.querySelector("#agent-model-switcher"))));
    await js((settings) => window.piBrowser.settings.save(settings), {
      selectedModel: { providerId: "custom-e2e", modelId: "e2e-vision" },
      customProviders: [{
        id: "custom-e2e",
        name: "本地验证端点",
        baseUrl: model.baseUrl,
        api: "openai-completions",
        // The vision model gets its image support from the custom model default.
        models: [{ id: "e2e-text", name: "E2E Text", input: ["text"] }, { id: "e2e-vision", name: "E2E Vision" }],
      }],
    });
    await until("the model switcher reflects the saved selection", () => js(() => document.querySelector("#agent-model-switcher")?.dataset.value === "custom-e2e\ne2e-vision"));

    const field = COMPOSER;
    const send = "button.send[aria-label='发送']";
    const chips = () => js(() => document.querySelectorAll(".agent-input .composer-chip").length);
    const text = () => js(composerText, field);
    // Sent images echo as chips whose thumbnail is the picture itself; its natural size proves the bytes.
    const bubbleImages = () => js(() => [...document.querySelectorAll(".entry.user .composer-chip-thumb")].map((img) => [img.naturalWidth, img.naturalHeight]));
    const bubbleChips = () => js(() => [...document.querySelectorAll(".entry.user .composer-chip")].map((chip) => chip.querySelector(".composer-chip-label")?.textContent));
    /** Types at the caret the way an input method commits text: through the platform, so the editor's
     * own insertion path runs and chips stay where they are. */
    const type = async (text) => {
      await js((field) => document.querySelector(field).focus(), field);
      await new Promise((resolve) => setTimeout(resolve, 60));
      window.webContents.insertText(text);
      await new Promise((resolve) => setTimeout(resolve, 60));
    };
    /** Sends the draft with the Enter key, the way the user does. */
    const pressEnter = () => js((field) => document.querySelector(field).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })), field);
    /** Dispatches a real `paste` event whose DataTransfer carries `count` solid-blue PNGs. */
    const paste = (count) => js((field, count) => new Promise((resolve, reject) => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 200;
      const context = canvas.getContext("2d");
      context.fillStyle = "#2563eb";
      context.fillRect(0, 0, 320, 200);
      canvas.toBlob((blob) => {
        const data = new DataTransfer();
        for (let i = 0; i < count; i += 1) data.items.add(new File([blob], "image.png", { type: "image/png" }));
        const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
        document.querySelector(field).dispatchEvent(event);
        resolve(event.defaultPrevented);
      }, "image/png", reject);
    }), field, count);
    /** Hovers the first chip: a bubbling mouseover whose relatedTarget is outside the chip (`enter`),
     * or a mouseout whose relatedTarget is null, i.e. the pointer left the window. */
    const hoverFirstChip = (enter, selector = ".composer-chip") => js((enter, selector) => {
      document.querySelector(selector).dispatchEvent(new MouseEvent(enter ? "mouseover" : "mouseout", { bubbles: true, relatedTarget: enter ? document.body : null }));
    }, enter, selector);
    const preview = (selector = ".composer-chip") => js((selector) => {
      const popup = document.querySelector(".composer-chip-preview");
      const chip = document.querySelector(selector);
      if (!popup || !chip) return null;
      const rect = popup.getBoundingClientRect();
      const image = popup.querySelector("img");
      return { size: [Math.round(rect.width), Math.round(rect.height)], natural: [image.naturalWidth, image.naturalHeight], above: rect.bottom <= chip.getBoundingClientRect().top };
    }, selector);
    const selectModel = async (modelId) => {
      await js(() => document.querySelector("#agent-model-switcher").click());
      await until(`switcher menu lists ${modelId}`, () => js((modelId) => [...document.querySelectorAll("#agent-model-switcher-menu [role='option']")].some((option) => option.dataset.value === `custom-e2e\n${modelId}`), modelId));
      await js((modelId) => [...document.querySelectorAll("#agent-model-switcher-menu [role='option']")].find((option) => option.dataset.value === `custom-e2e\n${modelId}`).click(), modelId);
      const modelName = { "e2e-vision": "E2E Vision", "e2e-text": "E2E Text" }[modelId];
      // The file is written first; the panel's model view follows through IPC, and the composer's
      // image guard reads that view, so wait for the switcher to show the new selection too.
      await until(`default model becomes ${modelId}`, async () =>
        JSON.parse(readFileSync(settingsFile, "utf8")).selectedModel.modelId === modelId &&
        await js((name) => document.querySelector("#agent-model-switcher")?.getAttribute("aria-label") === name, modelName));
    };
    const waitReplied = () => until("the reply is rendered and the task finished", () => js(() =>
      document.querySelector(".entry.agent:not(.error) .md")?.textContent.trim() === "收到图片" &&
      document.querySelector(".entry.result")?.textContent.includes("完成") &&
      !document.querySelector("button.stop")));
    if (process.env.PI_BROWSER_VERIFY_ELEMENTS === "1") {
      await verifyElementReferences({ js, window, model, waitReplied });
      return;
    }
    const startFreshConversation = async () => {
      await js(() => document.querySelector(".sidebar-toggle").click());
      await until("conversation actions open in the history column", () => js(() => Boolean(document.querySelector('.history-column button[aria-label="新对话"]'))));
      await js(() => document.querySelector('.history-column button[aria-label="新对话"]').click());
      await until("a fresh draft opens", () => js(() => document.querySelectorAll(".entry.user").length === 0 && !document.querySelector(".history-column")));
    };

    // A fresh blank tab guarantees the full-page panel is mounted and idle.
    await js(() => window.piBrowser.tabs.create());
    await until("new-tab composer ready", () => js((field) => Boolean(document.querySelector(`.agent-panel.new-tab.empty ${field}`)), field));
    await until("the agent process answers the catalog", () => js(async () => (await window.piBrowser.settings.modelCatalog()).providers.length > 0), 30_000);
    await selectModel("e2e-vision");
    // The platform pointer may rest anywhere over the window, and Chromium re-evaluates hover under
    // it after layout changes. The hover checks below use synthetic events, so the renderer's last
    // known pointer position is parked in the window's corner with one real move first.
    window.webContents.sendInputEvent({ type: "mouseMove", x: 12, y: 12 });

    // Real typing after the empty-editor reset must not inherit a placeholder line break, including
    // when the user then inserts an intentional Shift+Enter.
    await type("占位检查");
    assert.equal(await text(), "占位检查");
    await js((field) => document.querySelector(field).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true })), field);
    await type("第二行");
    assert.equal(await text(), "占位检查\n第二行");
    // Clearing replaces the selection with empty text through the editor's own insert path; the
    // blank new-tab header offers no 新对话 action to reset the draft.
    await js(async (field) => {
      const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
      const editor = document.querySelector(field);
      editor.focus();
      await settle();
      document.execCommand("selectAll");
      await settle();
      document.execCommand("insertText", false, "");
      await settle();
    }, field);
    await until("the keyboard check is cleared", async () => (await text()) === "");

    // Two pasted images become two inline mention chips in the text flow (B-003, Tabbit's form):
    // nothing but chips is in the draft, so Send enables without text and the placeholder gives way.
    assert.equal(await paste(2), true, "an image paste is consumed by the composer");
    await until("two chips", async () => (await chips()) === 2);
    assert.equal(await text(), "", "an image chip is not text: the draft text stays empty");
    assert.equal(await js(() => document.querySelector(".composer-chip-image .composer-chip-label").textContent), "image.png", "a chip shows the pasted file name next to its thumbnail");
    assert.equal(await js(() => document.querySelector(".composer-chip-image .composer-chip-label").getAttribute("aria-label")), "@image.png", "a chip's accessible name is `@name`");
    assert.equal(await js(() => document.querySelector(".composer-chip-image").getAttribute("role")), null, "the chip is not a leaf for assistive technology: its Remove button must stay reachable");
    assert.equal(await js(() => Boolean(document.querySelector(".composer-chip-image .composer-chip-thumb"))), true, "a chip shows the picture itself as the thumbnail");
    assert.equal(await js(() => Boolean(document.querySelector(".composer-placeholder"))), false, "chips alone hide the placeholder");
    assert.equal(await js((send) => document.querySelector(send).disabled, send), false, "images alone enable Send");
    // The chip matches the Tabbit mention-chip measurements (B-003 evidence): a transparent pill
    // (not a card), 24px tall, with an 18×18 thumbnail.
    const chipStyle = await js(() => {
      const chip = document.querySelector(".agent-input .composer-chip-image");
      const cs = getComputedStyle(chip);
      const thumb = chip.querySelector(".composer-chip-thumb");
      return { bg: cs.backgroundColor, height: chip.getBoundingClientRect().height, thumb: [Math.round(thumb.getBoundingClientRect().width), Math.round(thumb.getBoundingClientRect().height)] };
    });
    assert.equal(chipStyle.bg, "rgba(0, 0, 0, 0)", "the chip is a transparent pill, not a card");
    assert(await js((height) => Math.abs(height - 24) <= 1, chipStyle.height), "the chip is 24px tall, the Tabbit mention-chip height");
    assert.deepEqual(chipStyle.thumb, [18, 18], "the thumbnail is 18×18, the Tabbit mention-chip size");
    assert.deepEqual(await js(() => [...document.querySelectorAll(".composer-chip-image .composer-chip-remove")].map((button) => button.getAttribute("aria-label"))), ["Remove @image.png", "Remove @image.png"], "each chip has a Remove control named after it");
    assert(await js(() => [...document.querySelectorAll(".composer-chip-image .composer-chip-remove")].every((button) => button.getBoundingClientRect().width >= 24 && button.getBoundingClientRect().height >= 24)), "remove controls meet the 24px hit-area minimum");
    assert(await js(() => [...document.querySelectorAll(".composer-chip-image")].every((chip) => {
      const rect = chip.getBoundingClientRect();
      const editor = chip.closest("[role='textbox']").getBoundingClientRect();
      return rect.left >= editor.left && rect.right <= editor.right && rect.top >= editor.top;
    })), "chips sit inside the editor text flow");
    nativeTheme.themeSource = "light";
    await until("light theme applies", () => js(() => matchMedia("(prefers-color-scheme: light)").matches));
    const light = await capture("01-two-chips-light.png");
    nativeTheme.themeSource = "dark";
    await until("dark theme applies", () => js(() => matchMedia("(prefers-color-scheme: dark)").matches));
    const dark = await capture("02-two-chips-dark.png");
    nativeTheme.themeSource = sourceTheme;

    // Hovering a chip shows a 256px preview above it; leaving hides it again. The chip's root
    // carries both classes (composer-chip composer-chip-image), so the selector is compound.
    const draftChip = ".composer-chip-image.composer-chip";
    await hoverFirstChip(true, draftChip);
    await until("the hover preview appears", async () => (await preview(draftChip)) !== null);
    const shown = await preview(draftChip);
    assert.deepEqual(shown.size, [256, 256], "the preview is 256 by 256");
    assert.deepEqual(shown.natural, [320, 200], "the preview shows the pasted image at full resolution");
    assert.equal(shown.above, true, "the preview floats above the chip");
    const hover = await capture("03-hover-preview.png");
    await hoverFirstChip(false, draftChip);
    await until("the hover preview disappears", async () => (await preview(draftChip)) === null);

    // Keyboard: the Remove control is a real focusable button, so it is reachable with Tab; activating
    // it removes that chip whole. Electron's injected keydowns skip the native button activation,
    // so the activation goes through the button itself, the way the platform would deliver it.
    await js(() => document.querySelector(".composer-chip-image .composer-chip-remove").focus());
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(await js(() => document.activeElement?.getAttribute("aria-label")), "Remove @image.png", "the Remove control takes focus, so it is reachable from the keyboard");
    await js(() => document.querySelector(".composer-chip-image .composer-chip-remove").click());
    await until("one chip left", async () => (await chips()) === 1);
    assert.equal(await text(), "", "the other chip keeps the draft text empty");

    // Typing lands in the text next to the chip; the draft text reported to the panel stays the
    // typed words alone (image chips are never text, whatever the paste order).
    await type("这张图是什么颜色？");
    assert.equal(await text(), "这张图是什么颜色？", "typed text lands in the editor and the chip stays");
    assert.equal((await chips()), 1, "the chip survives typing");

    // The text-only model refuses the send and keeps the draft (text and chip).
    await selectModel("e2e-text");
    await pressEnter();
    await until("the text-only guard explains the refusal", () => js(() => document.querySelector(".agent-action-error")?.textContent.includes("不支持图片输入")));
    assert.equal((await chips()), 1, "the refused send keeps the image");
    assert.equal(await text(), "这张图是什么颜色？", "the refused send keeps the draft");
    assert.equal(model.requests.length, 0, "nothing reaches a text-only model");
    await capture("04-text-only-guard.png");

    // A prompt the main process refuses (here: an injected IPC failure) comes back as it was —
    // the typed text and the chip — and the composer is usable again.
    const originalPromptHandler = ipcMain._invokeHandlers.get("agent:prompt");
    ipcMain.removeHandler("agent:prompt");
    ipcMain.handle("agent:prompt", async () => { throw new Error("injected failure for verification"); });
    try {
      await selectModel("e2e-vision");
      await pressEnter();
      await until("the refused prompt is reported with the draft kept", () => js(() => document.querySelector(".agent-action-error")?.textContent.includes("任务提交失败，输入已保留")));
      assert.equal(await text(), "这张图是什么颜色？", "the refused prompt restores the typed text");
      assert.equal(await chips(), 1, "the refused prompt restores the image");
    } finally {
      ipcMain.removeHandler("agent:prompt");
      ipcMain.handle("agent:prompt", originalPromptHandler);
    }
    await capture("06-refused-prompt-restored.png");

    // Back on a vision model the same draft goes through the real agent path to the model.
    await selectModel("e2e-vision");
    await pressEnter();
    await until("the model receives the prompt", () => model.requests.length === 1, 30_000);
    const blocks = model.requests[0].body.messages.find((message) => message.role === "user").content;
    assert.equal(blocks.find((block) => block.type === "text")?.text, "这张图是什么颜色？", "the typed text reaches the model unchanged, with no chip text");
    assert.match(blocks.find((block) => block.type === "image_url")?.image_url.url ?? "", /^data:image\/png;base64,/, "the pasted image reaches the model as a data URL");
    await waitReplied();
    assert.deepEqual(await bubbleImages(), [[320, 200]], "the user bubble echoes the sent image as a chip");
    assert.deepEqual(await bubbleChips(), ["image.png"], "the chip carries the file name");
    assert.deepEqual(await js(() => [...document.querySelector(".entry.user .entry-user-flow").children].map((child) => child.classList.contains("composer-chip") ? "chip" : child.textContent.trim())), ["这张图是什么颜色？", "chip"], "the chip sits where it was pasted (after the words in this draft), in the same wrapping row");
    assert.equal(await js(() => document.querySelector(".entry.user .entry-user-text .md")?.textContent.trim()), "这张图是什么颜色？", "the bubble keeps the typed text");
    // Hovering the echoed chip previews the picture at its own size, below the chip.
    const echoedSelector = ".entry.user .composer-chip";
    await hoverFirstChip(true, echoedSelector);
    await until("the echoed chip's preview appears", async () => (await preview(echoedSelector)) !== null);
    const echoed = await preview(echoedSelector);
    assert.deepEqual(echoed.size, [320, 200], "a sent image previews at its own size");
    assert.deepEqual(echoed.natural, [320, 200]);
    assert.equal(echoed.above, false, "the preview floats below the chip in the transcript");
    await capture("05-echoed-chip-preview.png");
    await hoverFirstChip(false, echoedSelector);
    await until("the echoed chip's preview disappears", async () => (await preview(echoedSelector)) === null);
    assert.equal(await text(), "", "the composer is empty after a successful send");
    await capture("07-bubble-with-image.png");

    // Image-only: no text in the composer, the chips' serialized @name in the request, images only in the bubble.
    await paste(1);
    await until("one new chip", async () => (await chips()) === 1);
    await pressEnter();
    await until("the model receives the image-only prompt", () => model.requests.length === 2, 30_000);
    const imageOnly = model.requests[1].body.messages.filter((message) => message.role === "user").at(-1).content;
    assert.equal(imageOnly.find((block) => block.type === "text")?.text, "@image.png", "an image-only prompt serializes its chip as @name (Tabbit parity)");
    assert.equal(imageOnly.filter((block) => block.type === "image_url").length, 1);
    await waitReplied();
    assert.equal(await js(() => document.querySelectorAll(".entry.user").length), 2, "two user bubbles");
    assert.equal(await js(() => document.querySelectorAll(".entry.user")[1].querySelector(".md") !== null), false, "the image-only bubble shows no text");
    assert.deepEqual(await bubbleChips(), ["image.png", "image.png"], "both bubbles echo one chip each");
    assert.equal(await js(() => document.querySelectorAll(".entry.user")[1].querySelector(".entry-user-text") !== null), false, "an image-only message has no text piece");

    // An image-only FIRST prompt names its conversation after the chip (Tabbit parity: the local
    // session's tab and history row are titled @文件名).
    await startFreshConversation();
    await paste(1);
    await until("one new chip in the fresh draft", async () => (await chips()) === 1);
    await pressEnter();
    await until("the model receives the fresh image-only prompt", () => model.requests.length === 3, 30_000);
    assert.equal(
      model.requests[2].body.messages.filter((message) => message.role === "user").at(-1).content.find((block) => block.type === "text")?.text,
      "@image.png",
      "the fresh image-only prompt serializes its chip as @name",
    );
    await waitReplied();
    await until("the hosted tab is titled after the chip", () => js(() => document.querySelector(".strip-tab.active .title")?.textContent === "@image.png"));
    const imageOnlyList = await js(() => window.piBrowser.history.list());
    assert.ok(imageOnlyList.find((item) => item.title === "@image.png" && item.turnCount === 1), "the image-only conversation is titled after its chip");

    // History: the stored conversation replays with both images, read back from the task directory.
    const list = await js(() => window.piBrowser.history.list());
    // A conversation's title is its oldest retained turn, so the stored conversation carries the typed prompt.
    const conversation = list.find((item) => item.title === "这张图是什么颜色？" && item.turnCount === 2);
    assert.ok(conversation, "the conversation is stored with both turns");
    const detail = await js((id) => window.piBrowser.history.get(id), conversation.id);
    assert.equal(detail.turns.length, 2, "both turns are stored");
    assert.deepEqual(detail.turns.map((turn) => turn.images?.length ?? 0), [1, 1], "each turn reads its image back as a data URL");
    assert.match(detail.turns[0].images[0], /^data:image\/png;base64,/);
    await startFreshConversation();
    await js(() => document.querySelector('.agent-head button[aria-label="展开历史会话"]').click());
    const historyTitle = "这张图是什么颜色？";
    // A project conversation sits inside its own (folded) project row, so a folded project opens
    // before the row can be found.
    await until("the history column lists the stored conversation", async () => {
      if (await js((title) => [...document.querySelectorAll(".history-column .history-item:not(.live)")].some((row) => row.textContent.includes(title)), historyTitle)) return true;
      await js(() => [...document.querySelectorAll(".history-column .history-project-toggle")].find((toggle) => toggle.getAttribute("aria-expanded") === "false")?.click());
      return false;
    });
    await js((title) => [...document.querySelectorAll(".history-column .history-item:not(.live)")].find((row) => row.textContent.includes(title)).querySelector(".history-item-main").click(), historyTitle);
    await until("the replayed conversation shows both images", () => js(() => document.querySelectorAll(".entry.user .composer-chip").length === 2 && !document.querySelector(".history-column")));
    assert.deepEqual(await bubbleImages(), [[320, 200], [320, 200]], "replayed images come from the task directory at full size");
    assert.deepEqual(await js(() => [...document.querySelector(".entry.user .entry-user-flow").children].map((child) => child.classList.contains("composer-chip") ? "chip" : child.textContent.trim())), ["这张图是什么颜色？", "chip"], "the replay keeps the chip where it was pasted");
    assert.equal(detail.turns[0].markup, "这张图是什么颜色？@image.png", "the task record keeps the layout the user typed");
    const replay = await capture("08-history-replay.png");

    // Exercise both reference entries through the real IPC and Agent. Replace only the native
    // dialog so the verification can select disposable fixtures without desktop input.
    await startFreshConversation();
    const localFile = join(profile, "参考 文件.txt");
    const localFolder = join(profile, "workspace");
    writeFileSync(localFile, "fixture bytes should not be embedded in the prompt");
    const openDialog = dialog.showOpenDialog;
    const referenceChips = () => js(() => [...document.querySelectorAll(".agent-input .composer-chip-reference .composer-chip-label")].map((chip) => chip.textContent));
    let cancelFolder = true;
    dialog.showOpenDialog = async (_window, options) => {
      if (options.properties.includes("openDirectory")) {
        if (cancelFolder) return { canceled: true, filePaths: [] };
        return { canceled: false, filePaths: [localFolder] };
      }
      assert.deepEqual(options.properties, ["openFile", "multiSelections"]);
      return { canceled: false, filePaths: [localFile] };
    };
    try {
      const openReference = () => js(() => document.querySelector(".session-reference").click());
      const pickReference = (index) => js((index) => document.querySelector(`.tab-picker [data-reference-option="${index}"]`).click(), index);
      const referenceKey = (key) => js((key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key);
      await type("读取 ");
      await js((field) => document.querySelector(field).dispatchEvent(new KeyboardEvent("keydown", { key: "@", shiftKey: true, bubbles: true, cancelable: true })), field);
      await until("mention focuses the reference search", () => js(() => document.activeElement?.matches(".tab-picker-search input")));
      const referenceMenu = await capture("10-new-tab-reference-menu.png");
      await pickReference(0);
      await until("file reference chip", async () => (await referenceChips()).length === 1);
      assert.deepEqual(await referenceChips(), ["参考 文件.txt"]);
      assert.deepEqual(await js(() => {
        const chip = document.querySelector('.composer-chip-reference[data-reference-kind="file"]');
        const remove = chip.querySelector(".composer-chip-remove");
        const style = getComputedStyle(chip);
        return [style.height, style.paddingInlineStart, getComputedStyle(remove).width, chip.querySelector(".composer-reference-extension").textContent];
      }), ["24px", "2px", "20px", ".txt"], "file chip matches the measured dimensions and keeps the extension visible");
      await openReference();
      await referenceKey("ArrowDown");
      assert.equal(await js(() => document.activeElement.dataset.referenceOption), "1");
      await pickReference(1);
      await until("cancelled native picker restores the editor", () => js((field) => document.activeElement?.matches(field) && !document.querySelector(".session-reference").disabled, field), 15_000, () => js(() => {
        const active = document.activeElement;
        const reference = document.querySelector(".session-reference");
        return JSON.stringify({
          active: active ? `${active.tagName.toLowerCase()}.${typeof active.className === "string" ? active.className : ""}` : null,
          activeLabel: active?.getAttribute("aria-label") ?? null,
          referenceDisabled: reference ? reference.disabled : null,
          picker: Boolean(document.querySelector(".tab-picker")),
          hasFocus: document.hasFocus(),
          visibility: document.visibilityState,
          panel: (() => { const panel = document.querySelector(".agent-panel"); return panel ? `${panel.className} inert=${panel.inert}` : null; })(),
        });
      }));
      assert.deepEqual(await referenceChips(), ["参考 文件.txt"], "cancel leaves the existing draft intact");
      cancelFolder = false;
      await openReference();
      await pickReference(1);
      await until("folder reference chip", async () => (await referenceChips()).length === 2);
      assert.equal(await text(), "读取 @参考 文件.txt@workspace");
      assert.equal(await js(() => Boolean(document.querySelector(".composer-actions"))), false, "local references suppress web search actions");
      await pressEnter();
      await until("the model receives local references", () => model.requests.length === 4, 30_000);
      const content = model.requests[3].body.messages.filter((message) => message.role === "user").at(-1).content;
      const sentText = typeof content === "string" ? content : content.find((block) => block.type === "text").text;
      assert.deepEqual(JSON.parse(sentText.split("\n").at(-1)), [{ type: "file", path: localFile }, { type: "folder", path: localFolder }]);
      assert.doesNotMatch(sentText, /fixture bytes should not be embedded/);
      await waitReplied();
      console.log("PASS: local file and folder references through native picker IPC and the real agent", referenceMenu ?? "");
    } finally {
      dialog.showOpenDialog = openDialog;
    }

    // Narrow sidebar (280px): a normal page shows the side panel; three chips wrap inside the
    // editor without horizontal overflow.
    await js(() => window.piBrowser.tabs.navigate("data:text/html,<title>page</title><h1>page</h1>"));
    await js(() => window.piBrowser.shell.setPanelWidth(280));
    await until("the side panel composer replaces the full-page one", () => js((field) => Boolean(document.querySelector(`.agent-panel:not(.new-tab) ${field}`)), field));
    await until("the panel is 280px wide", () => js(() => Math.abs(document.querySelector(".agent-panel").getBoundingClientRect().width - 280) <= 1));
    await js(() => document.querySelector(".session-reference").click());
    await until("reference dialog opens in the 280px sidebar", () => js(() => Boolean(document.querySelector(".tab-picker"))));
    assert(await js(() => {
      const picker = document.querySelector(".tab-picker");
      const panel = picker.closest(".agent-panel").getBoundingClientRect();
      const box = picker.getBoundingClientRect();
      return box.left >= panel.left && box.right <= panel.right && box.top >= panel.top && box.bottom <= panel.bottom;
    }), "the entire reference menu stays in the sidebar");
    await capture("11-sidebar-reference-menu.png");
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    assert.equal(await js(() => document.activeElement.matches(".session-reference")), true, "Escape returns focus to the reference button");
    assert.equal(await paste(3), true, "image paste works in the sidebar composer too");
    await until("three chips in the sidebar", async () => (await chips()) === 3);
    await type("侧栏");
    assert.equal(await text(), "侧栏", "typing stays in the editor next to the chips");
    assert(await js(() => {
      const composer = document.querySelector(".agent-panel:not(.new-tab) .agent-input");
      const editor = composer.querySelector("[role='textbox']");
      const rect = composer.getBoundingClientRect();
      const box = editor.getBoundingClientRect();
      return composer.scrollWidth <= composer.clientWidth && rect.right <= innerWidth && box.right <= rect.right && editor.scrollWidth <= editor.clientWidth &&
        [...composer.querySelectorAll(".composer-chip-image")].every((chip) => { const r = chip.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right; });
    }), "three chips fit the 280px composer without overflow");
    const sidebar = await capture("09-sidebar-280px.png");
    for (const width of [360, 560]) {
      await js((width) => window.piBrowser.shell.setPanelWidth(width), width);
      await until(`the panel is ${width}px wide`, () => js((width) => Math.abs(document.querySelector(".agent-panel").getBoundingClientRect().width - width) <= 1, width));
      assert(await js(() => {
        const composer = document.querySelector(".agent-panel:not(.new-tab) .agent-input");
        const editor = composer.querySelector("[role='textbox']").getBoundingClientRect();
        return composer.scrollWidth <= composer.clientWidth && composer.getBoundingClientRect().right <= innerWidth &&
          [...composer.querySelectorAll(".composer-chip-image")].every((chip) => { const r = chip.getBoundingClientRect(); return r.left >= editor.left && r.right <= editor.right; });
      }), `three chips fit the ${width}px composer without overflow`);
    }

    // Replace the desktop frame only: the native capture window, pointer input, painting, crop IPC,
    // composer insertion, selected model and Agent remain the production implementations.
    for (const theme of ["light", "dark"]) {
      nativeTheme.themeSource = theme;
      for (const width of [280, 360, 560]) {
        await js((width) => window.piBrowser.shell.setPanelWidth(width), width);
        await until(`screenshot button at ${width}px in ${theme}`, () => js(({ theme, width }) => {
          const panel = document.querySelector(".agent-panel");
          if (!panel || Math.abs(panel.offsetWidth - width) > 1 || !matchMedia(`(prefers-color-scheme: ${theme})`).matches) return false;
          const bounds = (selector) => panel.querySelector(selector)?.getBoundingClientRect();
          const capture = bounds(".session-screenshot"), send = bounds(".session-bar .send"), bar = bounds(".session-bar"), model = bounds(".model-switcher");
          return capture?.width === 32 && capture.height === 32 && capture.top === send?.top && capture.right <= send.left &&
            capture.left >= bar.left && send.right <= bar.right && (width === 280 || model.right <= capture.left);
        }, { theme, width }));
      }
    }

    const screenshotFrame = nativeImage.createFromDataURL(await js(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1000;
      canvas.height = 800;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#1457ad";
      ctx.fillRect(0, 0, 1000, 800);
      return canvas.toDataURL();
    }));
    const getSources = desktopCapturer.getSources;
    const showSaveDialog = dialog.showSaveDialog;
    const getMediaAccessStatus = systemPreferences.getMediaAccessStatus;
    const clipboardWrite = clipboard.write;
    let screenPermission = "granted";
    let copiedImage;
    const screenshotFile = join(profile, "screen-crop.png");
    desktopCapturer.getSources = async () => [{
      display_id: String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id),
      thumbnail: screenshotFrame,
    }];
    if (process.platform === "darwin") systemPreferences.getMediaAccessStatus = (type) => type === "screen" ? screenPermission : getMediaAccessStatus(type);
    // Verify the image handed to the native clipboard without replacing the user's clipboard.
    clipboard.write = async ([item]) => { copiedImage = await item.getType("image/png"); };
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: screenshotFile });
    const captureWindow = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes("view=area-capture"));
    const openCapture = () => js(() => document.querySelector(".session-screenshot").click());
    const key = (window, keyCode) => window.webContents.sendInputEvent({ type: "keyDown", keyCode });
    const dragCrop = async (window, x, y, endX, endY) => {
      const cdp = window.webContents.debugger;
      cdp.attach();
      try {
        await cdp.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await cdp.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
        await cdp.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: endX, y: endY, button: "left", buttons: 1 });
        await cdp.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: endX, y: endY, button: "left", buttons: 0, clickCount: 1 });
      } finally {
        if (!window.isDestroyed() && cdp.isAttached()) cdp.detach();
      }
    };
    const captureJs = async (code) => {
      const window = captureWindow();
      try {
        return await window?.webContents.executeJavaScript(code);
      } catch (error) {
        if (window && !window.isDestroyed()) throw error;
      }
    };
    try {
      // Put the caret between the words in a fresh sidebar draft.
      const originalTab = await js(() => window.piBrowser.tabs.create("data:text/html,<title>capture fixture</title>"));
      await until("screenshot draft ready", () => js(() => Boolean(document.querySelector(".session-screenshot")) && !document.querySelector(".entry.user")));
      await type("前后");
      await js((field) => getSelection().collapse(document.querySelector(field).querySelector("[data-lexical-text]").firstChild, 1), field);
      await until("screenshot caret set", () => js(() => getSelection().anchorOffset === 1));
      await openCapture();
      await until("native screenshot window visible", () => captureWindow()?.isVisible());
      assert.equal(await captureJs("!window.piBrowser && document.activeElement.matches('.capture-surface') && !!document.querySelector('.capture-hint')"), true);
      key(captureWindow(), "Space");
      await until("keyboard selects an area", () => captureJs("!!document.querySelector('.capture-ask')"));
      key(captureWindow(), "Escape");
      await until("Escape dismisses screenshot", async () => !captureWindow() && await text() === "前后" && !await chips());

      await openCapture();
      await until("native screenshot window reopens", () => captureWindow()?.isVisible());
      await until("native screenshot window has focus", () => captureWindow()?.isFocused());
      await dragCrop(captureWindow(), 90, 110, 390, 310);
      await until("selection offers Chat", () => captureJs("!!document.querySelector('.capture-ask')"));
      const sizeText = await captureJs("document.querySelector('.capture-size').textContent");
      const expectedSize = sizeText.split(" × ").map(Number);
      const overlaySize = await captureJs("[innerWidth, innerHeight]");
      assert.deepEqual(expectedSize, [Math.round(390000 / overlaySize[0]) - Math.round(90000 / overlaySize[0]), Math.round(248000 / overlaySize[1]) - Math.round(88000 / overlaySize[1])]);
      await captureJs("document.querySelector('[aria-label=矩形], [aria-label=Rectangle]').click()");
      await dragCrop(captureWindow(), 130, 150, 235, 245);
      await until("annotation renders", () => captureJs("!!document.querySelector('.capture-preview') && !!document.querySelector('.capture-ask')"));
      const annotationChangesPixels = await captureJs(`(() => {
        const canvas = document.querySelector('.capture-preview');
        const ctx = canvas.getContext('2d');
        const x = Math.round(40 * canvas.width / 300), y = Math.round(40 * canvas.height / 200);
        return ctx.getImageData(x, y, 1, 1).data[0] > 160;
      })()`);
      assert.equal(annotationChangesPixels, true, "the annotation is painted into the crop");
      await captureJs("document.querySelector('.capture-ask').click()").catch(() => undefined);
      await until("screenshot reaches the original draft", async () => !captureWindow() && (await chips()) === 1);
      const insertion = await js(() => {
        const chip = document.querySelector(".agent-input .composer-chip-image").closest('[data-lexical-decorator]');
        return [chip.previousSibling?.textContent, chip.nextSibling?.textContent, document.activeElement.matches('[role="textbox"]')];
      });
      assert.deepEqual(insertion, ["前", "后", true], "the crop is inserted at the saved caret and focuses the editor");
      assert.equal(await text(), "前后");
      assert.match(await js(() => document.querySelector(".composer-chip-image .composer-chip-label").textContent), /^SelectedImage_[0-9]{8}_[0-9]{6}.png$/);
      assert.equal(model.requests.length, 4, "Chat inserts the shot without automatically sending it");
      await pressEnter();
      await until("model receives cropped screenshot", () => model.requests.length === 5, 30_000);
      const screenshotBlocks = model.requests[4].body.messages.filter((message) => message.role === "user").at(-1).content;
      const image = nativeImage.createFromDataURL(screenshotBlocks.find((block) => block.type === "image_url").image_url.url);
      assert.deepEqual(image.getSize(), { width: expectedSize[0], height: expectedSize[1] });
      await waitReplied();
      assert.deepEqual((await bubbleImages()).at(-1), expectedSize);

      await openCapture();
      await until("capture opened before switching tabs", () => captureWindow()?.isVisible());
      await js(() => window.piBrowser.tabs.create());
      await until("switching tabs cancels the old selection", async () => !captureWindow() && (await chips()) === 0);
      await js((id) => window.piBrowser.tabs.activate(id), originalTab.id);
      await until("original sidebar returns", () => js(() => Boolean(document.querySelector(".session-screenshot"))));

      const page = window.contentView.children.find((view) => view.webContents?.getURL().includes("capture%20fixture") || view.webContents?.getURL().includes("capture fixture"));
      assert.ok(page, "the original native page view is present");
      page.webContents.focus();
      page.webContents.sendInputEvent({ type: "keyDown", keyCode: "E", modifiers: process.platform === "darwin" ? ["alt", "meta"] : ["shift", "control"] });
      await until("the shortcut opens capture from the focused native page", () => captureWindow()?.isVisible());
      key(captureWindow(), "Space");
      await until("copy action available", () => captureJs("!!document.querySelector('.capture-copy')"));
      await captureJs("document.querySelector('.capture-copy').click()");
      await until("copy sends an image to the clipboard", () => !captureWindow() && copiedImage?.size > 0);
      assert.equal(nativeImage.createFromBuffer(Buffer.from(await copiedImage.arrayBuffer())).isEmpty(), false);
      assert.equal(await chips(), 0, "copy leaves the draft untouched");

      if (process.platform === "darwin") {
        screenPermission = "denied";
        await openCapture();
        await until("screen permission denial explains how to retry", () => js(() => /系统设置|System Settings/.test(document.querySelector(".agent-action-error")?.textContent ?? "")));
        assert.equal(captureWindow(), undefined);
        screenPermission = "granted";
      }

      // The named menu item uses the same path as the shortcut, even with the sidebar closed.
      await js(() => window.piBrowser.shell.togglePanel(false));
      const viewMenu = Menu.getApplicationMenu().items.find((item) => ["查看", "View"].includes(item.label));
      const captureMenuItem = viewMenu.submenu.items.find((item) => ["截图对话", "Screenshot Chat"].includes(item.label));
      captureMenuItem.click();
      await until("menu opens capture with the sidebar closed", () => captureWindow()?.isVisible());
      key(captureWindow(), "Space");
      await until("save shows for the selection", () => captureJs("!!document.querySelector('[aria-label=下载], [aria-label=Save]')"));
      await captureJs("document.querySelector('[aria-label=下载], [aria-label=Save]').click()").catch(() => undefined);
      await until("download saves the crop locally", () => !captureWindow() && nativeImage.createFromPath(screenshotFile).getSize().width > 0);
      console.log("PASS: Screenshot Chat — toolbar, drag and keyboard crops, annotated PNG, cancel on tab switch, caret, model request, copy, permission and local save");
    } finally {
      desktopCapturer.getSources = getSources;
      dialog.showSaveDialog = showSaveDialog;
      if (process.platform === "darwin") systemPreferences.getMediaAccessStatus = getMediaAccessStatus;
      clipboard.write = clipboardWrite;
    }
    console.log("PASS: pasted images — inline mention chips, hover preview, focusable removal, text-only guard, real agent path to the model, image-only send, history replay and the 280px sidebar");
    for (const file of [light, dark, hover, replay, sidebar].filter(Boolean)) console.log(`  screenshot: ${file}`);
  } finally {
    nativeTheme.themeSource = sourceTheme;
    model.releaseReply();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await new Promise((resolve) => model.server.close(resolve));
    await removeProfile(profile);
  }
}


async function verifyElementReferences({ js, window, model, waitReplied }) {
  const address = new URL("/element-fixture", model.baseUrl).href;
  const picker = "[data-page-element-picker]";
  const chip = '[data-reference-kind="element"]';
  const chats = () => model.requests.filter(({ path, body }) => path === "/v1/chat/completions" && Array.isArray(body.messages));
  const countBefore = chats().length;
  const present = () => js((selector) => Boolean(document.querySelector(selector)), picker);
  await js((url) => window.piBrowser.tabs.create(url), address);
  await js(async () => {
    if (!(await window.piBrowser.shell.layout()).panelVisible) await window.piBrowser.shell.togglePanel(false);
  });
  await until("local page and element picker", present);
  const page = webContents.getAllWebContents().find((contents) => contents.getURL() === address);
  assert(page);
  const pageJs = (code) => page.executeJavaScript(code);
  const overlay = () => pageJs('!!document.querySelector("[data-pibrowser-element-picker]")');
  const highlighted = async () => {
    // The network recorder already attached a debugger. Inspect the closed shadow tree through it.
    const { root } = await page.debugger.sendCommand("DOM.getDocument", { depth: -1, pierce: true });
    const find = (node, predicate) => predicate(node) ? node : (node.children ?? []).map((child) => find(child, predicate)).find(Boolean);
    const host = find(root, (node) => node.attributes?.includes("data-pibrowser-element-picker"));
    const label = host?.shadowRoots?.[0] && find(host.shadowRoots[0], (node) => node.attributes?.includes("label"));
    return label?.children?.[0]?.nodeValue === "button · Save" && !label.attributes.includes("hidden");
  };
  const start = async () => {
    await until("the current-page picker is ready", present);
    await js((selector) => document.querySelector(selector).click(), picker);
    await until("page overlay and focus", async () => (await overlay()) && page.isFocused());
    assert(await js((selector) => document.querySelector(selector).getAttribute("aria-pressed") === "true" && document.querySelector(".agent-page-title").textContent.includes("Esc"), picker));
  };
  const key = (contents, keyCode) => {
    contents.sendInputEvent({ type: "keyDown", keyCode });
    contents.sendInputEvent({ type: "keyUp", keyCode });
  };
  const clickButton = async (selector, option) => {
    const { x, y } = await pageJs('(() => { const r = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()');
    const zoom = page.getZoomFactor();
    const position = { x: Math.round(x * zoom), y: Math.round(y * zoom) };
    page.sendInputEvent({ type: "mouseMove", ...position });
    if (option?.beforeClick) await option.beforeClick();
    page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...position });
    page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...position });
  };
  const readDraft = () => js(composerText, COMPOSER);
  const enter = async () => {
    await js((field) => document.querySelector(field).focus(), COMPOSER);
    key(window.webContents, "Enter");
  };

  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme;
    for (const width of [280, 360, 560]) {
      await js((value) => window.piBrowser.shell.setPanelWidth(value), width);
      await until("element entry at " + width + "px in " + theme, () => js((selector, width, theme) => {
        const row = document.querySelector(".agent-page");
        if (!row || !matchMedia("(prefers-color-scheme: " + theme + ")").matches || document.querySelector(".agent-panel").offsetWidth !== width) return false;
        const button = row.querySelector(selector)?.getBoundingClientRect();
        const link = row.querySelector(".agent-page-link")?.getBoundingClientRect();
        return button?.width === 24 && button.right <= link?.left && link.right <= row.getBoundingClientRect().right;
      }, picker, width, theme));
    }
  }
  const mode = (value) => js((mode) => document.querySelector('.mode-pills [aria-label="' + mode + '"]').click(), value);
  await mode("对话");
  await until("chat mode has no point-and-pick", async () => !await present());
  await mode("本地");
  await until("local mode restores the entry", present);
  const togglePage = () => js(() => document.querySelector(".agent-page-link").click());
  await togglePage();
  await until("detached page has no point-and-pick", async () => !await present());
  await togglePage();
  await until("reattached page restores the entry", present);
  await js(() => window.piBrowser.settings.save({ blockedSites: ["127.0.0.1"] }));
  await until("blocked loopback page has no point-and-pick", async () => !await present());
  await js(() => window.piBrowser.settings.save({ blockedSites: [] }));
  await until("allowed loopback page restores the entry", present);

  await js(composerSet, COMPOSER, "前后");
  await js((field) => {
    const text = document.querySelector(field + " [data-lexical-text]").firstChild;
    getSelection().collapse(text, 1);
  }, COMPOSER);
  await until("draft caret stays between the characters", () => js(() => getSelection().anchorOffset === 1));
  await start();
  key(page, "Escape");
  await until("Escape tears down the picker and returns focus", async () => !await overlay() && await js((field) => document.activeElement.matches(field), COMPOSER));
  assert.equal(await readDraft(), "前后");

  await start();
  await pageJs('document.querySelector("[data-testid=save-notifications]").focus()');
  key(page, "Up");
  key(page, "Enter");
  await until("Up chooses the parent section", () => js((selector) => document.querySelector(selector + " .composer-reference-name")?.textContent === "section", chip));
  await js((selector) => document.querySelector(selector + " button").click(), chip);
  await js((field) => getSelection().collapse(document.querySelector(field + " [data-lexical-text]").firstChild, 1), COMPOSER);
  await until("the caret is restored after deleting the parent reference", () => js(() => getSelection().anchorOffset === 1));

  await start();
  await clickButton("[data-testid=save-notifications] span", {
    beforeClick: () => until("hover highlights the whole button", highlighted),
  });
  await until("mouse point inserts an element chip", () => js((selector) => Boolean(document.querySelector(selector)), chip));
  assert.equal(await readDraft(), "前@Save后");
  assert.equal(await pageJs("window.fired"), 0, "picking must not click the real button");
  assert.equal(chats().length, countBefore, "picking does not send a prompt");

  await pageJs('document.querySelector("[data-testid=save-notifications]").dataset.testid = "save-other-row"');
  await enter();
  await until("a recycled DOM node keeps the original draft", async () => await readDraft() === "前@Save后" && await js(() => Boolean(document.querySelector(".agent-action-error")?.textContent.includes("重新点选"))));
  assert(await js((selector) => document.querySelector(selector)?.dataset.stale === "true", chip));
  assert.equal(chats().length, countBefore, "stale target must not reach the model");
  await js((selector) => document.querySelector(selector + " button").click(), chip);
  await pageJs('document.querySelector("[data-testid=save-other-row]").dataset.testid = "save-notifications"');
  await start();
  await pageJs('document.querySelector("[data-testid=save-notifications]").focus()');
  key(page, "Space");
  await until("Space confirms without activating the focused button", () => js((selector) => Boolean(document.querySelector(selector)), chip));
  assert.equal(await pageJs("window.fired"), 0);
  await js((selector) => document.querySelector(selector + " button").click(), chip);
  await start();
  await pageJs('document.querySelector("section:first-of-type button").focus()');
  key(page, "Tab");
  await until("Tab reaches the second button while picking", () => pageJs('document.activeElement.dataset.testid === "save-notifications"'));
  key(page, "Enter");
  await until("keyboard confirms the focused element", () => js((selector) => Boolean(document.querySelector(selector)), chip));
  assert.equal(await pageJs("window.fired"), 0, "keyboard confirmation must not activate the real button");
  await pageJs('(() => { const button = document.querySelector("[data-testid=save-notifications]"); button.replaceWith(button.cloneNode(true)); })()');
  await enter();
  await until("the fake model receives the verified element", () => chats().length === countBefore + 1, 30_000);
  const sent = chats().at(-1).body.messages.filter((message) => message.role === "user").at(-1).content;
  const content = typeof sent === "string" ? sent : sent.find((block) => block.type === "text").text;
  assert.match(content, /Selected DOM element/);
  assert.match(content, /"region":"Notifications"/);
  assert.match(content, /data-testid=save-notifications/);
  await waitReplied();
  assert(await js(() => [...document.querySelectorAll(".user-bubble .user-element-chip")].some((chip) => chip.textContent === "Save")));
  const history = await js(async () => (await window.piBrowser.history.list()).find((conversation) => conversation.sourceUrls?.some((url) => url.includes("/element-fixture"))));
  assert(history, "the element message is saved in local history");
  const detail = await js((id) => window.piBrowser.history.get(id), history.id);
  assert.equal(detail?.turns[0]?.references?.find((reference) => reference.type === "element")?.element.region, "Notifications");

  await js(composerSet, COMPOSER, "Hold this turn for the element queue");
  await enter();
  await until("fixture model is holding the active turn", () => chats().length === countBefore + 2);
  // Queue a follow-up with the saved selection through the same IPC the composer uses.
  const saved = detail.turns.find((turn) => turn.references?.some((reference) => reference.type === "element"));
  assert(saved);
  await js(() => {
    window.receivedStaleElement = null;
    const off = window.piBrowser.agent.onEvent((_taskId, event) => {
      if (event.kind === "queued-element-stale") { window.receivedStaleElement = event; off(); }
    });
  });
  const queueFollowUp = (text, queueId) => js((text, sessionFile, references, queueId) => window.piBrowser.agent.prompt(text, { conversation: sessionFile, mode: "local", references, queueId }), text, saved.sessionFile, saved.references, queueId);
  const queued = await queueFollowUp("Queued element must not be sent", "stale-fixture");
  assert.equal(queued, "queued");
  await pageJs('document.querySelector("[data-testid=save-notifications]").remove()');
  model.releaseReply();
  await until("the stale queued element is returned without making a model call", () => js(() => Boolean(window.receivedStaleElement?.nodeIds.length) && !document.querySelector("button.stop")));
  assert.equal(chats().length, countBefore + 2);

  await pageJs('document.querySelector("section:last-of-type").innerHTML += \'<button data-testid="save-notifications">Save</button>\'');
  await js(composerSet, COMPOSER, "Hold this turn for the element queue");
  await enter();
  await until("the fixture holds a second task", () => chats().length === countBefore + 3);
  assert.equal(await queueFollowUp("Withdraw the first follow-up", "withdraw-fixture"), "queued");
  assert.equal(await js((sessionFile) => window.piBrowser.agent.prompt("Send the next follow-up", { conversation: sessionFile, mode: "local", queueId: "next-fixture" }), saved.sessionFile), "queued");

  // Hold only the page verification round trip so deletion happens after the drain starts.
  const execute = page.executeJavaScriptInIsolatedWorld;
  let resumeVerification;
  page.executeJavaScriptInIsolatedWorld = async function (world, scripts, ...args) {
    if (world === 1005 && scripts[0]?.code.includes(')("verify", ')) {
      await new Promise((resolve) => { resumeVerification = resolve; });
    }
    return execute.call(this, world, scripts, ...args);
  };
  try {
    model.releaseReply();
    await until("the first queued follow-up is being verified", () => Boolean(resumeVerification));
    assert.equal(await js((sessionFile) => window.piBrowser.agent.dequeue(sessionFile, "withdraw-fixture"), saved.sessionFile), true);
  } finally {
    page.executeJavaScriptInIsolatedWorld = execute;
    resumeVerification?.();
  }
  await until("the next queued follow-up sends after the deletion", () => chats().length === countBefore + 4);
  const message = chats().at(-1).body.messages.findLast((entry) => entry.role === "user").content;
  assert.match(JSON.stringify(message), /Send the next follow-up/);
  assert(chats().every(({ body }) => !JSON.stringify(body).includes("Withdraw the first follow-up")));
  await until("the agent settles its queue", () => js(() => window.piBrowser.agent.state().then((state) => state === "idle")));

  await start();
  await js(() => window.piBrowser.tabs.create("data:text/html,<h1>Another context</h1>"));
  await until("tab change cancels the picker", async () => !await present() && !await overlay());
  console.log("PASS: loopback element picker — click and keyboard capture, exact caret, hot replacement, stale draft recovery and structured model context");
}

main().then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
