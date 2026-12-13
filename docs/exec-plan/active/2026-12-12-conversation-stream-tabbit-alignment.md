# 会话流展示对齐 Tabbit（ADR 0022 落地）

- 状态：进行中
- 日期：2026-12-12
- 决策依据：[ADR 0022](../../adr/0022-conversation-stream-tabbit-alignment.md)、[ui-parity-matrix](../../reference/ui-parity-matrix.md) §0 第 7 项

## 目标

会话流展示不再特有保留 OAB 独有形态，以 Tabbit CDP 实测为准逐行对齐；结构化浏览器证据只留在会话日志。

## 已完成（2026-12-12，随本轮提交）

- 浏览器回执 UI 收敛为一行状态药丸：删除会话流中的 `.browser-issues` 错误码卡、结果摘要与恢复提示（AgentPanel.tsx / agent-entries.ts / agent-panel.css）；`shell-ui.cjs` receipt 断言改为「证据文本不出现在 UI」。数据契约与持久化不变。

## 待办（按行处置，每项先取 Tabbit 实测再动）

| # | 行 | Tabbit 对应 | 处置方向 |
|---|---|---|---|
| 1 | 结果行（`entry.result`：「已完成 · 用时 · N 次工具调用」） | 回合药丸（执行步骤 + 用时）；接管/拒绝态并入回合状态 | 结果信息并入回合药丸后删除独立行；接管/拒绝态的可见性由回合状态文字承载 |
| 2 | 回合元信息行（模型 + token） | 底部动作条（复制/模型下拉/分叉/时间），已对齐 | 回放路径核对后删除独立行 |
| 3 | 当前页条 | 无对等物（Tabbit 用引用 chip 承载来源） | 评估并入 @ 引用 chip 或删除；涉及 F1/F5 引用链路，与矩阵 N5 一并决策 |
| 4 | 「浏览器任务」阶段摘要措辞 | 阶段行为类别摘要（「浏览了网页」等） | 按 §7.6 阶段行摘要规则改写，一轮一类 |

## 验收

- 每完成一行：Tabbit 同位置 CDP 属性表进矩阵对应行；`PI_BROWSER_VERIFY_ONLY=shell` 相关断言更新并通过；当日报告记录对照证据。
- 全部完成后：DESIGN.md §7.7「会话流」小节删除已退场行的条目；ARCHITECTURE.md Shell UI 一节同步。
