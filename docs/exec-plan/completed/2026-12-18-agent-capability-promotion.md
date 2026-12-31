# Agent 能力沉淀：提示词引导 + 内置 skill-creator

- 状态：待验收（2026-12-31 归档；实现、测试与文档回写已提交 `239cc9a`，2026-12-18，仅剩下列验收）
- 剩余验收：真实模型下的沉淀链路（提示词契约遵循率：先展示草稿、用户同意后才写）；打包安装包内 asarUnpack 的内置技能读取与安装；前置条件是 API Key 与安装包构建环境
- 解除条件：两项验收通过并回写到本文件与 ARCHITECTURE.md 后，状态改为「已完成」
- 创建：2026-12-18
- 对应里程碑：MVP 迭代（本机模式能力扩展；衔接 ADR 0032 的发现机制）

## 1. 目标（Goal）

让本机模式 Agent 在用户确认后，把重复劳动沉淀为持久能力：skill（`<agentDir>/skills/<name>/SKILL.md`，流程知识，生产方法由默认安装的 skill-creator 技能按需提供）与 extension（`<agentDir>/extensions/<name>/index.ts`，pi 扩展注册真实工具）。**不新增专用工具**——Agent 用 pi 内置 `write` 工具直写，系统提示词只做引导。触发时机两种：用户主动要求；Agent 识别到重复路径后提议——两者都以**对话内确认**为门。

## 2. 范围（Scope）

- 做：`packages/agent-core/skills/` 两个内置技能——skill-creator（Anthropic 官方版裁剪适配 + LICENSE.txt 溯源）与 extension-creator（原创，pi 扩展写法指南含最小可运行示例）；`bundled-skills.ts` 安装器（worker 启动装入 agentDir，缺失才装、已装不覆盖）；LOCAL_PROMPT 引导行 + `withAgentDir` 运行时注入；端到端测试（安装幂等/不覆盖、write 工具路径 → 新会话发现）；ADR 0033、PRD §10 第 62 项、ARCHITECTURE、electron-builder asarUnpack 回写。
- 不做：create_skill / create_extension 工具（初版方案，用户否决——见 ADR 备选）；面板确认卡片（对话确认即门）；跨任务重复检测的宿主统计（提示词启发式先行）；extension 源码校验（pi 加载器隔离坏扩展为 error 条目，不炸会话）；上游评测基建（子代理跑批、benchmark viewer、python 脚本——PIB 无此运行面，换轻量测试环）。

## 3. 背景（Context）

- 层 1/2 已落地（2026-12-18）：REPL `globalThis` 持久 + `writeHelper/loadHelper/helpers` 任务级 helper 模块。
- 层 3 机制底座 = ADR 0032：本机模式发现 pi user 级扩展与技能；发现只发生在会话创建/重载，**不热加载**——天然构成持久化确认点。
- pi 加载器行为（已核实 `pi/packages/coding-agent/src/core/extensions/loader.ts`）：单扩展导入/工厂失败被 try/catch 隔离为 error 条目，不影响会话创建。
- pi `write` 工具接受绝对路径并自动建父目录（已核实 `tools/write.ts`）。
- 设计沿革（当日两次修订）：① 初版 create_skill/create_extension 双工具 → 用户否决（bash/write 本可写、工具无拦截徒增 API 面）→ ② 提示词内联完整指南 → 用户修订（指南常驻千 token，改默认安装 skill-creator 按需加载）→ 定稿。

## 4. 约束（Constraints）

- 持久化一步必须过用户：提示词契约（先在回复中展示完整草稿、用户明确同意后才写）；transcript 留全程审计。
- 应用 agentDir 的技能和扩展目录为默认保存位置。用户明确要求时可保存到全局目录，规则见 ADR 0033 的修订。
- 生效时机为**新会话**；工具返回与提示词均明确告知当前会话不受影响。
- 内置 skill-creator：Apache-2.0 同协议，保留上游 LICENSE.txt 与来源/修改标注（read-frog 事件后的许可纪律）；已装副本永不覆盖（用户改动优先，删除目录可重装）。
- 对话模式不注册相关指引与发现（ADR 0032 语义自洽）。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | ADR 0033 与 PRD §10 第 62 项登记（含两次修订记录） | ADR + PRD |
| B | skill-creator 裁剪适配（保留创作指南核心，评测基建换轻量测试环）+ LICENSE.txt | `packages/agent-core/skills/skill-creator/` |
| C | `bundled-skills.ts` 安装器、worker 接线、`withAgentDir` 注入、LOCAL_PROMPT 引导、asarUnpack | 代码 |
| D | 端到端测试 + prompt 断言 | tools/ 两个测试文件 |
| E | 全量验证与文档回写 | 本文件 + ARCHITECTURE + 验证记录 |

## 6. 验证（Verification）

| 项 | 方式 | 通过标准 |
|---|---|---|
| 安装 | installBundledSkills 幂等、不覆盖已装副本 | 测试全绿 |
| 沉淀链路 | 会话 1 用 pi write 写 SKILL.md/扩展 → 会话 2 断言技能列进系统提示、扩展工具注册且执行 | 测试全绿 |
| 提示词契约 | LOCAL_PROMPT 断言（引导、默认目录、全局写入条件、同意门、生效时机） | agent-prompt-e2e 全绿 |
| 无回归 | `pnpm test`、`pnpm verify:task-browser` | 全绿 |

## 7. 进展记录

- 2026-12-18（下午）：初版 A–E 完成（create_skill/create_extension 双工具方案，测试全绿）。
- 2026-12-18（晚）：用户两连修订——删工具改提示词引导；指南移入默认安装的 skill-creator。已按定稿重做：capabilities.ts 删除，新增 skills/skill-creator + bundled-skills.ts，prompt 改 `__AGENT_DIR__` 引导，测试重写 3/3 绿。
- 2026-12-18（夜）：补齐 extension 路径的指南缺口（删 create_extension 后丢了 registerTool 示例与坏扩展行为说明）——新增原创 extension-creator 内置技能，提示词对两条路径都只指路；测试更新 3/3 绿。

## 8. 风险与未验证项

- 提示词契约的模型遵循率（先展示草稿再写）未用真实模型实测——真机验收项。
- 内置 skill-creator 随应用更新不自动覆盖已装副本（接受；删除可重装）；上游更新的同步节奏待定。
- 打包后 asar 内读取已加 asarUnpack 保险，但未在真实安装包上验证（下次发版走查）。
- 跨任务重复检测为提示词启发式，宿主侧统计未做，按使用反馈决定是否立项。
