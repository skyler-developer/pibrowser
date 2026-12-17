# 0031. 本机模式注入项目规则文件

- 状态：已采纳（2026-12-17 用户确认；已登记 PRD §10 第 60 项）
- 日期：2026-12-17
- 关联：[ADR 0002](0002-reuse-pi-agent.md)（复用 pi，能力通过 SDK 配置接入）、[ADR 0016](0016-project-selection.md)（本地项目选择，会话绑定 cwd）、[ADR 0005](0005-mode-based-permissions.md)（双模式）

## 背景

ADR 0016 让本机会话的 cwd 指向用户选的项目目录，Agent 通过 pi 系统提示的 `<cwd>` 段感知到路径本身。但 pi 原生的 context files 通道（AGENTS.md/CLAUDE.md 注入 `<project_context>`）在 M0 时被 `noContextFiles: true` 一刀切关闭——当时 cwd 只是内部目录，注入没有意义。项目选择落地后，用户选的目录常是带规则文件的代码仓库，Agent 却读不到项目规范，只能靠模型自己发现文件。

宿主注入式感知（如 CatDesk 每条消息拼入工作区路径与各工作区 AGENTS.md 全文）验证了这条路的价值：模型被动读取注入文本即可对齐项目规范，不需要主动探测。pi SDK 1.10 的 `DefaultResourceLoader` 提供 `agentsFilesOverride` 与 `loadProjectContextFiles`，注入无需自研加载链路。

## 决策

1. **本机模式且已选项目的会话，把项目规则文件注入 `<project_context>`。** 加载用 pi 的 `loadProjectContextFiles`（项目目录及其祖先链，`AGENTS.override.md` > `AGENTS.md` > `CLAUDE.md`，每目录一份，git worktree shadow 去重），渲染为 pi 系统提示的既有 `<project_context>` 段。pi 自己的发现保持关闭（`noContextFiles: true` 不变），文件由 worker 显式计算后经 `agentsFilesOverride` 传入——哪些会话带项目规则由宿主决定。
2. **应用自有 agentDir 的规则文件不注入。** pi 的加载函数会把 `<agentDir>/AGENTS.md` 当作全局规则，PIB 的 agentDir 是实现目录，不属于用户对项目的意图，过滤掉。
3. **对话模式与未选项目的会话不注入。** 对话模式只有只读浏览工具，项目规范没有执行载体；未选项目时 cwd 回退到交付目录或内部 chat-cwd，注入那里的 md 没有意义。
4. **会话创建/重载时加载，不做文件监听。** 同一内存会话期间规则文件变更不热更新；会话从文件重载（重启、模式切换、闲置释放后重开）时按当前磁盘内容重新加载。与 pi CLI 会话内行为一致。
5. **LOCAL_PROMPT 增加一句指引**：工作目录是已选项目时，其规则文件以 `<project_context>` 提供，在该目录下的文件与命令遵循它们。

## 备选方案

- **打开 pi 原生 context files 发现（`noContextFiles: false`）**：实现最短，但加载范围由 cwd/agentDir 决定，无法表达「仅本机模式 + 仅项目会话」，对话模式与无项目会话会被动注入，agentDir 全局规则也会混入。
- **每条 prompt 重新拼装注入（CatDesk 式）**：pi 的系统提示是会话级 sections（支持 diff 热更新），逐 prompt 重拼等于重造机制；且 ADR 0016 已定项目按会话固化，无逐条变化的诉求。
- **只注入项目根目录一层**：省掉祖先链，但 monorepo 子目录当项目时丢掉上层规范，偏离 pi/Claude Code 的继承语义。
- **支持多工作区 + 主工作区标记（CatDesk 完整形态）**：与 ADR 0016「一会话一 cwd」模型冲突，read/write/bash 与交付物工具都锚定单根，提示词允诺多根只会制造「提示词说可以、工具拒绝」的错位；属权限边界扩张，超出本次范围。

## 后果

- `packages/agent-core` 新增 `project-context.ts`（`loadProjectRuleFiles`）与 `BrowserAgentSessionOptions.projectContextFiles`；worker 在会话创建/重载时按模式与项目加载。桌面端无改动。
- 项目规则文件全文进入系统提示并随每次模型请求发送（含祖先链，可能到用户 home 目录层的 AGENTS.md），带来已知的提示注入面积：规则文件内容获得系统提示级地位。接受该取舍——与 pi/Claude Code 的既有信任假设一致；项目目录由用户主动选择。
- 历史会话续写时按会话记录的项目重新加载当前规则，不套用当前默认项目（沿用 ADR 0016 第 6 项的恢复链路）。
- 无独立 UI；项目菜单（ADR 0016 第 7 项）不展示「是否含规则文件」状态。
- 验证脚本 `verify/project-context.mjs`（keyless）覆盖加载顺序、候选优先级、agentDir 排除与端到端系统提示渲染。
