# C-composer-mode-switched · 模式 · 切换到本机后

- 日期：2026-12-12（晚间轮）
- 驱动：自动（CDP）
- 截图：`screenshots/2026-12-12/pm/cell-mode-switched{,2}.png`（OAB）、`screenshots/2026-12-12/tabbit/cell-mode-local.png`（Tabbit）

## OAB 实测

- 模式药丸为 `bar-pill` 按钮，`aria-label="对话"` / `aria-label="本机"`（文本内容匹配失败的原因：图标药丸无可读文字）。
- 点击「本机」后 `aria-pressed` 翻转，composer 形态无其他变化（无模式说明条、无 chip 移动）。

## Tabbit 实测（2.0.47）

- composer 工具条前置三档图标药丸：对话 / 云端任务 / 本地任务；点击「本地任务」后选中态切换。

## 差异

- 档数：OAB 双模 vs Tabbit 三模；「云端任务」OAB 无对应能力（纯本地交付）→ backlog B-016（能力差，不建议照搬）。
- 切换后的形态变化：两侧一致——均为药丸选中态翻转，无额外 UI 反馈。矩阵 N2 目标（切换后焦点回输入器）本轮未逐键复验，沿用 2026-12-09 走查结论。
