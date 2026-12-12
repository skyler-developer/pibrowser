# 本机模式改为 Tabbit 式 REPL 执行范式

- 状态：待验收（2026-12-08 归档；本机 REPL 与任务专用页已接入并经模拟模型回归，仅剩下列验收）
- 剩余验收：
  - 真实 BYOK 模型的 A/B benchmark：3 个基准任务改造前后各 ≥3 次，输入 token 下降 ≥25%、成功率不降、中位耗时不升；旧 `verify:bench` 部分题目硬编码 `page_*` / `codemode` 并检查原标签 DOM，需先按相同任务语义与专用页读取结果改造
  - 解除条件：A/B 数据出结论并回写架构设计与 ADR 0002 关联注记后，状态改为「已完成」；若成功率显著下降，按 §7 风险返回用户重新决策
- 现行脉络：浏览器执行边界见 [源码地图](../../../ARCHITECTURE.md#permission-modes) 与 ADR 0018；异步回执及异常恢复见 [已结项补充计划](2026-12-08-browser-exception-recovery.md)。下方原方案按实施过程保留，`context.route()` 和不限定页面的设计已被替代。
- 创建：2026-12-07
- 对应里程碑：MVP 迭代；决策见 [ADR 0018](../../adr/0018-local-mode-repl.md)

## 1. 目标（Goal）

本机（local）模式的浏览器执行从「pi codemode 沙箱 + 15 个 Playwright 薄镜像工具」改为「单工具 `browser_js` + per-task 持久 REPL + 真实 Playwright 对象」，拿到 Tabbit 量级（-40%+）的 token 收益与全量 Playwright 能力；同时按 ADR 0018 补齐 requestId 幂等、receipt 落盘、行为契约等审计件。对话（chat）模式不变。

## 2. 范围（Scope）

- 做：
  - utility process 内 per-task REPL 执行器（`node:repl` + 真实对象注入 + worker 生命周期：死线 120s、90s 空闲销毁）
  - `browser_js` 工具（整段 JS、task、request_id）+ 回执契约（同 ID 幂等、receipt 落盘、`finish`）
  - 站点黑名单迁移至 `context.route()`
  - LOCAL_PROMPT 改写（浏览器任务走整段 JS；终点动作行为契约；codemode 指引摘除浏览器部分）
  - 本机模式摘除 `page_*` 镜像工具注册（对话模式不动）
  - benchmark 对比与验证
- 不做：
  - 页面归属 / 任务认领模型（留扩展点：注入侧 `pages()/usePage()`）
  - webContents 层终点检测（研究项，另立计划）
  - BYOK 模型门槛与镜像回退档
  - 对话模式的任何变更
  - codemode 工具本身的移除（保留注册）

## 3. 背景（Context）

- 决策与备选方案全记录：[ADR 0018](../../adr/0018-local-mode-repl.md)（修订 ADR 0002 第 3、4 项与 ADR 0006 浏览器类终点门）
- Tabbit 实现细节（REPL 注入、requestId、90s 空闲、-47.2% 数据）：[调研 03](../../research/tabbit/03-页面操作与执行范式.md)、[调研 05](../../research/tabbit/05-权限与安全.md)
- 现有实现：`packages/agent-core/src/browser-tools.ts`（镜像工具与分类）、`worker.ts`（模式工具集装配）、`site-blocklist.ts`
- 通道不变：ADR 0003（utility process + 回环随机端口 + connectOverCDP）

## 4. 约束（Constraints）

- Dialog：本机模式才注册 `browser_js`；对话模式工具集零变更
- 变更类调用必须显式 request_id；同 ID 幂等返回原结果
- 站点黑名单对两种模式生效，且必须先于模型可发起的任何请求挂好（context 建立即 `route()`）
- 行为契约写进系统提示（按 Tabbit SKILL.md 措辞精神：登录/验证码/支付/敏感值 → 报告并保留现场）
- bash 破坏性命令门（ADR 0006 bash 行）保留不动
- agent-core 不 import Electron 模块（ADR 0001 边界）；REPL 宿主是现有 utility process
- pi 上游同步纪律（ADR 0002 补充）继续适用；本次改动后 pi 接触面变化要记录

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 验证件：Electron utility process 内 `node:repl` + worker_threads 组合的约束摸底（Tabbit 的 `persistent-evaluator` 为参照），确定注入对象的最小集与 `usePage` 切页语义 | 技术备忘记录在本计划「意外与发现」；`browser-adapter` 的对象注入接口草案 |
| B | 执行器：per-task REPL 执行器（死线 120s、90s 空闲销毁、abort=杀 worker）+ `browser_js` 工具注册（local only）+ 回执：requestId 幂等、receipt 落盘、`finish` | `packages/agent-core` 新执行器模块 + 工具；单测（幂等重跑、死线、空闲销毁） |
| C | 黑名单迁移：adapter 建 context 时挂 `context.route()`，删除工具层黑名单路径（对话模式的工具层黑名单保留还是同步迁移按实现统一，倾向统一到 route 层） | route 层黑名单 + 单测（两种模式都拒） |
| D | 提示与工具集：LOCAL_PROMPT 重写（整段 JS 范式、行为契约、requestId 契约）；local 模式摘除 `page_*` 注册；codemode 指引摘除浏览器部分。非镜像工具（`list_tabs`/`page_markdown`/`page_read 等`）在 local 模式的去留按提示实测定 | 提示词、`worker.ts` 装配变更 |
| E | 验证与回写：3 个基准任务 A/B（改造前后各跑）、lint / typecheck / 相关测试、回写架构设计与 ADR 0002 关联注记 | 验证数据（token / 成功率 / 耗时）、文档回写清单 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | 手工 PoC：utility process 内起 REPL、connectOverCDP 附着、注入对象跑通 goto+click | 真实 Page 对象直调无序列化；无 Electron 边界违反 |
| B | 单测：同 request_id 重跑返回原结果且不重执行；死线触发杀 worker；空闲 90s 销毁；`finish` 清理 | 全绿；幂等在回执丢失模拟下防重复副作用 |
| C | 单测 + 手工：黑名单域名在 chat / local 两模式、goto 与 XHR 都被拒 | 拦截先于任何模型可达请求；误杀为零（白名单站点正常） |
| D | 手工对话验证：local 任务模型输出整段 JS 而非逐工具调用；终点类页面行为模型报告并转交用户 | 提示内不再引导 codemode 浏览器批量；行为契约被遵守（抽测登录/支付页各 1） |
| E | 3 基准任务（每任务 ≥3 次）改造前后对比 | token（输入）下降 ≥25%（保守线，Tabbit 数据为 47%）；成功率不降；中位耗时不升 |
| 全程 | 每次提交前子代理 CR（仓库规则） | CR 通过 |

## 7. 风险（Risks）

- **行为契约可靠性**：提示注入诱导模型绕过终点契约，本地无拦截兜底（唯一硬防线是 requestId 幂等防重复）。观察 benchmark 与试用；可行时另立 webContents 检测研究计划。
- **模型代码质量**：BYOK 弱模型写整段 Playwright 可能比逐工具差（Tabbit 锁定后端模型）。benchmark 若成功率显著下降，返回用户重新决策（不做模型门槛是用户明确选择）。
- **REPL 在 Electron utility process 的未知约束**（worker_threads 与 SEND/序列化组合、REPL 上下文与 worker 的交互）。阶段 A 先摸底，若不可行退回独立 Node 子进程方案并回报用户。
- **receipt 落盘的隐私与膨胀**：包含页面内容摘要，需要清理策略（跟随任务历史删除）。
- **pi 升级接触面**：工具注册路径变化，同步纪律清单要更新。

## 8. 进展（Progress）

- 已完成：ADR 0018 记录、PRD §10 登记（第 38 项）、ADR 0002/0006 状态标注；本计划创建；[交接文档（历史附件）](2026-12-07-local-mode-repl-handoff.md)（2026-12-07，实现交接给接手 Agent 用）
- 已完成 A：独立 Electron 实例 `pnpm verify:cdp` 11/11 通过，含真实 Page 注入、跨调用持久状态、切页与忙循环终止。
- 已完成 B 的执行器、`browser_js` 工具定义和任务回执；独立 Electron 生产执行器回归 `pnpm verify:cdp --repl` 12/12 通过。工具尚未加入生产会话，待黑名单迁移验收后统一切换。
- C/D：用户确认本机只操作当前任务新建的专用页，对话模式照旧。`browser_js` 已接入生产链路，任务页使用来源窗口 partition；主进程按 `WebContents` ID 逐跳拦截；受限 CDP 经现有 MessagePort 传输。保留 bash 门；浏览器终点按提示词交接。
- 已通过 `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm test`（118/118）；独立 Electron `--routes` 探针 10/12，两个失败对应阶段 C 的原方案问题。
- 用户同意做最小验证（不变更生产）。`pnpm verify:cdp --isolated-routes --repl` 连续两轮均 13/13；原有 `pnpm verify:cdp --repl` 12/12。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-07 | 本机模式改 REPL、对话模式镜像保留、直接替换不并存 | 用户确认（ADR 0018） | 与镜像并存 A/B |
| 2026-12-07 | 终点门浏览器类改提示词行为契约 | 用户确认（方案 a） | AST 预检 / webContents 层检测 / 组合 |
| 2026-12-07 | codemode 保注册、提示摘除浏览器指引 | 用户确认 | 彻底下架 |
| 2026-12-07 | receipt 落盘 | 用户确认 | 仅内存 |
| 2026-12-07 | 不做页面归属模型，接口留扩展点 | 用户确认 | 最小 claim / CDP target 过滤 |
| 2026-12-07 | 黑名单迁 context.route()；死线 120s、空闲 90s；复用 utility process | 用户确认 | — |
| 2026-12-07 | 不做模型门槛 | 用户确认 | 设置项开关 |
| 2026-12-07 | 流程按仓库规则（ExecPlan/benchmark/CR） | 用户确认 | — |

## 10. 意外与发现（Surprises & Discoveries）

- A：Electron 45.5.0 / 内置 Node 24.22.3 的 utility process 可启动 `worker_threads.Worker`。真实 Playwright 实例必须在线程内连接 CDP 并注入 `node:repl`，不跨线程传对象。`vm.runInContext` 在 REPL 的 context 中执行 async IIFE，正常支持 `await`/`return` 和错误回传；通过 `globalThis` 显式持久化跨调用变量，块内 `const`/`let` 仍保持 JS 局部作用域。`usePage(Page)` 更新该任务的默认 `page`，不改变 UI 激活标签。终止忙循环 worker 不关闭页面，也不影响 utility process 原 CDP 连接。
- A：IDE 终端继承了 `ELECTRON_RUN_AS_NODE`；跑 Electron 验证时通过 `env -u ELECTRON_RUN_AS_NODE` 仅对该命令清除。
- B：任务目录下先同步追加并 flush 启动记录，执行完再追加结果；同 ID 同代码/副作用声明复用原结果，进行中合并，只有启动记录则返回 `uncertain`，不重放。幂等范围是同一任务目录，不跨用户新提交的任务。`effect` 是模型声明，不是副作用分析器。生产默认 120 秒死线 / 90 秒空闲，验证用缩短值。`node:repl` 不是沙箱；脚本应 await 全部动作，终止不能撤回已下发的浏览器操作。

- C：同一 Electron 共享 `BrowserContext` 中，先挂 `context.route()` 后，直接 `goto` 与网页 `fetch` 可被拦，未列域名正常。但白名单入口的 HTTP 302 实际抵达黑名单目标，回调未收到目标请求；同一 context 中 shell 的 `WebContents.loadURL()` 发起的请求也进入 route，Chromium 报 `ERR_BLOCKED_BY_CLIENT`。只在脚本期间装 route 仍不能区分共享页面上的用户动作与脚本动作，也不覆盖已加载内容。因此不以单独的 `context.route()` 替换现有工具策略。需确认是否放行对浏览器级站点策略的重新设计，例如隔离 Agent 浏览目标后在请求层检查每一跳。

- C 备选实测：专用 `WebContentsView` 和普通页共用 Electron partition，主进程在专用页创建前安装 `session.webRequest.onBeforeRequest`，按 `webContentsId` 仅取消专用页的黑名单 HTTP 请求。本地服务端证实直接导航、网页 `fetch`、跨域 iframe、302/307 多跳的黑名单目标均未收到请求；普通页访问相同域名、发起 fetch 和跟随相同重定向均成功。测试由普通页设置 HttpOnly Cookie，专用页访问账户端点从 401 变为 200，无需复制或读取 Cookie；真实 REPL 线程访问专用目标同样通过账户校验且请求被拦。弹窗在验证件中由主进程禁止创建。
- 接入：`TaskBrowser` 只向 REPL 发布当前任务目标，不提供浏览器级 CDP、原始页面 CDP 会话、独立 context 或 Node HTTP 客户端；`context.newPage()` 经宿主创建并登记，页面弹窗在任务期间默认拒绝。专用页网络钩子不会作用于普通页；既有 Service Worker 绕过，新 HTTP 文档以 CSP 禁止创建 Worker。此边界不是 Node/系统沙箱，仍保留本机文件与 bash 能力。共享 Cookie 不意味着共享原页 `sessionStorage` 或内存。真实第三方 SSO 与特殊网络通道未覆盖。

## 11. 结果与复盘（Outcomes & Retrospective）

- `pnpm verify:task-browser` 使用本地模拟模型和站点，验证真实 Electron 主进程 → utility → pi → REPL 两页操作、Cookie 共享、黑名单重定向、回执、防重、Stop、保留页移交和对话工具表不变。
- 尚未运行真实模型 A/B。旧 `verify:bench` 部分题目硬编码 `page_*`、`codemode`，并检查原标签 DOM；需使用相同的任务语义并对专用页读取结果后，重新测 token、成功率与用时。不能将模拟模型的测试数据视为性能收益。
