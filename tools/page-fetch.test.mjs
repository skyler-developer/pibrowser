// Behavior tests for fetchPage: page-context GET, relative URLs, JSON/text/file results,
// artifact-only save paths, overwrite refusal, size limits and error semantics. Run: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { fetchPageFromBrowser, PAGE_FETCH_MAX_BYTES, parsePageFetchOptions } = await import("../packages/agent-core/src/page-fetch.ts");

async function fixture(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function artifactsDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "pib-fetch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A fake Playwright Page whose evaluate runs the serialized page function against Node's fetch. */
function fakePage(baseHref, calls = []) {
  return {
    async evaluate(fn, arg) {
      const previousDocument = globalThis.document;
      const previousFetch = globalThis.fetch;
      globalThis.document = { baseURI: baseHref };
      globalThis.fetch = (input, init) => {
        calls.push({ url: String(input), init });
        return previousFetch(input, init);
      };
      try {
        return await fn(arg);
      } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        globalThis.fetch = previousFetch;
      }
    },
  };
}

function vaultHandler(req, res) {
  if (req.url === "/dir/vault-note.txt") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("The vault code is SEALED-7788. Do not share this note.\n");
    return;
  }
  if (req.url === "/api/data.json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ vault: "SEALED-7788", count: 2 }));
    return;
  }
  if (req.url === "/bad.json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("not json");
    return;
  }
  if (req.url === "/note.bin") {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(Buffer.from([0, 1, 2, 253, 254, 255]));
    return;
  }
  if (req.url === "/redirect") {
    res.writeHead(302, { location: "/dir/vault-note.txt" });
    res.end();
    return;
  }
  if (req.url === "/missing") {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not here");
    return;
  }
  if (req.url === "/big") {
    res.writeHead(200, { "content-type": "text/plain", "content-length": "20" });
    res.end("x".repeat(20));
    return;
  }
  if (req.url === "/big-chunked") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("12345");
    res.end("67890");
    return;
  }
  if (req.url === "/no-content") {
    res.writeHead(204);
    res.end();
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("unknown");
}

test("fetchPage reads relative text through the page context with cookies and redirects", async (t) => {
  const base = await fixture(t, vaultHandler);
  const calls = [];
  const page = fakePage(`${base}/dir/page.html`, calls);
  const result = await fetchPageFromBrowser(page, "vault-note.txt", { as: "text" }, artifactsDir(t));
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.url, `${base}/dir/vault-note.txt`);
  assert.equal(result.text, "The vault code is SEALED-7788. Do not share this note.\n");
  assert.match(result.contentType, /^text\/plain/);
  assert.equal(result.bytes, Buffer.byteLength(result.text));
  assert.match(result.headers["content-type"] ?? "", /^text\/plain/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${base}/dir/vault-note.txt`);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.redirect, "follow");

  const redirected = await fetchPageFromBrowser(page, `${base}/redirect`, { as: "text" }, artifactsDir(t));
  assert.equal(redirected.ok, true);
  assert.equal(redirected.url, `${base}/dir/vault-note.txt`);
  assert.match(redirected.text ?? "", /SEALED-7788/);
});

test("fetchPage parses JSON and rejects invalid JSON", async (t) => {
  const base = await fixture(t, vaultHandler);
  const page = fakePage(`${base}/api/page.html`);
  const parsed = await fetchPageFromBrowser(page, "/api/data.json", { as: "json" }, artifactsDir(t));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.json, { vault: "SEALED-7788", count: 2 });
  assert.equal(parsed.text, undefined);
  await assert.rejects(
    () => fetchPageFromBrowser(page, "/bad.json", { as: "json" }, artifactsDir(t)),
    /not valid JSON/,
  );
});

test("fetchPage saves a binary file inside the artifact directory and refuses to overwrite it", async (t) => {
  const base = await fixture(t, vaultHandler);
  const dir = artifactsDir(t);
  const savePath = join(dir, "note.bin");
  const page = fakePage(`${base}/page.html`);
  const saved = await fetchPageFromBrowser(page, "/note.bin", { as: "file", savePath }, dir);
  assert.equal(saved.ok, true);
  assert.equal(saved.status, 200);
  assert.equal(saved.path, resolve(savePath));
  assert.equal(saved.bytes, 6);
  assert.equal(saved.text, undefined);
  assert.deepEqual([...readFileSync(savePath)], [0, 1, 2, 253, 254, 255]);

  await assert.rejects(
    () => fetchPageFromBrowser(page, "/vault-note.txt", { as: "file", savePath }, dir),
    /refuses to overwrite/,
  );
  assert.deepEqual([...readFileSync(savePath)], [0, 1, 2, 253, 254, 255], "the original file is preserved");
});

test("fetchPage validates savePath and as combinations before fetching", async (t) => {
  const base = await fixture(t, vaultHandler);
  const dir = artifactsDir(t);
  const outside = join(tmpdir(), `pib-outside-${process.pid}.txt`);
  t.after(() => rmSync(outside, { force: true }));
  const page = fakePage(`${base}/page.html`);
  await assert.rejects(() => fetchPageFromBrowser(page, "/vault-note.txt", { as: "file" }, dir), /requires savePath/);
  await assert.rejects(() => fetchPageFromBrowser(page, "/vault-note.txt", { as: "file", savePath: "note.txt" }, dir), /absolute path/);
  await assert.rejects(() => fetchPageFromBrowser(page, "/vault-note.txt", { as: "file", savePath: outside }, dir), /task artifact directory/);
  await assert.rejects(() => fetchPageFromBrowser(page, "/vault-note.txt", { as: "text", savePath: join(dir, "x.txt") }, dir), /only valid with as: 'file'/);
  assert.equal(existsSync(outside), false);
  assert.equal(existsSync(join(dir, "x.txt")), false);
});

test("fetchPage reports HTTP errors without writing a file", async (t) => {
  const base = await fixture(t, vaultHandler);
  const dir = artifactsDir(t);
  const page = fakePage(`${base}/page.html`);
  const missing = await fetchPageFromBrowser(page, "/missing", { as: "text" }, dir);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
  assert.equal(missing.text, "not here");

  const savePath = join(dir, "error.txt");
  const saved = await fetchPageFromBrowser(page, "/missing", { as: "file", savePath }, dir);
  assert.equal(saved.ok, false);
  assert.equal(saved.status, 404);
  assert.equal(saved.path, undefined);
  assert.equal(existsSync(savePath), false);
});

test("fetchPage enforces maxBytes for declared and chunked response sizes", async (t) => {
  const base = await fixture(t, vaultHandler);
  const dir = artifactsDir(t);
  const page = fakePage(`${base}/page.html`);
  await assert.rejects(() => fetchPageFromBrowser(page, "/big", { as: "text", maxBytes: 10 }, dir), /above maxBytes \(10\)/);
  await assert.rejects(() => fetchPageFromBrowser(page, "/big-chunked", { as: "text", maxBytes: 6 }, dir), /above maxBytes \(6\)/);
  await assert.rejects(() => fetchPageFromBrowser(page, "/big", { as: "text", maxBytes: 0 }, dir), /maxBytes must be an integer/);
  await assert.rejects(
    () => fetchPageFromBrowser(page, "/big", { as: "text", maxBytes: PAGE_FETCH_MAX_BYTES + 1 }, dir),
    /maxBytes must be an integer/,
  );
});

test("fetchPage stops reading a response that keeps sending instead of buffering it to the end", { timeout: 10_000 }, async (t) => {
  const state = { endlessClosed: false };
  const base = await fixture(t, (_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("1234");
    const timer = setInterval(() => res.write("abcd"), 10);
    res.on("close", () => {
      clearInterval(timer);
      state.endlessClosed = true;
    });
  });
  const page = fakePage(`${base}/page.html`);
  await assert.rejects(() => fetchPageFromBrowser(page, "/endless", { as: "text", maxBytes: 6 }, artifactsDir(t)), /above maxBytes \(6\)/);
  // The reader cancels the stream, so the server sees the connection close rather than a client
  // that keeps draining an endless response.
  const deadline = Date.now() + 2_000;
  while (!state.endlessClosed && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(state.endlessClosed, true, "the server-side response was closed");
});

test("fetchPage reads a response without a body as zero bytes", async (t) => {
  const base = await fixture(t, vaultHandler);
  const page = fakePage(`${base}/page.html`);
  const result = await fetchPageFromBrowser(page, "/no-content", { as: "text" }, artifactsDir(t));
  assert.equal(result.status, 204);
  assert.equal(result.bytes, 0);
  assert.equal(result.text, "");
});

test("fetchPage parses model options and rejects unsupported requests", async (t) => {
  assert.deepEqual(parsePageFetchOptions(undefined), { options: {} });
  assert.deepEqual(parsePageFetchOptions({ as: "json", maxBytes: 128 }), { options: { as: "json", maxBytes: 128 } });
  const page = {};
  assert.deepEqual(parsePageFetchOptions({ page }), { options: {}, page });
  assert.throws(() => parsePageFetchOptions(null), /options must be an object/);
  assert.throws(() => parsePageFetchOptions([]), /options must be an object/);
  assert.throws(() => parsePageFetchOptions({ as: "xml" }), /as must be/);
  assert.throws(() => parsePageFetchOptions({ page: null }), /page must be a Page/);
  assert.throws(() => parsePageFetchOptions({ savePath: "" }), /savePath must be a non-empty string/);

  const base = await fixture(t, vaultHandler);
  const fake = fakePage(`${base}/page.html`);
  const dir = artifactsDir(t);
  await assert.rejects(() => fetchPageFromBrowser(undefined, "/vault-note.txt", {}, dir), /No page is selected/);
  await assert.rejects(() => fetchPageFromBrowser(fake, "  ", {}, dir), /non-empty URL/);
  await assert.rejects(() => fetchPageFromBrowser(fake, "file:///etc/passwd", {}, dir), /only http\(s\) URLs/);
});
