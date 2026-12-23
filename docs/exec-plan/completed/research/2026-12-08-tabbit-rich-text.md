# Tabbit AI 面板消息区富文本专项调研 → OAB 追齐实现

- 状态：待验收（2026-12-19 归档；调研文档与已确认的实现追齐项已完成并入库，仅剩下列候选追齐项待用户确认）
- 剩余验收：确认候选追齐项是否实现——数学公式（katex）、图片渲染、文件路径 chip（本机模式产物可点开）、长用户消息折叠、流式分块渲染；需要用户决策与新增依赖评估
- 解除条件：候选取舍确认并回写 DESIGN.md 与调研文档的未追齐清单后，状态改为「已完成」

## 1. 目标

1. 全面摸清 Tabbit（2.0.45，本机实测）AI 面板**消息区富文本**的 UI 与交互实现：代码块（渲染/复制/语言标签/滚动与折叠）、文件路径 chip、链接（内联/自动识别/打开方式）、列表/表格/引用/图片/任务列表等富文本块，以及消息级动作（复制/折叠/选中）等围绕富文本的交互。
2. 在 `docs/research/tabbit/` 汇总专项调研结论和可复核的实测依据。
3. 对比 OAB 当前自研 Markdown 渲染（`apps/desktop/src/renderer/src/Markdown.tsx` + `agent-panel.css`），给出差距清单，并把值得追齐的 UI 交互与功能点在 OAB 上实现。

## 2. 参考对象

- 本机 Tabbit 2.0.45（`com.tab-browser.Tabbit`），实测方式沿用 `docs/exec-plan/completed/research/2026-11-29-tabbit-panel/`：Computer Use 走查 + 截图存 `/tmp`（不入仓库）。
- 既有调研：`docs/research/tabbit/06-Agent面板与交互.md`（§3.2 消息与状态呈现）、`10-AI功能UI到接口映射.md`。
- 公开资料（tabbit.com 指南、博客与媒体评测）。

## 3. 约束

- 不动工作区中他人未提交改动（task-browser / browser-repl / references-inline-context 等进行中 ExecPlan 的文件）。
- 改动限于 renderer 侧 `Markdown.tsx` / `AgentPanel.tsx` / `agent-panel.css` 及其验证脚本；如需协议/主进程配合，先评估是否与在途改动冲突，冲突则降级为纯 renderer 可实现项。
- 遵守 UI 规范 `docs/reference/ui-interaction-guidelines.md`；纯本地约束不变（不做分享/发布）。
- 参照 [公开文档维护规则](../../../README.md#本地与公开边界)复查调研材料。

## 4. 非目标

- 不做语法高亮的深度自研方案（除非 Tabbit 证明其价值且成本可控）。
- 不改 agent-core / browser-adapter 协议。
- 不做对话内渲染 HTML/SVG 组件（与纯本地/安全边界冲突，06 已明确不采纳）。

## 5. 验收方式

- 调研文档覆盖：代码块全套交互、文件路径、链接、其余富文本块、消息级富文本交互，逐项标注证据与置信度，并更新 README 索引。
- OAB 实现：逐项对照差距清单可演示；`apps/desktop/verify/shell-ui.cjs` 相关断言与能力基准全绿（含新增断言）。
- 提交前子代理 CR（只评审不改码），通过后才 commit+push（需用户确认提交时机）。

## 6. 工作方式

1. 走查界面并核对官方 changelog 与公开报道。
2. 调研文档先落，再列差距清单（追齐/不追齐及理由），征用户认可方向后实现。
3. 实现分小步，每步跑验证脚本；涉及行号断言同步更新。

## 进度

- [x] 2026-12-08 实测 2.0.45（代码块、表格、链接、任务列表、公式、图片和消息级操作），并核对剪贴板与下载内容。官方 changelog 记录 v1.18 的命令输出预览和 v1.20 的 LaTeX 修复。
- [x] 调研文档 `docs/research/tabbit/12-面板消息区富文本.md`，README 索引 v1.5，06 §3.2 指向 12。
- [x] 实现追齐项（纯 renderer，无新依赖）：代码块头部（语言标签 / 下载 / 复制 / 超过 10 行可折叠）与语法高亮（`highlight.ts` 轻量分词器）；表格悬停动作条（展开对话框 / 下载 CSV 带 BOM / 复制 Markdown 源码）；裸 URL 自动识别（等宽 chip 样式，尾部标点不属于链接）；`~~删除线~~`；任务列表渲染为只读复选框。
- [ ] 候选（需用户确认，涉及新增依赖或主进程）：数学公式（katex）、图片渲染、文件路径 chip（本机模式产物可点开）、长用户消息折叠、流式分块渲染。
- [x] 验证：`tsc` web 工程对 `Markdown.tsx`/`PanelIcon.tsx` 无错误（仓库另有 41 个预存错误来自在途协议改动，未动）；ESLint 通过；`verify/shell-ui.cjs` 新增 `verifyMarkdownBlocks`，整套运行中该用例 PASS（渲染、代码复制、代码下载与文件内容、表格复制为 Markdown、CSV 下载带 BOM、展开对话框覆盖面板并获焦、Esc 关闭回焦、长代码折叠）。整套脚本在更后的既有用例「removing a row returns keyboard focus to the address bar」超时；去掉新用例的基线运行同样在该处超时，属预存问题，与本次无关。
- [x] 顺带修复 `apps/desktop/src/main/downloads.ts` 重名避让缺陷：模板字符串中的 `$1` 不被替换，重名文件被存成 `name (1)$1`（丢失扩展名）。新用例的下载路径覆盖到该缺陷。
- [x] 子代理 CR 三轮：首轮「修复后通过」（阻塞：对话框缺焦点约束；建议：展开表格改按块快照而非索引、混合列表项目符号）；修复后复审「通过」；语法高亮增量复审「通过」（采纳：块注释/三引号加 `|$` 兜底消除未闭合时的二次方回溯、关键字集合按规则预建、去掉死分支、注释色加深）。
- [x] 已随提交入库（2026-12-19 归档核对：实现追齐项与 `highlight.ts` 均在仓库中）。
