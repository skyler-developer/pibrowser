// Translation batch tests against a local OpenAI-compatible endpoint (no real provider is contacted):
// a normal batch, fenced and wrapped replies, the one repair attempt on a wrong-length array, a repair
// that fails again, cancellation before and after the answer, the timeout, unconfigured providers and
// models, a malformed message, and the key never reaching the result. Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);
const { partialTranslationStrings, translateBatch } = await import("../packages/agent-core/src/translate.ts");
const { translationSegments } = await import("../apps/desktop/src/shared/translation.ts");

const KEY = "sk-test-translate-key";

/** One scripted endpoint: each request pops the next reply from `script`. */
function fakeModel() {
  const requests = [];
  const script = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push({ headers: req.headers, url: req.url, body });
    // No scripted reply: the request hangs until the client gives up (cancel or timeout).
    script.shift()?.(res, body);
  });
  return { server, requests, script };
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

/** Streams `text` as chat-completion chunks, then `finish`. */
function say(text, finish = "stop") {
  return (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finishReason = null) =>
      `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "translator", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
    res.write(chunk({ role: "assistant", content: "" }));
    res.write(chunk({ content: text }));
    res.write(chunk({}, finish));
    res.write("data: [DONE]\n\n");
    res.end();
  };
}

function settings(baseUrl) {
  return {
    provider: {
      id: "custom-fake",
      name: "Fake",
      baseUrl: `${baseUrl}/v1`,
      api: "openai-completions",
      model: "translator",
      custom: {
        baseUrl: `${baseUrl}/v1`,
        api: "openai-completions",
        models: [{ id: "translator", name: "Translator" }, { id: "translator-2", name: "Translator 2" }],
      },
    },
    apiKey: KEY,
    workspaceDir: "/unused",
    blockedSites: [],
  };
}

const PAGE = { title: "Example Domain", url: "https://example.com/" };
const ITEMS = ["Hello world", "Second paragraph"];
const BATCH = { type: "translate.batch", requestId: "r1", targetLanguage: "Simplified Chinese", page: PAGE, items: ITEMS };

async function withModel(run) {
  const fake = fakeModel();
  const base = await listen(fake.server);
  try {
    return await run(fake, settings(base));
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
  }
}

test("a normal batch returns one translation per item, in order, after one model call", async () => {
  await withModel(async (fake, config) => {
    fake.script.push(say(JSON.stringify(["你好，世界", "第二段"])));
    const result = await translateBatch(BATCH, { settings: config });
    assert.deepEqual(result, { type: "translate.batch.result", requestId: "r1", ok: true, translations: ["你好，世界", "第二段"] });
    assert.equal(fake.requests.length, 1);
    const { body, headers } = fake.requests[0];
    assert.equal(body.model, "translator");
    assert.equal(headers.authorization, `Bearer ${KEY}`);
    const [system, user] = body.messages;
    assert.equal(system.role, "system");
    assert.match(system.content, /JSON array/u);
    assert.match(system.content, /nothing else/u);
    assert.equal(user.role, "user");
    assert.match(user.content, /into Simplified Chinese/u);
    assert.ok(user.content.includes(JSON.stringify(PAGE)));
    assert.ok(user.content.includes(JSON.stringify(ITEMS)));
    // No tools and no files are part of a translation request.
    assert.equal(body.tools, undefined);
  });
});

test("quick translation publishes model deltas before the sentence pairs settle", async () => {
  await withModel(async (fake, config) => {
    let finish;
    fake.script.push((res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, finishReason = null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "translator", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      res.write(chunk({ role: "assistant", content: "" }));
      res.write(chunk({ content: '["Prem' }));
      finish = () => res.end(chunk({ content: 'ier.","Deuxième."]' }) + chunk({}, "stop") + "data: [DONE]\n\n");
      res.on("close", () => { finish = undefined; });
    });
    const progress = [];
    const result = await translateBatch({ ...BATCH, sourceLanguage: "English", targetLanguage: "French", stream: true }, {
      settings: config,
      timeoutMs: 3000,
      onProgress: (translations) => {
        progress.push(translations);
        if (translations[0] === "Prem") finish?.();
      },
    });
    assert.deepEqual(progress.at(1), ["Prem"], JSON.stringify(result));
    assert.deepEqual(result.translations, ["Premier.", "Deuxième."]);
    assert.match(fake.requests[0].body.messages[1].content, /from English into French/);
  });
});

test("partial arrays decode escaped strings and leave incomplete escapes for the next delta", () => {
  assert.deepEqual(partialTranslationStrings('  ```json\n["a\\nquote: \\\"", "b\\u12'), ['a\nquote: "', "b"]);
  assert.deepEqual(partialTranslationStrings('["", "下一句'), ["", "下一句"]);
  assert.deepEqual(partialTranslationStrings("Let me translate"), []);
});

test("sentence offsets preserve UTF-16 text selections and paragraph whitespace", () => {
  const input = "  The first sample 🙂.\n\nThe second sentence.";
  const segments = translationSegments(input, "en");
  assert.deepEqual(segments.map(({ start, end }) => input.slice(start, end)), ["The first sample 🙂.", "The second sentence."]);
  assert.equal(input.slice(segments[0].end, segments[1].start), "\n\n");
});

test("code fences and text around the array are tolerated", async () => {
  await withModel(async (fake, config) => {
    fake.script.push(say("```json\n[\"你好，世界\", \"第二段\"]\n```"));
    const fenced = await translateBatch(BATCH, { settings: config });
    assert.equal(fenced.ok, true);
    assert.deepEqual(fenced.translations, ["你好，世界", "第二段"]);

    fake.script.push(say('Here is the translation:\n["你好，世界", "第二段"]\nDone.'));
    const wrapped = await translateBatch(BATCH, { settings: config });
    assert.equal(wrapped.ok, true);
    assert.deepEqual(wrapped.translations, ["你好，世界", "第二段"]);
  });
});

test("a wrong-length reply is repaired once with a prompt that names the problem", async () => {
  await withModel(async (fake, config) => {
    fake.script.push(say(JSON.stringify(["只有一条"])));
    fake.script.push(say(JSON.stringify(["你好，世界", "第二段"])));
    const result = await translateBatch(BATCH, { settings: config });
    assert.equal(result.ok, true);
    assert.deepEqual(result.translations, ["你好，世界", "第二段"]);
    assert.equal(fake.requests.length, 2);
    const repair = fake.requests[1].body.messages.at(-1).content;
    assert.match(repair, /could not be used/u);
    assert.match(repair, /1 entries but the input has 2/u);
    assert.match(repair, /exactly 2 strings/u);
    assert.ok(repair.includes("只有一条"));
    assert.ok(repair.includes(JSON.stringify(ITEMS)));
  });
});

test("a reply that is still unusable after the repair fails the batch without a third call", async () => {
  await withModel(async (fake, config) => {
    fake.script.push(say("I cannot translate this."));
    fake.script.push(say(JSON.stringify(["一", 2])));
    const result = await translateBatch(BATCH, { settings: config });
    assert.equal(fake.requests.length, 2);
    assert.equal(result.type, "translate.batch.result");
    assert.equal(result.requestId, "r1");
    assert.equal(result.ok, false);
    assert.match(result.error, /无法使用/u);
    assert.match(result.error, /not a JSON array of strings/u);
    assert.equal(result.translations, undefined);
  });
});

test("a cancelled batch answers cancelled once the model call returns", async () => {
  await withModel(async (fake, config) => {
    const controller = new AbortController();
    // The endpoint never answers; the cancel ends the call from this side.
    const pending = translateBatch(BATCH, { settings: config, signal: controller.signal });
    while (fake.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.error, "cancelled");
  });
});

test("a cancel after the answer is ignored", async () => {
  await withModel(async (fake, config) => {
    fake.script.push(say(JSON.stringify(["你好，世界", "第二段"])));
    const controller = new AbortController();
    const result = await translateBatch(BATCH, { settings: config, signal: controller.signal });
    controller.abort();
    assert.equal(result.ok, true);
  });
});

test("a batch that gets no answer in time times out", async () => {
  await withModel(async (_fake, config) => {
    const result = await translateBatch(BATCH, { settings: config, timeoutMs: 200 });
    assert.equal(result.ok, false);
    assert.match(result.error, /超时/u);
  });
});

test("a provider error fails the batch without a repair attempt and without the key", async () => {
  await withModel(async (fake, config) => {
    fake.script.push((res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }));
    });
    const result = await translateBatch(BATCH, { settings: config });
    assert.equal(fake.requests.length, 1);
    assert.equal(result.ok, false);
    assert.match(result.error, /模型请求失败/u);
    assert.ok(!JSON.stringify(result).includes(KEY));
  });
});

test("translation setup and model failures follow the requested UI language", async () => {
  await withModel(async (fake, config) => {
    const malformed = await translateBatch({ ...BATCH, uiLanguage: "en", items: "not an array" }, { settings: config });
    assert.deepEqual(malformed, { type: "translate.batch.result", requestId: "r1", ok: false, error: "Invalid translation request" });

    const malformedJapanese = await translateBatch({ ...BATCH, uiLanguage: "ja", items: "not an array" }, { settings: config });
    assert.equal(malformedJapanese.ok, false);
    if (!malformedJapanese.ok) {
      assert.notEqual(malformedJapanese.error, "Invalid translation request");
      assert.notEqual(malformedJapanese.error, "翻译请求格式无效");
    }

    const noProvider = await translateBatch({ ...BATCH, uiLanguage: "en" }, { settings: { ...config, provider: { id: "", name: "", model: "" } } });
    assert.match(noProvider.error, /^No model is configured/u);

    const noKey = await translateBatch({ ...BATCH, uiLanguage: "en" }, { settings: { ...config, apiKey: "", provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" } } });
    assert.equal(noKey.error, "No API key is configured. Enter one in Settings first.");

    const unknown = await translateBatch({ ...BATCH, uiLanguage: "en", modelId: "no-such-model" }, { settings: config });
    assert.match(unknown.error, /^Translation failed: Model no-such-model is not in provider custom-fake's model list/u);

    fake.script.push((res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }));
    });
    const failed = await translateBatch({ ...BATCH, uiLanguage: "en" }, { settings: config });
    assert.match(failed.error, /^Model request failed: .*Incorrect API key provided: \[redacted\]/u);
    assert.ok(!JSON.stringify(failed).includes(KEY));
  });
});

test("an empty batch succeeds without a model call", async () => {
  await withModel(async (fake, config) => {
    const result = await translateBatch({ ...BATCH, items: [] }, { settings: config });
    assert.deepEqual(result, { type: "translate.batch.result", requestId: "r1", ok: true, translations: [] });
    assert.equal(fake.requests.length, 0);
  });
});

test("provider and model overrides resolve against the configured provider", async () => {
  await withModel(async (fake, config) => {
    fake.script.push(say(JSON.stringify(["你好，世界", "第二段"])));
    const other = await translateBatch({ ...BATCH, modelId: "translator-2" }, { settings: config });
    assert.equal(other.ok, true);
    assert.equal(fake.requests[0].body.model, "translator-2");

    const unknown = await translateBatch({ ...BATCH, modelId: "no-such-model" }, { settings: config });
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /no-such-model 不在提供商 custom-fake 的模型列表中/u);
    assert.equal(fake.requests.length, 1);

    const elsewhere = await translateBatch({ ...BATCH, providerId: "deepseek" }, { settings: config });
    assert.equal(elsewhere.ok, false);
    assert.match(elsewhere.error, /未配置 API Key/u);
    assert.equal(fake.requests.length, 1);
  });
});

test("an unconfigured provider or key fails before any request", async () => {
  await withModel(async (fake, config) => {
    // A built-in provider has no keyless mode; only custom endpoints may run without one.
    const noKey = await translateBatch(BATCH, { settings: { ...config, apiKey: "", provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" } } });
    assert.equal(noKey.ok, false);
    assert.match(noKey.error, /尚未配置 API Key/u);

    const noProvider = await translateBatch(BATCH, { settings: { ...config, provider: { id: "", name: "", model: "" } } });
    assert.equal(noProvider.ok, false);
    assert.match(noProvider.error, /尚未配置模型/u);
    assert.equal(fake.requests.length, 0);
  });
});

test("a malformed batch is refused with the request id when there is one", async () => {
  const config = { provider: { id: "", name: "", model: "" }, apiKey: "", workspaceDir: "", blockedSites: [] };
  const noItems = await translateBatch({ ...BATCH, items: "not an array" }, { settings: config });
  assert.deepEqual(noItems, { type: "translate.batch.result", requestId: "r1", ok: false, error: "翻译请求格式无效" });
  const mixed = await translateBatch({ ...BATCH, items: ["ok", 3] }, { settings: config });
  assert.equal(mixed.ok, false);
  const noLanguage = await translateBatch({ ...BATCH, targetLanguage: " " }, { settings: config });
  assert.equal(noLanguage.ok, false);
  const noId = await translateBatch({ ...BATCH, requestId: undefined }, { settings: config });
  assert.equal(noId.requestId, "");
  assert.equal(noId.ok, false);
});
