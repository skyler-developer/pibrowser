# C-composer-error · 输入器 · 提交失败错误条

- 日期：2026-12-12（晚间轮）
- 驱动：自动（三种触发路径尝试，均未达）
- 截图：`screenshots/2026-12-12/pm/cell-composer-error{,2,3,4}.png`

## 目标状态

OAB composer 提交失败时输入器上方出现错误条：`.agent-action-error`（`role="alert"`），文案「项目目录不可用，输入已保留。请重新选择项目或不关联项目后再发送。」（代码核实：AgentPanel.tsx actionError 分支）。

## 触发尝试与结果

1. **URL 导航失败**：向 `tabs.navigate` 提交不可达域名 → 导航 resolves，壳渲染错误页兜底，不产生 actionError。截图 cell-composer-error.png。
2. **项目目录缺失**：向 `projects.json` 注入路径不存在的历史项目（`/tmp/oab-gone-dir-xyz`）并重启 dev 实例 → 菜单中出现该选项，但点击选择后应用静默回退为「不关联项目」，无错误条；提交的任务照常以无项目运行。截图 cell-composer-error{2,3,4}.png。（观察：缺失项目在**选择时**被上游校验拦截回退，而非留到提交时——这本身是合理行为，副作用是提交期错误条在此路径下不可达。projects.json 已还原。）
3. **跨窗口占用**：需要第二窗口持有同一会话，CDP 自动化未构造（成本高、污染窗口状态）。

## 结论

- 行为：未触发（三路径受限，无可靠自动触发路径；后续轮次可评估第二窗口方案）。
- 结构/文案：仅代码核实（`.agent-action-error` role=alert + 文案常量），无运行时取证。
- Tabbit 侧对应提交失败态本轮同样未制造。
- 格保持「触发受限」状态，不视为功能 bug：现有实现让错误更早收敛（选择时回退），提交期错误条是否另有可达路径待人工确认。
