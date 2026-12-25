#!/usr/bin/env node
// B-031 retro: compare the live Tabbit theme tokens against tools/tabbit-visual-baseline.json and
// report visual-token drift, so a Tabbit update that moves the target cannot silently invalidate an
// alignment. Reads custom-property declarations from .workspace-theme — immune to per-user wallpaper
// overrides, which live on the element layer (--newtab-page-gradient), not the declarations.
// Only the page layer is machine-checkable; native chrome colors in the baseline's "manual" section
// are compared by periodic screen-pixel spot-checks, not here.
//
// Usage: node tools/tabbit-visual-baseline.mjs
// Exit codes: 0 = match (or Tabbit not running, reported as SKIP), 1 = drift or structural change.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const baseline = JSON.parse(readFileSync(join(root, "tools", "tabbit-visual-baseline.json"), "utf8"));
const normalize = (value) => value.replace(/\s+/g, "").toLowerCase();

let list;
try {
  const response = await fetch("http://127.0.0.1:9333/json/list", { signal: AbortSignal.timeout(2000) });
  list = await response.json();
} catch {
  console.log("SKIP: Tabbit CDP (127.0.0.1:9333) not reachable — Tabbit not running; nothing to compare.");
  process.exit(0);
}

const newtab = list.find((t) => t.type === "page" && t.url.includes("/newtab"));
if (!newtab) {
  console.log("SKIP: no Tabbit newtab page target found (open a new tab in Tabbit to enable the comparison).");
  process.exit(0);
}

const ws = new WebSocket(newtab.webSocketDebuggerUrl);
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
]);
await withTimeout(new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; }), 5000, "websocket open");
let mid = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
};
const send = (method, params = {}) => {
  const request = new Promise((resolve) => {
    const id = ++mid;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  return withTimeout(request, 5000, `CDP ${method}`);
};

const probe = await send("Runtime.evaluate", {
  returnByValue: true,
  expression: `(() => {
    const themeEl = document.querySelector('.workspace-theme') || document.documentElement;
    const cs = getComputedStyle(themeEl);
    const v = (name) => cs.getPropertyValue(name).trim();
    return JSON.stringify({
      dark: document.documentElement.classList.contains('dark'),
      pageBackground: v('--workspace-page-background'),
      defaultGradient: v('--workspace-default-gradient'),
      fillA3: v('--color-fill-a3'),
    });
  })()`,
});
ws.close();

let read;
try { read = JSON.parse(probe.result?.result?.value); } catch { read = null; }
if (!read) { console.error("DRIFT: could not read Tabbit theme tokens (structure may have changed)."); process.exit(1); }
const theme = read.dark ? "dark" : "light";
const expected = baseline.auto[theme];
if (!expected) { console.error(`DRIFT: baseline has no '${theme}' section.`); process.exit(1); }

const deviations = [];
for (const [key, want] of Object.entries(expected)) {
  const got = read[key];
  if (!got) { deviations.push(`${key}: missing from live Tabbit`); continue; }
  if (normalize(got) !== normalize(want)) deviations.push(`${key}: got ${got}, expected ${want}`);
}

if (deviations.length) {
  console.error(`DRIFT (Tabbit ${theme} vs baseline ${baseline.auto.recorded}):`);
  for (const d of deviations) console.error(`  - ${d}`);
  console.error("Tabbit changed its visuals — re-verify PIB alignment (docs/research/tabbit/) before trusting the baseline.");
  process.exit(1);
}
console.log(`PASS: Tabbit ${theme} theme tokens match the ${baseline.auto.recorded} baseline (page layer; native chrome is manual-scope).`);
