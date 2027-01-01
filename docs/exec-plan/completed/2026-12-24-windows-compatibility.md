# Windows 全仓兼容性审计与修复

> 状态：已完成（2027-01-01 在 Windows 实机完成验收：安装包、Window Controls Overlay、PowerShell、DPAPI 与 `viaCli`；期间修复 Windows 键盘焦点回弹、划词翻译卡片尺寸、窄窗口竖栏顶栏布局，以及验证与评测脚本的 Windows 兼容问题）。创建：2026-12-24。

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
- 2027-01-01：在 Windows 实机完成验收并修复实测问题：
  - 地址栏 Ctrl+Enter 打开后台标签时，新视图在 Windows 上延迟抢走原生焦点，focus 事件内的同步 `webContents.focus()` 会被覆盖，地址栏丢失键盘；改为事件内同步回焦、Windows 下一个 timer turn 再回焦一次，并处理焦点事件早于监听注册的情况（`apps/desktop/src/main/index.ts`）。
  - 划词翻译：从 42×42 的选区工具切到 420 宽的翻译卡片时，渲染进程在旧视口下上报的尺寸把覆盖层固定成 42×42；主进程忽略与状态名义宽度不符的尺寸上报并等正确视口下的观察（`apps/desktop/src/main/translate-bubble.ts`）。
  - Windows 竖栏 + 窄窗口（≤720px）时系统标题栏按钮占去顶栏右侧 138px，640px 下地址栏被压到 55px，收藏与翻译按钮挤进输入框不可点击；顶栏增加紧凑规则（对话切换只留图标、收紧间距与导航按钮），640px 下两个动作按钮完整可见可点（`apps/desktop/src/renderer/src/app.css`）。
  - 验证脚本：`verify/external-agent.cjs` 在 Windows 写 `.cmd` 替身（codex / claude / dsh），让外部 Agent 后端端到端可在 Windows 实测。
  - 评测台账：`evaluation/harness/ledger.mjs` 的跑次文件名改用 `basename`，避免 Windows 反斜杠绝对路径写进 `run` 列后比较找不到基线。
  - `tools/chrome-import.test.mjs` 的「不存在 Chrome」断言显式传空 env，避免在本机装有 Chrome 的 Windows 主机上读到真实用户配置。

## 验证记录

- Node `24.14.0`、pnpm `12.23.0`：`pnpm test` 501 项，498 通过、3 个 Windows 实机专项跳过；`pnpm test:evaluation` 24 项通过；`pnpm typecheck`、`pnpm lint`、`pnpm build` 全绿；`git diff --check` 通过。
- macOS 真实 Electron：全量 `verify:ui`、`verify:images`、横条与竖栏 `verify:task-panel`、`verify:external-cli` 和 `verify:chrome-import` 均通过。模型选择器相关断言已更新为检查图标和可访问名称。
- 未在当前 macOS 环境运行 Windows 安装包、Window Controls Overlay、PowerShell 进程执行、DPAPI 或 `viaCli` 场景实机测试；named pipe 与 `.cmd` 启动器已于 2026-12-24 在 Windows 实机通过（见 [外部 Agent CLI 计划](../active/2026-12-15-external-agent-cli.md) §13–14 与 ADR 0039）。Windows 发布链路仍在 Windows runner 执行 `pnpm dist:win`；本轮纯逻辑已覆盖对应平台分支，实机验收不能由静态结果替代。
- 2027-01-01，Windows 11（10.0.26200）x64、Node 24.13.1、pnpm 12.23.0：
  - `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm test`（774 项，771 通过、3 跳过、0 失败）、`pnpm test:evaluation`（26/26）全绿。
  - 真实 Electron：`verify:ui`、`verify:images`、`verify:agent-error`、`verify:local-file-preview`、`verify:translate`、`verify:task-panel`（横栏与竖栏）、`verify:scheduled-tasks`、`verify:companion`、`verify:external-cli`（含 `viaCli` 与 Windows named pipe）、`verify:external-agent`、`verify:page-menu`、`verify:permission`、`verify:tab-close-unload`、`verify:external-url`、`verify:chrome-import`、`verify:extensions`、`verify:task-browser`、`verify:cdp`（9/9）、`verify:project-context` 全部通过；`verify:plugins` 按 PRD §10 第 87 项隐藏而打印 `VERIFY-SKIPPED`。
  - 实机专项：本地模式真实 pi 会话声明并执行 `powershell` 工具（`bash` 已移除）、输出回传模型；真实 Windows DPAPI 包裹的 Chrome Cookie 密钥经 PowerShell `ProtectedData.Unprotect` 解开，并以 AES-256-GCM 解出合成 `v10` Cookie。
  - `pnpm dist:win` 直连 GitHub（走代理会 `socket hang up`）产出 `apps/desktop/dist/PI-Browser-win-x64.exe`（NSIS）与 `PI-Browser-win-x64.zip`；解包后的 `PI 浏览器.exe` 用一次性 profile 启动冒烟通过（渲染壳加载、`window.piBrowser` 桥可用、WCO overlay、中文界面、新标签输入卡）。
  - 未执行：`verify:pi`（本机无 `DEEPSEEK_API_KEY`）、`verify:external-agent-claude` / `verify:external-agent-dsh`（需本机真实 Claude Code / dsh，未安装）、`verify:extensions:store`（可选联网商店检查）。
