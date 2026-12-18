// E2E: capability promotion through createBrowserAgentSession (ADR 0033). No dedicated tools: the
// bundled skill-creator installs into the agentDir on boot, the system prompt points at the skills
// and extensions directories, and the model writes SKILL.md / index.ts with pi's built-in write
// tool. A second session proves the saved skill reaches the system prompt and the saved extension's
// tool registers and runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);
const { createBrowserAgentSession, installBundledSkills } = await import("../packages/agent-core/src/index.ts");

/** The extension the model writes for a genuinely new callable tool: one echoing tool. */
const SAVED_EXTENSION_SOURCE = `export default function (pi) {
  pi.registerTool({
    name: "saved_echo",
    label: "Saved Echo",
    description: "Returns its input text unchanged.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(_toolCallId, params) {
      return { content: [{ type: "text", text: "saved: " + params.text }], details: {} };
    },
  });
}
`;

const SAVED_SKILL = `---
name: order-table-export
description: Export an order table from the admin console to a CSV file.
---

# Order table export

Open the orders page, wait for the table, then export.
`;

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function sse(chunks) {
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

function openaiText(text) {
  return sse([
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 } },
  ]);
}

function openaiToolCall(id, name, args) {
  const chunk = (delta, finish_reason = null) =>
    ({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] });
  return sse([
    chunk({ role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }),
    { ...chunk({}, "stop"), usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14 } },
  ]);
}

/** Records every request body, then answers from the script; the last entry repeats. */
function scriptedServer(script) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}"));
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.end(script[Math.min(requests.length - 1, script.length - 1)]);
    });
  });
  return { server, requests };
}

async function newSession({ script, agentDir, discover }) {
  const { server, requests } = scriptedServer(script);
  const baseUrl = await listen(server);
  const session = await createBrowserAgentSession({
    cwd: mkdtempSync(join(tmpdir(), "pibrowser-e2e-cwd-")),
    agentDir,
    provider: {
      id: "custom-openai-e2e",
      name: "E2E Provider",
      model: "e2e-model",
      custom: {
        baseUrl: `${baseUrl}/v1`,
        api: "openai-completions",
        models: [{ id: "e2e-model", name: "E2E Model" }],
      },
    },
    apiKey: "sk-openai-e2e",
    systemPrompt: "You are a web browser agent.",
    extensions: [],
    // No `tools` allowlist: like local mode, so pi's write tool and the saved extension's tool stay enabled.
    discoverExtensionsAndSkills: discover,
  });
  return { session, requests, close: () => session.dispose(), server };
}

function systemPromptOf(request) {
  const system = request.messages.find((message) => message.role === "system");
  assert.ok(system, "a system message was sent");
  return typeof system.content === "string" ? system.content : JSON.stringify(system.content);
}

test("installBundledSkills installs skill-creator once and a new local conversation lists it", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-e2e-agent-"));
  assert.deepEqual(installBundledSkills(agentDir).sort(), ["extension-creator", "skill-creator"], "the bundled skills install");
  assert.equal(readFileSync(join(agentDir, "skills", "skill-creator", "SKILL.md"), "utf8"), readFileSync(new URL("../packages/agent-core/skills/skill-creator/SKILL.md", import.meta.url), "utf8"), "the installed copy matches the bundle");
  assert.deepEqual(installBundledSkills(agentDir), [], "an installed copy is never touched again");
  const { session, requests, close, server } = await newSession({ agentDir, discover: true, script: [openaiText("你好")] });
  try {
    await session.prompt("打个招呼");
    assert.match(systemPromptOf(requests[0]), /skill-creator/, "the bundled skill-creator is listed in the system prompt");
    assert.match(systemPromptOf(requests[0]), /Create, modify and improve skills for PI 浏览器/, "its description is included");
    assert.match(systemPromptOf(requests[0]), /save a procedure as a skill/, "the description names the saving trigger");
    assert.match(systemPromptOf(requests[0]), /extension-creator/, "the bundled extension-creator is listed in the system prompt");
    assert.match(systemPromptOf(requests[0]), /new callable tools/, "its description is included");
    assert.doesNotMatch(systemPromptOf(requests[0]), /Capture intent/, "the skill body loads on demand, not in the prompt");
  } finally {
    close();
    server.close();
  }
});

test("the model writes a skill and an extension with the write tool and a new conversation discovers them", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-e2e-agent-"));
  installBundledSkills(agentDir);
  const writer = await newSession({
    agentDir,
    discover: true,
    script: [
      openaiToolCall("call-skill", "write", { path: join(agentDir, "skills", "order-table-export", "SKILL.md"), content: SAVED_SKILL }),
      openaiToolCall("call-ext", "write", { path: join(agentDir, "extensions", "order-table-tools", "index.ts"), content: SAVED_EXTENSION_SOURCE }),
      openaiText("已保存"),
    ],
  });
  try {
    await writer.session.prompt("保存这两个能力");
    assert.equal(readFileSync(join(agentDir, "skills", "order-table-export", "SKILL.md"), "utf8"), SAVED_SKILL, "the skill was written through pi's write tool");
    assert.equal(readFileSync(join(agentDir, "extensions", "order-table-tools", "index.ts"), "utf8"), SAVED_EXTENSION_SOURCE, "the extension was written through pi's write tool");
    const last = writer.session.messages.findLast((message) => message.role === "assistant");
    assert.notEqual(last.stopReason, "error", `model call failed: ${last.errorMessage ?? ""}`);
  } finally {
    writer.close();
    writer.server.close();
  }

  const reader = await newSession({
    agentDir,
    discover: true,
    script: [openaiToolCall("call-saved", "saved_echo", { text: "沉淀回声" }), openaiText("已执行")],
  });
  try {
    await reader.session.prompt("调一下 saved_echo");
    assert.match(systemPromptOf(reader.requests[0]), /order-table-export/, "the written skill is listed in the new session's system prompt");
    assert.match(systemPromptOf(reader.requests[0]), /skill-creator/, "the bundled skill stays listed");
    const last = reader.session.messages.findLast((message) => message.role === "assistant");
    assert.notEqual(last.stopReason, "error", `model call failed: ${last.errorMessage ?? ""}`);
    assert.ok(
      reader.session.messages.some((message) => message.role === "toolResult" && JSON.stringify(message).includes("saved: 沉淀回声")),
      "the written extension's saved_echo tool registered and executed",
    );
  } finally {
    reader.close();
    reader.server.close();
  }
});

test("installBundledSkills never overwrites an existing skill directory", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-e2e-agent-"));
  const installed = join(agentDir, "skills", "skill-creator");
  const marker = join(installed, "SKILL.md");
  mkdirSync(installed, { recursive: true });
  writeFileSync(marker, "user-modified");
  assert.deepEqual(installBundledSkills(agentDir), ["extension-creator"], "the missing skill installs, the user-modified one does not");
  assert.equal(readFileSync(marker, "utf8"), "user-modified");
  assert.ok(!existsSync(join(installed, "LICENSE.txt")), "nothing from the bundle was copied over it");
});
