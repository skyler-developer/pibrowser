# ExecPlan：本机定时任务

- 状态：待验收（2026-12-23 补记归档；实现与自动化验证已随 c5daf52 入库，运行记录失败原因与损坏存储 `.corrupt` 旁置于 59aee83 补齐，仅剩下列人工验收）
- 剩余验收：① 真实模型下一次到期执行与运行记录的观感、文案与「查看会话」跳转（前置条件：已配置模型并保持应用运行到执行时段）；② 280 / 360 / 560px 与深浅色下管理页、创建 / 编辑弹窗与运行记录布局走查；③ 启动失败原因在真实 Electron 中显示于运行记录（自动化只覆盖落盘与重载，界面显示未单独断言）
- 解除条件：上述验收通过并回写本计划 §8 / §11 与 [UI 对齐矩阵](../../reference/ui-parity-matrix.md) 后，状态改为「已完成」
- 创建：2026-12-22（2026-12-23 按已落地事实与 PRD §10 第 77 项补记）
- 对应里程碑：M1 MVP（PRD §5.3 P1、§10 第 77 项）

## 1. 目标（Goal）

普通窗口的新标签页侧栏进入 `pibrowser://scheduled-tasks`（支持按日、周或月与多个执行时间段，按次数或日期结束）。到期的任务用已配置模型启动独立会话后台执行，支持暂停、恢复、编辑、删除、立即执行、停止与运行记录，结果留在本地历史。

## 2. 范围（Scope）

- 做：侧栏一级导航「定时任务」（临时窗口不提供）与管理页（全部 / 生效中 / 已暂停、搜索、排序、卡片 / 列表切换、运行记录）；470px 居中玻璃创建 / 编辑弹窗（5 分钟步长的时间段选择、单段最长 60 分钟、最多 8 段；每天 / 每周 1–7 / 每月 1–31 或月末；按次数 ≤ 999 或日期结束）；`ScheduledTasks` 主进程调度器（Croner 墙钟表达式、系统时区、30s 上限的限长休眠、单任务串行、有效时段内的待执行队列、应用未运行时只在启动后仍处于执行时间段内补当次、已开始但结果不明记为 `interrupted`、最多 100 条计划、每条保留 20 次运行、temp+rename 原子写 `scheduled-tasks.json`）；每次执行走 `agent.prompt({ mode: "local", title, sourceDetached: true, taskPagesOnly: true })`；运行记录保存结果与启动失败原因（截断 300 字符）；存储内容解析或校验失败时，原文件成功改名为 `.corrupt` 后按空列表继续，其他文件读取错误会报告失败；计划变更与任务结束重新计算下一执行。
- 不做：跨设备或云端调度；应用退出期间唤醒系统；指定窗口前台执行；并发执行多个定时任务。

## 3. 背景（Context）

- 产品：PRD §5.3 P1、§10 第 77 项。视觉：`DESIGN.md` §7.12。交互：`docs/reference/ui-interaction-guidelines.md` §4.3。源码地图：`ARCHITECTURE.md`（`main/scheduled-tasks.ts`、`shared/scheduled-tasks.ts`、`ScheduledTasksPage.tsx`、`ScheduledTaskForm.tsx`）。

## 4. 约束（Constraints）

- IPC 在主进程校验：`scheduleWindow` 拒绝临时窗口与非主帧，`draftSchema` / `recordSchema` 校验全部字段，存盘路径固定为 userData 下的 `scheduled-tasks.json`。
- 先落盘再启动（durable reservation）；重启后按任务记录结算，否则记为 `interrupted`，不自动重试结果不明的执行。
- 定时执行只使用任务自己新开的标签页（`taskPagesOnly`、不借入用户原标签页）。
- 渲染端文案走 `t(zh, en)`。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 共享类型与限额；主进程调度器（Croner、待执行队列、持久化、恢复、停止）与单测 | `apps/desktop/src/shared/scheduled-tasks.ts`、`apps/desktop/src/main/scheduled-tasks.ts`、`tools/scheduled-tasks.test.mjs` |
| B | 主进程接线（IPC、agent prompt、任务完成回调、`powerMonitor` / `before-quit`）与 preload | `apps/desktop/src/main/index.ts`、`preload/index.ts`、`shared/ipc.ts` |
| C | 工作台页面与创建 / 编辑弹窗、侧栏入口 | `ScheduledTasksPage.tsx`、`ScheduledTaskForm.tsx`、`product-plugins/index.ts`、`app.css` |
| D | 真实 Electron 验证与文档回写 | `apps/desktop/verify/scheduled-tasks.cjs`、`ARCHITECTURE.md`、`DESIGN.md` §7.12、交互规范 §4.3、PRD §10 第 77 项 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `node --test tools/scheduled-tasks.test.mjs` | 同时段串行与窗口内排队、暂停撤回队列、手动执行不扣次数、多窗口按顺序直到次数上限、重启恢复（已完成的 turn / `interrupted` / 时段内补跑）、月末 `last` 与跨午夜、启动期间请求停止、非法输入不改写存储、损坏存储 `.corrupt` 旁置、启动失败原因落盘并可在重载后读回 |
| B–C | `pnpm typecheck`、`pnpm lint`、`pnpm test` | 全绿 |
| D | `pnpm verify:scheduled-tasks` | 管理、后台执行、串行派发、运行记录打开会话、临时窗口隔离全部 PASS |
| D | 人工走查 | 真实模型下一次到期执行与运行记录、280 / 360 / 560px 与深浅色布局 |

## 7. 风险（Risks）

- 系统时间或时区变化：最长 30s 后重新计算下一次执行。
- 应用退出或崩溃时正在运行的执行：重启后按任务记录结算或记为 `interrupted`，不重复执行。
- 没有普通窗口或 agent 进程不可用时不派发，等待下一次 `wake()` 重试。

## 8. 进展（Progress）

- 2026-12-22：随 `c5daf52` 落码入库（调度器、IPC、工作台页面、弹窗、侧栏入口、`verify/scheduled-tasks.cjs` 与文档）。
- 2026-12-23：`59aee83` 补齐启动失败原因落盘与运行记录显示、损坏存储 `.corrupt` 旁置；`node --test tools/scheduled-tasks.test.mjs` 10/10、`pnpm typecheck` / `lint` / `test`（455）与 `pnpm verify:scheduled-tasks` PASS。
- 2026-12-23：按已落地事实补记本计划并归档待验收。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-22 | 调度状态保存在独立 `scheduled-tasks.json`，不放进 agent 会话 | 计划先于会话存在，重启后仍可结算 | 让模型在会话里维护定时器 |
| 2026-12-22 | Croner 墙钟表达式 + 最长 30s 休眠 | 系统时间或时区调整后也能在 30s 内重算 | 一次性 setTimeout 到下次时间 |
| 2026-12-22 | 单 profile 同时只运行一个定时任务，其余进入待执行队列 | 避免后台任务争夺浏览器资源 | 并发执行 |
| 2026-12-22 | 应用未运行时只在启动后仍处于执行时间段内补当次 | 不补跑错过的历史时段 | 补跑所有错过的执行 |

## 10. 意外与发现（Surprises & Discoveries）

- 本计划为事后补记，原实现的探索过程不可回溯。

## 11. 结果与复盘（Outcomes & Retrospective）

- 结果：本机定时任务可用；文档回写 `ARCHITECTURE.md`、`DESIGN.md` §7.12、交互规范 §4.3 与 PRD §10 第 77 项。
- 遗留：见页首剩余验收。
