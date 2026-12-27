# 浏览器异常证据、异步回执与恢复状态

- 状态：已完成
- 创建：2026-12-08
- 对应里程碑：MVP 迭代；关联 [ADR 0018](../../adr/0018-local-mode-repl.md) 与本机 REPL 计划

## 1. 目标（Goal）

在本机模式现有 per-task Playwright REPL 上补齐 P0/P1 异常处理：运行时自动提供页面与网络异常证据，区分程序执行、页面加载和业务核对；将程序执行死线与等待回执分离；让 Stop、超时和进程通道中断留下可恢复证据；在面板与标签状态中呈现真实的警告、接管和待核对状态。

## 2. 范围（Scope）

- 做：
  - 每次调用的 `issues`、`outcome`、`recovery`，以及受限 `reportIssue()` / 页面角色标记。
  - `queued/running` 非终态、`deadline_ms` 与 `wait_ms` 分离、`query_receipt` 查询；保留 `ok/error/uncertain` 终态与既有 request_id 幂等。
  - `browser-receipt` 事件、任务结局分级、标签 `taskRole`，历史回放兼容。
  - 本地异常 fixture、真实 Electron 全链路验证、静态检查与独立 CR。
  - ADR 0018、PRD、架构与源码地图同步。
- 不做：
  - 变更操作自动重试、通用业务成功判定、宽泛 discard 全关标签。
  - 真实登录、支付、保存、发布或付费模型测试。
  - 对话模式工具集变化、新顶层包、页面归属模型重设计。

## 3. 背景（Context）

Tabbit 2.0.45 的源码与本机实测证明：其优势是独立于脚本 return 自动记录 `issuesDelta`，而不是自动恢复所有任务；脚本 catch 后仍可为 succeeded，目标内容未就绪仍需显式核对。PIB 当前已有 120 秒死线、90 秒空闲、request_id JSONL 回执和专用页边界，但缺少结构化页面异常、取消证据和异步回执查询。

当前工作区已有未提交的 REPL 实现与验证改动，本任务在其上增量完成，不回退、不覆盖无关修改。

## 4. 约束（Constraints）

- `agent-core` 不 import Electron；Playwright 只在 `browser-adapter` 驱动层，壳与 Agent 仍只走现有 MessagePort。
- 等待超时不是执行失败；查询回执不能重放代码。旧 journal 无终态时按不确定结果 fail closed。
- `status` 只描述程序执行；业务完成必须核对最终 URL、目标内容和业务记录。
- 变更结果不明时先查 receipt 和实际状态，绝不以新 request_id 自动重放。
- 网络证据只含 origin/path/status/method/必要错误文本；去除 query，不采集 Cookie、Header 或响应体。
- 普通 finish 保留现场；只有模型明确标记的 scratch 才允许在脚本 finally 中单独关闭，用户原标签不可由任务关闭。
- UI 遵循真实事件、可访问状态文本和既有面板结构，不为插件增加宿主专用分支。
- 验证使用本地模拟模型和 HTTP fixture，不依赖真实供应商。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 扩展 REPL 类型、页面事件采集、issue/outcome/recovery、reportIssue 与页面角色 | agent-core 回执协议与采集器 |
| B | 提交/等待分离、queued/running、query_receipt、取消/崩溃恢复与 Stop 通道竞态修复 | 异步 receipt API 与持久状态机 |
| C | browser-receipt 事件、任务结局分级、标签角色、面板和历史呈现 | 主进程状态聚合与 UI |
| D | 异常 fixture、真实 Electron 验证、静态检查、文档回写和独立 CR | 验证证据与交付记录 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | 本地 404/500、401/403、429/503、XHR 失败、导航超时、内容缺失、pageerror/dialog/crash fixture | issue 分类、严重级别、脱敏和 outcome 正确；脚本 catch 不吞导航证据 |
| B | 短 wait + 长 deadline、query_receipt、同 ID 并发/重开、Stop、worker 退出、旧 journal | queued/running 可查询且不重复执行；等待超时不终止；uncertain 有 source/phase/retainedTabIds |
| C | 真实 Electron 面板与标签清单 | 警告/接管/待核对文案与真实事件一致；queued/running 可见；用户原标签不关闭；历史可回放 |
| 全程 | `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm verify:task-browser`、必要的真实 Electron UI 验证 | 全部实际运行并记录结果；未运行项明确标注 |

## 7. 风险（Risks）

- 回执状态机与 scope 切换、worker 终止、finish 的竞态可能留下假 running 或丢失终态。
- Stop 后 2 秒进程强杀仍可能只留下启动记录；重开时必须归一为 uncertain，不得自动重放。
- 页面事件可能在脚本 return 后到达，应进入下一次回执，不能修改已完成的持久回执。
- 任务角色在 finish 释放后仍需保留展示，但不能继续授予 Agent 操作权。
- 结局聚合采用保守规则：历史警告不会被后续模型文字隐式清除；用户看到的可能比实际恢复结果更谨慎。

## 8. 进展（Progress）

- 已完成：结构化 issues/outcome/recovery、业务异常上报、异步 receipt、取消恢复、面板结局、标签角色、异常 fixture 与真实 Electron 验证。
- 当前状态：实现、文档、独立 CR 与复审均完成。
- 下一步：无需续作；真实模型 benchmark 另行立项。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-08 | 保留 ok/error/uncertain 终态，新增 queued/running | 降低现有消费者迁移成本，明确非终态 | 全量替换为 Tabbit 状态名 |
| 2026-12-08 | 新增 browser-receipt 事件 | 工具摘要会截断，不能作为可靠状态源 | 解析 tool output 文本 |
| 2026-12-08 | finish 默认保留，角色与操作权分离 | 防误关用户现场 | 自动 discard |

## 10. 意外与发现（Surprises & Discoveries）

- 主进程 cancel 目前会在 Agent 收尾前释放 TaskBrowser；需要改为等待 worker finish，进程退出时再兜底释放。
- 旧 journal 的 started 记录无法区分 queued 与 running，恢复时一律按不确定结果处理，不能猜测未执行。

## 11. 结果与复盘（Outcomes & Retrospective）

- 已交付：导航/网络/页面异常自动留证，catch 不再吞掉导航错误；所有 XHR/fetch 方法（含 POST）均有失败证据；`queued/running/query_receipt` 与双预算可用；旧 journal fail closed；Stop 与 deadline 返回恢复字段。
- UI 已交付：六种任务结局、当前 prompt 的回执状态、跨标签切换恢复、历史回放、scratch/result/login-handoff/user-original 角色和两种标签栏徽标；280/360/560px 不横向溢出。
- 已验证：`pnpm typecheck`、`pnpm lint`、`pnpm test`（125/125）、`pnpm build`、`pnpm verify:task-browser`（含 worker_exit、同 ID 在途合并）、`electron verify/main.cjs --repl`（12/12）均通过；`PI_BROWSER_VERIFY_ONLY=model ... verify:ui` 通过；历史回放单测覆盖回执折叠与警告结局。
- 独立 CR：初审无 P0，两个 P1（journal 拒绝未处理、跨 prompt 状态污染）已修复并补测试；复审通过。POST API 失败覆盖在复审后补齐并再次通过真实全链路。
- 未全绿项：完整 `verify:ui` 在本次场景通过后，曾在既有 Markdown「代码下载」和「运行中切换项目并打开空白草稿」阶段超时；垂直标签栏也曾在另一轮出现一次新建标签超时，下一轮通过。未把这些未解决项记为通过，也未修改无关 Markdown 或项目选择实现。
- 未覆盖：真实付费模型、token/成功率收益复测、真实登录/提交/支付。
- 长期回写：[ADR 0018](../../adr/0018-local-mode-repl.md)、[PRD](../../product/开源Agent浏览器-需求文档-v0.1.md)、[技术架构设计](../../architecture/开源Agent浏览器-MVP技术架构设计.md)、[ARCHITECTURE](../../../ARCHITECTURE.md)。
