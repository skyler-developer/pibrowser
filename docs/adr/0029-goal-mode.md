# 0029. 目标模式：本机任务持续执行到目标完成

- 状态：已采纳（2026-12-17 用户确认：仅本机模式、由用户在输入框手动开启；已登记 PRD §10 第 57 项）
- 日期：2026-12-17
- 关联：[ADR 0002](0002-reuse-pi-agent.md)（Agent 核心复用 pi，能力扩展通过 pi 扩展注册）、[ADR 0018](0018-local-mode-repl.md)（本机模式 per-task REPL）、[ADR 0006](0006-terminal-action-gate.md)（终点动作交给用户）

## 背景

PIB 的任务以「模型停下」为结束：worker 的一次 `session.prompt()` 返回就发 `done`，宿主再按回执证据把结果分类为 `done / done-warnings / needs-handoff / needs-review`。这是对已结束一轮的分类，不会让模型继续。多步骤任务里，模型给出一句「已完成」但实际只做了一部分时，用户只能自己发现并追加指令。

Codex、CatPaw 等 Agent 产品提供「目标模式」：宿主在模型外部维持一个循环，模型停下时若目标未达成，自动再跑一轮，直到模型显式报告完成、报告受阻或预算耗尽。

## 决策

1. **循环落在 agent-core 的 pi 扩展里，不改 pi 的 agent loop，也不在宿主侧重发 prompt。** `packages/agent-core/src/goal.ts` 注册 `update_goal` 工具并监听 pi 的 `agent_before_settle`：模型停下且目标仍为进行中时，追加一条 `custom_message` 会话条目（内容为重述的目标、当前轮次和「上轮未调用 update_goal / 上轮报告的障碍」）并请求再跑一轮。续跑消息是会话条目，所以模型可见的内容都能从会话日志重建；pi 自动压缩后目标仍随每条续跑消息重述。
2. **完成必须由模型显式报告。** `update_goal({ status: "complete", summary })` 要求说明核对了什么证据；未调用即停止只会触发续跑。`blocked` 需要连续 3 轮报告同一障碍才停止，期间续跑消息要求换路径。
3. **止损是轮次预算。** 一次目标最多 8 次模型运行（含用户自己的那条，常量 `GOAL_MAX_TURNS` 在宿主 `apps/desktop/src/main/agent.ts`）；一次运行指 pi 的一次 agent run，其中可含多次工具调用，到模型停下为止。超出以「目标未完成：已达轮次上限」结束。token 用量沿用面板已有的累计显示，不另设上限。
4. **终点动作交给用户时暂停目标。** 浏览器登录/站点拦截回执（`AUTHENTICATION_REQUIRED` / `SITE_ACCESS_BLOCKED`）把目标置为 `handoff`，本轮结束后不再续跑；任务结果仍按既有规则给 `needs-handoff`。（原含「破坏性命令门」，已由 [ADR 0030](0030-remove-bash-destructive-gate.md) 取消。）
5. **一个目标就是一个任务。** 续跑在同一个 `session.prompt()` 内完成：同一个 promptId、同一个任务记录、同一个 REPL 和任务浏览器、同一个停止按钮。`update_goal` 只在目标 prompt 期间通过 `setActiveToolsByName` 激活，结束后恢复会话原有工具集，普通本机任务和对话模式不提供该工具。
6. **仅本机模式，用户手动开启。** 输入框工具条在模式药丸旁提供「目标模式」开关（对话模式不显示）；开关只作用于下一条任务，任务被接受后自动复位。对话模式即使带上该标志，主进程也会丢弃。
7. **面板如实呈现。** 目标开始与每次续跑各出一行「目标模式 · 第 N/M 轮」；结束时按状态出一行说明。结果行在目标未完成时写「目标未完成」而不是「完成」，任务记录的结果为 `done-warnings`（`needs-handoff` / `needs-review` 优先级不变）。

## 备选方案

**宿主循环**：`finishPrompt` 时若目标未完成再调 `AgentProcess.prompt()`。复用现成的排队续跑，但每轮是新 promptId——新的任务记录、任务目录、任务浏览器和 REPL（JS 变量丢失），面板每轮多出一行「完成」，与「任务 = prompt」的既有假设冲突。落选。

**用 `agent_end` 加 `sendUserMessage` 续跑**：可行，但 pi 在 `agent_end` 之后还要做重试与压缩，而 `agent_before_settle` 正是为此设计的最终边界，续跑消息以条目形式提交不存在入队时序问题。落选。

**所有任务默认启用**：省一次点击，但每条消息都可能变成多轮，按 BYOK 直接放大用户的模型费用；且多数问答类请求不需要。落选，改为显式开关。

## 后果

- 正面：多步骤任务不再因模型一句总结而提前结束；实现全部在 pi 的公开扩展 API 上，升级 pi 时由类型检查暴露变化。
- 代价：开启后 token 消耗成倍；弱模型可能从不报告完成（由预算兜底）或过早报告完成（由「说明核对证据」的要求缓解，尚无硬校验）。
- 后续关注：用 `evaluation/cases` 对比开关前后的完成率与轮次；评测器的完成判定以结果行为准，目标模式下一个任务多轮，跑对比前需先重建基线。
