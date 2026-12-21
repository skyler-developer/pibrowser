// Focused tests for the network log's redaction boundary and the shell-side settlement of a
// browser-receipt journal left nonterminal by a killed agent process.
// Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { isSensitive, redactUrl, redactValue, redactText } = await import("../apps/desktop/src/main/redact.ts");
const { settleOrphanedJournal } = await import("../packages/agent-core/src/browser-repl.ts");
const { emptyBrowserEvidence } = await import("../packages/agent-core/src/browser-evidence.ts");

test("redactUrl masks secret query values and strips authority userinfo", () => {
  assert.equal(redactUrl("https://user:pass@example.com/x?token=abc&ok=1"), "https://example.com/x?token=***&ok=1");
  assert.equal(redactUrl("https://example.com/plain"), "https://example.com/plain", "a URL without secrets is kept as sent");
  assert.equal(redactUrl("https://example.com/x?aws_secret_access_key=abc"), "https://example.com/x?aws_secret_access_key=***");
  assert.equal(redactUrl("https://example.com/x?api_key=abc"), "https://example.com/x?api_key=***");
  // The regex fallback (unparseable URL) still masks secret-looking parameters.
  assert.match(redactUrl("not a url ?token=xyz"), /token=\*+/);
  assert.match(redactUrl("not a url ?aws_secret_access_key=xyz"), /aws_secret_access_key=\*+/);
});

test("redactValue masks a sensitive key whatever its value kind, at any depth", () => {
  assert.deepEqual(
    redactValue({
      aws_secret_access_key: "abc",
      token: ["t1", "t2"],
      password: { value: "p" },
      nested: { api_key: "k", keep: "v" },
      empty: null,
    }),
    {
      aws_secret_access_key: "***",
      token: "***",
      password: "***",
      nested: { api_key: "***", keep: "v" },
      empty: null,
    },
  );
});

test("redactText masks secret-looking keys in JSON, form and XML text", () => {
  assert.equal(redactText('{"aws_secret_access_key":"abc"}'), '{"aws_secret_access_key":"***"}');
  assert.equal(redactText("api_key=abc&page=2"), "api_key=***&page=2");
  assert.equal(redactText("<privateKey>abc</privateKey>"), "<privateKey>***</privateKey>");
});

test("settleOrphanedJournal gives nonterminal entries an uncertain result and leaves the rest alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-journal-"));
  try {
    const file = join(dir, "browser-receipts.jsonl");
    const terminal = { id: "done", fingerprint: "a".repeat(64), at: "2026-12-11T00:00:00.000Z", phase: "running", result: { ...emptyBrowserEvidence(), status: "ok" } };
    const running = { id: "stuck", fingerprint: "b".repeat(64), at: "2026-12-11T00:00:01.000Z", phase: "running" };
    const invalid = { ...running, id: "invalid", phase: undefined };
    const malformed = "{not json";
    const contents = [terminal, running, invalid].map((entry) => JSON.stringify(entry)).concat(malformed).join("\n");
    writeFileSync(file, contents);
    settleOrphanedJournal(dir);
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 5, "only the valid nonterminal entry gains a line");
    assert.equal(lines[0], JSON.stringify(terminal), "a settled entry is untouched");
    assert.equal(lines[3], malformed, "a torn final line stays separate from the appended recovery");
    const settled = JSON.parse(lines[4]);
    assert.equal(settled.id, "stuck");
    assert.equal(settled.result.status, "uncertain");
    assert.equal(settled.result.recovery.cancellation.source, "transport_closed");
    // Running it again is a no-op: every entry now carries a result.
    settleOrphanedJournal(dir);
    assert.equal(readFileSync(file, "utf8").trimEnd().split("\n").length, 5);
    // A directory without a journal is skipped silently.
    settleOrphanedJournal(join(dir, "missing"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("OAuth-style fields and session secrets are masked, ordinary *code fields are not", () => {
  assert.equal(
    redactUrl("https://example.com/cb?code=abc&session=s1&signature=sig&state=ok"),
    "https://example.com/cb?code=***&session=***&signature=***&state=ok",
  );
  assert.equal(isSensitive("code"), false, "a JSON API body's code field is usually a status code");
  assert.equal(isSensitive("auth_code"), true);
  assert.equal(isSensitive("sig"), true);
  assert.equal(isSensitive("zipcode"), false);
  assert.equal(isSensitive("statusCode"), false);
  assert.equal(isSensitive("credentials"), true);
  assert.equal(isSensitive("otp"), true);
  assert.deepEqual(redactValue({ code: 0, authCode: "a", credentials: { user: "u" }, zipcode: "100000" }), {
    code: 0,
    authCode: "***",
    credentials: "***",
    zipcode: "100000",
  });
  assert.equal(redactText("grant_type=authorization_code&code=abc&action=go"), "grant_type=authorization_code&code=***&action=go");
});
