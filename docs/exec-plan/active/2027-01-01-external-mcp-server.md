# 对外通用 MCP Server

- 状态：进行中（2027-01-01 立项）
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
