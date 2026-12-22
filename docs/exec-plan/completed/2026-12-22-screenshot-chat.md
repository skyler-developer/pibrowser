# ExecPlan：截图对话

- 状态：待验收（2026-12-23 补记归档；实现与自动化验证已随 c5daf52 入库，仅剩下列人工验收）
- 剩余验收：① 真机 280 / 360 / 560px 与深浅色下的入口、框选层、工具条与选区观感走查；② 带标注截图随下一条手动发送的消息传给图片模型并在历史回放中确认（前置条件：已配置图片模型）
- 解除条件：上述验收通过并回写本计划 §8 / §11 与 [UI 对齐矩阵](../../reference/ui-parity-matrix.md) A20 后，状态改为「已完成」
- 创建：2026-12-22（2026-12-23 按已落地事实与 PRD §10 第 75 项补记）
- 对应里程碑：M1 MVP（PRD §5.2、§10 第 75 项）

## 1. 目标（Goal）

网页侧栏、查看菜单或全局 ⌥⌘E 打开鼠标所在显示器的全屏框选窗口：用户框选、移动、调整选区并标注、复制、保存，或点击 Chat 把裁区作为行内图片 chip 插入发起时的草稿。截图随下一条手动发送的消息按已配置的 BYOK 模型传递，并在本地历史回放。

## 2. 范围（Scope）

- 做：独立框选窗口（`--pibrowser-area-capture` 隔离渲染端 `AreaCaptureView.tsx`；主进程 `area-capture.ts` 取鼠标所在显示器一帧、检查屏幕录制权限、校验 PNG 签名 / IHDR 尺寸 / 4096 边与 20 MB 上限）；选区外约 40% 黑遮罩、1px 灰色轮廓、八个控制点与像素尺寸；深色圆形工具条（Chat / 标注 / 保存 / 撤销 / 关闭 / 复制）；键盘空格建初始选区、方向键移动、Shift + 方向键调整、Enter 添加到草稿；Chat 把裁区作为行内图片 chip 插入发起时的草稿并回焦；Esc、切换标签或页面导航关闭旧框选并保留草稿；菜单项「截图对话」与全局 ⌥⌘E（不可注册时由菜单快捷键兜底）。
- 不做：多显示器拼接、滚动长截图、图层化标注编辑（仅基础标注与撤销）。

## 3. 背景（Context）

- 产品：PRD §5.2、§10 第 75 项。视觉：`DESIGN.md` §7.5「截图对话」。交互：`docs/reference/ui-interaction-guidelines.md` §4.3 与 §8 验收项。对标与偏差：`docs/reference/ui-parity-matrix.md` A20 与 §11。源码地图：`ARCHITECTURE.md`（`area-capture.ts`、`AreaCaptureView.tsx`、`window.piBrowserAreaCapture`）。

## 4. 约束（Constraints）

- 框选窗口是独立隔离渲染端（独立 preload 全局 `window.piBrowserAreaCapture`），只把用户确认的裁区 PNG 回传主进程；主进程再校验图片字节。
- 截图进入既有的 prompt 图片链路：单次 9 张、单张 20 MB、单 prompt 50 MB 的限制不变。
- 切标签后草稿仍各自归属原会话；框选窗口持有原始画面，确认前不落盘。
- 用户可见文案走 `t(zh, en)`。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 主进程取屏、框选窗口生命周期、菜单与全局快捷键、PNG 校验与 IPC | `apps/desktop/src/main/area-capture.ts`、`menu.ts`、`index.ts`、`shared/ipc.ts`、`preload/index.ts` |
| B | 框选界面（遮罩、选区、控制点、工具条、标注、复制 / 保存、键盘） | `apps/desktop/src/renderer/src/AreaCaptureView.tsx`、`app.css` |
| C | Chat 插入草稿与图片 chip / 历史回放接线 | `Composer.tsx`、`AgentPanel.tsx`、`prompt-images.ts` |
| D | 验证与文档回写 | `apps/desktop/verify/composer-images.cjs`、`DESIGN.md`、交互规范、矩阵、PRD |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A–C | `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm --filter @pibrowser/desktop verify:images` | 类型检查 / lint / 单测全绿；`composer-images.cjs` 的截图流程（框选窗口、菜单项「截图对话」、Chat 插入草稿）通过 |
| D | 人工走查 | 280 / 360 / 560px 与深浅色下入口可达；框选、拖动、调整、键盘操作与取消保留草稿；带标注 PNG 按裁切像素尺寸回到原会话并随下一条手动发送的消息传给模型；深浅色工具条与选区可读 |

## 7. 风险（Risks）

- 全屏取屏依赖 macOS 屏幕录制权限；无权限时显示明确提示，不进入框选。
- 只取鼠标所在显示器一帧，跨屏选区不支持。
- 截断或损坏的 PNG 仅靠头部校验，极端情况下可能原样进入 prompt（见审查记录）。

## 8. 进展（Progress）

- 2026-12-22：随 `c5daf52` 落码入库（`area-capture.ts`、`AreaCaptureView.tsx`、隔离 preload `window.piBrowserAreaCapture`、菜单与 ⌥⌘E、草稿图片 chip 接线、`composer-images.cjs` 截图段）。
- 验证：`pnpm typecheck` / `lint` / `test` 与 `pnpm --filter @pibrowser/desktop verify:images` 通过；真机布局与真实图片模型传递待验收。
- 2026-12-23：按已落地事实补记本计划并归档待验收。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-22 | 框选层用独立窗口与隔离渲染端，只回传确认后的裁区 PNG | 框选层覆盖全屏且不属于壳层页面；既有 prompt 图片链路只接收位图 | 在壳层渲染端内画覆盖层（会被原生网页视图遮挡） |
| 2026-12-22 | Chat 结果插入发起时的草稿而不自动发送 | 发送由用户确认；切标签后草稿仍归属原会话 | 选完即自动发送 |
| 2026-12-22 | 主进程校验 PNG 签名、IHDR 尺寸与字节上限 | 渲染端是信任边界；限制单张与总量 | 信任渲染端输入 |

## 10. 意外与发现（Surprises & Discoveries）

- 本计划为事后补记，原实现的过程记录不可回溯。

## 11. 结果与复盘（Outcomes & Retrospective）

- 结果：截图对话可用；视觉与交互回写 `DESIGN.md` §7.5、交互规范 §4.3、矩阵 A20 与 PRD §10 第 75 项。
- 遗留：见页首剩余验收。
