# 0033. Agent 能力沉淀：提示词引导 + 内置 skill-creator

- 状态：已采纳（2026-12-18 用户确认，2026-12-29 修订保存位置，见 PRD §10 第 62 项）
- 日期：2026-12-18
- 关联：[ADR 0032](0032-discover-extensions-skills.md)（发现机制，本决策的底座）、[ADR 0018](0018-local-mode-repl.md)（本机模式信任模型：行为契约 + 审计）、[ADR 0002](0002-reuse-pi-agent.md)（能力经 pi SDK 接入）、[ADR 0009](0009-external-plugins.md)（产品插件通道，本决策不动）

## 背景

本机模式的可复用逻辑已有任务级形态（REPL `globalThis` 持久 + `writeHelper` helper 模块），但任务结束即销毁。Tabbit/Browser-use 的复盘（见 Tabbit 调研 03 §9.3）表明「允许 Agent 按任务需要补齐/沉淀能力」是 Coding 路线的组成部分；ADR 0032 已打开 pi 扩展与技能发现，机制底座齐备，缺的只是**沉淀通道**。

用户 2026-12-18 确认（当日两次修订收敛）：提供 skill 与 extension 两种沉淀机制；写入时机两种——用户主动要求，或 Agent 识别到重复路径后提议；**以对话内确认为门**，不做独立确认 UI；**不新增专用工具**，系统提示词只做引导，skill 生产方法由默认安装的 skill-creator 技能按需提供。

## 决策

2026-12-29 修订保存位置。PI 浏览器自有的技能和扩展目录作为默认位置。用户明确要求保存到全局时，采用用户指定的路径。仅指定全局范围时，跨 Agent 共享技能落在 `~/.agents/skills`，pi CLI 技能和全局扩展落在共享 pi CLI 配置目录的相应子目录（由 `PI_CODING_AGENT_DIR` 指定，缺省为 `~/.pi/agent`）。Agent 先展示完整草稿和目标路径，再经用户同意落盘。本修订取代下文原决策对共享目录的写入限制。

1. **零新增工具，沉淀走既有文件能力**：Agent 用 pi 内置 `write` 工具（绝对路径、自动建父目录）把沉淀物写入 `<agentDir>/skills/<name>/SKILL.md`（流程知识，轻路径）或 `<agentDir>/extensions/<name>/index.ts`（pi 扩展，default export 注册工具，仅在真正需要新工具入口时）。工具面不因沉淀而扩大——这正是 Browser-use「不为文件操作能完成的事加 harness 工具」教训的本义。
2. **系统提示词只做引导**：LOCAL_PROMPT 说明何时提议（用户要求 / 重复路径）、目标目录（`__AGENT_DIR__` 运行时注入，`withAgentDir`）、确认契约（先在回复中展示完整草稿、用户同意后才写）、生效时机（仅新本机会话）、禁止越界（`~/.agents/skills` 与 `~/.pi/agent` 不可写）。SKILL.md 的生产方法不进提示词。
3. **默认安装 skill-creator 与 extension-creator 两个内置技能**：skill-creator 取自 Anthropic 官方版（claude-plugins-official，Apache-2.0，与本仓库同协议）裁剪适配——保留创作指南核心（capture intent / 编写结构 / progressive disclosure / 写作模式 / description 触发优化 / 改进方法），Claude Code 专属的评测基建（子代理跑批、benchmark viewer、python 脚本）替换为轻量测试环（新会话试跑）。extension-creator 为本仓库原创——pi 扩展写法指南（skill vs extension 取舍、`pi.registerTool` 最小可运行示例、execute 返回形状、坏扩展只记加载错误、新会话测试环）。两者随 `packages/agent-core/skills/` 分发，worker 启动时 `installBundledSkills` 复制进 `<agentDir>/skills/`（缺失才装，已装副本永不覆盖——用户改动优先；删除目录后下次启动重装）。提示词对两条路径都只指路不内联指南，需要时模型按需 read 对应技能的 SKILL.md。
4. **确认门是对话，不是 UI**：与 ADR 0018 的「行为契约 + 审计」同级信任模型，transcript 留全程证据。
5. **生效时机为新会话**：发现只发生在会话创建/重载（ADR 0032），本会话不热加载——天然构成持久化确认点。对话模式不加载技能与扩展，无此指引。

## 备选方案

- **专用工具 create_skill / create_extension**（本日初版，已实现后被用户否决）：bash/write 本可写、工具无执行层拦截、徒增 API 面与上下文占用；且格式校验价值有限（提示词模板 + skill-creator 指南已覆盖，坏文件可下次修复）。删除。
- **面板确认卡片**（draft → UI 确认 → 宿主落盘）：硬门更稳，但用户明确选择对话确认即可。落选——若提示词契约遵循率不佳再升级。
- **提示词内联完整 SKILL.md 生产指南**（本日中版，已实现后被用户否决）：指南约千 token 常驻每个本机会话；默认安装 skill-creator 后按需加载，常驻成本降为一行技能列表。采纳后者。
- **宿主侧跨任务重复检测**：一期用提示词启发式（模型在会话内感知重复路径后提议）。落选为后续项。
- **写入共享 pi CLI 目录或 `~/.agents/skills`**：写用户自有目录的爆炸半径超出 PIB 边界（且会波及其他 Agent 工具）。落选。
- **整装上游 skill-creator 不裁剪**：其评测流程依赖 Claude Code 子代理机制与 python 基建，在 PIB 内不可执行，模型会照做失败。裁剪适配并保留溯源标注。

## 后果

- 正面：沉淀通道零新增 API 面；skill-creator 按需加载，常驻成本仅技能列表一行；上游指南成熟（description 触发优化、progressive disclosure 等）；Apache-2.0 同协议无摩擦。
- 代价与已知风险：确认门是行为契约非硬拦截（本机 bash 理论可绕写——ADR 0018/0030 已接受的信任模型）；提示词新增约百 token；坏 extension 产生 pi 加载 error 条目（已核实上游加载器隔离错误、不炸会话）；内置 skill-creator 随应用更新不自动覆盖已装副本（删除可重装，接受）。
- 许可合规：适配版保留上游 LICENSE.txt 与来源标注（修改声明在 SKILL.md 头注释），符合仓库 Apache-2.0 NOTICE 惯例（read-frog 事件后的纪律）。
- 后续关注：提示词契约遵循率；skill-creator 的实际触发与产出质量；沉淀物使用率（若低，考虑宿主侧重复检测立项）；上游 skill-creator 更新的同步节奏。
- 验证：`tools/agent-capability-promotion.test.mjs` 覆盖安装幂等与不覆盖已装副本、write 工具路径端到端（写 SKILL.md/扩展 → 新会话列出技能 + 扩展工具注册执行）；`tools/agent-prompt-e2e.test.mjs` 覆盖提示词契约断言。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-18 | 首次记录：create_skill / create_extension 双工具方案 |
| 2026-12-18 | 用户修订一：删除专用工具，改提示词引导 + pi write 工具直写 |
| 2026-12-18 | 用户修订二：SKILL.md 生产指南不进提示词，默认安装裁剪适配版 skill-creator（Apache-2.0 溯源），按需加载 |
| 2026-12-18 | 补充：新增原创 extension-creator 内置技能（pi 扩展写法指南），extension 路径同样按需加载，提示词仅指路 |
| 2026-12-29 | PIB 自有目录作为默认保存位置。用户明确要求时可保存到全局目录，写入前展示草稿和目标路径并取得同意。 |
