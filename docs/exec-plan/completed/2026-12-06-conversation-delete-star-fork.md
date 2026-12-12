# 会话历史：删除 / 收藏 / Fork

- 状态：待验收（2026-12-08 归档；已提交 `093952c`、`2edd55f`，CR 已复审，仅剩下列验收）
- 剩余验收：
  - 真实 Electron 窗口内的人工 UI 验收：浅色/深色、键盘路径、reduce-motion、删除确认弹层初始焦点与 Esc 焦点归还（按 UI 与交互规范 §7 清单）
  - 一两个真实会话的 fork / delete 走查
  - 解除条件：验收通过并把「会话历史三操作」回写到 `ARCHITECTURE.md` 的功能现状后，状态改为「已完成」
- 创建：2026-12-06
- 对应里程碑：MVP 迭代（PRD §7）

## 1. 目标（Goal）

历史会话列表达到 Tabbit 级别的会话管理能力：

1. **删除**会话（任务记录 + pi 会话文件，删前确认）
2. **收藏**会话（列表内星标切换，收藏组置顶展示）
3. **Fork** 会话：从历史列表整条复制分叉；从面板内任意一条用户消息处分叉（保留该轮及之前的上下文，之后独立演进）

原会话在 fork 后完全不受影响。

## 2. 范围（Scope）

- 做：
  - `packages/agent-core`：worker 新增 fork 协议消息（基于 pi `SessionManager` 的 `forkFrom` / `createBranchedSession`）
  - `apps/desktop` 主进程：TaskStore 支持删除（含会话文件）、星标持久化、fork 时复制前缀轮任务记录；IPC 暴露三组操作
  - 渲染端：HistoryDrawer 行级动作（星标 / fork / 删除 + 确认）、AgentPanel 用户消息级「从此处分叉」
  - 测试与验收清单核对
- 不做：
  - 云端历史 / 分享（与纯本地约束冲突）
  - 收藏豁免 500 条自动清理（用户已定：收藏只影响排序分组）
  - 面板内树状分支可视化（fork 结果是平铺的新会话，不显示分支谱系）
  - 重命名会话、拖拽排序

## 3. 背景（Context）

- 现状：会话 = `userData/tasks/<id>/`（task.json + task.jsonl）按 `sessionFile` 分组；pi 会话文件在 `agentDir/sessions/<mode>/`，由 utility process 里的 worker 通过 `SessionManager.open/create` 管理（ADR 0013、ADR 0003）。
- pi SDK（`@earendil-works/pi-coding-agent@1.7.0`）**原生支持 fork**，已核实安装版导出：
  - `SessionManager.forkFrom(sourcePath, targetCwd, sessionDir)`：整条复制（header 记 `parentSession`）
  - `SessionManager.createBranchedSession(leafId)`：生成只含 root→leaf 路径的新会话文件（自动处理 label 重链、compaction 重挂）
  - `getBranch()`：取当前分支的 entry 链（entry 带 `parentId`，session 是 append-only 树）
- 用户决策（2026-12-06）：fork 需支持从任意消息；删除连 pi 会话文件一起删；收藏不豁免 prune。
- UI 依据 [UI 与交互规范](../../reference/ui-interaction-guidelines.md) §4（不可逆确认先聚焦安全选项）与 §5（历史列表要求）；Tabbit 交互参照 [Tabbit 调研 06](../../research/tabbit/06-Agent面板与交互.md)。

## 4. 约束（Constraints）

- `agent-core` 不 import Electron；worker 与壳只走 protocol.ts 的 MessagePort 协议
- 删除/fork 只允许操作 `agentDir/sessions/` 下的会话文件，路径必须校验（防误删任意路径）
- 运行中的会话不可删除、不可 fork（fork 复制的是落盘内容，运行中内容尚未写全）
- 无 sessionFile 的独立任务（`task:` 分组）不支持 fork；删除/收藏不受影响
- 删除必须确认；不可逆动作不得默认执行

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 协议 + worker：`HostToAgent` 增 `fork` 请求与 `fork.result`/`fork.failure` 回复；worker 实现 `turnIndex`（第 N 个用户轮，空=整条）→ 定位 branch 上的 leaf → `createBranchedSession`/`forkFrom` | protocol.ts、worker.ts、verify 脚本 |
| B | 主进程存储 + IPC：TaskStore `starred` 字段、`delete()`、`forkCopy()`（复制前缀轮 task 目录并改写 sessionFile）；ipc.ts 暴露 `history.delete/star/fork`；删除前通知 worker 释放 idle 会话 | task-store.ts、agent.ts、ipc.ts |
| C | 渲染端：HistoryDrawer 行动作（星标、fork、删除+确认模态、收藏组置顶）；AgentPanel 用户消息 hover「从此处分叉」；fork 后以历史会话方式打开新会话 | HistoryDrawer.tsx、AgentPanel.tsx、conversations.ts |
| D | 测试与验收：单测（分组/删除/复制）、worker verify、UI 验收清单 | tools/*.test.mjs、验收记录 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `packages/agent-core/verify/` 新增或扩展 fork 用例（真实 SessionManager 文件） | 整条 fork 与中途 fork 产出的新文件能被 `SessionManager.open` 重新打开，前缀轮一致，原文件不变 |
| B | `tools/` 单测 + 主进程启动冒烟 | 删除后列表不含该会话且磁盘目录/文件消失；starred 持久化；forkCopy 后新会话可 `readConversation` 回放 |
| C | 按 UI 规范 §7 清单人工验收（浅色/深色、键盘路径、焦点归还、reduce-motion） | 删除确认模态初始焦点在安全选项；Esc 关闭后焦点回触发点；收藏组置顶 |
| D | 提交前子代理 CR（仓库硬规则） | CR 通过并修复阻塞项 |

## 7. 风险（Risks）

已释放：fork 轮定位错位（turnIndex 校验拦截，见 §9）；删除被 idle 会话复活（删除前全窗口 release）。

剩余（CR 复审确认非阻塞）：
- 删除发生在另一窗口 prompt 的 `await start()` 窗口期时，记录先删、该 prompt 随后可能对已删路径重建空会话文件；极低概率且无数据丢失
- fork 校验拒绝后 rmSync 兜底已覆盖主路径；但 10s 超时后 worker 才完成 fork、或 forkCopy 抛错时可能遗留孤儿新文件（不可见、无泄漏）
- worker 的 release/fork 消息处理没有独立测试（需 Electron utility process）；核心截断逻辑已由 fork-session.test 覆盖

## 8. 进展（Progress）

- 已完成：
  - 阶段 A：`protocol.ts` 增 `AgentFork`/`AgentRelease` + `fork.result/fork.failure`；核心截断逻辑抽为 `packages/agent-core/src/fork-session.ts`（`forkSessionFile`，worker 调用）；worker 实现 fork/release 消息处理
  - 阶段 B：`TaskStore` 增 `starred`/`setStarred`/`deleteConversation`/`forkCopy`/`conversationBySession`/`conversationSessionFile`；`AgentProcess` 增 `forkConversation`（10s 超时）与 `releaseConversation`；ipc.ts 增 `history:set-starred|delete|fork` 三通道与 `HistoryApi` 方法；主进程路径校验（`isManagedSessionFile`：仅 agentDir/sessions 下 .jsonl）+ 全窗口广播 release
  - 阶段 C：HistoryDrawer 行级星标/fork/删除（确认弹层，初始焦点安全选项）、收藏置顶分组；AgentPanel 用户消息「从此处分叉」；conversations store 增 `dropSession`；App.tsx 接 `onDeleted`
  - 验证：tools 全量 90 个测试通过（新增 fork-session 4 个、history-actions 4 个、conversation-model dropSession 1 个）；eslint 无告警；tsc -b 与 desktop typecheck 通过
- 当前状态：实现已提交、独立复审无阻塞，详见 §11。
- 下一步：人工 UI 验收（浅色/深色、键盘路径、reduce-motion），再回写；本计划已归档为「待验收」。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-06 | fork 支持从任意消息分叉 | 用户指定；pi `createBranchedSession` 原生支持 | 仅整条 fork（成本更低，被否） |
| 2026-12-06 | 删除连 pi 会话文件一起删，删前确认 | 用户指定；不留孤儿文件 | 只删任务记录（留孤儿文件，被否） |
| 2026-12-06 | 收藏不豁免 500 条 prune | 用户指定 | 收藏永久保留（被否） |
| 2026-12-06 | fork 的展示复用任务记录复制，而非从 pi 会话文件重投影 | 回放管线（replayEntries）已按 task.jsonl 工作，复制目录改动面最小 | 写 session→events 投影器（新增一条回放管线，成本高） |
| 2026-12-06 | worker 以 `turnIndex`（第 N 个用户轮）定位 fork 点 | 渲染端与存储都以「任务轮」为展示单位，编号天然同源 | 传消息文本匹配（脆弱）或 pi entry id（渲染端拿不到） |
| 2026-12-06 | fork 复制的轮次统一 startedAt=now，顺序靠 id 内序号 | 全部统一 now 使 fork 在列表里按「刚分叉」排序；list() 的 id 降序 tiebreak 保证轮次顺序 | 保留原时间戳（fork 会排在源会话的位置，不易找到） |
| 2026-12-06 | 删除时主进程先校验会话文件路径再删任务记录，且向全部窗口 agent 进程广播 release | 防止路径非法时已删记录却删不了文件；防多窗口场景下 idle 会话复活已删文件 | 仅当前窗口 release（残留其他窗口的内存会话） |
| 2026-12-06 | 面板内 fork 锚点从用户消息改为「每轮最后一条回复消息」（用户指定） | 语义本就是「保留到该轮回复结束」，锚在回复上更直观；非轮末的中间回复不出现按钮，避免「点了却在轮末分叉」的误导 | 每条回复都放按钮（轮中消息点击语义不明确，被否）；截断在回复中间（pi entry 边界做不到） |

## 10. 意外与发现（Surprises & Discoveries）

- pi session 是 append-only **树**（entry 带 `parentId`），`branch()`/`createBranchedSession` 是公开 API——原以为「从任意消息 fork」需要向 pi 贡献截断能力，实际 1.7.0 已内置。
- CR 发现：无 outcome 的任务不一定是运行中（也可能是崩溃遗留）——「无 outcome = 在跑」的旧假设在删除场景会把死会话变成永不可删，改为以在飞集合判定。

## 11. 结果与复盘（Outcomes & Retrospective）

- 结果：三功能落地。删除=任务记录+会话文件（运行中拒绝，崩溃遗留可删，删前全窗口 release）；收藏=全部轮统一标记+新轮继承，置顶分组，不豁免 prune；fork=整条+任意轮，turnIndex 对齐校验，源会话不动。
- 验证：tools 全量 90 测试（新增 9 个）；eslint/tsc -b/desktop typecheck 全绿；两轮 CR 子代理评审（首轮「修 P1 后通过」，复审「通过」，P1 全修、低成本 P2 已修）。
- 未验证：真实 Electron 窗口内的 UI 人工验收（浅色/深色、键盘路径、reduce-motion、确认弹层焦点）——需用户在桌面应用里过一遍 UI 规范 §7 清单；worker 消息处理无独立测试（见风险）。
- 遗留：见 §7 剩余风险；后续可考虑把「整条 fork 显示前缀与上下文轮数不一致（prune 后）」在面板上提示。
- 回写：待人工验收与一两个会话的实际 fork/delete 走查后，将「会话历史三操作」回写到 ARCHITECTURE.md 的功能现状，并把状态改为「已完成」。
