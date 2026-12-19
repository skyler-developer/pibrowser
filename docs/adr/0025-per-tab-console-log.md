# 0025. 标签页控制台日志

- 状态：已采纳
- 日期：2026-12-12
- 关联：ADR 0008（标签网络日志——本决策镜像其生命周期与读取链路）

## 背景

网络日志（ADR 0008）只覆盖 `Network.*` 域的 API 流量；页面的 `console.*` 输出与报错无处可查。诊断"页面为什么不对劲"时，前端报错（空白页、`console.error` 线索）与 API 流量同样重要。用户此前确认过设计讨论（两级存储、与网络日志一致的生命周期），本次落地。

## 决策

### 采集

- 每个标签页通过 Electron `webContents.on("console-message")` 采集（Electron 45 的 `WebContentsConsoleMessageEventParams`：`message / level('info'|'warning'|'error'|'debug') / lineNumber / sourceId / frame.url`）。**不另 attach CDP debugger**——网络日志已占用每个页面的 debugger，重复 attach 冲突。
- 标签创建后、首次加载前开始监听（与网络日志同一时机）；前后台标签都记录；导航/刷新不清空；关签删除目录；应用启动 purge 上一轮。
- 第一版不采集 Shell、Agent 面板与扩展 Service Worker 的控制台。
- `console.log(object)` 得到的是 Chromium 格式化文本，不是对象快照；后续若要结构化参数/异常堆栈，复用网络日志的 debugger 加 `Runtime.consoleAPICalled`，不另起 debugger。

### 存储：概览索引 + 按需详情两级

```text
<userData>/console/<windowId>/<tabId>/
├── index.jsonl   # 每条消息一行：seq, t, level, preview(≤240字符,多行取首行), sourceId, lineNumber, frameUrl, messageBytes；长消息带 detail: "<seq>.json"
└── <seq>.json    # 长消息/多行消息全文：level, size, truncated(64KB封顶), lines[]（物理行≤4KB）
```

- 短单行消息只有索引行，不产生详情文件；`kind: "dropped"` 行标记刷屏丢弃（`count`），不建详情。
- 单标签一条异步写队列（与网络日志同型）；待写积压超过 1000 条时丢弃并计数，洪峰结束后标记仍落盘（marker 在首次丢弃时排队，执行时读取累计值）。
- 索引 2000 条压缩到最新 1500 条，同步删除被淘汰 seq 的详情文件。

### 脱敏

复用网络日志的 `redactText` / `redactUrl`：敏感键值掩码、URL 查询参数与 userinfo 脱敏；`sourceId`、`frameUrl` 同样过 `redactUrl`。已知局限：控制台可能直接打印无键名的裸秘密（Bearer Token 等），键名规则无法全部识别——因此日志只本地落盘，不自动注入模型上下文，由模型按需 `read`。

### Agent 读取链路

不新增工具，沿用 ADR 0008 的形态：`consoleDir` 经 AgentInit 传入 worker，`CHAT_PROMPT` / `LOCAL_PROMPT` 共用 `__NETWORK_LOG__` 占位符处注入两段日志说明（网络日志段 + 控制台日志段；LOCAL_PROMPT 此前没有占位符，本次补上）。对话与本机模式都通过内建 `read` 按需读取；系统提示词写明三步：`list_tabs` 确认 tab id → 读 `console/<tab>/index.jsonl` 过滤 warning/error → 只对可疑 `detail` 二次读取，结合网络日志交叉排查。

## 后果

- 主进程新增 `apps/desktop/src/main/console-log.ts`（`ConsoleLog` / `TabConsoleLog`），接线点与网络日志完全同构：tabs.ts `register()` 挂载、`destroyed` 关闭、index.ts purge + 每窗口 root、agent.ts/protocol.ts/worker.ts 传 `consoleDir`。
- 无桌面 UI 改动，无新工具。
- Electron 事件不含 `Runtime.exceptionThrown` 级别的未捕获异常堆栈，只有控制台输出；完整堆栈属后续 CDP 扩展。

## 验证

- `tools/console-log.test.mjs`：短消息只留索引、长/多行消息出详情+预览截断、脱敏（preview 与 detail 同源）、刷屏丢弃标记、关签删目录/静默标签不建目录。
- `pnpm test` / `typecheck` / `lint` 全绿。
