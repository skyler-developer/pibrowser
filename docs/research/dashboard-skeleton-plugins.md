# Dashboard Engine：Skeleton、Editor 与 Render 的 UI 扩展机制

- 版本：v0.2（2026-12-01）
- 范围：`mtbi-static` 的 `dashboard` 应用及其 Dashboard Engine；以本地工作树源码为准，基线 HEAD 为 `8a79ac7eb2a`。本次为静态源码调研，未运行 Dashboard。
- 用途：评估 OAB 如何开放固定区域贡献、对象级动作和独立面板，以及哪些场景需要显式的视图替换权。本文为公开仓库内的调研记录，不代表 OAB / PI 浏览器已确认的设计或已落地能力。

## 1. 结论

Dashboard 的做法是**宿主定义扩展点，插件提供内容或组件**。`skeleton`、`editor`、`render` 都是 `Engine` 实例上的能力，不是 `Plugin` 接口上的静态字段。三者的区别不在于能否渲染插件组件，而在于**如何选中、何时展示、谁控制外层布局**。

| 机制 | 插件贡献 | 宿主控制 |
| --- | --- | --- |
| `Skeleton` | 按区域注册顶部入口、更多菜单、浮层等内容 | 区域位置、排序与挂载方式 |
| `Editor` / `Render` 工具栏 | 按组件类型或节点 ID 配置动作、菜单或自定义组件 | 当前目标节点、展示时机与挂载位置 |
| `Render` 面板 | 注册完整面板组件，按 ID 请求打开或关闭并传参 | 当前面板、容器、宽度以及主内容区如何响应 |

这三条链路都不等同于任意替换宿主布局。标签分组要做到「成员不占主标签栏位置」，OAB 还需要显式的**标签列表替换点**。Dashboard 插件直接拿到 `Engine` 并运行在宿主 Vue 环境里；该信任模型也不适用于 OAB 第三方插件。

## 2. Skeleton：固定区域贡献

| 环节 | 实现 |
| --- | --- |
| 实例化 | `Engine` 创建 `PluginManager` 和 `Skeleton`。`Skeleton` 为 `topArea`、`topMoreArea`、`rightArea`、`bottomArea`、`floatingLayer` 等维护 `shallowReactive` 列表。 |
| 注册与激活 | 应用按场景选择插件并调用 `engine.plugin.register(plugin)`；启动时 `Engine.start()` 调用 `activeAll()`，逐个发起 `plugin.active(ctx)` 并等待全部完成。按需加载的插件可以走 `registerAndActive()`，不用重启引擎。 |
| 登记贡献 | 插件调用 `ctx.skeleton.add(item)`。`item` 可包含 `name`、`area`、`type`（`Widget` / `Modal`）、`align`、`index`、`content`、`props`、`events` 等；`content` 可以是插件实际提供的 Vue 组件对象。`add()` 按 `area` 放入相应列表。 |
| 宿主消费 | `HeaderBar.vue` 根据 `align` 和 `index` 组织 `topArea` 贡献，用 Vue 的 `<component :is="...">` 动态挂载，绑定插件提供的属性和事件。更多菜单由宿主绘制：点击时可调用插件回调，也可用宿主弹窗包裹插件组件；`FloatingLayer.vue` 则消费 `floatingLayer` 列表。 |
| 动态变更和销毁 | `remove(name, area?)` 移除同名条目，`clear(area)` 清空指定贡献列表。`PluginManager.unregister()` 调用可选的 `destroy(ctx)` 再移除插件注册项，不会按插件 ID 自动清除其 `Skeleton` 条目。 |

### 实际用例

- **基础控件也是贡献。** `pageTitlePlugin` 将 `PageTitleInput.vue` 注册到顶部左侧。替换标题组件可通过改变注册内容实现，不需要修改标题栏模板；标题栏外框、区域和过滤规则仍由宿主控制。
- **区域内容可以随上下文变化。** `tabViewSettingPlugin` 监听画布节点点击，判断是否支持外观配置，再向 `rightArea` 加入或移除 `TabViewSetting`。条件属于插件，面板容器属于宿主。
- **一个插件可以跨区域贡献多个组件。** `dashboardAICopilotPlugin` 分别注册顶部入口和浮动入口，两者复用同一个打开事件。实际右侧抽屉由另一套 `ctx.render.createOuterRightAside()` 接口创建，不是 `Skeleton` 自己接管侧栏布局。Dashboard 查看页会按需加载并激活该插件。

### 源码索引

以下路径相对参考仓库 `mtbi-static` 根目录，仅供本地复核。

| 文件 | 看什么 |
| --- | --- |
| `src/bizCore/dashboard/engine/types/plugin.ts`、`core.ts`、`pluginManager/index.ts` | `active(ctx)`、`destroy(ctx)`、引擎初始化、插件激活和注销。后两个路径同属 `engine/`。 |
| `src/bizCore/dashboard/engine/skeleton/index.ts` | `AddSkeletonItem`、响应式区域列表与 `add/remove/clear`。 |
| `src/bizCore/dashboard/engine/skeleton/HeaderBar.vue`、`FloatingLayer.vue` | 区域如何选取并挂载插件组件，如何连接属性和事件。 |
| `src/apps/dashboard/materials/plugins/pageTitlePlugin/index.ts`、`tabViewSettingPlugin/index.ts`、`dashboardAICopilotPlugin/index.ts` | 静态贡献、上下文驱动的动态增删、多区域贡献。 |
| `src/apps/dashboard/views/online/Index.vue` | 查看页选择插件、按需激活以及在卸载时销毁引擎。 |

## 3. Editor 与 Render：对象级工具栏和独立面板

### 3.1 工具栏：宿主根据当前节点解析贡献

1. **模式决定谁监听交互。** `Engine` 同时实例化并初始化 `Editor` 和 `Render`；`Editor.init()` 只在 `edit` 模式注册画布交互监听，`Render.init()` 则只在 `view` 模式注册。这个限制针对工具栏交互初始化，不等于编辑页不能使用 `ctx.render` 的面板能力。
2. **节点准备好以后再贡献。** 以有实体的图表为例，图表先设置默认工具栏，再触发组件钩子 `afterSetToolbar`。下载插件监听该钩子，用 `ctx.editor.addToolbarOfNode()` 添加带回调的按钮；全屏插件用 `ctx.render.addToolbarOfNode()` 注册 `FullscreenBtn.vue`。工具栏既能消费按钮描述，也能嵌入业务组件。
3. **按类型和节点两层解析。** 两个管理器都支持按组件类型或节点 ID 写配置。`addToolbar*()` 在同一层合并，新项优先，`customBars` 按 `icon`、`customMoreItems` 按 `name` 去重；读取时用节点级配置浅覆盖类型级配置，同名数组不会跨层自动合并。`Editor` 会组装复制、删除等宿主动作；`Render` 还会读取节点保存的隐藏项配置，按 `key` 过滤工具栏项。
4. **挂载跟随当前节点。** 宿主监听节点 hover、click、leave 等事件，读取生效配置。共用的 `createToolbarHandler()` 按需创建并复用 Vue 应用，将工具栏根元素移动到目标节点容器；`Toolbar.vue` / `ViewToolbar.vue` 复用 `BaseToolbar.vue`，后者在有 `item.component` 时用 `<component :is="...">` 挂载，否则渲染宿主按钮或菜单。插件改变的是**对象有哪些操作**，而不是**对象本身是否出现在主视图**。

### 3.2 面板：注册与展示分离

- **注册。** `createRightAside()` 和 `createOuterRightAside()` 分别登记看板内侧栏与外部侧栏，保存组件、响应式 `props`、宽度和 `keepAlive`，返回面板 ID。`createMultiModePanelRightAside()` 是另一个入口，额外存储最大宽度比例及拖拽配置。
- **打开、关闭和呈现。** `open*()` 根据 ID 读取配置、合并本次 `props`、设置当前面板 ID 和可见状态。容器读取管理器状态，用 `<component :is="...">` 挂载面板内容。`close*()` 关闭显示；管理器会移除未设置 `keepAlive` 的登记，设置保活的登记可供后续再次打开。登记是否保留不等同于通用的组件卸载或插件资源清理协议。
- **入口和容器独立。** `dashboardAICopilotPlugin` 用 `Skeleton` 提供顶部及浮动入口，两者打开同一个 `Render` 面板。外部侧栏的拖拽宽度由宿主更新，`DashboardRender.vue` 据此调整看板宽度。在 Agent 编辑模式，同一个 `RightOuterSidebar` 被 `DashboardEditor.vue` 放进主布局网格：**改变位置的是宿主模板，不是插件重排了宿主布局**。

### 3.3 源码索引

以下路径相对参考仓库根目录；表中的 `engine/` 指 `src/bizCore/dashboard/engine/`。

| 文件 | 看什么 |
| --- | --- |
| `engine/core.ts`、`engine/editor/index.ts`、`engine/render/index.ts` | 管理器初始化、模式边界、工具栏合并与过滤、面板注册和显示状态。 |
| `engine/canvas/toolbarHandler.ts`、`engine/canvas/BaseToolbar.vue` | 工具栏实例复用、跟随节点挂载、按钮与自定义组件分支。 |
| `src/bizCore/dashboard/components/chart/container/process/setupEntity.ts`、`src/bizCore/dashboard/plugins/chartDownloadPlugin/index.ts`、`src/bizCore/dashboard/plugins/chartFullscreenPlugin/index.ts` | 图表设默认工具栏后触发钩子，两种插件分别贡献按钮描述和实际组件。 |
| `engine/render/RightSidebar.vue`、`engine/skeleton/RightOuterSidebar.vue`、`engine/skeleton/RightOuterSidebarContent.vue`、`engine/skeleton/multiModeSidebar/index.vue` | 面板状态消费、动态组件挂载、宽度和多模式容器。 |
| `engine/render/DashboardRender.vue`、`engine/editor/DashboardEditor.vue`、`src/apps/dashboard/materials/plugins/dashboardAICopilotPlugin/index.ts` | 同一个外部面板如何由不同入口打开，并由宿主针对场景安排位置。 |

## 4. 对 OAB 的参考

OAB 当前的标签分组 Demo 返回分组数据，`TabStrip` / `TabRail` 共用宿主的 `projectTabs()`；组头、成员排列、折叠和拖放命中均由宿主实现。建议借鉴 Dashboard **按交互语义拆分扩展点**的做法，而不是原样暴露 `Editor`、`Render` 或一个能修改任意 DOM 的接口。

| 扩展点 | 对 OAB 的建议（待设计） |
| --- | --- |
| 固定区域与对象级动作 | 两者都是**追加型**，可容纳多个插件贡献，但作用域不同。工具栏入口属于固定区域；标签右键菜单、快捷动作则按目标标签及其上下文解析。简单动作继续使用现有的宿主渲染合同，不必启动插件 UI。贡献用插件 ID 和稳定的贡献 ID 标识，不照搬 `icon` / `name` 去重。 |
| 独立面板与浮层 | 分开注册与打开，同一面板可从工具栏、菜单或快捷键打开。插件提供内容；宿主管理面板归属、尺寸、焦点、锚点、关闭和资源清理。OAB 网页由 Electron 原生 `WebContentsView` 承载，涉及覆盖网页的浮层必须由宿主处理原生层叠，不能照搬 Dashboard 的 DOM/CSS 定位。 |
| 标签列表替换 | 横向和纵向标签栏共用一个**替换型**扩展点，每个视图只挂载用户选定的一个提供者。插件决定列表内容和交互；地址栏、窗口控件、权限提示、新建标签入口和恢复默认入口由宿主保留。停用、加载失败或运行环境退出时，宿主自动清理插件贡献并恢复默认列表，不依赖插件响应。 |

若开放自定义 UI，应在独立的沙箱渲染环境执行，而不是直接挂载到宿主 React 树。插件不获得宿主 preload、完整 `window.oab` 或网页 DOM。通过显式权限提供当前窗口的标签展示快照及更新订阅，例如 ID、标题、图标、激活与固定状态；URL 另行授权，不默认提供网页内容。插件自己维护分组和视图状态，通过受校验的接口请求激活标签等动作；真实标签及其生命周期仍由宿主管理。

### 用标签分组验证扩展边界

- 用户选择插件后，**主栏只显示组入口和未归组标签**；组内成员即使激活也不单独占主栏位置。插件可以高亮对应组入口，在自写浮层或面板里显示成员。仅在默认列表旁追加一个组件，不能实现这一点。
- 用「替换标签列表 + 打开插件面板」验证两个扩展点能组合使用。再把组入口打开的成员面板改为侧栏中的树形展开，只改插件，不在宿主新增分组专用分支。
- 停用或故障后恢复完整默认列表，原有标签、当前网页和激活状态不丢失；该恢复路径不依赖插件响应。

本文只记录参考实现和设计建议，不修改现有 OAB 插件合同。隔离执行的自定义 UI 超出当前「插件返回数据，宿主绘制」的边界；若采纳，需另行形成架构决策。当前边界见 [ADR 0009：外部插件](../adr/0009-external-plugins.md)。

## 更新记录

| 日期 | 版本 | 变更内容 |
| --- | --- | --- |
| 2026-12-01 | v0.1 | 记录 Dashboard 区域注册、组件挂载及生命周期，区分区域组合与替换，并整理 OAB 可迁移的思路及验证标准。 |
| 2026-12-01 | v0.2 | 纳入 `Editor` / `Render` 的对象级工具栏和面板机制，明确宿主布局边界，以及 OAB 如何组合列表替换和独立面板。 |
| 2026-12-20 | v0.2（纠错） | 删除「不随开源仓库分发」声明：本文已在库内公开分发 |
