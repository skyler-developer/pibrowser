# 外部 Agent 接入：CLI 与 Skill 分发

- 状态：进行中（验收收口：A–F 全部落地，真机验收 10/10 pass；`~/.local/bin` 启动器安装已补齐；余项见 §12 待办遗留——Codex 真宿主联跑）
- 创建：2026-12-15
- 对应里程碑：MVP 迭代（外部接口；见 PRD §5 外部接入预留与架构设计外部接口章节）

## 1. 目标（Goal）

让 Codex、Claude Code、CatPaw 等任何能跑 shell 的外部 Agent，通过 `pibrowser-cli` 复用 PI 浏览器的登录态与任务隔离执行面：安装 Skill → `diagnose` 列标签 → `nodejs` 整段 Playwright JS → `receipt` 查回执 → `finish` 释放。协议「JS 进、JSON 出」，与 `~/.agents/skills` 生态互通。

## 2. 范围（Scope）

- 做：主进程 unix socket 鉴权控制面（用户数据目录 `LocalAgent/endpoint.json`，随机 socket 路径 + 每次启动轮换的 token；§4 已定稿为非回环 HTTP）；`packages/cli` 可执行物（六命令，另增 `skill install/uninstall`）；外部任务接入既有 per-task REPL 与认领池；`~/.agents/skills/pibrowser` Skill 包与显式安装（复制安装，不建软链）；1–2 站点 playbook 验证收益。
- 不做（一期）：MCP Server、WebMCP、create-magic-app 式自举 Skill、大规模站点 playbook 包、~~Windows 平台适配~~（2026-12-24 已补控面 named pipe 与 `.cmd` 启动器，见 §13）。

## 3. 背景（Context）

- Tabbit 随包实测（2026-12-15）：CLI 契约六命令、Skill 目录协议、`agents/openai.yaml`、playbook 许可来源和 `.tabbit-dance-managed` 托管标记。见 [生态与扩展](../../research/tabbit/07-生态与扩展.md)。
- 执行范式与量化依据见 [03-页面操作与执行范式](../../research/tabbit/03-页面操作与执行范式.md)。
- 运行时基础：ADR 0018（per-task REPL、requestId 幂等、回执）、ADR 0021（认领池与归属）、ADR 0003（utility process 与 MessagePort）。

## 4. 约束（Constraints）

- 外部任务不比面板本机任务多任何权限：站点名单、终点动作行为契约、认领页规则全部适用（认领页可被任务关闭，2026-12-30 随 ADR 0021 决策 3 修订）。
- 控制面不开放全局 CDP 端口；传输与凭据按 2026-12-15 定稿执行（见下一条）。
- 2026-12-15 定稿对齐 Tabbit 2.0.50：控制面改为随机 unix socket（`0700` 目录）+ 用户数据目录 `LocalAgent/endpoint.json`（`0600`：地址 / browserPid / generation / token / transport / version，每次启动轮换）；CLI 安装到 `~/.local/bin/pibrowser-cli`；外部任务在面板以任务组呈现（PRD §10 第 47 项），不设任务列表条目。
- 主进程 thin orchestrator：控制面只做监听、鉴权、转发，业务在 utility process。
- 命名遵守 ADR 0023：`pibrowser-cli`、`PI_BROWSER_*` 环境变量、`@pibrowser/cli` 包名。
- 新增顶层包 `packages/cli` 需本计划经用户确认后生效（ADR 0001 规则）。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | ADR 0028 确认与契约定稿：命令清单与参数、回执 JSON schema、错误码、token 文件路径、CLI 安装位置 | 定稿 ADR（状态改已采纳）+ PRD §10 登记 + 契约文档（`docs/reference/`）——已完成 |
| B | 主进程控制面：随机 unix socket 监听、endpoint.json 生成与轮换、token 校验、路由到既有 MessagePort；浏览器未运行 / 无 endpoint / 错 token 的 CLI 侧错误文案 | 控制面实现 + 单测（鉴权拒绝、转发、关闭时序） |
| C | `packages/cli` 脚手架：命令解析、stdin 读 JS、JSON 输出、退出码约定、`--timeout-ms`/`--wait-ms` 预算参数 | CLI 可执行物 + 单测 |
| D | 任务生命周期打通：`diagnose/nodejs/claim/resume/receipt/finish` 映射到 REPL 任务源；外部任务与面板任务共认领池；90 秒空闲过期对外语义 | 全命令端到端 + verify 脚本 |
| E | Skill 包与安装：SKILL.md（短主文档）+ `references/{cli,recovery}.md` + `agents/openai.yaml`；`pibrowser-cli skill install` 复制安装到 `~/.agents/skills/pibrowser`（整体替换 + `.pibrowser-managed` 标记）；设置页开关 | Skill 包 + 安装命令 + 单测 |
| F | 站点 playbook 试点（1–2 站点，MIT 来源带 NOTICE）与真实外部 Agent 验收、文档回写 | 验收记录 + ARCHITECTURE / PRD 回写 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | 用户确认 ADR 待确认四项 | ADR 状态改「已采纳」 |
| B | 单测：无 endpoint / 错 token 拒绝；跨进程转发回执一致；主进程崩溃时 CLI 收到明确错误 | 全绿 |
| C | 单测：参数、stdin、退出码（0 成功 / 业务失败 / 传输失败区分） | 全绿 |
| D | `apps/desktop/verify/` 新增 external-cli 脚本：起浏览器 → CLI 全链路六命令 → 认领冲突（外部任务认领后面板任务不可再认领同页） | 脚本可重复执行、全绿 |
| E | 单测复制安装、整体替换与卸载（拒绝删非托管同名目录）；真实 Codex 或 CatPaw 宿主发现 Skill | 安装落 `~/.agents/skills/pibrowser` |
| F | 真实外部 Agent（Codex / CatPaw）手工跑通「装 Skill → finish 全链路」；对照 Tabbit 同任务 token 消耗可选 | 验收记录登记本计划 |

## 7. 风险（Risks）

- token / socket 凭据泄露 → 本机任意进程可驱动浏览器与登录态。缓解：`0600` endpoint 文件、`0700` 随机 socket 目录、每次启动轮换；后续可评估 token 绑定调用进程。
- 外部任务与面板任务并发认领 / 与用户手动操作同页的竞争，UI 可见性不足会让用户不知浏览器被外部 Agent 占用。
- 主进程职责膨胀（控制面长出业务逻辑）——评审重点盯 thin orchestrator 边界。
- CLI 与浏览器生命周期错位（浏览器重启后 socket 与 token 全变，进行中的 CLI 命令需明确报错而非挂起）。

## 8. 进展（Progress）

- 已完成：阶段 A–F 全部落地；真机验收（两轮子代理外部 Agent 实跑，复验 10/10 pass，含 implicit page 修复）完成。
- 当前状态：功能与验收收口；余项见「待办遗留」（Codex 真宿主联跑）。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-15 | 走 CLI+Skill 路线而非 MCP 先行 | Tabbit 官方工程文章选型 + 整段 JS 范式匹配 | MCP Server（保留为后续通道） |
| 2026-12-15 | 执行运行时复用 ADR 0018，不新建路径 | 外部任务与面板任务同权限、同认领池 | 独立外部执行运行时（第二套路径，落选） |
| 2026-12-15 | Skill 显式安装，不自动铺宿主目录 | Tabbit 静默抢占的社区抱怨 | Tabbit 式自动安装（落选） |
| 2026-12-15 | 控制面为随机 unix socket + endpoint.json（0600），非回环 HTTP | Tabbit 2.0.50 实测现行形态（0700 临时目录 socket + token 文件）；2.0.45 曾用回环 59041 | 回环 HTTP + 随机端口（落选，Windows 期用 named pipe） |
| 2026-12-15 | CLI 安装 `~/.local/bin/pibrowser-cli`，产物随 App 分发 | Tabbit 同位安装 `~/.local/bin/tabbit-cli`（实机证据） | 仅 npx / 路径调用（落选） |
| 2026-12-15 | 外部任务面板呈现 = 任务组，不设任务列表条目 | Tabbit 无 CLI 任务专属面板形态，任务组即可视化容器；PIB PRD §10 第 47 项已建任务组机制 | 任务列表条目（落选，与「会话归属标签页」模型冲突） |

## 10. 意外与发现（Surprises & Discoveries）

- Tabbit playbook 的 google/github/x-com 三站包改编自 ego-lite `skills/ego-browser/learnings/`（MIT，NOTICE 溯源）——PIB 做 playbook 可同源参考，且 ego-lite 仓库本地就有。
- Tabbit 随包 Skill 带 `.tabbit-dance-managed` 托管标记并在 SKILL.md 首段声明「应用更新会整体替换、勿手改」——PIB 的 Skill 包应同样标记应用管理。

## 11. 实现登记（阶段 A–E，2026-12-15）

- 契约文档：`docs/reference/external-agent-cli.md`（命令集、回执 schema、错误/退出码、行为契约、Skill 包形态、验证入口）。
- 协议（`packages/agent-core/src/cli-protocol.ts`，包内导出为 `@pibrowser/agent-core/cli`）：CliFrame 判别联合、CliErrorName、退出码映射、claim/task 校验、endpoint.json 读取；Electron-free。
- 控制面（`apps/desktop/src/main/cli-service.ts` + `cli-endpoint.ts` + `cli-validate.ts`）：随机 unix socket（0700 临时目录）、hello/token 鉴权、NDJSON 帧、参数预校验、delegate 路由；endpoint.json（0600，启动轮换）写/删在 desktop 本地（不导入 agent-core 值，守 ADR 0003 lint 边界）。按设置开关 `externalAgentCli`（安装版默认开，未打包运行默认关，已保存值优先）启停，设置保存即时同步。
- 任务接线（阶段 D）：worker 新增 `cli.task / cli.task.run / cli.task.query / cli.task.inventory / cli.task.finish` 五消息（`replays` map 复用，负数 id 空间与 prompt 隔离，taskDir 先建目录）；宿主侧 AgentProcess 新增 `openCliTask / runCliTask / cliInventory / cliQuery / finishCliTask / cliTabList / cliTaskNames`（`CliCallRegistry` 按 host 分配的 `callId` 路由帧应答、支持同任务并发帧、退出时 journal 入 orphan 结算；worker 分支同步异常转 error 回执）；`cli-bridge.ts` 六命令映射（nodejs 复用已开任务、effect 必须显式声明（2026-12-20 起省略即拒绝，不再按 request-id 推断）、finish 后业务拒绝）；CLI 任务回执目录 `cli-tasks/<任务名>/`。
- CLI（`packages/cli`，第八个顶层包）：parseArgs（可重复 --claim、skill install/uninstall；`--discard` 已于 2026-12-20 删除）、loadEndpoint（MISSING/STALE 友好错误）、NDJSON 客户端、退出码 0/1/2、`bin/pibrowser-cli.mjs` 入口、`PI_BROWSER_USER_DATA` 覆盖。根 tsconfig references 已登记。
- Skill 包（阶段 E）：`packages/cli/skill/`（SKILL.md 主文档 + `references/{cli,recovery}.md` + `agents/openai.yaml`）；`skill-install.ts` 复制安装 + 整体替换 + `.pibrowser-managed` 标记，卸载拒绝删非托管同名目录，不扫宿主不铺默认路径；设置页「AI 与 Agent → Agent」区新增开关行（i18n 双语）。
- 测试：`tools/cli-service.test.mjs`（9）、`tools/cli-protocol.test.mjs`（6）、`tools/pibrowser-cli.test.mjs`（11）、`tools/cli-task.test.mjs`（3）、`tools/cli-skill.test.mjs`（5）、`tools/browser-error-hints.test.mjs`（4）；ts-resolve 增加 `@pibrowser/agent-core/cli` 重定向（测试树无 dist）。
- 验证：`pnpm tsc -b` 0 错、`pnpm --filter @pibrowser/desktop typecheck` 0 错、`pnpm --filter @pibrowser/desktop build` 0 错（bundle 含 CliService）、eslint 0 错、全套 247 测通过；`pnpm verify:external-cli`（`apps/desktop/verify/external-cli.cjs`）真实 Electron 壳端到端 PASS：endpoint 发布/token 鉴权、diagnose 标签清单、nodejs 读取回执、mutate 幂等重放、resume/receipt/finish、finish 后业务拒绝；真机冒烟：浏览器未运行时 `diagnose` → `CLI_ENDPOINT_MISSING` + exit 2。

## 12. 结果与复盘（Outcomes & Retrospective）

### 真机验收（阶段 F，2026-12-15，真实用户 profile）

- 环境准备：真实 `~/Library/Application Support/PI 浏览器`（含真实登录态与扩展）；备份 settings 后设 `externalAgentCli: true`；停掉遗留 dev 实例（旧构建，占单实例锁）；新构建 `electron .` 启动，endpoint.json 真实发布（unix socket + token）。
- 首轮子代理外部 Agent 验收（9 项）：幂等/receipt/finish/tabList 全 pass；发现两个问题：① CLI 任务首段脚本 `page` 为 `undefined`（面板任务靠模型自建页，CLI 无隐式页）；② SKILL.md Quick start 直接用 `page.goto` 与「page 首次为 undefined」自相矛盾。
- 修复：TaskBrowser 新增公开 `openInitialPage()`（隐式任务页，对齐 Tabbit implicitPage），`openCliTask` 在建 REPL 前预开首页；SKILL.md 两处说明同步修正。
- 复验（第二个子代理，10 项全 pass）：隐式页读网页（example.com 标题/正文/完整回执：url/pageRoles/retainedTabIds）、REPL 持久化（page 与 globals 跨调用存活）、幂等重放逐字段一致、receipt 取回、tabList、多任务并行（两任务各持页，互不干扰，另任务页 reason in use by another task）、finish 释放、任务页保留为真实标签页、finish 后业务拒绝、SKILL.md 三处说明一致。子代理建议的三处文档微调（finish 后页可认领、任务页不入 tabList）已并入 SKILL.md。
- Skill 安装：`skill install` 装入 `~/.agents/skills/pibrowser`（与 tabbit/ego-browser 同目录，真实宿主可发现），首轮验收时版本 0.1.0，复验修正后为 0.1.1（见 `packages/cli/skill/SKILL.md`）。
- 回归：全套 250 测、tsc/lint、`verify:external-cli` 全绿。
- 评价（外部 Agent 视角）：仅靠 CLI 即可完成只读浏览全链路，链路可用。

### 待办遗留

- ~~`~/.local/bin` 安装器~~：2026-12-21 已实现（`apps/desktop/scripts/build-cli.mjs` 打包 `out/cli/pibrowser-cli.js` 与 `out/skill/`，开关开启时主进程写 `~/.local/bin/pibrowser-cli` 启动器；设置页显示路径与验证命令；`control-plane.json` 供 CLI 区分开关关闭与未运行）。
- Codex 真实宿主（非子代理模拟）联跑未做——用户在 Codex/CatPaw 中实际使用时如有问题再补。

### 结项回写

`ARCHITECTURE.md`（Layout/边界表/Commands）、`docs/adr/0028`（更新记录两行）、PRD §10 第 52 项、`docs/reference/external-agent-cli.md`（验证入口）均已同步。

## 13. Windows 适配（2026-12-24）

- 控制面：`cli-endpoint.ts` 新增 `createControlChannel()`，Windows 使用每次启动随机命名的 named pipe `\\.\pipe\pibrowser-<hex32>`（`transport: "named_pipe"`，不创建临时目录）；macOS/Linux 保持 `0700` 临时目录 unix socket。`cli-protocol.ts` 的 `CliEndpoint.transport` 扩展为 `"unix_socket" | "named_pipe"`，`readEndpoint` 校验取值。
- 启动器：`cli-install.ts` 在 Windows 写入 `~/.local/bin/pibrowser-cli.cmd`（UTF-8 无 BOM、CRLF，脚本内保存/切换/恢复代码页 65001 以支持中文路径，`%*` 转发参数，保留退出码）；POSIX 启动器不变。设置页与文档同步显示 `.cmd` 路径；`defaultUserData()` 按平台解析（Windows `%APPDATA%\PI 浏览器`）。
- 验证：`tools/cli-install|cli-protocol|cli-service|pibrowser-cli` 单测 52 项在 Windows 全绿（新增 named pipe 元数据/通道分配、`.cmd` 内容与 defaultUserData 覆盖，权限位断言仅保留在 POSIX）；`pnpm typecheck`、`pnpm build`、`pnpm --filter @pibrowser/desktop verify:external-cli` 在 Windows 实机通过（真实 named pipe + `.cmd` 启动器 + 命令全链路）。

## 14. Windows 本机管道限制

- 任务：沿用第 13 节的管道名、启动器、协议和空闲回收机制，为每个管道实例开启系统级远程拒绝。
- 验收：对比普通管道与 CLI 管道的 SMB 回环连接，执行本机鉴权和请求，复测后续实例、并发隔离及启动失败时的清理。
- 实现见 [ADR 0039](../../adr/0039-windows-local-cli-pipe.md)。Windows 实测中，普通对照管道两次均能通过 SMB 回环连接，CLI 管道两次均在连接阶段拒绝访问。本机启动器完成了鉴权和请求。辅助进程退出后端点被移除，重启服务可重新连接。
