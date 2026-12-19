# 会话中途切换模式（ADR 0020 决策 2 修订）

- 日期：2026-12-15
- 状态：已完成（2026-12-19 归档；实现、文档同步与两轮 CR 已随提交落地）
- 关联：[ADR 0020](../../adr/0020-conversation-panel-and-composer.md)（决策 2，本任务修订）、ADR 0005（模式权限本身不变）、ADR 0024（对话模式工具集）

## 目标

放开「会话模式在首条任务固定」的限制：已有会话可在任务间隙从对话切到本机、或从本机切回对话，切换即时生效于该会话的下一条任务。列表与回放按轮区分模式：

- 会话的「当前模式」= 最近一轮任务的模式（现有口径，不变）；模式药丸可理解为「本会话的下一条任务将以哪个模式执行」。
- 切换同时更新窗口级默认值（新会话沿用），与现状一致。
- 历史列表行显示当前模式图标（对话 = message-square，本机 = monitor，与药丸同一词汇；不做颜色状态点）；模式混合的会话在 tooltip / 可访问名称中给出轨迹（如「本机（对话 → 本机）」）。
- 回放中的轮级模式行（「对话 · 模型 · 结果 · 时间」）已有，不改。

## 参考对象

- worker 侧 `open()`：同会话文件、不同模式时以新模式工具集重载（既有能力，此前 UI 不可达，本任务恢复可达并补测试）。
- 历史 summary 的 `mode` 字段已是「最近一轮的模式」（task-store `listConversations` 新建 entry 取首个遇到的 task，`list()` 新→旧排序）。

## 约束

- 任务运行中不可切换（worker 也拒绝运行中 open）；排队中的消息沿用发出时的模式，不回改。
- cwd 随模式切换：本机模式用项目目录/交付目录，对话模式用 `agentDir/chat-cwd`（worker open() 既有行为）。历史里相对路径语义随轮不同，属既有事实，不做路径重写。
- 历史行遵守 ui-interaction-guidelines「历史行不使用颜色状态点」：模式用图标区分，颜色保持 muted，两模式同色。

## 非目标

- 不改两种模式的权限边界、工具集与提示词（ADR 0005/0018/0024 不动）。
- 不做任务运行中切换、不做逐次确认弹窗。
- 不做「按出现过本机轮次搜索会话」（如需要，后续再给 summary 加多值匹配）。
- 不跟进 Tabbit 的会话中途「任务模式升级卡」（B-017 维持不跟进）。

## 验收方式

- 新增 `tools/conversation-mode.test.mjs`：
  - ConversationStore `switchMode` 按会话 id 改写 sticky 模式、草稿不受影响、不会误改其他会话；
  - TaskStore `listConversations` 对混合模式会话给出 `modes` 轨迹（连续段去重）且 `mode` 为最新一轮；
  - 同一会话文件以另一模式经 `createBrowserAgentSession` 重载并续写成功（覆盖 worker open() 的换模式重载路径的会话工厂部分，此前无测试）。
- `pnpm typecheck`、`pnpm lint`、`pnpm test` 全绿；UI 改动面过 `packages/agent-core/verify/replay-check.mjs`（读取 `.mode-pills` data-mode 与历史行 aria）。
- 文档同步：ADR 0020、PRD v0.45（§5.3、§10 第 54 项、修订第 33 项）、AGENTS.md 约束 5、ARCHITECTURE.md「Permission modes」、DESIGN.md v2.13、ui-interaction-guidelines v2.6。

## 工作方式

- 用户已拍板口径：列表区分用「当前模式」语义，行为按本文档执行。
- 提交前独立 CR（仓库规则）。

## 进展记录

- 2026-12-15：实现完成（renderer/store/主进程 summary/历史行/测试），文档同步；typecheck + lint + test（258 项含新增 4 项）全绿。
- 2026-12-15：CR 一轮（无 P0）。已修：switchMode 改为按会话 id 定向，消除 IPC 往返期间 active 会话漂移的竞态（CR P1-1）；modes 轨迹改为连续段去重，往返场景（chat→local→chat）自洽（CR P2-1）；ADR 0020 测试覆盖措辞收敛（P2-2）；DESIGN.md 更新记录表序理顺（P2-4）；本文件版本号修正（P1-4）。P2-3（药丸 title 在排队窄窗口的措辞失真）不修，已知晓。
- 2026-12-15：replay-check 隔离验证：干净 HEAD 基线 PASS；HEAD + 仅本任务 diff 也 PASS（含模式选择器与历史行断言）。主工作区跑 replay-check 在「停止带排队消息」场景失败（562 行断言），但同样失败不出现在干净树与本任务 diff 树上，定位为并行任务未提交改动（tabs.ts / task-browser.ts / task-page-cdp.ts）引入，与本任务无关。
- 2026-12-15：环境修复（任务外，独立提交候选）：规范化 node_modules（pnpm install --force）暴露两个预先存在的缺口并修复——① apps/desktop 缺 @types/chrome 显式声明（electron-chrome-extensions 的类型裸引用 chrome.*，此前靠 npm 时代残留提升解析），已在 devDependencies 加 0.0.287；② electron-vite@6 不声明 electron peer，pnpm 标准布局下 build 解析不到 electron（HEAD 639d1bc 的 CI Electron UI gate 同样失败，已用 GitHub API 证实），已在 pnpm-workspace.yaml 用 packageExtensions 补 peer；另 Composer.tsx onError 回调补显式 Error 类型（noImplicitAny）。修复后 build/typecheck/lint/test/replay-check 全绿。
- 2026-12-15：最终验证（修复后重跑）：typecheck ✅、lint ✅、test 258/258 ✅、pnpm build ✅、replay-check PASS（最终代码产物，含模式选择器与历史行断言）。
- 2026-12-16：提交前第二轮 CR（覆盖本任务与环境修复两部分）：无 P0/P1。P2-1（.npmrc 注释误写「根 package.json 的 pnpm.packageExtensions」，实际在 pnpm-workspace.yaml）已修；P2-2（跨模式重载用例停在会话工厂层、未断言新模式 system prompt 生效）不修，局限已在 ADR 0020 与测试注释中披露。
- 2026-12-19：每日审查归档——工作已随提交在库（PRD §10 第 54 项与 ADR 0020 决策 2 修订均已落地），原「待用户确认后提交」待办关闭。

## 结果与复盘

- 已实现并随提交落地：renderer 模式切换与 store sticky 模式、历史 summary 的 `modes` 轨迹与最近一轮模式、worker 同会话换模式重载；`tools/conversation-mode.test.mjs` 覆盖。
- 回写位置：ADR 0020 决策 2 修订与更新记录、PRD §5.3 与 §10 第 54 项（修订第 33 项）、AGENTS.md 约束 5、ARCHITECTURE.md「Permission modes」、DESIGN.md §7.5 模式药丸、docs/reference/ui-interaction-guidelines.md §4.3。
