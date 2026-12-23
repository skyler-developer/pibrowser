// The site blocklist: matching by hostname ignores ports, and the tool-call extension withholds a
// navigation URL on any port of a blocked site. Run: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { createSiteBlocklist, isBlockedHost } from "../packages/agent-core/src/site-blocklist.ts";
import { blockedTaskHost } from "../apps/desktop/src/shared/blocked-host.ts";

test("isBlockedHost matches exact hosts and subdomains regardless of port or entry form", () => {
  assert.equal(isBlockedHost("example.com", ["example.com"]), true);
  assert.equal(isBlockedHost("mail.example.com", ["example.com"]), true);
  assert.equal(isBlockedHost("example.com:8443", ["example.com"]), true, "URL.host keeps a non-default port");
  assert.equal(isBlockedHost("mail.example.com:8443", ["example.com"]), true);
  assert.equal(isBlockedHost("example.com", ["https://www.example.com/path"]), true);
  assert.equal(isBlockedHost("example.com", ["example.com:8443"]), true);
  assert.equal(isBlockedHost("example.com", ["example.com."]), true);
  assert.equal(isBlockedHost("EXAMPLE.COM", ["example.com"]), true);
  assert.equal(isBlockedHost("notexample.com", ["example.com"]), false);
  assert.equal(isBlockedHost("example.org", ["example.com"]), false);
  assert.equal(isBlockedHost("", ["example.com"]), false);
});

test("the shell navigation check and the tool check agree on hand-edited entries", () => {
  const targets = [
    { url: "https://example.com/page", host: "example.com" },
    { url: "http://[::1]/", host: "[::1]" },
    { url: "http://[2001:db8::1]/x", host: "[2001:db8::1]" },
  ];
  const entries = [
    "example.com",
    "example.com:99999",
    "exa mple.com",
    "https://www.example.com/path",
    "example.com:8443",
    "[::1]",
    "::1",
    "2001:db8::1",
    "[2001:db8::1]",
    "[::1]:8443",
    "[::1]:99999",
    "[::1]:abc",
    "[::1]evil.com",
    "[::1]foo/path",
  ];
  for (const { url, host } of targets) {
    for (const entry of entries) {
      assert.equal(Boolean(blockedTaskHost(url, [entry])), isBlockedHost(host, [entry]), `${url} against ${entry}`);
    }
  }
  assert.equal(blockedTaskHost("https://example.com/page", ["example.com:99999"]), "example.com", "an unparseable port still blocks the named host");
  assert.equal(blockedTaskHost("https://example.com/page", ["[::1]:abc"]), undefined, "a malformed IPv6 entry does not block IPv4 hosts");
  assert.equal(isBlockedHost("[::1]", ["::1"]), true, "a bare IPv6 literal blocks its bracketed host");
  assert.equal(isBlockedHost("[2001:db8::1]", ["2001:db8::1"]), true);
  assert.equal(blockedTaskHost("http://[::1]:8080/", ["::1"]), "[::1]", "the shell check agrees for a bare literal on any port");
});

test("The blocklist extension withholds a tool call whose URL names a blocked host on any port", () => {
  let onToolCall;
  const blocked = [];
  createSiteBlocklist({ blockedSites: () => ["example.com"], onBlocked: (info) => blocked.push(info) })({
    on: (event, handler) => {
      if (event === "tool_call") onToolCall = handler;
    },
  });
  for (const url of ["https://example.com/", "https://example.com:8443/page", "http://mail.example.com/start"]) {
    assert.equal(onToolCall({ toolName: "browser", input: { url } })?.block, true, url);
  }
  assert.deepEqual(blocked, [{ host: "example.com" }, { host: "example.com" }, { host: "mail.example.com" }]);
  assert.equal(onToolCall({ toolName: "browser", input: { url: "https://example.org/" } }), undefined);
  assert.equal(onToolCall({ toolName: "browser", input: { action: "read" } }), undefined);
});
