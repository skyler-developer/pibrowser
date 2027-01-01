# 0028. 外部 Agent 接入：CLI + Skill 分发

- 状态：已采纳（2026-12-15 用户确认对齐 Tabbit 形态；已登记 PRD §10 第 52 项）
- 日期：2026-12-15
- 关联：[ADR 0003](0003-playwright-cdp-utility-process.md)（通道与进程模型不变）、[ADR 0018](0018-local-mode-repl.md)（执行运行时复用）、[ADR 0021](0021-tab-inventory-and-claim.md)（认领与归属复用）、[ADR 0023](0023-unified-pibrowser-identifier.md)（命名）、[ADR 0009–0011](0009-external-plugins.md)（插件优先边界，一期不做项的依据）；调研依据：[生态与扩展](../research/tabbit/07-生态与扩展.md)、[执行范式调研](../research/tabbit/03-页面操作与执行范式.md)

## 背景

PIB 当前只有面板内两条执行路径：对话模式单 `browser` 工具（ADR 0024）与本机模式 per-task REPL（ADR 0018）。外部 Agent——Codex、Claude Code、CatPaw、Cursor 等任何能跑 shell 的宿主——没有接入面：它们无法复用 PIB 的登录态与任务隔离执行能力。

Tabbit 2.0.47/2.0.50 随包一手实测（已回写 07 号调研）给出了成熟样板：

- `tabbit-cli` 统一入口，协议「JS 进、JSON 出」：`diagnose`（标签清单与归属 available/claimed/owned）、`nodejs --task --request-id --claim tab:ID`（stdin 整段 Playwright JS）、`claim`、`resume`、`receipt --wait-ms`（回执轮询）、`finish`。
- 随包 Skill 按 `~/.agents/skills` 用户级协议分发（与 Codex / CatPaw / Claude Code / ego-browser 互通），SKILL.md 分层文档 + `agents/openai.yaml` 宿主元数据 + 站点 playbooks。
- 控制面：用户数据目录 `LocalAgent/endpoint.json`（0600）记录随机 unix socket 地址 + 一次性 token + browserPid + generation；早期 2.0.45 版本为回环 59041 HTTP，现行已收敛为 unix socket。
- 自举 Skill（create-magic-app）教 Agent 造本机应用。

官方工程文章对比过 CLI+Skill / MCP / 浏览器扩展三条路线后选 CLI：整段 JS 范式贴合 code-mode，MCP 工具 schema 膨胀且需长驻连接。本仓库架构设计亦预留「CLI 与 MCP Server」两个外部接口，本决策落第一条。

## 决策

1. **对外入口是 `pibrowser-cli`（可执行物）+ 主进程 unix socket 控制面**，对齐 Tabbit 现行形态。命名按 ADR 0023 词干；环境变量走 `PI_BROWSER_` 前缀。主进程启动时在随机临时目录创建 socket（0700 目录），端点元数据写用户数据目录 `LocalAgent/endpoint.json`（0600）：socket 地址、browserPid、generation、token、transport、version，每次启动重新生成，CLI 按固定路径读取后经 Bearer/等价 token 鉴权，无 token 一律拒绝。Windows 用每次启动随机命名的 named pipe（2026-12-24 已落地，见更新记录）。**不开放全局 CDP 调试端口给外部**（ADR 0003 的端口仅供 utility process 内部连接）。浏览器未运行 / endpoint.json 缺失时 CLI 报错并指引启动 PI 浏览器（对齐 Tabbit `Cannot launch Tabbit Browser` 语义）。

2. **协议「JS 进、JSON 出」，命令集对齐 Tabbit 语义**：`diagnose` / `nodejs --task NAME --effect read|mutate [--request-id ID] [--claim tab:ID]` / `claim` / `resume` / `receipt --task --request-id [--wait-ms]` / `finish`。最终命令名实现期可收敛，语义保留：标签清单与归属、stdin 整段 JS、回执轮询、释放现场。结构化回执（`ok/queued/running/error/uncertain`、`issues/outcome`；错误不单设 `nextAction` 字段，下一步提示写在 `message` 里，2026-12-20 修订，见 [外部 Agent CLI 契约](../reference/external-agent-cli.md)）按 ADR 0018 的 2026-12-08 修订直接对外。`nodejs` 帧必须显式声明 `effect`（2026-12-20 收紧：省略即拒绝，不再按 request-id 推断）。`finish --discard` 已删除（2026-12-20）：从未实现、无用户依赖；丢弃范围若将来定案，新增字段回写本条。

3. **执行运行时复用 ADR 0018 的 per-task REPL，不新建执行路径**。外部 CLI 任务与面板本机任务是同一运行时的两种调用方（面板 / 外部 CLI）；requestId 幂等、回执落盘、空闲超时销毁、终点动作行为契约、站点名单对本任务全部适用。**外部任务不比面板本机任务多任何权限**。

4. **页面归属复用 ADR 0021**：`diagnose` 列出当前窗口全部标签页（是否可认领及原因），输出含 `tasks`（已开 CLI 任务名数组；owned/claimed/idle 细分尚未提供，列为契约文档的已知限制；2026-12-20 修订）；CLI 任务与面板任务共用同一认领池，一个标签页同一时间只归一个任务；认领即转移所有权——认领期间任务可以关闭认领页且关闭真正生效（2026-12-30 修订，见 ADR 0021 决策 3），关闭时机由提示词约束（仅在用户明确要求关闭该标签页时），用户导航即归还；`finish` 与 90 秒空闲自动结束照旧只释放、不关闭。多实例选择（Tabbit 的 `TABBIT_PLAYWRIGHT_INSTANCE` 等价物）一期不做，PIB 单实例。

5. **Skill 分发按 `~/.agents/skills/pibrowser` 用户级协议**：SKILL.md 主文档保持短 + `references/` 分层按需读；文件由应用托管，版本更新整体替换（同 Tabbit `.tabbit-dance-managed` 思路，标记「应用管理、勿手改」）。**控制面开关与 Skill 安装分开**：设置页开关只管控制面启停与启动器刷新，**安装版默认开**（2026-12-28 用户确认；未打包的开发与验收运行默认关，避免临时 profile 把开发态启动器写进用户真实的 `~/.local/bin`；已保存的开关值一律优先，不做存量迁移）；Skill 包仍由 `pibrowser-cli skill install` 显式安装（复制+整体替换，带托管标记）；不做 25 类宿主自动探测、不默认抢占外部 Agent 的浏览器默认路径（Tabbit 的社区抱怨点，明确不采纳）。

6. **落点与分发**：CLI 构建源码在新顶层包 `packages/cli`（按 ADR 0001 的「新增顶层包先确认」规则，本 ADR 一并确认）；产物随 App 分发，安装时写 `~/.local/bin/pibrowser-cli`（对齐 Tabbit 的 `~/.local/bin/tabbit-cli`；Tabbit 无仓库级对应物，`packages/cli` 是 PIB 的 monorepo 内部组织，分发形态对齐 Tabbit）。控制面归 `apps/desktop` 主进程——职责限于监听、鉴权、转发到既有 MessagePort，业务逻辑在 utility process，不破 thin orchestrator 边界。

7. **外部任务的面板呈现对齐 Tabbit：任务组 + 机器可读 diagnose，不做任务列表条目**。外部任务新开或认领的标签页是真实标签页，按 PRD §10 第 47 项进入「任务：…」任务组（任务名充当会话名，2026-12-28 用户确认自动入组并落地，B-075；结果页按任务名保留，同名单任务重开时复用，ADR 0019 语义）；面板不增设外部任务列表条目，外部任务状态对 Agent 走 `diagnose` 的 `tasks` 字段（对齐 Tabbit：面板上无 CLI 任务的专属呈现，标签组即可视化容器）。

8. **一期不做**：create-magic-app 式自举 Skill（与插件优先 ADR 0009–0011 的关系另议）；WebMCP；大规模站点 playbook 包（先 1–2 站点验证收益，MIT 来源须带 NOTICE 溯源，可参考 ego-lite learnings——Tabbit 亦有同源先例）；MCP Server（架构预留，需求出现时另立 ADR）。

## 备选方案

**MCP Server 先行**：宿主接入面广、协议标准化；但工具 schema 膨胀、长驻连接、与「整段 JS + 中间态留运行时」范式不匹配（Tabbit 官方工程文章同结论）。落选，保留为后续通道。

**直接暴露 CDP 调试端口给外部 Agent**：零新代码，但把全浏览器控制面交给同机任意进程，且失去任务隔离、认领、回执与行为契约。与 ADR 0003 已知风险的方向相反。落选。

**回环 HTTP 控制面（随机端口 + token）**：跨平台直观；但弱于 unix socket 的文件系统 ACL，且 Tabbit 自身已从 2.0.45 回环 HTTP 演进到 2.0.50 unix socket——对齐现行形态。落选（Windows 已按此模型落地为随机命名 named pipe，见更新记录）。

**CLI 直连 utility process**：少一跳转发；但 utility process 生命周期随面板会话、没有独立鉴权层，浏览器无面板会话时外部任务无处落地。落选。

**Skill 随安装自动铺到全部宿主目录**（Tabbit 式）：发现率最高；但静默抢占外部 Agent 的默认浏览器路径是侵入性行为。落选，改为显式安装。

**面板为外部任务设任务列表条目**：可见性最强；但 Tabbit 实测无此形态，任务组 + 标签条已承载可视化，多一份列表条目与「会话归属标签页」模型（PRD §10 第 34 项）冲突。落选。

## 后果

- 正面：任何能跑 shell 的 Agent 可复用 PIB 的登录态浏览器执行面；与 Codex / CatPaw / Claude Code / ego-lite 生态同协议互通（`~/.agents/skills` 公共目录）；面板与外部任务共享运行时与认领池，无第二套浏览器执行路径需要维护。
- 代价：主进程新增 socket 监听（需守住只转发不处理的边界）；`packages/cli` 是新的顶层包（本次确认）；`~/.local/bin` 写入与 endpoint.json 成为新的本机攻击面——缓解为 0600 + 0700 随机目录 + 每次启动轮换 token + 拒绝跨用户读取。2026-12-28 起安装版默认开启，该攻击面与启动器写入成为默认态（用户确认接受），关闭开关只停控制面、启动器保留。
- 后续关注：外部任务与用户手动操作同一认领页的竞争；CLI 任务的空闲过期与面板任务死线参数是否共用一套预算；浏览器重启后 endpoint.json 轮换，进行中的 CLI 命令需明确报错而非挂起。
- 已确认项（2026-12-15，用户拍板对齐 Tabbit）：① `packages/cli` 落点（Tabbit 无对应物，构建源码在 packages/cli、产物随 App 分发）；② token 文件为用户数据目录 `LocalAgent/endpoint.json`（0600，含随机 unix socket 地址 + token，每次启动轮换）；③ CLI 安装到 `~/.local/bin/pibrowser-cli`；④ 面板呈现为任务组，不做任务列表条目。

## 验证

见 ExecPlan（`docs/exec-plan/active/2026-12-15-external-agent-cli.md`）：单测与 `verify` 脚本覆盖控制面鉴权与命令语义；真实外部 Agent（Codex 或 CatPaw）手工跑通「装 Skill → diagnose → nodejs → receipt → finish」全链路后回写。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-15 | 草案起草；四项待确认项（packages/cli 落点、token 文件、CLI 安装位置、面板呈现）经本机 Tabbit 2.0.50 实测定稿对齐：endpoint.json（unix socket + token）、`~/.local/bin`、任务组呈现、无任务列表条目；控制面由回环 HTTP 修订为 unix socket（对齐 Tabbit 现行形态）；状态改「已采纳」并登记 PRD §10 第 52 项 |
| 2026-12-15 | 实现补充（阶段 A–E 落地）：控制面按设置页开关（`externalAgentCli`，默认关）启停；Skill 安装为复制+整体替换（非软链）加 `.pibrowser-managed` 标记，独立走 `pibrowser-cli skill install`；CLI 任务认领用户标签页经脚本内 `claimTab`（与面板同路径）；CLI 任务 id 用负数空间隔离；阶段 F 真实外部 Agent 验收待做 |
| 2026-12-18 | 明确 `finish --discard` 现状：未实现，控制面收到即报错（不做静默空操作），丢弃范围待定案；阶段 F 真实外部 Agent 验收已 10/10 通过（见 ExecPlan） |
| 2026-12-20 | 修订决策 2、4 的回执与 diagnose 表述，以 [外部 Agent CLI 契约](../reference/external-agent-cli.md) 为准：回执不单设 `nextAction` 字段，下一步提示写在 `message` 里；`diagnose` 的 `tasks` 为已开 CLI 任务名数组，owned/claimed/idle 细分尚未提供 |
| 2026-12-20 | `nodejs` 帧必须显式声明 `effect`（省略即拒绝，不再按 request-id 推断）；删除从未实现的 `finish --discard` 标志 |
| 2026-12-24 | Windows 适配落地：控制面在 Windows 使用每次启动随机命名的 named pipe（`endpoint.json` 的 `transport` 为 `"named_pipe"`，无临时目录）；启动器为 `~/.local/bin/pibrowser-cli.cmd`（UTF-8 批处理，保留调用方代码页，`%*` 转发参数）；CLI 的 `defaultUserData()` 按平台解析（Windows 为 `%APPDATA%\PI 浏览器`） |
| 2026-12-26 | `--claim tab:<id>` 真正生效：任务未开时先校验并预约这些标签页再建页，认领成功即不再开隐式首页（首个被认领标签页即 `page`），全部认领在 worker 连接时失败才补开；任一标签页不可认领则整条命令以退出码 1 拒绝，任务与页面都不创建；已开任务上的 `--claim` 立即认领。任务结束时关闭从未离开空白文档的任务页（隐式首页、首次导航未提交、`context.newPage()` 后未导航），其余页面一律留给用户。契约细节见 [外部 Agent CLI 契约](../reference/external-agent-cli.md) |
| 2026-12-28 | 开关默认值改为安装版默认开（用户确认）：`DEFAULT_SETTINGS.externalAgentCli` 为 `true`，读取按「已保存的布尔值优先、缺省取默认」，不做存量迁移（已保存 `false` 的 profile 保持关闭）；未打包运行（`pnpm dev`、验收脚本、评测 harness）默认仍关，避免临时 profile 启动控制面并把开发态启动器覆盖到用户真实的 `~/.local/bin/pibrowser-cli`；Skill 安装仍显式（`pibrowser-cli skill install`）。默认开启的两项后果——每次启动写/刷新 `~/.local/bin/pibrowser-cli`（Windows 为 `.cmd`，带托管标记、不覆盖用户自建文件）与常驻只监听本机的控制面（unix socket / 命名管道 + 每次启动轮换的令牌，同一用户下的进程可凭令牌驱动浏览器）——设置页该行已逐项写明；关闭开关只停控制面、启动器保留 |
| 2026-12-28 | B-075 落地（用户确认自动入组）：`openCliTask()` 以任务名作 `TaskBrowser` 的 conversation——隐式页、新页与弹窗进入「任务：<任务名>」组，组名在任务结束后仍可解析（AgentProcess 记录 `groupedCliTasks`）；结果页按任务名保留（ADR 0019 语义），同名单任务重开时复用；PRD §10 第 52 项与 ARCHITECTURE 的待决策标注移除，`verify:external-cli` 增入组与结组后断言 |
| 2026-12-30 | 决策 4 随 ADR 0021 决策 3 修订：认领即转移所有权，认领期间任务可关闭认领页且关闭真正生效（此前只能交还，导致任务自己开的页面在任务结束后再也关不掉）；关闭时机由提示词约束（仅在用户明确要求关闭该标签页时），`finish` 与 90 秒空闲自动结束照旧只释放；Skill 与 `help` 补 `tabList()` 的返回形状（`{ tabs: [...] }`）与认领页关闭规则；`verify:external-cli` 增「认领页可被脚本关闭且回执记录」的断言 |
| 2027-01-01 | 通用 MCP 客户端需求出现，另立 [ADR 0044](0044-external-mcp-server.md)：经 `pibrowser-cli mcp` 提供标准 stdio MCP，复用本 ADR 的控制面与任务权限，不新增 HTTP 监听；原「一期不做 MCP Server」仅保留为当时范围记录 |
