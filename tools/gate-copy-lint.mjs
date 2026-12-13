#!/usr/bin/env node
// Gate 文案漂移巡检（低成本层）：提取 UI gate 断言里的中文文案字面量，核对它们在渲染源码中仍然存在。
// 背景：gate 断言的文案会随产品改名而漂移（replay-check 的「用当前模型重新生成」→「重新回答」，4ba2271
// 改名后 gate 红了两天没人发现）。本脚本抓得住改名类漂移；短文案的子串巧合命中与运行时腐坏拦不住，
// 靠实跑兜底（每日机制另跑 shell-ui 与 replay-check 全量）。
// 用法: node tools/gate-copy-lint.mjs   # 有缺失时 exit 1 并列出清单
// 误报豁免：在断言行尾加注释 `// gate-lint:ok`（如断言的是别的 gate 写死、或由多段拼接的文案）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// 巡检的 gate 清单：新 UI gate 落地时加进来（与 doc 14「gate 全集清单」规则同步维护）。
const gateFiles = [
  "packages/agent-core/verify/replay-check.mjs",
  "apps/desktop/verify/shell-ui.cjs",
  "apps/desktop/verify/composer-images.cjs",
  "apps/desktop/verify/chrome-import.cjs",
];
// 断言里带中文的字面量：getByRole/menu/locator 的 name、hasText、aria-label/title 属性选择器、textContent 相等断言
const literalPatterns = [
  /(?:name|hasText):\s*"([^"]*[\p{Script=Han}][^"]*)"/gu,
  /\[aria-label=["']([^"']*[\p{Script=Han}][^"']*)["']\]/gu,
  /\[title=["']([^"']*[\p{Script=Han}][^"']*)["']\]/gu,
];

// 拼接文案（源码是 `分叉会话 ${title}` 模板）按 CJK 分段宽松核对：每段 ≥2 字的中文串都存在即算命中。
const cjkRuns = (text) => [...text.matchAll(/[\p{Script=Han}]{2,}/gu)].map((m) => m[0]);

const collectSources = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collectSources(p, out);
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(p);
  }
  return out;
};
const sources = collectSources(join(root, "apps/desktop/src"));
const corpus = sources.map((p) => [p, readFileSync(p, "utf8")]);

const missing = [];
for (const rel of gateFiles) {
  const lines = readFileSync(join(root, rel), "utf8").split("\n");
  lines.forEach((line, i) => {
    // 只看断言行；gate 自写 fixture 数据（如 save({ name: ... })）不是对产品文案的断言。
    // shell-ui 的原生壳断言走 querySelector/until/click，也在巡检范围。
    if (!/locator\(|getByRole\(|querySelector\(|until\(|\.click\(/.test(line) || line.includes("gate-lint:ok")) return;
    const found = new Set();
    for (const pattern of literalPatterns) {
      for (const match of line.matchAll(pattern)) found.add(match[1].trim());
    }
    for (const text of found) {
      const exact = corpus.some(([, src]) => src.includes(text));
      if (exact) continue;
      const runs = cjkRuns(text);
      if (runs.length > 0 && runs.every((run) => corpus.some(([, src]) => src.includes(run)))) continue;
      missing.push({ gate: `${rel}:${i + 1}`, text });
    }
  });
}

if (missing.length === 0) {
  console.log(`gate-copy-lint: ${gateFiles.length} 个 gate 的全部中文断言文案在渲染源码中均存在`);
} else {
  console.error(`gate-copy-lint: ${missing.length} 条断言文案在 apps/desktop/src 中找不到（改名漂移或动态拼接，需人工确认；确属拼接的行尾加 // gate-lint:ok）：`);
  for (const { gate, text } of missing) console.error(`  ${gate}  "${text}"`);
  process.exit(1);
}
