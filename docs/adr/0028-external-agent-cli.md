# 0028. 外部 Agent 接入：CLI + Skill 分发

- 状态：草案（待用户确认；确认后改「已采纳」并登记 PRD §10）
- 日期：2026-12-15
- 关联：[ADR 0003](0003-playwright-cdp-utility-process.md)（通道与进程模型不变）、[ADR 0018](0018-local-mode-repl.md)（执行运行时复用）、[ADR 0021](0021-tab-inventory-and-claim.md)（认领与归属复用）、[ADR 0023](0023-unified-pibrowser-identifier.md)（命名）、[ADR 0009–0011](0009-external-plugins.md)（插件优先边界，一期不做项的依据）；调研依据：Tabbit 生态与扩展调研 `docs/research/tabbit/07-生态与扩展.md`（未随库分发）、[执行范式调研](../research/tabbit/03-页面操作与执行范式.md)

## 背景

PIB 当前只有面板内两条执行路径：对话模式单 `browser` 工具（ADR 0024）与本机模式 per-task REPL（ADR 0018）。外部 Agent——Codex、Claude Code、CatPaw、Cursor 等任何能跑 shell 的宿主——没有接入面：它们无法复用 PIB 的登录态与任务隔离执行能力。

Tabbit 2.0.47 随包一手实测（已回写上述生态与扩展调研）给出了成熟样板：

- `tabbit-cli` 统一入口，协议「JS 进、JSON 出」：`diagnose`（标签清单与归属 available/claimed/owned）、`nodejs --task --request-id --claim tab:ID`（stdin 整段 Playwright JS）、`claim`、`resume`、`receipt --wait-ms`（回执轮询）、`finish`。
- 随包 Skill 按 `~/.agents/skills` 用户级协议分发（与 Codex / CatPaw / Claude Code / ego-browser 互通），SKILL.md 分层文档 + `agents/openai.yaml` 宿主元数据 + 站点 playbooks。
- 回环鉴权 HTTP API（127.0.0.1:59041，401）作控制面；执行运行时在浏览器侧。
- 自举 Skill（create-magic-app）教 Agent 造本机应用。

官方工程文章对比过 CLI+Skill / MCP / 浏览器扩展三条路线后选 CLI：整段 JS 范式贴合 code-mode，MCP 工具 schema 膨胀且需长驻连接。本仓库架构设计亦预留「CLI 与 MCP Server」两个外部接口，本决策落第一条。

## 决策

1. **对外入口是 `pibrowser-cli`（可执行物）+ 主进程回环 HTTP 控制面**。命名按 ADR 0023 词干；环境变量走 `PI_BROWSER_` 前缀（如 `PI_BROWSER_CLI_TOKEN`）。控制面仅绑 `127.0.0.1`、启动时随机端口、每次启动生成一次性 token（用户数据目录下 `0600` 权限文件），CLI 携带 Bearer 鉴权，无 token 一律 401。浏览器未运行时 CLI 报错并指引启动 PI 浏览器。**不开放全局 CDP 调试端口给外部**（ADR 0003 的端口仅供 utility process 内部连接）。

2. **协议「JS 进、JSON 出」，命令集对齐 Tabbit 语义**：`diagnose` / `nodejs --task NAME [--request-id ID] [--claim tab:ID]` / `claim` / `resume` / `receipt --task --request-id [--wait-ms]` / `finish [--discard]`。最终命令名实现期可收敛，语义保留：标签清单与归属、stdin 整段 JS、回执轮询、释放现场。结构化回执（`ok/queued/running/error/uncertain`、`issues/outcome`、错误带 `nextAction`）按 ADR 0018 的 2026-12-08 修订直接对外。

3. **执行运行时复用 ADR 0018 的 per-task REPL，不新建执行路径**。外部 CLI 任务与面板本机任务是同一运行时的两种调用方（面板 / 外部 CLI）；requestId 幂等、回执落盘、空闲超时销毁、终点动作行为契约、站点名单对本任务全部适用。**外部任务不比面板本机任务多任何权限**。

4. **页面归属复用 ADR 0021**：`diagnose` 列出当前窗口全部标签页（是否可认领及原因）；CLI 任务与面板任务共用同一认领池，一个标签页同一时间只归一个任务；认领页不可关闭、用户导航即归还。外部任务占用的标签页在面板 UI 中可见（可见形态为待确认项）。

5. **Skill 分发按 `~/.agents/skills/pibrowser` 用户级协议**：SKILL.md 主文档保持短 + `references/` 分层按需读；文件由应用托管，版本更新整体替换（同 Tabbit `.tabbit-dance-managed` 思路）。**安装是显式动作**：设置页开关或 `pibrowser-cli skill install` 触发软链；不做 25 类宿主自动探测、不默认抢占外部 Agent 的浏览器默认路径（Tabbit 的社区抱怨点，明确不采纳）。

6. **落点**：CLI 可执行物放新顶层包 `packages/cli`（按 ADR 0001 的「新增顶层包先确认」规则，本 ADR 一并确认）；HTTP 控制面归 `apps/desktop` 主进程——职责限于监听、鉴权、转发到既有 MessagePort，业务逻辑在 utility process，不破 thin orchestrator 边界。

7. **一期不做**：create-magic-app 式自举 Skill（与插件优先 ADR 0009–0011 的关系另议）；WebMCP；大规模站点 playbook 包（先 1–2 站点验证收益，MIT 来源须带 NOTICE 溯源，可参考 ego-lite learnings——Tabbit 亦有同源先例）；MCP Server（架构预留，需求出现时另立 ADR）。

## 备选方案

**MCP Server 先行**：宿主接入面广、协议标准化；但工具 schema 膨胀、长驻连接、与「整段 JS + 中间态留运行时」范式不匹配（Tabbit 官方工程文章同结论）。落选，保留为后续通道。

**直接暴露 CDP 调试端口给外部 Agent**：零新代码，但把全浏览器控制面交给同机任意进程，且失去任务隔离、认领、回执与行为契约。与 ADR 0003 已知风险的方向相反。落选。

**CLI 直连 utility process**：少一跳转发；但 utility process 生命周期随面板会话、没有独立鉴权层，浏览器无面板会话时外部任务无处落地。落选。

**Skill 随安装自动铺到全部宿主目录**（Tabbit 式）：发现率最高；但静默抢占外部 Agent 的默认浏览器路径是侵入性行为。落选，改为显式安装。

## 后果

- 正面：任何能跑 shell 的 Agent 可复用 PIB 的登录态浏览器执行面；与 Codex / CatPaw / Claude Code / ego-lite 生态同协议互通（`~/.agents/skills` 公共目录）；面板与外部任务共享运行时与认领池，无第二套浏览器执行路径需要维护。
- 代价：主进程新增 HTTP 监听（需守住只转发不处理的边界）；`packages/cli` 是第八个顶层包（本次确认）；token 文件成为新的本机攻击面——持有 token 的本机进程可驱动浏览器与登录态，缓解为 `0600` + 随机端口 + 仅回环 + 拒绝跨用户读取。
- 后续关注：面板 UI 中外部任务的可见性与打断能力；外部任务与用户手动操作同一认领页的竞争；CLI 任务的 90 秒空闲过期与面板任务死线参数是否共用一套预算。
- 待用户确认项：① `packages/cli` 落点（决策 6）；② token 文件名与路径；③ CLI 安装位置（随 App 写 `~/.local/bin`，或只提供 `npx`/路径调用）；④ 面板中外部任务的呈现（列表条目 / 仅标签页标记）。

## 验证

见 ExecPlan（`docs/exec-plan/active/2026-12-15-external-agent-cli.md`）：单测与 `verify` 脚本覆盖控制面鉴权与命令语义；真实外部 Agent（Codex 或 CatPaw）手工跑通「装 Skill → diagnose → nodejs → receipt → finish」全链路后回写。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-15 | 草案起草；待用户确认后采纳并登记 PRD §10 |
