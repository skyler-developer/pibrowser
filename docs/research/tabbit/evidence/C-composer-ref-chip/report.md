# C-composer-ref-chip — 引用 chip 已插入文本流（2026-12-13 首次双侧对比）

驱动：自动（OAB：@ 弹层点选行 / Quartz 真实拖拽选区；Tabbit：「添加引用内容」按钮 → 标签页页签 → 滚动至行可见 → 真实点击）

## Tabbit 侧（NTP composer，CDP 9333）

- chip 内联在 `[contenteditable]` 文本流中（编辑器文本 `​Example Domainexample.org/​`）
- 形态：134×24，背景透明，radius 999px，border 0px solid rgba(255,255,255,0.08)，字号 14px/500，文字色 rgb(255,215,183)（暖橙强调色）
- 文本 = 页面标题 + 域名连排；证据 tabbit.json / tabbit-popup-rows.json（弹层行数据）；弹层展开态另见 tabbit-popup.json（采样时已关闭，空数组留痕）；截图 screenshots/2026-12-13/tabbit-ref-chip.png

## OAB 侧（NTP composer，CDP 60960）

- 页面 chip `.composer-chip-reference`：117×22，bg rgb(63,63,64)（实底），radius 999px，border 1px solid rgb(91,91,92)，12px/400，color rgb(213,213,211)
- 选区引用 quote chip `.quote-chip`：468×28，bg rgb(91,91,92)，radius 7px，14px/400，右侧 24×24「移除来自 … 的选文引用」按钮
- 证据 oab.json / oab-quote-chip.json；截图 oab-ref-chip.png / oab-quote-chip.png

## 结论（候选差异 → 落库 B-023）

能力两侧一致（引用 chip 内联插入文本流）。形态差异：
1. 字号/字重：Tabbit 14px/500 vs OAB 12px/400；
2. 配色：Tabbit 暖橙文字 + 透明底 vs OAB 灰字 + 实底灰胶囊 + 1px 边框。
按「候选 ≠ 结论」挂 backlog B-023 待定性。
