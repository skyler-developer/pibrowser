# ExecPlan：历史记录与 Chrome 扩展管理改为独立标签页

- 状态：待验收（归档 2026-12-23；阶段 A–D 已落码并随 6ad9e49 入库，两轮 CR 通过，`pnpm typecheck` / `lint` / `test` 与 `verify:ui` 相关段、`verify:extensions` 已过，仅剩下列验收）
- 剩余验收：① `verify/store-extensions.cjs` 真实 Chrome 应用商店检查（前置条件：可访问 Chrome Web Store 网络）；② 扩展管理页 ⌘R 刷新路径的 verify 断言或人工确认（当前代码路径与历史页相同，无自动化断言）
- 解除条件：上述验收通过并回写本计划 §8 与相关文档后，状态改为「已完成」
- 创建：2026-12-22
- 对应里程碑：M1 MVP（浏览器基础 UI 对齐 Chrome / Tabbit）

## 1. 目标（Goal）

浏览历史（⌘Y）与 Chrome 扩展管理各自成为一个独立标签页（`pibrowser://history`、`pibrowser://extensions`），
与设置、下载记录、我的项目走同一套内部页机制；删除只为历史覆盖层存在的壳层覆盖通道
（`shell.setPageHidden`）。页面内容保持现状：历史页仍是 H2 口径（时间分组 + 搜索 + 单条删除 + 清空），
扩展管理仍是现有的安装 / 启停 / 选项 / 移除列表。

## 2. 范围（Scope）

- 做：
  - `INTERNAL_PAGES` 新增 `history`、`extensions`；`chrome://history`、`chrome://extensions` 作为地址别名（与 `chrome://downloads` 同）。
  - ⌘Y、菜单栏「显示完整历史记录」、浏览器菜单「历史记录」打开或聚焦已有的历史标签；浏览器菜单「扩展 → 管理 Chrome 扩展」与设置页搜索里的「Chrome 扩展」打开或聚焦已有的扩展标签。
  - `HistoryPage` 改为 `<main hidden={!visible}>` 的标签页形态（同 `DownloadsPage`），去掉关闭按钮、对话框语义与 Esc 关闭；内容不变。
  - 扩展管理列表从设置页「插件」分组迁到 `ExtensionsPage`；设置页「插件」分组只剩内置可选插件与开发者插件，导航分组数量不变。
  - 两个标签页上隐藏 Agent 面板（与设置 / 下载一致）；「在页面中查找」在历史页聚焦其搜索框，在扩展页不提供。
  - 历史标签内点击记录在本标签导航（Chrome / Tabbit 同），⌘-点击在后台新标签打开。
  - 删除 `shell.setPageHidden` 全链（preload / shared / main / `TabManager.setHidden`），它只服务于历史覆盖层。
  - verify 与长期文档同步（见 §6、§11）。
- 不做：
  - 历史页内容升级：时间列、favicon、勾选框批量删除、按分组视图、其他设备、左栏（用户 2026-12-22 选择「只改形态」）。
  - 书签管理器（决策④「做轻」不变）。
  - `HistoryDrawer`（Agent 会话历史弹层 / 侧栏列）不动；它按 Tabbit 浮层对齐，不是浏览器页面。
  - 设置页导航不增删分组。

## 3. 背景（Context）

- 2026-12-22 用户梳理同类功能后确认：设置、下载记录、我的项目、任务组主页已是标签页，历史记录是唯一仍是「覆盖层」的页面型功能；扩展管理在 Chrome（`chrome://extensions`）与 Tabbit（`tabbit://extensions`，本地实测见 `docs/exec-plan/completed/research/2026-11-29-ui-parity/tabbit-ui.md`，未随库分发）都是标签页，而 PRD §5.6 原文要求「提供扩展管理页」。
- 现行实现入口：[源码地图 Shell UI](../../../ARCHITECTURE.md#shell-ui-chrome-aligned-tabbit-shaped-agent-panel)、[对齐矩阵](../../reference/ui-parity-matrix.md) H2 / H6 / S1、[Chrome 扩展说明](../../reference/chrome-extensions.md)。
- 内部页机制：`shared/ipc.ts` 的 `INTERNAL_PAGES` / `internalPageForUrl`，`main/tabs.ts` 的 `openInternalPage`（复用已开标签）、`register`（原生视图保持隐藏）、`reloadTab` → `onReloadInternalPage`（⌘R 转成渲染端重载信号），渲染端按 `tabId` + `visible` 挂载一份。

## 4. 约束（Constraints）

- React 元素不能盖在页面视图上：内部页标签的原生视图必须保持隐藏，壳绘制页面（`register` 已对 `internalPageForUrl` 命中的标签 `setVisible(false)`）。
- 内部页文档没有特权 preload（`verify/shell-ui.cjs` 对设置 / 下载标签断言 `typeof window.piBrowser === "undefined"`）。
- 用户可见文案走 `t(zh, en)`，受 `tools/ui-text-gate.mjs` 门禁。
- 临时窗口不加载主浏览器的扩展：扩展标签在临时窗口显示现有说明，菜单仍不在临时窗口提供「管理 Chrome 扩展」。
- 壳与 Agent 解耦、Agent 面板与内部页互斥的既有布局不变。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | shared + main：`INTERNAL_PAGES`、别名、`browserHistory.openTab` / `onReload`、`chromeExtensions.openTab` IPC；`onReloadInternalPage` 映射补 history / extensions；删 `SHELL_SET_PAGE_HIDDEN` 全链 | `shared/ipc.ts`、`preload/index.ts`、`main/index.ts`、`main/tabs.ts` |
| B | renderer：`HistoryPage` 改标签页形态；`ChromeExtensions.tsx` 导出 `ExtensionsPage` 取代 `ChromeExtensionSettings`；`App.tsx` 删除 `browserHistory` overlay 分支、内部页标签 id 泛化为按页索引、焦点与「查找」映射；`SettingsPage` 移除 Chrome 扩展分组，搜索项改为打开扩展标签 | `renderer/src/*.tsx`、`app.css` |
| C | verify：`shell-ui.cjs` 新增历史标签段（打开 / 复用 / 别名 / Esc / 原地导航与返回 / 删除），`extensions.cjs` 与 `store-extensions.cjs` 改走扩展标签 | `apps/desktop/verify/*.cjs` |
| D | 文档：源码地图、对齐矩阵、PRD §10、DESIGN §7.4、Chrome 扩展说明 | `docs/`、`ARCHITECTURE.md`、`DESIGN.md`、PRD |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `pnpm typecheck`、`pnpm lint`、`pnpm test` | 全绿 |
| B | 同上；`tools/ui-language.test.mjs` 文案门禁 | 全绿 |
| C | `pnpm --filter desktop verify:ui`（或对应脚本）中设置 / 下载 / 历史段；`verify/extensions.cjs` 的 install 与 external 段 | 全绿；历史标签从 ⌘Y、菜单、地址别名打开，重复打开复用同一标签，Esc 不关闭，点击记录原地导航并可返回，单条删除与清空生效 |
| D | 文档链接与事实核对；`git diff --check` | 源码地图不再描述历史覆盖层与 `setPageHidden` |

## 7. 风险（Risks）

- 历史标签是第一个会把自身导航到网页的壳绘内部页：依赖 `applyVisibility` 在提交后恢复原生视图；设置标签已有同路径断言（「navigation in settings uses normal tab history」），历史段补一条。
- `extensions.cjs` / `store-extensions.cjs` 以 `.settings:not([hidden]) .chrome-extension-settings` 定位管理界面，改页后必须同步，否则 verify 误报。
- 设置搜索里的「Chrome 扩展」项原先滚动到设置内分组；迁出后点击应打开标签页，搜索结果数据结构需要支持「离开设置页」的项。

## 8. 进展（Progress）

- 已完成：范围与形态确认（2026-12-22）；阶段 A–D 全部落码；子代理 CR 两轮（第一轮 NEEDS CHANGES → 修复 → 第二轮 PASS WITH NITS，两条 NIT 已处理）；随 6ad9e49 入库（2026-12-22）；归档待验收（2026-12-23）。
- 验证结果：`pnpm typecheck` / `pnpm lint` / `pnpm test`（408）全绿；`verify:ui` 全量 29 段 PASS（CR 修复前）；CR 修复后复跑 history / browser-menu / downloads 三段与 permission-prompt 验证均 PASS；`verify:extensions` 两段 PASS。
- 未覆盖：`verify/store-extensions.cjs`（需访问 Chrome 应用商店）未运行；扩展页 ⌘R 路径无 verify 断言（代码路径与历史页相同）。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-22 | 历史记录改为独立标签页，内容保持 H2 | 用户确认；Chrome / Tabbit 均为标签页 | 只改形态 / 形态 + 内容对齐 Chrome |
| 2026-12-22 | 扩展管理同批拆为独立标签页 | 用户确认；PRD §5.6「提供扩展管理页」，Chrome / Tabbit 均为标签页 | 单独排期 / 保留在设置页 |
| 2026-12-22 | 书签管理器维持不做 | 决策④「做轻」未重开 | 对齐 Chrome `chrome://bookmarks` |
| 2026-12-22 | 历史标签内点击记录在本标签导航 | Chrome / Tabbit 同；设置标签已有「导航后可返回」的既有路径 | 一律在新标签打开 |
| 2026-12-22 | 删除 `shell.setPageHidden` 全链（含 `TabManager.setHidden` 与两个气泡的遮蔽状态） | 唯一调用方是历史覆盖层；留着即死代码 | 保留通道 |

## 10. 意外与发现（Surprises & Discoveries）

- 源码地图称 `shell.setPageHidden` 被「设置标签与历史 / 下载覆盖层」使用，实际只剩历史覆盖层一个调用方；设置与下载早已是标签页。本次删除该通道并修正文档。
- 新历史页最初沿用 `history-search` / `history-clear` 类名，与 Agent 侧栏会话历史抽屉（`agent-panel.css`）的同名类冲突，清空按钮被抽屉的 22px × 按钮样式覆盖；页面级类名改为 `visits-*` 前缀后消除。壳层内部页新增类名应避开 `history-*`。
- 原有「在页面中查找」在任务组主页 / 我的项目页上会把 `findOpen` 置真但不渲染查找条，切回普通页后查找条才出现；本次把壳绘页面上的 ⌘F 统一为「有搜索框则聚焦，否则不响应」，顺带消除该残留。
- `verify/shell-ui.cjs` 的 `openBrowserMenu` 在本机偶发首个浏览器菜单视图加载失败（同样的 `ERR_FAILED` 也出现在未改动的 tooltip 视图上），已加一次重试；单段复跑时用 `PI_BROWSER_VERIFY_TIMEOUT_MS=20000` 放宽步超时。

## 11. 结果与复盘（Outcomes & Retrospective）

- 结果：历史记录与 Chrome 扩展管理均为内部页标签，⌘Y / 菜单 / 地址别名打开或复用同一标签；壳层覆盖层通道已删除；设置页「插件」分组只剩内置与开发者插件；文档（源码地图、架构设计、PRD §10 第 73 项、矩阵 H2 / S1 / D10、DESIGN §7.4、Chrome 扩展说明）同步。
- 复盘：新页面类名先查一遍现有样式表再命名（`history-*` 与侧栏抽屉撞名浪费了一轮）；Electron verify 的首个附加视图加载偶发失败，排查看超时不如先放宽 `PI_BROWSER_VERIFY_TIMEOUT_MS` 再加一次重试。
