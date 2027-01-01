// Panel layer gate: a layer positioned against the viewport (position: fixed) inside the right
// panel ends up centred on the whole window, and the page view beside the panel is native, so it
// covers the part of the layer that overlaps it (the expanded table dialog, 2026-12-08 to 2026-12-18).
// Panel layers are positioned inside the panel instead; the shell's own chrome (app.css) may use
// the viewport. Each exception below names why it is safe, and a stale exception fails too.
// Run with: pnpm test

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RENDERER = join(ROOT, "apps/desktop/src/renderer/src");
const FIXED = /position:\s*(?:fixed|["']fixed["'])/;

/** Files that may position a layer against the viewport; `line` is text the allowed line must hold. */
const ALLOWED = [
  { file: "styles/shell-pages.css", line: ".tooltip {", why: "shell chrome: the title tooltip follows its target anywhere in the window" },
  { file: "agent-panel.css", line: ".composer-chip-preview {", why: "portalled to the document, but clamped to the panel by chip-popup.ts (tools/chip-popup.test.mjs)" },
];

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:css|tsx|ts)$/.test(entry.name) ? [path] : [];
  });
}

/** Every viewport-positioned line in `sources` ({ file, text }) that no allowlist entry covers. An entry
 * matches the rule the declaration belongs to: the nearest line before it that opens a block. */
export function unapprovedFixedLayers(sources, allowed) {
  const used = new Set();
  const findings = [];
  for (const { file, text } of sources) {
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      if (!FIXED.test(line)) return;
      let opener = index;
      while (opener > 0 && !lines[opener].includes("{")) opener -= 1;
      const entry = allowed.findIndex((candidate) => candidate.file === file && lines[opener].includes(candidate.line));
      if (entry === -1) findings.push(`${file}:${index + 1}: ${line.trim()}`);
      else used.add(entry);
    });
  }
  for (const [index, entry] of allowed.entries()) {
    if (!used.has(index)) findings.push(`stale allowlist entry: ${entry.file} / ${entry.line}`);
  }
  return findings;
}

const sources = sourceFiles(RENDERER).map((path) => ({ file: relative(RENDERER, path).replaceAll("\\", "/"), text: readFileSync(path, "utf8") }));

test("no layer in the renderer is positioned against the viewport without a listed reason", () => {
  assert.deepEqual(unapprovedFixedLayers(sources, ALLOWED), []);
});

test("the gate reports a viewport-positioned panel layer and a stale exception", () => {
  const sample = [
    { file: "agent-panel.css", text: ".a { color: red; }\n.md-table-dialog\n{\n  position: fixed;\n  inset: 0;\n}\n.composer-chip-preview {\n  position: fixed;\n}" },
    { file: "Panel.tsx", text: "<div style={{ position: \"fixed\" }} />" },
  ];
  assert.deepEqual(unapprovedFixedLayers(sample, ALLOWED), [
    "agent-panel.css:4: position: fixed;",
    'Panel.tsx:1: <div style={{ position: "fixed" }} />',
    "stale allowlist entry: styles/shell-pages.css / .tooltip {",
  ]);
});
