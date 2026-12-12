# C-composer-actions-menu — 形态取证（2026-12-13）

## OAB 侧（CDP 60960，NTP 视图）

- 菜单截图 screenshots/2026-12-13/oab-text-draft-menu.png（与 URL 草稿菜单同容器同构：802 宽、行高 32、radius 8px、选中态 rgb(43,52,82)）
- JSON 两次采样均 open:false（首轮 probe 选择器取值为 undefined、复跑视图已离开 NTP），形态几何以截图为准；动作集 = 打开网址/发送对话/Bing 搜索 + suggestions（代码与首轮截图证实）

## Tabbit 侧

- 无对应菜单：非 URL 草稿 Enter 本轮三次尝试均未发送（需编辑器持有焦点/选区，未能复现键盘发送路径），实际发送入口是工具条最右 32×32 按钮（无 aria-label，DOM click 后提交成功）；Tabbit 未观察到操作菜单形态
- 本格结论：**OAB 特有菜单（能力差，OAB 多出的入口）**，已在 N1 行为对齐时确认保留（OAB 菜单承载 URL/对话分流）；Tabbit 无形态可对照，记「单侧形态，无对照（2026-12-13）」
