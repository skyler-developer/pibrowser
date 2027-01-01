# 外部 Agent 后端：面板会话连接本机 Codex / Claude Code

- 状态：进行中
- 创建：2026-12-27
- 对应里程碑：M1 MVP 迭代（PRD §10 第 85 项）

## 1. 目标（Goal）

让 PI 浏览器的面板会话可以选择由用户本机已装的 Codex 或 Claude Code 担任大脑：外部 CLI 自带模型、工具与权限体系，PI 浏览器提供浏览器上下文、浏览器执行面与行为契约。落地后同一套 provider 契约可以继续扩展 DeepSeek Harness 等 ACP 型 Agent。

## 2. 范围（Scope）

- 做：
  - 新增顶层包 `packages/external-agent`：provider 契约（`ProviderAdapter` / `BackendSession` / `ToolBridge`）、6 个浏览器工具的声明、Codex 适配器、Claude Code 适配器、通用 ACP 适配器（以 DeepSeek Harness 为首个验证目标）、注册表与 conformance 测试。
  - `packages/agent-core` 接线：窄事件到既有 `AgentEvent` 的单点映射、后端选择、`BrowserToolHost` 实现（标签清单、只读页面快照、整段脚本运行、认领、回执查询、结束任务）。
  - 桌面接线：设置页「Agent 后端」管理（2026-12-28 起后端选择与该后端自己的模型都在设置页，面板输入框不再提供 Agent 后端选项）；macOS 与 Windows 同批。
  - 文档回写：`ARCHITECTURE.md` 源码地图、对外契约文档、PRD §10 与 ADR 索引（ADR 与 PRD 已先行）。
- 不做：
  - pi Agent 委派外部 CLI 作为子代理。
  - 跨后端 fork / 续写统一（一期用「PI 事件日志 + 后端 resumeCursor」双轨）。
  - 自动安装 CLI、自动写入其他 Agent 的配置或 skill 目录。
  - 线程读写、rollback、语音、子代理等 ego 式大契约面积。
  - 第三方 provider 插件包（一期只有内置注册表）。

## 3. 背景（Context）

- 决策：[ADR 0040](../../adr/0040-external-agent-backend.md)（已采纳，含扩展性对标）。
- 对标：[ego lite 侧边栏接入本地 Agent CLI](../../research/browser-use-codex-ego-lite.md) §6。
- 复用：ADR 0018 的 per-task REPL 与回执、ADR 0021 的认领池、ADR 0028 / 0039 的 token 门控控制面、ADR 0020 的面板事件契约。
- 现状：面板固定 pi 会话；仓库内没有 MCP / ACP / app-server 实现。

## 4. 约束（Constraints）

- 纯 BYOK、不过项目服务器；外部后端用用户自己的账号，界面明示用量归属。
- 新包不依赖 Electron、Playwright、pi，运行时零依赖桌面与 agent-core；契约自带窄事件词汇。
- 宿主收口权限：终点动作、站点名单、页面认领由 PI 浏览器判定；provider 原生开关只用于减少打扰。
- 对话模式只给 `browser_tabs` / `browser_read_page`；`browser_run` 仅本机模式。
- macOS 与 Windows 同批；不改用户的 `~/.codex`、`~/.claude`、`~/.dsh` 配置。
- 依赖走官方源；新依赖需在 ADR 与本计划记录。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A ✅ | 契约与骨架：`packages/external-agent` 的包配置、契约类型、工具声明、注册表、eslint 边界规则 | 新包可 typecheck；`tools/boundary-rules.test.mjs` 增加用例 |
| B ✅ | Codex 适配器：`codex app-server` 传输（JSONL、帧上限、背压）、`initialize` / `thread/start` / `turn/start` / `turn/interrupt`、`dynamicTools` 与 `isolatedDynamicTools`、指令与权限参数、`item/tool/call` 服务、probe 与版本门槛、模型分页与隐藏项过滤 | 脚本化替身下两档跑通；真实 CLI 待登录 |
| C ✅ | Claude Code 适配器：本机 `claude` CLI 的 stream-json 与控制协议、回环 MCP 网关、`--tools ""` / `--strict-mcp-config` / `--setting-sources ""` / `--settings {"disableAllHooks":true}` / `--restricted` 的只读档、`can_use_tool` 交宿主、模型目录来自初始化应答 | 脚本化替身 + **真实 Claude Code 客户端**验证网关；真实回合待登录 |
| D ✅ | agent-core 接线：窄事件 → `AgentEvent` 映射、后端选择、`BrowserToolHost` 实现与只读页面快照能力、会话双轨 | 面板事件、回执在外部后端下可见 |
| E ✅ | 桌面接线：面板「Agent 后端」切换器、外部后端模型切换器、设置页探测与重新检测、主进程后端身份与排队保留 | Electron 端到端验证通过；Windows 待验收 |
| F ✅ | 通用 ACP 适配器 + DeepSeek Harness（app bundle 解析、session config options、`session/resume`、回环网关注入） | 第三个 provider 走通用路径；真实 dsh 握手验证通过 |
| G ◻ | 验证与回写：单测、conformance、verify 脚本、双端真机、评测复跑、`ARCHITECTURE.md` 与契约文档 | 进行中 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `pnpm typecheck`、`pnpm lint`、`pnpm test` | 新包边界用例通过，既有测试不回退 |
| B / C | 适配器单测 + 本机真实 CLI 手工与脚本验收 | 只读问答、交互任务、取消、resume 均可跑通 |
| D | `tools/` 单测 + `verify:task-browser` / `verify:external-cli` | 面板事件与回执不丢、不串任务 |
| E | `verify:ui` / 设置页走查（macOS；Windows 待验收） | 连接、切换、错误提示可用 |
| F | dsh 真机 + conformance 套件 | 通用 ACP 路径可用，dsh 两档可跑 |
| G | `pnpm test`、相关 verify、`evaluation/` 固定回归组 | pi 后端无回退；两轮 CR 通过 |

## 7. 风险（Risks）

- Codex `app-server` 标 `[experimental]`，`dynamicTools` / `isolatedDynamicTools` 需版本门槛与契约快照漂移检测。
- 事件语义差异大，未知事件必须丢弃或降级，不能污染面板时间线。
- 权限双轨叠加（provider sandbox/approval × PI 模式）可能出现「看起来只读、实际可写」。
- 会话双轨（PI 事件日志 + 后端 resumeCursor）在跨后端续写与回放上语义不一致。
- 工作区有并行改动（`apps/mobile`、`packages/companion-protocol`、`agent-core` 的 `protocol.ts` / `worker.ts`、桌面 main/renderer）：本计划的改动必须增量、可重读，动手前重新核对被改文件。
- 官方 Claude Agent SDK 已因许可证与体积落选（见 §9）；新包至今**零依赖**，若将来引入依赖需评估体积与安装脚本策略（`pnpm-workspace.yaml` 的 `allowBuilds`）。

## 8. 进展（Progress）

- 已完成：调研与 ADR 0040（已采纳）；阶段 A–F 全部落地（契约与注册表、Codex 适配器、Claude Code 适配器 + 回环 MCP 网关、agent-core 接线、面板与设置页、通用 ACP 适配器 + dsh 注册）；统一 conformance 套件；三个 verify 脚本；ADR/本计划的实现期修订。
- 已完成（续）：独立 CR 一轮，3 项阻塞（ACP 对话模式只读不成立、Claude 只读档参数未实证且 `--permission-mode default` 不是合法取值、ACP 中断宽限定时器会误杀下一轮）与 9 项重要问题全部修复并复测；conformance 增加对话模式只读用例，网关补 413 与客户端断开用例。
- 已完成（再续）：复审（第二轮 CR）又抓到 3 项阻塞与 6 项新问题——Codex 的 `thread/resume` 不接受 `dynamicTools` / `isolatedDynamicTools`（对话模式改为不续写、每轮收紧策略）、ACP 只读档匹配会误判（改为 id/名称以只读词开头，并等 agent 的 `current_mode_update` 确认）、Windows 的 `.cmd` 起不来（走 shell 启动并逐参数引用，MCP 配置改写临时文件）——以及 ACP 停止后的权限/迟到输出、Codex 握手失败与主动关闭的收场、分叉继承后端游标等，均已修复并补测试。
- 已完成（三续）：第三轮独立 CR 又抓到 2 项阻塞与 8 项重要问题——Windows 的 shell 启动会**吞掉空串参数**（`--tools ""` 于是吃掉后一个选项，只读档在 Windows 上错位，探测却照样成功）、ACP 只读档的确认仍是「有机会才校验」（超时即视为通过）——以及插件 hooks 在只读档里照样执行命令、硬中断后死会话被复用、`markForked` 失败被吞、`stop()` 早退绕过进程组清理、引用规则不全、进程组 id 复用风险、中断兜底被自己的请求拖后、ACP 在 `applySelection` 期间丢中断。全部修复：空串输出 `""`、含 cmd 元字符的参数拒绝而不是改写；Claude 只读档补 `--settings {"disableAllHooks":true}` 与 `--restricted`；ACP 改为 fail-closed 并在偏离时真正中止；会话暴露 `alive`；中断先挂表再发请求；`markForked` 失败即让分叉失败；进程组在 CLI 退出时就结束。真实 Claude Code 2.1.335 的验证脚本改用适配器自己的参数并加了权限规则与插件 hook 的正反对照，`pnpm test`（663 项）、`tsc -b`、`eslint`、三个 verify 与 Electron 端到端全部通过。
- 已完成（四续）：第四轮独立 CR 又抓到 3 项阻塞与 8 项重要问题——**Codex 只读档没有排除 hooks**（`isolatedDynamicTools` 的描述里没有 hooks，`ThreadStartParams` 也没有开关，而 Codex 的 hooks 会执行命令）、**ACP 偏离只读档位后不会重新钉住且会话仍被复用**、**Claude 的 `prompt()` 在 `await set_model` 期间吞掉停止**——以及 Windows 进程树缺口、引用元字符集、托管 hooks 未覆盖、ACP `stop()` 的 interrupted 结算被 `onClose` 抢先、握手窗口内「钉住又放开」、`supportsRestricted` 缓存与匹配过粗、`session/load` 型 agent 的对话模式是死路。全部修复：Codex 只读档以 `--disable hooks` 启动并用 `hooks/list` 实证（列不出或列到已启用 hook 即拒绝）；ACP 任何偏离都结束会话且 `current_mode_update` 不再被「已取消」丢掉；Claude 先建轮次再 await；Codex/ACP 排空 stderr 并把尾部带进握手错误，Codex `initialize` 超时放宽到 60 秒；`quoteForCmd` 改为「需要时加引号、真正危险才拒绝」；宽限期做成适配器选项，conformance 新增「agent 忽略 cancel 被兜底切断」。`pnpm test`（674 项）、`tsc -b`、`eslint`、三个 verify 与 Electron 端到端全部通过。
- 已完成（五续）：提交前的第五轮独立 CR 抓到 1 项阻塞与 6 项重要问题——**子进程缺 `'error'` 监听**（spawn 失败会打死整个 agent 进程）、Codex `hooks/list` 的 fail-open（忽略 `errors`，只认 `enabled: true`；警告改为只上屏提示）、Claude 的工具面守卫只在有轮次时生效、网关对 `tools/call` 没有上限、Codex 的 `turn/completed` 不校验轮次 id、轮次结束或被停止后仍向宿主请求审批、Claude 的临时配置文件在异常路径残留、ACP 在 resume 重放期间丢弃档位通知——全部修复并补测试。
- 已完成（六续）：提交前复审又抓到 2 项重要问题与 10 项小问题——Claude 读流回调里的同步 `rmSync` 会在 Windows 上重演「打死 agent 进程」、工具面复核的 5 秒预算偏紧且判定后无法自愈——以及 `hooks/list` 的 `warnings` 会误拒真实会话、外部会话守卫漏掉只写了 `providerId` 的旧任务且排在排队分支之后、ACP 回退新会话时沿用重放期的档位、网关取消键撞键、`onResult` 的未处理拒绝等，全部修复并补测试（轮次 id 护栏、`mcp_status` 不被支持、进程存活各一条）。
- 已完成（七续）：第二轮复审的 1 项重要问题（ACP 重放期上报的档位会跳过钉档确认）与 8 项小问题全部修复，并补了 ACP 重放档位、网关取消键、`hooks` 条目形状三条用例。
- 已完成（八续，2026-12-28）：用户要求把 Agent 设置只放在设置页——面板输入框底部的后端切换器与外部后端模型切换器移除（`BackendSwitcher.tsx` 删除），选择与该后端自己的模型改在设置页「Agent 后端」行完成并随 `settings.json` 保存（`agentBackend` / `agentBackendModel`，在磁盘边界收窄，切换后端时清掉旧模型）；面板只读取已保存的选择并随下一条消息发送，外部 Agent 回答时不显示内置模型切换器；已保存的后端在设置页探测后不再可用时切回内置 Agent 并在行内说明；由外部 Agent 回答过的会话改回内置后端时，拒绝提示改为指向设置页。`verify:external-agent` 改为经设置页切换后端并选择模型，断言设置页的模型选择真的到达 Codex 的 `thread/start` 与 dsh 的 `session/set_config_option`，并覆盖「已保存的后端不可用 → 切回内置」；Windows 待验收。
- 已完成（九续，2026-12-28）：独立 CR（只读子代理）抓到 1 项阻塞与 3 项重要问题——**设置行会用过期探测结果把另一个窗口刚选中的后端写回内置 Agent**、用户不打开设置页时面板既不回退也不指路、设置页隐藏期间不重新探测、跨 Agent 续写会静默丢上下文——以及点击后界面弹回、读盘失败提示不清、回退提示先于落盘等小问题。全部修复：回退只在探测结果不早于当前选择时写入，否则先重新探测（首次读盘不算变更，避免每次打开设置页探测两遍）；点击即时生效、作废在飞的读盘并以当前列表为据，保存失败时显示实际存的值；设置页重新显示时重新探测，读写失败与探测失败分开提示；单选的可执行文件与探测细节挂 `aria-describedby`；外部后端在别的 Agent 回答过的会话上开新会话时面板给出提示行，后端会话起不来时的报错指向设置页；`verify:external-agent` 补上工具条无任何后端控件/文案、切换后端清模型、目标模式被清除与 `settings.json` 落盘断言，agent-core 补「会话起不来时指向设置页」用例。
- 已完成（十续，2026-12-28）：复审（第二轮独立 CR）确认第一轮的阻塞**只被收窄、没有被关死**——探测结果在「返回时」盖章，探测在飞期间落地的选择变更（另一个窗口刚选中的后端）仍会被当作新鲜证据写回内置 Agent——另有「点击的保存期间 settle 被挡掉后没人重跑」「回合期失败（最常见的 CLI 已登出）不带指路」「跨 Agent 提示漏掉分叉（重新回答每次都分叉）」三项重要问题。全部修复：探测结果按**发起时**的选择盖章，在飞期间落地的变更一律重新探测；保存完成后重跑 settle；无游标（别的 Agent 回答过或分叉）的回合由 agent-core 发 `notice`（主进程侧按任务记录的启发式判定撤掉），后端自身的失败（会话起不来或回合失败）都带设置页路径；读盘重试不再留下过期定时器；`verify:external-agent` 增加「选择变更落在探测在飞期间」「点击落在重新检测在飞期间」两条竞态用例——把盖章改回「返回时」复跑即失败，证明用例不空转。
- 已完成（十一续，2026-12-28）：第三轮独立 CR（只读）确认第二轮各项已关闭、没有新的阻塞项，但指出回退写仍是「盲写」——别的窗口的更新决定若尚未被本行观察到（本行读盘之前，或主进程写盘后尚未广播），回退仍会覆盖它——以及回退提示会被自己的写入回声当作「别人的决定」而偶发丢失、无上下文提示在存活会话上每轮重复。修复：`settings.save` 增加期望值（`agentBackend` / `agentBackendModel`），`SettingsStore.update` 在串行保存里与磁盘比对，不一致即拒绝（`SETTINGS_CHANGED_ELSEWHERE`），回退带上它并在被拒时安静重读；回退先在界面上生效、成功后再给提示；`startsWithoutContext` 发完即清；点击保存改为计数并补卸载守卫，模型行在后端不可用时禁用。新增 `tools/settings-store.test.mjs` 用例「期望值不符的保存被拒绝且不落盘」，agent-core 用例补「同一存活会话第 2 轮不再提示」。把探测盖章改回「返回时」复跑 `verify:external-agent` 会失败，说明两条竞态用例不空转。
- 当前状态：阶段 G（验证与回写）进行中——文档回写完成，剩余真实账号回合、Windows 与评测复跑，以及 §12 挂账项中尚未关闭的两项（全局焦点环 CSS 的实际范围、重新加载按钮的悬停提示入口）。
- 下一步：真实登录后的 Codex / Claude Code 回合与 Windows 验收；评测固定回归组复跑。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-27 | 语义为面板 Agent 整体替换，不做 pi 委派 | 用户确认 | pi 委派外部 CLI |
| 2026-12-27 | 新增顶层包，追求低耦合；契约自带窄事件词汇 | 用户确认 + 约束 8 | 放进 `packages/agent-core` |
| 2026-12-27 | 工具面按通道注入：Codex 进程内声明（`dynamicTools`），Claude Code 与 ACP 走回环 MCP 网关 | 本机 Codex 0.179.0 协议实证；Claude 的 CLI 与 ACP agent 只能经 MCP 接收工具 | `pibrowser-cli` shell 路径；stdio 代理；全走网关 |
| 2026-12-27 | 对话模式给只读工具，不给 `browser_run` | 用户确认 + ADR 0024 只读契约 | 对话模式完全不给浏览器工具 |
| 2026-12-27 | 扩展性按 provider 契约 + 注册表 + conformance；dsh 为 ACP 首个验证目标 | ego lite 机制与边界分析 | 硬编码 provider 枚举 + switch |
| 2026-12-27 | Claude Code 改为驱动本机 `claude` CLI + 回环 MCP 网关，不用官方 Agent SDK | SDK 许可证「All rights reserved」+ 8 个平台二进制可选依赖；用户诉求是连接自己装的 CLI；CLI 只能经 MCP 接收工具 | 引入 SDK（进程内 MCP）；stdio 代理进程 |
| 2026-12-27 | 回环网关只绑 127.0.0.1、每会话 bearer token、随会话销毁 | 单机桌面场景；不写用户配置；不携带本方凭据 | 无 token 的开放端口；stdio 代理 |
| 2026-12-27 | 对话模式下 Claude 不加载用户设置（`--setting-sources ""`），并且关掉 hooks（`--settings {"disableAllHooks":true}`）与用 `--restricted` 再收一层 | 只读契约要协议级成立；实测 `--setting-sources ""` 只挡设置源，已安装插件自带的 hooks 仍会在只读会话里执行命令 | 只靠 `--setting-sources ""`；`--bare`（强制 API-key，订阅账号不可用）；`--safe-mode`（会连本网关一起关掉） |
| 2026-12-27 | 探测不出的登录态按「未知」处理（仍可选择），首次回合给出登录提示 | 探测命令可能超时或被钥匙串阻塞；直接隐藏会让已登录用户找不到入口 | 未知即不可用 |
| 2026-12-27 | 外部后端下隐藏目标模式与「切换模型」入口 | 这些是 pi 的能力，外部后端没有对应开关，展示即假入口 | 保留并忽略 |
| 2026-12-28 | Agent 后端的选择与该后端自己的模型只在设置页，面板输入框底部不提供该选项 | 用户要求 | 保留面板切换器 |
| 2026-12-27 | ACP 后端进入对话模式必须钉到 agent 自己声明的只读档位，否则拒绝该轮 | 只读是硬契约；只靠「网关只给只读工具 + 拒绝权限请求」管不住 agent 自带工具 | 接受风险；按 agent 是否请求权限来推断 |
| 2026-12-27 | Claude 只读档不传 `--permission-mode`，并用 `--allowedTools` 预批本网关工具 | CLI 的档位里没有 `default`；`--permission-prompts none` 会把需要询问的工具一并拒掉 | 传 `plan`（会连只读工具一起禁掉） |
| 2026-12-27 | 探测结果用结构化原因码，文案由界面本地化 | 适配器在 worker 里，拿不到界面语言 | 适配器直接出中文句子 |
| 2026-12-27 | 子进程按进程树回收，进程退出时清场，外部会话 30 分钟空闲回收 | CLI 会再开子进程；孙进程持有管道会让关闭挂住；长期持有的会话会一直占着进程与端口 | 只杀直接子进程 |
| 2026-12-27 | Codex 对话模式不续写线程，本机模式续写时每轮带 `approvalPolicy` / `sandboxPolicy` | `thread/resume` 的契约里没有 `dynamicTools` / `isolatedDynamicTools`，续写无法重新隔离或重新声明工具面 | 续写后靠沙箱参数收紧（工具面仍可能是旧的） |
| 2026-12-27 | ACP 只读档只认 id/名称以只读词开头的档位，并且**必须**等 `current_mode_update` 确认（fail-closed） | 描述里的顺带提及与否定式名称都会误判；`session/set_mode` 的应答里没有档位，不确认就等于没钉住 | 匹配任意含 read-only/plan 的文本；超时视为通过（fail-open） |
| 2026-12-27 | Windows 上 `.cmd` / `.bat` 走 shell 启动：空串参数输出 `""`，需要时加引号，含 cmd 元字符的参数**拒绝**而不是改写；Claude 的 MCP 配置写进 0600 临时文件 | Node 18.20 起拒绝直接 spawn `.cmd`；shell 启动用空格拼接参数会吞掉空串（`--tools ""` 于是错位）；token 不该出现在进程列表里 | 直接 spawn（Windows 起不来）；命令行内联 JSON；静默删掉元字符 |
| 2026-12-27 | 分叉出的会话从新的后端会话开始 | 两个会话同时驱动同一个 CLI 会话会互相写坏上下文 | 继承游标 |
| 2026-12-27 | Codex 只读档以 `--disable hooks` 启动 app server，并用 `hooks/list {threadId}` 实证，列不出或列到已启用的 hook 就拒绝该会话 | `isolatedDynamicTools` 只说「无继承指令、无 MCP、无内置工具」，`ThreadStartParams` 没有 hooks 开关，而 hooks（user / project / plugin / mdm 来源）会执行命令；`hooks` 是 stable 特性开关 | 只靠 `isolatedDynamicTools`；不验证（fail-open） |
| 2026-12-27 | ACP 一旦偏离只读档位就结束整个会话（轮次中、轮次间、停止之后都算），`current_mode_update` 不被「已取消」丢掉 | 只让「这一轮」失败会让下一条消息复用一个已经不在只读档位的会话 | 只判这一轮失败；丢弃取消期间的档位通知 |
| 2026-12-27 | Windows 引用：空串输出 `""`；含空格或 `()&|<>^` 加引号；含 `"%!` 与换行才拒绝 | 括号与空格在引号内是字面量（带括号的用户名很常见），只有引号、百分号、感叹号与换行无法安全穿过 shell | 一律拒绝（会误伤合法路径）；静默删字符 |

## 10. 意外与发现（Surprises & Discoveries）

- 本机 Codex 0.179.0 的 `thread/start` 支持客户端声明 `dynamicTools`，服务端以 `item/tool/call` 回服务；`isolatedDynamicTools` 提供协议级「无继承指令、无 MCP、无内置工具」线程；工具结果可回文本、图片与结构化内容。因此一期不需要 MCP 网关与 token。
- 本机 DeepSeek Harness 0.2.2-rc.5 是 profile 启动器：`dsh --profile acp` 随应用发布，`--patch` 可叠加我们自己的补丁，`--dump-config` / `--dump-config-schema` 可做漂移检测；不在 PATH，需从 app bundle 解析；resume 有 cwd 与写句柄约束。
- ego lite 的适配器契约是隐式结构化（约 30 个方法），provider 注册是硬编码枚举 + switch，未发现 conformance 测试；我们改为显式接口 + 注册表 + conformance。
- 仓库有并行工作流正在修改 `agent-core` 与桌面层文件，本计划需在每次动手前重新读取。
- 官方 `@anthropic-ai/claude-agent-sdk` 的许可证是「© Anthropic PBC. All rights reserved」，并带 8 个平台二进制可选依赖；驱动用户自己的 `claude` CLI 既避开法务问题，也更贴合「连接本机 Claude Code」的诉求。
- 真实 Claude Code 2.1.335 无需登录即可完成 `initialize` 控制握手并返回模型目录；`--tools ""`、`--setting-sources ""`、`--strict-mcp-config` 与 HTTP MCP（带 `Authorization` 头）都被真实客户端接受；`mcp_call` 控制请求可以在不发起模型回合的情况下真实调用网关工具——据此写了 `verify:external-agent-claude`。
- 真实 DeepSeek Harness 0.2.2-rc.5 的 ACP 面比 0.4.x schema 新：用 `session/resume` / `session/list` / `session/close`，模型与推理档位走 `session/set_config_option { configId, value }`（没有 `session/set_mode` / `session/set_model`），`mcpCapabilities.http` 为真，`promptCapabilities.image` 为假；适配器两条路径都实现了。
- Electron 验证脚本必须在应用 ready 之前**同步** `require` 外壳入口，否则 `remote-debugging-port` 开关落不下去，agent 进程会因连不上 CDP 而退出（`verify/external-agent.cjs` 已按此写）。
- 桌面应用从 Finder 启动时 PATH 往往不含 nvm / Homebrew 目录，CLI 探测因此加了常见安装目录与应用 bundle 路径。
- CR 复核发现：`claude --help` 的 `--permission-mode` 取值里没有 `default`（适配器原先传了它）；`--permission-prompts none` 会自动拒绝一切需要询问的调用，因此本网关的工具必须进 `--allowedTools`——真实客户端的 `list_permission_rules` 已确认预批生效。
- CR 复核发现：dsh 的 `session/new` 不返回 `modes`，对话模式无法在协议层收口，于是改为「没有只读档位就拒绝该轮」。
- CR 复核发现：ACP 的中断宽限定时器没有校验轮次，会把 10 秒内的下一轮误结算成已取消（Claude 适配器有护栏，ACP 漏了）。
- 复审发现（第二轮）：Codex 0.179.0 的 `ThreadResumeParams` 里既没有 `dynamicTools` 也没有 `isolatedDynamicTools`，且 `additionalProperties` 不是 false——续写时这两个字段会被静默忽略；`TurnStartParams` 则有 `approvalPolicy` / `sandboxPolicy` / `permissions`，可以逐轮收紧。
- 复审发现（第二轮）：Node 自 18.20 / 20.12 起拒绝不带 shell spawn `.cmd` / `.bat`（CVE-2024-27980），而探测走的是带 shell 的 `runCommand`——探测会成功、每一轮启动却会失败。
- 复审发现（第二轮）：`session/set_mode` 的应答体是空的，档位是否真的切过去只能靠 agent 自己的 `current_mode_update` 通知确认。
- 复审发现（第三轮）：Node 的 `shell: true` 用空格拼接参数，**空串参数会消失**——`--tools ""` 于是吃掉后一个选项，只读档在 Windows 上整体错位，而探测（`--version`）不含空参数所以照样成功。
- 复审发现（第三轮）：真实 Claude Code 2.1.335 的 `--setting-sources ""` 只挡 user/project/local 三类设置源；**已安装插件自带的 hooks 照常加载并执行命令**（自建插件的 `SessionStart` hook 实测触发）。`--settings {"disableAllHooks":true}` 能关掉它们且不影响本网关与订阅认证；`--bare` 关 hooks 但强制 API-key（OAuth 与钥匙串都不读）；`--safe-mode` 会把 `--mcp-config` 的网关一起关掉；`--restricted` 可用且额外收窄 13 条内置工具。
- 复审发现（第三轮）：`start()` 用 `{...session}` 包装会话时会把 `alive` 这个 getter 快照成常量——包装必须显式转发 getter，否则「会话是否还活着」永远是创建时的值。
- 复审发现（第三轮）：子进程退出后进程组 id 可能被复用，所以进程组在 CLI 退出时（pid 仍是本次 spawn 的）就结束，而不是等到之后的 dispose。
- 实测（真实 Claude Code 2.1.335）：先以 `--permission-mode bypassPermissions` 建会话，再用只读档 `--resume` 同一个 session id，`current_permission_mode` 回到 `default`、收窄规则仍是 103 条——续写不会带回先前的权限档位，「本机模式切到对话模式后继续同一会话」因此不会放宽。
- 复审发现（第四轮）：Codex 0.179.0 有完整的 hooks 体系（`HookEventName` 含 `sessionStart` / `preToolUse` / `permissionRequest`，`HookSource` 含 user / project / plugin / mdm，`hooks/list` 可列出某个已加载线程的 hooks，`--dangerously-bypass-hook-trust` 说明已授信的 hook 会照跑），而 `isolatedDynamicTools` 不覆盖它；`hooks` 是 stable 特性开关，可用 `--disable hooks` 关掉。
- 复审发现（第四轮）：真实 `codex app-server` 启动时会向 stderr 写大量插件市场同步警告，而适配器的 `start()` 没有排空 stderr（只有 `listModels` 排了）——管道写满会卡死进程；本机这次启动还卡在插件同步（`~/.codex/.tmp/plugins/.git/shallow.lock` 残留锁 + GitHub 429），120 秒内没有应答 `initialize`，因此真实 CLI 的 `hooks/list` 往返这次没能验证。
- 复审发现（第四轮）：Claude 的 `prompt()` 在 `await controlRequest({subtype:"set_model"})` 之后才建立轮次，期间按停止会被 `interrupt()` 直接返回而丢掉——与 ACP 上一轮的同类问题，只修了 ACP 一侧。

## 11. 结果与复盘（Outcomes & Retrospective）

进行中（阶段 G）。已验证与待验收见 ADR 0040 的「验证」一节；本计划的偏差与决策见 §9、§10。

## 12. 合并提交 CR 的挂账项（2026-12-28）

把两条工作线合并成一个提交推送前，独立 CR（只读子代理）对整份 diff 提了 2 条阻塞与 6 条应修。阻塞（插件入口隐藏的记录与 `VERIFY-SKIPPED` 标记、安装版外部 Agent CLI 默认开启的后果披露）与应修里的交付目录停顿自动保存、设置读失败时静默回落到内置 Agent 已在本次提交内处理；下列各项确认存在、暂不在本次提交内修，记在这里待后续处理：

- 图标抓取只查站点名单（`apps/desktop/src/main/index.ts` 的 `faviconAllowed` 对非任务页直接放行），没有按页面自身的网络策略收窄：任意标签页声明的 http(s)/file 图标地址都会由宿主带着该分区的 cookie 与 Referer 发出，任务页还少了它自己的 scheme 白名单。（2026-12-29 已修：`faviconAllowed` 只放行 http(s) 图标地址、任务页仍查站点名单，`FaviconStore.fetch` 同样拒绝非 http(s)，只有与页面同源的图标才带该分区的 cookie 与 Referer。）
- 书签把图标字节写进 `bookmarks.json`：`selfContained` 只对 `pibrowser-icon:` 地址限 256KB，页面自己声明的 `data:` 图标原样透传、写入时不校验长度，也没有总量上限（`apps/desktop/src/main/favicons.ts`、`apps/desktop/src/main/bookmarks.ts`）；该文件每次启动整读、每次书签变更整写，会无界增长，`favicons.ts` 的 `failures` 表也按（分区, 地址）无上限增长。（2026-12-29 已修：`cleanBookmarkFavicon` 只收 `data:image/` 且 ≤350,000 字符或 ≤8KB 的 http(s) 地址，`fitIcons` 限定图标总量 4 MiB 并先丢最旧条目的图标；`favicons.ts` 的 `failures` 表上限 256 条、按最旧淘汰。）
- 全局焦点环 CSS 的实际范围超出规范文字：`input:not([type=checkbox], …)` 把 `number` / `date` / `range` / `file` / `color` 也去掉了焦点环，并整条删掉了地址栏 `.input` 的聚焦描边（`apps/desktop/src/renderer/src/app.css`）；规范 v3.38 只承诺文本类 `input` 与 `textarea`。
- 重新加载按钮的悬停提示被删（`apps/desktop/src/renderer/src/AddressBar.tsx`），右键与长按的三种刷新失去唯一发现入口，文档未记录该移除。
- 建议项：图标被 LRU 逐出后不会自愈（`packages/plugin-sdk/src/tabs-view.tsx`）；旧图标跨导航残留会触发对上一页站点的再次请求（`apps/desktop/src/main/tabs.ts` 的 `page-favicon-updated`）；`verify/external-agent.cjs` 的两个竞态用例用同窗口 `settings.save` 模拟「另一个窗口」；`ARCHITECTURE.md` 删掉了 `pnpm dist:mobile:android` 的「重复 prebuild 就地更新 / `-clean` 重新生成」说明。
- 第二轮 CR 追加的建议项：`agent.ts` 的守卫只挡「没带后端而设置有后端」，不挡反向——渲染进程快照过期（另一窗口刚切回内置或换了后端）时，带旧 `backend` 的提示照样放行；`verify/external-agent.cjs` 的两个竞态用例用绝对计数（`probes() >= 4` / `>= 5`）判断再探测，前面探测次数一变就失去区分力。

- 2027-01-01（Windows 实机）：`verify/external-agent.cjs` 补齐 Windows `.cmd` 替身（codex / claude / dsh），`verify:external-agent` 在 Windows 11 上通过：设置页探测、失效后端回退内置、后端与模型切换、Codex 与 DeepSeek Harness 的只读对话回合均正常。真实账号回合与真实 CLI（未安装）验证仍待。
