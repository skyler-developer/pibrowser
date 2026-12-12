# pi 与 DeepSeek Harness：扩展机制与实现原理

> 版本：v0.1 · 调研日期：2026-12-01  
> 范围：扩展如何交付、装载、执行和卸载，以及同一插件如何联动 UI 与功能。本文是源码调研，不新增或变更 OAB 的实现合同；当前合同见[技术架构 §12.2](../architecture/开源Agent浏览器-MVP技术架构设计.md#122-产品插件架构)与 [ADR 0009](../adr/0009-external-plugins.md)。

## 1. 结论先读

- **pi 扩展的是 Agent 会话和终端交互。** 一个扩展工厂可以同时注册模型工具、斜杠命令、会话钩子和 TUI 组件，但它不是桌面浏览器 UI 插件框架。OAB 已在 Agent 进程内复用其工具注册和调用钩子。
- **DeepSeek Harness（下文简称 DSH）扩展的是应用组合。** 一个持久化 Bundle 可以用同一包交付 Host 插件和 Client 插件。Timeline 的任务工具、任务状态、右栏、设置页和输入区控件就是一个端到端实例：**同一个包安装启停，两侧分别执行，通过会话投影与 RPC 联动**。
- **同包交付、UI 组合和安全隔离是三个不同的问题。** pi 的进程内 Node 扩展和 DSH 默认的 Host / 页面主执行环境都适合可信插件组合，但不能直接作为持有登录态和 BYOK 凭据的浏览器的第三方隔离边界。OAB 采用统一产品插件入口、宿主拥有 UI 与数据边界的方式，不照搬任一上游运行时。

## 2. pi：由会话消费扩展工厂

### 2.1 入口与贡献类型

| 机制 | 作者写什么 | 宿主如何消费 |
|---|---|---|
| Extension | 默认导出的同步或异步工厂 `(pi: ExtensionAPI) => …`；SDK 也可直接传 `ExtensionFactory` | `pi.registerTool()` 提供模型工具；`pi.registerCommand()` 提供用户斜杠命令；`pi.on()` 接入会话与工具事件。一个工厂可同时贡献多种功能。 |
| TUI 扩展 | `ctx.ui` 对话框、状态、widget、自定义组件；也可注册工具结果、消息或会话条目渲染 | 由 pi 的宿主模式绑定 UI 接口。交互模式可使用终端组件，RPC 可转发其支持的 UI 请求；不向 Electron 壳或网页注入组件。 |
| Skills、Prompt Templates、Themes | `SKILL.md`、Markdown 模板、主题配置 | 由资源加载器发现。Skill 是给模型读的工作指引，Prompt Template 展开为提示词，Theme 由交互界面消费；三者不等价于执行一个扩展工厂。 |
| Provider / Models | `models.json` 配置模型和兼容端点，或用 `pi.registerProvider()` 注册程序化 provider | 接入模型运行时；配置式端点接入不要求编写扩展。 |
| Pi Package | npm、Git 或本地目录；按约定目录或 `package.json` 的 `pi` 字段列出资源 | `pi install` 将包接入个人或项目设置，一个包可同时携带多项资源及依赖；包是交付单位，不是独立进程。 |

### 2.2 从装载到工具执行

1. **收集资源。** `DefaultResourceLoader` 解析个人/项目资源、包和额外路径；默认 CLI 在信任项目后才会装载项目资源。SDK 可传入 `extensionFactories`，让宿主直接提供已经掌握的工厂。内联工厂与磁盘路径是两条装载输入，不是互斥开关。
2. **运行工厂并收集注册。** 文件扩展由 `jiti` 导入默认导出；内联工厂绕过文件导入。两者进入 `initializeExtension()`，创建 `ExtensionAPI` 并等待工厂返回。`pi.on()`、`registerTool()`、`registerCommand()` 写入该扩展的注册表；初始化失败不提交暂存的运行时变更，但这不会回滚扩展直接做出的文件或网络副作用。
3. **绑定会话并选择模型能看到的能力。** `AgentSession` 用 `ExtensionRunner` 连接注册表与会话，把自定义工具包装成 Agent 可执行工具，并合并工具目录。工具注册、模型可见和可被其他工具调用是三件事：`setActiveTools()` 改变活动工具，`exposure` 进一步区分 `direct`、`model-only`、`codemode`、`deferred` 等路径。斜杠命令走用户输入分派，不会因为注册就自动成为模型工具。
4. **执行工具并发出事件。** 模型选择工具 → pi 校验 JSON Schema 参数 → 会话的 `beforeToolCall` 分派 `tool_call`（可拒绝，也可修改参数）→ 工具 `execute()` → `afterToolCall` 分派 `tool_result`（可改写结果）。这是会话的调用管道，不是对 Node 代码的系统调用拦截；上游 1.7.0 文档也明确：`tool_call` 修改后的参数不会再次由该层自动校验。
5. **重建与释放。** `/reload` 重建资源和扩展运行时；扩展可在 `session_shutdown` 中清理自己持有的监听器、定时器和连接。旧会话或 reload 前捕获的上下文不能当作长期可用的宿主句柄。

**信任边界。** 文件扩展可以导入 `node:fs` 等 Node 模块，在宿主 Node 进程中拥有当前用户权限。项目 Trust 决定**是否装载**，工具 schema、活动集合和钩子决定**会话内如何调用**，均不限制扩展代码自身访问文件、网络或进程。`codemode` 对模型所生成脚本的运行机制，与扩展工厂自身的信任模型不是一回事。

证据：pi 1.7.0 发布包的 [Extensions](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/extensions.md)、[SDK](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/sdk.md)、[Packages](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/packages.md)；实现对应 [资源加载器](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/dist/core/resource-loader.js)、[扩展加载器](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/dist/core/extensions/loader.js)、[会话绑定与工具钩子](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/dist/core/agent-session.js)。

## 3. DeepSeek Harness：由 Cordis 组合 Host 与 Client

### 3.1 Cordis 是组合与生命周期容器

模块导出 `inject` 和 `apply(ctx[, config])` 等入口。`ctx` 按稳定名称提供服务，例如 Host 的 `ctx.tools`、`ctx.sessionProjections` 或 Client 的 `ctx.slots`。Cordis 按依赖就绪情况激活插件实例（fiber），而不是要求所有模块按一个硬编码顺序初始化。工具、事件和注册提供者绑定到实例生命周期：`ctx.effect()` 挂载资源并返回清理函数，卸载或重新组合时撤销相应贡献。

Host 的 `ctx.tools.register()` 注册工具定义，并返回撤销函数；工具既可以全局注册，也可以在 Agent 作用域内注册。工具的前置、执行和后置行为由工具管道的事件与服务承载，插件不必为每个功能修改 Agent 主循环。**服务依赖与作用域表达的是可组合性，不是操作系统沙箱。**

证据：[Cordis 入门](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/docs/cordis-primer.zh.md)、[工具注册及作用域](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/core/tools/src/index.ts#L121-L188)、[工具执行管道](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/core/tools/src/pipeline.ts)。

### 3.2 持久化 Bundle：一个安装单位，两侧各自激活

1. **Profile 组合 Host 入口。** `package.json` 的 `dsh.bundle.patch` 指向一个或多个配置 patch。`dsh.profile.bundles` 按顺序选择组合包，之后再应用 profile / 用户等覆盖层。patch 可以插入 Loader 条目、覆盖某条目配置或停用条目，因此 Bundle 不只是一组受限的贡献声明。Loader 导入条目指定的模块并运行 Host 的 `apply()`。
2. **Host 发现 Client 入口。** `ctx.clientModules` 从已装配的 Loader 条目识别声明 `dsh.client.platform: "web"` 的包，解析 `exports["./client"]`。`dsh.client.inject` 声明 Client 包间依赖，用于组合和模块加载；它不是 `apply()` 周围的服务权限白名单，也不同于模块导出的 Cordis `inject`。
3. **Client 装配自己的图。** Host 向 Web 页面注入 `window.__DSH_BOOT__` 启动图，提供带 revision 的 `/plugins` 资源；Client 加载器解析图、取得模块工厂，再创建 Client Loader 条目，等待所需服务后激活 `apply()`。默认传输在 DSH 应用页面的主执行环境装载 Client 代码，不是向外部网站注入脚本，也不是每个包一个 iframe。
4. **启停和状态对账。** Plugin Manager 管理已安装依赖、Bundle 选择与条目覆盖。开启 HMR 的 profile 可重新组合并同步 Client 图；未启用时通常需重启。保存为已启用不等于 Host 成功激活，Host 成功也不等于每个 Client 都完成同步。这两侧不应被描述为一次原子的跨进程安装。

证据：[Profile 组合实现](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/boot/app-boot/src/profile.ts)、[Plugin Manager](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/boot/plugin-manager/README.zh.md)、[Client 模块启动协议](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/docs/subsystems/client-modules.zh.md)、[默认 Main Realm](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/client/modules/src/client/main-realm.ts)。以上描述 Web 模块链路，不把它当作 Desktop 安装协议。

### 3.3 类型化 Slot：拥有者声明位置，功能插件填充

- **编译期合同。** 槽位拥有者用 TypeScript 声明合并扩展 `SlotMap`，定义槽位名、作用域、组件输入和分派方式。比如 `list` 按 ID 与顺序展示多个贡献，`keyed` 按 owner 传入的 key 选择组件；另有 `single`、`chain`、`hoc` 等组合方式。
- **运行时所有权。** 包含该位置的 owner 必须声明 child slot，再由其 `renderSlot()` 发起渲染。贡献者用 `ctx.slots.inject(slot, callback)` 等待 owner，在回调里 `ctx.slots.register(...)`；owner 消失时相应贡献一并撤销，再挂载时可恢复。UI 插件之间不需要相互导入组件。
- **输入与分派。** `ui-slots` 维护注册表，`ui-renderer` 把 observable 绑定成 React hook。组件从 owner props、会话绑定、store 和注册项的 `inject` 获取数据与回调，而不是收到整个 `ctx`。`sidebar.right.pane.tab` 是会话作用域的 `keyed` 正文槽，按 tab 类型注册的 ID 选择组件；`plugins.bundle.config` 是根作用域的 `keyed` 设置槽，按 npm 包名选择组件。右栏还有自己的 tab 类型注册表：**注册一个 tab 类型**与**提供该类型的正文组件**是两步。
- **不是产物专用。** 同一机制也用于输入栏、插件管理页、会话控件及菜单动作等；这里的 Client 组件由 DSH 应用直接执行。组件 props 限制的是接口耦合，不等于代码隔离。

证据：[Slot 所有权、作用域和注入](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/docs/subsystems/slots.zh.md)、[右栏 slot 合同](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/client/ui-sidebar-right/src/client/contract/slots.ts#L52-L78)、[插件设置页按包名分派](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx#L848)。

### 3.4 端到端实例：Timeline 的功能与 UI 如何联动

| 环节 | Timeline 实现 |
|---|---|
| 同包交付 | `@deepseek-ai/dsh-timeline` 导出 Host 根入口及 `./client`；`cordis.patch.yml` 插入 `timeline-experimental` 条目，并通过包自身的 `dsh.client` 元数据接入 Client 装配。 |
| Host 能力 | `src/index.ts` 注册任务会话投影，再安装 `timeline_tree`、`timeline_tasks` 等模型工具，以及命令、提示指引、提醒和报告。会话记录经 `src/projection.ts` 归约为任务状态，仅将 `state.view` 投影给界面。 |
| Client UI | `src/client/index.ts` 注册 `timeline` 右栏 tab 类型、`sidebar.right.pane.tab` 正文、`plugins.bundle.config` 设置、`conversation.input.dock` 输入区控件，另为 `timeline_tasks` 注册工具卡片视图。面板通过 `useProjection('timeline')` 读取会话中的实时视图。 |
| 操作回程 | 面板回调携带当前 `sessionId`。例如修改任务优先级走 Timeline RPC；暂停或继续请求还走正常会话输入。更新回到 Host 的会话状态，Client 再读投影，不直接共享 Host 的可变对象。 |
| 退出 | Client 将订阅、时钟、在途请求与槽位注册挂在生命周期上，卸载时清理；功能代码和 UI 代码虽同包发布，但各自持有并释放自己的资源。 |

证据：[包清单与双入口](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/experimental/timeline/package.json)、[Host 装配](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/experimental/timeline/src/index.ts#L16-L55)、[状态投影](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/experimental/timeline/src/projection.ts#L80-L94)、[Client 注册](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/experimental/timeline/src/client/index.ts)、[Client 动作与 RPC](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/experimental/timeline/src/client/actions.ts#L83-L180)。

### 3.5 另一条路径：会话级动态 Cordis Runner

DSH 这版源码还保留了动态定义与运行机制，**不是 Timeline 等持久化 Bundle 的装载路径，也不能视作所有预设都默认对模型开放的入口**。动态定义隶属会话，稳定 `pluginId` 下有不可变的 `packageId` 版本，每次激活另有运行标识。纯 Host 版本可在 Host 内求值并激活；带 Client 的模型发起运行需要审批或已有授权。批准后按「启动 Host → 获取这次运行的 Client 源码 → 页面挂载 → 回报结果」握手。`stop` 停止运行但保留版本，`undefine` 才移除定义。

持久化 Bundle 的 Host 代码在宿主进程中运行，不受会话工作区沙箱限制；Client 默认在应用主执行环境。动态 Host Runner 则用 `node:vm` 与受限 `ctx` façade，动态 Client Runner 用页面内求值和 guard；上游明确说明动态 Host 的 VM **不是安全边界**。审批、版本校验、声明式依赖和故障清理各有价值，但不能证明插件可作为不可信代码安全运行。

证据：[两类机制的包组说明](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/extensions/README.zh.md)、[动态 Host runner](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/extensions/cordis-host-runner/README.zh.md)、[动态 Client 求值](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/extensions/cordis-client-runner/src/client/evaluator.ts#L158-L185)。

## 4. 对照 OAB：借鉴什么，不照搬什么

| 维度 | pi | DeepSeek Harness | OAB §12.2 / ADR 0009 |
|---|---|---|---|
| 交付与执行 | Pi Package 交付多种资源；扩展工厂在 Agent 宿主执行 | Bundle 可同时交付 Host / Client；两个运行时独立装配 | 一个 `plugin.json` 加一个入口，统一安装和启停；产品插件 API 与 pi API 分离 |
| UI 贡献 | TUI、工具与消息的呈现 | 带所有者和作用域的类型化 Slot，可接入完整产品功能 | 宿主绘制菜单、工具栏和标签分组布局，插件提供声明和数据；独立面板 `ui.views` 尚非预览版合同 |
| 功能贡献 | `registerTool()`、命令、会话与工具钩子 | Host 服务、工具、事件、会话投影，Client 通过投影或 RPC 联动 | Agent 内部仍复用可信 pi 扩展。外部预览版只开放产品命令和对应 UI；第三方 Agent 工具尚未开放 |
| 权限与故障 | 信任安装来源，扩展与 Node 宿主同权限 | profile / Client 组合默认可信；审批和 guard 不等于运行隔离 | 外部脚本在专用 Worker 的 QuickJS/WASM 中处理 JSON；宿主校验与渲染，核心保有标签、导航、凭据及权限门；故障撤回贡献而不关闭标签 |

**实际接入。** [`createBrowserAgentSession()`](../../packages/agent-core/src/index.ts) 用内存设置、应用提示词、宿主管理的凭据和显式工具列表构造 pi 会话；[`worker.ts`](../../packages/agent-core/src/worker.ts) 内联注册浏览器工具，在本机模式加入交付物工具、终点动作钩子与 `codemode`。这说明 OAB 以 pi 承载内部工具，与设置页安装的外部产品插件是两条路径。内联 `extensionFactories` 本身不关闭 pi 的磁盘扩展解析；当前会话工厂没有显式传 `noExtensions: true`，不能仅凭工厂是内联的就推断“上游的磁盘发现路径已全部禁用”。此处只记录静态配置差异，不推断实际装载结果，也不在本调研修改它。

**可以延续的设计。** 用 DSH 的「一个插件拥有一套相互关联的 UI 与行为」作为开发者模型；用具名贡献点、类型化输入和生命周期撤销来维护宿主边界。对浏览器功能，标签分组可以让第三方决定展示投影，真实标签仍由核心管理。这一原则也适用于将来的右侧面板：需要单独定义可读状态、可发动作和失败时的回退，而不是直接开放 React 组件、DOM 或通用 IPC。如果未来开放第三方 Agent 工具，`pi.registerTool()` 只是 OAB 可信适配器的注册落点，不是把产品插件装成 Node 扩展的理由。

## 5. 取证范围

- **pi**：以 OAB `packages/agent-core/package.json` 锁定、实际安装的 `@earendil-works/pi-coding-agent@1.7.0` 发布包为准，静态阅读其 `docs/` 与 `dist/`。本地 pi 源码 checkout 的版本标记是 1.5.2，不拿它充当 1.7.0 实现证据。
- **DSH**：以本地上游提交 [`4b399c39a6`](https://github.com/deepseek-ai/deepseek-harness/commit/4b399c39a6d1479cd84ca591b4d7c88e24d38a96)（Timeline 清单为 `0.2.3-alpha.2`）为准，不将该快照中的动态 Runner 推广到其他版本或默认产品配置。
- **验证方式**：静态对照清单、Loader、工具调用点、槽位声明与 Timeline 注册。没有启动两套上游应用、运行插件或验证沙箱安全性。

## 更新记录

| 日期 | 版本 | 变更内容 |
|---|---|---|
| 2026-12-01 | v0.1 | 记录 pi 扩展装载及工具执行，DSH 持久化 Bundle、Cordis Slot、Timeline 端到端实例和动态 Runner，并对照 OAB 的取舍。 |
