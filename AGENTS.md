# AGENTS.md — Agent 协作入口

> 本文件是所有 AI Coding Agent（CatPaw、Codex、Claude Code 等）进入本仓库的第一站。
> 它只负责指路和立规矩；事实本身写在根目录规范与 `docs/` 下的长期文档里，这里不重复。

## 项目一句话

**PI 浏览器**（仓库与代码标识 `pibrowser`）：开源的 AI 原生主浏览器（对标 Tabbit）。你描述目标，它带着你的登录态完成跨网页与本地文件的任务，并交付可下载的结果。

- 命名约定：对外产品名是 **PI 浏览器**（安装包、Dock、应用菜单、窗口标题与对外文案）。代码与仓库统一用词干 `pibrowser`：包作用域 `@pibrowser/*`，JS 标识符 `piBrowser`（如 `window.piBrowser`），环境变量与常量 `PI_BROWSER_` 前缀，内部协议 `pibrowser://`，应用 ID `com.pibrowser.*`。旧代号 OpenAgentBrowser / `oab` 已退役，新代码不再使用；只在识别历史评测证据时保留（见 ADR 0023，旧用户数据迁移已随 ADR 0037 移除）。
- 形态：Electron 独立浏览器，纯 BYOK，纯本地交付，Apache-2.0，支持 macOS 和 Windows
- 当前阶段：M0 与 3 个基准任务已完成，已进入 MVP 迭代；功能现状见 [`ARCHITECTURE.md`](ARCHITECTURE.md) 与 PRD，进行中事项见 `docs/exec-plan/active/`

## 开始前先读（按顺序）

| 顺序 | 文档 | 回答什么问题 |
|---|---|---|
| 1 | [`ARCHITECTURE.md`](ARCHITECTURE.md) | 当前代码怎么组织、边界在哪里、如何构建和验证 |
| 2 | [`DESIGN.md`](DESIGN.md) + [UI 与交互规范](docs/reference/ui-interaction-guidelines.md) | 界面怎么设计、怎么验收 |
| 3 | `docs/README.md` | 文档地图：什么问题去哪份文档找，新内容写到哪里 |
| 4 | `docs/product/开源Agent浏览器-需求文档-v0.1.md` | 产品范围与验收；§10 保留 M0 Demo 验收及决策沿革 |

`docs/` 下的 Markdown 文档（PRD、ADR、ExecPlan、技术设计、调研、任务模板）均已逐份通过公开边界复查并随 Git 分发。少数含内部信息的文档、全部非 Markdown 过程材料（截图、抓取 JSON、探针脚本）与评测证据仍由根目录 `.gitignore` 排除在仓库外（排除清单以 `.gitignore` 为准）；公开文档中对这些本地文件只以代码形式或「未随库分发」标注提及，不做链接。调整排除范围时，先过公开边界复查，再同步更新 `.gitignore` 与 `docs/README.md` 的边界说明。

按任务查阅 ADR、ExecPlan、技术设计和对标调研，不把调研或历史计划当作当前实现规范。

## 不可违背的约束

以下都是已确认决策，Agent 不得在实现中自行放宽；认为需要变更时先向用户提出。

1. **产品形态**：Electron 独立浏览器。不把「CDP 驱动真实 Chrome」做成产品形态（可作内部验证手段）。
2. **模型策略**：纯 BYOK。不做托管模型、免费额度、代付费用，也不经过任何项目服务器中转请求。
3. **交付方式**：纯本地。不提供官方网页发布或分享服务；网页报告输出为自包含 HTML。
4. **Agent 执行**：对话模式通过只读浏览器工具观察与导航；本机模式用 `browser_js` 在任务专属 REPL 中执行 Playwright JavaScript。pi codemode 仍可用于非浏览器编排，不是本机浏览器执行路径。操作结果不明时查原回执和页面证据，不自动重放变更。见 ADR 0018（`docs/adr/0018-local-mode-repl.md`）。
5. **权限按模式**：默认「本机」（未保存过默认模式的配置，ADR 0034），可用文件工具和 bash，浏览器工具仅能访问任务专用页、显式借入的用户源页，或用户点名后认领的其他标签页，并受站点名单约束；「对话」只读但允许导航。bash 命令不做执行层拦截；登录提交、密码、验证码和支付等浏览器终点交给用户，是模型行为契约，不是硬拦截。会话模式可在任务间隙切换，下一条任务即时以新模式执行；任务运行中锁定，切换同时更新新会话的默认值；已保存的默认模式原样保留；不做逐次确认。现行说明见 [源码地图](ARCHITECTURE.md#permission-modes)，决策沿革见 ADR 0005 / 0006 / 0018 / 0020 / 0030 / 0034（`docs/adr/`）。
6. **壳与 Agent 解耦**：Agent 核心不依赖 Electron API，通过抽象接口访问浏览器与存储。
7. **范围边界**：本轮范围以 PRD §3、§5 和已确认变更为准。PRD §10 第 14 项仅记录 M0 Demo 的不做清单，不覆盖后续已采纳的 MVP 能力；要新增未确认的能力，**先向用户确认，不要顺手实现**。
8. **仓库形态**：monorepo，`apps/desktop` + `apps/mobile`（手机伴侣，ADR 0041）+ `packages/*`；新增顶层包前先向用户确认是否需要拆包。
9. **Agent 核心复用 pi**：基于 pi 的 `@earendil-works/pi-coding-agent` SDK，Agent 侧插件是 pi 扩展，能力扩展通过 `pi.registerTool` 等注册；自研限于规划器、状态机、浏览器适配、交付物。见 ADR 0002（`docs/adr/0002-reuse-pi-agent.md`）。
10. **Agent 运行在 utility process**：Playwright 只在 Agent 一侧的 `packages/browser-adapter`，`apps/desktop` 不依赖 Playwright；两侧只通过一条 `MessagePort` 通信。见 ADR 0003（`docs/adr/0003-playwright-cdp-utility-process.md`）。

11. **产品插件优先**：宿主保留浏览器基础能力与安全边界，可新增或扩展通用原子 API 和挂载区域；其他 UI、交互与功能优先通过插件实现，不在宿主加入插件专用模型或分支。随应用分发的 UI 也可作为内置插件；独立交付的产品插件放在 `packages/`，通过 `@pibrowser/plugin-sdk` 使用公开契约，不反向引用桌面源码。不得把内置插件的权限开放给第三方。见 [架构原则](ARCHITECTURE.md#插件优先与宿主边界)。

12. **macOS 和 Windows 同时兼容**：所有桌面功能新增、修改和缺陷修复都必须从设计阶段考虑两端，并在同一次改动中完成所需适配。按改动范围检查窗口生命周期、系统入口、快捷键、文件路径、Shell 命令和打包等平台差异。两端可遵循各自的系统交互惯例，但都必须能完成预期操作。需要仅支持一端或延后另一端适配时，须事先取得用户确认。

## 工作方式

- **接任务先对齐**：按 `docs/practices/task-template.md` 的六段式（目标 / 参考对象 / 约束 / 非目标 / 验收方式 / 工作方式）核对信息；缺关键信息且会影响方向时先问，不要靠猜补齐。
- **新功能涉及桌面 UI 必须遵循规范**：动手前读 [`DESIGN.md`](DESIGN.md) 与 [`UI 与交互规范`](docs/reference/ui-interaction-guidelines.md)，实现后按验收清单验证受影响界面。前者管视觉与动效，后者管交互、可访问性、实现边界与验收；改造旧界面时同步对齐本次改到的部分。
- **复杂任务先建 ExecPlan**：跨模块、多阶段、需要多轮会话推进的任务，在 `docs/exec-plan/active/` 建计划文件再动手，并随推进持续更新（见 `docs/exec-plan/README.md`）。
- **新决策写 ADR**：会改变架构、范围或技术选型的取舍记入 `docs/adr/`；影响用户行为、范围或验收时，更新 PRD 对应章节和 §10 索引。纯技术决策不在 PRD 复述（见 `docs/adr/README.md`）。
- **依赖一律走官方源**：npm / pnpm 由根目录 `.npmrc` 固定为官方 registry；pip 用 `PIP_INDEX_URL=https://pypi.org/simple`。不要为本项目配置或切换到内部镜像，也不要给 Electron / Playwright 二进制设置镜像环境变量。
- **验证强度与改动风险匹配**：改完即做增量检查，提交前收口改动范围并跑相关测试，推送前跑完整检查。汇报时明确说明哪些已验证、哪些未验证、还剩什么风险。
- **双端验收**：桌面功能改动必须分别验证 macOS 和 Windows 上受影响的行为，可使用对应平台的自动化测试或手工验证。涉及系统原生行为时，必须在对应系统上验证。交付时分别记录两端的验证方式和结果。缺少某端运行环境时，明确标记该端待验收。
- **提交前独立 CR**：每次提交前都必须先启动一个只评审不改码的子代理做 CR（评审提示需附完整 diff、改动背景与仓库路径）；根据评审结果评估是否需要修改代码，阻塞问题须修复并复审；评估达到上线标准（评审通过、相关检查全绿）后才能提交并推送，不得跳过 CR 直接 push。无豁免阶段。
- **不泄露内部信息**：代码注释、提交信息、PR 与 issue 中不得出现内部知识库链接、内部文档标题、内部系统地址等公司内部信息。需要说明设计依据时，直接写出理由本身，不写内部出处。
- **文档随代码同步**：代码落地后，把稳定的结论回写到对应的长期文档；过程性内容只写进 ExecPlan。
- **评测走评测专区**：跨产品/跨版本的能力、速度、轮次对比，一律用 `evaluation/` 专区的用例集与驱动（`evaluation/cases/cases.json`、`evaluation/harness/`），取证分层与指标口径先读 `evaluation/methodology.md` 再跑数字；对比指标只能取双侧都可复核的证据层。证据按跑次归档进 `evaluation/evidence/`，只增不改；wire 抓包含登录态与完整模型上下文，永不入库。入库范围是 `evaluation/methodology.md` 与 `.gitignore` 逐文件放行的 `evaluation/harness/` 脚本及 `evaluation/harness/fixtures/` 用例模板（依赖本地工具的参考产品侧驱动与探针除外）；评测目录下新增文件入库前先过公开边界复查，不得含密钥、内部链接与内部文档引用。评测器（harness、方法论、固定回归组）的修改与产品优化分开提交；改过评测器的下一轮，先在改动产品代码前重跑一次基线，前后对比规则见 `evaluation/methodology.md` §8–§9。影响执行效率或行为契约的改动，提交前用该用例集复跑验证无回退。

## 开发环境

- **Node 24.x**：由根目录 `.nvmrc` 钉定，先 `nvm use`
- **pnpm**：由 corepack 按根 `package.json` 的 `packageManager` 提供；corepack 不读项目 `.npmrc` 的 registry，若用户级 npm 配置了镜像，先 `export COREPACK_NPM_REGISTRY=https://registry.npmjs.org`
- **lint**：ESLint
- **API Key**：通过设置页与系统安全存储管理；开发环境可用 `.env` 回退，不入仓库、不写日志

## 代码目录

仓库采用 pnpm workspace（ADR 0001，`docs/adr/0001-monorepo.md`）。目录职责、进程模型、包边界及完整命令只在 [`ARCHITECTURE.md`](ARCHITECTURE.md) 维护。开始改动前检查工作区，保留用户已有的未提交修改。
