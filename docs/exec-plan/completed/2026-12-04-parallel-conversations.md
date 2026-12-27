# ExecPlan：并行会话（ADR 0013）

- 状态：已完成（2026-12-04）
- 目标：会话 A 回复中可新建或切换到其他会话；A 在后台继续；各会话事件按任务路由，互不混淆。
- 非目标：每个会话独立 Agent 进程；跨窗口；后台会话完成通知。

## 改动分层

1. `packages/agent-core`（协议 + worker）：会话按文件为键；`prompt.conversation/continued`；事件带 prompt id；`cancel` 带 id；设置变更/释放只结束空闲会话；闲置会话定时释放。
2. `apps/desktop/src/main/agent.ts`：`promptId → taskId` 映射；并发任务；按任务取消；进程退出时结束全部任务；允许运行中切换模式。
3. `shared/ipc.ts` + preload：`prompt(text, { conversation?, continued? }) → { taskId }`；`cancel(taskId)`；`onEvent(taskId, event)`。
4. 渲染进程：对话注册表（模块级）；面板以当前对话为视图；后台对话事件进入快照；历史左栏显示「进行中」对话并可切换；新对话不再重置进程。
5. 验证：UI 验证注入带 taskId 的事件（路由、缓冲、后台快照、切换）；`verify:agent` 回归。

## 进度

- [x] ADR 0013
- [x] 1 协议与 worker
- [x] 2 主进程
- [x] 3 IPC
- [x] 4 渲染进程
- [x] 5 验证与文档回写

## 结果

- 落地：`packages/agent-core/src/{protocol,worker}.ts`、`apps/desktop/src/main/agent.ts`、`shared/ipc.ts`、preload、渲染进程 `conversations.ts`（对话注册表）+ `agent-entries.ts`（纯条目模型）+ `AgentPanel.tsx` / `HistoryDrawer.tsx` / `App.tsx`。
- 验证：`pnpm verify:ui` 10/10（新增并行会话用例：两条会话事件不混流、后台提示、历史「进行中」分组切换、完成后移出）；`verify:agent` 4/4（一次 codemode 偶发 runs=2，重跑通过）；`verify:cdp` 9/9；lint、tsc 通过。
- 已知限制：后台会话完成没有通知；同一会话一次只接收一条消息；整进程被强杀时所有在途任务记为失败。
- 坑：`useSyncExternalStore` 的 getSnapshot 必须返回稳定引用（曾触发 React #185）；renderer bundle 也会在没有 preload 的站点信息弹窗里启动，模块级副作用必须判空 `window.piBrowser`；UI 验证的焦点断言依赖测试窗口为 key window，用户在别的应用里操作时会偶发失败。
