# 任务页关闭免询问与视口改写（任务页 CDP）

- 日期：2026-12-15 起，2026-12-16 收口
- 状态：已完成
- 历史说明：认领页的关闭规则已被 ADR 0021 决策 3（2026-12-30 修订）取代，本计划为历史记录。
- 关联：ADR 0018（本机模式 REPL）、ADR 0019（settleToOriginal）、ADR 0021（认领只归还）、ARCHITECTURE.md「Browser tools」

## 目标

修复本机模式任务页的两类宿主侧缺陷：

1. **视口模拟越界绘制**：`page.setViewportSize`（Emulation.setDeviceMetricsOverride）让 Chromium 把任务页原生 view 改到模拟尺寸，越出边界画到相邻标签与侧栏。宿主在 page session 转发前统一加 `dontSetVisibleSize: true`：按模拟尺寸布局、裁剪到 view 实际边界，截图仍覆盖模拟视口（`task-page-cdp.ts`）。
2. **模型关页被原生对话框阻塞**：Playwright `page.close()`（Page.close / Target.closeTarget）→ `webContents.close()` → will-prevent-unload → `showMessageBoxSync` 同步弹窗阻塞整个主进程与 CDP 桥，模型无法作答。模型发起的关闭（Page.close、Target.closeTarget、settleToOriginal、iframe alias 失败清理）一律走 `TabManager.closeTaskPage`：`taskCloseUnderway` 标志期间不弹确认；用户自己的关闭保留确认（E7 对齐矩阵例外条款）。（2026-12-27 补记：Electron 45 的 `webContents.close()` 默认 `waitForBeforeUnload: false`，不执行 beforeunload；这里的弹窗来自 CDP `Page.close`（runBeforeUnload）经 Chromium 触发的 will-prevent-unload。用户关闭标签页的询问由 `TabManager.close` 传入 `{ waitForBeforeUnload: true }` 实现，见提交 d00ad22。）

## 参考对象

- Chromium 语义：Target.closeTarget 本就不跑 beforeunload；Page.close（runBeforeUnload）跑——宿主政策统一为「任务域内从不弹原生确认」。
- 既有 pinned-viewport 释放清理（3b4d4dd）与本任务的 don't-resize 是同一链路的两个半边。

## 约束

- claimed 页只归还、永不关闭（ADR 0021）：四条关闭路径与 iframe alias 失败清理均按此分支。
- 用户的 beforeunload 确认不因任务借用而全局失效：标志按次生效（destroyed / 任务归还时清除），不扩大 releaseTask 早退谓词对 borrowed 页的覆盖。

## 非目标

- 不改认领/借用/组归属模型，不改 beforeunload 的用户路径文案。
- 不给模型提供「跑 beforeunload 并等待确认」的能力（模型无法作答，无意义）。

## 验收方式

- `node --test tools/task-browser-policy.test.mjs`：改写不为 null、`dontSetVisibleSize` 强制 true 且不突变调用方参数、旁路命令原样。
- `verify:task-browser` 新增回归：releaseTask 任务页的默认 close 与 runBeforeUnload close、以及续聊复用回取的 result 页（borrowedForTask）关闭 /guarded（带 beforeunload）fixture，均无对话框且 5 秒内从 pages() 消失；无残留标签。
- lint / build / test 258 / replay-check 全绿。

## 工作方式

- 提交前独立 CR（仓库规则），评审提示附完整 diff。

## 进展记录

- 2026-12-15：初版实现（releaseTask 早退 + detach 重排 + task-page-cdp 改写）。
- 2026-12-16：CR 一轮。P0 无；**P1：borrowedForTask 页（收养弹窗、复用 result 页）的模型关闭仍会触发阻塞弹窗，修复不完整**——按 CR 方向改为 `closeTaskPage` 显式免询问路径（置标志 + destroyed/lend-release 清除），四个 `detach` 调用点全部切换。P2：task-page-cdp 注释措辞收回（改写覆盖全部 page-session target）。已修。
- 2026-12-16：回归补强：初版用例两页均为 releaseTask 页（走既有早退，检不出 P1），补「result 留存 → 续聊复用（borrowedForTask）→ runBeforeUnload 关闭」链路；期间修正测试自身的两个问题（宿主先回 CDP ack 后完成异步销毁→改为有界轮询；续聊会话 turn 计数偏移→改 answered 语义）。
- 2026-12-16：CR 复审：P0/P1 无。P2 已修三项：iframe alias 失败清理对 claimed 页改 revokeClaim（向 ADR 0021 契约收窄，HEAD 既有缺陷顺手修复）；标志滞留窗口补注释说明；调用点枚举注释补全。P2-2（renderer 卡死期间用户手动关闭跳过确认，窗口为单页且需页面不销毁）不修，已知晓。
- 2026-12-16：最终验证：lint ✅、build ✅、test 258/258 ✅、verify:task-browser 全套 PASS（含新增回归）✅、replay-check PASS ✅。
- 待办：无。
