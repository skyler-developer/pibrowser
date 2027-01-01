# 回执信号质量：控件事实、输入派发与页面噪音

- 状态：待验收（2026-12-26 归档；实现、自动化验证、三轮独立 CR（含提交前复核）与真机 `verify:external-cli` 已完成，仅剩真实站点复跑对照）
- 剩余验收：① 真实站点（如 GitHub）上用真实外部 Agent 复跑对照，确认失败回执减少「再跑一次只读脚本」的轮次。② 原「Windows 端 `viaCli`（cmd.exe 管道传 stdin）确认」已于 2027-01-01 在 Windows 11 通过 `verify:external-cli` 覆盖。
- 解除条件：上述验收通过并回写本页后改「已完成」。
- 创建：2026-12-26
- 对应里程碑：MVP 迭代（外部 Agent CLI 回执契约，ADR 0028 / ADR 0018 的后续优化）

## 1. 目标（Goal）

让一次失败脚本回执直接回答 Agent 接下来要问的问题，减少「失败 → 再跑一次只读脚本探查」的轮次，并避免正常页面被误判为失败。来源是一次外部 Agent（CatDesk）经 `pibrowser-cli` 操作 GitHub 草稿 PR 的真实回执：点击被禁用的「Ready for review」超时后，Agent 又跑了 3 条只读脚本才拿到原因「Author has reached the open pull request limit」。

1. 动作因控件禁用或隐藏而失败时，回执 `message` 带 `Element:` 行，写明控件状态与说明文本。
2. Hint 按 Playwright 调用日志细分，不再把「已找到但被禁用」说成「未找到」。
3. 变更脚本失败的「可能已产生变更」提示改为事实陈述：本次脚本是否向页面派发过输入。
4. 页面自身后台请求的失败（GET 4xx、`net::ERR_ABORTED`）不再抬高 `attention`。
5. `pibrowser-cli help` 自带最小示例与脚本契约，并说明自动化只经 CLI。

## 2. 范围（Scope）

- 做：`packages/agent-core`（`browser-evidence.ts`、`browser-error-hints.ts`、`browser-repl.ts`、`browser-repl-worker.ts`、新增 `browser-element-facts.ts`）、`packages/cli`（`USAGE`、Skill 文档）、`docs/reference/external-agent-cli.md`、对应单测与 `verify:external-cli` 场景。
- 不做：不改 `BrowserIssueCode` 枚举与回执 schema 字段；不改权限、站点名单、认领规则；不处理 deadline / stop 等 `uncertain` 路径的输入计数；不给调试端口加新限制。

## 3. 背景（Context）

- 真实回执：`<userData>/cli-tasks/cline-pr-16219/browser-receipts.jsonl`（本机证据，不入库）。调用日志里有 `aria-disabled="true" aria-describedby="_r_1k_"`，但没有被指向的文本；Hint 是「元素未找到或不可操作」的通用文案。
- 同一回执的 `issues` 对同一个 `GET fetch /issues/16219/show_partial` 记了两条 error（404 响应 + `net::ERR_ABORTED`），CLI 据此派生 `attention: "error"`，而页面加载正常。
- 失败的变更脚本只包含一次点击，Playwright 在可操作性检查阶段超时，没有派发任何输入，但回执仍写「可能已产生变更」。
- `debug-port` 是产品每次启动都写的文件（ADR 0003 已知风险，ADR 0028 否决对外暴露 CDP）；`/json/new` 与 `Target.createTarget` 的拒绝来自 Electron 自身。
- 契约入口：[`docs/reference/external-agent-cli.md`](../../reference/external-agent-cli.md)；回执字段与恢复流程：`packages/cli/skill/references/{cli,recovery}.md`。

## 4. 约束（Constraints）

- 保留工作区已有的未提交改动（request-id 持久 journal、`replayed: true`、新增 Hint 与对应文档和测试），在其之上叠加。
- 「结果不明时不自动重放变更」的行为契约不变：回执只能陈述事实（是否派发过输入），不能断言「没有状态变化」；`page.evaluate`、`fetchPage`、导航等不经输入的变更不在计数覆盖范围内，文案必须写明。
- `Element:` 行是尽力而为：只在失败路径读取一次，读取失败不影响回执状态；页面文本进回执前过 `safeBrowserText`。
- 严重级别只影响 `attention` 派生与界面呈现，`issues` 列表仍然完整；API 401/403、5xx、非 GET 失败保持 error。
- 面板任务与 CLI 任务共用同一份回执采集，两端同时生效。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 回执噪音分级与同一请求去重 | `browser-evidence.ts`、`tools/browser-receipts.test.mjs` |
| B | Hint 细分 + 失败时读取控件事实 + 输入派发计数 | `browser-error-hints.ts`、`browser-element-facts.ts`、`browser-repl-worker.ts`、`browser-repl.ts`、单测 |
| C | `help` 自解释 | `packages/cli/src/index.ts`、`tools/pibrowser-cli.test.mjs` |
| D | 文档同步与端到端验证 | Skill 三份文档、契约文档、`external-cli.cjs`、ExecPlan 回写 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `tools/browser-receipts.test.mjs` | GET 4xx 为 warning、GET 401/5xx/非 GET 为 error、API `ERR_ABORTED` 为 info、同一请求只报一条 |
| B | `tools/browser-error-hints.test.mjs`、`tools/browser-receipts.test.mjs`、新增 `tools/browser-element-facts.test.mjs` | 三种可操作性失败各有专属 Hint；`Element:` 行位于首行之后；变更失败按输入计数给出不同提示；计数不写入 journal |
| C | `tools/pibrowser-cli.test.mjs` | `--help` 含示例、注入名、隐式页、`skill install` 与调试端口说明 |
| D | `pnpm verify:external-cli` | 真机 Electron：禁用按钮点击回执含 `Element:` 与说明文本、提示写明未派发输入；404 后台请求不产生 `attention` |
| 全部 | `pnpm test`、`pnpm lint`、`pnpm typecheck` | 通过 |

## 7. 风险（Risks）

- 包一层 Locator 原型方法依赖 Playwright 客户端结构；方法名缺失时静默跳过，仅失去增强，不影响执行。
- 输入计数只统计经 CDP `Input.*` 派发的命令，`selectOption` 等经页面脚本触发的变化不计入；文案只陈述「输入是否派发」。
- 降级规则若过宽会掩盖真实失败：用「GET 4xx 且非 401/403」限定，其余保持 error。

## 8. 进展（Progress）

- 已完成：真实回执取证与方案评估（2026-12-26）。
- 已完成阶段 A：`browser-evidence.ts` 严重级别与去重；`tools/browser-receipts.test.mjs` 新增用例。
- 已完成阶段 B：`browser-error-hints.ts` 三条可操作性 Hint；新增 `browser-element-facts.ts`（页面函数、格式化、定位读取、`Element:` 行拼接）与 `tools/browser-element-facts.test.mjs`；`browser-repl-worker.ts` 包装 Locator 动作、统计 `Input.*`；`browser-repl.ts` 按输入计数生成变更失败提示并在落库前剥离计数。
- 已完成阶段 C：`packages/cli/src/index.ts` 的 `help` 快速开始；`tools/pibrowser-cli.test.mjs` 断言。
- 已完成阶段 D：Skill 三份文档、契约文档、`external-cli.cjs` 新增场景（禁用控件点击、点击后失败、404 后台请求）；同时把该脚本里两处重放回执的断言改为包含 `replayed: true`，与工作区已有的 `replayed` 改动保持一致（改动前该断言已与实现不符）。
- 已完成验证：`pnpm test` 548 通过（3 跳过）、`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm verify:external-cli` PASS。
- 2026-12-26 提交前独立复核（接手会话）：结论可提交；采纳其建议——`claim` 分支补 `claims ?? []` 空缺省、`claim` 回执 note 区分新建与已开任务、契约补已开任务部分失败不回滚的说明、PRD §10 登记第 84 项；本页 Skill 版本与测试数同步更正（0.1.13 / 548）。
- 当前状态：已提交并归档（2026-12-26），剩余验收见页首。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-26 | 「是否已产生变更」改为陈述输入派发计数，不断言无状态变化 | 脚本可经 `page.evaluate`、`fetchPage`、导航改状态，均不经输入；契约要求结果不明时不自动重放 | 按 Playwright 文案推断「点击未发出」（依赖文案格式，且无法覆盖更早步骤） |
| 2026-12-26 | 控件事实经包装 Locator 原型动作获取 | 脚本抛错后拿不到 locator；worker 已有同类包装（`page.mouse`、导航方法） | 只给 Hint 让 Agent 再跑一次只读脚本（多一轮） |
| 2026-12-26 | 页面后台 GET 4xx 降为 warning，401/403/5xx/非 GET 保持 error；页面取消的请求只在后台 GET 时记 info，导航或非 GET 请求被取消保持 warning | 404 多为页面自身预取；会话过期与提交失败必须可见，写请求半途取消不能静默 | 全部降级（会掩盖会话过期或写失败） |
| 2026-12-26 | 失败的 Locator 动作按抛错消息关联，而不记「最后一个动作」 | 并发动作下「最后一个」可能不是抛错的那个；按错误对象的消息匹配才能描述正确控件 | 记录最后一次动作 |

## 10. 意外与发现（Surprises & Discoveries）

- 同一个请求可以先收到 404 响应、再以 `net::ERR_ABORTED` 触发 `requestfailed`，旧逻辑因此记两条 error。
- `goal.ts` 也以 `severity === "error"` 判定 `needs-review`，降级同样作用于目标模式。
- 页面函数经 Playwright 序列化后在页面执行，不能引用模块常量：首版 `readElementFacts` 引用了模块级长度上限，真机端到端报 `ReferenceError` 而单测通过。单测改为在裸 `vm` 上下文里用函数源码重建后执行，使这类问题在单测层暴露。
- 工作区已有的 `replayed: true` 改动使 `external-cli.cjs` 的两处重放断言与实现不符，本次一并对齐。
- 独立 CR（2026-12-26）发现并已修复：Hint 不应断言「动作未发出」（Playwright 可能在重试中已派发过输入）；「最后一个动作」在并发动作下会错配 `Element:` 行，改为按抛错消息关联；`aria-disabled` 属性值未脱敏；非 GET 请求被取消记 info 会掩盖写失败；`help` 示例的 heredoc 结束符缩进导致无法直接复制执行；「零输入」文案需限定到「失败前」并写明未覆盖范围。
- 复审次要项已处理：补「Hint 不含 not sent」与「heredoc 结束符顶格」两条断言；未覆盖清单补 `selectOption`、`setInputFiles`（经页面脚本改值，不发 `Input.*`）；`references/cli.md` 的 `Hint:` 行表述改为「可带」；去掉「outside of the viewport」这一不准确的隐藏成因。

## 11. 结果与复盘（Outcomes & Retrospective）

- 交付结果：动作因控件禁用或隐藏而失败时，回执 `message` 带 `Element:` 行（控件、文本、禁用/隐藏状态、`aria-describedby` / `title` 指向的文本）；Hint 按调用日志细分三种可操作性失败；变更脚本失败的末行陈述失败前是否派发过输入及其未覆盖范围；页面后台 GET 4xx 与被取消的后台 GET 请求不再抬高 `attention`，同一请求不重复入账；`pibrowser-cli help` 自带可复制的最小示例、注入名与隐式页说明、`skill install` 指引和调试端口说明。
- 验证证据：`pnpm test` 548 通过（3 跳过）；`pnpm lint`、`pnpm typecheck`、`pnpm build` 通过；`pnpm verify:external-cli` 与 `pnpm --filter @pibrowser/desktop verify:task-browser`（http-errors 场景的 issue 编码与严重级别断言）通过。
- 回写位置：`docs/reference/external-agent-cli.md`（回执 schema、严重级别、`message` 组成、`help` 契约与验证项）；`packages/cli/skill/SKILL.md`、`references/cli.md`、`references/recovery.md`（Agent 使用指引，Skill 版本 0.1.13）。
- 未验证项：未在真实站点（如 GitHub）上用真实外部 Agent 复跑；Windows 端到端未在本机运行（`external-cli.cjs` 的 `viaCli` 经 cmd.exe 管道传 stdin，待 Windows 环境确认）。
- 可复用经验：页面函数会被序列化到页面执行，单测应在裸 `vm` 上下文里用函数源码重建后运行；回执增强只陈述事实并写明未覆盖范围，不替 Agent 下结论。
