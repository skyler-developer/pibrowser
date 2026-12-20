# PI 浏览器（pibrowser）

开源的 AI 原生主浏览器（对标 Tabbit）：你描述目标，它带着你的登录态完成跨网页与本地文件的任务，并交付可下载的结果。

[![GitHub release](https://img.shields.io/github/v/release/skyler-developer/pibrowser.svg)](https://github.com/skyler-developer/pibrowser/releases/latest) [![Downloads](https://img.shields.io/github/downloads/skyler-developer/pibrowser/total.svg)](https://github.com/skyler-developer/pibrowser/releases)

> 命名：对外产品名是 **PI 浏览器**；仓库与代码标识统一用词干 `pibrowser`（包作用域 `@pibrowser/*`、JS 标识符 `piBrowser`、内部协议 `pibrowser://`、应用 ID `com.pibrowser.*`）。旧代号 OpenAgentBrowser / `oab` 已退役。

- 独立浏览器：Electron，不是 Chrome 的附属控制器
- 模型自由：纯 BYOK，直连各厂商接口，不经过任何项目服务器
- 本地优先：会话、截图、产物默认留在本机
- 开源可审计：Apache-2.0

## 当前状态

M0 技术验证已完成，当前处于 MVP 迭代。产品已具备基础浏览、登录态持久化、会话历史、BYOK 模型配置和本地交付；对话模式只读，本机模式使用任务专属浏览器执行。当前实现、限制与验证入口见 [`ARCHITECTURE.md`](ARCHITECTURE.md)；M0 基准结果是历史记录，不代表当前版本已重跑。

## 下载安装

安装包由 CI 打包并发布在 GitHub Releases，无需自己构建：

| 平台 | 直链下载 | 说明 |
|---|---|---|
| macOS (Apple Silicon) | [`PI-Browser-mac-arm64.dmg`](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-mac-arm64.dmg) | 亦提供 [zip 版](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-mac-arm64.zip) |
| Windows (x64) | [`PI-Browser-win-x64.exe`](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-win-x64.exe) | 亦提供 [zip 版](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-win-x64.zip) |

- 所有版本与完整更新记录：[GitHub Releases](https://github.com/skyler-developer/pibrowser/releases)
- [Nightly 构建](https://github.com/skyler-developer/pibrowser/releases/tag/nightly)：main 分支最新构建，每日自动更新，随时被覆盖，仅供尝鲜
- 安装包未做商用代码签名：macOS 为 ad-hoc 签名，首次打开若被 Gatekeeper 拦截，在「系统设置 → 隐私与安全性」点「仍要打开」；Windows 首次运行会弹 SmartScreen，点「更多信息 → 仍要运行」

## 开发环境

- **Node 24.x**：版本由根目录 `.nvmrc` 钉定，进入项目目录后执行 `nvm use`。若你的环境把 `NVM_NODEJS_ORG_MIRROR` 指向了镜像，安装 Node 前请取消该变量。
- **pnpm**：由 corepack 提供，版本由根 `package.json` 的 `packageManager` 钉定。首次使用前执行 `corepack enable`；corepack 不读项目 `.npmrc` 的 registry，若你的用户级 npm 配置了镜像，先执行 `export COREPACK_NPM_REGISTRY=https://registry.npmjs.org`
- **依赖源**：一律走官方源，由根目录 `.npmrc` 固定；Electron 二进制从 GitHub 官方发布下载
- **模型 Key**：启动后在「设置」页选择 pi 内置供应商与模型，或添加 OpenAI / Anthropic 兼容自定义端点；Key 按供应商经系统钥匙串加密保存在本机。自定义模型可自动获取或手动添加，本地端点可无 Key。验证脚本从环境变量 `DEEPSEEK_API_KEY` 读取，可复制 `.env.example` 为 `.env` 填入

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm install` | 安装依赖并下载 Electron 二进制 |
| `pnpm dev` | 启动开发模式（Vite 开发服务器 + Electron） |
| `pnpm build` / `pnpm typecheck` / `pnpm lint` / `pnpm test` | 构建、类型检查、lint、仓库测试（含包边界规则） |

完整的源码地图与进程模型见 [`ARCHITECTURE.md`](ARCHITECTURE.md)。

## 文档

当前实现见 [`ARCHITECTURE.md`](ARCHITECTURE.md)，界面视觉与动效见 [`DESIGN.md`](DESIGN.md)，界面变更见 [UI 与交互规范](docs/reference/ui-interaction-guidelines.md)。

PRD、ADR、执行计划、调研与任务模板均随 Git 分发在 `docs/` 下（均已逐份通过公开边界复查）；少数含内部信息的文档与全部非 Markdown 过程材料由 `.gitignore` 排除在仓库外。文档地图见 [docs/README.md](docs/README.md)。

## 参与协作

AI Coding Agent 从根目录 [`AGENTS.md`](AGENTS.md) 开始阅读。
