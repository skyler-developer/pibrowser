# 0039. Windows 外部 Agent CLI 仅允许本机管道连接

- 状态：已采纳（已实现：`apps/desktop/src/main/windows-cli-pipe.ts`，由 `apps/desktop/scripts/build-cli-pipe.mjs` 构建并随 extraResources 分发，2026-12-24 随 Windows 兼容批次合入）
- 日期：2026-12-24
- 关联：[ADR 0028](0028-external-agent-cli.md)

## 背景

ADR 0028 要求控制通道仅限本机。随机管道名用于区分每次启动的实例，token 用于应用层鉴权。两者都无法让 Windows 在建立管道连接时拒绝来自 SMB 的客户端。Node 的 `net.Server` 没有提供设置 `PIPE_REJECT_REMOTE_CLIENTS` 的接口。

## 决策

Windows 上由主进程启动一个随应用分发的辅助进程。它对首次监听和每次接受连接后创建的新实例都调用带有 `PIPE_REJECT_REMOTE_CLIENTS` 的 `CreateNamedPipeW`。首次创建还要求 `FILE_FLAG_FIRST_PIPE_INSTANCE`。主进程收到就绪通知后才发布端点。

辅助进程通过标准输入输出按连接编号传输字节。主进程沿用现有的每连接 token 校验、JSON 分帧与命令路由。辅助进程启动失败时不回退到默认管道，运行中退出时主进程移除端点。主进程退出后，辅助进程在输入流结束时退出。

## 备选方案

- 仅检查 token 会让网络客户端进入应用层，无法满足连接阶段的限制。
- 自定义 ACL 需要维护访问规则和身份映射。Windows 已有直接表达本机限制的管道标志。
- 原生 Node 扩展可减少一次进程间转发，但需要额外的原生模块构建与分发流程。

## 后果

Windows x64 构建、开发和测试使用系统 .NET Framework 编译器生成 `local-cli-pipe.exe`，打包时随 CLI 一起复制。应用运行时增加一个辅助进程，最多同时服务 64 个客户端。macOS 和 Linux 沿用 Unix socket。

[Windows 验证](../reference/external-agent-cli.md#验证)用可连接的普通管道作对照，在本机启动器完成鉴权请求前后分别通过 SMB 回环检查拒绝行为。
