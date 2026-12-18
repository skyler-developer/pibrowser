# 认领页的稳定身份：按 targetId 识别而非地址

- 状态：待验收（2026-12-18 归档；2026-12-13 实现与验证完成，单测 / verify / 评测复跑全绿，见 §8，仅剩下列验收）
- 剩余验收：真实模型 / 真机任务中复验认领链路（同地址任务页与认领页并存、SPA 地址漂移后仍稳定识别）。
- 解除条件：复验通过并回写本页状态后改「已完成」。
- 创建：2026-12-13
- 对应里程碑：MVP 迭代；ADR 0021 已知限制的收尾

## 1. 目标（Goal）

本机任务里 `claimTab` 与 `tabList` 对认领页的识别以 shell 的 CDP targetId 为准，消除地址漂移（SPA hash 路由、重定向、改写）与同地址歧义，移除地址启发式（`claimedUrls` 的 URL 匹配、join-order 回退）在主路径上的位置。

## 2. 范围（Scope）

- 做：worker 侧建立 Page→targetId 的身份解析（线上握手：attach 事件记 sessionId→targetId，带唯一 token 的 `page.evaluate` 在出向线上回指 sessionId）；`claimTab` 优先按身份精确匹配；`tabList` 的认领标记按 targetId；shell 的 `PI_BROWSER.claimableTabs` 回执附带 `claimedTargets`；身份不可用时的降级（保留地址 + join-order 回退）；单元测试与 verify 断言；ADR 0021 已知限制同步。
- 不做：browser-adapter 非 scoped 模式的改动（已有 `Target.getTargets` + reindex 方案）；shell 协议新增 CDP 命令（不放宽根级 `Target.attachToTarget`）；跨任务/跨窗口的认领。

## 3. 背景（Context）

- 2026-12-13 每日审查：`claimTab` 按地址匹配是上一轮遗留 P1，最小修复（join-order 回退）已随 `d89781e` 提交，完整方案由本计划落地。
- 不走 Playwright 私有字段（客户端对象无 `_toImpl` 桥，`page.delegate._targetId` 不可达）与根级 `Target.attachToTarget` 别名会话（扩大 shell 安全面、需新会话簿记）：worker 拥有传输两端（`transport.send` 出向、`port.on("cdp")` 入向），attach 事件自带 sessionId↔targetId，唯一的缺口是 Page↔session——用一次带唯一 token 的 `page.evaluate`（无副作用、公开 API）在出向线上指认，即可精确闭合。

## 4. 约束（Constraints）

- 识别失败必须可降级到现有地址启发式，不因 Playwright 内部行为变化（expression 包装、命令合并）拒绝服务。
- 不得向模型暴露新的 CDP 能力；token 求值对认领页无副作用。
- 单页识别握手有等待上限，`claimTab` 的 5 秒整体期限不变。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 本计划 | 本文件 |
| B | agent-core：`page-identity.ts`（事件/命令观测 + token 握手 + 弱缓存） | `packages/agent-core/src/page-identity.ts` |
| C | worker 接线：transport/port 观测点、`claimTab` 身份优先、`tabList` 按 `claimedTargets` 标记 | `browser-repl-worker.ts` |
| D | shell：`claimableTabs` 回执补 `claimedTargets` | `task-browser.ts` |
| E | 测试与验证（均完成） | `tools/page-identity.test.mjs`、`apps/desktop/verify/task-browser.cjs` |
| F | 文档同步、CR、提交 | `docs/adr/0021…md`、`ARCHITECTURE.md` |

## 6. 验证（Verification）

| 对象 | 验证方式 | 通过标准 |
|---|---|---|
| `PageIdentity` | `tools/page-identity.test.mjs`（假 transport/假页面对象） | attach 事件 + token 命令正确成链；超时降级返回 undefined；缓存命中 |
| `claimTab` | `pnpm verify:task-browser` 全套（含 claim 分组） | 全部断言通过 |
| `tabList` 误标 | verify 新断言：认领页与任务页同地址时，任务页不得带 `user-original` 角色 |
| 回归 | `pnpm typecheck`、`pnpm test`、eslint 改动文件 | 全绿 |

## 7. 工作方式

- 提交前子代理 CR（只评审不改码），阻塞问题修复并复审后提交。

## 8. 记录

- 2026-12-13：计划创建（每日审查轮）。
- 2026-12-13：实现落地。关键发现：Playwright 1.65 的用户表达式求值不从 `Runtime.evaluate.expression` 上线，而是经 utility-script 包装走 `Runtime.callFunctionOn`，字符串表达式作为求值参数出现在 `params.arguments[].value`；身份握手对两种形状都匹配。工具调试日志与“IDENTITY/WIRE”临时探针已全部移除。
- 2026-12-13 验证：`tools/page-identity.test.mjs` 7/7；`pnpm typecheck`、`pnpm test` 180/180、eslint 改动文件无错误；`pnpm verify:task-browser` 连跑两次全绿（含新增 `claim-same-address` 回归断言：任务页与认领页同地址时任务页保持自己的角色、`setPageRole` 不被误拒）。
- 2026-12-13 评测复跑（已完成并记录，证据在 `evaluation/evidence/runs/`）：c27 3/3 通过（9.4/5.8/12.1s，当日不同跑次对该用例的观测带宽为 2–13s，未超 2.5×自身波动）。setup 类用例（c28/c39/c42）在无本改动的干净 HEAD 上同样 0 通过：受已推送的 `4ff7d38`（B-030「URL 替换标签页时关闭 Agent 面板」）与评测 setup 流程（地址栏导航后等待输入框）的契约冲突阻塞，先用例需复现并排除：与本改动无关。评测器同步修复了 `New tab` 定位器的子串误匹配（会话历史按钮的可访问名携带完整 prompt，含 "in a new tab" 的用例使 strict mode 爆炸；独立提交，仅健壮性，不改指标口径）。
- 遗留：评测 setup 流程与 B-030 行为的契约冲突已于同日解决（用户决策：改评测 setup 流程）——驱动 setup 导航改走应用 API `window.piBrowser.tabs.navigate`，避开面板新标签页上的 plain-Enter 折叠手势；受影响子集 c27/c28/c39/c42 ×3 复跑 12/12 通过（耗时在同日基线噪声带内）。坑 22 与 v1.8 已记入 `evaluation/methodology.md`。下一轮产品侧跑次前按 §9 先重建基线。
