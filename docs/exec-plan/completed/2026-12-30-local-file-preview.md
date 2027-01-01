# 本地文件路径链接与图片预览（对齐 Tabbit 2.2.29）

- 状态：待验收（2026-12-31 归档；实现、自动化回归、两轮 CR 与 macOS 真机验收已完成，随 v0.14.0 提交，仅剩下列验收）
- 剩余验收：Windows 端真机手动走查——盘符与反斜杠路径的链接化、UNC 拒绝、面板内预览与缩放；`tools/local-file-preview.test.mjs` 与 `pnpm verify:local-file-preview` 已于 2027-01-01 在 Windows 11 跑绿，尚差手动走查确认
- 解除条件：Windows 端验收通过并回写到本文件与 ARCHITECTURE.md 验证记录后，状态改为「已完成」
- 创建：2026-12-30
- 对应里程碑：MVP 迭代（本地模式交付物呈现）

## 1. 目标（Goal）

助手回复里的本地文件路径（markdown 链接形式）渲染成可点击的文件链接；点击后在本地模式面板里预览图片，不改动正文、不自动内联。

## 2. 范围（Scope）

- 做：
  - 解析器支持尖括号链接目标与本地绝对路径（POSIX / Windows 盘符 / `file://`），剥掉 `:行[:列]`，拒绝 `..`、NUL、控制字符与 UNC。
  - 助手消息（本地模式回合）里的本地路径渲染成文件链接（标签为原文，`title` 为路径）。
  - 点击弹面板内模态预览：图片直接渲染 + 放大 / 缩小 / 恢复原比例 + 在文件夹中显示 + 关闭；主进程校验后按需读取。
  - 单元测试（解析器 + 主进程读取）与真机 Electron 验收脚本。
- 不做：
  - 正文里自动内联缩略图、悬停预览。
  - 产物卡片缩略图（Tabbit 也只给云端引用）。
  - 非图片文件的预览（docx / pdf / 文本）。
  - 渲染层直接读 `file://`；导出与回放不嵌本地图片。

## 3. 背景（Context）

- 现状：`markdown-parse.ts` 的链接目标不允许空格、不支持尖括号，`Markdown.tsx` 只把 http(s)/mailto 渲染成链接，于是 `[x.jpg](</Users/…/x.jpg>)` 整段留作原文；`file` 事件只由 `create_docx` / `create_xlsx` / 内置 `write` 发出，图片落盘没有卡片。
- 参考：[Tabbit 12 §5](../../research/tabbit/12-面板消息区富文本.md)（2.2.29.0 实测：路径链接化 + 点击模态预览，侧栏不嵌查看器）。
- 现有边界：`AGENT_REVEAL` 用 `allowedRevealPath` 把可操作路径限制在交付目录与项目目录内（`apps/desktop/src/main/index.ts`）。

## 4. 约束（Constraints）

- 读取只走主进程，复用 `allowedRevealPath` 的根集合（交付目录 + 项目目录）；只读图片、按内容嗅探类型、体积上限 16 MiB，并按文件头声明的尺寸拒绝解码后超过 3200 万像素或单边 16384 像素的图。
- 渲染层不出现 `file://`；预览内容不进模型上下文、不进回放导出。
- macOS 与 Windows 同时兼容（盘符路径、反斜杠分隔、UNC 拒绝）；两端都要验收。
- 面板窄宽（280 / 360 / 560）不横向溢出。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
| --- | --- | --- |
| A | 解析器 + 渲染：尖括号目标、本地路径 token、文件链接 | `markdown-parse.ts`、`Markdown.tsx`、`replay-export.ts`、单测 |
| B | 主进程读取：`previewLocalImage` + IPC + preload | `main/local-file-preview.ts`、`shared/ipc.ts`、`preload/index.ts`、单测 |
| C | 面板模态预览与接线 | `LocalFilePreview.tsx`、`agent-panel.css`、`AgentPanel.tsx` |
| D | 真机验收与文档回写 | `verify/local-file-preview.cjs`、ui-interaction-guidelines / ui-parity-matrix / DESIGN / ARCHITECTURE |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
| --- | --- | --- |
| A | `pnpm test`（新增 `tools/markdown-local-file.test.mjs`） | 尖括号目标、本地路径、`:行` 剥除、`..`/UNC/NUL 拒绝、http 链接不受影响 |
| B | `pnpm test`（新增 `tools/local-file-preview.test.mjs`） | 根外拒绝、非图片拒绝、缺文件、超限、PNG/JPEG/GIF/WebP/BMP/SVG 嗅探 |
| C | `pnpm typecheck` + `pnpm lint` | 无错误 |
| D | `pnpm build && pnpm --filter @pibrowser/desktop verify:local-file-preview` | 链接渲染、点击预览、图片 naturalWidth > 0、键盘与焦点、窄栏无溢出、失败文案 |

## 7. 风险（Risks）

- 另一条 Agent 正在改 `AgentPanel.tsx` / `main/index.ts` / `ipc.ts` / `agent-panel.css` / `replay-export.ts`，本轮只做叠加式改动，改前重新读取。
- Windows 端本地无环境，标待验收。
- data URL 走 IPC，16 MiB 上限下约 21 MiB 字符串；超限给明确文案。
- 字节小不等于位图小：16 MiB 的 PNG 仍可解码出上亿像素。读取后按文件头声明的尺寸拒绝超过 3200 万像素或单边 16384 像素的图（`too-many-pixels`）；量不出尺寸的（SVG、段结构读不出的 JPEG）不按尺寸拒绝。

## 8. 进展（Progress）

- 已完成：Tabbit 2.2.29.0 实测与调研回写（`12-面板消息区富文本.md` §5 / §10、Tabbit 调研索引）。
- 已完成：阶段 A（解析器 + 文件链接 + 单测）、阶段 B（主进程读取 + IPC + 单测）、阶段 C（面板模态预览、样式与接线）。
- 已完成：阶段 D 的真机验收脚本与文档回写（`apps/desktop/verify/local-file-preview.cjs`；ARCHITECTURE「Deliverables」、DESIGN §7.5、交互规范 §4.2 与 §8、对齐矩阵 §6 A27 与 §11、PRD §10 第 96 项）。
- 验证结果：
  - `pnpm test`（Node 24.14.0）：767 项，764 通过、0 失败、3 跳过；新增 `tools/markdown-local-file.test.mjs`、`tools/local-file-preview.test.mjs`（含 PNG/GIF/JPEG/WebP/BMP 的像素上限用例）与 `tools/replay-export.test.mjs` 的「本地文件链接只导出标签」1 项全绿。
  - `pnpm typecheck`、`pnpm lint`：无错误。
  - `pnpm build && pnpm --filter @pibrowser/desktop verify:local-file-preview`：PASS（链接渲染、点击预览、缩放档位、键盘与焦点归还、reveal 成功与失败、六种无预览原因、打开满 30 秒后图片与缩放行仍在、表格弹层之上叠加预览时 Esc 只关最上层、预览随会话切换关闭且焦点落到输入器、对话模式回合不链接化且路径不进 DOM、预览不进模型请求、280 / 360 / 560px 无溢出、浅色主题）。
- 发版前独立 CR（只评审不改码）发现并已修：
  - 阻塞项：读取定时器在读取成功后没有清除，预览打开满 30 秒会把已成功的图片覆盖成「读取文件失败。」。已改为应答即清除定时器（迟到的结果仍可覆盖超时提示），并在验收脚本里补了「打开满 30 秒后图片与缩放行仍在」的断言。
  - 无固有尺寸的图片（未声明宽高的 SVG）被算成 1px 宽：改为按对话框宽度铺满，缩放档位仍生效。
  - 预览叠在展开表格弹层之上只靠挂载顺序：给预览显式更高的 `z-index`。
  - 滚动条出现或消失会改写适配框、缩放档位可能抖动：给滚动区加 `scrollbar-gutter: stable`。
  - 只有字节上限、没有像素上限：新增按文件头尺寸的像素上限与 `too-many-pixels` 原因（单测 + 真机用例）。
  - `previewFile` 的入参被 `String()` 放宽：改为原样交给主进程判类型。
  - 同一轮 CR 在本计划范围外还修了 `openInternalPage` 的在飞去重（`reuse: false` 不再覆盖或删除复用方的条目）、目标模式药丸的禁用原因，以及 `ProjectPicker` 注释与实现不一致。
- 第二轮复审（改名与修复一起看）发现并已修：
  - 调研文档新增行里出现真实个人路径与机构名：换成中性占位路径。
  - PRD 版本头声称修订了并未改写的历史条目：改成「名称以第 97 项为准、原文保留」。
  - 评测器定位器改名与产品改动同批：拆成独立提交（`evaluation/harness/run-pibrowser.mjs`，只同步定位器，prompt / setup / 判定未变）。
  - 模式药丸的悬停提示被删成模式名（丢了「下一条任务才生效」的提示）：恢复原提示并只改名。
  - 像素上限常量与文案不一致（33,554,432 对 3200 万）：常量改为 `32_000_000`。
  - 源码地图的侧栏段落仍描述已移除的侧栏项目列表：按 PRD 第 92 / 94 项改写。
- 2026-12-31 用户要求（PRD §10 第 99 项）：模式药丸与目标模式药丸的悬停提示改为短文案，上文「恢复模式药丸的『下一条任务才生效』提示」与「目标模式药丸的禁用原因」两条按用户要求不再恢复，以本条与 PRD 第 99 项为准。
- 未验证：Windows 端（盘符路径、反斜杠分隔与 UNC 拒绝由单测覆盖；`tools/local-file-preview.test.mjs` 的两个符号链接用例在 Windows 无开发者模式时跳过；验收脚本里「放大一档 = 150%」只在滚动条不改变可视宽度时断言，经典滚动条下只断言变大）。
- 失败原因的真机覆盖：目录外、不是图片、文件不存在、不是文件、超过上限、像素过多 6 种；`invalid` 由单测覆盖，`denied` 与 `unreadable` 未覆盖。
- 已知取舍：`:行[:列]` 后缀一律剥掉（对齐 Tabbit，`file://` 目标同样剥），名字以 `:数字` 结尾的文件会被解析成去掉后缀的路径；UNC 只判字符串开头，跨卷路径由 `allowedRevealPath` 拦下（与 `AGENT_REVEAL` 同形状）；`stat()` 预检与 `open()` 之间仍可被换成 FIFO 而阻塞 handler（与 `AGENT_REVEAL` 同风险等级）；读取超过 30 秒先显示「读取文件失败。」，迟到的结果会覆盖它，而已应答的读取会取消定时器、不会再被覆盖。
- 当前状态：发版前两轮独立 CR（首轮 + 复审）找到的阻塞项与重要项全部已修并复验（见上）；随 v0.14.0 提交；Windows 端待验收。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
| --- | --- | --- | --- |
| 2026-12-30 | 预览只在点击后读取，且复用 `allowedRevealPath` 的根集合 | 与现有 reveal 边界一致，最小权限 | Tabbit 式全盘白名单（更宽，放弃） |
| 2026-12-30 | 只预览图片，按内容嗅探而非扩展名 | 避免把任意本地文件读进渲染层 | 按扩展名放行（放弃） |
| 2026-12-30 | 链接只在助手消息且回合为本地模式时启用 | 对齐 Tabbit（仅本地任务消息） | 所有消息启用（放弃） |

## 10. 意外与发现（Surprises & Discoveries）

- Tabbit 的本地 Agent 并不总是写链接：只写裸路径时按普通文本显示，所以「路径链接化」依赖模型遵守提示词约定；PI 侧同样只在模型写了 markdown 链接时生效。
- Tabbit 侧栏（panel surface）不嵌查看器，只给「当前文件不支持预览，请 在新标签页打开查看」（代码结论，未点验）。
- `tools/ui-text-gate.mjs` 把「模板字符串里嵌 `t()`」判为未翻译（模板本身不是 `t()` 的参数）；可访问名称这类拼接要把 `t()` 的结果先提到模块常量，再在属性里拼接。
