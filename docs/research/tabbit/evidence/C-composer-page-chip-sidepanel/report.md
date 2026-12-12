# C-composer-page-chip-sidepanel — 页面附着 chip（侧边 AI 面板，标签页内侧）

对比日期：2026-12-12。驱动：CDP——Tabbit 9333 共享实例的 `webview` target（`web.tabbit.com/panel`，附着在用户实开的 it-tools.tech 标签页上，全程只读采样，模式切换后已复原）；PI 浏览器 dev 实例（electron-vite dev，调试端口 62343）。

## 结论

差异确认并已对齐：Tabbit 侧边面板把「当前标签页」渲染为**输入卡内部顶部的全宽 tint 行**（favicon + 页标题 + 右侧取消引用图标），而 PI 浏览器原本是卡外的独立胶囊行（页面图标 +「当前页」文字 + 标题 + URL 文字 + 装饰 link 图标）。本轮把 `.agent-page` 移入 `.agent-input` 卡内首个子节点，内容改为 favicon（无则 glyph 回退）+ 标题，URL 文本移除只留 tooltip，几何对齐 Tabbit 实测值。

侧边面板表面的项目选择（矩阵 `C-composer-project-sidepanel` 格）同轮实测：**与 NTP 同构**——项目行在卡外、chip 底边距卡顶 6px、仅本地任务模式渲染（切「对话」隐藏、切回恢复，已复原现场）；另确认 Tabbit 面板头部条内联「最近项目 chips」（data-agent-related、OpenAgentBrowser），与 NTP 一样未采纳（矩阵 §11 A9 已知偏差不变）。

## Tabbit CDP 实测（侧边面板，dark，附着 it-tools.tech）

- 引用行 `div[data-composer-reference-row="current-webpage"][data-current-webpage-reference="connected"]`，位于输入卡（`svg-nine-slice-frame`）内部第一个子区，几何：卡 638 宽时行 626×28，卡顶 541 行顶 547 → **上/左/右内缩均 6px**；bg `rgba(255,255,255,0.05)`（intensity-6），圆角 `8px 8px 6px 6px`（上大下小，实测），padding `2px 2px 2px 8px`，行内 gap 8px。
- 内容：favicon 14×14（`it-tools.tech/favicon.ico`，`object-contain` 无圆角）+ 页标题（`truncate` 截断，bold，`--text-tertiary` ≈ 75% 白）+ 右侧按钮 `aria-label="取消引用"`（24×24，link-2 图标 14px，45% 白）。
- 取消引用按钮 hover（真指针采样）：color 0.45→0.75 白，bg 保持透明（class 声明 `hover:bg-intensity-5`，computed 未现）。**能力语义**：断开「当前页引用」，使发送内容不携带该页上下文。
- 渲染条件：引用行在对话/本地任务两种模式都渲染（切「对话」实测仍可见）；项目行（`HomeComposerTaskControls_taskBar`）仅在本地任务渲染，与 NTP 同门控。
- 输入卡下方工具条含模式 icon tabs（对话/云端任务/本地任务，aria-pressed 区分激活）、模型选择、发送。
- 截图：`tabbit-panel-local.png`（本地任务，项目行 + 引用行）、`tabbit-panel-chat.png`（对话模式，项目行消失、引用行保留）。

## PI 浏览器对齐后实测（dev 实例，light，附着 cn.bing.com 搜索页）

- `.agent-page` 为 `.agent-input` 首个子节点：卡 [702,860,524×147]，chip [708,866,512×28] → 上/左内缩 6px、右内缩 6px，高 28；bg 映射 `--agent-inset`（Tabbit 5% 白叠加 → token，B-008 同款），圆角 8/8/6/6。
- 内容：favicon（`TabSummary.favicon`，14×14）+ 标题（600 字重、截断、`--agent-context-fg`）+ 右侧 link 图标（装饰；无 URL 文本、无「当前页」文字，URL 在 `title` tooltip）。底色 `--agent-inset`（Tabbit 深色 5% 白叠加 → token 映射，B-008 同款）。
- 渲染条件与 Tabbit 一致：全模式渲染（项目条仅本机模式，B-013 五轮已对齐）。
- 截图：`pib-panel-chip.png`。
- 验证：`shell-ui` verify 27/27 PASS（exit 0，连续两轮）；新增断言「chip 位于卡内、三边 6px 内缩、高 28、无 label/URL 文本、favicon/glyph 存在」，挂在 shell 段 site-information 页面加载之后（真实页面态）。`replay-check` 同步修正：`.agent-page-url` 文本断言改为 tooltip 匹配（卡内 chip 无 URL 文本后旧断言必挂，CR P1）；另修一处过期菜单文案（「重新生成」→「重新回答」，12-11 改名后该 gate 已红）。**注意**：replay-check 仍非绿——404 行 `.entry.result` 等 detached 超时，属本轮之前已存在的 gate 漂移（403 菜单文案失配在先），修复该 gate 整链超出本轮范围，待专项处理。

## 取证方法教训（本轮新增，已记 doc 13 §5.3）

- **verify 里创建带 URL 的标签页会触发 composer 抢焦点**：在项目选择段末尾创建 data: 标签页做断言后，后续「tab switching preserves address focus」稳定失败（诊断显示 activeElement 变成 composer-editor）。修法：页面附着 chip 的断言改挂在 shell 段本就加载真实页面（tab-a.html / site.example）的位置，不在其他段落里制造带 URL 的激活标签页。
- webview target（浏览器侧边面板）不在 playwright 的 `contexts().pages()` 里，需按 `webSocketDebuggerUrl` 裸连 CDP（`Runtime.evaluate` + `Input.dispatchMouseEvent`）采样。

## 残留差异（进台账/矩阵）

- 取消引用是**能力**而非样式：Tabbit 可断开当前页引用；PI 浏览器页面附着是隐式的（活动标签页即上下文），无解绑概念。本轮 link 图标保持装饰态；是否补「取消引用当前页」能力待用户决策（backlog 新条目）。
- Tabbit 引用行标题字重 bold、字号用 `--inline-text-size`（约 13-14px）；PI 浏览器保持 12px/600（侧栏宽度更小，字号未上移）。
