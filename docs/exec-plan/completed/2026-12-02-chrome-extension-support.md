# Chrome 主流扩展支持

- 状态：已完成；独立 CR、最终回归和推送均已完成
- 创建：2026-12-02
- 对应里程碑：M1.4 扩展兼容（PRD §5.6、§7；架构设计 §11）

## 1. 目标（Goal）

让 PI 浏览器主窗口能够安装、管理和运行主流 Chrome 扩展，优先支持 Manifest V3；以可实际使用的扩展宿主、扩展按钮、权限确认和管理界面为交付，不以“能加载 manifest”代替功能验收。

## 2. 范围（Scope）

- 做：
  - 接入 `electron-chrome-extensions@4.10.0` 与 `electron-chrome-web-store@0.13.0`。
  - 主会话恢复已安装扩展；Chrome 应用商店安装、本地 unpacked 加载、启用/停用、卸载、选项页与扩展动作弹窗。
  - 将扩展的 `tabs/windows` 操作映射到 PIB 的真实标签和窗口，补充扩展右键菜单。
  - 设置页增加独立的 Chrome 扩展区，区分于 PIB 产品插件。
  - 用本地 MV3 夹具做确定性回归，并用代表性商店扩展做实测与兼容记录。
- 不做：
  - Chrome 数据导入、从 Chrome 自动导入扩展列表、云同步、多 profile。
  - 不承诺完整 Chrome API 或 Top 20 全部兼容；MV2 仅按 Electron/上游实际能力保留，不作为首要验收。
  - 不向 Agent 注册扩展后台、扩展特权 API 或扩展管理工具。
  - 不把 Chrome 扩展与 PIB 产品插件合并为同一权限或执行模型。

## 3. 背景（Context）

- 产品要求：PRD §3.1、§5.6 和 §10 第 6 项。
- 技术决策：架构设计 §2.1、§4 已选择 Electron + 社区扩展兼容层。
- 参考实现：`references/electron-browser-shell/`，用于核对上游 API 和打包要求，不直接修改参考源码。
- 工作区已有设置页、样式和 UI 验证的未提交修改，本任务必须保留并在其上增量实现。

## 4. 约束（Constraints）

- 扩展只进入 `persist:pibrowser-main`；临时窗口不加载、不管理扩展。
- 商店安装展示扩展名称和权限，默认安全选项为取消；运行时额外权限请求同样显式确认。
- 扩展文件与状态只存本机用户数据目录，商店安装从官方下载端点获取扩展，不经过项目服务器；自动更新暂缓，见决策记录。
- `apps/desktop` 仍不得依赖 Playwright；Agent 与浏览器边界不变。
- UI 遵循 `docs/reference/ui-interaction-guidelines.md`，设置页保留已有草稿保存、搜索、焦点和深浅色行为。
- 依赖只使用官方 npm registry；当前用户级 npm 代理指向不可用的本地端口，安装命令通过命令行临时清空代理，不修改用户全局配置。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 扩展宿主、持久清单、安装/恢复/启停/卸载、标签与窗口桥接 | `main/chrome-extensions.ts` 与现有主进程接线 |
| B | 扩展动作条、设置页管理 UI、权限/错误/空态、原生菜单入口 | renderer/preload/IPC 增量修改 |
| C | 本地 MV3 扩展夹具与 Electron 自动化；真实商店代表扩展验证 | `verify/extensions*` 与兼容记录 |
| D | 全量检查、独立 CR、文档回写 | 长期文档与完成后的 ExecPlan |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | MV3 service worker + content script + action popup 夹具 | 安装后存储、tabs 查询/创建、content script 和 popup 可用；重启恢复；停用不运行 |
| B | Electron UI 自动化与截图 | 空态、安装、错误、启停、卸载可键盘操作；深浅色和窄窗口无溢出；焦点正确归还 |
| C | 官方商店扩展实测 | 至少广告拦截、页面样式/翻译两类代表扩展完成核心路径；不兼容项有明确证据 |
| D | `typecheck` / `lint` / `test` / `build` / 相关 `verify:*` | 全过；独立 CR 无阻断问题；未覆盖风险明确记录 |

## 7. 风险（Risks）

- Electron 与上游兼容层并不覆盖全部 Chrome API，密码管理、用户脚本、原生消息等扩展可能只能部分运行。
- 扩展弹窗是原生视图，必须验证层级、焦点和关闭行为，不能仅用 React 页面测试替代。
- 自动更新可能改变扩展版本和兼容结果；回归夹具必须离线、固定，真实扩展结果记录版本与日期。
- 设置页存在用户未提交修改，新增扩展区时避免覆盖或回退其交互。

## 8. 进展（Progress）

### 8.1 已完成

**扩展宿主**

- `apps/desktop/src/main/chrome-extensions.ts`：Chrome 应用商店与 unpacked 安装、注册表原子写入、启动恢复、启用/停用、确认卸载、选项页、action 弹窗桥接、`tabs/windows` 到 PIB 真实标签/窗口的映射、扩展右键菜单、`chrome_url_overrides.newtab`。
- 本地扩展先复制到受管目录 `userData/Extensions/unpacked/<源路径 hash>`，源目录删除后仍可运行；重复安装与并发安装均被拒绝或串行处理。
- 商店扩展保存在 `userData/Extensions/<id>/<version>_0`，重启只恢复清单中明确记录的版本，暂不自动更新。
- 商店安装（`beforeInstall`）与运行时可选权限（`requestPermissions`）均使用原生确认框，默认按钮为取消/拒绝。
- 安装、启停、卸载与启动恢复共用一个串行 mutation 队列；注册表使用原子替换，停用/卸载先写清单，再卸载或清理文件。
- MV3 service worker 在 `loadExtension` 后按 scope 重试启动（20 次 × 50ms），解决 Chromium 注册尚未就绪的问题。

**扩展兼容修复**

- `apps/desktop/src/preload/extension-compat.ts`：Electron 同时暴露了不完整的 `browser.*`，uBlock Origin Lite 因此绕过兼容层并在 `browser.commands.onCommand` 处崩溃。该 preload 在扩展 frame 与 service worker 中把 `browser` 对齐到兼容层增强后的 `chrome`。
- 扩展页面不注册进 Agent 标签列表；`packages/agent-core/src/browser-tools.ts` 拒绝导航到或读取 `chrome-extension:` URL。对应测试在 `tools/browser-tools.test.mjs`。

**UI**

- `apps/desktop/src/renderer/src/ChromeExtensions.tsx`：设置页独立的 Chrome 扩展区（安装、商店入口、权限展开、启停、选项、移除、错误与空态）；工具栏 `<browser-action-list>` 与原生化管理入口。
- 临时窗口不显示扩展入口，主进程 IPC 也拒绝临时窗口的扩展管理请求。
- 深浅色、窄窗口布局、原生弹窗层级已截图检查。

**验证与文档**

- 新增固定 MV3 夹具 `apps/desktop/verify/extension-fixture/` 与三阶段自动化 `apps/desktop/verify/extensions.cjs`。
- 新增真实商店验证 `apps/desktop/verify/store-extensions.cjs`，可用 `pnpm verify:extensions:store` 重跑。
- 新增长期事实文档 [Chrome 扩展兼容现状](../../reference/chrome-extensions.md)，并回写 `docs/README.md`、`ARCHITECTURE.md`、架构设计文档的存储路径与兼容说明。

### 8.2 验证结果（2026-12-02）

| 检查 | 结果 |
|---|---|
| TypeScript 项目构建与桌面类型检查、ESLint、单测、桌面应用构建 | 最终版本通过；16 项单测全过 |
| `pnpm verify:extensions` | 最终版本通过；三次独立 Electron 启动，覆盖安装取消/确认、content script、storage、runtime messaging、`tabs.query/create`、options、原生 action popup、临时窗口隔离、非法参数拒绝、清单写失败保留原状态、重复与并发安装、停用/恢复、确认卸载。DNR 规则集启用由商店验证覆盖 |
| `pnpm verify:extensions:store` | 最终版本通过；三款均用实际商店页面安装，验证重启恢复、商店移除取消/确认与设置页卸载 |
| `pnpm verify:ui` | 最终版本串行运行通过（设置页搜索/焦点/保存、深浅色、窄窗口、壳 UI 全量） |
| `pnpm verify:plugins` | 最终版本串行运行通过 |

真实商店实测（Electron 45.5.0，2026-12-02）：

| 扩展 | 版本 | 已验证 |
|---|---|---|
| uBlock Origin Lite | 2026.1127.1828 | 商店取消与确认安装；后台启动；默认规则集启用（`ublock-filters`、`easylist`、`easyprivacy`、`pgl`、`ublock-badware`、`urlhaus-full`、`chn-0`）；重启恢复；卸载 |
| Dark Reader | 4.9.135 | 实际页面应用深色样式；原生 action 弹窗；重启后再次生效；卸载 |
| Immersive Translate | 1.35.4 | 选项页加载；MV3 后台 worker 运行；重启恢复；卸载 |

### 8.3 独立 CR 与收尾（2026-12-02）

- 独立只读 CR 发现上游更新与清单写入不同步、商店来源与版本路径校验过晚，以及恢复中开窗与壳 IPC 的时序问题；修复后已由只读子代理复核，无剩余已确认阻断项。复审不替代完整 CRX 安全审计。
- 商店安装先暂存下载包，以实际 manifest 确认，再加载并原子写清单；应用了可复现的 `electron-chrome-web-store@0.13.0` pnpm 补丁，限制官方顶层来源、移除外部图标请求、在创建版本目录前校验版本，并避免上游再次安装。商店与设置页共用默认取消的卸载流程。
- 临时窗口不注入 action 组件、不返回主窗口扩展清单；启停拒绝非字符串 ID 和非布尔状态。Agent 检查标准化协议、导航结果与目标子 frame；设置页拒绝旧版本快照。移除了 `MV3 probe` 调试输出。
- **已提交并推送至 `origin/main`**：`8459655` 包含扩展支持、设置页优化、依赖补丁及测试；`73bc9fb` 单独更新 macOS 图标。扩展及设置页、图标均完成独立只读审查。
- Bitwarden、Tampermonkey、React DevTools 及三款已验扩展的高级路径未实测；完整 CRX 签名/压缩包审计、断电恢复及扩展运行后的副作用回滚不在本轮验收范围。

### 8.4 已知兼容边界

- 上游兼容层不是完整 Chromium：快捷键分发（`chrome.commands.onCommand` 的触发）、`sidePanel`、`fontSettings`、原生消息、开发者工具面板、部分用户脚本与密码管理器能力未保证。
- Electron unpacked 安装路径未可靠触发 `runtime.onInstalled`，夹具保留监听但未作为通过条件；商店安装路径不依赖该事件。
- MV2 仅按 Electron/上游实际能力加载，没有兼容性保证。
- 真实扩展加载时可能打印未知权限或 CSP 警告（如 `contextMenus`、`fontSettings`、`navigate-to`），不代表对应能力可用；兼容结论以实测路径为准。
- Chrome 数据/档案导入、自动导入扩展列表、云同步、多 profile 均未实现，本轮明确不做。

### 8.5 交接注意事项

- 使用 Node 24：`source ~/.nvm/nvm.sh && nvm use 24`。
- 用户级 npm 代理指向不可用的 `127.0.0.1:7897`；需要联网 pnpm 时单次覆盖 `--config.proxy= --config.https-proxy=`，不要改全局配置。
- Electron 真实验证会抢占焦点，`verify:ui`、`verify:plugins`、`verify:extensions` 必须串行运行；并行会出现与改动无关的焦点/超时假失败。
- `verify:extensions:store` 依赖真实商店页面与网络，扩展版本或页面结构变化可能导致选择器失效；失败时先看 `/tmp/pibrowser-chrome-store-compatibility.json` 与 Electron 日志。
- 主进程代码改动后需要先 `pnpm build`；仅改验证脚本或夹具可直接运行对应 `verify:*`。若环境仅有 `corepack pnpm`，可先运行根目录 `./node_modules/.bin/tsc -b`，再用 `corepack pnpm --filter @pibrowser/desktop` 调用相应脚本；运行 Electron 验证前清除进程继承的 `ELECTRON_RUN_AS_NODE`。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-02 | 本轮先交付通用扩展宿主和代表扩展验证，不把“Top 20”当作未经验证的完成声明 | PRD 以白名单实际可用为验收，而非加载数量 | 一次性声明 Top 20 全部支持 |
| 2026-12-02 | 临时窗口不加载扩展 | 避免持久扩展访问临时会话，符合隔离预期 | 所有窗口共享主扩展实例 |
| 2026-12-02 | 扩展管理放在设置页独立分组，与 PIB 产品插件分开 | 两类扩展的能力、权限和运行时不同 | 复用产品插件清单和沙箱 |
| 2026-12-02 | 扩展页面不进入 Agent 标签列表，Agent 工具拒绝 `chrome-extension:` URL | 扩展页面可调用特权 API，Agent 不应成为扩展权限的旁路 | 允许 Agent 读取扩展页面 |
| 2026-12-02 | 在扩展 frame 与 worker 中把 `browser` 对齐到增强后的 `chrome` | uBOL 优先使用 `browser.*`，Electron 原生对象绕过兼容层导致后台崩溃 | 只注入 `chrome.*`，或实现独立 `browser` 适配层 |
| 2026-12-02 | 本地扩展复制到受管目录，安装/启停/卸载串行化 | 避免源目录被移动后失效，避免并发操作旧快照覆盖新状态 | 直接引用源路径、无锁并发写入 |
| 2026-12-02 | 真实商店只声明已验证路径，不声明 Top 20 全量兼容 | 安装成功不等于核心功能可用，需以实测证据为准 | 以管理列表出现即视为兼容 |
| 2026-12-02 | 暂停上游自动更新，仅恢复本机清单中的已确认版本 | 上游更新不参与宿主事务，可能先删除旧版本或覆盖用户停用状态 | 在具备版本切换、权限复核和回滚设计后实现宿主管理的更新 |

## 10. 意外与发现（Surprises & Discoveries）

- 用户级 npm 配置了失效的 `127.0.0.1:7897` 代理，导致默认 pnpm 请求失败；未改全局配置，使用单次命令行覆盖后从官方源安装成功。
- 本地夹具只注册 `chrome.commands.onCommand` 可以通过，因此最初误判命令 API 已兼容；下载 uBOL 源码后确认它优先读取 `browser.commands`，而 Electron 提供了不完整的原生 `browser` 对象。修复命名空间后后台启动错误消失。
- uBOL 的静态 DNR 规则在后台初始化完成后才出现在 `getEnabledRulesets()`；验证需要等待 worker 就绪，不能在安装后立即断言。
- Electron 未加载扩展时 `extensions.getExtension()` 可能返回 `null` 而非 `undefined`，测试断言需按实际返回值处理。
- 商店页面的“安装 PI 浏览器”横幅会匹配宽泛的“安装”选择器，自动化必须精确匹配“添加至 PI 浏览器”，并使用真实鼠标事件满足用户手势要求。
- 多个 Electron 验证并行运行时窗口会互相抢焦点，导致与代码无关的 UI 超时；必须串行执行。

## 11. 结果与复盘（Outcomes & Retrospective）

功能层面已交付：主窗口可安装、管理并运行 Manifest V3 Chrome 扩展，代表性广告拦截、阅读样式与翻译扩展的核心路径均通过真实商店验证；扩展与 PIB 产品插件、临时窗口和 Agent 工具保持隔离。自动化覆盖了安装确认、持久化、启停、重启恢复、并发安装和卸载，真实扩展版本与验证范围已写入长期兼容文档。

独立 CR 的已确认阻断项均已修复并复审，相关改动已提交并推送；未纳入本轮的扩展兼容性不扩大声明。稳定行为已回写 `ARCHITECTURE.md` 和 [Chrome 扩展兼容现状](../../reference/chrome-extensions.md)。
