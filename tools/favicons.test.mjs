// FaviconStore unit tests: only web addresses are fetched, the page's cookies and Referer stay on
// its own origin, SVG with active content is refused, failed addresses are forgotten oldest-first,
// and a bookmark icon is kept only within the size the bookmark file allows.
// Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { FaviconStore } = await import("../apps/desktop/src/main/favicons.ts");

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test("only web addresses are fetched, and a cross-origin icon gets no cookies or Referer", async () => {
  const calls = [];
  const session = { fetch: async (url, init) => { calls.push({ url, init }); return new Response(PNG_BYTES, { status: 200 }); } };
  const store = new FaviconStore();
  assert.equal(await store.resolve({ session, scope: "s", url: "file:///etc/passwd" }), null);
  assert.equal(calls.length, 0, "a local file is never requested for an icon");

  const same = await store.resolve({ session, scope: "s", url: "https://page.example/favicon.ico", referer: "https://page.example/a/b" });
  assert.ok(same?.startsWith("pibrowser-icon://"), "a same-origin icon is cached");
  assert.equal(calls.at(-1).init.credentials, "include");
  assert.equal(calls.at(-1).init.headers.Referer, "https://page.example/a/b");

  const cross = await store.resolve({ session, scope: "s", url: "https://cdn.example/icon.png", referer: "https://page.example/a/b" });
  assert.ok(cross?.startsWith("pibrowser-icon://"), "a cross-origin icon is still cached");
  assert.equal(calls.at(-1).init.credentials, "omit");
  assert.equal(calls.at(-1).init.headers.Referer, undefined);
});

test("an icon is only served for image bytes, and SVG with active content is refused", async () => {
  const svg = (body) => new Response(body, { status: 200, headers: { "content-type": "image/svg+xml" } });
  const store = new FaviconStore();
  const good = await store.resolve({ session: { fetch: async () => svg('<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>') }, scope: "s", url: "https://svg.example/icon.svg", referer: "https://svg.example/" });
  assert.ok(good);
  assert.equal(store.read(good).mime, "image/svg+xml");

  for (const body of [
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"></body></foreignObject></svg>',
  ]) {
    const hostile = new FaviconStore();
    assert.equal(await hostile.resolve({ session: { fetch: async () => svg(body) }, scope: "s", url: "https://bad.example/icon.svg", referer: "https://bad.example/" }), null, body.slice(0, 48));
  }
  const html = new FaviconStore();
  assert.equal(await html.resolve({ session: { fetch: async () => new Response("<html>login</html>", { status: 200 }) }, scope: "s", url: "https://html.example/favicon.ico" }), null);
});

test("failed addresses are forgotten oldest-first, so the table stays bounded", async () => {
  let fetched = 0;
  const session = { fetch: async () => { fetched++; return new Response(null, { status: 404 }); } };
  const store = new FaviconStore();
  for (let index = 0; index < 257; index++) await store.resolve({ session, scope: "s", url: `https://fail-${index}.example/icon.ico` });
  assert.equal(fetched, 257);
  // The first failure was evicted when the 257th arrived, so that address is asked again instead of
  // waiting out the retry window; the newest one is still remembered.
  await store.resolve({ session, scope: "s", url: "https://fail-0.example/icon.ico" });
  assert.equal(fetched, 258);
  await store.resolve({ session, scope: "s", url: "https://fail-256.example/icon.ico" });
  assert.equal(fetched, 258);
});

test("a bookmark keeps a data icon only within the bookmark file's limit", async () => {
  const store = new FaviconStore();
  assert.equal(store.selfContained("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
  assert.equal(store.selfContained(`data:image/png;base64,${"A".repeat(400_000)}`), null);
  assert.equal(store.selfContained("javascript:alert(1)"), null);
  assert.equal(store.selfContained("https://cdn.example/icon.png"), "https://cdn.example/icon.png");

  const address = await store.resolve({ session: { fetch: async () => new Response(PNG_BYTES, { status: 200 }) }, scope: "s", url: "https://book.example/favicon.ico", referer: "https://book.example/" });
  assert.match(store.selfContained(address) ?? "", /^data:image\/png;base64,/u);
});
