# W-history-drawer · 历史抽屉 · 展开态结构

- 日期：2026-12-12（晚间轮）
- 驱动：自动（CDP）
- 截图：`screenshots/2026-12-12/pm/cell-history-drawer{2,3}.png`（OAB）、`screenshots/2026-12-12/tabbit/cell-session-list.png`（Tabbit）

## OAB 实测

- 抽屉无 `role="dialog"`、类名不含 drawer——探测脚本首搜失败的原因。
- 真实入口：`#agent-sidebar` 内按钮，`aria-label` 在 `展开历史会话` / `收起历史会话` 间切换；点击后侧栏展开显示会话列表。

## Tabbit 实测（2.0.47）

- 侧栏常驻会话列表；`新对话`、`搜索对话` 为 aria-label 图标按钮（侧栏折叠时只剩展开图标）。

## 结论

- 结构差（IA 层面）：OAB 是面板内开合抽屉，Tabbit 是常驻侧栏会话列表 → backlog B-019（涉及面板信息架构重排，待决策）。
- 会话点击原地加载行为两侧一致（W-history-inplace，2026-12-11 已对齐）。
