// B-line CLI 用例的本地 setup 页面服务器：只监听 127.0.0.1，服务 apps/desktop/verify/pages。
// 无后缀路径（如 /popup-target）映射到同名 .html；固定端口 18866，cli-cases.json 的 prompt 已内嵌该地址。
// 用法: node evaluation/harness/cli-setup-server.mjs [port]
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const PAGES_DIR = join(ROOT, "apps/desktop/verify/pages");
const port = Number(process.argv[2] ?? 18866);

const server = createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
  if (/\.\./.test(name)) return res.writeHead(403).end();
  const resolved = !name.includes(".") && existsSync(join(PAGES_DIR, `${name}.html`)) ? `${name}.html` : name;
  const file = join(PAGES_DIR, resolved);
  if (!existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  const type = /\.html$/.test(resolved)
    ? "text/html; charset=utf-8"
    : /\.css$/.test(resolved)
      ? "text/css"
      : /\.js$/.test(resolved)
        ? "text/javascript"
        : "application/octet-stream";
  res.writeHead(200, { "content-type": type }).end(readFileSync(file));
});
server.listen(port, "127.0.0.1", () => console.log(`cli setup server listening on http://127.0.0.1:${port}`));
