# ExecPlan：壳层原生弹窗对 Agent 可见性（ADR 0036 实施）

- 状态：实施、两轮 CR 与提交完成；评测用例集复跑延后补跑（2026-12-20 用户拍板先提交，待 cli-ux-shortcuts 评测实例空出后执行）
- 创建：2026-12-20
- 依据：[ADR 0036](../../adr/0036-shell-native-prompts-agent-visibility.md) + 同日实测感知矩阵

## 目标

壳层「需要用户决定」的弹窗/提醒不再对 Agent 不可见或阻塞 Agent：非阻塞化（A）、挂起状态结构化回执（B）、静默阻止显式化（C）、页面级面板契约化（D）。

## 约束

- Agent 核心不依赖 Electron API（约束 6）：新增通道走既有 CDP/事件边界，不在 agent-core 里引 Electron。
- 安全默认不弱化：证书默认仍拒绝；认领页 beforeunload 放行风险由认领语义承担。
- 提示词契约 + transcript 审计，无执行层拦截（ADR 0018/0030/0035 同级）。
- 提交前：独立 CR 子代理 + 评测用例集复跑。

## 技术要点（调研结论）

- Worker ↔ 主进程传输：CDP 帧经主进程 task-browser.ts 桥转发；`PI_BROWSER.*` host 命令用负 id 同传输往返。**主进程可向 worker 注入合成 CDP 事件帧**，worker 侧在 transport.onmessage 拦截自定义 method 后交给回执收集器。
- 注入的 issue 同时**流式回传 REPL host**（worker → browser-repl.ts），使运行中查询与 deadline 的 uncertain 回执也能携带（首轮 CR 发现的 P0 断点）。
- 壳错误面 `describeNavigationError` 已覆盖 -202（证书文案），renderer `App.tsx` 有 navigationError 覆盖层。
- Electron 45 下 `mailto:` 点击只触发 `will-frame-navigate`，不触发 `will-navigate`。

## 任务分解

| # | 内容 | 涉及文件 | 状态 |
|---|---|---|---|
| A1 | 证书：移除原生弹窗（默认拒绝 + insecureHosts 检查）；错误面加「仍要访问」（IPC 授权 + 重载）；IPC 校验 sender 窗口/活动标签/当前证书错误/https | main/index.ts、main/tabs.ts、error-page.ts、shared/ipc.ts、preload、App.tsx、app.css | 完成 |
| A2 | 认领页 will-prevent-unload：borrowedForTask 也自动放行，移除 showMessageBoxSync；claimTab 提示词补风险 | main/tabs.ts、prompt.ts | 完成 |
| B | WAITING_FOR_USER 通道：main（login/requestPermission/取消与作答）→ notifyTaskHostEvent → notifyHostEvent → hostEventForContents（visibleTargets 匹配、无连接缓冲重放）→ 合成事件 `PI_BROWSER.hostEvent` → worker（无 collector 缓冲重放）→ collector.reportHostEvent + 流式回传 REPL host（运行中/uncertain 回执携带） | main/index.ts、main/agent.ts、main/task-browser.ts、agent-core/browser-evidence.ts、browser-repl-worker.ts、browser-repl.ts | 完成 |
| C | NAVIGATION_BLOCKED：任务页 will-frame-navigate、认领页 register() 同款 handler、will-navigate/will-redirect、window.open 外部协议阻断 | main/tabs.ts | 完成 |
| D | window.print：任务页逐页 hook（当前文档 + 未来导航，scope==task 限定）+ PRINT_BLOCKED；提示词补 filechooser/证书契约/claimTab 风险；browser-error-hints 加 ERR_CERT 提示 | browser-repl-worker.ts、browser-evidence.ts、prompt.ts、browser-error-hints.ts | 完成 |
| 验证 | shell-ui.cjs 证书用例改写（含错误面状态模拟与不匹配授权拒绝）；tools 单测（host 事件映射、print hook、证书 hint）；探针 7 场景实测全过（含 S4b：运行中与 deadline uncertain 回执均携带 WAITING_FOR_USER）；verify:ui / verify:task-browser / verify:external-cli | apps/desktop/verify/、tools/ | 完成 |
| 文档 | ARCHITECTURE.md 口径、PRD §10 第 70 项（v0.67）、ADR 0036 转正式 + 实施记录 | 各文档 | 完成 |
| 收尾 | 两轮独立 CR 完成（首轮 1 P0+5 P1 全修；复审结论：达到上线标准，唯一 P1「ADR 索引未登记」已修）；已提交（用户拍板先提交，评测复跑延后补跑） | — | 完成（评测复跑遗留） |

## 进行中记录

- 2026-12-20：实测矩阵完成（见 ADR 0036）；探针与夹具在 /tmp/native-prompts-*（临时，进程已清理）。PRD §10 登记第 70 项。
- 2026-12-20：首轮 CR 返回 1 P0（运行中/deadline 回执收不到注入 issue）+ 5 P1（targets 匹配遗漏 source 页、无连接静默丢事件、print hook 范围、证书 IPC 校验、window.open 外部协议遗漏）+ 6 P2。P0/P1 全部修复并复验通过；P2 中 superseded 语义、detail 脱敏、认领文案、缩进已修，跨页面归属增强与 print 标记伪造（info 级、无权限提升）记录为已知限制。
- 2026-12-20：复验 build/lint/test（363）/探针 7 场景全绿；verify:ui（27 PASS，一次项目卡片焦点等待为偶发超时，重跑通过）/ verify:task-browser / verify:external-cli 全绿。
- 2026-12-20：复审 CR 结论「代码达到上线标准」；P1（ADR 索引）与 P2（superseded 措辞、HSTS 已知限制）已修。注意：用户的 CI 提交 832b56b 混入了本任务当时未提交的 ARCHITECTURE.md 两行（ADR 0036 引用先于代码入库，本 diff 提交后自愈）。
- 2026-12-20：用户拍板「直接提交，评测复跑延后补」；评测实例（pib-cli-rerun-20261220）空出后按 L-016 同口径跑 pinned 13 例 ×3，对照 L-016 判定，结论补记本行。方法论文档 v3.1（坑 57/58 修复记录，属评测器改动 746ca80 的文档）按评测器/产品分开提交规则单独成一个提交。
