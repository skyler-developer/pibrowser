// Model-discovery tests against local HTTP servers: OpenAI and Anthropic list endpoints, both auth
// header styles, 401/404 responses, malformed payloads, timeouts, response and entry caps, URL
// validation, cancellation and key redaction. No real provider is contacted. Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { discoverModels } from "../packages/agent-core/src/model-discovery.ts";

/** Local servers to close in teardown; each test registers the one it created. */
const servers = [];

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

test("openai-completions: /models with Bearer auth, deduplicated ids", async () => {
  const server = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer sk-test-123") {
      res.statusCode = 401;
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ object: "list", data: [{ id: "m2" }, { id: "m1" }, { id: "m2" }, { not_id: true }] }));
  });
  servers.push(server);
  const base = await listen(server);
  const result = await discoverModels({ api: "openai-completions", baseUrl: `${base}/v1`, apiKey: "sk-test-123" });
  assert.deepEqual(result, { status: "ok", models: ["m2", "m1"] });
});

test("openai-completions: wrong key is unauthorized", async () => {
  const server = createServer((_req, res) => {
    res.statusCode = 403;
    res.end();
  });
  servers.push(server);
  const base = await listen(server);
  const result = await discoverModels({ api: "openai-completions", baseUrl: `${base}/v1`, apiKey: "sk-wrong" });
  assert.equal(result.status, "unauthorized");
  assert.ok(String(result.message).includes("403"));
  assert.ok(!String(result.message).includes("sk-wrong"));
});

test("anthropic-messages: /v1/models with x-api-key and anthropic-version", async () => {
  const server = createServer((req, res) => {
    if (req.headers["x-api-key"] !== "ant-key" || req.headers["anthropic-version"] !== "2023-06-01" || req.headers.authorization !== undefined) {
      res.statusCode = 401;
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "claude-x" }] }));
  });
  servers.push(server);
  const base = await listen(server);
  const result = await discoverModels({ api: "anthropic-messages", baseUrl: base, apiKey: "ant-key" });
  assert.deepEqual(result, { status: "ok", models: ["claude-x"] });
});

test("anthropic-messages: a base ending in /v1 is not given a second one", async () => {
  const server = createServer((req, res) => {
    if (req.url !== "/v1/models") {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.end(JSON.stringify({ data: [{ id: "claude-y" }] }));
  });
  servers.push(server);
  const base = await listen(server);
  const result = await discoverModels({ api: "anthropic-messages", baseUrl: `${base}/v1`, apiKey: "ant-key" });
  assert.deepEqual(result, { status: "ok", models: ["claude-y"] });
});

test("anthropic-messages: bearer authStyle sends Authorization instead of x-api-key", async () => {
  const server = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer ant-bearer" || req.headers["x-api-key"] !== undefined) {
      res.statusCode = 401;
      res.end();
      return;
    }
    res.end(JSON.stringify({ data: [{ id: "claude-z" }] }));
  });
  servers.push(server);
  const base = await listen(server);
  const result = await discoverModels({ api: "anthropic-messages", baseUrl: base, apiKey: "ant-bearer", authStyle: "bearer" });
  assert.deepEqual(result, { status: "ok", models: ["claude-z"] });
});

test("404 and 405 endpoints are unsupported, not errors", async () => {
  const server = createServer((req, res) => {
    res.statusCode = req.url === "/v1/models" ? 404 : 405;
    res.end();
  });
  servers.push(server);
  const base = await listen(server);
  const notFound = await discoverModels({ api: "openai-completions", baseUrl: `${base}/v1` });
  assert.equal(notFound.status, "unsupported");
  const notAllowed = await discoverModels({ api: "anthropic-messages", baseUrl: base });
  assert.equal(notAllowed.status, "unsupported");
});

test("malformed or empty payloads are invalid", async () => {
  const server = createServer((_req, res) => {
    res.end("this is not json");
  });
  servers.push(server);
  const badJson = await discoverModels({ api: "openai-completions", baseUrl: `${await listen(server)}/v1` });
  assert.equal(badJson.status, "invalid");

  const server2 = createServer((_req, res) => {
    res.end(JSON.stringify({ data: [{ not: "an id" }] }));
  });
  servers.push(server2);
  const emptyIds = await discoverModels({ api: "openai-completions", baseUrl: `${await listen(server2)}/v1` });
  assert.equal(emptyIds.status, "invalid");
});

test("a silent endpoint times out as network", async () => {
  const server = createServer(() => {
    // never responds
  });
  servers.push(server);
  const result = await discoverModels({ api: "openai-completions", baseUrl: `${await listen(server)}/v1` }, { timeoutMs: 150 });
  assert.equal(result.status, "network");
  assert.ok(result.message.includes("超时"));
});

test("response and entry caps are enforced", async () => {
  const server = createServer((_req, res) => {
    res.end("x".repeat(64 * 1024));
  });
  servers.push(server);
  const oversized = await discoverModels({ api: "openai-completions", baseUrl: `${await listen(server)}/v1` }, { maxBytes: 1024 });
  assert.equal(oversized.status, "invalid");
  assert.ok(String(oversized.message).includes("响应过大"));

  const many = Array.from({ length: 50 }, (_value, index) => ({ id: `m-${index}` }));
  const server2 = createServer((_req, res) => {
    res.end(JSON.stringify({ data: many }));
  });
  servers.push(server2);
  const tooMany = await discoverModels({ api: "openai-completions", baseUrl: `${await listen(server2)}/v1` }, { maxModels: 10 });
  assert.equal(tooMany.status, "invalid");
});

test("a mid-body read failure is network, not 'response too large'", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"data":[{"id":"m-1"}'));
          queueMicrotask(() => controller.error(new Error("read ECONNRESET")));
        },
      }),
    );
  try {
    const result = await discoverModels({ api: "openai-completions", baseUrl: "https://example.invalid/v1" });
    assert.equal(result.status, "network");
    assert.ok(result.message.includes("中断"));
    assert.ok(!result.message.includes("响应过大"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("base URLs must be http(s) without userinfo", async () => {
  const ftp = await discoverModels({ api: "openai-completions", baseUrl: "ftp://example.com/v1" });
  assert.equal(ftp.status, "invalid");
  const userinfo = await discoverModels({ api: "openai-completions", baseUrl: "https://user:pass@example.com/v1" });
  assert.equal(userinfo.status, "invalid");
  assert.ok(!String(userinfo.message).includes("pass"));
  const nonsense = await discoverModels({ api: "openai-completions", baseUrl: "not a url" });
  assert.equal(nonsense.status, "invalid");
  const unknownApi = await discoverModels({ api: "weird", baseUrl: "https://example.com" });
  assert.equal(unknownApi.status, "invalid");
});

test("a cancelled request reports network, and a fresh key never appears in a message", async () => {
  const controller = new AbortController();
  const server = createServer(() => {
    // never responds; the caller gives up first
  });
  servers.push(server);
  const base = await listen(server);
  const pending = discoverModels({ api: "openai-completions", baseUrl: `${base}/v1`, apiKey: "sk-secret-redacted" }, { signal: controller.signal });
  controller.abort();
  const result = await pending;
  assert.equal(result.status, "network");
  assert.ok(!JSON.stringify(result).includes("sk-secret-redacted"));
});

test("teardown: close local servers", async () => {
  for (const server of servers) await new Promise((resolve) => server.close(() => resolve()));
});
