// Checks that the conversation log leaves overscrolling to the compositor: macOS elastic
// rubber-banding only fires if nothing cancels the wheel gesture, so this asserts we never do.
// The bounce itself can only be judged on a trackpad.
//
//   node packages/agent-core/verify/scroll-check.mjs [debugPort]

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const pw = await import(createRequire(require.resolve("@pibrowser/browser-adapter")).resolve("playwright"));
const chromium = pw.chromium ?? pw.default.chromium;

// Electron derives userData from the app name; Windows and Linux use their own roots.
const userData = process.platform === "win32"
  ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "PI 浏览器")
  : process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "PI 浏览器")
    : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "PI 浏览器");
const portFile = join(userData, "debug-port");
// The shell writes JSON ({port, pid}); a bare port number is the legacy form.
const filePort = () => {
  if (!existsSync(portFile)) return undefined;
  const text = readFileSync(portFile, "utf8").trim();
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.port === "number" ? String(parsed.port) : text;
  } catch {
    return text;
  }
};
const port = /^\d+$/.test(process.argv[2] ?? "") ? process.argv[2] : filePort();
if (!port) throw new Error("usage: scroll-check.mjs [debugPort] (or start the shell first)");

const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${port}` });
const ctx = browser.contexts()[0];
// Hidden shell views carry ?view=; the bare dev URL is a shell window.
const ui = ctx.pages().find((p) => /localhost:517\d/.test(p.url()) && !p.url().includes("view="));
if (!ui) throw new Error(`shell UI page not found; pages: ${ctx.pages().map((p) => p.url()).join(", ")}`);
await ui.reload();
await ui.waitForTimeout(2000);

// Rank stored conversations by how much visible text their messages carry, then open them until one
// overflows the log: only an overflowing log has edges to overscroll.
const candidates = await ui.evaluate(async () => {
  const scored = [];
  for (const conversation of await window.piBrowser.history.list()) {
    const detail = await window.piBrowser.history.get(conversation.id);
    if (!detail?.sessionFile) continue;
    const text = detail.turns.flatMap((turn) => turn.events).reduce((sum, event) => sum + (event.kind === "message" ? event.text.length : 0), 0);
    scored.push({ id: conversation.id, text });
  }
  return scored.sort((a, b) => b.text - a.text).slice(0, 8);
});
const list = await ui.evaluate(() => window.piBrowser.history.list());
for (const candidate of candidates) {
  await ui.getByRole("button", { name: "历史会话", exact: true }).click();
  await ui.waitForSelector(".history-item", { timeout: 5000 });
  // A project conversation sits inside its own (folded) project row, so the row is found by title
  // and its project opened first; the rendered order no longer matches the history list order.
  const summary = list.find((conversation) => conversation.id === candidate.id);
  const row = ui.locator(".history-item-main").filter({ hasText: summary?.title ?? "" }).first();
  if (!(await row.count()) && summary?.projectName) {
    await ui.locator(".history-project-toggle").filter({ hasText: summary.projectName }).first().click();
  }
  await row.click();
  await ui.waitForTimeout(900);
  const overflows = await ui.evaluate(() => {
    const node = document.querySelector(".agent-log");
    return node.scrollHeight - node.clientHeight > 200;
  });
  if (overflows) break;
}

const log = await ui.$(".agent-log");
const box = await log.boundingBox();
if (!box) throw new Error("agent log not laid out");
await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

const read = () =>
  ui.evaluate(() => {
    const node = document.querySelector(".agent-log");
    const style = getComputedStyle(node);
    return {
      scrollTop: Math.round(node.scrollTop),
      max: Math.round(node.scrollHeight - node.clientHeight),
      overscrollY: style.overscrollBehaviorY,
      translate: style.translate,
      elasticVar: node.style.getPropertyValue("--elastic").trim(),
      viewport: document.querySelectorAll(".agent-log-viewport").length,
    };
  });

const passive = await ui.evaluate(() =>
  [...document.querySelectorAll(".agent-log")].every((node) => {
    // A wheel listener that cancels the gesture would starve the compositor's elastic controller.
    const cancelled = node.onwheel !== null;
    return !cancelled;
  }),
);

await ui.evaluate(() => document.querySelector(".agent-log").scrollTo({ top: 0 }));
await ui.waitForTimeout(150);
await ui.mouse.wheel(0, -300);
await ui.waitForTimeout(150);
const top = await read();

await ui.evaluate(() => {
  const node = document.querySelector(".agent-log");
  node.scrollTo({ top: node.scrollHeight });
});
await ui.waitForTimeout(250);
const bottomBefore = await read();
await ui.mouse.wheel(0, 300);
await ui.waitForTimeout(150);
const bottom = await read();

// Inward wheels must still scroll: the log is not virtualising anything.
await ui.mouse.wheel(0, -400);
await ui.waitForTimeout(300);
const inward = await read();

await ui.screenshot({ path: join(tmpdir(), "pibrowser-scroll-native.png") });
console.log(JSON.stringify({ passive, top, bottomBefore, bottom, inward }, null, 2));

const ok =
  passive &&
  top.overscrollY !== "none" &&
  top.scrollTop === 0 &&
  bottom.scrollTop === bottomBefore.scrollTop &&
  bottomBefore.max > 0 &&
  inward.scrollTop < bottomBefore.scrollTop &&
  top.translate === "none" &&
  top.elasticVar === "" &&
  top.viewport === 0;
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
