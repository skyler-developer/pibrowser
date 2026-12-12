# Tabbit Browser Agent 侧边面板调研

调研对象：本机安装的 Tabbit Browser **1.23.15.0 (arm64)**，`com.tab-browser.Tabbit`，macOS。
调研日期：本次会话。方式：窗口截图 + Quartz 事件注入实操 + 应用包静态分析 + 用户目录静态分析 + 直接向侧边栏 AI 提问（已获授权）。

置信度标注：**实测** = 我操作/截图/读文件直接确认；**官方自述** = Tabbit 侧边栏 AI 自己说的（厂商口径，可能有营销成分，且它读过网页可能被污染）；**推断** = 由证据反推，未直接验证。

截图目录：`/tmp/tabbit-panel-research/`（下文用文件名引用）

---

## 1. 功能全集

### 1.1 入口与开关

| 项 | 内容 | 证据 | 置信度 |
|---|---|---|---|
| 主入口 | 窗口工具栏最右侧 `» Chat` 药丸按钮（漏斗形），点一次收起/展开面板 | `09-topbar.png`、`41-topright.png` | 实测 |
| 面板自身 header | 一排四个图标：`⊞` 新对话、`↺` 历史、`🔍` 搜索、`▣` 展开（更大宽度/全宽视图） | `86-panel-full.png`、`89-cur2-zoom.png` | 实测（图标）+ 推断（语义） |
| 模块抽屉 | 面板左上角圆形 `>≡` 按钮，打开二级抽屉，含 **对话 / 通知 / 文件 / AI 资产 / 用量 / 妙招 / 分享** 七个模块入口 | `17-circle-btn.png`、`50-drawer-grid.png` | 实测 |
| 停靠位置 | 面板可从左侧被拖动到窗口右侧（我一次拖拽后它整体跑到右边），两侧都能停靠 | `33-dragged.png` → `65-panel-now.png` | 实测（现象） |
| 宽度 | 面板右缘可拖拽改宽（拖拽后宽度变化生效） | `33` → `38-wider.png` | 实测 |
| 键盘 | 未发现独立全局热键证据（⌥Space 未验证）；`/` 在空输入框唤起妙招列表；回车在有搜索建议时走网页搜索 | `100-q3-typed.png`、`61-typed.png`、`63-sent-4s.png` | 实测（`/` 为官方自述，见 §2） |

### 1.2 会话作用域与历史

- 历史抽屉顶部是 **云端 / 本机** 分段控件 —— 两套完全独立的会话空间（`22-grid.png`、`47-history3.png`）。
- 云端：`搜索历史记录…` + 会话列表（按日期分组，条目 = 标题 + 时间）。
- 本机：`搜索项目或会话…` + **项目（Projects）** 分组（`+ 添加本地项目` = 选一个本地目录）+ **最近** 分组，条目带绿点状态（`24-local-zoom.png`）。
- 窗口标题随当前会话变化（标题即会话名），说明会话与标签页/窗口有绑定关系（实测）。

### 1.3 消息类型（面板内实际出现的形态）

1. **用户气泡**：右对齐深色圆角块；可挂 **引用 chip**（带 🔗，「…的侧边栏面板是用什么技术实…」）与 **图片附件 chip**（`SelectedImage_20…` + 「展开」）（`99-input-zoom.png`、`97-ans-part2.png`）。
2. **助手 Markdown**：标题、有序/无序列表、行内代码（橙色高亮）、代码块；官方自述还支持直接渲染 HTML/SVG 交互组件并可一键发布为公开网页。
3. **思考过程**：可折叠行 `思考过程 ⌄`（执行中出现多次）；进行中时显示 `思考中` + 渐隐 shimmer 文本（`104-thinking2.png`、`131-steps-zoom.png`）。
4. **工具步骤**：以 **执行步骤** 折叠容器聚合，内部是 `思考过程 ⌄` + 工具名 chip（如 `tab_help_rag`，等宽字体 + 小图标）（`127-toolstep.png`、`131-steps-zoom.png`）。
5. **附件/产物**：任务产物落盘到 `LocalAgent/Runtime/artifacts/task-*/result-*.json`（实测目录结构）。
6. **消息尾部动作条**：`☆` 收藏 / `↻` 重新生成 / `↑` 分享 / `⋯` 更多，加一行模型署名 `由 Gemini-4-Argon AI 生成`（`121-footer.png`）。

### 1.4 工具步骤的展示形态

- **折叠摘要**：任务结束后整块收敛成一行 `执行步骤 ⌃`（`135-steps-done-zoom.png`）；早期会话里也出现单行摘要式 `已完成手册查阅 ⌄`（`127-toolstep.png`）。
- **展开后**：逐条 `思考过程` + 工具名 chip；点开行内区域会浮出消息级图标（`💡` 复制/`⧉`/`✎` 编辑）（`137-expanded-zoom.png`）。
- **状态图标 / 耗时**：截图分辨率下未捕捉到显式 `耗时 xx s` 文本，但 Tabbit AI 自述明确描述了「start 事件启动本地计时器、finish 事件用生命周期时间戳定格最终耗时」（§2）。→ 状态与耗时机制 **官方自述为准，UI 文本未截到（推断）**。

### 1.5 进行中的状态呈现

- 发送键在请求中变成 **停止方块**（`74-enter.png`）。
- 回答前显示 `思考中`（`104-thinking2.png`）。
- 任务型执行时底部出现 `任务执行中，继续提问任务` 提示（`130-task3.png`）。
- 输入框在流式期间仍可输入 → 支持「边跑边补充信息」（官方自述确认）。

### 1.6 输入器（Composer）

一行输入 + 底部控制条：

- 占位文案会随上下文变化：`询问任务…` / `访问网址` / `输入 / 唤起妙招` / `页面划词，或截图提问` / `输入关键词搜索`（`56`、`60`、`141`、`143`）。
- 左：`@`（引用当前页/选区）、`对话 ▾`（模式选择器）、`💡 妙招`；右：`⋯` 更多、上下文 chip、`✂` 划词/截图、`↑` 发送。
- **双路由**：输入时会弹出「搜索建议（Microsoft Bing）」+ `Chat` 按钮；回车直接走网页搜索并在新标签页打开（`61-typed.png` → `63-sent-4s.png`）。这是把「问 AI」和「搜网页」放在同一个输入框里分流。
- 模型选择器（如 `Gemini-4-Argon`）在输入框右下（`99-input-zoom.png`）。

### 1.7 模式（`对话 ▾` 下拉，实测）

| 模式 | 官方描述 | 证据 |
|---|---|---|
| 对话（默认，✓） | 问答搜索，快速浏览或跳转网页 | `125-mode-zoom2.png` |
| 本地任务 | 本机执行，处理文件、代码并操作浏览器 | 同上 |
| 云端任务 | 云端执行，查资料、写文档、操作浏览器 | 同上 |
| 深度研究 | 多源检索（下拉下方还有金融/PPT/Excel/Word 等模板项） | `123-mode-menu.png` |

### 1.8 妙招（Skill）体系

- 工具栏右侧 💡 灯泡按钮打开 **妙招面板**：`总结 / 润色 / 解释 / 脚本盲盒 / AI 省钱助手 / AI 卡片生成 / Tabbit 省钱助手 / 美团生活助手 / 生成图片 / 金融市场分析 / 深度研究`，底部 `妙招广场 »`（`43-miaozhao.png`）。
- 妙招分三类（AI 自述）：预设提示词、任务妙招（一键执行）、**脚本妙招（可指定在特定网址生效）**；有独立「妙招管理页」可查看/编辑。
- 空输入框输入 `/` 唤起妙招列表；右上角灯泡面板也能选并运行（`112-scroll2-zoom.png` 前后文）。

### 1.9 空态

新会话空态：Tabbit logo + 输入器 + 卡片轮播（`邀好友领会员`、`体验本地任务`、`金融市场分析 Skill` 等，左右箭头翻页）+ 底部 4 个 chip（文件、妙招、`@`、`+`）（`56-empty.png`、`57-empty-zoom.png`、`59-lower.png`、`143-typed-url.png`）。→ 空态是 **促销卡 + 技能卡**，不是固定问题建议。

### 1.10 新标签页

新标签页本身就是「搜索 + AI」混合体：`输入关键词搜索` 主输入 + `对话 / 妙招` 切换 + 模型选择 + 技能推荐卡（`143-typed-url.png`）。

---

## 2. 它自己怎么说（厂商自述，需打折看）

我向侧边栏发出的问题与它回答的要点（原文摘录，来自 `106`–`121`、`133` 等截图）：

1. **技术栈**：「Tabbit 并非使用 Electron 框架封装的桌面应用，而是直接基于 Chromium 内核进行深度定制开发的原生浏览器。因此它具备完整的原生浏览器外壳能力（如原生标签栏、地址栏、`tabbit://` 内部协议页，以及对 Chrome Web Store 和 Edge 扩展商店的原生兼容）。」→ 与我的包体静态分析一致（§3），可信度高。
2. **工具步骤的耗时与状态怎么来**：「右侧边栏前端的 **ToolMessage（工具消息折叠组件）** 监听这些流式事件，实时切换『进行中』与『已完成』的 UI 状态，并支持流式折叠与展开。……当前端收到工具调用的开始事件（Start Event）时，会在本地启动动态计时器以提供实时的视觉反馈；当收到结束事件（Finish Event）后，则根据事件生命周期的起止时间戳（或服务端返回的实际执行耗时）定格最终耗时，并折叠归档该工具步骤卡片。」→ **最有价值的一条**：状态机由 SSE 事件驱动，耗时是「本地计时 + 结束事件定格」的混合方案。
3. **打断与恢复**：「任务执行过程中可以随时手动停止，或直接发送新消息补充信息、纠正错误路径。……由于任务是在真实网页上逐步执行的，打断后已完成的操作步骤、提取到的中间信息以及打开的页面状态会直接保留在当前**专属标签组**中，不会自动回滚网页操作。」
4. **上下文管理**：「发散『超长内容理解』机制，对早期上下文进行智能摘要压缩、相关性检索与重点阅读……（2）分步滚动总结（任务模式）：在执行多步骤长任务时，AI 采用『边执行边思考』的方式，对每一步观察到的页面信息实时进行多轮思考与阶段性归纳总结，只将提炼后的高价值结论带入后续步骤」。
5. **架构分层**：「右侧边栏前端界面负责会话渲染与输入交互（如输入框自动关联当前激活标签页的标题），并通过浏览器底层通信桥接读取左侧主视图的页面内容，或者在任务模式（Agent）下向左侧网页视图下发拟人化操作指令，两者在渲染上互不阻塞。」
6. **扩展性**：「支持在任务模式中手动接入自定义的 MCP 服务，并支持在对话内直接渲染 HTML/SVG 交互组件、一键发布为可分享的公开网页。」

（注：第 2/3 条所在会话我误触了「截图提问」，消息里带了 `SelectedImage_20…` 附件，AI 是「结合截图」作答的；但内容与包体证据互相印证，仍按官方自述采信并单独标注。）

---

## 3. 实现原理推断

### 3.1 壳：Chromium 定制，不是 Electron（实测，高置信）

- `Contents/Frameworks/Tabbit Browser Framework.framework/Helpers/` 下是标准 Chromium 帮助进程集合：`Tabbit Browser Helper (GPU/Renderer/Alerts)`、`TabbitBrowserUpdater`、`chrome_crashpad_handler`、`app_mode_loader`、`web_app_shortcut_copier`；`Libraries/` 有 `libvk_swiftshader.dylib`、`libvulkan.dylib`、`WidevineCdm`、`MEIPreload`、`PrivacySandboxAttestationsPreloaded`。
- **没有** Electron 特征：全包 `find -name '*.asar'` 为空；框架二进制里 `grep -E '^Electron Framework$|^electron$'` 命中 0（唯一出现过 `Electron` 的位置是证书机构名 "Agence Nationale de Certification Electronique"）。
- 另有自家 UI 层：`Libraries/libaperitif.dylib` 与 `Helper (Aperitif / Aperitif GPU / Aperitif Renderer)` —— 一个独立命名的 UI/渲染子系统（**推断**：原生 UI 层，名字是内部代号）。
- `Info.plist` 里 `KSUpdateURL=https://tools.google.com/service/update2`，UTI 里有 `org.chromium.extension` / `org.chromium.shortcut`，包体里出现 `third_party/blink/...` 路径 → 明确是 Chromium 分支。
- 二进制里有 `.codex-plugin`、`chrome_crashpad_handler`、Swift 符号痕迹 → 主体 Swift 原生 + Chromium 内容层。

### 3.2 侧边栏面板是「网页 UI」，与网页视图分层（实测，中高置信）

- 面板内文本鼠标指针是 I-beam（文本可选），消息渲染是 HTML/Markdown → 面板内容走 Web 渲染，不是原生控件（`84-cur-zoom.png`）。
- AI 自述与之一致：面板前端独立渲染、通过桥接读取主视图页面内容，两侧渲染互不阻塞。
- 面板拖动后出现横向内容裁切（`139-expanded-zoom2.png` 里 `思考过程` 被切成 `考过程`），说明面板容器有最小宽度、宿主容器裁剪而非重排 —— 反证它是被嵌进容器的独立 Web 视图。

### 3.3 本地任务 = 内嵌 OpenAI Codex app-server（实测，高置信 —— 本次最大发现）

`Contents/XPCServices/TabbitLocalAgent.xpc/Contents/Info.plist`：

```
CFBundleIdentifier = com.tab-browser.Tabbit.local-agent-launcher
TabbitRuntimePath = .../Resources/CodexLocalAgent/bin/codex-app-server
```

`Resources/CodexLocalAgent/` 内容：

| 文件 | 说明 |
|---|---|
| `bin/codex-app-server`（243 MB，arm64 Mach-O） | Codex app-server 本体 |
| `bin/codex-code-mode-host`（64 MB） | 代码执行模式宿主（脚本沙箱） |
| `codex-path/rg` | 自带 ripgrep |
| `codex-resources/zsh/bin/zsh` | 自带 zsh |
| `tabbit-runtime-manifest.json` | `gatewayProtocolVersion: 2`、`loopbackAdapterVersion: 1`、各产物 sha256、`protocolSchemaSha256` |
| `codex-package.json` | `target: aarch64-apple-darwin`、`variant: codex-app-server` |

用户目录侧配套（`~/Library/Application Support/Tabbit Browser/`）：

- `LocalAgent/endpoint.json`：`{address: /tmp/tbp-runtime-<pid>/generation-*.sock, transport: unix_socket, kind: browser-runtime-service, version: 2, token: ...}` → 浏览器与本地 Agent 之间是 **带 token 的 Unix socket RPC**（不是 stdio、也不是 MCP）。
- `LocalAgent/Runtime/.tabbit-playwright-phase0-state-root` → 本地任务用 **Playwright** 驱动浏览器（与仓库 ADR 0003 的思路撞车）。
- `LocalAgent/Runtime/{tasks,artifacts}/task-<uuid>/` → 每任务一个目录，`receipts/` 存执行回执，`artifacts/` 存产物。
- `Default/local-agent/workspace-dependencies/installed.json`：沙箱工作区自带 **node / pnpm / git / LibreOffice 25.2 headless**、`fallbackBin`、`overrideBin`。
- `Default/local-agent/skill-bundles/tabbit-official/<ver>/{documents,spreadsheets,presentations,pdf,template-creator}`，每个 bundle 内有 `.codex-plugin/plugin.json` → **妙招 = Codex 插件格式的技能包**。
- `Default/local-agent/sqlite/{state_5,logs_2,goals_1,memories_1,queue_1}.sqlite` → Codex app-server 自己的线程/目标/记忆/队列存储。

### 3.4 工具协议痕迹（实测 schema + 推断）

`state_5.sqlite` 里 `thread_dynamic_tools` 表：

```sql
CREATE TABLE thread_dynamic_tools (
  thread_id TEXT, position INTEGER, name TEXT, description TEXT,
  input_schema TEXT, defer_loading INTEGER DEFAULT 0, namespace TEXT,
  PRIMARY KEY(thread_id, position));
```

→ 每个会话（thread）注册一组 **JSON-Schema 动态工具**，带 `namespace`（对应 UI 上 `tab_help_rag` 这种 `tab_` 前缀）与 **`defer_loading`（延迟加载工具定义）**。

工具回执（`tasks/*/receipts/*.json`）形状：

```json
{"taskId":"…","status":"succeeded","mutationState":"possible",
 "result":{"type":"inline","value":{…}},
 "outcome":{"activePage":"p1","url":"…","urlChanged":false,
            "openedPages":[],"closedPages":[]}}
```

→ 每次浏览器操作都产出「变更回执」，记录打开/关闭的页、URL 是否变化、变更是否可能发生 —— 这是**可撤销/可观测**的基础设施。

另有页面 **WebSocket 抓包** 类产物（`artifacts/.../result-*.json` 里 `connections[{url:wss://…}], events[{seq,type,opcode,payloadData}]`），说明有「监听页面 ws 消息」的专用工具（会话历史里也真的有标题「你能监听页面的ws消息吗？」）。

### 3.5 模型与上下文参数（实测）

`Default/local_agent_gateway/catalog-cache.json`（base64 解出）里每个模型都带 Codex 式参数：

```
context_window: 272000, effective_context_window_percent: 95,
auto_compact_token_limit: null, default_reasoning_level: high,
default_reasoning_summary: none, shell_type: shell_command,
apply_patch_tool_type: freeform, support_parallel_tool_calls: true
```

→ 上下文治理走 Codex 的「**auto-compact + reasoning level**」机制，272k 窗口、95% 有效占比。这与 AI 自述的「摘要压缩 + 分步滚动总结」是同一件事的两层（一层框架自动压缩，一层提示词级滚动总结）。

模型列表（catalog 缓存）：`deepseek-flash / glm-5.3-flash / kimi-k3.1-pro / kimi-k3 / deepseek-v4-pro / glm-5.3`，UI 上对话用的是 `Gemini-4-Argon` 一类云端模型。**云端任务与本地任务用的是完全不同的执行栈**（云端：厂商服务端 Agent；本机：本地 Codex）——这也解释了历史为什么分「云端/本机」两个作用域。

### 3.6 沙箱问题（推断，中置信）

- 有 XPC 启动器 + 独立进程 + 自带工具链 + `workspace-dependencies` 安装锁 + `thread-writer-locks`（协调锁）→ 本地任务跑在受管工作区里，工具链版本可控。
- 但用户目录里能看到完整可执行工具链与 `skill-bundles`，说明沙箱边界是「进程 + 工作区目录」级别，不是 VM。是否启用 macOS App Sandbox 未验证。

---

## 4. 工程优化痕迹

| # | 优化 | 证据 | 置信度 |
|---|---|---|---|
| 1 | **工具步骤聚合成「执行步骤」容器**：思考 + 工具调用 + 结果按轮聚合，结束后整块折叠成一行摘要 | `131`、`135` | 实测 |
| 2 | **耗时 = 本地计时器 + finish 事件定格**：前端先行计时给「在动」的反馈，结束后用真实时间戳覆写 | AI 自述 | 官方自述 |
| 3 | **`defer_loading` 延迟加载工具定义**：工具 schema 按需注入，省上下文 | sqlite schema | 实测（字段）+ 推断（用途） |
| 4 | **上下文压缩双层**：Codex `auto_compact_token_limit`（框架层）+ 「分步滚动总结，只把结论带入下一步」（提示词层） | catalog-cache + AI 自述 | 实测 + 官方自述 |
| 5 | **思考过程默认折叠**，只留 `思考中` shimmer 动效，回答出来后再逐段渲染 | `104`、`131` | 实测 |
| 6 | **操作回执 / 可撤销**：每次浏览器操作产出 `mutationState + openedPages/closedPages`，为「撤销/回滚/重放」留钩子 | receipts | 实测 |
| 7 | **停止即断**：发送键原地变方块，不弹二次确认；输入框保持可用（可边跑边补充，取代「必须先停」） | `74`、AI 自述 | 实测 + 官方自述 |
| 8 | **面板与网页渲染互不阻塞**：面板前端独立于主视图，通过桥接取页面内容 | AI 自述 + I-beam 证据 | 官方自述 |
| 9 | **任务产物落盘成 artifacts**：结果 JSON 按 task 分目录，可下载/复用 | 目录结构 | 实测 |
| 10 | **composer 双路由**：一次输入可分流到「AI 对话」或「网页搜索」，回车默认走搜索 | `61`→`63` | 实测 |
| 11 | 观察到的问题：面板拖动/停靠切换后内容未重排，出现横向裁切（`思考过程`→`考过程`） | `139` | 实测（现象） |
| 12 | 空态用卡片轮播承载运营位（邀好友、本地任务引导、技能推荐） | `56`、`143` | 实测 |

未观察到：长列表虚拟滚动证据（会话列表条目少）、显式 token 计数展示（面板里没看到 token 数，只有模型署名）。

---

## 5. 与我们的差异

我们已有：可拖宽、新对话/历史/搜索、工具折叠块带参数与结果、模型徽标 + token、空态 chip、`⌘\` 开关。

| 能力 | Tabbit | 我们 | 建议 |
|---|---|---|---|
| 面板停靠 | 可停靠左/右，可拖宽 | 仅可拖宽 | 低优先（左/右停靠对宽屏有用） |
| 面板模块抽屉 | 对话/通知/文件/AI 资产/用量/妙招/分享 七模块 | 仅对话 | 中优先：「文件 / 产物」与「用量」最实际 |
| 会话作用域 | **云端 / 本机** 双作用域，本机按「项目」+「最近」分组 | 单作用域 | **高优先**：与 ADR 0005 的双模式天然对应，把本机任务按项目分组 |
| 执行步骤聚合 | 思考+工具调用按轮聚合成「执行步骤」块，结束折叠成摘要 | 单条工具折叠块 | **高优先**：连续同类调用聚合，长任务才看得下去 |
| 工具名 chip | 等宽工具名（`tab_help_rag`）作最小信息载体 | 折叠块标题 | 中优先：chip 形态更省空间 |
| 停止与续跑 | 停止后不回滚；已完成步骤与页面状态保留在专属标签组；可直接续跑 | 仅停止 | **高优先**：明确「打断后状态语义」 |
| 模式选择器 | 对话/本地任务/云端任务/深度研究（含 PPT/Excel/Word 模板） | 双模式开关 | 中优先：模式下拉比开关更易扩展 |
| 技能（妙招） | 独立妙招面板 + 广场 + 管理页 + 脚本妙招按网址生效 + `/` 唤起 | 无 | 中优先（我们 PRD 里属后续阶段） |
| 输入双路由 | 同一输入框可走 AI 或网页搜索 | 仅 AI | 中优先：浏览器场景里很自然 |
| 消息动作条 | 收藏/重新生成/分享/更多 + 模型署名 | 模型徽标 + token | 低优先（分享需服务，与「纯本地」冲突，需谨慎） |
| 操作回执 | 工具返回 mutationState + 页面增减 | 无 | **值得借鉴**：为撤销/审计留钩子，纯本地也能做 |
| 本地执行栈 | 内嵌 Codex app-server + 插件 + Playwright + 自带工具链 | 复用 pi SDK（ADR 0002） | 参考其「自带工具链 + 目录隔离 + Unix socket 桥」的工程做法 |

---

## 6. 局限与未验证项

1. 面板 UI 靠坐标注入，部分点击未命中（header 图标、message 动作条），所以「展开/分享」的二级菜单 **未截到**。
2. `tabbit://version` / `chrome://version` 未能成功导航（地址栏建议层拦截），内部版本信息以包体 `Info.plist` 为准。
3. 「耗时」文本在 UI 上未截到，仅靠 AI 自述。
4. 未实际触发**本地任务**（需选本地项目），因此 `codex-app-server` 的运行时行为（是否会起 Playwright、工具清单全貌）来自静态文件而非运行观察。
5. 未登录、未支付、未改设置；任务执行只做了只读类提问（`tab_help_rag` 检索），没有让它在真实站点做写操作。

## 7. 关键证据文件

- 壳与框架：`/Applications/Tabbit Browser.app/Contents/Info.plist`、`Contents/Frameworks/Tabbit Browser Framework.framework/{Helpers,Libraries}`
- 本地 Agent：`Contents/XPCServices/TabbitLocalAgent.xpc/Contents/Info.plist`、`Contents/Frameworks/Tabbit Browser Framework.framework/Resources/CodexLocalAgent/{tabbit-runtime-manifest.json,codex-package.json}`
- 桥与状态：`~/Library/Application Support/Tabbit Browser/LocalAgent/endpoint.json`、`.../Default/local-agent/sqlite/state_5.sqlite`、`.../Default/local_agent_gateway/catalog-cache.json`
- 截图：`/tmp/tabbit-panel-research/`（`01`–`143`，见各节引用）
