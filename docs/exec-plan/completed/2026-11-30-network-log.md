# 标签页接口日志（默认记录，随标签页销毁）

- 状态：待验收（2026-12-08 归档；实现、离线回归与文档回写均已完成，仅剩下列验收）
- 剩余验收：
  - 真实模型下「看看这个页面怎么了」这类排查提示词能否自己用 `read` 打开 `index.jsonl` 与详情文件并回答（需要用户的 API Key）
  - 解除条件：实跑一次并把结论写进本计划「结果与复盘」后，状态改为「已完成」
- 创建：2026-11-30
- 对应里程碑：日常可用；决策见 [ADR 0008](../../adr/0008-network-log-per-tab.md)、PRD §10 第 28 项

## 1. 目标（Goal）

用户在页面上遇到问题后来问 Agent 时，Agent 能读到这个标签页从打开到现在发出的接口请求（含请求体 / 响应体、WebSocket 帧）作为证据，而不是靠用户复述或重新复现。记录默认开启、用户无感知、随标签页关闭销毁。

## 2. 范围（Scope）

- 做：
  - `apps/desktop/src/main/network-log.ts`：经 `webContents.debugger` 挂 CDP `Network` 域，记录 XHR / Fetch / EventSource / WebSocket
  - 每标签页目录：`index.jsonl` 概览 + `<seq>.json` 详情 + `<seq>.jsonl` 帧/消息；敏感键打码；正文 64 KB 截断；条数与帧文件上限
  - `TabManager` 建立标签页时挂采集、销毁时删目录；启动时清空 `network/`
  - `AgentInit.networkDir`：每个窗口的日志根目录；`CHAT_PROMPT` / `LOCAL_PROMPT` 写明日志位置与文件结构
  - 对话模式注册 pi 的 `read`
- 不做：
  - 记录请求头 / 响应头、静态资源、跨标签页聚合视图、UI 上的「正在记录」提示
  - 跨源 iframe 目标的自动附加；`fetch` 长连接流式响应的实时落盘
  - 任何新增 Agent 工具

## 3. 背景（Context）

- [ADR 0008](../../adr/0008-network-log-per-tab.md)：采集位置、存储形式、读取方式的取舍
- [ARCHITECTURE.md](../../../ARCHITECTURE.md)：进程模型、`tabs.ts` / `agent.ts` 职责、`tasks/<id>/*.jsonl` 的既有落盘惯例
- pi `read` 工具约束（本地 pi 仓库 `packages/coding-agent/src/core/tools/read.ts`）：单次 2000 行 / 50 KB，超长单行拒绝并建议 bash——详情文件因此按多行写出

## 4. 约束（Constraints）

- 主进程是唯一能碰 `WebContents` 的地方；`browser-adapter` / Playwright 不参与
- 不新增顶层包；`agent-core` 不 import Electron
- 对话模式保持只读：只加 `read`，不加 `bash` / `write` / `edit`
- 临时窗口也记录，但目录生命周期与标签页 / 退出一致
- 不记任何 header；URL 与正文中 `password` / `token` / `secret` / `apikey` / `authorization` 类键值打码

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 文档：ADR 0008、PRD §10 第 28 项、本计划 | 本节以上文件 |
| B | `network-log.ts`：CDP 采集、打码、概览 / 详情 / 帧文件、压缩与上限、关闭清理 | 新文件 + 单元验证脚本 |
| C | 接线：`TabManager` 挂 / 删；`ShellApp` 启动清空、每窗口 `networkDir`；`AgentInit` + `worker.ts` + 两份提示词；`CHAT_TOOL_NAMES` 加 `read` | 改动 |
| D | 验证：typecheck / lint / test；实跑一次采集，检查目录结构、打码、截断、关闭删除、`read` 可读 | 验证记录 |
| E | 回写：`ARCHITECTURE.md`（目录表、权限表、用户数据表、日志一节）、ExecPlan 复盘 | 长期文档 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| B | 本地测试页（fetch JSON / form / WebSocket / 带 `access_token` 的 URL / 64 KB 以上响应）驱动采集 | `index.jsonl` 按序号递增且字段齐全；详情文件多行可读；敏感值为 `***`；超长正文 `truncated: true` |
| C | `pnpm typecheck` `pnpm lint` `pnpm test` | 全部通过 |
| C | 对话模式发一个排查类提示词 | 模型能通过 `read` 打开 `index.jsonl` 与详情文件并回答 |
| D | 关闭标签页 / 退出重启 | 目录消失；启动后 `network/` 为空 |

## 7. 风险（Risks）

- pi `read` 不限路径：对话模式的提示注入面从「读网页」扩大到「读本机文件」（ADR 0008 后果节已登记）
- 主进程同步写盘可能卡顿：采用每标签页一个异步写队列，避免阻塞
- `webContents.debugger` 与 `targetIdOf` 的短时 attach / detach 时序：采集在 target id 取回后再挂
- 多窗口 `tab-N` 会重名：日志根目录按窗口分子目录，Agent 进程本就一窗口一个

## 8. 进展（Progress）

- 已完成：阶段 A、B、C、D（除「对话模式实跑排查提示词」一项）、E（ARCHITECTURE.md 已回写）
- 当前状态：代码与文档已落地，已归档为「待验收」；等待用户决定是否用真实模型跑一次排查提示词
- 下一步：真实模型验证；通过后把状态改为「已完成」

验证证据（2026-11-30）：

| 项 | 结果 |
|---|---|
| `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build` | 全部通过（lint 含包边界规则） |
| 采集实跑（Electron 45.5，本地 http + ws 服务，页面发 fetch/form/text/116 KB JSON/二进制/500/302/慢请求/WS/SSE） | 26/26 通过，连跑 3 次稳定；脚本为临时文件，未入库（需先用 tsc 单独编译 `network-log.ts`） |
| 2100 并发请求压缩 | 2000 行时裁到最新 1500（seq 501..2000），之后追加到 1600 行；被裁的详情文件删除 |
| `node packages/agent-core/verify/network-log-session.mjs`（无模型调用） | 5/5：对话模式会话激活了 `read`，没有 bash/write/edit，两份提示词都带日志目录且无占位符 |
| 关闭标签页 / `NetworkLog.purge` | 目录删除 |

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-11-30 | 采集放主进程 `webContents.debugger` | 只有主进程看得到用户自发浏览；`webRequest` 无响应体 | Agent 侧 Playwright 监听 |
| 2026-11-30 | 不新增工具，提示词写明路径，复用 `read` / `bash` | 用户要求；避免壳 ↔ Agent 新协议 | `network_log` / `network_body` 工具 |
| 2026-11-30 | 概览 + 按条详情文件 | 整文件读入会撑爆上下文；pi `read` 50 KB 限制 | 单 JSONL |
| 2026-11-30 | 详情文件按 `seq` 命名，序号不复用 | 与概览行一一对应，直观 | 时间戳命名 |
| 2026-11-30 | 对话模式也注册 pi 的 `read` | 排查场景多发生在对话模式 | 仅本机模式 |

## 10. 意外与发现（Surprises & Discoveries）

- ADR 0007 已被会话持久化占用，本功能用 0008
- 多窗口各自 `TabManager` 都从 `tab-1` 编号，日志根目录必须按窗口分
- CDP WebSocket 帧字段是 `response.payloadData`（不是 `payload`），二进制帧以 base64 送达
- `webContents` 的 `destroyed` 事件里访问 `.debugger` 会抛「Object has been destroyed」：`TabNetworkLog.close()` 先做清理再碰调试器，否则 TabManager 的 destroyed 处理链会中断（现有代码的关页路径会受影响）
- 概览按「完成顺序」追加会让并发页面乱序，也让「保留最新 1500 条」裁错：改为按 seq 排队写出（早的在飞请求最多让后续行等 2 s），压缩按 seq 取阈值；写队列的计数只能在闭包执行时增减，否则压缩重置会把已排队未写入的行数丢掉
- 文本正文的打码最初只覆盖带引号的值，`password=hunter2` 漏掉；改为带引号/不带引号两种形态
- 跨窗口 `tab-N` 重名也是 `list_tabs`/`pageFor(tabId)` 的既有隐患（每个 Agent 进程只看自己的窗口，所以目前不出问题）

## 11. 结果与复盘（Outcomes & Retrospective）

- 结果：功能落地；每标签页一个目录，`index.jsonl` 概览 + `<seq>.json` 详情 + `<seq>.jsonl` 帧；Agent 通过提示词里的路径用 pi `read` / `bash` 读取，对话模式也注册了 `read`
- 未验证：真实模型下「看看这个页面怎么了」的排查提示词是否能自己读日志（需要用户的 API Key）
- 遗留：跨源 iframe 内发出的接口可能漏记；`fetch` 长连接流式响应在结束前不出现在概览；对话模式 `read` 不限路径（ADR 0008 后果节已登记）
- 回写位置：`docs/adr/0008-network-log-per-tab.md`、PRD §10 第 28 项（v0.16）、`ARCHITECTURE.md`（目录表、权限模式表、协议、用户数据表、新增「Network log」一节）
