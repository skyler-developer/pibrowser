# 0032. 本机模式发现 pi 扩展与技能

- 状态：已采纳（2026-12-18 用户确认；已登记 PRD §10 第 61 项）
- 日期：2026-12-18
- 关联：[ADR 0002](0002-reuse-pi-agent.md)（复用 pi，能力通过 SDK 配置接入）、[ADR 0005](0005-mode-based-permissions.md)（双模式权限）、[ADR 0031](0031-project-context-files.md)（项目规则文件，同类「按需打开 pi 通道」决策）

## 背景

脚手架期定下的「关闭编码代理默认行为」清单（`packages/agent-core/src/index.ts` 头注释）把 pi 的资源发现整体挡在 PIB Agent 之外：skills 用 `noSkills: true` 硬关，extensions 虽无显式开关，但 pi 只扫 `<cwd>/.pi` 与 `<agentDir>`（PIB 指向应用数据目录），实际扫不到任何东西。Agent 的能力因此完全由 PIB 代码内联的 pi 扩展（browser_js、deliverables、goal 等）决定，用户无法把经验沉淀为技能、也无法复用 pi 生态的扩展；连用户在 pi CLI 侧已有的扩展与技能（`~/.pi/agent/`）都进不了 PIB。

与此同时本机模式的 tools 白名单是硬编码名单，pi 的 allowlist 语义是「只有列出的工具启用」，发现的扩展注册的工具即使加载也会被挡掉。

## 决策

1. **本机模式打开 pi 的扩展与技能发现，范围为 pi 的 user 级位置加共享 pi CLI 配置目录。** user 级位置 = 应用 agentDir 的 `extensions/`、`skills/` 与 agentskills 标准目录 `~/.agents/skills`（pi 将其视为用户级技能，自动发现，不做额外过滤）；共享目录 = pi 的 `getAgentDir()`（通常 `~/.pi/agent`，尊重 `PI_CODING_AGENT_DIR`）下的 `extensions/` 与 `skills/`。共享的 `extensions/` 按 pi 自身发现规则枚举出入口文件（根目录或各子目录的 `package.json#pi.extensions` / `index.ts` / `index.js`，以及松散的 .ts/.js，跟随符号链接）逐个传入 `additionalExtensionPaths`，只传入口文件，扩展包内附带的 prompts/themes/skills 不会随之进入；共享的 `skills/` 通过 `additionalSkillPaths` 传入（pi 不会自动扫这个目录）。用户 2026-12-18 明确选择共享 pi CLI 一侧。
2. **对话模式完全不加载发现的扩展与技能。** 发现的扩展连 hook 类贡献都不跑（`noExtensions: true`），技能保持 `noSkills: true`，对话的只读契约不被应用外的任何东西扩大。用户同日明确选择。
3. **本机模式不再传静态 tools 白名单**（省略 `tools` 选项），pi 默认启用内置四件套加全部已注册工具，发现的扩展注册的工具随之生效；对话模式保持显式只读白名单 `[create_chat_browser_tool, read]`。goal 模式的工具基线改为会话创建后回读 `getActiveToolNames()`，发现扩展的工具在 goal 开关切换间保持启用。
4. **项目级 `.pi/` 在本机模式生效（2026-12-18 修订，用户确认）**：选定的项目目录视为受信任，pi 按自身发现规则加载 `<cwd>/.pi/{extensions,skills}` 与从 cwd 逐级向上到 git 根目录（无 git 则到文件系统根）的 `.agents/skills`，与用户级来源合并加载（pi 的合并规则：按路径收集，工具同名时首次注册优先，项目级先于用户级）。信任的边界：系统提示仍由产品拥有——显式传 `appendSystemPrompt: []`，项目的 `.pi/APPEND_SYSTEM.md` 不追加到系统提示（仓库指令经 AGENTS.md 进入 `<project_context>`，见 ADR 0031）；`.pi/SYSTEM.md` 因显式传入系统提示而被忽略；prompt 模板与主题保持关闭；inMemory settings 使项目的 `.pi/settings.json` 不生效。对话模式保持不信任；无项目的本机会话也不信任其 cwd（此时 cwd 是公共交付目录，2026-12-21 补充，与「选定的项目目录视为受信任」一致）。已知接受的风险：项目扩展代码在本机模式自动执行（与 pi/Claude Code 的项目信任同级）；项目扩展可用同名工具遮蔽用户级扩展或 PIB 内联工具（首次注册优先、项目级先加载）——项目代码既已受信任运行，遮蔽不构成额外提权，但作为已知行为记录。
5. **用户的 pi settings（启用/禁用覆盖、packages 清单）不参与。** PIB 使用 inMemory settings，发现的扩展与技能全部按默认启用加载。

## 备选方案

- **把共享目录整个作为 `additionalExtensionPaths` 单条传入**：pi 会把父目录当作「包根」收集其下全部资源类型，prompt 模板与主题也会随之进入（cli 来源不受 `noPromptTemplates`/`noThemes` 过滤），突破保持关闭的隔离面；故改为 PIB 按 pi 自身发现的规则枚举扩展根目录逐个传入。
- **给 pi 上游加开关再升级依赖**：skills 段渲染在 pi 1.10 已不受 customPrompt 门控，扩展/技能发现路径也都够用，没有必须改上游的点；不为一处枚举逻辑付出升级协调成本。
- **项目级 `.pi/` 一并打开**：初版以「自动执行仓库内扩展代码是独立的信任决策」保持关闭；2026-12-18 用户确认与 ADR 0031（项目规则文件已注入系统提示）保持同一信任假设，采纳为本决策第 4 项（仅本机模式，系统提示仍由产品拥有）。

## 后果

- 用户 pi CLI 侧的扩展（如会话事件捕获类）会在 PIB 本机会话中运行，拥有 pi 扩展的全部能力（事件订阅、工具注册），与本机模式权限同级。接受——用户明确要求共享。
- 技能正文不进入系统提示，只有 name/description/location 列表；模型按需用 `read` 加载 SKILL.md。
- 发现只发生在会话创建/重载时；运行期间向共享目录新增扩展或技能不会热加载。
- `BrowserAgentSessionOptions.tools` 从必填改为可选；`discoverExtensionsAndSkills` 默认 false，现有调用方与测试行为不变。
- 旧会话兼容：以本机模式重开旧会话时，pi 按 transcript 里记录的 `toolsAdded`/`toolsRemoved` 净结果恢复工具集，本决策之前录制的本机会话（旧静态白名单含 bash/read/write/edit）重开后内置工具原样恢复，发现扩展注册的工具（默认注册激活的）作为新注册工具激活；已对 2026-12-17 录制的真实会话副本验证，无需迁移。
- 验证：`tools/agent-resource-discovery.test.mjs` 覆盖共享目录扩展加载、其注册工具的端到端执行、技能渲染进系统提示、受信任项目的 `.pi/` 扩展与技能及项目级 `.agents/skills` 在本机模式加载且 `.pi/APPEND_SYSTEM.md` 不进系统提示、发现关闭时项目级与共享级全不加载。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-18 | 首次记录：本机模式发现 pi 扩展与技能（user 级 + 共享 pi CLI 目录），项目级 `.pi/` 保持关闭 |
| 2026-12-18 | 修订第 4 项（用户确认）：项目级 `.pi/{extensions,skills}` 与项目级 `.agents/skills` 在本机模式生效，与 ADR 0031 同一信任假设；系统提示由产品拥有（`appendSystemPrompt: []`），记录同名遮蔽为已知行为；PRD §10 第 61 项同步 |
| 2026-12-21 | 第 4 项补充（实现对齐）：只有选定项目的本机会话信任其 cwd；无项目的本机对话 cwd 为公共交付目录，不加载项目级 `.pi/` 与 `.agents/skills`；PRD §10 第 61 项同步 |
