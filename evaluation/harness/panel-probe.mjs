// Tabbit 侧边 AI 面板（webview target）采样探针：矩阵 C-composer-* 侧边面板格的采样通道。
// 面板是独立 `type: webview` CDP target，不在 playwright contexts().pages() 里，需本探针直连。
// 零依赖（Node 24 内置 fetch / WebSocket），无本地工具引用，随库分发。
//
// 共享实例礼仪：只采样不登录；点击/悬停只用于摆面板自身状态（如模式页签），改过的门控状态用完复原；
// 不触碰用户自己开的标签页。
//
// 用法（命令在前，选项在后）:
//   node panel-probe.mjs --list                      # 枚举候选 target
//   node panel-probe.mjs '<async js 表达式>'         # Runtime.evaluate；按语句执行，取值需显式 return
//   node panel-probe.mjs --mouse X Y                 # 真指针移动（hover 门控采样）
//   node panel-probe.mjs --click X Y                 # mousePressed/Released（mouseMoved 不触发点击）
//   node panel-probe.mjs --screenshot FILE.png
// 选项: --port 9333  --match "/panel"（url 子串，默认面板）  --id <targetId>（跳过 match 直接钉住）
import { writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const arg = (n, fallback) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
// 命令固定是首个参数（选项随后）；未知旗标开头说明命令缺失或顺序错了，直接报用法而不是送进 eval
const COMMANDS = new Set(["--list", "--mouse", "--click", "--screenshot"]);
const cmd = argv[0];
if (!cmd || (cmd.startsWith("--") && !COMMANDS.has(cmd))) {
  console.error("用法见文件头注释：命令在前（表达式 / --list / --mouse / --click / --screenshot），选项在后");
  process.exit(1);
}
const PORT = Number(arg("port", 9333));
const MATCH = arg("match", "/panel");
const PIN_ID = arg("id");

// ---- 发现：/json/list 含 webview target（browser 级 ws 之外唯一列出它们的入口） ----
let targets;
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  targets = await res.json();
} catch (err) {
  throw new Error(`Tabbit 未在 ${PORT} 开调试端口（${err.message}）`);
}
const candidates = PIN_ID ? targets.filter((t) => t.id === PIN_ID) : targets.filter((t) => (t.url || "").includes(MATCH));
if (cmd === "--list") {
  console.log(JSON.stringify(targets.map(({ id, type, url, title }) => ({ id, type, url, title })), null, 1));
  process.exit(0);
}
if (candidates.length === 0) throw new Error(PIN_ID ? `没有 id 为 ${PIN_ID} 的 target；全部目标见 --list` : `没有 url 含 "${MATCH}" 的 target；全部目标见 --list`);
if (candidates.length > 1 && !PIN_ID) {
  throw new Error(`匹配到 ${candidates.length} 个 target，用 --id 钉住一个：\n` +
    candidates.map((t) => `  ${t.id}  ${t.type}  ${t.url}`).join("\n"));
}
const target = PIN_ID ? candidates.find((t) => t.id === PIN_ID) : candidates[0];
if (!target?.webSocketDebuggerUrl) throw new Error(`target ${PIN_ID ?? candidates[0].id} 无 webSocketDebuggerUrl（可能刚被关闭），重跑 --list`);

// ---- 连接与 CDP 收发 ----
const ws = new WebSocket(target.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(String(ev.data));
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(`CDP ${msg.error.message}`)) : resolve(msg.result);
  }
});
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("CDP WebSocket 连接超时")), 5000);
  ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
  ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP WebSocket 连接失败")); }, { once: true });
});
const send = (method, params = {}) => {
  const id = ++nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`CDP 命令超时: ${method}`)); } }, 15000).unref?.();
  });
};

try {
  if (cmd === "--mouse" || cmd === "--click") {
    const x = Number(argv[argv.indexOf(cmd) + 1]);
    const y = Number(argv[argv.indexOf(cmd) + 2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`${cmd} 需要 X Y 两个数字坐标`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    if (cmd === "--click") {
      // mouseMoved 只 hover 不点击；左键三段才产生 click（与 B-013 §5.1 真指针采样一致）
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    }
    console.log(cmd.slice(2) + "d", x, y);
  } else if (cmd === "--screenshot") {
    const file = argv[argv.indexOf("--screenshot") + 1] || "/tmp/panel.png";
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log("saved", file);
  } else {
    // 页面上下文里没有 node 侧的 send；表达式整体包成 async IIFE，支持顶 awaits 与多行
    const out = await send("Runtime.evaluate", {
      expression: `(async () => { ${cmd} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (out.exceptionDetails) {
      console.error("EVAL ERR", out.exceptionDetails.exception?.description ?? JSON.stringify(out.exceptionDetails));
      process.exitCode = 1;
    } else if (out.result.type !== undefined && out.result.value === undefined && out.result.type !== "undefined") {
      console.error("返回值不可按值序列化（函数/循环引用/DOM 节点），改成 return 可序列化数据");
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(out.result.value, null, 1));
    }
  }
} finally {
  ws.close();
}
