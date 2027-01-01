# Chrome 扩展兼容现状

更新日期：2027-01-01。本文记录已实现行为与实测范围，不代表完整 Chrome API 兼容承诺。

## 用户能力

- 从 Chrome 应用商店安装 Manifest V3 扩展，或选择包含 `manifest.json` 的本地 unpacked 目录。本地目录会复制到 PI 浏览器的受管目录，不依赖原始路径继续存在。
- 在「Chrome 扩展」标签页（三点菜单 → 扩展 → 管理 Chrome 扩展，或地址栏输入 `pibrowser://extensions`）查看名称、版本、来源和权限，执行启用、停用、打开选项页与确认卸载。
- 工具栏右侧三点菜单的「扩展」列表展示扩展操作，支持 badge 与原生弹窗。扩展的 `tabs/windows` 调用映射到真实 PI 浏览器标签和窗口，扩展右键菜单并入网页菜单。
- 本地与商店安装均按实际待安装包的清单显示命名和权限；可选权限请求与卸载也显示原生确认，默认选择取消/拒绝。商店页面与扩展页使用同一卸载流程。
- 安装、启停和卸载串行执行，状态原子写入本机注册表。重启只恢复注册表中已启用且路径匹配的版本，不扫描加载磁盘上的其他版本。
- 商店扩展在启动时和每 5 小时检查一次官方更新。只有下载后的 manifest 证明没有新增权限时才自动升级；新增权限留在条目下等待「复核并更新」，默认取消。旧版本在新版本加载并原子提交后才清理，加载或写盘失败会恢复旧版本。停用扩展只更新记录，不因更新启动。本地 unpacked 扩展不走商店更新（ADR 0043）。
- 管理页「检查更新」会显示检查中、可更新版本、需复核权限数与失败原因；单项更新失败不阻塞其他扩展。

## 隔离与存储

- Chrome 扩展仅进入 `persist:pibrowser-main`，临时窗口不加载扩展、不注入 action 组件，也不能查询或管理主窗口的扩展。商店管理只接受该会话下官方商店顶层页面发起的操作。
- 扩展页面不进入 Agent 标签列表；Agent 浏览器工具拒绝直接导航到扩展文档，并在目标页、导航结果和显式目标子 frame 上检查扩展协议。Chrome 扩展与 PI 浏览器产品插件不共享权限或执行模型。
- 文件位于 Electron `userData/Extensions/`，清单为 `userData/chrome-extensions.json`。清除浏览数据不会隐式卸载扩展；卸载需要单独确认。
- `src/preload/extension-compat.ts` 将 Electron 不完整的 `browser.*` 命名空间对齐到兼容层增强后的 `chrome.*`。这不等于额外实现所有 Firefox WebExtension API。

## 实测记录

以下结果来自 macOS 与 Windows 上的官方 Chrome 应用商店和本地测试网页。验证从「三点菜单 → 扩展 → 管理 Chrome 扩展」打开商店，安装走与 Chrome 导入相同的官方 CRX 下载与权限确认路径；每个扩展还经过统一重启恢复和卸载。macOS 使用本机与 CI，Windows 使用 GitHub Actions 同一驱动验收（[CI run 53173055291](https://github.com/skyler-developer/pibrowser/actions/runs/53173055291)），两端均为 20/20 通过。

| 扩展 | 本次版本 | 已验证的核心路径 |
|---|---|---|
| uBlock Origin Lite | 2026.1228.1533 | 商店取消/确认安装；默认 DNR 规则集启用；重启恢复；卸载 |
| Dark Reader | 4.9.138 | 实际页面深色变换；三点菜单原生弹窗；重启恢复；卸载 |
| Immersive Translate | 1.36.8 | 选项页与 MV3 后台 worker；重启恢复；卸载 |
| Tampermonkey | 5.5.1 | 安装与选项页；重启恢复；卸载 |
| Adblock Plus | 4.56.2 | 安装与选项页；重启恢复；卸载 |
| AdGuard AdBlocker | 5.6.4.25 | 安装与选项页；重启恢复；卸载 |
| Ghostery | 10.6.19 | 安装与选项页；重启恢复；卸载 |
| Privacy Badger | 2026.9.15.2 | 安装与选项页；重启恢复；卸载 |
| Google Translate | 2.0.18 | 安装与选项页；重启恢复；卸载 |
| Global Speed | 3.4.128 | 安装与选项页；重启恢复；卸载 |
| SponsorBlock | 6.1.6 | 安装与选项页；重启恢复；卸载 |
| Return YouTube Dislike | 4.1.7 | 安装与选项页；重启恢复；卸载 |
| Stylus | 2.4.18 | 安装与 MV3 后台 worker；重启恢复；卸载 |
| Violentmonkey | 2.50.0 | 安装与选项页；重启恢复；卸载 |
| React Developer Tools | 8.0.1 | 安装与 MV3 后台 worker；重启恢复；卸载 |
| Redux DevTools | 3.2.13 | 安装与选项页；重启恢复；卸载 |
| Wappalyzer | 6.12.16 | 安装与选项页；重启恢复；卸载 |
| ColorZilla | 4.1 | 安装与选项页；重启恢复；卸载 |
| GoFullPage | 8.13 | 安装与选项页；重启恢复；卸载 |
| OneTab | 2.24 | 安装与选项页；重启恢复；卸载 |

通用探针只证明安装、启用、对应扩展页或后台 worker、重启恢复与卸载，不承诺各扩展的全部功能、登录后流程、付费能力或站点兼容。uBOL、Dark Reader、沉浸式翻译另有上表所列专项探针。候选中的 DuckDuckGo Privacy Essentials、Video Speed Controller 与 Momentum 因官方 CRX 返回 404，JSON Formatter 因响应不是有效 CRX，未计入本组通过数。

固定 MV3 夹具还覆盖 content script、storage、runtime messaging、`tabs.query/create`、options、action popup、临时窗口隔离、重复/并发安装、启停与两次重启。DNR 由商店实测覆盖：uBOL 的默认静态规则集已在真实安装中注册启用。Electron 的 unpacked 安装路径未可靠触发 `runtime.onInstalled`，该项不在通过条件中。

## 已知边界

- 优先 MV3；本地 MV2 仅按 Electron 与上游实际能力加载，没有兼容性保证。
- 上游兼容层不是完整 Chromium。快捷键分发、原生消息、侧边栏、开发者工具面板、部分用户脚本与密码管理器能力需要逐项验证。
- 真实扩展可能打印未知权限或 CSP 警告。只有核心路径通过时才记录为对应能力可用，警告本身不被隐藏或视为全量兼容。
- 从 Chrome 导入扩展列表已实现（2026-12-13，[ADR 0026](../adr/0026-chrome-import-and-bookmark-folders.md)）：商店扩展按 ID 重新下载安装，本地目录中的扩展复制安装，每个扩展安装前仍显示与手动安装相同的权限确认；Chrome 内置、由组织管理、已停用、Manifest V2 和找不到文件的扩展不导入，导入报告逐条说明原因。扩展的设置与数据不随扩展迁移。
- 尚未实现 Chrome 密码导入、云同步和多 profile。Top 20 已完成 macOS 与 Windows 真实验收；通过范围仍以上述固定探针为限。
- 扩展弹窗在 Electron 上可能收不到首选尺寸事件，兼容补丁会在事件未到达时测量内容并显示弹窗。商店验证覆盖 Dark Reader 在 macOS 上从三点菜单打开弹窗的路径。见 [弹窗修复归档](../exec-plan/completed/2026-12-05-extension-popup-invisible.md)。

## 验证

```sh
pnpm verify:extensions
```

该命令离线运行固定夹具，覆盖三次独立 Electron 启动。

```sh
pnpm verify:extension-updates
```

该命令用本地伪商店包验证同权限自动升级、权限扩大取消 / 批准、停用更新、检查失败保留旧版和卸载清理，不访问真实商店。

```sh
pnpm verify:extensions:store
```

该命令需要访问 Chrome 官方商店及其扩展下载端点，使用一次性 profile，从官方来源安装上述 20 个扩展，逐项探针后统一重启并卸载。商店页面、扩展版本和远程规则变化可能使结果变化；报告写到 `/tmp/pibrowser-chrome-store-compatibility.json`。设置 `PI_BROWSER_EXTENSION_REPORT_DIR` 可改变报告目录；手动运行 `.github/workflows/ci.yml` 会在 macOS 和 Windows 上执行同一验收集并上传报告。
