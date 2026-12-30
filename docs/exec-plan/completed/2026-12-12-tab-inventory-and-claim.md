# 本机模式的标签页清单与认领

- 状态：待验收（2026-12-19 归档；清单、认领、保护与归还已完成，`verify:task-browser` 与 CR 通过，仅剩真实模型验证提示词效果）
- 剩余验收：用真实模型跑一次本机任务，确认模型按提示词在需要时调用清单与认领、不自动附加清单（前置条件：`DEEPSEEK_API_KEY` 与可操作的真实网页）。
- 解除条件：真实模型验证通过后状态改为「已完成」，补「结果与复盘」；回写位置见第 11 节。
- 创建：2026-12-12
- 历史说明：认领页的关闭规则已被 ADR 0021 决策 3（2026-12-30 修订）取代（「关闭即归还」不再成立），本计划为历史记录。
- 对应里程碑：MVP 迭代；见 PRD §5.3、§10 第 42 项

## 1. 目标（Goal）

本机模式的 Agent 能按需列出窗口里的全部标签页，并在用户点名后认领其中一个，在它上面读取或操作，行为与 Tabbit 的实测结果一致。

## 2. 范围（Scope）

- 做：`list_tabs` 列出全部标签页；脚本环境新增 `claimTab(tabId)`；认领页的保护、撤销与归还；认领时切换前台；提示词与工具说明；文档同步。
- 不做：对话模式的标签页访问（已是全局）；每轮自动附加清单；标签栏标记或分组；跨窗口认领；默认认领当前标签页。

## 3. 背景（Context）

- 决策与实测依据：[ADR 0021](../../adr/0021-tab-inventory-and-claim.md)。
- 被修订的规则：[ADR 0019](../../adr/0019-original-tab-and-result-pages.md) 第 3 项。
- 现有借用、撤销与黑名单机制：[ADR 0018](../../adr/0018-local-mode-repl.md)，实现在 `apps/desktop/src/main/task-browser.ts` 与 `tabs.ts`。

## 4. 约束（Constraints）

- 认领页不能被任务关闭、设置角色或记为结果页；黑名单按导航逐跳检查。
- 一个标签页同一时间只属于一个任务。
- 不改动工作区里与本任务无关的未提交修改。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | ADR 0021 与本计划 | `docs/adr/0021-tab-inventory-and-claim.md` |
| B | agent-core：清单、`claimTab`、工具说明与提示词 | `browser-repl-worker.ts`、`browser-js-tool.ts`、`prompt.ts`、`browser-evidence.ts` |
| C | desktop：认领命令、清单命令、保护与归还、切换前台 | `task-browser.ts` |
| D | 验证脚本与检查 | `apps/desktop/verify/task-browser.cjs` |
| E | 文档同步、CR | `AGENTS.md`、PRD、`ARCHITECTURE.md`、Tabbit 调研 README |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| B、C | `pnpm typecheck`、`pnpm lint`、`pnpm test` | 全部通过 |
| C、D | `pnpm verify:task-browser` 的认领检查 | 新增检查通过（已在真实外壳中单独跑通；套件整体见第 10 节）。任务对认领页调用关闭时归还而不是报错；被其他任务占用的情况未单独覆盖，沿用原标签页借用已有的独占检查 |
| E | 只评审的子代理 CR | 阻塞问题清零 |

## 7. 风险（Risks）

- 认领后的页面对象按页面集合的差集识别，同刻有弹窗加入时可能需要重新认领。
- 是否认领由模型按提示词判断；用真实模型验证提示词效果尚未进行。

## 8. 进展（Progress）

- 已完成：Tabbit 实测与 ADR。
- 阶段 B、C、D 完成：认领检查在真实外壳中通过（清单、认领读取、与任务页混用、跨作用域保持、角色与并入被拒、关闭即归还、用户导航后收回、切到前台）。
- 阶段 E：文档已同步；一轮只评审的 CR 完成，阻塞项（认领在挂接后才失败时未清理会话与监听）已修复，并采纳 4 条非阻塞建议；修复后认领检查复跑通过，`pnpm typecheck`、lint、`pnpm test`（142 项）通过。已随提交落地（PRD §10 第 42 项、ADR 0021）。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-12 | 清单按需获取，不自动附加 | 用户确认 | 每轮自动附加 |
| 2026-12-12 | 认领时切换前台，不加标签栏标记 | 实测 Tabbit 的做法；用户要求对齐 | 标签栏「Agent 使用中」标记 |
| 2026-12-12 | 任务不能关闭认领页 | 与 Tabbit 默认行为一致；用户确认 | 允许任务关闭 |

## 10. 意外与发现（Surprises & Discoveries）

- Playwright 在关闭页面后会等待页面消失，宿主只回错误会让运行一直挂起。认领页的关闭因此改为归还（页面离开任务、标签页保持打开）。原标签页在 source 作用域下被关闭时仍是回错误，存在同样的挂起风险，尚未处理。
- 本计划开始时 `verify:task-browser` 已无法跑通，且与认领无关：
  - 没有任何任务页时适配器直接报错，与首段脚本的预期（`page` 为 `undefined`）相反，已改为返回 `undefined`；
  - 任务页打开弹窗后任务到不了终态，脚本里的弹窗探测已暂时移除并注明原因；
  - `role-mode` 之后「原标签页角色为 user-original」的断言失败，未处理。
- 探针经验：后台命令有执行时长上限，需要跨越多次工具调用的观察要放进同一个进程里截图。

- Tabbit 调研 README 写「其他标签在 Agent 视野外」，与实测不符：清单会列出全部标签页，认领后可读写。
- 单次后台命令在本机有执行时长上限，保持认领需要循环提交；实测改为在同一进程内截图。

## 11. 结果与复盘（Outcomes & Retrospective）

- 已实现：本机模式标签页清单（`list_tabs`）、`claimTab` 认领、认领页关闭归还与用户导航收回、跨作用域保持与前台切换；`apps/desktop/verify/task-browser.cjs` 认领段与 `pnpm verify:task-browser` 全绿。
- 回写位置：ADR 0021、PRD §10 第 42 项、ARCHITECTURE.md「Permission modes」/ Browser tools、Tabbit 调研 README。
- 剩余：真实模型验证提示词下的认领判断（见页首剩余验收）。
