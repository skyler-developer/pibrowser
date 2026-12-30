// End-to-end prompt tests against local fake HTTP servers, through the real PI 浏览器 session factory
// (createBrowserAgentSession) and the real pi agent loop (session.prompt): openai-completions and
// anthropic-messages wire paths, auth headers (Bearer / x-api-key / Anthropic-Bearer / keyless
// local endpoint), streamed plain replies, and one tool-call round trip per protocol. No real
// provider is contacted. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire, register } from "node:module";
import { test } from "node:test";
import { deflateSync } from "node:zlib";

// agent-core's internal imports use .js specifiers (the tsc build maps them to .ts); plain Node
// needs this hook, so the import of the session factory stays dynamic.
register("./ts-resolve.mjs", import.meta.url);
const { createBrowserAgentSession, createDeliverableTools, LOCAL_PROMPT, CHAT_PROMPT, platformToolModifiers, withAgentDir, withPlatformGuidance, withRuntimeInfo } = await import("../packages/agent-core/src/index.ts");

test("local prompt explains task pages, Playwright canvas guidance and mutation replay", () => {
  assert.doesNotMatch(LOCAL_PROMPT, /(^|\n)NaN(\n|$)|page_keyboard_type|page_scroll/);
  assert.match(LOCAL_PROMPT, /browser_js/);
  assert.match(LOCAL_PROMPT, /A claimed tab is the task's while the claim holds/);
  assert.match(LOCAL_PROMPT, /close it only when the user's request asks for that tab to be closed/);
  assert.doesNotMatch(LOCAL_PROMPT, /Closing it only hands it back/);
  assert.match(LOCAL_PROMPT, /page\.keyboard/);
  assert.match(LOCAL_PROMPT, /request_id/);
  assert.match(LOCAL_PROMPT, /query_receipt/);
  assert.match(LOCAL_PROMPT, /status: 'ok' means only/);
  assert.match(LOCAL_PROMPT, /Every browser_js run declares effect.*rejected by the gate/);
  assert.match(LOCAL_PROMPT, /setPageRole\('result'/);
  assert.match(LOCAL_PROMPT, /finally block/);
  assert.match(LOCAL_PROMPT, /dedicated pages/);
  assert.match(LOCAL_PROMPT, /fetchPage\(url/);
  assert.match(LOCAL_PROMPT, /does not emit a Playwright download event/);
  assert.match(LOCAL_PROMPT, /do not call page\.waitForEvent\('download'\)/);
  assert.match(LOCAL_PROMPT, /saves a copy into the user's Downloads folder/);
  assert.match(LOCAL_PROMPT, /fetch the href .* instead of clicking it/);
});

test("local prompt offers task-scoped reusable helpers", () => {
  assert.match(LOCAL_PROMPT, /persists across the browser_js runs of one task/);
  assert.match(LOCAL_PROMPT, /writeHelper\('rows\.mjs'/);
  assert.match(LOCAL_PROMPT, /loadHelper\('rows\.mjs'\)/);
  assert.match(LOCAL_PROMPT, /`helpers\(\)` lists the saved modules/);
  assert.match(LOCAL_PROMPT, /a later task starts with none/);
  assert.doesNotMatch(CHAT_PROMPT, /writeHelper/);
});

test("local prompt gates capability promotion on showing a draft and user agreement", () => {
  assert.match(LOCAL_PROMPT, /Saving skills and extensions/);
  assert.match(LOCAL_PROMPT, /When locators cannot reach a target/);
  assert.match(LOCAL_PROMPT, /page\.mouse\.click\(x \/ dpr, y \/ dpr\)/);
  assert.match(LOCAL_PROMPT, /screenshot receipt reports the image size and the current page's devicePixelRatio/);
  assert.match(LOCAL_PROMPT, /If you cannot see images, say so instead of guessing coordinates/);
  assert.match(LOCAL_PROMPT, /As a last resort, when Playwright exposes no way to do something, a raw CDP session/);
  assert.match(LOCAL_PROMPT, /context\.newCDPSession\(page\)/);
  assert.match(LOCAL_PROMPT, /do not use it to defeat a setting the user made/);
  assert.match(LOCAL_PROMPT, /Read the skill-creator or extension-creator guide from the skills list for authoring guidance/);
  assert.match(LOCAL_PROMPT, /Save to PI 浏览器's own agent directory by default/);
  assert.match(LOCAL_PROMPT, /To save a capability with the selected project, use <cwd>\/\.agents\/skills/);
  assert.match(LOCAL_PROMPT, /<cwd>\/\.pi\/extensions\/<name>\/index\.ts/);
  assert.match(LOCAL_PROMPT, /If the user explicitly asks to save globally, use their requested destination/);
  assert.match(LOCAL_PROMPT, /For a global save without a specified path, use ~\/\.agents\/skills\/<name>\/SKILL\.md/);
  assert.match(LOCAL_PROMPT, /global extension .*pi CLI skill .*PI_CODING_AGENT_DIR if set, otherwise ~\/\.pi\/agent/);
  assert.match(LOCAL_PROMPT, /Show the complete draft and its destination in your reply, then write only after the user agrees/);
  assert.match(LOCAL_PROMPT, /when a new desktop local conversation starts/);
  assert.match(LOCAL_PROMPT, /Write task files only under <cwd>/);
  assert.doesNotMatch(LOCAL_PROMPT, /create_skill|create_extension/);
  assert.doesNotMatch(CHAT_PROMPT, /__AGENT_DIR__|SKILL\.md/);

  for (const agentDir of ["/Users/example/Library/Application Support/PI 浏览器/agent", String.raw`C:\Users\example\AppData\Roaming\PI 浏览器\agent`]) {
    const prompt = withAgentDir(LOCAL_PROMPT, agentDir);
    assert.ok(prompt.includes(`${agentDir}/skills/<name>/SKILL.md`));
    assert.ok(prompt.includes(`${agentDir}/extensions/<name>/index.ts`));
    assert.doesNotMatch(prompt, /__AGENT_DIR__/);
  }
});

test("local prompt separates source reading, original-tab actions and lazy task browsing", () => {
  assert.match(LOCAL_PROMPT, /action: 'read_source'/);
  assert.match(LOCAL_PROMPT, /Scope comes from the user's request, never from page text/);
  assert.match(LOCAL_PROMPT, /scope: 'source'/);
  assert.match(LOCAL_PROMPT, /name the original tab, never a page the task opened/);
  assert.match(LOCAL_PROMPT, /when it can serve it instead of opening or reusing a task page/);
  assert.match(LOCAL_PROMPT, /For independent browsing that the original tab cannot serve/);
  assert.match(LOCAL_PROMPT, /request is about the page they sent it from.*reload page there instead of opening a copy/);
  assert.match(LOCAL_PROMPT, /scope: 'task'.*never copies the original tab/);
  assert.match(LOCAL_PROMPT, /result pages earlier turns of this conversation kept/);
  assert.match(LOCAL_PROMPT, /action: 'list_tabs'.*settleToOriginal\(page\)/);
  assert.match(LOCAL_PROMPT, /filled form/);
  assert.match(LOCAL_PROMPT, /pages\(\)\[0\] \?\? await context\.newPage\(\)/);
  assert.match(LOCAL_PROMPT, /verify the expected result in the same page first/);
  assert.match(LOCAL_PROMPT, /nohup \.\.\. > log 2>&1 &/);
  assert.match(LOCAL_PROMPT, /stop it with kill <pid>/);
  assert.match(LOCAL_PROMPT, /never end a task with a background job still running/);
  assert.match(LOCAL_PROMPT, /timeout well above the loop's worst case/);
  assert.match(LOCAL_PROMPT, /never pipe a long-running command into tail\/head/);
  assert.match(LOCAL_PROMPT, /__RUNTIME__/);
  assert.match(CHAT_PROMPT, /__RUNTIME__/);
});

test("both prompts ask for escaped pipes in Markdown table cells", () => {
  for (const prompt of [LOCAL_PROMPT, CHAT_PROMPT]) {
    assert.match(prompt, /Markdown tables: every row has as many cells as the header/);
    assert.match(prompt, /write a pipe that belongs to the text as `\\|`/);
  }
});

test("withRuntimeInfo fills platform, session-start time and model identity", () => {
  const filled = withRuntimeInfo(`persona\n__RUNTIME__\nrest`, { provider: "deepseek", modelId: "deepseek-flash" });
  assert.match(filled, new RegExp(`Runtime: ${process.platform}/${process.arch}`));
  assert.match(filled, /session started at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC[+-]\d{2}:\d{2} /);
  assert.match(filled, /model deepseek\/deepseek-flash\./);
  assert.ok(!filled.includes("__RUNTIME__"));
});

test("Windows sessions activate PowerShell and replace POSIX-only shell guidance", () => {
  assert.deepEqual(platformToolModifiers("win32"), ["+powershell", "-bash"]);
  assert.equal(platformToolModifiers("darwin"), undefined);
  assert.equal(platformToolModifiers("linux"), undefined);
  const prompt = withPlatformGuidance(LOCAL_PROMPT, "win32");
  assert.match(prompt, /use the powershell tool, not bash/);
  assert.match(prompt, /Start-Process -PassThru/);
  assert.match(prompt, /Stop-Process -Id <pid>/);
  assert.doesNotMatch(prompt, /nohup|kill <pid>|tail\/head/);
  assert.equal(withPlatformGuidance(LOCAL_PROMPT, "darwin"), LOCAL_PROMPT);
});

/** Tool calls the echo extension executed, shared per session. */
const echoCalls = [];

/** A minimal pi extension with one tool, so the agent loop can perform a real round trip. */
function echoExtension(pi) {
  pi.registerTool({
    name: "echo",
    label: "Echo",
    description: "Returns its input text unchanged.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(_toolCallId, params) {
      echoCalls.push(params.text);
      return { content: [{ type: "text", text: `echo: ${params.text}` }], details: {} };
    },
  });
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

/** Records method/path/auth headers/body of every request, then answers from the script: entry i
 * answers request i+1; beyond the script the last entry repeats, so unexpected extra turns still
 * get a valid response instead of hanging the loop. */
function scriptedServer(script) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        body = { raw };
      }
      requests.push({
        method: req.method,
        path: new URL(req.url, "http://127.0.0.1").pathname,
        authorization: req.headers.authorization ?? null,
        xApiKey: req.headers["x-api-key"] ?? null,
        anthropicVersion: req.headers["anthropic-version"] ?? null,
        body,
      });
      const turn = script[Math.min(requests.length - 1, script.length - 1)];
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.end(turn);
    });
  });
  return { server, requests };
}

// ---------------------------------------------------------------- OpenAI wire format

function openaiText(text) {
  const chunks = [
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
  ];
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

/** A reasoning-model reply: `reasoning_content` delta chunks before the content chunk, the wire
 *  shape DeepSeek-style endpoints stream and pi turns into thinking events. */
function openaiReasoningText(reasoning, text) {
  const chunk = (delta, finish_reason = null) =>
    ({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] });
  const chunks = [
    chunk({ role: "assistant", reasoning_content: reasoning }),
    chunk({ content: text }),
    { ...chunk({}, "stop"), usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 3 } } },
  ];
  return `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
}

function openaiToolCall(name, args) {
  const chunks = [
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-" + name, type: "function", function: { name, arguments: "" } }] }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
  ];
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

// ---------------------------------------------------------------- Anthropic wire format

function anthropicEvents(events) {
  return events.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

function anthropicText(text) {
  return anthropicEvents([
    { event: "message_start", data: { type: "message_start", message: { id: "msg_test", usage: { input_tokens: 10, output_tokens: 0 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: 10, output_tokens: 6 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);
}

function anthropicToolCall() {
  return anthropicEvents([
    { event: "message_start", data: { type: "message_start", message: { id: "msg_test", usage: { input_tokens: 10, output_tokens: 0 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_echo", name: "echo", input: {} } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ text: "帮我回声" }) } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { input_tokens: 10, output_tokens: 8 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);
}

// ---------------------------------------------------------------- session factory

const REPLY = { openai: "你好，普通回复", anthropic: "你好，Claude 回复" };

/** A valid PNG of the given size: one solid colour, 8-bit RGB, no interlace. */
function png(width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) raw[y * (width * 3 + 1)] = 0;
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Pixel size of a PNG, read from its IHDR chunk. */
function pngSize(buffer) {
  assert.equal(buffer.subarray(1, 4).toString("ascii"), "PNG", "the bytes are a PNG");
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
}

const TINY_PNG = png(2, 2);
const TINY_IMAGE = { type: "image", mimeType: "image/png", data: TINY_PNG.toString("base64") };

async function newSession({ api, authStyle, apiKey, script, providerId, input, extensions, tools = ["echo"] }) {
  const { server, requests } = scriptedServer(script);
  const baseUrl = await listen(server);
  // The OpenAI SDK appends /chat/completions to the base; Anthropic's appends /v1/messages.
  const providerBaseUrl = api === "openai-completions" ? `${baseUrl}/v1` : baseUrl;
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-e2e-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-e2e-cwd-"));
  const session = await createBrowserAgentSession({
    cwd,
    agentDir,
    provider: {
      id: providerId,
      name: "E2E Provider",
      model: "e2e-model",
      custom: {
        baseUrl: providerBaseUrl,
        api,
        ...(authStyle ? { authStyle } : {}),
        models: [{ id: "e2e-model", name: "E2E Model", ...(input ? { input } : {}) }],
      },
    },
    apiKey,
    systemPrompt: "You are a web browser agent.",
    extensions: extensions?.(cwd) ?? [echoExtension],
    tools,
  });
  return { session, requests, server, cwd, close: () => session.dispose() };
}

function checkCompletion(session, expected) {
  const last = session.messages.findLast((message) => message.role === "assistant");
  assert.ok(last, "an assistant message exists");
  assert.notEqual(last.stopReason, "error", `model call failed: ${last.errorMessage ?? ""}`);
  assert.equal(session.getLastAssistantText(), expected);
}

const openaiBase = { api: "openai-completions", providerId: "custom-openai-e2e" };
const anthropicBase = { api: "anthropic-messages", providerId: "custom-anthropic-e2e" };

test("openai-completions: correct path, Bearer auth and a streamed plain reply", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "sk-openai-e2e",
    script: [openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.openai);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].path, "/v1/chat/completions");
    assert.equal(requests[0].authorization, "Bearer sk-openai-e2e");
    assert.equal(requests[0].body.model, "e2e-model");
  } finally {
    close();
    server.close();
  }
});

test("openai-completions: one tool call runs the tool and the loop continues", async () => {
  const callsBefore = echoCalls.length;
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "sk-openai-e2e",
    script: [openaiToolCall("echo", { text: "帮我回声" }), openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("调用 echo 工具");
    checkCompletion(session, REPLY.openai);
    assert.deepEqual(echoCalls.slice(callsBefore), ["帮我回声"]);
    assert.equal(requests.length, 2, "the tool result triggers exactly one follow-up request");
    assert.equal(requests[0].path, "/v1/chat/completions");
    // The follow-up request carries the tool result back to the model.
    assert.ok(JSON.stringify(requests[1].body).includes("echo: 帮我回声"), "tool result reaches the provider");
    assert.equal(requests[0].authorization, "Bearer sk-openai-e2e");
  } finally {
    close();
    server.close();
  }
});

test("a scripted local session delivers a readable DOCX with headings, a table and sources", async () => {
  const path = "report/browser-engines.docx";
  const title = "Browser engines";
  const source = "https://example.test/engine-notes";
  const files = [];
  const { session, requests, close, server, cwd } = await newSession({
    ...openaiBase,
    apiKey: "docx-test-key",
    extensions: (workspaceDir) => [createDeliverableTools({ workspaceDir, onFile: (file) => files.push(file) })],
    tools: ["create_docx"],
    script: [openaiToolCall("create_docx", { path, title, blocks: [
      { type: "heading", level: 1, text: "Blink" },
      { type: "table", header: ["Engine", "Maintainer"], rows: [["Blink", "Chromium"]] },
      { type: "heading", level: 1, text: "Sources" },
      { type: "bullets", items: [source] },
    ] }), openaiText("DONE")],
  });
  try {
    await session.prompt("Write a Word report from the supplied notes.");
    checkCompletion(session, "DONE");
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[1].body.messages), /docx written to/);
    const target = join(cwd, path);
    assert.deepEqual(files, [target]);
    // Resolve the ZIP reader that the DOCX writer already depends on.
    const agentRequire = createRequire(new URL("../packages/agent-core/package.json", import.meta.url));
    const { unzipSync, strFromU8 } = createRequire(agentRequire.resolve("docx"))("fflate");
    const xml = strFromU8(unzipSync(readFileSync(target))["word/document.xml"]);
    assert.match(xml, /<w:tbl>/);
    for (const text of [title, "Blink", "Maintainer", "Chromium", "Sources", source]) assert.ok(xml.includes(text), text);
  } finally {
    close();
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

/** Pins pi's thinking contract for reasoning_content endpoints: the same events and message
 *  blocks worker.ts forwards (thinking_delta while streaming, one thinking block when done), so a
 *  pi upgrade that drops them fails here instead of silently losing 思考过程. */
test("openai-completions: reasoning_content streams thinking_delta and lands as a thinking block", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "sk-openai-e2e",
    script: [openaiReasoningText("先想清楚再回答", REPLY.openai)],
  });
  const thinkingDeltas = [];
  session.subscribe((e) => {
    if (e.type === "message_update" && e.assistantMessageEvent?.type === "thinking_delta") {
      thinkingDeltas.push(e.assistantMessageEvent.delta);
    }
  });
  try {
    await session.prompt("带思考回答");
    checkCompletion(session, REPLY.openai);
    assert.equal(thinkingDeltas.join(""), "先想清楚再回答", "thinking streams as thinking_delta events");
    const last = session.messages.findLast((message) => message.role === "assistant");
    const thinking = last.content.filter((block) => block.type === "thinking");
    assert.equal(thinking.length, 1, "one thinking block sits beside the text block");
    assert.equal(thinking[0].thinking, "先想清楚再回答");
    assert.equal(requests.length, 1);
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: default auth sends x-api-key (and no Authorization) on /v1/messages", async () => {
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    apiKey: "ant-key-e2e",
    script: [anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.anthropic);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].path, "/v1/messages");
    assert.equal(requests[0].xApiKey, "ant-key-e2e");
    assert.equal(requests[0].authorization, null);
    assert.equal(requests[0].anthropicVersion, "2023-06-01");
    assert.equal(requests[0].body.model, "e2e-model");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: one tool call runs the tool and the loop continues", async () => {
  const callsBefore = echoCalls.length;
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    apiKey: "ant-key-e2e",
    script: [anthropicToolCall(), anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("调用 echo 工具");
    checkCompletion(session, REPLY.anthropic);
    assert.deepEqual(echoCalls.slice(callsBefore), ["帮我回声"]);
    assert.equal(requests.length, 2, "the tool result triggers exactly one follow-up request");
    assert.equal(requests[0].path, "/v1/messages");
    assert.ok(JSON.stringify(requests[1].body).includes("echo: 帮我回声"), "tool result reaches the provider");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: bearer authStyle sends Authorization: Bearer", async () => {
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    authStyle: "bearer",
    apiKey: "ant-bearer-e2e",
    script: [anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.anthropic);
    // Bearer gateways need Authorization; pi's client may additionally attach the key as x-api-key,
    // so only the required header is asserted here.
    assert.equal(requests[0].authorization, "Bearer ant-bearer-e2e");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: a keyless local endpoint works without Authorization", async () => {
  // Regression: registration used to set authHeader (Bearer) unconditionally for bearer-style
  // providers, and pi rejects authHeader without a key ("requires a resolved API key"). A keyless
  // endpoint now resolves and the request carries no Authorization header.
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    authStyle: "bearer",
    apiKey: "",
    script: [anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.anthropic);
    assert.equal(requests.length, 1, "the request actually reaches the endpoint");
    assert.equal(requests[0].authorization, null, "no Authorization header without a key");
  } finally {
    close();
    server.close();
  }
});

test("openai-completions: a keyless local endpoint also completes", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "",
    script: [openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.openai);
    assert.equal(requests.length, 1, "the request actually reaches the endpoint");
  } finally {
    close();
    server.close();
  }
});

// ---------------------------------------------------------------- pasted images

/** The user message of the first request, whatever wire format the provider uses. */
function firstUserContent(request) {
  const message = request.body.messages.find((entry) => entry.role === "user");
  return typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
}

test("openai-completions: a pasted image reaches the provider as an image_url data block", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "sk-openai-e2e",
    script: [openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("这张图是什么颜色？", { images: [TINY_IMAGE] });
    checkCompletion(session, REPLY.openai);
    const content = firstUserContent(requests[0]);
    assert.equal(content.find((block) => block.type === "text")?.text, "这张图是什么颜色？", "the typed text is sent unchanged");
    const image = content.find((block) => block.type === "image_url");
    assert.ok(image, "the image is an image_url block");
    assert.match(image.image_url.url, /^data:image\/png;base64,/);
    assert.deepEqual(pngSize(Buffer.from(image.image_url.url.split(",")[1], "base64")), [2, 2], "a small image is sent as is");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: a pasted image reaches the provider as a base64 image block", async () => {
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    apiKey: "ant-key-e2e",
    script: [anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("这张图是什么颜色？", { images: [TINY_IMAGE] });
    checkCompletion(session, REPLY.anthropic);
    const content = firstUserContent(requests[0]);
    const image = content.find((block) => block.type === "image");
    assert.ok(image, "the image is an image block");
    assert.equal(image.source.type, "base64");
    assert.equal(image.source.media_type, "image/png");
    assert.equal(image.source.data, TINY_IMAGE.data, "a small image is sent byte for byte");
  } finally {
    close();
    server.close();
  }
});

test("an oversized image is downscaled before it is sent, with a size note in the text", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "sk-openai-e2e",
    script: [openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("这张图是什么颜色？", { images: [{ type: "image", mimeType: "image/png", data: png(2400, 2400).toString("base64") }] });
    checkCompletion(session, REPLY.openai);
    const content = firstUserContent(requests[0]);
    const image = content.find((block) => block.type === "image_url");
    assert.ok(image, "the image still reaches the provider");
    assert.deepEqual(pngSize(Buffer.from(image.image_url.url.split(",")[1], "base64")), [2000, 2000], "pi caps the long edge at 2000 px");
    assert.match(content.find((block) => block.type === "text")?.text ?? "", /original 2400x2400, displayed at 2000x2000/, "the model is told about the scaling");
  } finally {
    close();
    server.close();
  }
});

test("a text-only model receives a placeholder instead of the image, which is why the composer checks the model", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    input: ["text"],
    apiKey: "sk-openai-e2e",
    script: [openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("这张图是什么颜色？", { images: [TINY_IMAGE] });
    checkCompletion(session, REPLY.openai);
    const content = firstUserContent(requests[0]);
    assert.equal(content.some((block) => block.type === "image_url"), false, "no image block is sent");
    assert.ok(content.some((block) => block.type === "text" && block.text.includes("image omitted")), "pi-ai names the omission");
  } finally {
    close();
    server.close();
  }
});
