# 页面模型翻译（P1 MVP）

- 状态：待验收（2026-12-14 归档；实现、自动化回归与 CR 均完成；2026-12-14 真实模型走查发现营销页 span 标题不翻，已按决策记录第 8 条放宽提取，待用户复验）
- 创建：2026-12-14
- 对应里程碑：MVP 迭代；调研依据见 [LLM 网页翻译调研](../../research/llm-translation.md)

## 1. 目标（Goal）

用户在外文页面右键点「翻译为 <系统语言>」，页面按段落流式插入双语对照译文（模型 API，非 Chrome 机翻），进度可见、可取消、可一键还原、失败可重试。P1 交付最小闭环，为后续划词翻译/快速翻译页打底。

## 2. 范围（Scope）

- 做：
  - 右键菜单入口（无选中、非编辑态的网页上下文），Chrome 本就有「Translate to …」项，parity 方向一致
  - 页面内提取 → 分批 → utility process 模型调用 → 译文块插在原段后（双语对照）
  - 进度与失败呈现：右下角翻译气泡「正在翻译…已翻译 N 段 / 取消」→「翻译完成，共 N 段 / 显示原文」，失败「翻译失败 / 重试」（对齐 Tabbit 的 popup 语义：进度计数、按钮即时翻转、失败不静默）
  - 目标语言跟随系统语言；翻译模型复用设置页默认模型（用户 2026-12-14 拍板）
  - `verify:translate` 走查脚本 + 单元测试
- 不做（P2/P3）：划词翻译、快速翻译页（双侧同步高亮）、「仅显示翻译」模式、悬停翻译、站点规则远程下发、自动翻译、行内标签占位符富渲染（P1 译文块为纯文本，与 Tabbit 实测一致）

## 3. 背景（Context）

- 调研结论与选型：[llm-translation.md](../../research/llm-translation.md)（§5 启示、§6 再评估与分期）
- 三个产品决策（2026-12-14 用户拍板）：目标语言跟随系统；模型复用默认模型；进度/失败对齐 Tabbit
- **方向修正（重要）**：调研时定的是「翻译做成内置产品插件」。勘察发现 `@pibrowser/plugin-sdk` 目前只有标签条两个挂载区域，没有页面脚本、LLM、页面菜单等挂载点；为翻译一次性新建三套宿主能力再迁插件，成本远超 P1 本身。P1 因此落在宿主侧（页面服务形态，同缩放/查找/页面菜单一批），DOM 管线与批协议按可迁移设计，待 SDK 长出页面脚本能力后（P3+）再把 UI 迁为产品插件。此修正属实现路径调整，不改变「插件优先」的长期方向（约束 11）。
- 协议 Apache-2.0（ADR 0027）：GPL 实现仅作设计参照；DOM 分段与分批思路参考 MIT 项目（pure-translate / duallens / margin-read），代码自写。
- page-menu 基建（`page-menu.ts` 等）是另一并行任务的未提交工作，本任务只做加法式扩展（可选参数），不重排其代码。

## 4. 约束（Constraints)

- 主进程是唯一触碰 `WebContents` 的地方（ADR 0003）；页面 DOM 操作走 `webContents.executeJavaScript`（devtools 语义，不受页面 CSP 限制），不用 Playwright 逐节点操作。
- 模型调用经 shell→agent MessagePort 新增请求（`translate.batch`），复用 utility process 的 provider 解析与密钥管线；密钥不出主/agent 两进程。
- 译文渲染安全：模型输出只经 `textContent` 进页面，永不进 `innerHTML`（duallens 教训）。
- 权限模型：翻译是用户主动触发的壳层页面服务（同缩放/查找），不是 Agent 行为，不占用任务标签页认领体系；扩展页、`pibrowser://` 内部页不可翻译。
- 工作区有并行任务未提交改动（page-menu 相关 tabs.ts/index.ts/downloads.ts），本任务对它们只做最小加法，提交时按文件/hunk 隔离。
- UI 遵循 DESIGN.md 与 [UI 与交互规范](../../reference/ui-interaction-guidelines.md)。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | agent-core：`translate.batch` 无状态补全（provider 解析复用 model-catalog，system prompt 固定规则 + JSON 数组输入输出、长度校验、一次重试、AbortController 取消）+ protocol 类型 + node 测试（假 provider） | `packages/agent-core/src/{translate.ts, protocol.ts}` 及测试 |
| B | 页面脚本（`translate-page-script.js`，Vite `?raw` 引入）：主内容区启发式提取（初版为标签白名单；走查后放宽为「计算样式块级 + 叶子块」，见决策记录第 8 条），跳过 nav/aside/footer/form/pre/code/不可编辑/超短段/自身注入块，`innerText` 纯文本）、按段插入译文块（createElement+textContent+内联样式）、一键还原 | 同上 + 夹具页 |
| C | main `translate.ts` 编排器：每 tab 状态机（idle→extracting→translating→translated/failed）、分批（≤10 段或 ≤2000 字符/批，顺序发批）、进度/取消/还原/重试、tab 关闭或导航时复位 | `apps/desktop/src/main/translate.ts` |
| D | 入口与气泡：page-menu 加「翻译为 X / 显示原文」；右下角翻译气泡（新 WebContentsView，复用 status-bubble 模式），renderer 组件 + IPC | page-menu.ts/index.ts/tabs.ts 加法、`translate-bubble.ts`、`TranslateBubble.tsx` |
| E | 验证与文档：`verify:translate`（loopback 夹具 + 假模型）、build/typecheck/lint、ARCHITECTURE.md 与 parity matrix 回写、CR、提交 | verify 脚本、文档 diff |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `node --test` agent-core 翻译测试 | 正常批、长度不符重试、取消、错误路径全过 |
| B/C/D | `pnpm verify:translate`（一次性 profile + loopback 夹具页 + 假模型端点） | 右键出菜单项→流式插入→进度计数→显示原文还原→失败重试路径 |
| E | `pnpm build` + `pnpm typecheck` + `pnpm lint` + `pnpm test` | 全绿；CR 子代理通过 |

## 7. 风险（Risks）

- page-menu 并行任务同时改 tabs.ts/index.ts：编辑冲突与提交交错 → 最小加法、提交前复核 diff、CR 提示评审者注意归属。
- 模型不按 JSON 数组输出（小模型尤其）：长度/格式校验 + 一次重试 + 批次级失败重试，不做错位回填。
- SPA/动态内容：P1 不监听 MutationObserver，菜单项可再次触发重译（先还原再翻）；extract→insert 之间页面重排由页面侧的 source 文本对账防护（失配即跳过该段，不错位回填）。
- 启发式盲区（已接受）：`visibility:hidden`/`opacity:0` 的段落会被翻译且译文块默认可见（可能「亮出」隐藏内容）；`[translate='no' i]` 已大小写不敏感，但其他站点级 exclude 规则待 P3 站点规则系统。
- 叶子块取舍（已接受）：blockquote/li 等语义块若同时含直接文本与合格块子节点，只翻叶子块、直接文本丢；卡片里短块标题（<10 字符）会把父容器判为容器使 inline 长文本不收录。均与旧白名单行为同级或更优，后续站点规则系统兜底。
- 每批新建一次 ModelRuntime（离线开销，长页 30 批即 30 次）；如真实模型走查感知到开销，按 settings 快照缓存（agent-core 侧，后续项）。
- verify 收尾观察到一条 agent 进程 `UnhandledPromiseRejectionWarning`（与既有 `settings:model-catalog` 退出噪音同场景）；归因未最终确认，初步指向退出期挂起请求的统一结算，非翻译数据路径；真实模型走查时顺带确认。
- 长页成本：提取上限 300 段（页面脚本 `MAX_PARAGRAPHS`），超出静默截断、进度 total 如实反映实际段数；上限是成本护栏，后续视真实模型表现调整（Tabbit 用视口预翻译距离，P3 借鉴）。

## 8. 进展（Progress）

- 已完成：调研（llm-translation v1.2）；架构勘察与路径修正（宿主侧 P1）；阶段 A–E 实现；集成收口；门禁 build/typecheck/lint/test 209/209/verify:translate/verify:page-menu 全过；CR（无阻塞，8 非阻塞全处理）；提交 `e8de2f4`（25 文件）；ARCHITECTURE.md 回写
- 当前状态：待验收。代码完成，剩余验收项见下
- 剩余验收：①真实模型端到端走查（真实 key：英文页右键→流式双语→进度→还原，顺带确认 §7 的 UnhandledPromiseRejectionWarning 归因与 ModelRuntime 每批新建的开销是否可感知）；②用户走查气泡视觉与交互是否符合预期
- 解除条件：验收结论回写本节后状态改「已完成」
- 备注：page-menu 并行任务已于 5867d34 提交，集成冲突消解；worker.ts/protocol.ts 与 source-row 并行任务混合，提交已按 hunk 隔离，对方改动完整保留在工作区

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-14 | P1 落宿主侧而非产品插件 | plugin-sdk 无页面脚本/LLM/菜单挂载点，新建三套能力远超 P1；管线按可迁移设计，SDK 成熟后迁移 | 一次性补 SDK 能力（成本 2–3 倍） |
| 2026-12-14 | 译文块纯文本（innerText 进、textContent 出），不上占位符协议 | Tabbit 实测译文块即纯文本、链接留在原文；占位符的保版式价值在纯文本渲染下不成立，省掉最难点 | `<gN>` 占位符富渲染（P2+ 再评估） |
| 2026-12-14 | 目标语言跟随系统、模型复用默认模型 | 用户拍板 | 独立翻译模型设置项（后续可加） |
| 2026-12-14 | 进度/失败用右下角气泡（新 view，status-bubble 模式） | Tabbit popup 语义的壳层等价物；React 无法覆盖页面 view | 状态气泡（底部左，link 专用，语义不合） |
| 2026-12-14 | 右键菜单的翻译项用中文，与 Chrome parity 的英文菜单混排 | 产品 UI 语言为中文（气泡、任务前缀等均中文）；Chrome 本身的 Translate 项也随 UI 语言本地化，parity 方向不冲突 | 翻译项也英文（与产品 UI 语言策略割裂） |
| 2026-12-14 | 提取放宽为「计算样式块级 + 叶子块」（用户真实走查 openai.com 后拍板方向 1） | 营销页标题/hero 文案多为 flex/grid 容器内的 span，标签白名单收不到；deepestCarrier 下钻到唯一全文承载子节点，译文块紧跟标题而非整个容器；译文块自身排除出枚举防索引错位 | 收 [role=heading]（覆盖面太窄）；维持白名单（用户不接受骨架残留） |
| 2026-12-14 | 译文块改为追加为源节点最后子节点（放弃兄弟插入） | 用户二次走查：grid 布局站点（openai.com）把无 grid 定位的新兄弟自动排到页面底部；DOM appendChild 不触发 HTML 解析器的 p 自动关闭，子插入在所有布局下都跟随源内容（immersive-translate 同思路） | 兄弟插入 + 拷贝 grid-area（脆弱、跨场景不可控） |
| 2026-12-14 | 容器判定穿透 display:contents 包装，可见性放行无盒模型壳并排除 1px sr-only 文本 | 用户三次走查：openai.com 的内容壳是 display:contents，容器判定只看直接块级子节点导致 body 被当成一个叶子段（整页一段、译文堆页面底部）；display:contents 元素 getClientRects 为空，需与 display:none 区分；顺带排除 1px 裁剪的屏幕阅读器文本 | 只看直接子节点（已证错误） |
| 2026-12-14 | 页面语言在 dom-ready 时缓存，菜单构建同步读取 | CR 发现菜单 popup 等一次页面主线程的 executeJavaScript，长任务页面二次排队 | 菜单构建时现读（时延不可控） |
