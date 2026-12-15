# 外部 Agent 接入：CLI 与 Skill 分发

- 状态：待启动（[ADR 0028](../../adr/0028-external-agent-cli.md) 为草案，待用户确认后开工；确认后本计划转「进行中」）
- 创建：2026-12-15
- 对应里程碑：MVP 迭代（外部接口；见 PRD §5 外部接入预留与架构设计外部接口章节）

## 1. 目标（Goal）

让 Codex、Claude Code、CatPaw 等任何能跑 shell 的外部 Agent，通过 `pibrowser-cli` 复用 PI 浏览器的登录态与任务隔离执行面：安装 Skill → `diagnose` 列标签 → `nodejs` 整段 Playwright JS → `receipt` 查回执 → `finish` 释放。协议「JS 进、JSON 出」，与 `~/.agents/skills` 生态互通。

## 2. 范围（Scope）

- 做：主进程回环鉴权 HTTP 控制面；`packages/cli` 可执行物（六命令）；外部任务接入既有 per-task REPL 与认领池；`~/.agents/skills/pibrowser` Skill 包与显式安装；1–2 站点 playbook 验证收益。
- 不做（一期）：MCP Server、WebMCP、create-magic-app 式自举 Skill、大规模站点 playbook 包、Windows 平台适配（macOS 先行，命令行接口设计留出兼容）。

## 3. 背景（Context）

- Tabbit 一手实测（2026-12-15，随包文件全量取证）：CLI 契约六命令、Skill 目录协议、`agents/openai.yaml`、playbook 溯源 ego-lite learnings、`.tabbit-dance-managed` 托管标记。见 `docs/research/tabbit/07-生态与扩展.md`（未随库分发）。
- 执行范式与量化依据见 [03-页面操作与执行范式](../../research/tabbit/03-页面操作与执行范式.md)。
- 运行时基础：ADR 0018（per-task REPL、requestId 幂等、回执）、ADR 0021（认领池与归属）、ADR 0003（utility process 与 MessagePort）。

## 4. 约束（Constraints）

- 外部任务不比面板本机任务多任何权限：站点名单、终点动作行为契约、认领页不可关闭全部适用。
- 控制面仅回环 + 随机端口 + 一次性 token（`0600` 文件）；不开放全局 CDP 端口。
- 主进程 thin orchestrator：HTTP 面只做监听、鉴权、转发，业务在 utility process。
- 命名遵守 ADR 0023：`pibrowser-cli`、`PI_BROWSER_*` 环境变量、`@pibrowser/cli` 包名。
- 新增顶层包 `packages/cli` 需本计划经用户确认后生效（ADR 0001 规则）。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | ADR 0028 确认与契约定稿：命令清单与参数、回执 JSON schema、错误码、token 文件路径、CLI 安装位置 | 定稿 ADR（状态改已采纳）+ PRD §10 登记 + 契约文档（`docs/reference/`） |
| B | 主进程 HTTP 控制面：随机端口、token 生成与读取、路由到既有 MessagePort；浏览器未运行 / 无 token / 错 token 的 CLI 侧错误文案 | 控制面实现 + 单测（鉴权拒绝、转发、关闭时序） |
| C | `packages/cli` 脚手架：命令解析、stdin 读 JS、JSON 输出、退出码约定、`--timeout-ms`/`--wait-ms` 预算参数 | CLI 可执行物 + 单测 |
| D | 任务生命周期打通：`diagnose/nodejs/claim/resume/receipt/finish` 映射到 REPL 任务源；外部任务与面板任务共认领池；90 秒空闲过期对外语义 | 全命令端到端 + verify 脚本 |
| E | Skill 包与安装：SKILL.md（短主文档）+ `references/{cli,recovery}.md` + `agents/openai.yaml`；`pibrowser-cli skill install` 建软链；设置页开关 | Skill 包 + 安装命令 + 单测 |
| F | 站点 playbook 试点（1–2 站点，MIT 来源带 NOTICE）与真实外部 Agent 验收、文档回写 | 验收记录 + ARCHITECTURE / PRD 回写 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | 用户确认 ADR 待确认四项 | ADR 状态改「已采纳」 |
| B | 单测：401 无 token / 错 token；跨进程转发回执一致；主进程崩溃时 CLI 收到明确错误 | 全绿 |
| C | 单测：参数、stdin、退出码（0 成功 / 业务失败 / 传输失败区分） | 全绿 |
| D | `apps/desktop/verify/` 新增 external-cli 脚本：起浏览器 → CLI 全链路六命令 → 认领冲突（外部任务认领后面板任务不可再认领同页） | 脚本可重复执行、全绿 |
| E | 单测软链创建与卸载；真实 Codex 或 CatPaw 宿主发现 Skill | 软链落 `~/.agents/skills/pibrowser` |
| F | 真实外部 Agent（Codex / CatPaw）手工跑通「装 Skill → finish 全链路」；对照 Tabbit 同任务 token 消耗可选 | 验收记录登记本计划 |

## 7. 风险（Risks）

- token 文件泄露 → 本机任意进程可驱动浏览器与登录态。缓解：`0600`、随机端口、仅回环；后续可评估 token 绑定调用进程。
- 外部任务与面板任务并发认领 / 与用户手动操作同页的竞争，UI 可见性不足会让用户不知浏览器被外部 Agent 占用。
- 主进程职责膨胀（HTTP 面长出业务逻辑）——评审重点盯 thin orchestrator 边界。
- CLI 与浏览器生命周期错位（浏览器重启后 token 与端口全变，进行中的 CLI 命令需明确报错而非挂起）。

## 8. 进展（Progress）

- 已完成：Tabbit 一手取证（随包 Skill 全量、CLI 契约、playbook 溯源）并回写 07 号调研；ADR 0028 草案与本文档起草。
- 当前状态：等待用户确认 ADR 0028（含四个待确认项）。
- 下一步：确认后阶段 A 开工。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-15 | 走 CLI+Skill 路线而非 MCP 先行 | Tabbit 官方工程文章选型 + 整段 JS 范式匹配 | MCP Server（保留为后续通道） |
| 2026-12-15 | 执行运行时复用 ADR 0018，不新建路径 | 外部任务与面板任务同权限、同认领池 | 独立外部执行运行时（第二套路径，落选） |
| 2026-12-15 | Skill 显式安装，不自动铺宿主目录 | Tabbit 静默抢占的社区抱怨 | Tabbit 式自动安装（落选） |

## 10. 意外与发现（Surprises & Discoveries）

- Tabbit playbook 的 google/github/x-com 三站包改编自 ego-lite `skills/ego-browser/learnings/`（MIT，NOTICE 溯源）——PIB 做 playbook 可同源参考，且 ego-lite 仓库本地就有。
- Tabbit 随包 Skill 带 `.tabbit-dance-managed` 托管标记并在 SKILL.md 首段声明「应用更新会整体替换、勿手改」——PIB 的 Skill 包应同样标记应用管理。

## 11. 结果与复盘（Outcomes & Retrospective）

未开始；结项时回写 `ARCHITECTURE.md`（新包与控制面）、`docs/adr/`（0028 定稿）、PRD §10 与 `docs/reference/`（CLI 契约速查）。
