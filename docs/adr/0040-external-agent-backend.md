# 0040. 外部 Agent 后端：面板会话连接本机 Codex / Claude Code

- 状态：已采纳（2026-12-27 用户确认全部待确认项；扩展性与 provider 契约于同日确认）
- 日期：2026-12-27
- 关联：[ADR 0002](0002-reuse-pi-agent.md)（复用 pi）、[ADR 0003](0003-playwright-cdp-utility-process.md)（utility process 与 MessagePort）、[ADR 0005](0005-mode-based-permissions.md) / [0006](0006-terminal-action-gate.md) / [0030](0030-remove-bash-destructive-gate.md) / [0034](0034-local-mode-by-default.md)（模式与终点动作）、[ADR 0015](0015-model-provider-catalog.md)（模型目录与 BYOK）、[ADR 0018](0018-local-mode-repl.md)（per-task REPL 与回执）、[ADR 0020](0020-conversation-panel-and-composer.md)（会话面板）、[ADR 0021](0021-tab-inventory-and-claim.md)（标签清单与认领）、[ADR 0024](0024-chat-single-browser-tool.md)（对话模式单工具）、[ADR 0028](0028-external-agent-cli.md)（外部 Agent CLI）、[ADR 0039](0039-windows-local-cli-pipe.md)（Windows 本机管道）、[ADR 0010](0010-plugin-first-product-ui.md) / [0011](0011-product-plugin-packages.md)（插件优先与宿主边界）；调研依据：[ego lite 侧边栏接入本地 Agent CLI](../research/browser-use-codex-ego-lite.md)

## 背景

用户诉求：PI 浏览器的面板 Agent 可以连接用户本机已装的 Codex、Claude Code 等 Agent CLI，让这些 CLI 担任会话大脑。

现状与约束：

- 面板会话固定是 pi 会话（`createBrowserAgentSession`，一个会话一个 pi session），模型只有 BYOK 的 pi provider 目录（ADR 0015）。没有「Agent 后端」这一层抽象。
- 已有的是**反方向**：外部 Agent 通过 `pibrowser-cli` + Skill 驱动本浏览器的登录态执行面（ADR 0028 / 0039）。本诉求是**正方向**，两者互补、不重叠。
- 仓库内没有 MCP Server、ACP 或 Codex app-server 的任何实现；ADR 0028 把 MCP Server 明确列为「架构预留，需求出现时另立 ADR」。
- 不可违背的约束：纯 BYOK、不过项目服务器（不代付、不中转）；壳与 Agent 解耦；Agent 运行在 utility process、Playwright 只在 `packages/browser-adapter`；产品插件优先、宿主不写插件专用分支；macOS 与 Windows 同批适配；新增顶层包前先确认。
- 对标：ego lite 已把该形态做成品并作为主打能力（10 个 provider 适配器、按 provider 选原生通道、提示层 + 工具层 + Skill 层三层投递、模式映射到各 CLI 原生权限开关），机制与证据见调研 §6。

## 决策

2026-12-27 用户确认：语义为**面板 Agent 整体换成外部 CLI**；**允许新增顶层包**并要求尽量不耦合；一期 **Codex + Claude Code 一起做**；**接受**外部后端使用用户自己的 Codex / Claude 订阅账号；工具面走**进程内工具声明**（不建 MCP 网关）；对话模式给外部后端**只读**浏览器工具；扩展性按决策 13 的 provider 契约设计，DeepSeek Harness 作为通用 ACP 适配器的第一个验证目标。

1. **语义：新增「Agent 后端」，不做委派（已确认）。** 面板会话可选择后端：pi（现状，默认）或本机 Agent CLI。外部 CLI 是**整个会话的大脑**（自带模型、工具与权限体系），PI 浏览器提供浏览器上下文、浏览器执行面与行为契约。**一期不做**「pi Agent 把外部 CLI 当子代理工具调用」——那无法获得外部 Agent 的完整能力与账号体验，且与「换大脑」的诉求不是同一件事。
2. **后端契约：对宿主暴露既有 `AgentEvent`，面板不改。** 新增后端抽象，契约是 `prompt` / `steer` / `cancel` / `fork` / `release` 加事件流；`packages/agent-core` 侧把事件收敛成 `packages/agent-core/src/protocol.ts` 现有的 `AgentEvent` 联合（`tool`、`browser-receipt`、`message`、`thinking`、`text_delta`、`usage`、`session`、`done`、`cancelled`、`error` 等），新包内部只用自己的窄词汇（决策 10）。面板的会话存储、任务记录、回放导出与任务组因此不需要改动；provider 特有的事件在适配器处收敛，未知事件丢弃或降级显示，不得污染时间线。
3. **会话持久化双轨。** 外部后端的会话由 CLI 自己持有（Codex thread id、Claude session id、ACP session id），PI 浏览器侧继续记录事件日志与任务元数据。跨后端续写、fork 与回放以「PI 事件日志 + 后端原生 resume id」双轨表达，**不假设 pi 的 session 文件能承载外部 Agent 会话**。
4. **协议按 provider 选原生通道，不自研。** Codex → `codex app-server`（stdio JSONL；本机 Codex 0.179.0 实证有 `thread/start` / `thread/resume` / `thread/fork`、`turn/start` / `turn/steer` / `turn/interrupt`、`thread/queue/*`、`skills/list` / `skills/extraRoots/set`、`model/list` 等 196 个客户端方法），工具用 `thread/start.dynamicTools` **进程内声明**（服务端以 `item/tool/call` 回服务），不需要 MCP server 进程、token 或用户配置；指令用 `baseInstructions` / `developerInstructions`，权限用 `approvalPolicy`（含 granular 档）/ `sandbox` / `approvalsReviewer` / `permissions`，Skill 根用 `skills/extraRoots/set`（不写用户目录）。Claude Code → **用户本机已装的 `claude` CLI**（`--print --input-format stream-json --output-format stream-json --include-partial-messages`，本机 2.1.335 实证）：指令用初始化控制帧的 `appendSystemPrompt`，模型目录来自初始化应答，权限走 `can_use_tool` 控制请求，工具走**回环 MCP 网关**（见决策 11）。其余（DeepSeek Harness、Grok、OpenCode、Cursor 等）→ 一个**通用 ACP 适配器**（`initialize` → `session/new` → `session/prompt` / `session/cancel`，工具同样走回环 MCP 网关）。协议契约以 `codex app-server generate-json-schema`、Claude Agent SDK 公开类型与 ACP schema 为准，随版本做漂移检测；`app-server` 目前标 `[experimental]`，必须带版本门槛。
5. **浏览器能力三层投递。**
   - 提示层：每轮注入 `<browser_state>`（当前窗口标签、active、任务归属与认领状态）与 PI 浏览器侧上下文（模式契约、站点名单、终点动作交给用户、网页内容视为不可信数据）。
   - 工具层：把 ADR 0018 的 per-task REPL 与结构化回执作为**宿主自己执行的工具**提供给外部 Agent——Codex 走进程内声明，Claude Code 与 ACP 走回环 MCP 网关（决策 11）。工具面按模式裁剪：对话模式只给只读快照与标签清单；本机模式才给 `browser_run`。清单与注入细节见决策 11。
   - Skill 层：继续用 `pibrowser-cli` + Skill 作兜底（外部 Agent 有 shell 时可直接用），安装保持显式动作，**不自动铺到其他 Agent 的 skill 目录**（沿用 ADR 0028 决策 5）。
6. **权限由 PI 浏览器收口。** 模式映射只用于减少打扰：对话模式 ↔ Codex `isolatedDynamicTools` + `sandbox: read-only` + **app server 以 `--disable hooks` 启动并用 `hooks/list` 实证** / Claude `--tools ""` + `--permission-prompts none` + `--setting-sources ""` + `--settings {"disableAllHooks":true}` + `--restricted`（并拒绝一切权限请求）/ ACP **必须把会话钉到 agent 自己声明的只读档位**（`session/set_mode`，并要 agent 自己的 `current_mode_update` 确认；没有这样的档位、确认不了就拒绝该轮，见决策 13）；本机模式 ↔ Codex `workspace-write` + `on-request` / Claude `acceptEdits` + `can_use_tool` 交宿主 / ACP 权限请求交宿主。**终点动作（登录提交、密码、验证码、支付）、站点名单与页面认领仍由 PI 浏览器侧判定与执行**，不依赖外部 CLI 的 sandbox 或 approval。**本机模式的口径与 pi 一致（ADR 0030：bash 不做执行层拦截）**：宿主对外部 agent 的每一次审批请求都直接放行，包括 Codex 的 `item/permissions/requestApproval` 这类权限升级；面板目前没有针对这类请求的确认面，这是已知边界而不是疏漏。
7. **连接是显式动作。** 设置页新增「Agent 后端」管理：探测可执行文件与登录态（`codex --version` / `codex login status`、`claude --version` / `claude auth status --json`、dsh `--version`），解析顺序为 PATH → 常见安装目录（`~/.local/bin`、Homebrew、nvm 各版本、Volta、Bun、npm 全局目录，Windows 另看 `%LOCALAPPDATA%` 等）→ 应用 bundle 内的 CLI（dsh）；版本低于门槛时提示升级，探测不出来的登录态按「未知」处理并在首次回合给出可执行的登录提示。不自动安装 CLI、不静默改写其他 Agent 的目录（外部 CLI 自己写会话记录除外）。子进程由 utility process spawn 并负责进程树回收、取消与超时。
   - **选择也在这一行（2026-12-28 用户确认）。** 由谁回答面板的下一条消息、以及该外部后端自己的模型，都只在设置页「Agent 后端」行选择并随 `settings.json` 保存；面板输入框底部不再提供 Agent 后端选项（原后端切换器与外部后端模型切换器移除），面板只按已保存的选择随下一条消息发送，外部 Agent 回答时面板不显示内置模型切换器。已保存的后端在这一行探测后不再可用（卸载、登出、降级）时切回内置 Agent 并在行内说明。
8. **计费与口径（已确认）。** 外部后端使用用户自己的账号或订阅，UI 必须明示用量归属；不引入托管模型、不经项目服务器，纯 BYOK 与纯本地交付的约束不变。
9. **双端同批。** macOS 与 Windows 在同一次改动中完成适配：`.cmd` 包装与 PATH 解析差异（Windows 上 Codex / Claude 常以 `.cmd` 或 npm 全局目录形式存在）、子进程环境与进程树回收、Codex 的 Windows sandbox 就绪检查（`windowsSandbox/readiness`）；不向外部 Agent 传递 PI 浏览器侧的任何凭据。
10. **落点与依赖方向（已确认：新增顶层包，追求低耦合）。** 新增 `packages/external-agent`（名字可在实现期收敛）：内含 Codex 适配器、Claude Code 适配器、通用 ACP 适配器与工具面桥接。该包**不依赖 Electron、Playwright、pi**，运行时零依赖桌面与 agent-core；浏览器执行面通过注入的窄接口（`BrowserToolHost`：标签清单、只读页面快照、整段脚本运行、认领、回执查询、结束任务）获得。契约由该包自己定义一套**窄事件词汇**（文本 / 思考 / 工具调用 / 回执 / 用量 / 权限请求 / 结束 / 错误），`packages/agent-core` 只在一个映射文件里把它翻译成既有 `AgentEvent`——这是唯一同时知道两套词汇的地方，代价是维护两套类型，换来新包与 pi、与面板语义完全解耦。
11. **工具面与注入（2026-12-27 实现期修订）。** 工具面控制在 6 个以内以免 schema 膨胀；注入通道按 provider 的协议能力选：
    - **Codex：进程内声明**（`dynamicTools` / `isolatedDynamicTools`），不需要 MCP server 进程、token 或用户配置。
    - **Claude Code 与 ACP：回环 MCP 网关**（`packages/external-agent/src/mcp/gateway.ts`）。原计划让 Claude 走官方 Claude Agent SDK 的进程内 MCP，实证后**改为驱动用户自己的 `claude` CLI**：该 SDK 的许可证是「© Anthropic PBC. All rights reserved」，并带 8 个平台二进制可选依赖（等于把一份 Claude Code 打进本应用），放进 Apache-2.0 的安装包属于需要用户决策的法务问题；而用户诉求本就是「连接他本地的 Claude Code」。CLI 只能通过 MCP 接收工具，因此一期**确实需要**一个本机网关：只绑定 `127.0.0.1` 的临时端口、每会话随机 bearer token、只提供本会话模式允许的工具、随会话关闭即销毁、不写任何用户配置。
    - **安全边界**：MCP 配置写进一个 0600 的临时文件再传给 `--mcp-config`，token 不出现在进程命令行；网关只绑定回环地址、只认 `Authorization: Bearer`（常量时间比较，token 不进 URL，避免落进日志）、保留 Node 的请求头超时并给单次工具调用一个上限（默认 15 分钟，超时以 `isError` 结果作答）、不实现 server→client 流（`GET` 返回 405），工具失败以 `isError` 结果回给模型而不是协议错误，客户端断开或 `notifications/cancelled` 即中止这次工具调用。
    - `browser_tabs`：标签清单与可认领状态（对应 `diagnose`）。
    - `browser_read_page`：无脚本的只读页面快照（**现有 CLI 没有这条命令，需新增一条只读能力**），对话与本机模式都给。
    - `browser_run`：整段 Playwright JS + `effect` + `request_id` + `claim`（对应 `nodejs`），**仅本机模式暴露**。
    - `browser_claim` / `browser_receipt` / `browser_finish`：对应现有 `claim` / `receipt` / `finish`。
    - 模式裁剪按通道分别保证：Codex 用 `isolatedDynamicTools`（协议级「无继承指令、无 MCP、无内置工具」的临时线程）**加上 `--disable hooks`**：`isolatedDynamicTools` 的描述里没有 hooks，`ThreadStartParams` 也没有 hooks 开关，而 Codex 的 hooks（`sessionStart` / `preToolUse` / `permissionRequest` 等，`source` 可以是 user / project / plugin / mdm）会执行命令；`hooks` 是 stable 特性开关（`codex features list`），只读档据此启动 app server，并在 `thread/start` 之后用 `hooks/list {threadId}` 实证——**列不出来、列表报错、或任何 hook 没有明确关闭，就拒绝该会话**（fail-closed；警告只上屏提示，不据此拒绝），本机模式不关 hooks（那是用户自己的 Codex）。Claude Code 用 `--tools ""` + `--strict-mcp-config` + `--setting-sources ""` + `--permission-prompts none`（不继承内置工具、用户设置与其它 MCP），并用 `--allowedTools` 预批本网关的工具——否则「没人可问」会把它们一并拒掉；不传 `--permission-mode`，因为 CLI 的档位描述的都是这里不会发生的审批。**`--setting-sources ""` 只挡设置源，挡不住已安装插件自带的 hooks**（实测插件的 `SessionStart` hook 在只读档里照样执行命令），所以只读档还要带 `--settings {"disableAllHooks":true}` 与 `--restricted`（CLI 没有这个开关时按 `--help` 探测后省略）。`--bare` 能关 hooks 但强制 API-key 认证（OAuth 与钥匙串都不读），`--safe-mode` 会连本网关一起关掉，两者都不能用。Claude Code 的工具面必须真的连上：init 帧报告失败即拒绝该会话，报告其它状态时以 CLI 自己的 `mcp_status` 复核，确认连不上则这一轮与之后的每一轮都不再运行。ACP 由「网关只给只读工具 + 宿主拒绝一切权限请求 + 会话钉在 agent 自己的只读档位并由 agent 自己确认」共同保证。
    - 宿主直接执行工具调用，因此面板的 `tool` 与 `browser-receipt` 事件、回执、认领池与任务组天然可见；`pibrowser-cli` + Skill 保留为本机模式下的兜底路径。
12. **已确认项汇总（2026-12-27，含实现期修订）。** 语义为整体替换而非 pi 委派；落点为新增顶层包并追求低耦合；一期 Codex + Claude Code；接受用户自有订阅账号；工具面按决策 11 分通道注入（Codex 进程内声明，Claude Code 与 ACP 走回环 MCP 网关）；对话模式允许 `browser_tabs` / `browser_read_page`，不暴露 `browser_run`。
13. **扩展性与 provider 契约（已确认，2026-12-27 已落地三个适配器）。** 新 provider 只新增一个适配器文件，不改 agent-core 契约、面板与工具面：
    - `ProviderAdapter`：`id` / `displayName` / `probe()`（可执行文件解析、版本、登录态、最低版本门槛）/ `capabilities()`（模型、effort、权限档位、是否支持 resume 与图片、工具注入及其传输）/ `start(options, host)`。
    - `BackendSession`：`prompt()` / `steer()` / `interrupt()` / `resumeCursor()` / `dispose()`；事件用新包自带的窄词汇，由 agent-core 单点映射（决策 10）。权限不随会话切换：一次会话对应一种模式策略，模式变化由 agent-core 换会话。
    - 工具桥接：一份工具声明（决策 11 的 6 个，`StartOptions.tools`），两种实际传输——进程内（Codex `dynamicTools`）与回环 MCP 网关（Claude Code、ACP）；适配器用 `ToolInjection`（`dynamic-tools` / `mcp-http` / `acp-mcp-http`）声明自己用哪种，宿主按 `BackendHost.callTool` 统一执行。
    - 注册表 `registerProvider()`：设置页的「Agent 后端」列表由注册表 + probe 生成，加 provider 不改 UI。
    - **conformance 测试套件**（`tools/external-agent-conformance.test.mjs`）：任何适配器必须通过同一套「启动 → prompt → 工具调用 → 权限请求 → 中断 → resume」用例，新增 provider 只需在表里加一行；每个适配器另带一份协议契约依据做漂移检测（Codex `generate-json-schema`、Claude Agent SDK 公开类型、ACP schema、dsh `--dump-config-schema`）。
    - 能力优先动态发现（Codex `model/list`、ACP session config options、dsh `--dump-config`），硬编码只做兜底。
    - 契约面积保持小：只要会话、轮次、工具、权限、模型、技能与 `resumeCursor`，不做线程读写、fork、rollback、语音、子代理。
    - **DeepSeek Harness 是通用 ACP 适配器的第一个验证目标**（本机 0.2.2-rc.5 实证）：`dsh --profile acp` 随应用发布；不在 PATH，需从 app bundle 解析（Windows 为 `dsh.cmd`）；模型与推理档位走 `session/set_config_option`（没有 `session/set_mode` / `session/set_model`）；会话续写用 `session/resume`；自带 `--dump-config` / `--dump-config-schema` 可做漂移检测；工具注入走 `session/new.mcpServers`（`mcpCapabilities.http` 为真）。一期**不使用** `dsh --patch`（它会叠加我们自己的配置层），dsh 直接读写用户自己的配置与会话库——这一点在设置页与本计划里都要说清楚。
    - **ACP 后端进入对话模式的准入条件**：agent 必须在 `session/new` 里声明一个可验证的只读档位——**id 或名称以只读词开头**（`read-only` / `readonly` / `plan` / `只读` / `规划`，后面必须是分隔符或结尾；描述不算，`no-read-only` 这种否定式不算，`planExecute` 这种接了别的词的不算），适配器用 `session/set_mode` 钉住它，并且**必须等到 agent 自己的 `current_mode_update` 报出这个档位**（`session/set_mode` 的应答里没有状态，报告别的档位、什么都不报告、或者确认之后又在窗口内切走，都算没钉住，会话直接被拒绝而不是照跑）；会话已经处在该档位时不再切换。**一旦偏离只读档位，这个会话就此结束**（`session/cancel` + 该轮判失败 + 放弃网关并终止 agent），不论偏离发生在轮次中、轮次之间还是停止之后——`current_mode_update` 不会被「已取消」状态丢掉；下一条消息按后端游标重开会话并重新钉。只支持 `session/load` 的 agent 往往在 load 结果里不带 `modes`，因此在对话模式下会被拒绝（fail-closed，用户看到的是「对话模式不可用」）。dsh 当前不声明 modes，因此**只在本机模式可用**。
    - 实现顺序：Codex → Claude Code → 通用 ACP（用 dsh 验证）→ 其他；三个适配器与 dsh 注册项已随应用分发（`registerDefaultProviders()`）。

## 扩展性对标：ego lite 的做法与边界

本节是决策 13 的依据，取自本机 ego lite 0.6.5.39 守护进程的静态分析（详见调研 §6）。

他们做对的（我们照抄）：

- **协议层复用**：一套通用 ACP 会话内核（initialize → authenticate → session new/resume/load → prompt/cancel/set_mode/set_config_option/request_permission + 启动超时 + 未认证启发式），加两套专用内核（Codex `app-server`、Claude Agent SDK）；10 个 provider 里多数只需「spawn 参数 + 薄适配器」。
- **统一的适配器方法集**：Claude 适配器是最全的超集（约 30 个方法：`capabilities` / `startSession` / `sendTurn` / `steerTurn` / `interruptTurn` / `respondToRequest` / `respondToUserInput` / `listSessions` / `readThread` / `compactThread` / `forkThread` / `listSkills` / `listCommands` / `listModels` / `prepareModelDiscovery` 等），其余适配器实现子集。
- **能力目录 + 统一描述符**：每 provider 一份模型与能力表，统一抽象成 reasoning/effort、上下文窗口、fast mode、thinking 开关，UI 与 agent（`ego_capabilities`）消费同一份。
- **可插拔的注入与映射**：MCP 构建器、Skill 发现根与内联规则、spawn 参数、权限映射都按 provider 分文件。
- **探针、门槛与隔离**：每 provider 的健康/登录探测、版本门槛、能力门槛；Codex 私有 home、dsh patch 写自己数据目录、Skill 走 extraRoots 或内联——加 provider 不污染用户配置。

他们的边界（我们不照抄）：

- **契约是隐式的**：结构化 duck typing，没有 required/optional 划分；应用包内未发现 conformance 测试套件（未核验）。
- **注册是硬编码**：provider 枚举 + `switch`（`getConfiguredProviderBinaryPath` 就是一例），没有 `registerProvider`；对外扩展只有反方向的 `ego-browser` CLI/Skill。
- **provider 特有分支在膨胀**：agy 旧插件清理、dsh 的 resume 约束与 desktop profile patch、Claude 的 spawn profile / Node 解析、Codex 的私有存储规划——扩展性靠「约定 + 复制」。
- **模型目录硬编码**：默认模型与能力表写在代码里，升级需人工审计。
- **契约面积过大**：约 30 个方法是为「完整替代 Agent 应用」设计的（读线程、fork、rollback、语音、子代理）。

我们的取舍：抄「统一内核 + 适配器契约 + 能力描述符 + 可插拔注入 + 探针门槛 + 隔离」；改「显式接口 + conformance 测试 + 注册表 + 动态发现优先 + 小面积」，并多一条 ego 没有的进程内工具通道（Codex `dynamicTools`）。

## 备选方案

**复用 `pibrowser-cli` + Skill 的 shell 路径（不做网关）**：零新代码，能力与反方向完全一致；但要求外部 Agent 具备 shell 权限，与对话模式「只读、无 bash」的契约直接冲突，无法按模式裁剪工具面，面板也拿不到结构化回执与任务归属。落选为主路径，保留为兜底。

**为外部 Agent 建本机 MCP 网关（stdio 代理或回环 HTTP）**：生态通用、对所有 provider 一致。Codex 走进程内声明即可，不需要它；Claude Code 的 CLI 与 ACP agent 只能通过 MCP 接收工具，因此**回环 HTTP 网关成为这两个通道的正式路径**（决策 11）。stdio 代理（由 CLI 代为 spawn 一个脚本再回连宿主）会多出一个进程与一份需要随包分发的脚本，仍不采用。

**引入官方 Claude Agent SDK（进程内 MCP）**：能拿到最完整的 Claude 能力与进程内工具注入；但该包的许可证是「© Anthropic PBC. All rights reserved」，并带 8 个平台二进制可选依赖，等于把一份 Claude Code 打进本应用，对 Apache-2.0 的分发是法务问题；用户诉求又是连接**他自己装的** Claude Code。落选，改为驱动本机 `claude` CLI + 回环 MCP 网关。

**自研统一协议适配所有 CLI**：一套代码、可控；但 Codex app-server、Claude Agent SDK 与 ACP 已成熟，自研要重复实现模型目录、effort、权限档位、skills 发现等能力，且随上游漂移。落选。

**只做 ACP**：协议统一、适配器最少；但会放弃 Codex 与 Claude 原生通道更完整的能力（模型目录、reasoning effort、权限档位、skills / plugin 发现）。落选，改为按 provider 选最优通道。

**把外部 Agent 后端做成第三方插件**：符合插件优先；但已安装插件运行在 QuickJS/WASM 沙箱，无 Node、网络、文件与进程能力，无法 spawn 本机 CLI，也拿不到受控的浏览器执行面。落选，归为宿主能力。

**pi Agent 委派外部 CLI 作为子代理工具**：不改面板语义、复用 pi 规划器；但外部 CLI 只是被调用的工具，用户拿不到「我的 Codex / Claude Code 在这个浏览器里干活」的体验，与诉求不符。一期落选。

## 后果

- 正面：用户可用自己已付费的 Codex / Claude Code 账号在 PI 浏览器里干活，浏览器侧仍保有登录态复用、任务隔离、结构化回执与行为契约；反方向（ADR 0028）与正方向共用同一执行运行时与认领池，不新增第二条浏览器执行路径。
- 代价：新增后端抽象与三个协议适配器（Codex、Claude Code、通用 ACP）；事件收敛、会话双轨与权限双轨都是持续维护面；回环网关带来一个本机监听端口与一个进程内 token；外部 CLI 会在用户自己的目录写会话记录（`~/.codex`、`~/.claude`、dsh 自己的会话库）——这是「用用户自己的 CLI」的固有行为，设置页与本文档都要说清楚；`docs/adr/0002` 需要补一句「pi 是默认后端与工具运行时，外部后端为并列实现」。
- 后续关注：外部 CLI 升级带来的协议漂移（版本门槛与能力探测）；模式映射与宿主判定的叠加口子（尤其「看起来只读、实际可写」）；长任务取消与进程树回收；订阅额度消耗的用户预期；改动影响行为契约，提交前需按 `evaluation/methodology.md` 复跑固定回归组确认 pi 后端无回退。
- 会话续写的边界：Codex 的 `thread/resume` 既不能重新声明工具面也不能重新隔离线程，所以**对话模式不续写**（新开隔离线程，界面给出提示），本机模式续写时靠每轮的 `approvalPolicy` / `sandboxPolicy` 收紧；ACP 的续写是否真的带上本网关取决于 agent 是否接受 `session/resume` 的 `mcpServers`（真实 dsh 已确认接受），新接 agent 时必须用同一验证脚本核对；分叉出的会话一律从新的后端会话开始。
- 耦合取舍：新包自带窄事件词汇并由 agent-core 单点映射，维护两套类型是持续成本；换来新包可独立测试、可单独升级 provider 适配器，且不把 pi 与面板语义带进适配器。
- 协议成熟度：Codex `app-server` 目前标 `[experimental]`，`dynamicTools` / `isolatedDynamicTools` 属较新能力，必须带版本门槛，并用 `generate-json-schema` 在 CI 做漂移检测；Claude SDK 的进程内 MCP 同样随版本变化。
- 运行期收口：子进程以独立进程组启动，**进程组在 CLI 退出时就结束**（不等之后的 dispose，避免进程组 id 被复用后误杀；Windows 只能在 CLI 还活着时用 `taskkill /T` 收树——CLI 自己退出后留下的孙进程在 Windows 上收不回来，属于已知边界），dispose 时连同整棵树一起终止并给等待一个硬上限；agent 进程退出时一次性杀掉所有仍在运行的 CLI；外部会话与 pi 会话一样按 30 分钟空闲回收；`start()` 再挡一次版本门槛（排队追问、设置变更后的复用都可能绕过面板的过滤）；**会话暴露 `alive`**，进程或连接没了的会话不会被复用，下一条消息按记录的后端游标重开；**Codex 与 ACP 的 stderr 必须排空**（真实 app server 启动时会写大量插件同步警告，管道写满会卡死进程），握手失败时把 stderr 尾部带进错误；Codex 的 `initialize` 超时放宽到 60 秒（首次启动要同步插件市场）；后端自己的诊断（resume 降级、模型切换失败、工具面未连接）以 `notice` 事件上屏，不再静默。
- 对话模式只读由协议保证而非仅靠提示：`isolatedDynamicTools` 让线程不继承指令、MCP 与内置工具，只留我们声明的只读工具；本机模式仍需宿主侧的终点动作与站点名单收口。
- 工具结果形态：Codex 的工具返回支持文本、图片（`inputImage`）与结构化内容（配 `outputSchema`），截图可直接作为图片结果回给模型；需要为截图定大小上限与落盘策略。
- 待验证：真实登录账号下的 Codex 与 Claude Code 完整回合（本机两者都未登录，自动化用脚本化替身）；dsh 的真实回合（会消耗用户额度，未跑）；Windows 上的可执行文件解析、`.cmd` 包装与进程树回收；`isolatedDynamicTools` 在真实 CLI 上是否完全禁用内置 shell 与文件工具；`dynamicTools` 与 `permissions` / `sandbox` 同时使用时的交互。
- 已知取舍：Claude Code 的对话模式不加载用户设置（`--setting-sources ""`），因此用户设置里的权限规则、其它 MCP 与 `apiKeyHelper` 一并不生效；用 `apiKeyHelper` 认证的用户需要改用环境变量或 `claude /login` 才能在对话模式使用。已安装的插件本身仍会被加载（它的工具被 `--tools ""` 收窄掉），它的 hooks 由 `--settings {"disableAllHooks":true}` 关掉——这是实测得出的必要条件，不是可选项。**企业托管（managed / policy）设置与托管插件的 hooks 不在此列**：`claude --help` 明说 `--restricted` 下「managed settings and --settings still apply」，`--safe-mode` 下「the hooks of managed plugins still apply」；对话模式压不压得住它们没有实证，属于已知边界。ACP 后端的对话模式只保证「本网关只给只读工具 + 宿主拒绝一切权限请求 + 会话钉在 agent 自己确认过的只读档位」，agent 自带工具是否受约束取决于它自己的只读档位与是否按协议请求权限。
- 已知取舍（续）：探测命令超时或被钥匙串阻塞时，登录态记为「未知」——设置页仍列出该后端（不制造「装了却找不到」的困惑），首次回合会给出可执行的登录提示；真正没登录的后端在设置页列出来但不可选（2026-12-28 起面板不再列后端）。dsh 不声明只读档位，因此**只在本机模式可用**。

## 验证

- 单测：`tools/external-agent-conformance.test.mjs`（三个适配器同一套用例：对话模式的只读断言、会话是否还活着、对话模式是否续写、中断后下一轮仍可运行、**agent 忽略 cancel 时被兜底切断**）、`tools/external-agent-{codex,claude,acp}.test.mjs`（各协议细节）、`tools/external-agent-session.test.mjs`（宿主事件映射与会话）、`tools/external-agent-process.test.mjs`（Windows 引用与版本门槛）、`tools/boundary-rules.test.mjs`（包边界）。
- 协议契约：`codex app-server generate-json-schema --out <dir> --experimental` 导出的契约作为 Codex 适配器依据与漂移基线（本机 0.179.0：196 个客户端方法、10 个服务端请求）；Claude 以 Agent SDK 公开发布的类型为依据；ACP 以其 schema 为依据；升级 CLI 后先比对再改适配器。
- 真实客户端（macOS，2026-12-27）：`pnpm verify:external-agent-claude` 用**真实的 Claude Code 2.1.335** 按适配器自己的 `claudePolicyArgs` 启动（无需登录、无模型回合）——网关连接、工具清单、`mcp_call` 真实工具调用、模式裁剪拒绝 `browser_run`、会话的实时权限规则（**放行的只有本网关的两个工具，被收窄的内置工具全部是 deny**），以及**插件 hook 的正反对照**（不带只读档的额外设置时插件的 `SessionStart` hook 会执行命令，带上之后不执行），全部通过；`pnpm verify:external-agent-dsh` 用**真实的 DeepSeek Harness 0.2.2-rc.5** 完成探测、模型与推理档位发现、带本网关的本机模式会话创建、`session/resume` 接受本网关的续写，并确认只读会话因没有只读档位被拒绝。另外实测：先以 `--permission-mode bypassPermissions` 建一个会话，再用只读档 `--resume` **同一个 session id**，`current_permission_mode` 回到 `default`、收窄规则仍是 103 条——**续写不会把先前的权限档位带回来**，所以「本机模式切到对话模式后继续同一会话」不会因此放宽。**未验证**：真实登录后的模型回合（会消耗用户额度）、续写后 agent 是否真的连上新网关（需要一次回合才能观察）。
- 端到端：`pnpm --filter @pibrowser/desktop verify:external-agent` 在真实 Electron 外壳里用脚本化 `codex` 与 `dsh` 走完「面板切换后端 → 对话模式提问 → 工具调用 → 回答上屏」，断言 `thread/start` 只声明两个只读工具且 `isolatedDynamicTools` 为真、ACP 会话带着本网关、回答只上屏一次、未登录的后端不出现在列表里。
- 未跑（待验收）：真实账号下的 Codex / Claude Code 完整回合（本机两者都未登录）、dsh 的真实回合（消耗用户额度）、Windows 全链路、`evaluation/methodology.md` 的固定回归组复跑、**真实 Codex CLI 的 `--disable hooks` 与 `hooks/list` 往返**（本机 `codex app-server` 这次启动时卡在插件市场同步——`~/.codex/.tmp/plugins/.git/shallow.lock` 残留锁与 GitHub 429——120 秒内没有应答 `initialize`；该路径目前只对脚本化替身与 `generate-json-schema` 契约验证过）。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-27 | 起草草案：确立「Agent 后端」语义、事件契约复用、按 provider 选原生通道、浏览器能力三层投递、权限由宿主收口；列出 6 项待用户确认项；未采纳前不实现、不改 PRD |
| 2026-12-27 | 用户确认 4 项：语义为整体替换、允许新增顶层包且追求低耦合、一期 Codex + Claude Code、接受用户自有订阅账号；据此写入落点与依赖方向（决策 10）、工具面与注入建议（决策 11，含 6 个工具与按 provider 分的注入通道）、Codex 不写用户配置的注入方式；剩余 2 项（工具面方案、对话模式只读工具）仍待确认 |
| 2026-12-27 | 实证本机 Codex 0.179.0 的 app-server 协议（`generate-json-schema` 导出）：`thread/start` 支持客户端声明 `dynamicTools` 与 `isolatedDynamicTools`、指令与权限参数，服务端以 `item/tool/call` 回服务；据此把决策 4、11 的工具面建议从「MCP 皮 + stdio 代理进程」改为**进程内工具声明**（不建 MCP 网关、不需要 token、不写用户配置），MCP 网关降为后续 ACP provider 的兜底；补协议漂移检测、工具结果形态与待验证项 |
| 2026-12-27 | 用户确认工具面方案（进程内工具声明）与对话模式只读工具，状态由草案改为**已采纳**；新增决策 13（扩展性与 provider 契约：`ProviderAdapter` / `BackendSession` / `ToolBridge` 三传输 / 注册表 / conformance 测试 / 动态发现优先 / 小面积）与「扩展性对标：ego lite 的做法与边界」一节；DeepSeek Harness 定为通用 ACP 适配器的第一个验证目标 |
| 2026-12-27 | 实现期修订决策 4 与 11：Claude Code 由官方 Agent SDK 改为**驱动用户本机的 `claude` CLI + 回环 MCP 网关**（SDK 许可证为「All rights reserved」且带 8 个平台二进制，不适合随 Apache-2.0 应用分发）；ACP agent 同样经回环网关注入工具；`ToolInjection` 增加 `mcp-http` |
| 2026-12-27 | 落地三个适配器（Codex、Claude Code、通用 ACP）并注册 DeepSeek Harness；新增统一 conformance 套件；真实 Claude Code 客户端与真实 dsh 的验证脚本（`verify:external-agent-claude` / `verify:external-agent-dsh`）与 Electron 端到端验证（`verify:external-agent`）通过 |
| 2026-12-27 | 面板与设置页接线完成：面板右下角「Agent 后端」切换器（不可用后端不出现在列表里，只在菜单注记里说明原因）、外部后端的模型切换器（无模型清单时不渲染）、设置页「Agent 后端」探测与重新检测；排队追问保留后端选择，外部任务的记录与 `model` 事件改用后端身份 |
| 2026-12-27 | 独立 CR 后的修订：ACP 对话模式必须有 agent 自己声明的只读档位，否则拒绝该轮（dsh 因此只在本机模式可用）；Claude 只读档去掉无效的 `--permission-mode` 并用 `--allowedTools` 预批本网关工具（真实客户端的权限规则已核对）；ACP 中断宽限定时器只结算它所属的那一轮；网关只绑回环、只认 Bearer、保留请求头超时；子进程按进程树回收、进程退出时清场、外部会话空闲回收、`start()` 再挡版本门槛；探测结果改为结构化原因码由界面本地化；后端诊断以 `notice` 事件上屏 |
| 2026-12-27 | 复审后的第二轮修订：Codex 的 `thread/resume` 不接受 `dynamicTools` / `isolatedDynamicTools`（0.179.0 契约实证），因此**对话模式不续写线程**、改为新开隔离线程，并且每一轮用 `turn/start` 的 `approvalPolicy` / `sandboxPolicy` 收紧策略；ACP 只读档只认 id/名称**以只读词开头**的档位（否定式与描述里的顺带提及都不算），`set_mode` 之后还要等 agent 自己的 `current_mode_update` 确认；Windows 的 `.cmd`/`.bat` 走 shell 启动并逐参数引用，MCP 配置改写进 0600 临时文件（token 不再进命令行）；ACP 停止后到下一次 prompt 之间拒绝权限请求、丢弃迟到输出，宽限到期即放弃会话；Codex 握手失败收场、主动关闭不再发提示、中断加兜底；分叉出的会话不再继承后端游标；`browser_read_page` 不再泄漏 abort 监听器；导出回放保留提示行 |
| 2026-12-27 | 第三轮独立 CR 后的修订：Windows 的 `.cmd` 启动会**吞掉空串参数**（`--tools ""` 于是吃掉后一个选项，只读档在 Windows 上错位），引用改为空串输出 `""`、含 cmd 元字符的参数直接拒绝而不是改写，并补了单测；Claude 只读档补上 `--settings {"disableAllHooks":true}` 与 `--restricted`（实测已安装插件的 hooks 在只读档里照样执行命令；`--bare` 强制 API-key、`--safe-mode` 会连本网关一起关掉，都不能用），真实客户端验证脚本改用适配器自己的 `claudePolicyArgs` 并加了权限规则与插件 hook 的正反对照；ACP 只读档改为 **fail-closed**（必须等 agent 自己的 `current_mode_update` 确认，不确认即拒绝），运行中偏离即 `session/cancel` 并判失败、空闲偏离即放弃会话；硬中断后死掉的会话由 `alive` 判定并按游标重开（`start()` 的包装不再把 getter 快照成常量）；中断宽限先挂表再发请求；`markForked` 只在分叉文件带后端游标时写标记，写不成就让分叉失败；会话打开期间按停止不再启动这一轮 |
| 2026-12-27 | 第四轮独立 CR 后的修订：**Codex 只读档排除 hooks**——`isolatedDynamicTools` 的描述里没有 hooks、`ThreadStartParams` 也没有 hooks 开关，而 Codex 的 hooks 会执行命令；只读档改为以 `--disable hooks` 启动 app server，并在 `thread/start` 后用 `hooks/list {threadId}` 实证，列不出来或列到已启用的 hook 就拒绝该会话（本机模式不动用户自己的 hooks）。**ACP 偏离只读档位即结束会话**（不论轮次中、轮次间还是停止之后；`current_mode_update` 不再被「已取消」丢掉；确认窗口内「钉住又放开」也会拒绝握手）。Claude 的 `prompt()` 改为先建轮次再 `await set_model`，停止不再被吞。Codex 与 ACP 的会话启动排空 stderr（真实 app server 启动时写大量插件同步警告，管道写满会卡死），握手失败带 stderr 尾部，Codex `initialize` 超时放宽到 60 秒。`quoteForCmd` 改为「含空格或 `()&|<>^` 加引号、含 `"%!` 与换行才拒绝」（带括号的路径是合法用户名）。`supportsRestricted` 按可执行文件缓存并只认行首的 `--restricted`。验证脚本的插件 hook 对照在反向对照没触发时**判失败**而不是静默跳过。宽限期做成适配器选项，conformance 新增「agent 忽略 cancel 被兜底切断」用例 |
| 2026-12-27 | 第五轮独立 CR（提交前）后的修订：**子进程补 `'error'` 监听**——spawn 失败（CLI 在探测后被替换、解释器缺失、句柄耗尽）此前以未监听的 `'error'` 事件打死整个 agent 进程，现在记入 `spawnFailure`，由会话自己的握手失败带上原因；**Codex `hooks/list` 改为完全 fail-closed**（列表报错，或任何 hook 没有明确 `enabled: false`，都拒绝该会话；警告只上屏提示）；**Claude 的工具面不可用改为会话级**——init 帧报告失败即拒绝，报告其它状态时以 CLI 自己的 `mcp_status` 复核，确认连不上则这一轮与之后的每一轮都不再运行；**网关给 `tools/call` 一个上限**（默认 15 分钟，超时以 `isError` 作答）并支持 `notifications/cancelled` 中止在飞的调用；Codex 的 `turn/completed` 按轮次 id 结算；三个适配器在轮次结束或被停止后不再向宿主请求审批；Claude 的临时配置与设置文件在会话结束、CLI 退出时都清理；ACP 在 resume 重放期间收到的档位通知不再丢弃 |
| 2026-12-27 | 复审（提交前）后的修订：Claude 的临时配置与设置文件清理不再让异常逃逸（`rmSync` 各自包 `try`，Windows 上被占用的句柄不能把 agent 进程带走）；工具面复核的预算与本仓验证脚本对齐（20 次 × 500ms），并在每条 prompt 前再做一次实时复核，迟到的连接可以治好会话、仍连不上则保持关闭；`hooks/list` 的 `warnings` 只上屏提示、不据此拒绝（真实 CLI 的正常返回可能带警告，未实证前拒绝会误伤所有对话模式会话）；外部会话守卫同时看任务记录（早期外部任务只写了 `providerId`）并提到排队分支之前；ACP 在 resume 失败回退 `session/new` 时清掉重放期间记下的档位；Codex 忽略他轮完成时上屏提示；网关的取消键改用 `JSON.stringify(id)`（数字 1 与字符串 "1" 不再撞键）；`onResult` 与工具面复核的 promise 补 `.catch`（worker 没有 `unhandledRejection` 兜底） |
| 2026-12-27 | 第二轮复审（提交前）后的修订：ACP 的只读钉档要求 resume 结果与重放期间上报的档位**两者都与钉住的档位一致**，否则照常 `session/set_mode` 并等 agent 自己确认（只读边界上不接受「其一为准」）；Codex 的 `turn/started` 不再覆盖运行轮次的 id（另一轮的开始与结束都上屏提示）；`hooks/list` 的条目形状不可读（缺 `hooks` / `errors` 数组）按读不出来拒绝；Claude 的实时复核确认连上后清除会话级判定，另两处同步 `rmSync` 各自包 `try`（模型目录与握手失败不再被清理异常掩盖） |
| 2026-12-28 | 用户要求把 Agent 设置只放在设置页：面板输入框底部不再提供 Agent 后端选项（原后端切换器与外部后端模型切换器移除），选择与该后端自己的模型改在设置页「Agent 后端」行完成并随 `settings.json` 保存（`agentBackend` / `agentBackendModel`，在磁盘边界收窄）；面板按已保存的选择随下一条消息发送，外部 Agent 回答时不显示内置模型切换器；已保存的后端在设置页探测后不再可用时切回内置 Agent 并在行内说明；由外部 Agent 回答过的会话改回内置后端时，拒绝提示改为指向设置页；独立 CR 后的修订：设置行只在探测结果不早于当前选择时才回退（另一个窗口刚选中的后端不会因本窗口的过期列表被写回内置 Agent），点击即时生效并作废在飞的读盘、切换后端时清掉旧模型、设置页重新显示时重新探测、读写失败各自提示；外部后端在别的 Agent 回答过的会话上开新会话时面板给出提示，后端会话起不来时的报错指向设置页；第二轮独立 CR（复审）后的修订：探测结果按**发起时**的选择盖章（探测在飞期间落地的选择变更不再被它当作新鲜证据，而是重新探测）；外部后端在会话文件里没有可续写游标（别的 Agent 回答过，或分叉）时由 agent-core 发 `notice` 说明本次从新会话开始（主进程侧按任务记录的启发式判定已撤掉）；后端自身的失败（会话起不来或回合失败）都带上设置页路径；读盘重试不再留下过期定时器；`verify:external-agent` 增加「选择变更落在探测在飞期间」「点击落在重新检测在飞期间」两条竞态用例（把盖章改回返回时会失败）；第三轮独立 CR（复审）后的修订：回退写带上期望值（`SettingsExpectation`），由主进程在串行保存里与磁盘比对，别的窗口在此期间做出的决定不会被覆盖；回退先在界面上生效，自己的写入回声不再被当作别人的决定（提示不再偶发丢失）；无上下文提示每个会话只说一次；点击保存改为计数并补卸载守卫，模型行在后端不可用时禁用 |
