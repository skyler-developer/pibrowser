# 0044. 对外通用 MCP Server

- 状态：已采纳（2027-01-01 用户确认实现）
- 日期：2027-01-01
- 关联：[ADR 0028](0028-external-agent-cli.md)（外部 Agent 控制面与权限）、[ADR 0040](0040-external-agent-backend.md)（内部 MCP 网关）

## 背景

外部 CLI 已提供标签清单、任务内 Playwright JavaScript、认领、恢复、回执与结束能力，但只支持能执行 shell 命令的宿主。通用 MCP 客户端需要标准工具发现与调用接口。ADR 0028 因此预留了 MCP Server，但明确不做第二套浏览器运行时，也不向同机进程开放全局 CDP。

## 决策

1. **标准 stdio MCP，不新增网络监听。** `pibrowser-cli mcp` 使用官方 `@modelcontextprotocol/sdk`，通过标准输入输出完成 initialize、tools/list 与 tools/call。客户端仍经 `LocalAgent/endpoint.json` 中现有 unix socket / Windows named pipe 与轮换 token 连接浏览器，不开放 HTTP、CDP 或局域网地址。
2. **复用 CLI 控制面与 per-task REPL。** MCP 只把工具参数映射为既有 CLI 帧，权限、站点名单、任务隔离、认领、request-id 幂等、回执和 finish 全部沿用 ADR 0028，不新建浏览器执行路径，不给外部客户端额外权限。
3. **固定六个原子工具。** `browser_diagnose`、`browser_run`、`browser_claim`、`browser_resume`、`browser_receipt`、`browser_finish`。`browser_run` 接收任务名、整段 JavaScript、`effect`、可选 `requestId`、认领列表与等待时间；`mutate` 必须携带 request-id。结果同时提供可读文本与结构化 JSON，业务失败使用 `isError`，协议错误只留给 MCP 层本身。
4. **同 CLI 的不确定结果语义。** 调用超时、连接中断或客户端退出不得被解释为浏览器未执行；调用方用 `browser_receipt` 核对，不自动重放变更。MCP 进程退出不隐式结束任务，任务由 `browser_finish` 或既有空闲策略释放。
5. **macOS 与 Windows 同时交付。** 协议与工具映射不依赖平台；底层传输继续使用既有 unix socket / named pipe。自动化覆盖标准 MCP 客户端协商、工具发现、调用、错误、幂等与认领；两端运行同一验收集。

## 备选方案

**新增回环 HTTP MCP Server**：协议选择更多，但会新增监听端口和鉴权面，并重复已有内部网关的生命周期管理。落选；需要远程或 HTTP 时另立 ADR。

**复用面板外部 Agent 的内部 MCP 网关**：它服务面板会话的只读 / 本地工具，token 与生命周期属于单个面板后端，不能代表独立外部任务。落选；仅复用协议经验，不复用其会话边界。

**把每个 Playwright API 展开为 MCP 工具**：发现直观但 schema 膨胀，且与现有整段 JavaScript、REPL 中间态和幂等回执不兼容。落选；保留六个原子工具。

## 后果

- 正面：Codex、Claude Code、Cursor 与其他标准 MCP 客户端可直接使用浏览器登录态与任务执行面，无第二套权限模型。
- 代价：客户端需支持 stdio MCP 并运行已安装的 `pibrowser-cli`；复杂脚本仍需理解 effect、request-id 与回执，不能把工具调用成功等同于业务成功。
- 边界：不做公网 / 局域网服务、远程共享、云托管、全局 CDP、独立插件权限或 Playwright API 全量展开。

## 验证

- 纯测试覆盖工具清单、参数映射、结构化结果、业务错误与 stdin 协议隔离。
- 使用官方 MCP Client 经内存传输完成 initialize、tools/list、tools/call。
- 真实 Electron + 官方 MCP Client 完成 diagnose、read、request-id 重放、claim、resume、receipt 与 finish，并验证关闭控制面后的友好错误。
- 结果：2027-01-01 macOS 与 Windows 均通过上述真实 stdio 全流程及正常 EOF 退出断言（CI run 53182197579）。
- 真实宿主结果：2027-01-02 Codex 0.179.0 与 Claude Code 2.1.335 均实际调用 `browser_run` 并返回 `value: 42`；CatPaw 桌面端仅完成 MCP 注册，发送被 `EVALUATION_REQUIRED` 拒绝，未计为通过。
