const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { createServer } = require("node:http");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow } = require("electron");
const { WebSocket } = require("ws");
const { removeProfile } = require("./cleanup-profile.cjs");

const profile = realpathSync(mkdtempSync(join(tmpdir(), "pibrowser-mobile-")));
app.setPath("userData", profile);
app.getLocale = () => "en-US";
const keepOpen = process.env.PI_BROWSER_COMPANION_PREVIEW === "1";
const expoUrl = process.env.PI_BROWSER_COMPANION_EXPO_URL;
const relayAccessKey = randomBytes(32).toString("hex");
let relay;
let relayAddress;
let relayTarget;
let companionProtocol;
let relayProtocol;
let relayCrypto;
const projectHistoryId = "fixture-project-history";
const otherProjectHistoryId = "fixture-other-project-history";
const unassignedHistoryId = "fixture-unassigned-history";
const temporaryHistoryId = "fixture-temporary-history";
const externalHistoryId = "fixture-external-history";
const requests = [];
const sockets = new Set();
let fixtureAddress;
const model = createServer((req, res) => {
  if (req.url === "/task" || req.url === "/unrelated") {
    const title = req.url === "/task" ? "mobile task page" : "unrelated desktop page";
    return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>" + title + "</title><h1>" + title + "</h1>");
  }
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    const request = JSON.parse(body);
    const turns = request.messages.filter(({ role }) => role === "user").map(({ content }) => typeof content === "string" ? content : content.map(({ text }) => text).join(""));
    const last = turns.at(-1);
    const toolResult = request.messages.at(-1)?.role === "tool" ? request.messages.at(-1).content : null;
    const tools = request.tools ?? [];
    requests.push({ turns, tools, toolResult, messages: request.messages });
    const start = "Reply from PI Browser.";
    const end = " Seen " + turns.length + " user message(s).";
    const send = (delta, finish_reason) => res.write("data: " + JSON.stringify({
      id: "pi-companion-fixture", object: "chat.completion.chunk", model: "companion-fixture",
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const tool = last.includes("mobile local browser") ? "browser_js" : last.includes("mobile local file") ? "write" : null;
    if (tool && !toolResult && tools.some((entry) => entry.function.name === tool)) {
      const args = tool === "browser_js" ? {
        effect: "read",
        code: "const active = page ?? await context.newPage(); await active.goto(" + JSON.stringify(fixtureAddress + "/task") + "); const inventory = await tabList(); await active.getByRole('heading', { name: 'mobile task page' }).waitFor(); "
          + (last.includes("sign-in") ? "reportIssue('AUTHENTICATION_REQUIRED'); " : "")
          + "return { title: await active.title(), visibleTabs: inventory.tabs.map(tab => tab.title) };",
      } : { path: "mobile-fixture.txt", content: "written by the desktop fixture" };
      send({ role: "assistant", tool_calls: [{ index: 0, id: "call-mobile-" + tool, type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] }, null);
      send({}, "tool_calls");
      res.end("data: [DONE]\n\n");
      return;
    }
    send({ role: "assistant", content: start }, null);
    const timer = setTimeout(() => {
      send({ content: end }, null);
      send({}, "stop");
      res.end("data: [DONE]\n\n");
    }, last.includes("keep running") ? 15_000 : 1400);
    res.once("close", () => clearTimeout(timer));
  });
});

async function until(label, action) {
  const deadline = Date.now() + 18_000;
  while (Date.now() < deadline) {
    const result = await action();
    if (result) return result;
    await delay(35);
  }
  assert.fail("Timed out: " + label);
}

function newPhone() {
  const seed = randomBytes(32).toString("hex");
  return { seed, deviceKey: relayCrypto.relayDevicePublicKey(seed) };
}

function openPeer(path, body, phone, receive) {
  const { endpoint, desktopId, publicKey } = relayTarget;
  const handshake = relayCrypto.createRelayHandshake("phone", desktopId, randomBytes, publicKey, endpoint);
  const socket = new WebSocket(relayProtocol.relaySocketUrl(endpoint, "phone", desktopId));
  let channel;
  sockets.add(socket);
  socket.on("error", () => socket.terminate());
  socket.once("close", () => sockets.delete(socket));
  socket.once("open", () => socket.send(handshake.hello));
  socket.on("message", (raw) => {
    if (!channel) {
      channel = handshake.finish(raw.toString());
      socket.send(channel.seal({ kind: "request", method: body === undefined ? "GET" : "POST",
        path: companionProtocol.COMPANION_PATH + path, body, deviceKey: phone.deviceKey, signature: channel.signDevice(phone.seed) }));
      return;
    }
    receive(channel.open(raw.toString()));
  });
  return socket;
}

function request(path, body, phone = newPhone()) {
  return new Promise((resolve, reject) => {
    const socket = openPeer(path, body, phone, (message) => {
      assert.equal(message.kind, "response");
      resolve({ status: message.status, body: message.body });
      socket.close();
    });
    const timeout = setTimeout(() => socket.terminate(), 12_000);
    socket.once("close", (code) => {
      clearTimeout(timeout);
      reject(new Error("Relay closed before replying to " + path + " (" + code + ")"));
    });
  });
}

function connect(phone, conversationId) {
  const events = [];
  let closeCode;
  const socket = openPeer("/events", { conversationId }, phone, (message) => {
    if (message.kind === "event") events.push(message.data);
    else if (message.kind === "close") closeCode = message.code;
    else assert.equal(message.kind, "heartbeat");
  });
  const closed = new Promise((resolve) => socket.once("close", (code) => resolve(closeCode ?? code)));
  return { socket, events, closed };
}

function prompt(text, conversationId, mode) {
  return { text, ...(conversationId ? { conversationId } : {}), ...(mode ? { mode } : {}), requestId: String(Date.now()) + "-" + randomUUID() };
}

async function seedDesktopHistory() {
  const workerUrl = pathToFileURL(require.resolve("@pibrowser/agent-core/worker"));
  const { SessionManager } = await import(new URL("fork-session.js", workerUrl).href);
  const conversations = [
    { id: projectHistoryId, title: "Website research", count: 35, starred: true, project: { id: "fixture-research", name: "Research workspace", path: join(profile, "research") } },
    { id: otherProjectHistoryId, title: "Release checklist", count: 1, starred: false, missing: true, project: { id: "fixture-release", name: "Release workspace", path: join(profile, "release") } },
    { id: unassignedHistoryId, title: "A general conversation", count: 1, starred: false },
    { id: temporaryHistoryId, title: "A temporary conversation", count: 1, starred: false, temporary: true },
    { id: externalHistoryId, title: "External Agent conversation", count: 1, starred: false, external: true },
  ];
  const startedAt = "2026-01-02T10:00:00.000Z";
  for (const { id, title, count, starred, project, temporary, external, missing } of conversations) {
    const sessionDir = join(profile, "agent", "sessions", "chat");
    const cwd = project?.path ?? profile;
    mkdirSync(cwd, { recursive: true });
    mkdirSync(sessionDir, { recursive: true });
    const session = missing ? null : SessionManager.create(cwd, sessionDir);
    const sessionFile = session?.getSessionFile() ?? join(sessionDir, id + ".jsonl");
    mkdirSync(join(profile, "conversations"), { recursive: true });
    writeFileSync(join(profile, "conversations", id + ".json"), JSON.stringify({ id, title, starred, project, temporary, sessionFile, createdAt: startedAt, nextSequence: count, mode: "chat" }));
    const timestamp = Date.parse(startedAt);
    for (let sequence = 0; sequence < count; sequence++) {
      const text = title + " message " + sequence;
      const reply = title + " answer " + sequence;
      session?.appendMessage({ role: "user", content: [{ type: "text", text }], timestamp });
      session?.appendMessage({
        role: "assistant", content: [{ type: "text", text: reply }], api: "openai-completions", provider: "custom-companion-fixture", model: "companion-fixture", stopReason: "stop", timestamp,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      });
      const taskId = id + "-turn-" + sequence;
      const dir = join(profile, "tasks", taskId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "task.json"), JSON.stringify({ id: taskId, conversationId: id, sequence, text, mode: "chat", temporary, sessionFile, startedAt, endedAt: startedAt, outcome: "done", ...(external ? { providerId: "codex" } : {}) }));
      writeFileSync(join(dir, "task.jsonl"), JSON.stringify({ at: startedAt, kind: "message", text: reply }) + "\n");
    }
    if (external) session.appendCustomEntry("pibrowser.external-agent.session", { backend: "codex", resumeCursor: "fixture" });
  }
}

async function main() {
  if (expoUrl) assert.match(expoUrl, /^http:\/\/localhost:\d+$/);
  [companionProtocol, relayProtocol, relayCrypto] = await Promise.all([
    import("@pibrowser/companion-protocol"), import("@pibrowser/companion-protocol/relay"), import("@pibrowser/companion-protocol/relay-crypto"),
  ]);
  await startRelay(0);
  await new Promise((resolve, reject) => { model.once("error", reject); model.listen(0, "127.0.0.1", resolve); });
  fixtureAddress = "http://127.0.0.1:" + model.address().port;
  await seedDesktopHistory();
  writeFileSync(join(profile, "settings.json"), JSON.stringify({
    workspaceDir: profile, chromeImportPromptDismissed: true,
    selectedModel: { providerId: "custom-companion-fixture", modelId: "companion-fixture" },
    customProviders: [{ id: "custom-companion-fixture", name: "Fixture", api: "openai-completions",
      baseUrl: fixtureAddress + "/v1", models: [{ id: "companion-fixture" }] }],
  }));
  // Chromium reads --remote-debugging-port once, during browser startup, and silently ignores the
  // switch once "ready" has fired. This in-process harness has awaited before importing the app
  // module (server.listen / profile writes), so the app's own appendSwitch inside main() would lose
  // that race and the agent-side browser tools would lose their CDP server. Pin the port here,
  // during synchronous entry evaluation (always before browser startup finishes), and hand it to
  // the app through the environment.
  const debugPort = 20000 + Math.floor(Math.random() * 20000);
  process.env.PI_BROWSER_DEBUG_PORT = String(debugPort);
  app.commandLine.appendSwitch("remote-debugging-port", String(debugPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");

  await import("../out/main/index.js");
  const win = await until("desktop window", () => BrowserWindow.getAllWindows()[0]);
  win.setContentSize(1000, 780);
  win.show(); win.focus();
  await until("renderer ready", () => !win.webContents.isLoading() && win.webContents.getURL().includes("index.html"));
  const js = (fn, ...args) => win.webContents.executeJavaScript("(" + fn + ")(..." + JSON.stringify(args) + ")");
  const settings = () => js(() => window.piBrowser.companion.get());
  const click = (text) => until(text, () => js((label) => {
    const button = [...document.querySelectorAll(".settings-content button")].find((element) => element.textContent.trim() === label && !element.disabled);
    if (!button) return false;
    button.click();
    return true;
  }, text));

  assert.equal((await settings()).enabled, false);
  await js(() => window.piBrowser.settings.open());
  await until("relay settings fields", () => js((address, key) => {
    const row = document.querySelector('[data-setting-row="settings-mobile-endpoint"]');
    const endpointInput = row?.querySelector("#settings-mobile-endpoint");
    const keyInput = row?.querySelector('[aria-label="Relay access key"]');
    if (!endpointInput || !keyInput || row.querySelector('[role="combobox"], .settings-companion-qr')) return false;
    const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    for (const [input, value] of [[endpointInput, address], [keyInput, key]]) {
      setInput.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  }, relayAddress, relayAccessKey));
  await click("Turn on connection");
  await until("desktop registered with the relay", async () => (await settings()).relayState === "online");
  const config = readFileSync(join(profile, "companion.json"), "utf8");
  assert.equal(config.includes(relayAccessKey), false);
  await click("Pair a phone");
  await until("QR code", () => js(() => document.querySelector('.settings-companion-qr')?.naturalWidth > 0));
  relayTarget = companionProtocol.readPairingLink((await settings()).invitation.link, true);
  assert.ok(relayTarget);
  if (expoUrl) {
    const phone = new BrowserWindow({ show: false, width: 410, height: 820, webPreferences: { partition: "mobile-preview-test" } });
    try {
      await phone.loadURL(expoUrl);
      const mobile = (fn, ...args) => phone.webContents.executeJavaScript("(" + fn + ")(..." + JSON.stringify(args) + ")");
      const press = (...labels) => until(labels[0], () => mobile((labels) => {
        const button = [...document.querySelectorAll('[role="button"], [role="radio"], button')].find((item) => (labels.includes(item.getAttribute("aria-label")) || labels.includes(item.querySelector('[dir="auto"]')?.textContent.trim() ?? item.textContent.trim())) && !item.disabled && item.getAttribute("aria-disabled") !== "true" && !item.closest('[inert], [aria-hidden="true"]'));
        if (!button) return false;
        button.click();
        return true;
      }, labels));
      const input = (labels, text) => until(labels[0], () => mobile((labels, text) => {
        const field = [...document.querySelectorAll("input, textarea")].find((item) => labels.includes(item.getAttribute("aria-label")));
        if (!field) return false;
        Object.getOwnPropertyDescriptor(field.constructor.prototype, "value").set.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      }, labels, text));
      const bodyContains = (...texts) => mobile((expected) => expected.some((text) => document.body.innerText.includes(text)), texts);
      const drawerFrame = () => mobile(() => {
        const panel = document.querySelector('[data-testid="conversation-drawer"]');
        if (!panel) return null;
        const { left, right, width } = panel.getBoundingClientRect();
        return { left, width, remainder: window.innerWidth - right };
      });
      const localIsFirstAndSelected = () => mobile(() => {
        const [first, second] = document.querySelectorAll('[role="radiogroup"][aria-label="Task mode"] [role="radio"], [role="radiogroup"][aria-label="任务模式"] [role="radio"]');
        return ["Local", "本机"].includes(first?.getAttribute("aria-label")) && first.getAttribute("aria-checked") === "true"
          && ["Chat", "对话"].includes(second?.getAttribute("aria-label")) && second.getAttribute("aria-checked") === "false";
      });
      const invite = (await settings()).invitation.link;
      await input(["Pairing link", "配对链接"], invite);
      await press("Connect", "连接");
      const pending = await until("desktop pending confirmation", async () => (await settings()).invitation?.pending);
      await until("mobile shows comparison", () => bodyContains(pending.comparison));
      await click("Confirm pairing");
      await until("connected mobile", () => bodyContains("Computer connected", "电脑已连接"));
      await until("pairing opens the chat directly", () => bodyContains("What would you like to do?", "今天想做什么？"));
      const port = Number(new URL(relayAddress).port);
      await relay.close();
      await until("desktop relay offline", async () => (await settings()).relayState === "offline");
      await until("phone sees relay disconnect", () => bodyContains("Reconnecting", "正在重新连接"));
      await startRelay(port);
      await until("desktop automatically re-registers", async () => (await settings()).relayState === "online");
      await until("phone reconnects without pairing again", () => bodyContains("Computer connected", "电脑已连接"));
      assert.equal(await drawerFrame(), null);
      await press("Chats", "会话");
      const frame = await until("left drawer reaches its open position", async () => {
        const rect = await drawerFrame();
        return rect && Math.abs(rect.left) < 1 && rect;
      });
      assert.equal(frame.width, 320);
      assert.ok(frame.remainder >= 55);
      assert.ok(await bodyContains("What would you like to do?", "今天想做什么？"), "chat stays behind the drawer");
      await press("Close conversation history", "关闭历史会话");
      await until("the backdrop closes the drawer", async () => (await drawerFrame()) === null);
      await until("new chat defaults to Local in the first position", localIsFirstAndSelected);
      await press("Chat", "对话");
      await input(["Message", "消息"], "Hello from Expo preview");
      // Suppress the first encrypted app response to the next phone socket. The request
      // must already have reached the desktop when we cut the relay connection.
      await mobile((relayPath) => {
        const prototype = WebSocket.prototype;
        const send = prototype.send;
        prototype.send = function (frame) {
          if (typeof frame === "string" && frame.startsWith("H") && this.url.includes(relayPath + "/phone/")) {
            prototype.send = send;
            const receive = this.onmessage;
            let frames = 0;
            this.onmessage = (event) => {
              if (++frames === 1) receive.call(this, event);
              else this.close();
            };
          }
          return send.call(this, frame);
        };
      }, relayProtocol.RELAY_PATH);
      await press("Send", "发送");
      await until("the original request is accepted once despite a lost response", () => requests.length === 1);
      await until("the phone recovers the original receipt and opens the conversation", () => bodyContains("Seen 1 user message(s)."));
      assert.equal(requests.length, 1);
      await phone.loadURL(expoUrl);
      await press("Chats", "会话");
      await press("Hello from Expo preview");
      await until("choosing a chat closes the drawer", async () => (await drawerFrame()) === null);
      await until("mobile preview recovers reply after reload", () => bodyContains("Seen 1 user message(s)."));
      assert.deepEqual(requests[0].tools, []);
      await until("reopened chat defaults to Local", localIsFirstAndSelected);
      await input(["Message", "消息"], "mobile local file");
      await press("Run on computer", "在电脑执行");
      await until("local file shown as a completed tool on the phone", () => bodyContains("1 completed tool calls", "已执行 1 次工具调用"));
      assert.equal(readFileSync(join(profile, "mobile-fixture.txt"), "utf8"), "written by the desktop fixture");
      await press("Chats", "会话");
      await until("paired device sees desktop projects", () => bodyContains("Research workspace"));
      const control = (pattern, selector = '[role="button"], button') => until(pattern.join(" / "), () => mobile((pattern, selector) => {
        const target = [...document.querySelectorAll(selector)].find((item) => pattern.some((name) => item.getAttribute("aria-label") === name || item.innerText.trim().split("\n")[0] === name));
        if (!target) return false;
        target.click();
        return true;
      }, pattern, selector));
      await control(["Research workspace"]);
      await until("project can collapse", async () => !await bodyContains("Website research"));
      await control(["Research workspace"]);
      await until("project can expand", () => bodyContains("Website research"));
      await control(["Project scope: All conversations", "项目范围：全部会话"]);
      await until("project chooser opens over the drawer", () => bodyContains("Choose a project", "选择项目"));
      await mobile(() => document.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true })));
      await until("Escape closes only the project chooser", async () => !await bodyContains("Choose a project", "选择项目") && await drawerFrame() !== null);
      await control(["Project scope: All conversations", "项目范围：全部会话"]);
      await control(["Research workspace"], '[role="radio"]');
      await until("project scope hides other projects", async () => !await bodyContains("Release checklist"));
      await press("Search chats", "搜索会话");
      await input(["Search conversation titles or projects", "搜索会话标题或项目"], "no matching test");
      await until("search empty state", () => bodyContains("No matching conversations or projects.", "没有匹配的会话或项目。"));
      await press("Back to chat list", "返回会话列表");
      await until("returning from search preserves the drawer and project scope", () => bodyContains("Website research"));
      await press("Search chats", "搜索会话");
      await input(["Search conversation titles or projects", "搜索会话标题或项目"], "no matching test");
      await until("search empty state again", () => bodyContains("No matching conversations or projects.", "没有匹配的会话或项目。"));
      await press("Clear", "清除");
      await input(["Search conversation titles or projects", "搜索会话标题或项目"], "Research workspace");
      await press("Website research");
      await until("a search result opens chat and dismisses history", async () => (await drawerFrame()) === null && await bodyContains("Website research answer 34"));
      await until("desktop history defaults to Local", localIsFirstAndSelected);
      await press("Load older messages", "加载更早消息");
      await until("older page loaded", async () => !await bodyContains("Load older messages", "加载更早消息", "Loading…", "正在加载…"));
      const desktopHistory = await js((id) => window.piBrowser.history.get(id), projectHistoryId);
      await input(["Message", "消息"], "Continue the desktop project from Expo");
      await press("Run on computer", "在电脑执行");
      await until("desktop history streams a partial reply on the phone", async () =>
        await bodyContains("Reply from PI Browser.") && await bodyContains("Replying…", "正在回复…") && !await bodyContains("Seen 36 user message(s)."));
      await until("the complete reply appears in the same project chat", () => bodyContains("Seen 36 user message(s)."));
      const saved = await js((id) => window.piBrowser.history.get(id), projectHistoryId);
      assert.equal(saved.sessionFile, desktopHistory.sessionFile);
      assert.deepEqual(saved.project, desktopHistory.project);
      assert.equal(saved.title, desktopHistory.title);
      assert.equal(saved.turns.length, 36);
      assert.equal(saved.turns.at(-1).text, "Continue the desktop project from Expo");
      assert.equal(saved.turns.at(-1).mode, "local");
      await press("Chats", "会话");
      await control(["Project scope: Research workspace", "项目范围：Research workspace"]);
      await control(["All conversations", "全部会话"], '[role="radio"]');
      await press("Release checklist");
      await until("history with missing context stays read-only", () => bodyContains("Only the history is available", "这条会话仅可查看历史。"));
      await until("compact drawer fully closes", async () => (await drawerFrame()) === null);
      phone.setContentSize(1280, 820);
      await until("wide layout places the chat next to the sidebar", () => mobile(() => {
        const sidebar = document.querySelector('[data-testid="conversation-sidebar"]')?.getBoundingClientRect();
        const menu = document.querySelector('[aria-label="Chats"], [aria-label="会话"]')?.getBoundingClientRect();
        return sidebar?.width === 320 && menu?.left > sidebar.right && window.innerWidth >= 920;
      }));
      await press("Website research");
      await until("selecting a conversation leaves the wide sidebar open", () => mobile(() =>
        Boolean(document.querySelector('[data-testid="conversation-sidebar"] [aria-label="Website research"][aria-current="true"]'))));
      await press("Chats", "会话");
      await until("wide sidebar can be collapsed", () => mobile(() => !document.querySelector('[data-testid="conversation-sidebar"]')));
      await press("Chats", "会话");
      await until("wide sidebar can be expanded again", () => mobile(() => Boolean(document.querySelector('[data-testid="conversation-sidebar"]'))));
      await click("Revoke pairing");
      await until("unpaired phone loses history", () => bodyContains("Clear previous pairing", "清除旧配对"));
      console.log("PASS Expo Web pairing, history, reconnect, request recovery, Local execution, and revocation through the encrypted relay");
    } finally { phone.destroy(); }
    return;
  }
  if (keepOpen) {
    console.log("PI Browser preview is ready. Copy the pairing link in the desktop settings and open http://localhost:8081.");
    await new Promise((resolve) => app.once("window-all-closed", resolve));
    return;
  }

  assert.equal((await request("/history")).status, 401);
  assert.equal((await request("/prompts", prompt("unpaired Local", undefined, "local"))).status, 401);
  assert.equal((await request("/events", { conversationId: projectHistoryId })).status, 401);
  const pairDevice = async (name) => {
    const invite = await until("pairing link", async () => (await settings()).invitation);
    const { code, desktopId, publicKey } = companionProtocol.readPairingLink(invite.link, true);
    const phone = newPhone();
    const data = { code, name };
    const pending = await request("/pair", data, phone);
    assert.equal(pending.status, 202);
    assert.equal(pending.body.comparison, relayCrypto.relayComparison(desktopId, publicKey, code, phone.deviceKey));
    assert.equal((await request("/history", undefined, phone)).status, 401);
    assert.equal((await request("/prompts", prompt("pending Local", undefined, "local"), phone)).status, 401);
    assert.equal((await request("/pair", data)).status, 409);
    await until("comparison number shown", () => js((number) => document.querySelector(".settings-companion-invite")?.innerText.includes(number), pending.body.comparison));
    await click("Confirm pairing");
    const paired = await until("approved device", async () => {
      const result = await request("/pair", data, phone);
      return result.status === 200 && result.body;
    });
    return { ...phone, id: paired.id };
  };
  const first = await pairDevice("First phone");
  await click("Pair a phone");
  const second = await pairDevice("Second phone");
  const allHistory = (await request("/history", undefined, first)).body;
  assert.equal(allHistory.conversations.length, 4);
  assert.deepEqual(allHistory.conversations.find(({ id }) => id === projectHistoryId).project, { id: "fixture-research", name: "Research workspace" });
  assert.equal(allHistory.conversations.find(({ id }) => id === unassignedHistoryId).project, undefined);
  assert.equal(allHistory.conversations.find(({ id }) => id === projectHistoryId).readOnly, undefined);
  assert.equal(allHistory.conversations.find(({ id }) => id === otherProjectHistoryId).readOnly, true);
  assert.equal(allHistory.conversations.find(({ id }) => id === externalHistoryId).readOnly, true);
  assert.equal(JSON.stringify(allHistory).includes(profile), false);
  assert.deepEqual((await request("/history", undefined, second)).body, allHistory);
  assert.equal((await request("/history/" + temporaryHistoryId + "/before/1", undefined, first)).status, 404);
  assert.equal((await request("/events", { conversationId: temporaryHistoryId }, first)).status, 404);
  for (const id of [temporaryHistoryId, otherProjectHistoryId, externalHistoryId]) {
    assert.equal((await request("/prompts", prompt("try to continue unavailable context", id, "local"), first)).status, 404);
  }
  const desktopHistory = connect(first, projectHistoryId);
  const snapshot = await until("desktop history snapshot", () => desktopHistory.events[0]?.conversation);
  assert.equal(snapshot.turns.length, 30);
  assert.equal(snapshot.olderThan, 5);
  assert.equal(snapshot.readOnly, undefined);
  assert.equal(snapshot.turns.at(-1).reply, "Website research answer 34");
  const earlier = (await request("/history/" + projectHistoryId + "/before/5", undefined, first)).body;
  assert.deepEqual(earlier.turns.map(({ id }) => id), Array.from({ length: 5 }, (_, index) => projectHistoryId + "-turn-" + index));
  assert.equal(earlier.olderThan, undefined);

  const projectReader = connect(second, projectHistoryId);
  await until("second phone opens the same desktop history", () => projectReader.events[0]?.type === "snapshot");
  const before = await js((id) => window.piBrowser.history.get(id), projectHistoryId);
  const continuation = prompt("continue a desktop project from mobile", projectHistoryId);
  const [continued, sameRequest] = await Promise.all([request("/prompts", continuation, first), request("/prompts", continuation, first)]);
  assert.equal(continued.status, 200);
  assert.equal(continued.body.conversationId, projectHistoryId);
  assert.deepEqual(sameRequest, continued);
  for (const reader of [desktopHistory, projectReader]) {
    await until("desktop history streams on both phones", () => reader.events.some((event) => event.type === "delta" && event.taskId === continued.body.taskId));
  }
  assert.deepEqual(await request("/prompts", prompt("a racing follow-up from another phone", projectHistoryId), second), { status: 409, body: { error: "busy" } });
  assert.deepEqual((await request("/requests/" + continuation.requestId, undefined, first)).body, continued.body);
  assert.equal((await request("/requests/" + continuation.requestId, undefined, second)).status, 404);
  assert.match(requests.at(-1).messages.findLast(({ role }) => role === "assistant").content, /Website research answer 34/);
  assert.equal(requests.at(-1).turns.length, 36);
  assert.deepEqual(requests.at(-1).tools, []);
  const during = await js((id) => window.piBrowser.history.get(id), projectHistoryId);
  assert.equal(during.runningTaskId, continued.body.taskId);
  await until("same project chat completes", () => projectReader.events.some(({ turn }) => turn?.id === continued.body.taskId && turn.status === "done"));
  const after = await js((id) => window.piBrowser.history.get(id), projectHistoryId);
  assert.equal(after.sessionFile, before.sessionFile);
  assert.equal(after.title, before.title);
  assert.deepEqual(after.project, before.project);
  assert.equal(after.companion, undefined);
  assert.equal(after.turns.length, 36);
  assert.equal(after.turns.at(-1).projectId, before.project.id);
  assert.equal(after.turns.at(-1).id, continued.body.taskId);

  const desktopTurn = await js((file, projectId) => window.piBrowser.agent.prompt("keep running on the desktop", { conversation: file, projectId, mode: "chat", sourceDetached: true }), before.sessionFile, before.project.id);
  await until("desktop turn reaches the model", () => requests.at(-1)?.turns.at(-1)?.includes("keep running on the desktop"));
  assert.deepEqual(await request("/prompts", prompt("wait for the desktop turn", projectHistoryId), first), { status: 409, body: { error: "busy" } });
  await js((task) => window.piBrowser.agent.cancel(task), desktopTurn);
  await until("desktop turn stops", async () => (await js((id) => window.piBrowser.history.get(id), projectHistoryId)).turns.at(-1)?.outcome === "cancelled");
  assert.equal(await desktopHistory.closed, 4411);
  const reconnectedProject = connect(first, projectHistoryId);
  await until("desktop project reopens after its desktop turn", () => reconnectedProject.events[0]?.conversation);
  const localProject = await request("/prompts", prompt("mobile local file", projectHistoryId, "local"), second);
  assert.equal(localProject.status, 200);
  await until("local turn completes in the original project", () => reconnectedProject.events.some(({ turn }) => turn?.id === localProject.body.taskId && turn.status === "done"));
  assert.equal(readFileSync(join(before.project.path, "mobile-fixture.txt"), "utf8"), "written by the desktop fixture");
  requests.length = 0;

  const initial = prompt("hello from mobile");
  const [a, b] = await Promise.all([request("/prompts", initial, first), request("/prompts", initial, first)]);
  assert.equal(a.status, 200);
  assert.deepEqual(b, a);
  const { conversationId, taskId } = a.body;
  assert.equal((await request("/prompts", { ...initial, text: "different body" }, first)).status, 409);
  assert.deepEqual((await request("/requests/" + initial.requestId, undefined, first)).body, a.body);
  assert.equal((await request("/requests/" + initial.requestId, undefined, second)).status, 404);
  assert.equal((await request("/prompts", { ...prompt("invalid"), mode: "invalid" }, first)).status, 400);

  const stream = connect(first, conversationId);
  await until("live partial reply", () => stream.events.some((event) => {
    if (event.type === "delta") return event.taskId === taskId && event.text === "Reply from PI Browser.";
    const turn = event.turn ?? event.conversation?.turns.at(-1);
    return turn?.status === "running" && turn.reply === "Reply from PI Browser.";
  }));
  stream.socket.terminate();
  await until("settled while phone disconnected", async () =>
    (await js((id) => window.piBrowser.history.get(id), conversationId)).turns[0]?.outcome === "done");
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].tools, []);

  const again = connect(first, conversationId);
  const final = await until("snapshot after reconnect", () => again.events[0]?.conversation);
  assert.equal(final.turns[0].reply, "Reply from PI Browser. Seen 1 user message(s).");
  assert.equal(JSON.stringify(final).includes(profile), false);
  const history = await js((id) => window.piBrowser.history.get(id), conversationId);
  assert.equal(history.turns[0].id, taskId);
  assert.ok(history.sessionFile);
  const follow = await request("/prompts", prompt("continue from mobile", conversationId), first);
  assert.equal(follow.body.conversationId, conversationId);
  await until("continued mobile reply", () => again.events.some(({ turn }) => turn?.id === follow.body.taskId && turn.status === "done"));
  assert.equal(requests[1].turns.length, 2);

  const desktopTaskId = await js((file) => window.piBrowser.agent.prompt("continue from desktop", { conversation: file, mode: "chat", sourceDetached: true }), history.sessionFile);
  await until("desktop continuation visible on phone", () => again.events.some(({ turn }) => turn?.id === desktopTaskId && turn.status === "done"));
  assert.equal(requests[2].turns.length, 3);
  assert.deepEqual(requests[2].tools, []);

  await js((url) => window.piBrowser.tabs.create(url), fixtureAddress + "/unrelated");
  await until("unrelated desktop page loaded", () => js(async () => (await window.piBrowser.tabs.list()).some((tab) => tab.title === "unrelated desktop page")));
  const local = connect(first, conversationId);
  await until("detailed snapshot", () => local.events[0]?.conversation?.turns[0]?.mode === "chat");
  const localPrompt = prompt("mobile local browser sign-in", conversationId, "local");
  const [accepted, duplicate] = await Promise.all([request("/prompts", localPrompt, first), request("/prompts", localPrompt, first)]);
  assert.equal(accepted.status, 200);
  assert.deepEqual(duplicate, accepted);
  assert.equal((await request("/prompts", { ...localPrompt, mode: "chat" }, first)).status, 409);
  await until("browser tool on mobile", () => local.events.some(({ turn }) => turn?.id === accepted.body.taskId && turn.progress?.active === "browser"));
  await until("desktop sign-in handoff", () => local.events.some(({ turn }) => turn?.id === accepted.body.taskId && turn.status === "needs-handoff" && turn.progress?.attention === "sign-in"));
  const browserResult = await until("browser tool result", () => requests.findLast((entry) => entry.turns.at(-1) === localPrompt.text && entry.toolResult));
  const safeResult = JSON.stringify(browserResult.toolResult);
  assert.ok(safeResult.includes("mobile task page"));
  assert.equal(safeResult.includes("unrelated desktop page"), false);
  assert.ok(browserResult.tools.some(({ function: tool }) => tool.name === (process.platform === "win32" ? "powershell" : "bash")));
  assert.equal(JSON.stringify(local.events).includes(fixtureAddress), false);
  assert.equal(JSON.stringify(local.events).includes("AUTHENTICATION_REQUIRED"), false);
  assert.ok(again.events.some(({ turn }) => turn?.id === accepted.body.taskId && turn.progress?.attention === "sign-in"));
  local.socket.terminate();
  const resumed = connect(first, conversationId);
  await until("restored handoff summary", () => resumed.events[0]?.conversation?.turns.at(-1)?.progress?.attention === "sign-in");
  const localFile = await request("/prompts", prompt("mobile local file", conversationId, "local"), first);
  await until("local file completed", () => resumed.events.some(({ turn }) => turn?.id === localFile.body.taskId && turn.status === "done" && turn.progress?.completed === 1));
  assert.ok(existsSync(join(profile, "mobile-fixture.txt")));
  const plain = await request("/prompts", prompt("plain after local", conversationId), first);
  await until("chat mode after local", () => resumed.events.some(({ turn }) => turn?.id === plain.body.taskId && turn.status === "done" && turn.mode === "chat"));
  assert.deepEqual(requests.at(-1).tools, []);

  assert.deepEqual(await request("/prompts", localPrompt, first), accepted);
  const deletable = prompt("local turn whose history is removed", undefined, "local");
  const created = await request("/prompts", deletable, first);
  assert.equal(created.status, 200);
  await until("deletable turn finished", async () =>
    (await js((id) => window.piBrowser.history.get(id), created.body.conversationId)).turns.at(-1)?.outcome === "done");
  await js((id) => window.piBrowser.history.delete(id), created.body.conversationId);
  assert.deepEqual(await request("/requests/" + deletable.requestId, undefined, first), { status: 409, body: { error: "uncertain" } });
  assert.deepEqual(await request("/prompts", deletable, first), { status: 409, body: { error: "uncertain" } });

  const held = await request("/prompts", prompt("keep running", conversationId), first);
  await until("running turn", () => again.events.some((event) => event.type === "delta" && event.taskId === held.body.taskId && event.text.length > 0));
  assert.equal((await request("/conversations/" + conversationId + "/stop", { taskId: held.body.taskId }, first)).status, 200);
  await until("stopped turn", () => again.events.some(({ turn }) => turn?.id === held.body.taskId && turn.status === "cancelled"));
  const shared = connect(second, conversationId);
  await until("second phone sees the first phone's chat", () => shared.events[0]?.conversation?.id === conversationId);
  const sharedRequest = prompt("keep running local", conversationId, "local");
  const localHeld = await request("/prompts", sharedRequest, second);
  assert.equal(localHeld.status, 200);
  await until("Local turn started by the non-creator", () => shared.events.some(({ taskId }) => taskId === localHeld.body.taskId));
  assert.deepEqual((await request("/requests/" + sharedRequest.requestId, undefined, second)).body, localHeld.body);
  await js((id) => window.piBrowser.companion.revoke(id), first.id);
  const runningAfterCreatorRevocation = await js((id) => window.piBrowser.history.get(id), conversationId);
  assert.equal(runningAfterCreatorRevocation.runningTaskId, localHeld.body.taskId);
  await js((id) => window.piBrowser.companion.revoke(id), second.id);
  assert.deepEqual(await Promise.all([again.closed, reconnectedProject.closed, shared.closed]), [4401, 4401, 4401]);
  await until("revoking the actual sender cancels the running Local task", async () => (await js((id) => window.piBrowser.history.get(id), conversationId)).turns.at(-1)?.outcome === "cancelled");
  assert.equal((await request("/history", undefined, first)).status, 401);
  assert.equal((await request("/prompts", prompt("revoked Local", undefined, "local"), first)).status, 401);
  console.log("PASS encrypted relay pairing, streaming, scoped Local tools, receipts, reconnect, stop, and revocation");
}

async function startRelay(port) {
  const { createCompanionRelay } = await import("../../../tools/companion-relay.mjs");
  relay = createCompanionRelay(relayAccessKey);
  await new Promise((resolve, reject) => {
    relay.server.once("error", reject);
    relay.server.listen(port, "127.0.0.1", resolve);
  });
  relayAddress = "http://127.0.0.1:" + relay.server.address().port;
}

void main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  for (const socket of sockets) socket.terminate();
  await relay?.close();
  model.closeAllConnections();
  model.close();
  try { await removeProfile(profile); }
  catch { /* the OS can still hold an Electron profile file while exiting */ }
  finally { process.exit(code); }
});
