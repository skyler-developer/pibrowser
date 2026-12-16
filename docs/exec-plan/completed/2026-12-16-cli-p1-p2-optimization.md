# 外部 CLI P1/P2 稳定性与效率优化

- 状态：已完成（已随代码提交）
- 创建：2026-12-16
- 对应里程碑：MVP 迭代（外部 Agent CLI 后续优化）

## 1. 目标（Goal）

降低 `pibrowser-cli` 相对其他 CLI 产品的步骤数、超时与恢复成本，先处理 2026-12-16 CLI 对比中确认的 P1/P2 问题：

- 隐藏的任务页保持可操作视口，避免 Playwright `click` / 定位超时。
- task/source popup 的 target 信息带 `openerId`，让 `page.waitForEvent('popup')` 正常工作。
- REPL 提供 artifact 写文件 helper，并解决动态 `import()` 报错带来的额外重试。
- 脚本里未 await 的 Promise rejection 不再杀死 worker、把结果升级成 `uncertain`。
- `diagnose` 直接读宿主标签清单，不再创建临时任务、worker 与空白标签页。

## 2. 范围（Scope）

- 做：上述 P1/P2 运行时代码、相关真机回归、对应 Skill 与 CLI 契约文档。
- 不做：不改评测用例、不改产品范围、不改变权限/站点名单、不引入新的顶层包。

## 3. 背景（Context）

- 2026-12-16 `pibrowser-cli` / `tabbit-cli` / `ego-browser` 10 例对比中，c28 点击超时、c29 popup 等待失败后 `uncertain(worker_exit)`、c57 动态 `import()` 失败分别放大了步骤与耗时。
- CLI 任务在窗口处于新标签页等 shell 绘制状态时，任务页 `WebContentsView` 不绘制，viewport 为 `0x0`。
- `TaskBrowser.info()` 未输出 `openerId`，Playwright 无法把 popup target 关联到 opener page。
- `AgentProcess.cliTabList()` 通过打开并结束临时 CLI 任务读取 inventory，遗留空白页并额外启动 REPL worker。

## 4. 约束（Constraints）

- 保留工作区已有未提交改动（`task-browser.ts` 的 `Runtime.enable` 重置、`task-browser.cjs` 重复 source 读取回归等）。
- 任务页隐藏时仍不得覆盖 shell/用户页面；只在不可绘制时使用不改变原生视图尺寸的 CDP viewport override。
- 保持现有回执、任务生命周期、认领与站点名单语义；新增注入 helper 仅在任务 REPL 内。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 隐藏任务页默认视口 + popup `openerId` | `tabs.ts` / `task-browser.ts` / `external-cli.cjs` |
| B | worker 稳定性 + artifact helper + Skill | `browser-repl-worker.ts` / `browser-js-tool.ts` / Skill |
| C | 轻量 `diagnose` 与共享 claim 判定 | `agent.ts` / `tabs.ts` / `task-browser.ts` / `cli-bridge.ts` |
| D | 文档同步与全量相关验证 | 契约文档、ExecPlan 回写 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `pnpm test`、`pnpm verify:external-cli` | 新标签页打开时任务页可点击，popup 等待成功，diagnose 无额外空白页 |
| B | `pnpm test`、`pnpm verify:external-cli` | orphan rejection 不导致 worker_exit，`writeArtifact` 与动态 `import()` 均可写文件 |
| C | `pnpm test`、`pnpm verify:external-cli` | diagnose 不增加标签页数量、保留任务名与 claimability |
| D | `pnpm typecheck`、`pnpm lint`、`pnpm build` | 全部通过 |

## 7. 风险（Risks）

- 隐藏视口 override 可能覆盖脚本显式 `page.setViewportSize`；需按 tab 记录状态，显式设置优先并在任务释放后清理。
- `diagnose` 输出去掉旧的临时 scratch 条目后，需确认外部消费方按数组字段读取且真机验证通过。
- worker 捕获 unhandled rejection 不能吞掉已 await 的错误；只处理无人等待的 rejection 并保留日志。

## 8. 进展（Progress）

- 已完成：原因定位与初始复现（隐藏页 `0x0`、popup 无 `openerId`、diagnose 泄漏空白页、c57 动态 import）。
- 已完成代码：隐藏任务页视口、popup `openerId`、worker `unhandledRejection` 防护、`writeArtifact` 与动态 import、轻量 `diagnose`；临时复现脚本已并入 `external-cli.cjs`。
- 检查中发现并修复：source scope 的 popup 初始化阶段地址为 `about:blank`，原 `checkSourceDocument` 会拒绝 Playwright 的首批 session 命令，导致 `waitForEvent('popup')` 超时并留下 warning；现在仅对尚未提交地址的 source popup 豁免初始化命令，页面提交后仍执行原 source 文档/站点名单检查。对应 `task-browser.cjs` 的 `source-popup-inventory` 期望从 `done-warnings` 更新为 `done`。
- 已完成文档：Skill 主文档与 `cli.md`、CLI 契约文档（修正 `nextAction` 漂移）。
- 已完成验证：`pnpm typecheck`、`pnpm lint`、`pnpm test`（259 通过）、`pnpm build`、`pnpm verify:external-cli`、`pnpm verify:task-browser` 全部通过。`verify:task-browser` 同时通过工作区已有的 source 重复读取与 OOPIF 并发回归。
- 独立只读 CR：无 Blocker；确认两处 Major 后，source/claimed popup 的 `about:blank` 初始化豁免改为仅跳过主 URL scheme 检查、子帧站点名单仍强制检查；`Emulation` 视口状态只跟踪根 session，避免 OOPIF 子 session 误改 tab 状态。已实测 utility process 动态 `import('electron')` 只暴露受限 API（无 `BrowserWindow`），且 CLI 任务权限与本地任务一致；`pnpm typecheck`/`lint`/`test`/`verify:external-cli`/`verify:task-browser` 已复跑通过。
- 当前状态：实现、文档与验证已完成，随 2026-12-17 提交入库；提交前 CR 的两处 Minor（借用路径在策略附加 debugger 后补 `syncTaskViewport`、`cliTabList` 返回类型改为 `BrowserInventoryTab[]`）已修复。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-16 | 隐藏任务页用 `Emulation.setDeviceMetricsOverride` + `dontSetVisibleSize` 维持布局视口 | 视图仍不可见，不能覆盖 shell，同时恢复 Playwright actionability | 直接显示隐藏视图（会覆盖 shell） |

## 10. 意外与发现（Surprises & Discoveries）

- 即使 popup 已出现在 `context.pages()`，没有 `targetInfo.openerId` 时 `page.waitForEvent('popup')` 仍超时。
- `artifactPath()` 仅返回路径；动态 `import()` 需要 VM `importModuleDynamically` 回调。

## 11. 结果与复盘（Outcomes & Retrospective）

- 交付结果：CLI 任务页在隐藏状态下仍有非零布局视口；task/source/claimed popup 输出 `openerId` 且 source popup 初始化不再被 `about:blank` 误拒；REPL 支持 `writeArtifact` 与动态 `import()`；未 await 的 rejection 只记录日志而不终止 worker；`diagnose` 直接读宿主标签清单，不创建临时任务、worker 或空白页。
- 验证证据：`verify:external-cli` 覆盖隐藏视口点击、popup 等待、artifact 写入、动态 import、orphan rejection 与重复 `diagnose` 无新增任务/页面；`verify:task-browser` 覆盖 source popup 与 scope handoff 清单。
- 已知代价：动态 import 在 Node 24 会打印 `ExperimentalWarning: vm.USE_MAIN_CONTEXT_DEFAULT_LOADER`，但功能正常；如需消除需评估替代模块加载方案。
- 未验证项：未重新跑完整 20 例评测对比；本次只验证运行时回归与 CLI 真机链路。
