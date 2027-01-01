# 0002. Agent 核心复用 pi（SDK、扩展机制与 codemode）

- 状态：已采纳（第 3、4 项的浏览器执行范式已被 [ADR 0018](0018-local-mode-repl.md) 修订：本机模式改 REPL + 真实对象；codemode 保留但退出浏览器策略；第 6 项的「高风险操作转人工确认」已被 [ADR 0005](0005-mode-based-permissions.md) 的「不做任何逐次确认」与 [ADR 0018](0018-local-mode-repl.md) 的终点动作行为契约取代）
- 日期：2026-11-28
- 关联：ADR 0001（monorepo）

## 背景

架构设计要求 Agent 核心具备：观察-动作循环、代码生成执行循环、工具调用、权限确认门、会话持久化、上下文压缩。这些是一个通用 Agent 循环的能力，与「浏览器」无关，自研意味着在 Demo 阶段先把这部分做完才能验证真正的产品假设（双范式在浏览器任务上的成功率）。

可选的复用对象是 [pi](https://github.com/earendil-works/pi)（MIT，与 AGPL-3.0 兼容）。评估基于本地 pi 仓库 main 分支 1.5.2（2026-11-18）。pi 的分层与本项目的对应关系：

| pi 的包 | 提供什么 | 对应本项目 |
|---|---|---|
| `pi-ai` | 多厂商模型调用，已内置 DeepSeek 与 OpenAI 兼容接口 | 模型路由 |
| `pi-agent-core` | `Agent` 类：LLM 循环、工具执行、事件流、中断与插话；`tool_call` 事件可拦截工具 | 观察-动作循环、权限确认门 |
| `pi-codemode` | 模型写 JavaScript 脚本，在 QuickJS 沙箱内运行，脚本通过工具访问外部；有超时与内存上限 | 代码生成执行循环、沙箱 |
| `pi-coding-agent` | SDK（`createAgentSession`）与扩展运行时：`pi.registerTool`、事件、命令 | 插件扩展 Agent 能力 |

## 决策

1. `packages/agent-core` 基于 `@earendil-works/pi-coding-agent` SDK 构建，**插件即 pi 扩展**：浏览器工具、文件工具、交付物工具、事件挂钩和命令都通过 pi 扩展注册。pi 会话是**默认后端与工具运行时**；用户连接的外部 Agent CLI（Codex / Claude Code / ACP）是并列实现，共用同一浏览器执行面与行为契约（[ADR 0040](0040-external-agent-backend.md)）。
2. 自研范围限于 pi 没有的部分：规划器与范式选择、任务状态机、浏览器适配（`packages/browser-adapter`）、交付物生成、回放记录、BYOK 配置界面。
3. **代码生成范式用 pi codemode**：模型生成 JavaScript 脚本，脚本里写循环、状态与断言，通过调用工具间接使用 Playwright。
4. **浏览器工具是 Playwright `page` API 的薄镜像**：动词与参数名尽量照搬，描述注明等价的 Playwright 调用，让模型已有的 Playwright 知识可直接迁移；未覆盖的能力经 `eval_javascript` 兜底。
5. 「Playwright 一级 API」的表述相应澄清为：Playwright 是 `packages/browser-adapter` 的驱动 API，模型侧通过镜像它的工具调用；CDP 兜底不变。
6. 权限分级（架构设计 §6.1）通过 pi 扩展的 `tool_call` 事件实现：脚本内的工具调用同样经过该钩子（pi 1.7.0 已实测），高风险操作转人工确认。（「高风险操作转人工确认」已被 [ADR 0005](0005-mode-based-permissions.md)「不做任何逐次确认」与 [ADR 0018](0018-local-mode-repl.md) 的终点动作行为契约取代：权限按模式划分，不做逐次确认。）

## 备选方案

**只用 `pi-agent-core` + `pi-ai`，扩展机制自研**：依赖最小，但「通过插件扩展能力」需要自己设计一套插件接口，无法复用 pi 的扩展与技能生态，会话持久化和上下文压缩也要自研。落选。

**完全自研 Agent 核心与 worker 沙箱**：模型直接操作 Playwright 的 `page` 对象，最贴近 Tabbit 的原始做法。落选原因：Demo 阶段的工作量主要花在与产品假设无关的通用能力上；codemode 已提供比原设想（worker 隔离 + API 白名单）更严格的沙箱，且工具镜像 Playwright 后，脚本形态差异只在调用入口。

## 后果

- 正面：Demo 可以直接验证「双范式在浏览器任务上的成功率」；沙箱、会话、压缩、技能加载不必自研；后续社区 pi 扩展可被复用。
- 代价：对 pi 的运行时 API 形成依赖，pi 升级时需要跟进；带入了编码代理的概念，需要逐项关闭。
- 设计约束：浏览器工具的覆盖面决定脚本能力的上限，新增 Playwright 能力时要同步补工具，而不是让模型绕过工具。

## 待验证（脚手架 ExecPlan）

- pi 要求 Node ≥ 22.19；Electron 内置的 Node 版本是否满足。
- 需要关闭的编码代理默认行为：默认工具（bash/read/edit/write 等）、`cwd` 与项目信任、上下文文件注入（如 `AGENTS.md`）、pi 自己的设置与凭据存储（应改用本项目的 BYOK 配置）、默认发给模型厂商的 pi 署名头（用 `identity` 改为本项目）。
- codemode 的硬限制对基准任务 3 的影响：脚本无定时器；跨脚本状态只能是 JSON 且总量不超过 1MB；每个进程最多 2 个 worker。若基准任务证明这些限制导致任务无法完成，再立项自研代码沙箱。

## 补充：pi 上游同步纪律（2026-12-04）

不改变上文决策，补充依赖 `@earendil-works/pi-coding-agent` 的升级纪律。背景：pi 处于 pre-stable 快速迭代期（本仓库 1.5.2 与上游 main 之间相隔两千余个提交），`agent-core` 对 SDK 的 import 散布在 `worker.ts`、`deliverables.ts`、`site-blocklist.ts` 等多个文件，且依赖的不只是类型层面的 API，还有默认行为（默认工具、凭据存储、署名头）。同步风险集中在：API 漂移、默认行为静默变化、Node 引擎最低版本抬升（SDK 要求 ≥ 22.19，utility process 用 Electron 内置 Node，抬过头必须先升 Electron）、codemode 硬限制调整。

纪律：

1. **精确钉版**：依赖始终钉精确版本（当前版本以 `packages/agent-core/package.json` 为准）。同步 = 有意识地逐版本 bump，先读对应版本的 CHANGELOG（重点 Breaking Changes）再动手；禁止 `pnpm update` 一把扫过依赖树。
2. **收窄接触面**：`agent-core` 中对 pi 的 import 逐步收拢到一个适配模块，下游代码只依赖该模块。上游破坏面越小，每次同步越便宜。
3. **每次同步跑两道门**：① 重跑本 ADR「待验证」清单（默认工具、项目信任、上下文文件、pi 凭据存储与 BYOK、署名头）；② 跑 M0 的 3 个基准任务作回归。
4. **同步前置检查**：目标版本的 `engines.node` 不得高于所用 Electron 内置 Node；确认 codemode 的超时、内存、状态大小与 worker 数限制未发生影响基准任务的变化。
5. **节奏按需或月度**，不追每个 release。本地 pi 检出（`~/Documents/personal/pi`，不发布）可 `git fetch` 后作为对照上游行为的参照。
