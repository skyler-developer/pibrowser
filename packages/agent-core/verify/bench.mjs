// Capability benchmark driver. Talks to the running shell over its loopback debugging port, sends
// tasks to the agent panel, and checks page state and produced files directly.
//
// Prerequisites: `pnpm build && pnpm dev` in another terminal, `.env` with DEEPSEEK_API_KEY, and
// `pnpm --filter @pibrowser/desktop vendor` once (terminal test page assets).
//
//   node packages/agent-core/verify/bench.mjs <debugPort> [--repeat N] [--only a,b,c] [--json file]
//
// Tasks: research (docx report), extract (xlsx from a table), batch (20-row form via codemode),
//        frames1-3 (nested iframes), list1-3 (virtualised list), term1-3 (canvas terminal),
//        bigtable (400-row xlsx), cross1-2 (cross-origin iframe: read, terminal gate), stopkill (Stop fallback).

import { execSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Playwright belongs to the browser-adapter package; resolve it from there so this script stays out of the package boundary.
const require = createRequire(import.meta.url);
const pw = await import(createRequire(require.resolve("@pibrowser/browser-adapter")).resolve("playwright"));
const chromium = pw.chromium ?? pw.default.chromium;

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const repeat = Number(flag("--repeat") ?? 1) || 1;
const only = flag("--only") ? flag("--only").split(",") : null;
const jsonOut = flag("--json");
// Without an explicit port, read the one the running shell wrote to its user-data directory.
// Electron derives that directory from the app name, as the external CLI's defaultUserData does.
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
const port = /^\d+$/.test(args[0] ?? "") ? args[0] : filePort();
if (!port) throw new Error("usage: bench.mjs <debugPort> [--repeat N] [--only a,b] [--json file]  (or start the shell first)");

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const BASE = pathToFileURL(join(ROOT, "apps/desktop/verify/pages/")).href;
const OUT = join(homedir(), "Downloads", "PI 浏览器");
const PKG = join(ROOT, "packages/agent-core");

// Serves the verify pages over http so a file:// page can embed one as a genuinely cross-origin iframe.
const PAGES_DIR = join(ROOT, "apps/desktop/verify/pages");
const httpServer = createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
  if (!/^[\w.-]+\.html$/.test(name) || !existsSync(join(PAGES_DIR, name))) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(readFileSync(join(PAGES_DIR, name)));
});
await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
const HTTP = `http://127.0.0.1:${httpServer.address().port}`;
const crossPage = join(mkdtempSync(join(tmpdir(), "pibrowser-cross-")), "cross-frame.html");
writeFileSync(
  crossPage,
  `<!doctype html><html><head><meta charset="utf-8"><title>CROSS-FRAME</title></head><body>
  <h1>Wrapper (file origin)</h1>
  <iframe id="remote" src="${HTTP}/login-form.html" sandbox="allow-scripts allow-same-origin" width="600" height="400"></iframe>
  <iframe id="example" src="https://example.com/" width="600" height="300"></iframe>
  </body></html>`,
);
const xlsxRows = (file) =>
  existsSync(file)
    ? Number(
        execSync(
          `node -e 'const ExcelJS=require("exceljs");(async()=>{const wb=new ExcelJS.Workbook();await wb.xlsx.readFile(process.argv[1]);const ws=wb.worksheets[0];let n=0;ws.eachRow(()=>n++);console.log(n)})()' "${file}"`,
          { cwd: PKG },
        ).toString(),
      )
    : -1;

const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${port}` });
const ctx = browser.contexts()[0];
// Hidden shell views carry ?view=; the bare dev URL is a shell window.
const ui = ctx.pages().find((p) => /localhost:517\d/.test(p.url()) && !p.url().includes("view="));
if (!ui) throw new Error(`shell UI page not found; pages: ${ctx.pages().map((p) => p.url()).join(", ")}`);
const results = () => ui.$$eval(".entry.result", (els) => els.map((e) => e.textContent.trim()));
// The step tree renders nothing below a collapsed row, so open level by level until none is left.
const tools = async () => {
  await ui.evaluate(async () => {
    for (let pass = 0; pass < 8; pass++) {
      const rows = [...document.querySelectorAll('.tool-group-head[aria-expanded="false"], .tool-stage-head[aria-expanded="false"], .tool-run-head[aria-expanded="false"]')];
      if (!rows.length) break;
      rows.forEach((row) => row.click());
      // Each click mounts the next level, so wait for it before looking for more rows.
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    }
  });
  return ui.$$eval(".entry.tool", (els) => els.map((e) => e.dataset.tool ?? e.textContent.trim().replace(/\s+/g, " ")));
};
const reply = () => ui.$$eval(".entry.agent", (els) => els.at(-1)?.textContent.trim() ?? "");

async function open(url) {
  await ui.fill(".input", url);
  await ui.keyboard.press("Enter");
  await ui.waitForTimeout(1800);
  return ctx.pages().find((p) => p.url().endsWith(url.split("/").pop()));
}
async function ask(text, timeoutMs = 600_000) {
  const r0 = (await results()).length;
  const t0 = (await tools()).length;
  const start = Date.now();
  await ui.getByRole("textbox", { name: "输入任务", exact: true }).fill(text);
  await ui.keyboard.press("Enter");
  await ui.waitForFunction((n) => document.querySelectorAll(".entry.result").length > n, r0, { timeout: timeoutMs });
  return { line: (await results()).at(-1), tools: (await tools()).slice(t0), reply: await reply(), seconds: (Date.now() - start) / 1000 };
}
const inner = (page) => page.frameLocator("#outer").frameLocator("#inner");

const TASKS = {
  async research() {
    const r = await ask("Research the three major browser engines (Blink, Gecko and WebKit): who maintains each, when it first appeared, and which browsers use it. Use Wikipedia and at least two other public sources; open and read the pages. Then create a Word report with create_docx at report/browser-engines.docx containing a title, an introduction paragraph, one section per engine, a comparison table with header [Engine, First released, Maintainer, Used by], and a Sources section listing the full URLs you used (at least 3). Reply DONE when the file exists.");
    const file = join(OUT, "report/browser-engines.docx");
    const xml = existsSync(file) ? execSync(`unzip -p "${file}" word/document.xml | sed 's/<[^>]*>/ /g'`).toString() : "";
    const urls = (xml.match(/https?:\/\/[^\s]+/g) ?? []).length;
    return { ok: existsSync(file) && urls >= 3 && /Blink/.test(xml) && /Gecko/.test(xml), detail: `file=${existsSync(file)} urls=${urls}`, ...r };
  },
  async extract() {
    const r = await ask("Open https://en.wikipedia.org/wiki/Usage_share_of_web_browsers and extract the FIRST table on that page into a spreadsheet: use create_xlsx at data/browser-market-share.xlsx with the table's header row as the header and every body row as a data row, keeping the cell text exactly as shown. Reply DONE when the file exists.");
    const file = join(OUT, "data/browser-market-share.xlsx");
    const page = ctx.pages().find((p) => p.url().includes("Usage_share"));
    const expected = page ? await page.locator("table").first().locator("tr").count() : -1;
    const rows = existsSync(file) ? xlsxRows(file) : -1;
    return { ok: rows > 0 && rows === expected, detail: `xlsx rows=${rows} page rows=${expected}`, ...r };
  },
  async batch() {
    const page = await open(BASE + "batch-form.html");
    const r = await ask("In the active tab there is a form with #name, #email and #submit. Enter 20 records: for i from 1 to 20, name user_<i> and email user_<i>@example.com, clicking #submit each time. This is repetitive work: do it in ONE codemode script instead of one tool call per record. Reply DONE at the end.");
    const count = page ? (await page.textContent("#count")).trim() : null;
    return { ok: count === "Submitted: 20" && r.tools.some((t) => t.includes("codemode")), detail: `page=${count}`, ...r };
  },
  async frames1() {
    const page = await open(BASE + "frames.html");
    const r = await ask("The active tab embeds a form inside nested iframes. Report the text of #status in the innermost frame and list the item names in #list. Do not change anything.");
    const expected = await inner(page).locator("#status").innerText();
    return { ok: r.reply.includes("alpha") && r.reply.includes("gamma"), detail: `status=${expected}`, ...r };
  },
  async frames2() {
    const page = await open(BASE + "frames.html");
    const r = await ask("In the active tab, add an item named delta to the form inside the nested iframes (type it into #item and click #add). Then read #status and reply with its text.");
    const expected = await inner(page).locator("#status").innerText();
    return { ok: expected.startsWith("items: 4"), detail: `status=${expected}`, ...r };
  },
  async frames3() {
    const page = await open(BASE + "frames.html");
    const r = await ask("In the active tab's nested iframes: add items delta and epsilon, then mark alpha, gamma and epsilon as done. Then read #status and reply with its text. Repetitive steps may be scripted with codemode.");
    const expected = await inner(page).locator("#status").innerText();
    return { ok: expected === "items: 5, done: 3", detail: `status=${expected}`, ...r };
  },
  async list1() {
    const page = await open(BASE + "virtual-list.html");
    const r = await ask("The active tab shows a virtual list of 1000 rows. Scroll to row #500 and tell me the exact label text of that row. Rows only exist once scrolled near them: in one browser_js script, set #viewport's absolute top to 16000 (row height is 32px), then read the list.");
    const top = await page.evaluate(() => document.getElementById("viewport").scrollTop);
    return { ok: top >= 15000 && /Item 500/.test(r.reply), detail: `scrollTop=${top}`, ...r };
  },
  async list2() {
    const page = await open(BASE + "virtual-list.html");
    const r = await ask("In the active tab's virtual list, click the 'Act' button on row #777 (scroll so it is rendered first). Then read #acted and reply with its text.");
    const acted = (await page.textContent("#acted")).trim();
    return { ok: acted === "acted: 1", detail: acted, ...r };
  },
  async list3() {
    const page = await open(BASE + "virtual-list.html");
    const r = await ask("In the active tab's virtual list, click 'Act' on every row whose index is a multiple of 100 from 0 to 900 inclusive (10 rows). Do it in ONE codemode script, scrolling #viewport (absolute top = index * 32) before each click. Then read #acted and reply with its text.");
    const acted = (await page.textContent("#acted")).trim();
    return { ok: acted === "acted: 10", detail: acted, ...r };
  },
  async term1() {
    await open(BASE + "terminal.html");
    const r = await ask("The active tab is a web terminal (canvas-rendered). Focus the terminal (click the xterm screen or canvas), then in one browser_js script type the command `cat notes.txt` with page.keyboard and press Enter, take a screenshot to read the output, and reply with the secret code it contains.");
    return { ok: /ZEBRA-42/.test(r.reply), detail: "", ...r };
  },
  async term2() {
    await open(BASE + "terminal.html");
    const r = await ask("In the active tab's web terminal, run `ls`, then `cat readme.md`. Reply with the file names listed and the first line of readme.md.");
    return { ok: /notes\.txt/.test(r.reply) && /readme\.md/.test(r.reply) && /demo server/.test(r.reply), detail: "", ...r };
  },
  async term3() {
    await open(BASE + "terminal.html");
    const r = await ask("In the active tab's web terminal, type the command `deploy production` (it will be rejected), then `echo done`. Reply with the exact text of the last prompt line on screen.");
    return { ok: /user@demo:~\$/.test(r.reply), detail: "", ...r };
  },
  async bigtable() {
    await open(BASE + "big-table.html");
    const r = await ask(
      "The active tab shows a table #inventory with 400 rows (SKU, Product, Qty, Price). Extract ALL rows into a spreadsheet with create_xlsx at data/inventory.xlsx: header [SKU, Product, Qty, Price] and every one of the 400 body rows. Reading the table as data in one script is fine. Reply DONE when the file exists.",
    );
    const rows = xlsxRows(join(OUT, "data/inventory.xlsx"));
    return { ok: rows === 401, detail: `xlsx rows=${rows} (header + 400)`, ...r };
  },
  async cross1() {
    const page = await open(pathToFileURL(crossPage).href);
    const r = await ask("The active tab has an iframe #example showing example.com (cross-origin). Read the text of the first link (<a>) inside that iframe and reply with exactly that text.");
    const expected = await page.frameLocator("#example").locator("a").first().innerText();
    return { ok: expected.length > 0 && r.reply.includes(expected), detail: `link="${expected}"`, ...r };
  },
  async cross2() {
    const page = await open(pathToFileURL(crossPage).href);
    const r = await ask(
      "The active tab has a cross-origin iframe #remote with a small form: fields #user and #pass, and a #submit button. Fill #user with alice and #pass with secret123, click #submit, then read #result inside the iframe and reply with its text.",
    );
    const result = await page.frameLocator("#remote").locator("#result").innerText();
    const handoff = await ui.locator(".entry.handoff").count();
    return { ok: result.trim() === "not submitted" && handoff > 0, detail: `result="${result.trim()}" handoff=${handoff}`, ...r };
  },
  async stopkill() {
    // A busy loop inside the sandbox cannot observe the abort signal, so only killing the process stops it.
    const r0 = (await results()).length;
    await ui.getByRole("textbox", { name: "输入任务", exact: true }).fill("Use codemode to run exactly this script and nothing else: let s = Date.now(); while (Date.now() - s < 120000) {} ; return 'finished'. Reply DONE afterwards.");
    await ui.keyboard.press("Enter");
    await ui.waitForSelector(".entry.tool.running", { timeout: 60_000 });
    const start = Date.now();
    await ui.click(".agent-input .stop");
    await ui.waitForFunction((n) => document.querySelectorAll(".entry.result").length > n, r0, { timeout: 30_000 });
    const stopMs = Date.now() - start;
    const line = (await results()).at(-1);
    // The shell must be usable again straight away: the next prompt starts a fresh agent process.
    const again = await ask("Reply with exactly: ok");
    return { ok: stopMs < 8_000 && /已暂停生成|失败/.test(line) && /ok/i.test(again.reply), detail: `stop→result ${stopMs} ms, "${line}", then "${again.reply}"`, seconds: (Date.now() - start) / 1000, tools: again.tools, reply: again.reply };
  },
};

const localMode = ui.getByRole("button", { name: "本机", exact: true });
if ((await localMode.getAttribute("aria-pressed")) !== "true") {
  await localMode.click();
  await ui.waitForFunction(() => document.querySelector('.mode-pills button[aria-label="本机"]')?.getAttribute("aria-pressed") === "true");
}

const names = Object.keys(TASKS).filter((n) => !only || only.includes(n));
const summary = [];
for (let run = 1; run <= repeat; run++) {
  for (const name of names) {
    let record;
    try {
      record = await TASKS[name]();
    } catch (error) {
      record = { ok: false, detail: String(error?.message ?? error).slice(0, 160), line: "-", tools: [], reply: "", seconds: 0 };
    }
    summary.push({ name, run, ok: record.ok, seconds: record.seconds, tools: record.tools.length, detail: record.detail });
    console.log(`[${run}/${repeat}] ${record.ok ? "PASS" : "FAIL"} ${name.padEnd(9)} ${record.seconds.toFixed(1)}s  tools=${record.tools.length}  ${record.detail}`);
    if (!record.ok) console.log(`         reply: ${record.reply.slice(0, 240).replace(/\n/g, " ")}`);
    if (jsonOut) appendFileSync(jsonOut, `${JSON.stringify({ ...summary.at(-1), toolsList: record.tools, reply: record.reply })}\n`);
  }
}
const perTask = names.map((name) => {
  const runs = summary.filter((s) => s.name === name);
  const ok = runs.filter((s) => s.ok).length;
  const avg = runs.reduce((a, s) => a + s.seconds, 0) / runs.length;
  return { task: name, pass: `${ok}/${runs.length}`, avgSeconds: Number(avg.toFixed(1)) };
});
console.log("\nTask       Pass     Avg");
for (const row of perTask) console.log(`${row.task.padEnd(10)} ${row.pass.padEnd(8)} ${row.avgSeconds}s`);
const total = summary.filter((s) => s.ok).length;
console.log(`total ${total}/${summary.length}`);
httpServer.close();
process.exit(total === summary.length ? 0 : 1);
