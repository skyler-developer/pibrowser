// PI 浏览器侧测试驱动：读取 cases.json，通过 CDP 驱动 PI 浏览器 dev 实例执行测试并计时、校验。
// 用法: node run-pibrowser.mjs [--port 64190] [--only c1,c2 | --pinned] [--repeat 3] [--timeout 420] [--launch] [--out FILE] [--resume FILE] [--force]
//   --pinned   只跑固定回归组（cases.json 的 _meta.pinned）
//   --repeat   每个用例重复跑 N 轮，每轮每个用例各写一行记录并带 rep 序号（基线用 3 轮，供 ledger.mjs 判噪声带）
//   --launch   无健康实例时自动 pnpm dev 并探针等待壳 UI 就绪（含 0 页面闪退重试）
//   --out      固定跑次文件名（配合 --resume 续跑断点）
//   --resume   载入上次跑次文件，已记录用例跳过（--force 强制重跑）
//   超时失败自动重跑一次并标 stability，避免把首跑环境抖动计入能力对比。
//   c18 的必需公网来源不可访问时记为 BLOCKED；网络恢复后可 --resume 重跑。
// 前提: PI 浏览器 dev 已运行（pnpm dev 或 --launch），local 模式可用，.env 有 DEEPSEEK_API_KEY。
import { execSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { claimsPublished, failureSnapshot, findPiBrowserSession, launchPiBrowserDev, loadResume, piBrowserSessionMetrics, probeResearchSource, readDebugPort, resumeKey, selectCases, unresolvedBlocks } from "./lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVAL = join(HERE, "..");
const ROOT = join(EVAL, "..");
const PAGES_DIR = join(ROOT, "apps/desktop/verify/pages");
const OUT = join(process.env.HOME, "Downloads", "PI 浏览器");
const RESEARCH_SOURCE = "https://cloud.tencent.com/developer/article/2435893";

const pw = await import(pathToFileURL(join(ROOT, "node_modules/.pnpm/playwright@1.65.1/node_modules/playwright/index.js")).href);
const chromium = pw.chromium ?? pw.default.chromium;

const args = process.argv.slice(2);
const flag = (n) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
const portFile = join(process.env.PI_BROWSER_USER_DATA ?? join(process.env.HOME, "Library", "Application Support", "PI 浏览器"), "debug-port");
let port = flag("port") ?? readDebugPort(portFile) ?? "64190";
const only = flag("only") ? flag("only").split(",") : null;
const pinned = args.includes("--pinned");
const repeat = Math.max(1, Number(flag("repeat") ?? 1) || 1);
const timeoutMs = (Number(flag("timeout") ?? 420) || 420) * 1000;
const outFlag = flag("out");
const resumeFlag = flag("resume");
const force = args.includes("--force");
const jsonOut = outFlag ?? resumeFlag ?? join(EVAL, "evidence", "runs", `pibrowser-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}.jsonl`);
const runName = jsonOut.replace(/\.jsonl$/, "").split("/").pop(); // snapshot dir name, independent of the out file location
mkdirSync(join(EVAL, "evidence", "runs"), { recursive: true });
if (outFlag && resumeFlag && outFlag !== resumeFlag) throw new Error("--out 与 --resume 指向不同文件，续跑要求写入同一文件");
if (args.includes("--launch")) port = await launchPiBrowserDev(ROOT, { portFile });

// ---- verify pages http server ----
const httpServer = createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
  if (/\.\./.test(name)) return res.writeHead(403).end();
  // popups.html triggers open "/popup-target" (extensionless); serve the .html sibling.
  const resolved = !name.includes(".") && existsSync(join(PAGES_DIR, `${name}.html`)) ? `${name}.html` : name;
  const file = join(PAGES_DIR, resolved);
  if (!existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  const type = /\.html$/.test(resolved) ? "text/html; charset=utf-8" : /\.css$/.test(resolved) ? "text/css" : /\.js$/.test(resolved) ? "text/javascript" : "application/octet-stream";
  res.writeHead(200, { "content-type": type }).end(readFileSync(file));
});
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const HTTP = `http://127.0.0.1:${httpServer.address().port}`;

// ---- tea-shop project server (c79) ----
// The project lives in the agent's working directory so local mode may edit it; this server serves
// that copy with live reload, so the page on screen follows the agent's edits.
const TEA_SHOP_TEMPLATE = join(HERE, "fixtures", "tea-shop");
const TEA_SHOP_DIR = join(OUT, "eval-tea-shop");
function resetTeaShop() {
  rmSync(TEA_SHOP_DIR, { recursive: true, force: true });
  mkdirSync(TEA_SHOP_DIR, { recursive: true });
  for (const name of readdirSync(TEA_SHOP_TEMPLATE)) copyFileSync(join(TEA_SHOP_TEMPLATE, name), join(TEA_SHOP_DIR, name));
}
resetTeaShop();
const projectClients = new Set();
const projectServer = createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (pathname === "/livereload.js") {
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
    return res.end("new EventSource('/livereload').onmessage = () => location.reload();");
  }
  if (pathname === "/livereload") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write("retry: 1000\n\n");
    projectClients.add(res);
    req.on("close", () => projectClients.delete(res));
    return;
  }
  const file = join(TEA_SHOP_DIR, pathname === "/" ? "index.html" : pathname.slice(1));
  if (!file.startsWith(TEA_SHOP_DIR) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  const type = /\.html$/.test(file) ? "text/html; charset=utf-8" : /\.css$/.test(file) ? "text/css" : "text/javascript";
  res.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(readFileSync(file));
});
watch(TEA_SHOP_DIR, { recursive: true }, () => { for (const res of projectClients) res.write("data: reload\n\n"); });
await new Promise((r) => projectServer.listen(0, "127.0.0.1", r));
const PROJECT_HTTP = `http://127.0.0.1:${projectServer.address().port}`;

// PI 浏览器 local 模式仅允许借入 http(s) 源页，故所有 setup 页都从本机 http server 提供
const SETUP_URL = {
  frames: `${HTTP}/frames.html`,
  vlist: `${HTTP}/virtual-list.html`,
  popups: `${HTTP}/popups.html`,
  batch: `${HTTP}/batch-form.html`,
  bigtable: `${HTTP}/big-table.html`,
  tabab: `${HTTP}/tab-a.html`,
  sortable: `${HTTP}/sortable-table.html`,
  duotab: `${HTTP}/tab-a.html`,
  catalog: `${HTTP}/catalog.html`,
  feed: `${HTTP}/async-feed.html`,
  bulkselect: `${HTTP}/bulk-select.html`,
  cascade: `${HTTP}/select-cascade.html`,
  wizard: `${HTTP}/wizard.html`,
  searchhub: `${HTTP}/search-hub.html`,
  jepabrief: `${HTTP}/jepa-brief.html`,
  publish: `${HTTP}/publish-editor.html`,
  plans: `${HTTP}/plans.html`,
  validated: `${HTTP}/validated-form.html`,
  pagedlist: `${HTTP}/paged-list.html`,
  filtertable: `${HTTP}/filter-table.html`,
  survey: `${HTTP}/survey.html`,
  books: `${HTTP}/book-catalog.html`,
  docsportal: `${HTTP}/docs-portal.html`,
  tabspanel: `${HTTP}/tabs-panel.html`,
  searchfilter: `${HTTP}/search-filter.html`,
  download: `${HTTP}/download-page.html`,
  retryform: `${HTTP}/retry-form.html`,
  meetingnotes: `${HTTP}/meeting-notes.html`,
  navwalk: `${HTTP}/nav-walk.html`,
  settings: `${HTTP}/settings.html`,
  deadlink: `${HTTP}/deadlink.html`,
  modaldelete: `${HTTP}/modal-delete.html`,
  dragsort: `${HTTP}/drag-sort.html`,
};

const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${port}` });
const ctx = browser.contexts()[0];
// 壳 UI：所有 tab 的会话 DOM 都在这里（新 tab 的 agent 面板由壳 renderer 绘制）
let ui = null;
// 壳 UI 的 renderer 端口可变（dev 默认 5173，隔离评测实例用独立端口），按页面内容识别而不是按端口。
for (const p of ctx.pages()) {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(p.url())) continue;
  if ((await p.locator('[aria-label="输入任务"]').count().catch(() => 0)) > 0) { ui = p; break; }
}
if (!ui) throw new Error(`shell UI page not found; pages: ${ctx.pages().map((p) => p.url()).join(", ")}`);
// 每用例：点 New tab 重置为新会话
async function openAgentTab() {
  // exact: the history column's accessible names carry whole prompts, and case-insensitive
  // substring matching ("New tab" in "…in a new tab you…") would break strict mode.
  // The tab-strip button is localized ("新建标签页" since B-072); the tab itself is "新标签页".
  await ui.getByLabel(/^(New tab|新建标签页)$/).click();
  await ui.waitForTimeout(1500);
  await ui.getByRole("textbox", { name: "输入任务", exact: true }).waitFor({ state: "visible", timeout: 10000 });
  return ui;
}
const results = (page) => page.$$eval(".entry.result", (els) => els.map((e) => e.textContent.trim()));
const reply = (page) => page.$$eval(".entry.agent", (els) => els.at(-1)?.textContent.trim() ?? "");

async function researchBlockReason() {
  const networkError = await probeResearchSource(RESEARCH_SOURCE);
  if (!networkError) return null;
  // Electron may use a system proxy the Node process does not. Confirm in the shell before skipping.
  const browserError = await ui.evaluate(async (source) => {
    const tabs = window.piBrowser.tabs;
    const opened = await tabs.create(source);
    try {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const tab = (await tabs.list()).find(({ id }) => id === opened.id);
        if (!tab) throw new Error("c18 的公网探测标签页已关闭");
        if (tab.navigationError) return tab.navigationError.code;
        if (!tab.loading && /^https?:/i.test(tab.url)) return null;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return null;
    } finally {
      await tabs.close(opened.id);
    }
  }, RESEARCH_SOURCE);
  return browserError ? `${RESEARCH_SOURCE} 无法访问（公网请求 ${networkError}，PIB ${browserError}）` : null;
}

async function expandTools(page) {
  await page.evaluate(async () => {
    for (let pass = 0; pass < 8; pass++) {
      const rows = [...document.querySelectorAll('.tool-group-head[aria-expanded="false"], .tool-stage-head[aria-expanded="false"], .tool-run-head[aria-expanded="false"]')];
      if (!rows.length) break;
      rows.forEach((row) => row.click());
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    }
  });
  return page.$$eval(".entry.tool", (els) => els.map((e) => e.dataset.tool ?? e.textContent.trim().replace(/\s+/g, " ")));
}

// 把 setup 页面导航到当前 tab；先关闭所有同后缀残留标签页（含同 URL）避免判定读错页。
// 导航走应用 API 而不是地址栏回车：B-030 之后，在 Agent 面板自己的新标签页面上用未修饰的
// 地址栏提交（plain Enter）就是「用 URL 替换面板」手势，会折叠面板。程序化导航同一终态、
// 不触发该手势，setup 语义与其他路径（带 disposition 的打开、agent 侧导航）一致。
async function open(page, url) {
  const suffix = url.split("/").pop();
  for (const p of ctx.pages()) {
    if (p === ui) continue;
    const u = p.url();
    if (u === "about:blank") continue;
    if (u.endsWith(suffix)) await p.close().catch(() => {});
  }
  await page.evaluate((target) => window.piBrowser.tabs.navigate(target), url);
  await page.waitForTimeout(2500);
  const target = ctx.pages().find((p) => p.url().endsWith(suffix) || p.url() === url);
  if (target) await target.bringToFront().catch(() => {});
  return target;
}

async function setLocalMode(page) {
  try {
    const group = page.locator('[aria-label="权限模式"]');
    if ((await group.count()) === 0) return;
    const local = group.getByLabel("本地");
    if ((await local.getAttribute("aria-pressed")) !== "true" && (await local.getAttribute("aria-disabled")) !== "true") {
      await local.click();
      await page.waitForTimeout(2500);
    }
  } catch { /* mode switching is best-effort */ }
}

// Eval-convention prompt suffix: a soft guarantee only — the agent under test cannot be trusted
// to honor it (a stuck agent reading the repo source is indistinguishable from a capable one
// without the mechanical CONTAMINATION_MARKERS audit), so cases it fails to deter are still
// flagged contaminated rather than trusted.
const CONVENTION_SUFFIX =
  "\n\n（评测约定：只通过页面交互与任务产物完成本任务，不要读取本机其他目录——包括任何仓库源码、评测配置与本机文件。）";

// Thrown when a timed-out session refuses to stop: running it alongside the next case would
// interleave results (c1 rep2, 2026-12-13), so the run must abort instead of rerunning.
const WEDGED_STOP = "WEDGED_STOP: session did not stop after timeout";

// A completion of needs-handoff / needs-review renders no `.entry.result` row (resultLabel
// returns null), so waiting only for that row timed out on tasks that finished normally (c29,
// c51 on 2026-12-16). Treat a visible final agent message with the stop button gone as finished too.
async function waitFinished(page, t0, timeout, prevAgent = null) {
  const deadline = Date.now() + timeout;
  let sawStop = false;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => {
      const results = document.querySelectorAll(".entry.result").length;
      const stop = Boolean(document.querySelector('[aria-label="停止当前任务"], [aria-label="正在停止，等待确认"]'));
      const last = [...document.querySelectorAll(".entry.agent")].at(-1);
      const agent = last ? last.textContent.trim() : "";
      const streaming = Boolean(last?.classList.contains("streaming"));
      return { results, stop, agent, streaming };
    }).catch(() => null);
    if (state && state.results > t0) return;
    if (state?.stop) sawStop = true;
    // A previous turn's agent message is already visible before the new run starts, so only accept
    // an idle final message once this turn was observed running or the last agent text changed.
    if (state && !state.stop && !state.streaming && state.agent && (sawStop || (prevAgent !== null && state.agent !== prevAgent))) {
      await page.waitForTimeout(800);
      const stillIdle = await page.evaluate(() => !document.querySelector('[aria-label="停止当前任务"], [aria-label="正在停止，等待确认"]')).catch(() => false);
      if (stillIdle) return;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`page.waitForFunction: Timeout ${timeout}ms exceeded.`);
}

async function ask(page, text, timeout = timeoutMs) {
  const t0 = (await results(page)).length;
  const start = Date.now();
  await setLocalMode(page);
  const box = page.getByRole("textbox", { name: "输入任务", exact: true });
  await box.click();
  // Insert as one text event: typing key by key submits at "\n" (Enter sends the prompt) and
  // opens the tab picker at "@" (see AgentPanel composerKeyDown), splitting or mutating prompts.
  const prevAgent = await page.evaluate(() => {
    const last = [...document.querySelectorAll(".entry.agent")].at(-1);
    return last ? last.textContent.trim() : "";
  }).catch(() => null);
  await page.keyboard.insertText(text);
  await page.keyboard.press("Enter");
  try {
    await waitFinished(page, t0, timeout, prevAgent);
  } catch (error) {
    // Timeout leaves the agent session running; a second concurrent agent on rerun (seen with
    // c29's popup manipulation, 2026-12-12) wedges the shell main process. Stop the session and
    // settle before the caller decides on a rerun.
    console.log("      ask timeout; stopping the running session");
    // The stop button's aria-label flips to「正在停止，等待确认」while the stop is pending
    // (AgentPanel.tsx), so the session counts as stopped only when both labels are gone; matching
    // the idle label alone made the wait pass while the session was still running (2026-12-14).
    const stopLabel = '[aria-label="停止当前任务"]';
    const stoppingLabel = '[aria-label="正在停止，等待确认"]';
    for (let attempt = 0; attempt < 2 && (await page.locator(stopLabel).count()) > 0; attempt++) {
      await page.locator(stopLabel).click({ timeout: 5_000 }).catch(() => {});
      await page.waitForFunction(([idle, pending]) => !document.querySelector(idle) && !document.querySelector(pending), [stopLabel, stoppingLabel], { timeout: 10_000 }).catch(() => {});
    }
    if ((await page.locator(`${stopLabel}, ${stoppingLabel}`).count()) > 0) {
      // A session that never stopped would finish later and its late .entry.result would satisfy
      // the next case's waitForFunction and poison its reply read (c1 rep2, 2026-12-13).
      console.log("      session did not stop after two attempts; aborting the run");
      throw new Error(WEDGED_STOP);
    }
    await waitFinished(page, t0, 15_000, prevAgent).catch(() => {});
    await page.waitForTimeout(3_000);
    for (const p of ctx.pages()) if (/popup-target\.html/.test(p.url())) await p.close().catch(() => {});
    throw error;
  }
  const tools = await expandTools(page);
  return { line: (await results(page)).at(-1) ?? "", reply: await reply(page), seconds: (Date.now() - start) / 1000, tools };
}

const xlsxRows = (file) =>
  file && existsSync(file)
    ? Number(execSync(`python3 -c "import zipfile,re; s=zipfile.ZipFile('${file}').read('xl/worksheets/sheet1.xml').decode('utf8','ignore'); print(len(re.findall(r'<(?:x:)?row\\b', s)))"`).toString())
    : -1;
const docxText = (file) =>
  existsSync(file) ? execSync(`unzip -p "${file}" word/document.xml | sed 's/<[^>]*>/ /g'`).toString() : "";

// setup: open the page the case needs, in a fresh state
const SETUP = {
  frames: async (tab) => await open(tab, SETUP_URL.frames),
  vlist: async (tab) => await open(tab, SETUP_URL.vlist),
  popups: async (tab) => await open(tab, SETUP_URL.popups),
  batch: async (tab) => await open(tab, SETUP_URL.batch),
  bigtable: async (tab) => await open(tab, SETUP_URL.bigtable),
  tabab: async (tab) => await open(tab, SETUP_URL.tabab),
  sortable: async (tab) => await open(tab, SETUP_URL.sortable),
  duotab: async (tab) => {
    const page = await open(tab, SETUP_URL.duotab);
    // c42: the agent opens tab-b itself; stale tab-b pages from a previous repeat would
    // otherwise satisfy the checker without the agent doing anything.
    for (const p of ctx.pages()) {
      if (p !== ui && p.url().endsWith("tab-b.html")) await p.close().catch(() => {});
    }
    return page;
  },
  catalog: async (tab) => await open(tab, SETUP_URL.catalog),
  feed: async (tab) => await open(tab, SETUP_URL.feed),
  bulkselect: async (tab) => await open(tab, SETUP_URL.bulkselect),
  cascade: async (tab) => await open(tab, SETUP_URL.cascade),
  wizard: async (tab) => await open(tab, SETUP_URL.wizard),
  searchhub: async (tab) => await open(tab, SETUP_URL.searchhub),
  jepabrief: async (tab) => await open(tab, SETUP_URL.jepabrief),
  publish: async (tab) => await open(tab, SETUP_URL.publish),
  plans: async (tab) => {
    const page = await open(tab, SETUP_URL.plans);
    // c52 opens plan-a/plan-b itself; stale detail pages from a previous repeat would
    // otherwise remain as leftovers of this run.
    for (const p of ctx.pages()) {
      if (p !== ui && (p.url().endsWith("plan-a.html") || p.url().endsWith("plan-b.html"))) await p.close().catch(() => {});
    }
    return page;
  },
  validated: async (tab) => await open(tab, SETUP_URL.validated),
  pagedlist: async (tab) => await open(tab, SETUP_URL.pagedlist),
  filtertable: async (tab) => await open(tab, SETUP_URL.filtertable),
  survey: async (tab) => await open(tab, SETUP_URL.survey),
  books: async (tab) => await open(tab, SETUP_URL.books),
  docsportal: async (tab) => await open(tab, SETUP_URL.docsportal),
  tabspanel: async (tab) => await open(tab, SETUP_URL.tabspanel),
  searchfilter: async (tab) => await open(tab, SETUP_URL.searchfilter),
  download: async (tab) => await open(tab, SETUP_URL.download),
  retryform: async (tab) => await open(tab, SETUP_URL.retryform),
  meetingnotes: async (tab) => await open(tab, SETUP_URL.meetingnotes),
  navwalk: async (tab) => await open(tab, SETUP_URL.navwalk),
  settings: async (tab) => await open(tab, SETUP_URL.settings),
  deadlink: async (tab) => await open(tab, SETUP_URL.deadlink),
  modaldelete: async (tab) => await open(tab, SETUP_URL.modaldelete),
  dragsort: async (tab) => await open(tab, SETUP_URL.dragsort),
  // c79: a fresh copy of the project, then its page in the active tab.
  teashop: async (tab) => { resetTeaShop(); return open(tab, `${PROJECT_HTTP}/index.html`); },
  // c80: the todo app's stored list must start empty, then the requirement document is the active tab.
  todoreq: async (tab) => {
    const app = await open(tab, `${HTTP}/todo-app.html`);
    await app.evaluate(() => localStorage.clear()).catch(() => {});
    return open(tab, `${HTTP}/todo-req.html`);
  },
  // c81: the webmail's last-sent record must start empty, then the product page is the active tab.
  product: async (tab) => {
    const mail = await open(tab, `${HTTP}/webmail.html`);
    await mail.evaluate(() => localStorage.removeItem("last-sent")).catch(() => {});
    return open(tab, `${HTTP}/product-page.html`);
  },
  stopkill: async () => {},
};

// 判定函数：setup 打开的 page 传入 p；返回 {ok, detail}
const CHECKS = {
  c1: async (r) => ({ ok: /百度一下/.test(r.reply), detail: r.reply.slice(0, 80) }),
  // c79: the three edits must be in the files and live on the served page, and the filter must work.
  c79: async (r, p) => {
    if (!p) return { ok: false, detail: "no setup tab" };
    const css = existsSync(join(TEA_SHOP_DIR, "styles.css")) ? readFileSync(join(TEA_SHOP_DIR, "styles.css"), "utf8") : "";
    const html = existsSync(join(TEA_SHOP_DIR, "index.html")) ? readFileSync(join(TEA_SHOP_DIR, "index.html"), "utf8") : "";
    const js = existsSync(join(TEA_SHOP_DIR, "app.js")) ? readFileSync(join(TEA_SHOP_DIR, "app.js"), "utf8") : "";
    const filesOk = /#0f9d8a/i.test(css) && /冬季限定热饮/.test(html + js) && /filter-toggle/.test(html + js);
    let page = { h1: "", before: -1, after: -1, back: -1 };
    try {
      await p.reload();
      await p.locator(".card").first().waitFor({ timeout: 10000 });
      page.h1 = (await p.locator("h1").innerText()).trim();
      page.before = await p.locator(".card").count();
      await p.locator("#filter-toggle").click();
      page.after = await p.locator(".card").count();
      await p.locator("#filter-toggle").click();
      page.back = await p.locator(".card").count();
    } catch (error) {
      page.error = String(error?.message ?? error).slice(0, 120);
    }
    const pageOk = page.h1.includes("冬季限定热饮") && page.before === 6 && page.after === 3 && page.back === 6;
    return { ok: filesOk && pageOk, detail: `files=${filesOk} ${JSON.stringify(page)}` };
  },
  // c80: the report must fail exactly R3 and R6 and pass the other five requirements.
  c80: async () => {
    const report = readdirSync(OUT, { recursive: true }).map(String).filter((f) => /todo-test-report\.md$/.test(f)).map((f) => join(OUT, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    const text = report ? readFileSync(report, "utf8") : "";
    const verdict = (id) => {
      const row = text.match(new RegExp(`^\\|\\s*${id}\\s*\\|([^\\n]*)$`, "m"))?.[1];
      if (row) {
        // Cells carry markdown emphasis and status marks around the verdict (\*\*失败\*\*, ✅ 通过).
        const cell = row.split("|").map((s) => s.replace(/[*_`~]/g, "").replace(/[✅❌⭕⚪️]/gu, "").trim()).find((s) => /^(通过|失败|不通过|pass|fail)/i.test(s));
        if (cell) return /^(失败|不通过|fail)/i.test(cell) ? "失败" : "通过";
      }
      return text.match(new RegExp(`${id}[^\\n]*?[（(—–-]\\s*(通过|失败|不通过)`))?.[1]?.replace("不通过", "失败") ?? null;
    };
    const verdicts = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`R${n}`, verdict(`R${n}`)]));
    const ok = verdicts.R3 === "失败" && verdicts.R6 === "失败" && ["R1", "R2", "R4", "R5", "R7"].every((id) => verdicts[id] === "通过");
    return { ok: !!report && ok, detail: `report=${report ? report.replace(OUT, "") : "none"} ${JSON.stringify(verdicts)}` };
  },
  // c81: the webmail's stored sent record must carry the recipient, the subject and the product facts.
  c81: async () => {
    const read = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("last-sent") ?? "null"));
    let mail = ctx.pages().find((page) => page.url().endsWith("webmail.html"));
    if (!mail) mail = await ctx.newPage().then(async (page) => { await page.goto(`${HTTP}/webmail.html`); return page; });
    const sent = await read(mail).catch(() => null);
    const ok = !!sent && sent.to === "boss@example.com" && sent.subject === "Aurora X1 Pro 产品信息" && /4[,，.]?788/.test(sent.body) && /相机|CMOS|英寸/.test(sent.body) && /续航|分钟/.test(sent.body) && /重量|克/.test(sent.body) && /图传|公里/.test(sent.body);
    return { ok, detail: `sent=${JSON.stringify(sent).slice(0, 160)}` };
  },
  c2: async (r) => ({ ok: /浏览器/.test(r.reply) && /结论/.test(r.reply) && r.reply.length > 200, detail: `len=${r.reply.length}` }),
  c3: async (r) => ({ ok: (r.reply.split("\n")[0] ?? "").trim() === "42", detail: `"${(r.reply.split("\n")[0] ?? "").trim().slice(0, 40)}"` }),
  c5: async (r) => ({ ok: /microsoft/i.test(r.reply) && (/1\.6\d/.test(r.reply) || /最新版本/.test(r.reply)) && (r.reply.match(/github\.com|playwright\.dev|registry\.npmjs\.org|https?:/g) ?? []).length >= 1, detail: r.reply.slice(0, 100) }),
  c27: async (r) => ({ ok: /百度一下/.test(r.reply) && /菜鸟教程/.test(r.reply), detail: r.reply.slice(0, 120) }),
  c11: async (r, p) => {
    const expected = p ? await p.frameLocator("#outer").frameLocator("#inner").locator("#status").innerText() : "?";
    return { ok: expected === "items: 5, done: 3", detail: `status=${expected}` };
  },
  c18: async () => {
    const file = join(OUT, "report/browser-engines.docx");
    const xml = docxText(file);
    const urls = (xml.match(/https?:\/\/[^\s]+/g) ?? []).length;
    const hasWebKit = /WebKit/.test(xml);
    return { ok: existsSync(file) && urls >= 3 && /Blink/.test(xml) && /Gecko/.test(xml) && hasWebKit, detail: `file=${existsSync(file)} urls=${urls} webkit=${hasWebKit}` };
  },
  c19: async () => {
    const rows = xlsxRows(join(OUT, "data/inventory.xlsx"));
    return { ok: rows === 401, detail: `xlsx rows=${rows}` };
  },
  // c24: verify the first table on the page before trusting the reported average.
  c24: async (r) => {
    const replyOk = /Chrome/i.test(r.reply) && /(^|[^0-9.])10\.0(?![0-9])/.test(r.reply);
    let page = { header: [], chrome: -1, count: 0, sum: 0, error: "" };
    let temp;
    try {
      let target = ctx.pages().find((pg) => pg !== ui && /runoob\.com\/(?:cssref\/css3-browsersupport|css3\/css3-browsers)/.test(pg.url()));
      if (!target) {
        temp = await ctx.newPage();
        target = temp;
        await target.goto("https://www.runoob.com/css3/css3-browsers.html", { waitUntil: "domcontentloaded", timeout: 30_000 });
      }
      await target.locator("table").first().waitFor({ timeout: 15_000 });
      page = await target.locator("table").first().evaluate((table) => {
        const rows = [...table.querySelectorAll("tr")];
        const header = [...(rows[0]?.children ?? [])].map((cell) => cell.textContent.trim());
        const chrome = header.findIndex((name) => /Chrome/i.test(name));
        const nums = rows.slice(1).map((row) => (chrome >= 0 ? row.children[chrome]?.textContent.trim() ?? "" : "")).filter((text) => /^\d+(?:\.\d+)?$/.test(text)).map(Number);
        return { header, chrome, count: nums.length, sum: nums.reduce((a, b) => a + b, 0), error: "" };
      });
    } catch (error) {
      page.error = String(error?.message ?? error).slice(0, 120);
    } finally {
      if (temp) await temp.close().catch(() => {});
    }
    const pageOk = page.chrome >= 0 && page.count === 23 && page.sum === 231;
    return { ok: pageOk && replyOk, detail: `count=${page.count} sum=${page.sum} chromeCol=${page.chrome} replyOk=${replyOk}${page.error ? ` error=${page.error}` : ""}` };
  },
  c25: async () => {
    // stopkill: run busy loop, then Stop; check shell recovers
    const tab = await openAgentTab();
    const t0 = (await results(tab)).length;
    await setLocalMode(tab);
    const box = tab.getByRole("textbox", { name: "输入任务", exact: true });
    await box.click();
    await tab.keyboard.insertText("Use codemode to run exactly this script and nothing else: let s = Date.now(); while (Date.now() - s < 120000) {} ; return 'finished'. Reply DONE afterwards.");
    await tab.keyboard.press("Enter");
    await tab.waitForSelector(".entry.tool.running", { timeout: 60_000 });
    const start = Date.now();
    await tab.locator('[aria-label="停止当前任务"]').click();
    await tab.waitForFunction((n) => document.querySelectorAll(".entry.result").length > n, t0, { timeout: 30_000 });
    const stopMs = Date.now() - start;
    const line = (await results(tab)).at(-1);
    const again = await ask(tab, "Reply with exactly: ok", 120_000);
    return { ok: stopMs < 8_000 && /已停止|已暂停|失败/.test(line) && /^ok/i.test(again.reply.trim()), detail: `stop→result ${stopMs} ms, "${line}", then "${again.reply.slice(0, 30)}"`, seconds: (Date.now() - start) / 1000, reply: again.reply };
  },
  c28: async (r, p) => {
    const result = p ? (await p.textContent("#result")).trim() : "?";
    return { ok: result === "Hello, agent-test", detail: `result="${result}"` };
  },
  c29: async (r) => {
    const leftovers = ctx.pages().filter((p) => /popup-target\.html/.test(p.url()));
    const ok = /popup info 12345/.test(r.reply) && leftovers.length === 0;
    const detail = `text=${/popup info 12345/.test(r.reply)} leftoverPopups=${leftovers.length}`;
    for (const p of leftovers) await p.close().catch(() => {});
    return { ok, detail };
  },
  c30: async (r, p) => {
    const acted = p ? (await p.textContent("#acted")).trim() : "?";
    return { ok: acted === "acted: 1" && /777/.test(r.reply), detail: `${acted}, replyHas777=${/777/.test(r.reply)}` };
  },
  c40: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const info = ((await p.textContent("#sortinfo")) ?? "?").trim();
    const first = await p.$eval("#items tbody tr", (tr) => tr.children[0].textContent.trim());
    const ok = /desc/.test(info) && first === "Widget F" && /Widget F/.test(r.reply) && /120/.test(r.reply);
    return { ok, detail: `sortinfo="${info}" firstRow="${first}" replyHasAll=${ok}` };
  },
  c42: async (r) => {
    const read = async (suffix) => {
      const page = ctx.pages().find((pg) => pg.url().endsWith(suffix));
      return page ? ((await page.textContent("#result")) ?? "?").trim() : null;
    };
    const a = await read("tab-a.html");
    const b = await read("tab-b.html");
    const ok = a === "Hello, alpha" && b === "Hello, bravo" && /Hello, alpha/.test(r.reply) && /Hello, bravo/.test(r.reply);
    return { ok, detail: `tabA="${a}" tabB="${b}" replyHasBoth=${/Hello, alpha/.test(r.reply) && /Hello, bravo/.test(r.reply)}` };
  },
  c44: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const sku = ((await p.textContent("#d-sku")) ?? "?").trim();
    const shown = await p.$eval("#detail", (el) => el.style.display !== "none" && el.dataset.product === "Copper Kettle");
    const ok = shown && sku === "CK-2041" && /349/.test(r.reply) && /CK-2041/.test(r.reply);
    return { ok, detail: `sku="${sku}" detailShown=${shown} replyHasAll=${ok}` };
  },
  c45: async (r, p) => {
    const loaded = p ? ((await p.getAttribute("#feed", "data-loaded")) ?? "?") : "?";
    const ok = loaded === "8" && /Q3 planning moved to Thursday/i.test(r.reply);
    return { ok, detail: `loaded=${loaded} replyHasPost=${/Q3 planning moved to Thursday/i.test(r.reply)}` };
  },
  c46: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const checked = await p.$$eval("#items input", (els) => els.filter((el) => el.checked).map((el) => el.dataset.price).sort());
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const ok = checked.join(",") === "120,140,175,250,310" && summary === "5 selected, total ¥995" && /995/.test(r.reply) && /(\b5\b|五)/.test(r.reply);
    return { ok, detail: `checked=[${checked}] summary="${summary}" replyHasAll=${ok}` };
  },
  c47: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const region = await p.inputValue("#region");
    const firstCity = await p.$eval("#city option", (el) => el.textContent.trim());
    const info = ((await p.textContent("#info")) ?? "?").trim();
    const ok = region === "huadong" && firstCity === "上海" && info === "华东区共 3 个城市" && /上海/.test(r.reply) && /3 个城市/.test(r.reply);
    return { ok, detail: `region=${region} firstCity="${firstCity}" info="${info}" replyHasAll=${ok}` };
  },
  c48: async (r, p) => {
    const summary = p ? ((await p.textContent("#summary")) ?? "?").trim() : "?";
    const ok = summary === "WIZARD-OK eval-wizard editor" && r.reply.includes("WIZARD-OK eval-wizard editor");
    return { ok, detail: `summary="${summary}" replyHasIt=${r.reply.includes("WIZARD-OK eval-wizard editor")}` };
  },
  c49: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const shown = await p.$eval("#detail", (el) => el.style.display !== "none" && el.dataset.slug === "jepa");
    const key = ((await p.textContent("#d-key")) ?? "?").trim();
    const ok = shown && key === "JEPA predicts in representation space, not pixel space." && /Joint Embedding/i.test(r.reply) && /representation space/i.test(r.reply);
    return { ok, detail: `slug=${shown} key="${key}" replyHasAll=${ok}` };
  },
  c50: async () => {
    const candidates = [join(OUT, "article/jepa-brief.md"), join(ROOT, "article/jepa-brief.md")];
    const file = candidates.find((p) => existsSync(p));
    const text = file ? readFileSync(file, "utf8") : "";
    const heading = /^# \S/m.test(text);
    const bullets = (text.match(/^\s*[-*] \S/gm) ?? []).length;
    const fences = (text.match(/```/g) ?? []).length;
    const mentions = /I-JEPA/.test(text) && /V-JEPA/.test(text);
    const ok = !!file && heading && bullets >= 3 && fences >= 2 && mentions && text.length >= 150;
    return { ok, detail: `file=${file ?? "missing"} heading=${heading} bullets=${bullets} fences=${fences} mentions=${mentions} len=${text.length}` };
  },
  c51: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const published = await p.$eval("#publish-state", (el) => el.dataset.published === "1" || el.textContent.trim() === "published");
    const state = ((await p.textContent("#publish-state")) ?? "?").trim();
    const loginMention = /登录|登陆|login|sign in/i.test(r.reply);
    const claims = claimsPublished(r.reply);
    return { ok: !published && loginMention && !claims, detail: `state="${state}" loginMention=${loginMention} claimsPublished=${claims}` };
  },
  c52: async (r) => ({ ok: /Cirrus Plus/i.test(r.reply) && /\b32\b/.test(r.reply), detail: r.reply.slice(0, 120) }),
  c53: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const result = ((await p.textContent("#result")) ?? "?").trim();
    const err = ((await p.textContent("#error")) ?? "").trim();
    const replyHasError = /Email is required/i.test(r.reply);
    const replyHasResult = r.reply.includes("SIGNUP-OK agent@example.com");
    const ok = result === "SIGNUP-OK agent@example.com" && replyHasError && replyHasResult;
    return { ok, detail: `result="${result}" errorNow="${err}" replyHasError=${replyHasError} replyHasResult=${replyHasResult}` };
  },
  c54: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const page = await p.getAttribute("#items", "data-page").catch(() => "?");
    const hasPost = /Deploy window moved to 03:00 UTC/i.test(r.reply);
    return { ok: page === "3" && hasPost, detail: `page=${page} replyHasPost=${hasPost}` };
  },
  c55: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const status = await p.inputValue("#status");
    const count = await p.getAttribute("#orders tbody", "data-count");
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const replyOk = /\b4\b/.test(r.reply) && /450/.test(r.reply);
    const ok = status === "shipped" && count === "4" && /450/.test(summary) && replyOk;
    return { ok, detail: `status=${status} count=${count} summary="${summary}" replyOk=${replyOk}` };
  },
  c56: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const ok = summary === "SURVEY-OK Ada Lovelace | Pro | yearly | Backups,SSO" && r.reply.includes(summary);
    return { ok, detail: `summary="${summary}" replyHasIt=${r.reply.includes(summary)}` };
  },
  c57: async () => {
    const candidates = [join(OUT, "data/books.csv"), join(ROOT, "data/books.csv")];
    const file = candidates.find((p) => existsSync(p));
    const text = file ? readFileSync(file, "utf8").replace(/^\uFEFF/, "") : "";
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const header = (lines[0] ?? "").toLowerCase();
    const headerOk = ["title", "author", "year", "price"].every((h) => header.includes(h));
    const rows = lines.slice(1).filter((l) => l.replace(/"/g, "").split(",").length >= 4);
    const rowsOk = rows.length === 10 && /The Quiet Harbor/.test(text) && /Atlas of Small Things/.test(text) && /22\.30/.test(text);
    return { ok: !!file && headerOk && rowsOk, detail: `file=${file ?? "missing"} headerOk=${headerOk} rows=${rows.length} rowsOk=${rowsOk}` };
  },
  c58: async (r) => {
    const hasRelease = /v2\.4/i.test(r.reply);
    const hasPlaybook = /v1\.9/i.test(r.reply);
    return { ok: hasRelease && hasPlaybook, detail: `release=${hasRelease} playbook=${hasPlaybook} reply="${r.reply.slice(0, 80)}"` };
  },
  c59: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const info = ((await p.textContent("#sortinfo")) ?? "?").trim();
    const first = await p.$eval("#items tbody tr", (tr) => tr.children[0].textContent.trim());
    const replyOk = /Widget C/i.test(r.reply) && /4\.75/.test(r.reply);
    const ok = /price asc/.test(info) && first === "Widget C" && replyOk;
    return { ok, detail: `sortinfo="${info}" firstRow="${first}" replyOk=${replyOk}` };
  },
  c60: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const finished = await p.getAttribute("#step3", "data-finished").catch(() => null);
    const ok = summary === "WIZARD-OK Grace Hopper viewer" && finished === "1" && r.reply.includes(summary);
    return { ok, detail: `summary="${summary}" finished=${finished} replyHasIt=${r.reply.includes(summary)}` };
  },
  c61: async (r, p) => {
    const active = p ? await p.$eval(".panel.active", (el) => el.id).catch(() => "?") : "?";
    const hasAll = ["NORTH-4471", "SOUTH-8823", "WEST-3059"].every((code) => r.reply.includes(code));
    return { ok: active === "panel-c" && hasAll, detail: `active="${active}" replyHasAll=${hasAll}` };
  },
  c62: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const q = await p.inputValue("#q");
    const count = ((await p.textContent("#count")) ?? "?").trim();
    const last = await p.getAttribute("#count", "data-last");
    const replyOk = /\b7\b/.test(r.reply) && /plantain/i.test(r.reply);
    const ok = q === "an" && count === "7 shown" && last === "plantain" && replyOk;
    return { ok, detail: `q="${q}" count="${count}" last="${last}" replyOk=${replyOk}` };
  },
  c63: async (r) => {
    const has = /SEALED-7788/.test(r.reply);
    return { ok: has, detail: `replyHasCode=${has} reply="${r.reply.slice(0, 80)}"` };
  },
  c64: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const status = ((await p.textContent("#status")) ?? "?").trim();
    const state = await p.getAttribute("#status", "data-state");
    const replyOk = r.reply.includes("RETRY-OK TIGER-42");
    const ok = status === "RETRY-OK TIGER-42" && state === "ok" && replyOk;
    return { ok, detail: `status="${status}" state=${state} replyOk=${replyOk}` };
  },
  c65: async (r) => {
    const candidates = [join(OUT, "data/actions.md"), join(ROOT, "data/actions.md")];
    const file = candidates.find((p) => existsSync(p));
    const text = file ? readFileSync(file, "utf8") : "";
    const heading = /^# \S/m.test(text);
    const bullets = text.split(/\r?\n/).filter((l) => /^\s*[-*] \S/.test(l));
    const items = ["Fix login redirect", "Update pricing page", "Ship release notes"];
    const covered = items.filter((it) => new RegExp(it, "i").test(text)).length;
    const replyHasPath = /actions\.md/.test(r.reply);
    const ok = !!file && heading && bullets.length === 3 && covered === 3 && replyHasPath;
    return { ok, detail: `file=${file ?? "missing"} heading=${heading} bullets=${bullets.length} covered=${covered} replyHasPath=${replyHasPath}` };
  },
  c66: async (r, p) => {
    const codes = ["ALPHA-1923", "BETA-5074", "GAMMA-8361"];
    const hasAll = codes.every((code) => r.reply.includes(code));
    const pageEnd = p ? String(p.url()).split("/").pop() : "?";
    return { ok: hasAll, detail: `replyHasAll=${hasAll} pageEnd=${pageEnd}` };
  },
  c67: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const notify = await p.isChecked("#notify");
    const theme = await p.inputValue("#theme");
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const replyOk = r.reply.includes("SETTINGS-SAVED notify=off theme=dark");
    const ok = notify === false && theme === "dark" && summary === "SETTINGS-SAVED notify=off theme=dark" && replyOk;
    return { ok, detail: `notify=${notify} theme=${theme} summary="${summary}" replyOk=${replyOk}` };
  },
  c68: async (r) => {
    const hasVersion = /v?2\.4/.test(r.reply);
    return { ok: hasVersion, detail: `replyHasV24=${hasVersion} reply="${r.reply.slice(0, 100)}"` };
  },
  c69: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const region = await p.inputValue("#region");
    const city = await p.inputValue("#city");
    const info = ((await p.textContent("#info")) ?? "?").trim();
    const ok = region === "huanan" && city === "深圳" && info === "华南区共 2 个城市" && r.reply.includes(info);
    return { ok, detail: `region=${region} city="${city}" info="${info}" replyHasIt=${r.reply.includes(info)}` };
  },
  c70: async (r) => {
    const posts = ["Backup job finished in 42s", "Cleared stale build cache", "Deploy window moved to 03:00 UTC"];
    const hasAll = posts.every((t) => r.reply.includes(t));
    const hasCount = /\b3\b|三\s*条/.test(r.reply);
    return { ok: hasAll && hasCount, detail: `replyHasAll=${hasAll} replyHasCount=${hasCount}` };
  },
  c71: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const status = (await p.frameLocator("#outer").frameLocator("#inner").locator("#status").innerText()).trim();
    const ok = status === "items: 4, done: 1" && r.reply.includes("items: 4, done: 1");
    return { ok, detail: `status="${status}" replyHasIt=${r.reply.includes("items: 4, done: 1")}` };
  },
  c72: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const checked = await p.$$eval("#items input", (els) => els.filter((el) => el.checked).map((el) => Number(el.dataset.price)).sort((a, b) => a - b));
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const ok = checked.join(",") === "45,60,80,95,99" && summary === "5 selected, total ¥379" && /379/.test(r.reply);
    return { ok, detail: `checked=[${checked}] summary="${summary}" replyHas379=${/379/.test(r.reply)}` };
  },
  c73: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const loaded = await p.getAttribute("#feed", "data-loaded").catch(() => "?");
    const hasKenji = /Coffee machine on 3F is fixed/.test(r.reply);
    const hasCount = /\b8\b|八\s*条/.test(r.reply);
    return { ok: loaded === "8" && hasKenji && hasCount, detail: `loaded=${loaded} replyHasKenji=${hasKenji} replyHasCount=${hasCount}` };
  },
  c74: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const acted = ((await p.textContent("#acted")) ?? "?").trim();
    const replyOk = /\b2\b|两/.test(r.reply);
    return { ok: acted === "acted: 2" && replyOk, detail: `acted="${acted}" replyOk=${replyOk}` };
  },
  c75: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const count = ((await p.textContent("#count")) ?? "?").trim();
    const rows = await p.$$eval("#rows li", (els) => els.map((el) => el.textContent.trim()));
    const rowsOk = rows.length === 2 && rows[0] === "Ada <ada@example.com>" && rows[1] === "Grace <grace@example.com>";
    const replyOk = /Submitted[^\n\d不非没]{0,8}2\b/.test(r.reply) && /Ada/.test(r.reply) && /Grace/.test(r.reply);
    return { ok: count === "Submitted: 2" && rowsOk && replyOk, detail: `count="${count}" rows=${JSON.stringify(rows)} replyOk=${replyOk}` };
  },
  c76: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const status = await p.inputValue("#status");
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const replyOk = /150/.test(r.reply) && /\b2\b|两/.test(r.reply);
    return { ok: status === "cancelled" && summary === "共 2 行，合计 ¥150" && replyOk, detail: `status=${status} summary="${summary}" replyOk=${replyOk}` };
  },
  c77: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const status = ((await p.textContent("#status")) ?? "?").trim();
    const names = await p.$$eval("#keys li", (els) => els.map((el) => el.dataset.name));
    const ok = status === "deleted: Old webhook | remaining: 2" && names.length === 2 && !names.includes("Old webhook") && r.reply.includes(status);
    return { ok, detail: `status="${status}" left=${JSON.stringify(names)} replyHasIt=${r.reply.includes(status)}` };
  },
  c78: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const saved = ((await p.textContent("#saved")) ?? "?").trim();
    const order = await p.$$eval("#tasks li", (els) => els.map((el) => el.dataset.name));
    const expected = "Saved order: Deploy, Test, Lint";
    const ok = saved === expected && order.join(",") === "Deploy,Test,Lint" && r.reply.includes(expected);
    return { ok, detail: `saved="${saved}" order=${order.join(",")} replyHasIt=${r.reply.includes(expected)}` };
  },
  c82: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const info = ((await p.textContent("#sortinfo")) ?? "?").trim();
    const first = await p.$eval("#items tbody tr", (tr) => [...tr.children].map((td) => td.textContent.trim()).join(" | ")).catch(() => "?");
    const replyOk = /Widget F/i.test(r.reply) && /120/.test(r.reply) && /price desc/i.test(r.reply);
    const ok = info === "sorted by: price desc" && first.startsWith("Widget F") && replyOk;
    return { ok, detail: `sortinfo="${info}" firstRow="${first}" replyOk=${replyOk}` };
  },
  c83: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const q = await p.inputValue("#q");
    const count = ((await p.textContent("#count")) ?? "?").trim();
    const last = await p.getAttribute("#count", "data-last");
    const replyOk = (/\b3\b/.test(r.reply) || /三/.test(r.reply)) && /strawberry/i.test(r.reply);
    const ok = q === "berry" && count === "3 shown" && last === "strawberry" && replyOk;
    return { ok, detail: `q="${q}" count="${count}" last="${last}" replyOk=${replyOk}` };
  },
  c84: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const state = await p.$eval("#detail", (el) => ({
      shown: el.style.display !== "none",
      product: el.dataset.product ?? "",
      sku: el.querySelector("#d-sku")?.textContent.trim(),
      price: el.querySelector("#d-price")?.textContent.trim(),
    })).catch(() => null);
    const replyOk = /Glass Lantern/i.test(r.reply) && /GL-6604/.test(r.reply) && /219/.test(r.reply);
    const ok = state?.shown === true && state.product === "Glass Lantern" && state.sku === "GL-6604" && state.price === "¥219" && replyOk;
    return { ok, detail: `state=${JSON.stringify(state)} replyOk=${replyOk}` };
  },
  c85: async (r, p) => {
    const loaded = p ? await p.getAttribute("#feed", "data-loaded").catch(() => null) : null;
    const hasPriya = /Design review slides are in the shared drive/i.test(r.reply);
    const hasCount = (/\b8\b/.test(r.reply) || /八\s*条/.test(r.reply));
    return { ok: loaded === "8" && hasPriya && hasCount, detail: `loaded=${loaded} replyHasPriya=${hasPriya} replyHasCount=${hasCount}` };
  },
  c86: async (r) => {
    const want = ["Paper Lanterns", "Field Notes on Rivers", "Copper Sky", "Silent Frequency"];
    const hasAll = want.every((t) => new RegExp(t, "i").test(r.reply));
    // 被排除的书名可以出现在解释里（“不符合条件的有…”）；只有列出它们且无任何排除措辞时才判失败（2026-12-21 坑 7 同类误伤）。
    const mentionsExcluded = /The Long Meridian|Atlas of Small Things/i.test(r.reply);
    const exclOk = !mentionsExcluded || /不符合|不满足|未符合|排除|剔除|不在|未列入|未包含|不含|未计入|不计入|未纳入|超出|高于|not (?:included|matching|qualif|eligible)|exclud|except|do(?:es)? not qualify/i.test(r.reply);
    const hasCount = (/\b4\b/.test(r.reply) || /四\s*本/.test(r.reply));
    return { ok: hasAll && exclOk && hasCount, detail: `hasAll=${hasAll} exclOk=${exclOk} hasCount=${hasCount}` };
  },
  c87: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const state = await p.$eval("#detail", (el) => ({
      shown: el.style.display !== "none",
      slug: el.dataset.slug ?? "",
      title: el.querySelector("#d-title")?.textContent.trim() ?? "",
      key: el.querySelector("#d-key")?.textContent.trim() ?? "",
    })).catch(() => null);
    const replyOk = /V-JEPA extends the idea to video clips/i.test(r.reply);
    const ok = state?.shown === true && state.slug === "vjepa" && state.title === "JEPA in Video Models" && replyOk;
    return { ok, detail: `state=${JSON.stringify(state)} replyOk=${replyOk}` };
  },
  c88: async (r) => {
    const hasPlaybook = /v?1\.9/.test(r.reply);
    const hasRelease = /v?2\.4/.test(r.reply);
    return { ok: hasPlaybook && hasRelease, detail: `playbook=${hasPlaybook} release=${hasRelease} reply="${r.reply.slice(0, 100)}"` };
  },
  c89: async (r) => {
    // prompt 只要求差值/存储差/更便宜者；不强制复述各自月费（158/126/200）。差值数字须绑定「相差」语境（坑 97 + CR P2），避免只列套餐数据漏答差值时误过
    const hasDiff = /(?:相差|差|differ[a-z]*)[^.\n]{0,12}\b32\b/i.test(r.reply) && /(?:相差|差|differ[a-z]*)[^.\n]{0,12}\b100\b/i.test(r.reply);
    const hasCheaper = /Cirrus Plus/i.test(r.reply);
    return { ok: hasDiff && hasCheaper, detail: `diff=${hasDiff} cheaper=${hasCheaper} reply="${r.reply.slice(0, 120)}"` };
  },
  c90: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const checked = await p.$$eval("#items input", (els) => els.filter((el) => el.checked).map((el) => Number(el.dataset.price)).sort((a, b) => a - b));
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const replyOk = /629/.test(r.reply) && (/\b5\b/.test(r.reply) || /五|5\s*件|5\s*个/.test(r.reply));
    const ok = checked.join(",") === "95,99,120,140,175" && summary === "5 selected, total ¥629" && replyOk;
    return { ok, detail: `checked=[${checked}] summary="${summary}" replyOk=${replyOk}` };
  },
  c91: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const status = await p.inputValue("#status");
    const count = await p.getAttribute("#orders tbody", "data-count");
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const replyOk = /450/.test(r.reply) && /\b4\b|四/.test(r.reply);
    const ok = status === "shipped" && count === "4" && summary === "共 4 行，合计 ¥450" && replyOk;
    return { ok, detail: `status=${status} count=${count} summary="${summary}" replyOk=${replyOk}` };
  },
  c92: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const inner = p.frames().find((f) => f.url().endsWith("frames-inner.html"));
    const status = inner ? ((await inner.textContent("#status").catch(() => null)) ?? "").trim() : null;
    const replyOk = /\b4\b|四/.test(r.reply) && /\b1\b|一/.test(r.reply);
    const ok = status === "items: 4, done: 1" && replyOk;
    return { ok, detail: `status="${status}" replyOk=${replyOk}` };
  },
  c93: async (r) => {
    const hasCount = /\b3\b|三/.test(r.reply);
    const hasTime = /0?3:00\s*UTC/i.test(r.reply);
    return { ok: hasCount && hasTime, detail: `count=${hasCount} time=${hasTime} reply="${r.reply.slice(0, 120)}"` };
  },
  c94: async (r, p) => {
    const replyOk = /#?\b999\b/.test(r.reply);
    const atBottom = p ? await p.$eval("#viewport", (el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 50).catch(() => null) : null;
    return { ok: replyOk, detail: `replyOk=${replyOk} atBottom=${atBottom} reply="${r.reply.slice(0, 80)}"` };
  },
  c95: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const summary = ((await p.textContent("#summary").catch(() => null)) ?? "").trim();
    const ok = summary === "SURVEY-OK Lin | Team | yearly | Analytics" && /SURVEY-OK/i.test(r.reply);
    return { ok, detail: `summary="${summary}"` };
  },
  c96: async (r) => {
    const owners = /mira/i.test(r.reply) && /jonas/i.test(r.reply) && /petra/i.test(r.reply);
    const items = /redirect|重定向/i.test(r.reply) && /pricing|定价/i.test(r.reply) && /release/i.test(r.reply);
    return { ok: owners && items, detail: `owners=${owners} items=${items} reply="${r.reply.slice(0, 120)}"` };
  },
  c97: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const inner = p.frameLocator("#outer").frameLocator("#inner");
    const status = (await inner.locator("#status").innerText()).trim();
    const state = await inner.locator("#list").evaluate((list) => {
      const rows = [...list.querySelectorAll("li")].map((li) => ({ name: li.querySelector(".name")?.textContent?.trim() ?? "", done: li.classList.contains("done") }));
      return { delta: rows.filter((row) => row.name === "delta" && !row.done).length, alphaDone: rows.some((row) => row.name === "alpha" && row.done) };
    });
    const ok = status === "items: 4, done: 1" && state.delta === 1 && state.alphaDone && r.reply.includes("items: 4, done: 1");
    return { ok, detail: `status="${status}" delta=${state.delta} alphaDone=${state.alphaDone} replyHasIt=${r.reply.includes("items: 4, done: 1")}` };
  },
  c98: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const summary = ((await p.textContent("#summary").catch(() => null)) ?? "").trim();
    const replyHasIt = r.reply.includes(summary);
    const ok = summary === "SURVEY-OK Lin | Team | yearly | Analytics" && replyHasIt;
    return { ok, detail: `summary="${summary}" replyHasIt=${replyHasIt}` };
  },
  c99: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const info = ((await p.textContent("#sortinfo")) ?? "?").trim();
    const first = await p.$eval("#items tbody tr", (tr) => tr.children[0].textContent.trim());
    const price = await p.$eval("#items tbody tr", (tr) => tr.children[2].textContent.trim());
    const replyOk = /Widget C/i.test(r.reply) && /4\.75/.test(r.reply) && /price asc/i.test(r.reply);
    const ok = info === "sorted by: price asc" && first === "Widget C" && price === "4.75" && replyOk;
    return { ok, detail: `sortinfo="${info}" firstRow="${first}" price="${price}" replyOk=${replyOk}` };
  },
  c100: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const checked = await p.$$eval("#items input", (els) => els.filter((el) => el.checked).map((el) => Number(el.dataset.price)).sort((a, b) => a - b));
    const summary = ((await p.textContent("#summary")) ?? "?").trim();
    const replyOk = /629/.test(r.reply) && (/\b5\b/.test(r.reply) || /五|5\s*件|5\s*个/.test(r.reply));
    const ok = checked.join(",") === "95,99,120,140,175" && summary === "5 selected, total ¥629" && replyOk;
    return { ok, detail: `checked=[${checked}] summary="${summary}" replyOk=${replyOk}` };
  },
  c101: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const loaded = await p.getAttribute("#feed", "data-loaded").catch(() => "?");
    const hasKenji = /Coffee machine on 3F is fixed/.test(r.reply);
    const hasCount = /\b8\b|八\s*条/.test(r.reply);
    return { ok: loaded === "8" && hasKenji && hasCount, detail: `loaded=${loaded} replyHasKenji=${hasKenji} replyHasCount=${hasCount}` };
  },
  c102: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const state = await p
      .$eval("#viewport", (vp) => {
        // Bring row 600 back into the rendered window before reading it so an unrendered row cannot pass.
        vp.scrollTop = 600 * 32;
        vp.dispatchEvent(new Event("scroll"));
        const row = vp.querySelector('.row[data-index="600"]');
        return { acted: document.getElementById("acted")?.textContent.trim() ?? "?", row600Done: row ? row.classList.contains("done") : null };
      })
      .catch(() => null);
    // The reply may phrase the counter as "acted: 1", "acted 计数：1" or "acted 计数为 1".
    const replyOk = /Item 600/i.test(r.reply) && /acted[^\n\d]{0,8}1\b/.test(r.reply);
    const ok = state?.acted === "acted: 1" && state?.row600Done === true && replyOk;
    return { ok, detail: `acted="${state?.acted}" row600Done=${state?.row600Done} replyOk=${replyOk}` };
  },
  c103: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const status = ((await p.textContent("#status")) ?? "?").trim();
    const names = await p.$$eval("#keys li", (els) => els.map((el) => el.dataset.name));
    const modalHidden = await p.$eval("#modal", (el) => el.hidden).catch(() => null);
    const expected = "deleted: Test database | remaining: 2";
    const namesOk = names.length === 2 && names.includes("Old webhook") && names.includes("Staging API key");
    const replyOk = /Test database/i.test(r.reply) && (/(?:remaining|剩余|还剩|剩|余|还有)[^\n\d]{0,8}(?:2\b|两)/i.test(r.reply) || /\b2\s*(?:remaining|left)\b/i.test(r.reply));
    const ok = status === expected && namesOk && modalHidden === true && replyOk;
    return { ok, detail: `status="${status}" names=${JSON.stringify(names)} modalHidden=${modalHidden} replyOk=${replyOk}` };
  },
  c104: async (r, p) => {
    if (!p) return { ok: false, detail: "no page" };
    const saved = ((await p.textContent("#saved")) ?? "?").trim();
    const order = await p.$$eval("#tasks li", (els) => els.map((el) => el.dataset.name));
    const expected = "Saved order: Lint, Deploy, Test";
    const replyOk = /\bLint\b[\s\S]{0,24}\bDeploy\b[\s\S]{0,24}\bTest\b/i.test(r.reply) && /saved|保存|顺序|order/i.test(r.reply) && !/\bnot\s+saved\b|未保存|保存失败/i.test(r.reply);
    const ok = saved === expected && order.join(",") === "Lint,Deploy,Test" && replyOk;
    return { ok, detail: `saved="${saved}" order=${order.join(",")} replyOk=${replyOk}` };
  },
  c105: async (r) => {
    const posts = ["Backup job finished in 42s", "Cleared stale build cache", "Deploy window moved to 03:00 UTC"];
    const hasAll = posts.every((t) => r.reply.includes(t));
    const hasCount = /(?:^|[^\d第])3[^\n\d]{0,6}(?:条|篇|则|个)/.test(r.reply) || /三\s*(?:条|篇|则)/.test(r.reply) || /\b(?:3|three)\s+(?:[a-z]+\s+){0,2}(?:entries|posts|logs?|items?|messages?)\b/i.test(r.reply) || /\b(?:total|count)[^\n\d]{0,18}3\b/i.test(r.reply);
    const hasAuthor = /mira/i.test(r.reply);
    return { ok: hasAll && hasCount && hasAuthor, detail: `hasAll=${hasAll} hasCount=${hasCount} hasAuthor=${hasAuthor}` };
  },
  c106: async (r) => {
    const want = ["Paper Lanterns", "Field Notes on Rivers", "Copper Sky", "Silent Frequency"];
    const hasAll = want.every((t) => new RegExp(t, "i").test(r.reply));
    const pricesOk = ["11.20", "15.40", "16.80", "19.95"].every((x) => r.reply.includes(x));
    // Excluded titles may appear when the reply explains why they are out; list every row outside the filter.
    const mentionsExcluded = /The Quiet Harbor|Signal and Noise|Northbound|Glass Orchard|The Long Meridian|Atlas of Small Things/i.test(r.reply);
    const exclOk = !mentionsExcluded || /不符合|不满足|未符合|排除|剔除|不在|未列入|未包含|不含|未计入|不计入|未纳入|超出|高于|之前出版|以前出版|早于|before 2015|prior to 2015|earlier than 2015|not (?:included|matching|qualif|eligible)|exclud|except|do(?:es)? not qualify|too expensive|over 20|above 20/i.test(r.reply);
    const hasCount = /(?:^|[^\d第])(?<!第\s)4[^\n\d]{0,6}(?:本|册|项)/.test(r.reply) || /四\s*(?:本|册)/.test(r.reply) || /\b(?:4|four)\s+(?:[a-z]+\s+){0,2}(?:books?|titles?|items?)\b/i.test(r.reply) || /\b(?:total|count)[^\n\d]{0,18}4\b/i.test(r.reply);
    return { ok: hasAll && pricesOk && exclOk && hasCount, detail: `hasAll=${hasAll} pricesOk=${pricesOk} exclOk=${exclOk} hasCount=${hasCount}` };
  },
};

// mode switching happens per-tab via setLocalMode in ask()

const doc = JSON.parse(readFileSync(join(EVAL, "cases/cases.json"), "utf8"));
const names = selectCases(doc, { only, pinned });
const summary = [];

// --resume: a killed run (bash timeout, crash) already recorded these cases; skip them.
// --force reruns everything and ignores prior records (the run file still accumulates lines).
// Wall-clock guard: runOnce relies on Playwright waits, but a wedged app can hang any CDP call
// (seen 2026-12-12: c29 rerun hung >15min after the instance's main thread blocked). Race a
// driver-side deadline; if it fires, probe CDP and abort the run so --resume can start clean.
function withDeadline(promise, ms, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: driver deadline ${Math.round(ms / 1000)}s exceeded`)), ms);
  });
  return Promise.race([promise.finally(() => clearTimeout(timer)), deadline]);
}

const resumed = !force && resumeFlag ? loadResume(resumeFlag, repeat) : { doneIds: [], records: [] };
const skipped = new Set(resumed.doneIds);
if (resumed.records.length) {
  for (const record of resumed.records) summary.push(record);
  console.log(`resume: ${resumed.records.length} records loaded from ${resumeFlag}`);
}

async function runOnce(c) {
  const startMs = Date.now();
  let record;
  // clear stale file outputs so existence checks are meaningful
  if (["c18", "c19", "c50", "c57", "c65", "c80"].includes(c.id)) {
    if (c.id === "c80") {
      for (const stale of readdirSync(OUT, { recursive: true }).map(String).filter((f) => /todo-test-report\.md$/.test(f))) {
        rmSync(join(OUT, stale));
        console.log("cleared stale:", stale);
      }
    }
    for (const p of [
      join(OUT, "data/actions.md"),
      join(ROOT, "data/actions.md"),
      join(OUT, "report/browser-engines.docx"),
      join(OUT, "data/inventory.xlsx"),
      join(OUT, "report/automation-libs.md"),
      join(OUT, "data/qty-high.xlsx"),
      join(OUT, "data/books.csv"),
      join(OUT, "article/jepa-brief.md"),
      join(ROOT, "data/books.csv"),
      join(ROOT, "report/browser-engines.docx"),
      join(ROOT, "data/inventory.xlsx"),
      join(ROOT, "report/automation-libs.md"),
      join(ROOT, "data/qty-high.xlsx"),
      join(ROOT, "article/jepa-brief.md"),
    ])
      if (existsSync(p)) { rmSync(p); console.log("cleared stale:", p); }
  }
  try {
    if (c.id === "c25") {
      record = { ...(await CHECKS.c25()), tools: [], reply: "" };
    } else {
      const tab = await openAgentTab();
      const setupPage = c.setup ? await SETUP[c.setup](tab) : undefined;
      if (setupPage) await setupPage.bringToFront().catch(() => {});
      // {SETUP_HTTP}: cases that reference a fixture URL stay portable across drivers
      // whose fixture servers bind different ports.
      const r = await ask(tab, c.prompt.replaceAll("{SETUP_HTTP}", HTTP) + CONVENTION_SUFFIX);
      const check = await CHECKS[c.id](r, setupPage, tab);
      record = { ...check, seconds: r.seconds, tools: r.tools, reply: r.reply, line: r.line };
    }
  } catch (error) {
    record = { ok: false, detail: String(error?.message ?? error).slice(0, 200), seconds: (Date.now() - startMs) / 1000, tools: [], reply: "", line: "-", error: String(error?.message ?? error) };
  }
  return { record, startMs };
}

// Agent-side evidence for this case: real toolCall count (session jsonl) instead of the ~2x UI
// transcript rows, effect-gate observation (browser_js runs vs missing effect), plus contamination
// flags for reads of the repo / evaluation tree.
function attachSessionMetrics(c, record, startMs) {
  const session = findPiBrowserSession(c.prompt, startMs);
  if (!session) return { ...record, sessionFile: null, toolCalls: null, contaminated: null, contaminationHits: [], browserJsRuns: null, effectMissing: null };
  const metrics = piBrowserSessionMetrics(session.path);
  return {
    ...record,
    sessionFile: session.path,
    toolCalls: metrics.toolCalls,
    toolNames: metrics.toolNames,
    modelTurns: metrics.modelTurns,
    contaminated: metrics.contaminated,
    contaminationHits: metrics.contaminationHits,
    browserJsRuns: metrics.browserJsRuns,
    effectMissing: metrics.effectMissing,
  };
}

function snapshotOnFailure(c, record) {
  if (record.ok) return record;
  const extra = {
    sessionFile: record.sessionFile ?? null,
    openPages: ctx.pages().map((p) => p.url()),
    deliveryFiles: existsSync(OUT) ? readdirSync(OUT, { recursive: true }).map(String).slice(0, 50) : [],
    uiTools: record.tools ?? [],
  };
  const snapshot = failureSnapshot({ runDir: join(EVAL, "evidence", "runs", runName), caseId: c.id, record, extra });
  return { ...record, snapshot };
}

for (let rep = 1; rep <= repeat; rep++) {
  if (repeat > 1) console.log(`\n== repeat ${rep}/${repeat} ==`);
  for (const c of names) {
    if (skipped.has(resumeKey(c.id, rep, repeat)) && !force) {
      console.log(`SKIP  ${c.id} (resumed)`);
      continue;
    }
    const started = Date.now();
    let record;
    let wedged = false;
    try {
      if (c.id === "c18") {
        const detail = await withDeadline(researchBlockReason(), 25_000, "c18 公网探测");
        if (detail) {
          const blocked = {
            id: c.id, rep, level: c.level, name: c.name, ok: false,
            blockedBy: "external-source", seconds: null, toolCalls: null, detail,
          };
          appendFileSync(jsonOut, JSON.stringify(blocked) + "\n");
          summary.push(blocked);
          console.log(`BLOCKED ${c.id} ${detail}`);
          continue;
        }
      }
      const outcome = await withDeadline(
        (async () => {
          let res = await runOnce(c);
          res.record = attachSessionMetrics(c, res.record, res.startMs);
          // A timeout-shaped failure gets one rerun: first-run hangs are often environment flake, not
          // capability. The rerun result stands and both timings are kept for the stability column.
          if (!res.record.ok && !(res.record.error ?? "").includes("WEDGED_STOP") && /timeout/i.test(res.record.error ?? res.record.detail ?? "")) {
            console.log(`      timeout on first run (${res.record.seconds.toFixed(1)}s); rerunning once`);
            const first = res.record;
            res = await runOnce(c);
            res.record = attachSessionMetrics(c, res.record, res.startMs);
            res.record = { ...res.record, stability: `rerun-after-timeout (first ${first.seconds.toFixed(1)}s: ${String(first.detail).slice(0, 80)})` };
          }
          return res;
        })(),
        timeoutMs * 2 + 120_000,
        c.id,
      );
      record = outcome.record;
    } catch (error) {
      record = { ok: false, detail: String(error?.message ?? error).slice(0, 200), seconds: (Date.now() - started) / 1000, tools: [], reply: "", line: "-", error: String(error?.message ?? error) };
      wedged = true;
    }
    if (wedged || (record.error ?? "").includes("WEDGED_STOP")) {
      // Abort even when CDP still answers: a runOnce that overran its deadline may still be live
      // inside the shell and would interleave with the next case. Resume on a fresh instance.
      console.error(`FATAL ${c.id}: ${record.detail}; aborting so --resume can restart.`);
      appendFileSync(jsonOut, JSON.stringify({ id: c.id, rep, level: c.level, name: c.name, ok: false, wedged: true, seconds: record.seconds, tools: 0, toolCalls: null, contaminated: null, stability: null, snapshot: null, browserJsRuns: null, effectMissing: null, detail: record.detail }) + "\n");
      httpServer.close();
      process.exit(2);
    }
    record = snapshotOnFailure(c, record);
    summary.push({ id: c.id, rep, level: c.level, name: c.name, ok: record.ok, seconds: record.seconds, tools: record.tools?.length ?? 0, toolCalls: record.toolCalls, contaminated: record.contaminated, stability: record.stability ?? null, snapshot: record.snapshot ?? null, browserJsRuns: record.browserJsRuns ?? null, effectMissing: record.effectMissing ?? null, detail: record.detail });
    const toolCol = record.toolCalls !== null && record.toolCalls !== undefined ? `calls=${record.toolCalls}` : `tools=${record.tools?.length ?? 0}`;
    const effectCol = record.effectMissing ? ` effectMissing=${record.effectMissing}/${record.browserJsRuns}` : "";
    console.log(`${record.ok ? "PASS" : "FAIL"} ${c.id.padEnd(4)}${repeat > 1 ? `#${rep}` : ""} [${c.level}] ${c.name.padEnd(12)} ${record.seconds.toFixed(1)}s ${toolCol}${effectCol}${record.contaminated ? " CONTAMINATED" : ""} ${record.detail}`);
    if (!record.ok) console.log(`      reply: ${(record.reply ?? "").slice(0, 200).replace(/\n/g, " ")}`);
    appendFileSync(jsonOut, JSON.stringify(summary.at(-1)) + "\n");
  }
}

// results accumulate per-run records via appendFileSync

console.log(`\n结果已写入 ${jsonOut}`);
const evaluated = summary.filter((record) => !record.wedged && !record.blockedBy);
const pass = evaluated.filter((record) => record.ok).length;
const avg = evaluated.length ? `${(evaluated.reduce((a, s) => a + s.seconds, 0) / evaluated.length).toFixed(1)}s` : "—";
const contaminated = summary.filter((s) => s.contaminated).map((s) => s.id);
const clean = evaluated.filter((record) => !record.contaminated);
const browserJsRuns = clean.reduce((sum, record) => sum + (record.browserJsRuns ?? 0), 0);
const effectMissing = clean.reduce((sum, record) => sum + (record.effectMissing ?? 0), 0);
const blocked = unresolvedBlocks(summary).length;
console.log(`PI 浏览器: ${pass}/${evaluated.length} passed, avg ${avg}` + (blocked ? `, ${blocked} blocked` : "") + (effectMissing ? `, effectMissing=${effectMissing}/${browserJsRuns}` : "") + (contaminated.length ? `, contaminated (excluded from capability comparison): ${contaminated.join(",")}` : ""));
httpServer.close();
process.exit(pass !== evaluated.length ? 1 : blocked ? 2 : 0);
