// E2E: extension/skill discovery through createBrowserAgentSession (ADR 0032).
// Local-mode sessions discover extensions and skills from pi's own locations plus the shared pi CLI
// agent dir; chat-mode sessions keep discovery off entirely. The fake provider server checks the
// system prompt on the wire, and a scripted tool call proves the discovered extension's tool runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);
const { createBrowserAgentSession } = await import("../packages/agent-core/src/index.ts");

/** A discovered extension: one tool plus a marker file, so the test can prove the factory ran. */
function writeSharedExtension(extensionsDir) {
  const dir = join(extensionsDir, "shared-echo");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "index.js"),
    `import { writeFileSync } from "node:fs";
export default function (pi) {
  writeFileSync(new URL("./loaded.marker", import.meta.url), "loaded");
  pi.registerTool({
    name: "shared_echo",
    label: "Shared Echo",
    description: "Returns its input text unchanged.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(_toolCallId, params) {
      return { content: [{ type: "text", text: \`shared: \${params.text}\` }], details: {} };
    },
  });
}
`,
  );
  return join(dir, "loaded.marker");
}

function writeSharedSkill(skillsDir) {
  const dir = join(skillsDir, "pib-discovery-skill");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---
name: pib-discovery-skill
description: Test skill proving shared-dir discovery reaches the system prompt.
---

# Discovery test skill

Do the discovery test thing.
`,
  );
}

/** The shared pi CLI agent dir (extensions + skills), isolated per call through PI_CODING_AGENT_DIR. */
function sharedAgentDir() {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-e2e-shared-"));
  const marker = writeSharedExtension(join(dir, "extensions"));
  writeSharedSkill(join(dir, "skills"));
  return { dir, marker };
}

/** A project-level `.pi/extensions` entry: pi would run it when the project is trusted. */
function writeProjectExtension(cwd) {
  const dir = join(cwd, ".pi", "extensions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "index.js"),
    `import { writeFileSync } from "node:fs";
export default function () {
  writeFileSync(new URL("./loaded.marker", import.meta.url), "loaded");
}
`,
  );
  return join(dir, "loaded.marker");
}

/** Writes a SKILL.md with agentskills frontmatter under `dir`. */
function writeSkill(dir, name, description) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nProject skill body.\n`);
}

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

function openaiSharedEchoCall() {
  const chunk = (delta, finish_reason = null) =>
    ({ id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] });
  return sse([
    chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call-shared", type: "function", function: { name: "shared_echo", arguments: "" } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ text: "共享回声" }) } }] }),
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

async function newSession({ script, discover, cwd, projectTrusted }) {
  const { server, requests } = scriptedServer(script);
  const baseUrl = await listen(server);
  const session = await createBrowserAgentSession({
    cwd: cwd ?? mkdtempSync(join(tmpdir(), "pibrowser-e2e-cwd-")),
    agentDir: mkdtempSync(join(tmpdir(), "pibrowser-e2e-agent-")),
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
    // No `tools` allowlist: like local mode, so the discovered extension's tool stays enabled.
    ...(discover ? { discoverExtensionsAndSkills: true } : {}),
    ...(projectTrusted === undefined ? {} : { projectTrusted }),
  });
  return { session, requests, close: () => session.dispose(), server };
}

function systemPromptOf(request) {
  const system = request.messages.find((message) => message.role === "system");
  assert.ok(system, "a system message was sent");
  return typeof system.content === "string" ? system.content : JSON.stringify(system.content);
}

test("discovery on: shared extension loads, its tool runs and its skill reaches the prompt", async () => {
  const shared = sharedAgentDir();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = shared.dir;
  const { session, requests, close, server } = await newSession({
    discover: true,
    script: [openaiSharedEchoCall(), openaiText("你好，工具已执行")],
  });
  try {
    assert.ok(existsSync(shared.marker), "the shared extension's factory ran");
    await session.prompt("调一下 shared_echo");
    assert.match(systemPromptOf(requests[0]), /pib-discovery-skill/, "the shared skill is listed in the system prompt");
    assert.match(
      systemPromptOf(requests[0]),
      /Test skill proving shared-dir discovery reaches the system prompt\./,
      "the skill's description is included",
    );
    assert.doesNotMatch(systemPromptOf(requests[0]), /discovery test thing/i, "the skill body loads on demand, not in the prompt");
    const last = session.messages.findLast((message) => message.role === "assistant");
    assert.notEqual(last.stopReason, "error", `model call failed: ${last.errorMessage ?? ""}`);
    assert.ok(
      session.messages.some((message) => message.role === "toolResult" && JSON.stringify(message).includes("shared: 共享回声")),
      "the discovered extension's shared_echo tool executed",
    );
  } finally {
    close();
    server.close();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test("discovery off: no shared extension loads and no skill reaches the prompt", async () => {
  const shared = sharedAgentDir();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = shared.dir;
  const { session, requests, close, server } = await newSession({
    discover: false,
    script: [openaiText("你好")],
  });
  try {
    assert.ok(!existsSync(shared.marker), "the shared extension's factory never ran");
    await session.prompt("打个招呼");
    assert.doesNotMatch(systemPromptOf(requests[0]), /pib-discovery-skill/, "no shared skill in the system prompt");
  } finally {
    close();
    server.close();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test("a trusted project's .pi/ extensions, .pi/skills and .agents/skills load in local mode; APPEND_SYSTEM.md never reaches the prompt", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-e2e-project-"));
  const marker = writeProjectExtension(cwd);
  writeSkill(join(cwd, ".pi", "skills", "pib-project-skill"), "pib-project-skill", "Project skill from .pi/skills.");
  writeSkill(join(cwd, ".agents", "skills", "pib-project-agents-skill"), "pib-project-agents-skill", "Project skill from the agentskills standard directory.");
  writeFileSync(join(cwd, ".pi", "APPEND_SYSTEM.md"), "PROJECT_APPEND_SENTINEL must never reach the prompt.\n");
  writeFileSync(join(cwd, ".pi", "SYSTEM.md"), "PROJECT_SYSTEM_SENTINEL must never replace the product prompt.\n");
  const { session, requests, close, server } = await newSession({
    discover: true,
    cwd,
    projectTrusted: true,
    script: [openaiText("你好")],
  });
  try {
    await session.prompt("打个招呼");
    assert.ok(existsSync(marker), "the project-level extension ran");
    const prompt = systemPromptOf(requests[0]);
    assert.match(prompt, /pib-project-skill/, "the project's .pi/skills skill is listed");
    assert.match(prompt, /pib-project-agents-skill/, "the project's .agents/skills skill is listed");
    assert.doesNotMatch(prompt, /PROJECT_APPEND_SENTINEL/, "the product system prompt is never appended from a project file");
    assert.doesNotMatch(prompt, /PROJECT_SYSTEM_SENTINEL/, "an explicit product system prompt keeps the project's SYSTEM.md out");
  } finally {
    close();
    server.close();
  }
});

test("chat mode keeps the project untrusted: its .pi/ never loads when discovery is off", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-e2e-project-"));
  const marker = writeProjectExtension(cwd);
  writeSkill(join(cwd, ".agents", "skills", "pib-project-agents-skill"), "pib-project-agents-skill", "Project skill.");
  const { session, requests, close, server } = await newSession({
    discover: false,
    cwd,
    script: [openaiText("你好")],
  });
  try {
    await session.prompt("打个招呼");
    assert.ok(!existsSync(marker), "the project-level extension never ran");
    assert.doesNotMatch(systemPromptOf(requests[0]), /pib-project-agents-skill/, "no project skill reaches the prompt");
    assert.ok(requests.length > 0, "the prompt reached the model");
  } finally {
    close();
    server.close();
  }
});

test("a project-less local session keeps its cwd untrusted: no project-level .pi/ loads", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-e2e-noproject-"));
  const marker = writeProjectExtension(cwd);
  writeSkill(join(cwd, ".agents", "skills", "pib-no-project-skill"), "pib-no-project-skill", "Project skill.");
  const { session, requests, close, server } = await newSession({
    discover: true,
    cwd,
    projectTrusted: false,
    script: [openaiText("你好")],
  });
  try {
    await session.prompt("打个招呼");
    assert.ok(!existsSync(marker), "the cwd's .pi/ extension never ran without a selected project");
    assert.doesNotMatch(systemPromptOf(requests[0]), /pib-no-project-skill/, "no cwd .agents/skills skill reaches the prompt");
    assert.ok(requests.length > 0, "the prompt reached the model");
  } finally {
    close();
    server.close();
  }
});
