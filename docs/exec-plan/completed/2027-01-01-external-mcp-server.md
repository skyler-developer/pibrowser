# 对外通用 MCP Server

- 状态：已完成（2027-01-01；双端验收与三轮独立 CR 均完成）
- 对应决策：[ADR 0044](../../adr/0044-external-mcp-server.md)

## 目标

- 用 `pibrowser-cli mcp` 向标准 MCP 客户端提供六个浏览器任务工具。
- 复用外部 CLI 的 token、传输、权限、任务 REPL、认领和回执，不增加网络监听或新执行路径。
- 官方 MCP Client 与 macOS / Windows 同一验收集可复核。

## 参考对象

- `packages/cli` 的参数、endpoint、传输与退出语义。
- `packages/external-agent/src/mcp/gateway.ts` 的 MCP 协商与结果形态；不沿用其面板会话边界。

## 约束

- 官方 `@modelcontextprotocol/sdk`，stdio transport；stdout 只承载 MCP 帧。
- 不新增顶层包，不开放 HTTP / CDP / 局域网，不改变 CLI 默认开关。
- `mutate` 必须有 request-id；不确定结果查询回执，不自动重放。
- macOS / Windows 同步适配，提交前独立 CR。

## 非目标

- 远程 / HTTP MCP、云托管、多用户共享、Playwright API 全量展开。
- 新插件权限、任务自动 finish、客户端配置自动写入。

## 工作拆分

1. 增加官方 SDK 依赖、MCP 工具声明与 CLI 帧映射。
2. 实现 `pibrowser-cli mcp` 生命周期、结构化结果与错误。
3. 增加内存传输协议测试和真实 Electron + 官方 Client 端到端验证。
4. 回写源码地图、CLI 参考、PRD 与 ADR，完成双端验收和独立 CR。

## 验收方式

- `tools/mcp-server.test.mjs` 覆盖六工具、映射、错误与协议隔离。
- `pnpm verify:external-mcp` 在真实浏览器中完成工具全流程。
- `pnpm test`、`pnpm typecheck`、`pnpm lint` 与相关 Electron 回归通过。
- Windows 同一 MCP Client 验收；未执行前明确待验收，不用 macOS 结果替代。

## 结果与复盘

- `pibrowser-cli mcp` 已以官方 SDK 提供六工具 stdio MCP；stdout 只承载协议，CLI stdout/stderr 在适配层捕获并转为结构化结果。
- 官方 Client 覆盖工具发现、参数映射、业务错误、request-id 重放、认领、恢复与结束。真实 Electron 全流程在 macOS 与 Windows 均通过（CI run 53182197579）。
- 适配器单测覆盖 `error` / `uncertain` 回执标记，以及流 `close` / `destroy(error)` 的 Promise 结算与监听清理。
- 真实进程退出断言覆盖初始化后关闭、控制面关闭及直接 EOF，退出码均为 0；Windows 直接 `.cmd` 由官方 cross-spawn 处理，无额外手工转义。
- 2027-01-02 真实宿主复验：Codex 0.179.0 在真实模型回合中调用 `browser_run` 执行 `return 40 + 2`，工具事件完成且返回 `value: 42`；Claude Code 2.1.335 经真实 CLI 控制通道发现六工具并调用 `browser_run` 返回 `value: 42`（未运行模型回合、未消耗模型额度）。CatPaw 桌面端已成功注册 MCP 配置，但真实发送被 `EVALUATION_REQUIRED` 拒绝，不计为工具调用通过。
- 初审与复审发现的 EOF 挂起、退出码空断言、错误标记、Windows 包装和异常提示问题均已修复并复审通过。
- 全量 804 项测试（801 通过、3 平台跳过）、typecheck、lint 通过。长期事实已回写源码地图、外部 CLI 参考、PRD §5.7 / §10 第 105 项与 ADR 0044。
