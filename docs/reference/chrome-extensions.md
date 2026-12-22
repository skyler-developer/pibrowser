# Chrome 扩展兼容现状

更新日期：2026-12-21。本文记录已实现行为与实测范围，不代表完整 Chrome API 兼容承诺。

## 用户能力

- 从 Chrome 应用商店安装 Manifest V3 扩展，或选择包含 `manifest.json` 的本地 unpacked 目录。本地目录会复制到 PI 浏览器的受管目录，不依赖原始路径继续存在。
- 在「Chrome 扩展」标签页（三点菜单 → 扩展 → 管理 Chrome 扩展，或地址栏输入 `pibrowser://extensions`）查看名称、版本、来源和权限，执行启用、停用、打开选项页与确认卸载。
- 工具栏右侧三点菜单的「扩展」列表展示扩展操作，支持 badge 与原生弹窗。扩展的 `tabs/windows` 调用映射到真实 PI 浏览器标签和窗口，扩展右键菜单并入网页菜单。
- 本地与商店安装均按实际待安装包的清单显示命名和权限；可选权限请求与卸载也显示原生确认，默认选择取消/拒绝。商店页面与扩展页使用同一卸载流程。
- 安装、启停和卸载串行执行，状态原子写入本机注册表。重启只恢复注册表中已启用且路径匹配的版本，不扫描加载磁盘上的其他版本。暂不自动更新商店扩展；如需新版本，需卸载后重新安装。

## 隔离与存储

- Chrome 扩展仅进入 `persist:pibrowser-main`，临时窗口不加载扩展、不注入 action 组件，也不能查询或管理主窗口的扩展。商店管理只接受该会话下官方商店顶层页面发起的操作。
- 扩展页面不进入 Agent 标签列表；Agent 浏览器工具拒绝直接导航到扩展文档，并在目标页、导航结果和显式目标子 frame 上检查扩展协议。Chrome 扩展与 PI 浏览器产品插件不共享权限或执行模型。
- 文件位于 Electron `userData/Extensions/`，清单为 `userData/chrome-extensions.json`。清除浏览数据不会隐式卸载扩展；卸载需要单独确认。
- `src/preload/extension-compat.ts` 将 Electron 不完整的 `browser.*` 命名空间对齐到兼容层增强后的 `chrome.*`。这不等于额外实现所有 Firefox WebExtension API。

## 实测记录

以下结果来自 macOS 上的官方 Chrome 应用商店和本地测试网页。验证从「三点菜单 → 扩展 → 管理 Chrome 扩展」打开商店。Windows 尚待实测。

| 扩展 | 版本 | 已验证 | 未据此承诺 |
|---|---|---|---|
| uBlock Origin Lite | 2026.1218.1630 | 商店取消/确认安装和卸载；`ublock-filters`、EasyList、EasyPrivacy 等 7 个默认 DNR 规则集启用；重启恢复 | 所有自定义规则、zapper/picker、快捷键和 `userScripts` 路径 |
| Dark Reader | 4.9.135 | 实际页面应用深色样式；三点菜单打开原生弹窗；重启后再次应用；卸载 | 所有站点、PDF、`fontSettings` 与全部设置项 |
| Immersive Translate | 1.36.5 | 商店安装；选项页加载；MV3 后台 worker 运行；重启恢复；卸载 | 完整网页/PDF/视频翻译、登录同步、侧边栏与全部 AI 服务 |

固定 MV3 夹具还覆盖 content script、storage、runtime messaging、`tabs.query/create`、options、action popup、临时窗口隔离、重复/并发安装、启停与两次重启。DNR 由商店实测覆盖：uBOL 的默认静态规则集已在真实安装中注册启用。Electron 的 unpacked 安装路径未可靠触发 `runtime.onInstalled`，该项不在通过条件中。

## 已知边界

- 优先 MV3；本地 MV2 仅按 Electron 与上游实际能力加载，没有兼容性保证。
- 上游兼容层不是完整 Chromium。快捷键分发、原生消息、侧边栏、开发者工具面板、部分用户脚本与密码管理器能力需要逐项验证。
- 真实扩展可能打印未知权限或 CSP 警告。只有核心路径通过时才记录为对应能力可用，警告本身不被隐藏或视为全量兼容。
- 从 Chrome 导入扩展列表已实现（2026-12-13，[ADR 0026](../adr/0026-chrome-import-and-bookmark-folders.md)）：商店扩展按 ID 重新下载安装，本地目录中的扩展复制安装，每个扩展安装前仍显示与手动安装相同的权限确认；Chrome 内置、由组织管理、已停用、Manifest V2 和找不到文件的扩展不导入，导入报告逐条说明原因。扩展的设置与数据不随扩展迁移。
- 尚未实现 Chrome 密码导入、云同步、多 profile，也未完成 Top 20 全量验收。
- 扩展弹窗在 Electron 上可能收不到首选尺寸事件，兼容补丁会在事件未到达时测量内容并显示弹窗。商店验证覆盖 Dark Reader 在 macOS 上从三点菜单打开弹窗的路径。见 [弹窗修复归档](../exec-plan/completed/2026-12-05-extension-popup-invisible.md)。

## 验证

```sh
pnpm verify:extensions
```

该命令离线运行固定夹具，覆盖三次独立 Electron 启动。

```sh
pnpm verify:extensions:store
```

该命令需要访问 Chrome 官方商店及其扩展下载端点，使用一次性 profile，从实际商店页面安装上述三款扩展；验证商店移除的取消与确认、扩展页卸载，结束后清理。商店页面、扩展版本和远程规则变化可能使结果变化；报告写到 `/tmp/pibrowser-chrome-store-compatibility.json`。
