<p align="center">
  <img src="apps/desktop/src/renderer/src/assets/product-logo.png" width="96" height="96" alt="PI 浏览器 Logo">
</p>

<h1 align="center">PI 浏览器</h1>

<p align="center"><strong>基于 Pi Agent SDK 构建的开源 AI 原生浏览器</strong></p>

<p align="center">
  描述你想完成的任务，Agent 就能沿用你的登录状态跨网页操作、读写本地文件，并把结果保存在你的设备上。
</p>

<p align="center">
  <a href="https://github.com/skyler-developer/pibrowser/releases/tag/v0.16.0"><img src="https://img.shields.io/badge/release-v0.16.0-blue" alt="GitHub 发布版本 v0.16.0"></a>
  <a href="https://github.com/skyler-developer/pibrowser/releases"><img src="https://img.shields.io/github/downloads/skyler-developer/pibrowser/total.svg" alt="下载量"></a>
</p>

<p align="center">
  <a href="#快速开始">下载</a> ·
  <a href="docs/README.md">文档</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src=".github/readme-demos/product-screenshot.png" width="800" alt="PI 浏览器全屏新标签页中的「简要介绍PI Browser」对话">
</p>

## 产品亮点

1. 🌐 **浏览器即执行环境**。Agent 能快速读取页面内容，在同一浏览器环境中跨页面操作，从理解目标到交付结果，完成整个任务。
2. 🧩 **支持完整的 PI 生态**。你可以沿用 PI 的扩展方式，按需为 Agent 添加工具和能力。
3. ⚡ **Coding-first 执行范式**。Agent 通过编写和运行代码操作网页，执行方式针对浏览器场景做了专门优化。在多项任务评测中，PI 浏览器的表现优于其他 browser-use 产品。
4. 🔑 **数据存本地，模型自己选**。浏览器数据保存在本地。你使用自己的 API Key 直接连接所选的模型服务。
5. 🔌 **让你常用的 Agent 操作 PI 浏览器**。PI 浏览器提供接入 Skill、命令行工具 `pibrowser-cli` 与标准 MCP Server（`pibrowser-cli mcp`）。Codex、Claude Code 等 Agent 可以通过它们读取网页、操作标签页，把浏览器任务接入现有工作流。[接入说明](docs/reference/external-agent-cli.md)

## 🎬 本地模式演示

### 本地开发 · 改完源码，左侧预览自动更新

在右侧对话中让 PI 为徒步网站新增难度筛选。源码保存后，左侧预览自动更新，切换筛选时路线列表和数量随之变化。

在本地模式下，PI 浏览器的 Agent 还能读取接口请求与响应日志，以及浏览器控制台日志。做前后端联调时，它可以结合页面表现和日志定位问题，修改前后端代码，再在浏览器中操作页面并核对接口返回，完成从排查、改动到功能验证的整个流程。

![PI 修改本地项目源码，预览自动更新并展示难度筛选](.github/readme-demos/01-live-development.gif)

<details>
<summary>功能验收 · 按需求文档测试商城</summary>

PI 读取验收需求，操作购物车并提交测试订单，发现小计达到 ¥99 时仍收取 ¥8 运费。

![PI 按需求文档测试购物车和下单流程，发现包邮边界问题](.github/readme-demos/02-functional-testing.gif)

</details>

<details>
<summary>发送邮件 · 把产品周报发到测试邮箱</summary>

PI 读取产品周报的样例指标，写成邮件并发送到本地测试邮箱。页面显示送达回执。

![PI 读取产品周报、填写邮件并确认测试邮箱收到邮件](.github/readme-demos/03-email-delivery.gif)

</details>

## 当前状态

项目目前处于 MVP 迭代阶段，已具备基础浏览、登录态持久化、会话历史、BYOK 模型配置和本地交付。对话模式只读，本地模式使用任务专属浏览器执行。另有可单独打包的 iOS / Android 手机伴侣预览，可与桌面配对并续聊。

## 快速开始

### 1. 下载安装

选择适合你系统的安装包。

| 平台 | 直链下载 | 说明 |
|---|---|---|
| macOS (Apple Silicon) | [`PI-Browser-mac-arm64.dmg`](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-mac-arm64.dmg) | 亦提供 [zip 版](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-mac-arm64.zip) |
| Windows (x64) | [`PI-Browser-win-x64.exe`](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-win-x64.exe) | 亦提供 [zip 版](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-win-x64.zip) |

- 所有版本与完整更新记录：[GitHub Releases](https://github.com/skyler-developer/pibrowser/releases)
- [Nightly 构建](https://github.com/skyler-developer/pibrowser/releases/tag/nightly)：main 分支最新构建，每日自动更新，随时被覆盖，仅供尝鲜
- 安装包未做商用代码签名：macOS 为 ad-hoc 签名，首次打开若被 Gatekeeper 拦截，在「系统设置 → 隐私与安全性」点「仍要打开」；Windows 首次运行会弹 SmartScreen，点「更多信息 → 仍要运行」

### 2. 配置模型

打开 PI 浏览器，进入「设置 → AI 与 Agent」，选择模型供应商和模型，填入你自己的 API Key。首次使用推荐选择 DeepSeek 模型。你也可以添加 OpenAI 或 Anthropic 兼容端点。

### 3. 试一个任务

打开一个网页，在 Agent 输入框里描述你想完成的事，比如「总结这篇文章，列出三个要点」。

## 🧭 未来规划

1. **基于 Chromium fork 构建 PI 浏览器**。让用户从现有浏览器无感迁移，延续原有的浏览习惯。
2. **以 PI 浏览器为入口，把手机伴侣扩展为面向移动端的 personal Agent**。目前已提供 iOS / Android 手机伴侣预览（与桌面配对、续聊）；目标是让 Agent 理解你的目标、偏好和工作习惯，在手机与电脑之间延续任务，协调不同应用完成多步骤工作，并自动处理重复的日常事务。

## 开发与贡献

- **从源码运行。** 项目使用 Node.js 24 和 pnpm。克隆仓库后，按开发指南安装依赖并启动桌面应用。[开发指南](ARCHITECTURE.md#commands)
- **反馈问题或提出建议。** 欢迎在 GitHub Issues 报告 Bug 或分享使用场景。报告 Bug 时，请附上 PI 浏览器版本、操作系统和复现步骤。[GitHub Issues](https://github.com/skyler-developer/pibrowser/issues)
- **提交改动。** 欢迎提交 Pull Request。开发前可查阅源码地图和协作约定，提交前请运行 `pnpm typecheck`、`pnpm lint` 和 `pnpm test`。[源码地图](ARCHITECTURE.md) · [协作约定](AGENTS.md)

更多开发文档见 [文档地图](docs/README.md)。

PI 浏览器以 Apache-2.0 许可证开源。[许可证](LICENSE)
