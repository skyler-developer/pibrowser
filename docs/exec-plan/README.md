# ExecPlan：复杂任务的推进记录

当任务复杂到无法在一次对话内讲清或完成时，只靠聊天上下文很容易失控：周期一长，Agent 会遗忘早期约束，人也难以判断当前进展和剩余风险。ExecPlan 是长任务的**共享状态记录**，让任何新会话或新接手者都能回答：任务为什么做、做到哪了、哪些结论已验证、还剩什么风险、下一步是什么。

## 什么时候需要

满足任一条即建 ExecPlan：

- 跨模块或跨层（如同时涉及 Electron 主进程、Agent 核心、存储）
- 高风险（沙箱、权限、密钥）
- 多阶段迁移或多天推进
- 需要多轮会话或多位协作者接力

局部修改、单次对话能完成的任务不需要。

## 目录与生命周期

```
exec-plan/
  active/      进行中（专项调研计划在 active/research/，仍按 active 规则管理）
  blocked/     被阻塞，文件内写明阻塞原因与解除条件
  completed/   已归档：已完成（含结果与复盘），或「待验收」（代码已完成，只剩人工验收）；已归档的调研计划在 completed/research/
  TEMPLATE.md  新建时复制此文件
```

- 文件名：`YYYY-MM-DD-<英文短名>.md`，日期为创建日；移动目录时不改名
- 状态变化时移到对应目录，不改文件名；只有 Git 已跟踪的文件才使用 `git mv`。移动后检查相互链接。
- 有明确结项条件的计划，在实现和验收满足、结果已回写后归档，状态写「已完成」；仅代码完成时，在页首写明剩余验证或阻塞条件。
- 被替代的设计稿、交接稿可移入 `completed/` 作为历史附件，标明现行入口；不等于父计划已经结项。已归档过程记录不再续写，允许修正引用和补历史说明。

### 「待验收」出口

实现、自动化回归与 CR 都已完成，只差人工 / 真机 / 真实模型验收的计划，**归档到 `completed/`，状态写「待验收」**，不要留在 `active/` 冒充进行中。归档时必须在页首写清：

- 状态：`待验收（归档日期；已完成什么，仅剩下列验收）`
- 剩余验收：逐条列出还没做的验收项，以及需要的前置条件（例如 API Key、真机、用户走查）
- 解除条件：验收通过并回写到哪些位置后，状态改为「已完成」

`active/` 只保留真正还在推进的计划。`blocked/` 用于被外部依赖卡住、需要等条件变化的情况；单纯等用户验收不占用 `blocked/`。

## 当前入口

`active/` 按文件首部状态继续工作；`completed/` 中状态为「待验收」的计划按页首的剩余验收继续。

进行中（`active/`）：


- [外部 Agent 后端：面板会话连接本机 Codex / Claude Code](active/2026-12-27-external-agent-backend.md)：ADR 0040 已采纳；阶段 A–F 全部落地（`packages/external-agent` 契约与注册表、Codex 适配器、Claude Code 适配器 + 回环 MCP 网关、agent-core 接线、面板与设置页、通用 ACP 适配器 + dsh），阶段 G 进行中：各轮独立 CR 的问题除 §12 挂账的两项（全局焦点环 CSS 范围、重新加载按钮的悬停提示入口）外已修完，Windows 替身端到端验证已通过（真实外部 CLI 与账号回合仍待），余项是真实账号回合与评测复跑。
- [外部 Agent 接入：CLI 与 Skill 分发](active/2026-12-15-external-agent-cli.md)：ADR 0028 已采纳；A–F 全部落地（协议、控制面、`packages/cli`、任务接线、Skill 包与设置开关），单测 250 全绿、`verify:external-cli` 端到端 PASS、真机外部 Agent 验收 10/10 pass；余项见计划 §12 待办遗留。
- [壳层原生弹窗对 Agent 可见性](active/2026-12-20-native-prompts-agent-visibility.md)：ADR 0036 实施完成，两轮 CR 与提交完成；评测用例集复跑延后补跑（待评测实例空出）。
- [任务标签页按会话分组（B-034）](active/2026-12-14-task-tab-group.md)：分组与组首页已落地（2026-12-15 任务组由 chip 胶囊改为普通样式的任务标签页），验证进行中。
- [会话流展示对齐 Tabbit](active/2026-12-12-conversation-stream-tabbit-alignment.md)：ADR 0022 落地推进中；待办表第 1、2、4 行已完成，剩第 3（当前页条）行。
- [Tabbit 接口调研](active/research/2026-12-07-tabbit-ai-api-research.md)：主要结果已回写，剩余专项以该计划的剩余清单为准。

待验收（`completed/`，页首有剩余验收条件）：

- [主流界面语言](completed/2027-01-02-major-ui-languages.md)：14 种离线界面语言、变量模板、插件与翻译错误、阿拉伯语 RTL 已完成；全量测试、完整 UI / 翻译回归、macOS 14 语言真实窗口与两轮独立 CR 通过，剩 Windows 实机语言矩阵与 RTL 验收。
- [界面语言跟随浏览器运行语言](completed/2026-12-14-ui-language.md)：四个阶段均完成，静态门已覆盖渲染进程与内置产品插件且无面板豁免；全量单测、typecheck、lint、build、双语真实启动、翻译与完整 UI 回归通过，剩 Windows 实机验收。
- [本地文件路径链接与图片预览（对齐 Tabbit 2.2.29）](completed/2026-12-30-local-file-preview.md)：解析器、面板内模态预览、主进程只读图片、单元测试、真机验收脚本与文档回写全部完成（`verify:local-file-preview` PASS）；发版前两轮独立 CR 的阻塞项与重要项已修完并复验，随 v0.14.0 提交，Windows 端 `verify:local-file-preview` 脚本已通过（2027-01-01），手动走查仍待。
- [Agent 能力沉淀：提示词引导 + 内置 skill-creator / extension-creator](completed/2026-12-18-agent-capability-promotion.md)：实现与测试已提交（`239cc9a`，2026-12-18；内置技能、安装器、`LOCAL_PROMPT` 引导与文档回写）；剩真实模型与安装包验收。

- [回执信号质量：控件事实、输入派发与页面噪音](completed/2026-12-26-receipt-signal-quality.md)：已提交（2026-12-26，三轮 CR 与真机 `verify:external-cli` 通过）；剩真实站点外部 Agent 复跑对照（Windows `viaCli` 已由 `verify:external-cli` 在 2027-01-01 通过）。

- [翻译交互对齐 Tabbit（2026-12-23）](completed/2026-12-14-page-translation.md)：已登录 Tabbit 2.1.42.0 真机复核网页翻译、划词、悬停和快译。Electron 使用本地流式模型验证入口、显示切换、规则优先级、动态补译、划词工具栏、语境解释、卡片拖动和快译语言记忆；页面模型翻译（P1 MVP）真实模型走查后的营销页 span 标题提取待用户复验，真实供应商的译文质量待走查。[PRD §10 第 79 项](../product/开源Agent浏览器-需求文档-v0.1.md#10-已确认决策)
- [产品名与代码标识统一为 pibrowser](completed/2026-12-12-unified-pibrowser-identifier.md)：剩 `verify:ui` 焦点断言复跑、分区迁移真机确认与评测驱动真实模型跑一次。
- [本机模式的标签页清单与认领](completed/2026-12-12-tab-inventory-and-claim.md)：剩真实模型验证提示词下的清单与认领判断。
- [目标模式](completed/2026-12-17-goal-mode.md)：真实窗口人工验收（开关可见性、发送后复位、目标行/结果行、运行中停止）与开关前后评测对比。
- [Agent 页内光标 + 动作标签](completed/2026-12-22-agent-cursor.md)：剩浅色 / 深色与减少动态效果人工复核，以及 §8 未自动化场景（动词回退、键盘落点、拖拽 / 滚动 / 触摸、任务页与认领页作用域、Stop 时隐藏）补验。
- [历史记录与 Chrome 扩展管理改为独立标签页](completed/2026-12-22-history-extensions-internal-tabs.md)：剩 `verify/store-extensions.cjs` 真商店检查（需网络）与扩展管理页 ⌘R 路径确认。
- [任务回放导出](completed/2026-12-22-replay-export.md)：剩人工导出核对（含图片与表格的真实会话）。
- [本机定时任务](completed/2026-12-22-scheduled-tasks.md)：剩真实模型到期执行、启动失败原因的界面显示与 280 / 360 / 560px 走查。
- [截图对话](completed/2026-12-22-screenshot-chat.md)：剩真机多宽度 / 深浅色走查与带标注截图经图片模型回传确认。
- [从 Chrome 导入书签、历史与扩展](completed/2026-12-13-chrome-import.md)：真实导入（含扩展安装与钥匙串 Cookie 解密授权）尚未执行。
- [Tabbit 富文本专项](completed/research/2026-12-08-tabbit-rich-text.md)：调研与已确认的实现追齐项已入库；剩候选追齐项（数学公式 katex、图片渲染、文件路径 chip、长用户消息折叠、流式分块渲染）待用户确认取舍。
- [认领页的稳定身份识别](completed/2026-12-13-claim-target-identity.md)：真实模型 / 真机复验同地址认领与地址漂移场景。
- [原标签页使用规则与结果页复用](completed/2026-12-11-original-tab-and-result-pages.md)：真实模型复跑「装修主页」类任务，确认 source 作用域与指代规则。
- [Agent 执行效率优化：回执协议、探索降本与行为一致性](completed/2026-12-10-agent-efficiency-optimization.md)：代码全部完成并归档为待验收；仅剩 c29/c33 用例集真实模型复跑（§12 弹窗收养改动之后，此前双 PASS 在改动之前）。

- [本机 REPL](completed/2026-12-07-local-mode-repl.md)：真实 BYOK A/B benchmark 未跑；[异常恢复补充计划](completed/2026-12-08-browser-exception-recovery.md) 已结项，不替代性能验收。
- [页面引用](completed/2026-12-07-references-inline-context.md)、[Tabbit 四项交互](completed/2026-12-07-tabbit-parity-interactions.md)、[会话历史操作](completed/2026-12-06-conversation-delete-star-fork.md)：保留专项真机验收，不以提交或静态检查代替。
- [Agent 面板 UI](completed/2026-11-29-agent-panel-ui-polish.md)：v2 观感复查、真机回弹观感与真实模型 benchmark 未登记。
- [标签页接口日志](completed/2026-11-30-network-log.md)：真实模型排查提示词未实跑。

已完成（`completed/`）：[Windows 全仓兼容性审计与修复](completed/2026-12-24-windows-compatibility.md)（2027-01-01 Windows 实机完成安装包、WCO、PowerShell、DPAPI 与 `viaCli` 验收，并修复地址栏后台标签焦点回弹、划词翻译卡片尺寸、窄窗口竖栏顶栏布局及验证/评测脚本的 Windows 兼容问题）、[会话中途切换模式](completed/2026-12-15-session-mode-switch.md)（ADR 0020 决策 2 修订：模式可在任务间隙切换并即时作用于下一条任务；2026-12-19 归档）、[任务页关闭免询问与视口改写（任务页 CDP）](completed/2026-12-15-task-page-close-unload.md)（宿主统一改写视口模拟并在任务域内免原生确认关闭；两轮 CR 通过，`verify:task-browser` 与 replay-check 全绿）、[外部 CLI P1/P2 稳定性与效率优化](completed/2026-12-16-cli-p1-p2-optimization.md)（隐藏任务页视口、popup `openerId`、`writeArtifact` 与动态 import、orphan rejection 防护、轻量 `diagnose`；CR 通过）、[源页 CDP 分段诊断与标签清单解队列](completed/2026-12-16-source-cdp-trace-and-inventory.md)（独立宿主清单、分段 trace 与两轮 CR 完成；后续压力复现已定位并修复逻辑连接缺少既有 Runtime execution context 的问题）、[AI 全功能 UI / 交互走查与 Tabbit 对齐](completed/2026-12-09-ai-full-walkthrough.md)、[旧数据兼容清理与设计债清理](completed/2026-12-20-legacy-compat-and-design-debt.md)（三批兼容删除与设计债重构、第二次审计清理完成，验证全绿、两轮 CR 通过；2026-12-29 归档）、[图片粘贴](completed/2026-12-06-composer-image-paste.md)、[扩展弹窗修复](completed/2026-12-05-extension-popup-invisible.md) 等；[面板 v1 设计](completed/2026-11-29-agent-panel-ui-polish-design.md) 和 [REPL 交接稿](completed/2026-12-07-local-mode-repl-handoff.md) 是历史附件。

- [Chrome 扩展 Top 20、双端商店验收与安全更新](completed/2027-01-01-chrome-extension-readiness.md)：macOS 与 Windows 20/20 通过，自动更新与权限复核、失败回滚及停用边界完成；2027-01-01 归档。
- [对外通用 MCP Server](completed/2027-01-01-external-mcp-server.md)：macOS 与 Windows 官方 stdio Client 全流程通过，六工具、request-id、认领与回执复用 CLI 权限；三轮 CR 完成，2027-01-01 归档。

## 更新节奏

每完成一个阶段就同步更新：进展、验证证据、风险变化、关键决策。不要等到全部做完再补写。

## 与长期文档的关系

ExecPlan 保存的是**过程**，不是长期事实源。任务结束前必须做回写：

| ExecPlan 中得到的内容 | 回写到 |
|---|---|
| 已实现的模块边界、运行时契约、源码和命令 | 根目录 `ARCHITECTURE.md` |
| 架构演进方案与设计目标 | `docs/architecture/` |
| 产品行为、验收口径 | `docs/product/` |
| 可复用的速查信息（接口契约、映射表） | `docs/reference/` |
| 重大取舍 | `docs/adr/` |

回写完成后，在 ExecPlan 的「结果与复盘」里列出回写位置。
