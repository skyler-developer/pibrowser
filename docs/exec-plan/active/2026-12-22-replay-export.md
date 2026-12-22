# ExecPlan：任务回放导出（自包含 HTML）

- 状态：进行中
- 创建：2026-12-22
- 对应里程碑：M1 MVP（PRD §5.3 P1「任务回放与导出（含操作日志、截图、生成代码、模型调用记录）」）

## 1. 目标（Goal）

用户能把一条会话的完整回放导出成一个自包含的 HTML 文件（双击可打开、可归档或发给他人）：
每一轮的提问（含引用与粘贴的图片）、执行步骤（命令内容 / 浏览器脚本、返回、退出码、耗时与状态）、
浏览器回执行、生成的文件、思考过程、模型回答（按面板同一套 Markdown 渲染），页脚写模式 / 模型 / 结果 / 耗时 / token 用量 / 项目。
对齐 Tabbit 会话页「保存分享」的本地形态（纯本地交付，不做发布服务，ADR 边界不变）。

## 2. 范围（Scope）

- 做：
  - 渲染端纯函数 `renderReplayHtml(conversation)`：复用 `replayEntries`（与面板回放同一套条目模型）与从 `Markdown.tsx` 抽出的纯解析器 `markdown-parse.ts`，产出 `{ name, html }`；文字全部转义，链接只放行 http(s) 与 mailto，图片以 data URL 内联，样式内联、无外部资源、无脚本（CSP `default-src 'none'`）；
  - 历史行「…」菜单新增「导出回放」（置顶 / 重命名 / 分叉之后、分隔线与删除之前）；点击后读取会话、生成 HTML、经新 IPC `shell.saveReplay` 由主进程弹出系统保存对话框（默认落在交付目录），写入后在 Finder 中显示；保存、取消或失败后焦点都回到该行的「…」按钮；
  - 主进程校验：文件名去路径分隔符与控制字符、限 200 字符、强制 `.html`；HTML 限 64 MB；写入与显示都只用主进程自己算出的路径；
  - 单测 `tools/replay-export.test.mjs`（Markdown 块、HTML 结构、转义、链接协议、图片内联、步骤顺序、页脚用量、文件名规范化、过大 / 非文本拒绝）；`verify/shell-ui.cjs` 的行菜单断言随菜单项更新；
  - 文档：PRD §5.3 / §10 第 78 项、源码地图、DESIGN（行菜单与导出文档）、交互规范。
- 不做：
  - 不做发布 / 分享链接、不上传；不导出 Agent 截图（截图从未落盘，`browser-receipt` 只导出状态）；不导出会话文件本身（pi JSONL）；
  - 不在会话页 / 面板页头加入口（页头只保留三动作，PRD §10 第 50 项）；
  - 不做导出进度 / 批量导出 / 格式选择（PDF、Markdown）。

## 3. 背景（Context）

- Tabbit：会话页有编辑标题 / 新对话 / 保存分享（[Tabbit 调研 06](../../research/tabbit/06-Agent面板与交互.md) §6.1）；其分享出口是云端链接，本项目不采纳，只取「本地保存一份可读回放」。
- PIB：`window.piBrowser.history.get(id)` 返回 `ConversationDetail`（每轮 `TaskDetail` 带事件与图片 data URL），渲染端 `replayEntries` 把它折成与面板一致的条目；目前没有任何导出。
- 既有通道：交付物目录 `settings.workspaceDir`；`dialog.showSaveDialog` 已用于 Save Link As / Save Page As；`shell.showItemInFolder` 用于「在 Finder 中显示」。

## 4. 约束（Constraints）

- 渲染进程到主进程的 IPC 是信任边界：文件名与内容在主进程校验，写入路径只由保存对话框决定。
- 导出文档不执行脚本；所有来自用户 / 模型的文字经 HTML 转义；`javascript:` 等非 http(s) 链接不成为 `href`。
- 用户可见文案走 `t(zh, en)`；渲染层源码不得出现裸中文（`tools/ui-text-gate.mjs`）。
- 工作区有并行会话的未提交改动（定时任务、截图对话），本任务只改自己的文件与 hunk。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | `Markdown.tsx` 导出块解析器（`markdown-parse.ts`）；`replay-export.ts`：条目 → HTML 文档（含每轮用量、引用、图片） | `apps/desktop/src/renderer/src/markdown-parse.ts`、`replay-export.ts`、`Markdown.tsx` |
| B | 主进程：文件名规范化与校验（Electron 无关）+ 保存对话框处理器 + IPC / preload | `apps/desktop/src/main/replay-export-file.ts`、`main/index.ts`、`shared/ipc.ts`、`preload/index.ts` |
| C | 历史行菜单「导出回放」与处理函数；菜单高度常量随项数更新 | `HistoryDrawer.tsx` |
| D | 验证：单测、`pnpm typecheck` / `lint` / `test`、`verify:ui` 的 `shell` 段 | 结果写回 §8 |
| E | 文档：PRD、ARCHITECTURE、DESIGN、交互规范 | `docs/` |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `node --test tools/replay-export.test.mjs` | Markdown 块、结构、转义、链接协议、图片内联、步骤顺序、页脚用量断言通过 |
| B | `node --test tools/replay-export.test.mjs`（文件名与拒绝路径两节）、`pnpm typecheck` | 文件名规范化与拒绝路径通过；类型全绿 |
| C | `PI_BROWSER_VERIFY_ONLY=shell pnpm verify:ui`（行菜单断言在 `verifyShellUi`） | 行菜单五项、分隔线位置、高度与键盘焦点断言通过 |
| D | 人工：导出一条含图片与表格的会话，双击打开核对 | 文档自包含可读、图片与表格正确、无脚本 |

## 7. 风险（Risks）

- 行菜单原本按 Tabbit 实测对齐（四项、148.5px），新增一项后高度变为 182.5px，是 PIB 特有的差异，需在 DESIGN / 规范登记。
- 大量粘贴图片的会话导出文件较大（图片内联）：主进程上限 64 MB，超出时拒绝并提示。
- 步骤的工具名沿用面板 `agent-entries.ts` 的标签表，该表尚未双语化（文案门禁的待办文件）；导出文档自己的状态词、耗时与页脚已随界面语言，英文界面下只有工具名一项仍是中文。
- 系统保存对话框会抢走窗口焦点；关闭后由系统归还，菜单已先关闭并把焦点还给触发按钮。

## 8. 进展（Progress）

- 已完成：范围与方案确认（2026-12-22）。
- 当前状态：落码中。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-22 | 导出在渲染端生成、主进程只负责保存 | 条目模型与 Markdown 解析器都在渲染端，与面板回放同一套，避免复制一套解析 | 主进程读任务目录自己拼 HTML |
| 2026-12-22 | 入口放在历史行「…」菜单，而不是面板页头或会话页 | 页头只保留三动作（§10 第 50 项）；Tabbit 的保存分享也在会话操作里 | 页头新增按钮 |
| 2026-12-22 | 系统保存对话框 + 默认交付目录，保存后 在 Finder 中显示 | 与 Save Page As 一致；用户决定文件去向；Finder 定位兼作成功反馈 | 静默写入交付目录并显示文件卡片 |
| 2026-12-22 | 不写新 ADR | 范围与交付方式均在 PRD 既有约束内（纯本地、自包含 HTML），无架构变化 | 写 ADR |

## 10. 意外与发现（Surprises & Discoveries）

- `verify/shell-ui.cjs` 对行菜单做了逐项与高度断言（四项、148.5px、分隔线在第 3 / 4 项之间），`HistoryDrawer` 也用固定高度 149 做上下翻转判断；新增菜单项必须同步两处。这些断言在 `verifyShellUi`（`PI_BROWSER_VERIFY_ONLY=shell`）里，不在 `history` 段（那一段测的是 ⌘Y 浏览历史页）。
- 渲染层文案门禁（`tools/ui-text-gate.mjs`）按语法树找「含中文且整体不是 `t()` 首参」的模板字符串：模板里只要夹着 `t()` 调用就会被报，文案必须先落到常量或变量再插值。
- `PromptReference` 的本地成员是 `{ type: "file" | "folder" }`，用 `a === "file" || a === "folder"` 排除后 TS 不收窄，按判别字段 `switch` 才行。

## 11. 结果与复盘（Outcomes & Retrospective）

- 待填。
