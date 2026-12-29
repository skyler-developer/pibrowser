# Windows 全仓兼容性审计与修复

> 状态：进行中（2026-12-25 完成全仓平台审计与纯逻辑修复，macOS 侧验证全绿；Windows 实机验收——安装包、Window Controls Overlay、PowerShell、DPAPI 与 `viaCli` 场景——待 Windows 环境执行，见「验证记录」；named pipe 与 `.cmd` 启动器已于 2026-12-24 在 Windows 实机通过，见 [外部 Agent CLI 计划](2026-12-15-external-agent-cli.md) §13–14）。创建：2026-12-24。

## 目标

- 审计桌面主进程、preload、renderer、Agent、CLI、插件、构建脚本与验证脚本中的 Windows 不兼容点。
- 修复能够由仓库代码确认的缺陷，并补可在当前 macOS 环境运行的回归测试。
- 区分「代码已修复」「静态检查通过」「仍需 Windows 实机验证」，不把未运行的平台验证写成通过。

## 参考对象

- 当前 Windows 打包、窗口控件、快捷键、Chrome 导入和外部 CLI 支持：`ARCHITECTURE.md`、ADR 0026 / 0028 / 0039。
- pi SDK 的 shell / 文件工具实际实现与本仓库的适配入口。
- Windows 路径、进程、命令行、文件系统与 Electron 跨平台 API 语义。

## 约束

- 保持 Electron 独立浏览器、BYOK、本地交付、Agent 进程与包边界不变。
- 不引入托管服务，不改变现有权限模型，不自动重放有副作用的操作。
- 保留用户已有修改；不为了兼容 Windows 改写无关功能。
- 不通过切换到镜像或安装未声明依赖来完成验证。

## 非目标

- 不绕过 Windows Chrome App-Bound Encryption 或 named pipe 的远端访问限制。
- 不宣称完成 Windows 实机 UI / 安装 / 真实 Agent 验收，除非实际执行对应检查。
- 不处理与 Windows 兼容无关的既有缺陷。

## 验收方式

- 对每处修复补充针对路径、参数、进程或平台分支的测试，优先将平台决策提取为可注入的纯逻辑。
- 运行相关单测，再运行 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`。
- 汇总仍需 Windows runner / 实机执行的打包、Electron UI、外部 CLI 与本机 Agent 验证。

## 工作方式

1. 全仓搜索平台分支、POSIX 路径、shell 命令、进程启动和快捷键实现，并阅读命中代码的上下文。
2. 按「确定缺陷 / 风险待证 / 平台有意差异」分类，只修确定缺陷或能以测试复现的问题。
3. 小步修改并执行增量检查；收口时检查完整 diff、文档同步与残余平台风险。

## 进展

- 2026-12-24：开始审计。仓库已有 Windows 安装包、窗口控件、Chrome 导入、named pipe CLI 与平台快捷键支持；已明确记录的主要缺口是本机 Agent 的 bash 语义。
- 2026-12-25：完成主进程、Agent、CLI、renderer、构建与验证脚本的平台审计。保留审计期间出现的其他并行修改，不回退、不并入本次说明。
- 本机 Agent：Windows 通过 pi 工具修饰符启用 `powershell`、移除 `bash`，对恢复的旧会话同样生效；提示词换成 PowerShell 的超时、后台进程和清理指引；面板/回放把 PowerShell 识别为命令步骤。
- 路径与落盘：路径包含判断使用 Windows 的大小写、盘符和 UNC 语义；Chrome 默认目录遵循 `LOCALAPPDATA`；下载、页面保存、回放、DOCX/XLSX、REPL artifact/helper 与 `fetchPage` 处理保留设备名和末尾点/空格；CLI 任务目录避免大小写碰撞与设备名，普通小写目录保持兼容。
- 快捷键：Windows/Linux 使用 Ctrl+H 历史、Ctrl+J 下载、Alt+←/→ 后退/前进、Ctrl+PageUp/PageDown 邻标签、Ctrl+Shift+I 开发者工具、Ctrl+Shift+E 截图，移除 Ctrl+Y、Ctrl+方向键和 Ctrl+Alt+E 的冲突；macOS 不变。
- CLI 启动器：`.cmd` 显式禁用延迟展开，覆盖路径中的 `!`；真实外部 CLI 验证脚本按实际目录查找带摘要的 Windows journal。
- 文案：API Key 的存储提示改为跨平台「系统安全存储」，Chrome 在 macOS 的钥匙串授权说明保持平台专用。

## 验证记录

- Node `24.14.0`、pnpm `12.23.0`：`pnpm test` 501 项，498 通过、3 个 Windows 实机专项跳过；`pnpm test:evaluation` 24 项通过；`pnpm typecheck`、`pnpm lint`、`pnpm build` 全绿；`git diff --check` 通过。
- macOS 真实 Electron：全量 `verify:ui`、`verify:images`、横条与竖栏 `verify:task-panel`、`verify:external-cli` 和 `verify:chrome-import` 均通过。模型选择器相关断言已更新为检查图标和可访问名称。
- 未在当前 macOS 环境运行 Windows 安装包、Window Controls Overlay、PowerShell 进程执行、DPAPI 或 `viaCli` 场景实机测试；named pipe 与 `.cmd` 启动器已于 2026-12-24 在 Windows 实机通过（见 [外部 Agent CLI 计划](2026-12-15-external-agent-cli.md) §13–14 与 ADR 0039）。Windows 发布链路仍在 Windows runner 执行 `pnpm dist:win`；本轮纯逻辑已覆盖对应平台分支，实机验收不能由静态结果替代。
