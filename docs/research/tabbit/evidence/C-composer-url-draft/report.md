# C-composer-url-draft — 形态取证补充（2026-12-13）

行为对齐（B-009，提交 033bef0）已确认；本轮补形态。

## OAB 侧首轮取证（2026-12-13 05:35，CDP 60960）

- 菜单 802×107，无边框无阴影，位于编辑器（802×82）下方 56px（菜单顶 y579 − 编辑器底 y523）
- 行「打开网址」：802×32，选中态 bg rgb(43,52,82)（accent 8% 叠加色系），radius 8px，13px/400，右侧 kbd ↵
- 行「发送对话」同构（见转录 URL_DRAFT 输出，JSON 未落盘——首轮 console 输出含完整 actions 数组，文件误被重跑覆盖为 open:false，已注明）
- 截图 screenshots/2026-12-13/oab-url-draft-menu.png

## 复跑失败说明

05:35 首轮成功；05:35 二次复跑因视图已离开 NTP（会话已创建）菜单不再渲染，oab-url-draft.json（open:false）即该次空采，归档为 oab-retry-open-false.json 留痕。首轮几何以截图与本报告记录的转录数值为准。
