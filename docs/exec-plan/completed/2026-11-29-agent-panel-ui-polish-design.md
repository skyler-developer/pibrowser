# Agent 侧边面板 UI 设计规格（对话面板 v1）

> **2026-12-01 v2 修订**：用户要求按 Tabbit 实机全面对齐交互与样式，[ADR 0012](../../adr/0012-agent-panel-tabbit-parity.md) 取代本文中「视觉自行设计」「不做模式下拉」「工具组盒式卡片」等冲突结论。v2 采用四动作页头、暖灰与橙色强调、棕色用户气泡、无卡片执行步骤、页面上下文条、大圆角多行 composer、向上弹出的双模式菜单、模型与 token 同排、消息复制与模型署名、360 / 560px 宽视图切换；无实际能力的入口不实现。下文保留为 v1 过程记录；归档为历史附件，不是当前设计或验收规范。现行规则见 [UI 与交互规范](../../reference/ui-interaction-guidelines.md) 和 [UI 对齐矩阵](../../reference/ui-parity-matrix.md)。

- 版本：v1（2026-11-29）
- 角色：设计交付（只做设计，不含实现）
- 父计划：[`2026-11-29-agent-panel-ui-polish.md`](2026-11-29-agent-panel-ui-polish.md)（已归档为「待验收」）
- 参考：[`docs/research/tabbit/06-Agent面板与交互.md`](../../research/tabbit/06-Agent面板与交互.md)（只取信息结构，不扩功能）
- 范围：`apps/desktop/src/renderer/src/AgentPanel.tsx` 的渲染层、`app.css` 中 `.agent* / .entry* / .tool-* / .mode-switch` 段；`HistoryDrawer.tsx` 仅同步复用部分
- 非范围：协议、主进程、其他面板、依赖、面板停靠、虚拟滚动、流式 thinking、模式下拉、分享导出

## 0. 结论摘要（5 条）

1. **助手消息去卡片化**：助手正文不再有白底卡片，直接在面板底色上按「文档」排版；用户消息才是唯一带填充的块（浅色 accent 底、右对齐）。整屏只保留两种容器：用户气泡与工具组。
2. **自研 Markdown 渲染成为排版主干**：h1–h3 / 列表 / 行内代码 / 围栏代码块 / 粗斜体 / 链接 / 引用 / 分隔线 / 表格九个元素各有固定字号与间距；正文 13px/21px（比现状 1.4 行高更松），代码 12px/1.6。
3. **底部四层压成两层**：`输入行（36px）` + `状态栏（24px，模式切换在左、模型与 token 在右）`，底部常驻高度从 117px 降到 90px，两条 1px 分隔线减为一条。
4. **尺度统一到 4 的倍数**：4 / 8 / 12 / 16 / 24；消息块间距 8，轮次之间 16，日志底留白 20。所有尺寸只由「尺度 + 容器查询（280–439 / 440–560）」决定，不再逐处微调。
5. **可扫读优先于好看**：工具组收敛为灰色内嵌块（一条 30px 摘要行 + 展开明细），结果行降为中性 11px 小字（只有失败才红），页头两枚药丸改为「可截断的一行文本 + 紧凑徽标」，修复 280px 下的换行破版。

## 1. 设计前基线（证据）

### 1.1 采集方式与限制

- 通过 CDP 连接运行中的应用（debug 端口 52941），脚本在 `packages/agent-core/verify/` 下，只读操作（不改 DOM 结构，不发送 prompt）。
- 基线取自面板里一条**真实任务**（82 条 entry，含用户粘贴的 markdown 代码块、74 次工具调用、2 个文件、结果行），比例真实。
- 截图目录：`/tmp/pib-ui-research/design-baseline/`
- **限制**：① 深浅色只截到浅色为真实系统外观；深色用 `prefers-color-scheme` 在渲染进程内模拟（`light-dark()` 取值准确，原生窗口 chrome 不在其内）。② 有对话状态的深色截图缺失——采完对话态后为取空态执行了「新对话」，现有代码没有把历史事件回灌到面板的入口，故对话态仅有浅色。③ 「运行中」状态无法在不跑真实任务的前提下复现，相关规格按代码路径推导（`entriesFor` / `running` 分支）。

| 文件 | 内容 |
|---|---|
| `01-conversation-bottom-280.png` / `01b-…-panel-only.png` | 对话态滚到底，280px，工具组折叠 |
| `02-conversation-top-280.png` / `02b-…-panel-crop.png` | 对话顶部：用户长消息（原始 markdown） |
| `03-tool-group-and-detail-expanded-280.png` / `03b-…-panel-only.png` | 工具组展开 + 单条工具明细展开 |
| `04-conversation-bottom-560.png` / `04b-…-panel-only.png` | 对话态滚到底，560px |
| `05-empty-560.png` / `06-empty-280.png` / `06b-…-panel-only.png` | 空态两档 |
| `07-history-list-360.png` / `08-history-detail-360.png` | 历史抽屉列表与详情（复用同一套 `.entry` / `.tool-block`） |
| `09-empty-280-dark-emulated.png` / `12-empty-280-dark-panel-only.png` | 深色（模拟）空态 |
| `10-bottom-stack-280-zoom.png` | 底部三层放大约 2 倍 |
| `11-header-empty-280-zoom.png` | 页头与空态放大约 2 倍 |

### 1.2 现状实测尺寸（560px 面板，浅色）

| 区域 | 实测值 |
|---|---|
| 面板 | 560 × 816（顶部栏以下，`top: 44px`） |
| `.agent-head` | 高 45px（含 1px 分隔线），`padding: 8px 12px` |
| `.agent-log` | 高 654px，`padding: 12px`，`gap: 6px` |
| `.entry.agent` | `padding: 6px 10px`，13px / 18.2px（1.4），圆角 8，白底 |
| `.entry.user` | `padding: 6px 10px`，13px，底色 `#2563eb`，白字 |
| `.agent-input` | 高 53px（10 + 32 + 10 + 1px 线） |
| `.agent-input input` | 高 32px，圆角 8，13px，白底 |
| `.send` / `.stop` | 高 32px，`padding: 0 14px` |
| `.agent-foot` | 高 15px，`padding: 2px 12px 0`，11px |
| `.mode-switch` | 高 49px，`padding: 8px 10px 10px`，两按钮各占一半、无 gap |
| `.tool-group` | `margin: 4px 0`，圆角 8，底 `#f7f7f8`，`padding: 0` |
| `.tool-group-head` | `padding: 5px 8px`，12px，gap 6 |
| `.tool-block` | `padding: 2px 4px`，12px，gap 6 |
| `.tool-detail` | `padding: 8px 10px`，11px 等宽，`max-height: 240px`，`overflow: auto` |

底部常驻高度合计：53 + 15 + 49 = **117px**（占 816px 面板的 14%），其中包含两条 1px 全宽分隔线（`.agent-input` 上沿、`.mode-switch` 上沿）。

## 2. 问题清单

每条都对应上面的截图与实测值，按影响从大到小排列。

### P1 助手消息没有 Markdown 渲染（致命）

`02b-conversation-top-280-panel-crop.png`：用户粘贴的内容在蓝底上原样显示 `**test 环境下默认将应用日志写入**`、`` `/opt/logs/com.example.log-sample.biz/logs/` ``、` ```ts ` 围栏、`export function resolveConfig(cfg: LoggerConfig): ResolvedConfig {`、`- \`app.log.2026-11-26\`` 列表项；`01b-conversation-bottom-280-panel-only.png` 与 `04b-conversation-bottom-560-panel-only.png` 里助手的回答同样是 `**6. 一处没验证过的：**`、`## 产出文件`、`4. 行格式…` 与反引号全为字面量。

后果：① 一屏之内没有任何视觉层级，只能逐字读；② 代码与正文同字体同字号，行内代码看不出边界；③ 链接不可点击；④ 长 URL 与路径在 280px 下靠 `word-break: break-word` 硬拆，出现 `/Users/<you>/Documents/personal/pibrowser/log-samples/log-samples.md` 这种断在词中间的换行。

### P2 用户消息是一整块饱和蓝，压过助手内容

`02b` 与 `02-conversation-top-280.png`：用户在 280px 面板里的一条长消息，蓝底（`#2563eb`）从页头下方一直铺满到可视区底部，白字 13px/18.2px。整屏最重的颜色是「用户输入」，而用户真正要看的是助手回答。`01b` 里同样能看到蓝色块占据上半屏。

### P3 消息区与输入区之间拥挤

`10-bottom-stack-280-zoom.png`（面板底部 200px 放大）：

- 最后一条消息的文字与输入框上沿之间只有日志区 `padding-bottom: 12px`（助手是卡片时再加 6px 内边距，工具组时是 0）——比消息之间的 6px 间距只多一点点，读起来像「贴住」。
- 输入框 32px + 10px 内边距，模型行 15px 高（`padding: 2px 12px 0`），紧接着 `.mode-switch` 的 49px；三层各自带分隔线与内边距，形成「细线—15px 文字—细线—30px 按钮」的碎节奏。
- 模型行右对齐、11px、紧贴 Send 按钮下沿，孤零零飘在两条线之间，既不属于输入区也不属于模式区。

### P4 页头在 280px 下换行破版

`11-header-empty-280-zoom.png`：

- 状态药丸「当前页: JUMPER」被压成两行，药丸高度从 20px 变成 36px。
- 「本机模式」橙色徽标被压成「本机模 / 式」两行。
- 状态文字带 `text-transform: uppercase`，中文标题不受影响但英文域名/标题会被大写化。
- 三个图标 `⌕ ＋ ☰` 用字符字形实现，`＋` 是全角，视觉重量与另外两个不一致；28×28 的按钮在 280px 下与两枚药丸争抢水平空间。

### P5 工具区与正文的左边缘不对齐，层级靠颜色硬撑

`03b-tool-detail-expanded-280-panel-only.png`：

- 正文文字左边缘 = 12（日志）+ 10（卡片）= 22px；工具组文字左边缘 = 12（日志）+ 2（组体）+ 8（组头/行内距）+ 圆点 = 34～36px，两套缩进并存，长任务看起来像两种界面拼贴。
- 工具组底 `#f7f7f8`、助手卡片底 `#ffffff`、页面底 `#f4f4f5` 三层灰明度几乎连续，容器边界靠细看才能分辨。
- 工具行 12px、组头 12px、组内 meta 11px、chip 10px，四级文字挤在 30px 高度里。

### P6 长内容没有横向滚动容器

`03b`：`.tool-detail` 靠 `white-space: pre-wrap; word-break: break-word` 换行，一段 JSON 在 280px 下被拆成 20 多行；一旦接上 Markdown 代码块，同样的内容会被拆得更碎，且无法保留缩进语义。现有 CSS 里没有任何 `overflow-x` 的代码容器。

### P7 滚动行为打断阅读

`AgentPanel.tsx:212-214`：`entries` 每次变化都 `scrollTo(bottom)`。长任务里工具事件每几百毫秒一条，用户向上翻看前文时会被反复拽到底部。日志区也没有底部留白与「回到底部」的入口。

### P8 空态与文案细节

`06b-empty-280-panel-only.png`：

- 空态文案与 chips 贴在页头下方 12px，下方大片空白，既不像引导也不像内容。
- 输入框 placeholder 在 280px 下被打断：「让 Agent 去做（浏览器、文件」后面直接切断，没有省略号（`<input>` 的固有行为）。实测：该文案 268px，而 280px 面板下输入框可用文本宽仅 170px。
- Send / Stop 按钮是英文 `Send` / `Stop`，而面板其余文案是中文。

### P9 结果行、文件卡片、handoff/blocked 各行其是

- 结果行是绿色填充胶囊（`#dcfce7`）居中，颜色强度与错误态接近，一个「完成」提示抢走了最后一条回答的注意力。
- 文件卡片、handoff、blocked 三个块各带 emoji（📄 ✋ 🚫），与面板其余纯文字/几何图形风格不一致，且在 1x 渲染下大小不一。
- 历史抽屉（`08-history-detail-360.png`）里 74 条工具行平铺、无聚合、无 chip，是一堵墙；`.entry.file` 在抽屉里没有背景，卡片样式与面板内不一致。

### P10 次要文字在浅色下对比度不达标

实测：`--muted`（`#71717a`）在 `--bg`（`#f4f4f5`）上只有 **4.40:1**，低于 WCAG AA 对正常字号文本的 4.5:1。而 `.agent-foot`（模型、token）、`.entry.result`、`.entry.mode`、`.tool-detail` 的次要文字恰好都落在 `--bg` 或 `--surface-2`(#f7f7f8, 4.51:1) 上，且字号只有 11px。深色下同一组合是 6.41:1，没有这个问题。

## 3. 布局体系

### 3.1 纵向分区

面板自 `top: 44px` 起占满剩余高度（`bottom: 0`），内部五个分区（搜索条按需出现）：

| 分区 | 类名 | 高度 | 内边距 | 说明 |
|---|---|---|---|---|
| 页头 | `.agent-head` | 44px 固定（+1px 下沿细线） | `0 10px` | 状态文本 + 本机徽标 + 三图标 |
| 搜索条（条件） | `.agent-search` | 40px（28 输入 + 6+6） | `6px var(--pad-x)` | 仅 `searchOpen` 时出现，带下沿细线 |
| 日志区 | `.agent-log` | `flex: 1; min-height: 0` | `12px var(--pad-x) 20px` | 唯一可滚动区，块间距由 `gap: 8px` + 轮次 `margin-top: 8px` 控制 |
| 输入区 | `.agent-input` | 56px（36 输入 + 12+8） | `12px var(--pad-x) 8px` | 上沿 1px 细线，全面板唯一分隔线 |
| 状态栏 | `.agent-bar` | 34px（24 控件 + 0+10） | `0 var(--pad-x) 10px` | 左模式切换、右模型与 token |

底部常驻总高：56 + 34 = **90px**（现状 117px）。原来的五层（日志 / 输入 / 模型行 / 模式切换 / 分隔线×2）映射为：日志与输入之间的唯一分隔线保留；**模型行降为状态栏右端**（11px/16px，不占独立行）；**模式切换升为状态栏左端**（24px 分段控件）。

理由：状态栏与输入区共享同一条分隔线，模型与 token 从「独立第 4 层」降为状态栏右端的被动信息；模式切换从「占满半屏宽度的两个大按钮」缩成 24px 高的分段控件，与新建页 composer 的 `.ntp-modes` 视觉一致（同一产品里两个输入面用同一种模式控件）。

### 3.2 间距尺度

只允许 4 / 8 / 12 / 16 / 24 五档（含 0）：

| 值 | 用途 | 理由 |
|---|---|---|
| 4 | 行内元素间隙、chip 内边距、列表项间距 | 13px 字号的视觉呼吸下限，再小会粘连 |
| 8 | 块内间距（消息之间、工具行高、控件 gap）、块内边距 | 与 13px 行高 21px 搭配后，段间空白 ≈ 行高的 38%，能区分「换行」与「换段」 |
| 12 | 块内边距（气泡/代码块/内嵌块）、日志左右留白（窄档） | 280px 下 256px 文本宽，正好容纳 `com.example.log-sample.biz` 这类标识符不折断 |
| 16 | 轮次间距、宽档左右留白 | 让「用户问」与「助手答」在无边框情况下也能成组 |
| 24 | 空态顶部起始、宽档日志底部、代码块最大内边距 | 大间隔只用在这三处，避免整体变松 |

### 3.3 字号 / 行高尺度

| 用途 | 字号 / 行高 | 字重 | 说明 |
|---|---|---|---|
| 消息正文 | 13px / 21px（1.62） | 400 | 现状 13/18.2 对中文偏挤；21px 是 13 × 1.6 的上取整，配合 8px 段距形成三段不等节奏 |
| 正文标题 h1 | 16px / 22px | 600 | 面板页头 44px、消息 h1 16px，标题不会反超界面元素 |
| h2 | 14px / 20px | 600 | |
| h3 | 13px / 21px | 600 | 与正文同字号，靠字重与上间距区分，避免在 280px 下出现过多字号 |
| 次要文字（工具行、元信息、时间） | 12px / 18px | 400–500 | 与正文差 1px 字号 + 3px 行高，形成「同族低一级」而非「另一个系统」 |
| 微文字（模型、token、chip、结果行） | 11px / 16px | 400 | 仅用于不参与线性阅读的元信息 |
| 代码（块） | 12px / 19.2px（1.6） | 400 | 等宽字号比正文小 1px，视觉上与正文同宽（等宽字宽 ≈ 0.6em） |
| 行内代码 | 12px / 18px | 400 | |
| 等宽 chip（工具原名） | 10px / 14px | 400 | 仅作可验证性标识，不承担阅读 |

所有数字使用 `font-variant-numeric: tabular-nums`（计时、token、耗时），避免跳动。

### 3.4 颜色与变量

沿用现有 `--bg / --panel / --fg / --muted / --accent` 与 `light-dark()`，只补下列组合值（定义在 `.sidebar` 上，使面板与历史抽屉共享）：

| 变量 | 值 | 用途 |
|---|---|---|
| `--hairline` | `light-dark(#e4e4e7, #3f3f46)` | 现有反复书写的边框色，收敛为变量 |
| `--surface-2` | `light-dark(#f7f7f8, #26262a)` | 内嵌块（工具组、表头、分段控件轨道） |
| `--code-bg` | `light-dark(#f4f4f5, #1f1f23)` | 代码块与行内代码底色（比 `--surface-2` 更深一档，靠亮度差而非边框分层） |
| `--user-bubble` | `light-dark(#eef2fe, #232c44)` | 用户气泡底（accent 的淡染，不用饱和色） |
| `--muted-text` | `light-dark(#6b6b74, #a1a1aa)` | **文字用**的次要色：修复 P10。浅色下 `#6b6b74` 在 `--bg` 4.80:1、`--surface-2` 4.93:1、`--panel` 5.28:1，全部过 AA；深色沿用 `#a1a1aa`（6.41 / 5.88 / 5.42） |
| `--danger` | `light-dark(#b91c1c, #f87171)` | 失败态文字（照搬现状 `.entry.error` 取值） |
| `--warn-bg` / `--warn-fg` | `light-dark(#fef3c7, #422006)` / `light-dark(#92400e, #fde68a)` | handoff 块与本地模式标识（照搬现状取值） |

分工：`--muted` 只用于**非文字**（图标、箭头、列表符号、细线、禁用态），3:1 即可；凡是要读的字（工具行文案、耗时、结果行、模型名、占位符）一律用 `--muted-text`。这是本轮唯一新增的文字色，代价是浅色下次要文字比现在深一档（`#71717a` → `#6b6b74`），肉眼几乎无差。

容器宽度两档：`--pad-x: 12px`（默认，280–439）；`@container panel (min-width: 440px)` 时 `--pad-x: 16px`。

### 3.5 280 与 560 的差异化

用容器查询，不写第二套尺寸。注意容器查询只能命中容器的**后代**，所以 `--pad-x` 定义在 `.agent` 上：

```css
.sidebar { container-type: inline-size; container-name: panel; }
.agent { --pad-x: 12px; }
@container panel (min-width: 440px) {
  .agent { --pad-x: 16px; }
  .agent-log { padding-bottom: 24px; }
}
@container panel (max-width: 439px) {
  .agent-tokens, .tool-chip { display: none; }
}
```

| 项 | 280–439（窄） | 440–560（宽） |
|---|---|---|
| 左右留白 `--pad-x` | 12px | 16px |
| 日志底部留白 | 20px | 24px |
| 用户气泡 `max-width` | 92% | 84% |
| 代码块 `max-height` | 240px | 320px |
| `.agent-model` 与 token | 只显示模型名，token 隐藏 | 都显示 |
| 工具行 raw chip（`.tool-chip`） | 隐藏（`display: none`，仍在 DOM） | 显示 |
| 表格 | 外层横向滚动 | 外层横向滚动 |
| 空态 chips | 允许换行（`flex-wrap`） | 单行 |

其余尺寸两档一致——这是「克制」的一部分：面板是工具，不是响应式展示页。

## 4. 消息设计

统一前提：`.agent-log` 为 `display: flex; flex-direction: column; gap: 8px`；轮次起点（`.entry.user` 或每个任务的第一条内容）额外 `margin-top: 8px`（合计 16px）。

### 4.1 用户消息（`.entry.user`）

| 项 | 规格 |
|---|---|
| 对齐 | `align-self: flex-end`，`max-width: 92%`（宽档 84%） |
| 内边距 | `8px 12px` |
| 圆角 | `10px`，右下角 `4px`（唯一的方向性细节，表示「已发出」） |
| 底色 / 字色 | `--user-bubble` / `--fg` |
| 排版 | 内部走 Markdown 渲染（用户经常粘贴代码/列表），正文 13px/21px；代码块与列表用与助手相同的规格 |
| 间距 | `margin-top: 8px`（与日志 gap 叠加 = 16px 轮次间距） |
| 交互 | 文本可选中（`user-select: text`）；无 hover 态；不做「编辑/重发」 |

用淡底而不是饱和蓝：整屏最重的颜色应留给「Agent 正在做什么」与「失败」，而不是用户的提问。

### 4.2 助手消息（`.entry.agent`）

| 项 | 规格 |
|---|---|
| 对齐 | 左对齐，占满内容宽（不加 `max-width` 上限，560px 时 41 个中文字符/行仍可读） |
| 容器 | **无背景、无边框、无圆角**（去卡片化），`padding: 0`（文本左边缘与工具组、文件卡片外边缘对齐） |
| 排版 | 由 Markdown 渲染承担层级，正文 13px/21px |
| 间距 | `margin-top: 8px`；同一轮内连续两条助手消息同样 8px |
| 错误态 | 文字 `--danger`，段首加 2px 宽的左边线（`border-left: 2px solid var(--danger); padding-left: 10px`）——唯一的「装饰」，用来区分「Agent 说的话」与「报错」 |

去卡片化后，面板只剩两种填充块（用户气泡、工具组），层级靠「填充 / 无填充」而非三层灰实现。

### 4.3 工具组（`.tool-group`）

折叠态（默认，任务结束后保持）：

| 项 | 规格 |
|---|---|
| 容器 | `background: var(--surface-2)`；`border: 1px solid var(--hairline)`；`border-radius: 10px`；`margin: 0`（间距交给日志 gap） |
| 摘要行 `.tool-group-head` | 高 30px，`padding: 0 8px`，`gap: 6px`，宽 100%，`text-align: left` |
| 前导状态 | 完成 = 10px 实心圆点（`border-radius: 50%`，`--muted`）；运行中 = 10px CSS 转圈（`border: 2px solid var(--muted); border-top-color: transparent; animation: spin .8s linear infinite`）；错误 = 10px 实心点 `--danger` |
| 标题 | `执行步骤 · N 步`，12px/18px，500，`--fg`，单行截断 |
| 元信息 | 耗时 11px/16px，`--muted-text`，`tabular-nums`，`margin-left: auto` |
| 折叠箭头 | 10px `--muted`，`⌃`/`⌄`，`flex: none` |
| hover | 整行底 `var(--panel)`，圆角 10px；`cursor: pointer` |
| 运行中 | 摘要行标题改为 `执行中 · N 步`，耗时用 `--accent`，随 250ms tick 跳动（保留现有本地计时机制） |

展开态（`.tool-group` 无 `.collapsed`）：

| 项 | 规格 |
|---|---|
| 主体 `.tool-group-body` | `padding: 2px 6px 6px`；行间距 2px |
| 工具行 `.tool-block` | 高 24px，`padding: 0 6px`，`gap: 6px`，12px/18px，`--muted-text`；`border-radius: 6px`；内容单行截断 |
| 行内文本 | `执行命令 · 60 ms`（保留现状文案格式，`durationMs` 由事件提供） |
| 原名 chip `.tool-chip` | 10px/14px 等宽，`padding: 0 4px`，`background: var(--panel)`，`border-radius: 4px`，`--muted-text`；窄档隐藏 |
| 行箭头 | 10px，`--muted`，`flex: none` |
| hover | `background: var(--panel)` |
| 明细 `.tool-detail` | `margin: 0 0 6px 16px`；`padding: 8px 10px`；`background: var(--code-bg)`；`border: 1px solid var(--hairline)`；`border-radius: 8px`；11px/17.6px 等宽；`white-space: pre`（**不再 pre-wrap**）；`overflow: auto`；`max-height: 240px`；`tabindex="0"`（可键盘滚动） |
| 折叠时 | `.tool-detail` 保持 `display: none` 但在 DOM 中（契约：verify 需要可读文本） |
| 分组上限 | 组主体不设 `max-height`（长任务靠折叠摘要行控制），可选方案见 §9 B3 |

对齐修正：助手正文、工具组外框、文件卡片三者的左边缘都等于 `--pad-x`（12px），用户气泡的右边缘也等于 `--pad-x`——这是本轮必须对齐的那一组。工具组**内部**的行再额外缩进 6px（总计 18px），缩进本身就是「这是旁支步骤」的层级信号，不与正文强行对齐。

### 4.4 文件卡片（`.entry.file` + `.file-card`）

| 项 | 规格 |
|---|---|
| 容器 | `.entry.file` 无内边距、无背景（样式全部落在按钮上）；卡片 `margin-top: 8px` |
| 按钮 | `min-height: 44px`；`padding: 8px 10px`；`border-radius: 10px`；`background: var(--panel)`；`border: 1px solid var(--hairline)`；`gap: 10px`；`text-align: left`；`width: 100%` |
| 扩展名块 | 18×18，`border-radius: 4px`，`background: var(--surface-2)`，9px/18px 等宽大写（`MD` / `TXT` / `XLSX`，取文件名最后一个 `.` 之后，超 4 字母截断） |
| 文件名 | 13px/18px，500，`--fg`，单行省略 |
| 动作文案 | `在 Finder 中显示`，11px/16px，`--muted-text`，`flex: none`；hover 时变 `--accent` |
| hover | 边框变 `var(--accent)`，底色不变（不加阴影） |
| 去掉 | 现有 📄 emoji（改为扩展名块，信息量更高且是单色） |

### 4.5 handoff（`.entry.handoff`）

| 项 | 规格 |
|---|---|
| 容器 | `padding: 8px 10px`；`border-radius: 10px`；`background: var(--warn-bg)`；`color: var(--warn-fg)`；`margin-top: 12px`；`display: flex; gap: 8px; align-items: flex-start` |
| 标签 | `需你接手`，11px/18px，600，`border: 1px solid currentcolor`，`border-radius: 4px`，`padding: 0 4px`，`flex: none` |
| 正文 | 13px/21px（同正文），去掉 `✋` |
| 说明 | 现有 `entry.text` 里已有完整中文文案，标签只是把「这是要你动手」提到最前，不加按钮（不扩功能） |

### 4.6 blocked（`.entry.blocked`）

| 项 | 规格 |
|---|---|
| 容器 | 同 handoff，底色 `light-dark(#fee2e2, #3a1414)`（对 `--danger` 分别为 5.30:1 / 5.88:1），字色 `--danger` |
| 标签 | `已拦截`，规格同 handoff 标签 |
| 正文 | 13px/21px，去掉 `🚫` |

### 4.7 结果行（`.entry.result`）

| 项 | 规格 |
|---|---|
| 对齐 | 居中，`align-self: center`，`margin-top: 12px` |
| 文字 | 11px/16px，`--muted-text`，`tabular-nums`，内容格式不变（`完成 · 140.2s · 74 次工具调用 · 2 个文件`，bench 依赖 `已停止|失败` 文本） |
| 容器 | 无底色、无圆角、无边框（去掉绿色胶囊） |
| 失败 | 文字变 `--danger`（仍无底） |
| 不加装饰 | 无底线、无横线、无底色：靠 12px 上间距 + 字号降一级 + 居中三重信号即可，避免「任务完成」看起来像一个可点控件 |

### 4.8 模式提示行（`.entry.mode`）

保持现状语义（切模式 / 加载历史时的系统提示）：居中，11px/16px，`--muted-text`，`margin-top: 12px`，无底色。

### 4.9 用户 vs 助手的区分手段（不加装饰）

1. **对齐**：用户右、助手左。
2. **填充**：用户淡 accent 底、助手无底。
3. **圆角**：用户 10px 且右下 4px；助手无圆角。
4. **间距**：轮次之间 16px，轮次内部 8px。
5. **字色**：两者都是 `--fg`（不靠降低助手对比度来区分，助手内容才是主体）。

不使用头像、角色名标签、时间戳（信息密度优先）。

## 5. Markdown 渲染规格

### 5.1 支持的元素子集

明确支持 9 类，其余降级（§5.6）。渲染器为自研 React 组件（建议新文件 `apps/desktop/src/renderer/src/Markdown.tsx`），**不引入第三方依赖，不使用 `dangerouslySetInnerHTML`**。

| 元素 | 语法 | 规格 |
|---|---|---|
| h1 | `# ` | 16px/22px，600，`margin: 16px 0 6px`（首块 `margin-top: 0`），行高 1.375 |
| h2 | `## ` | 14px/20px，600，`margin: 14px 0 6px` |
| h3 | `### ` | 13px/21px，600，`margin: 12px 0 4px` |
| 段落 | 空行分隔 | 13px/21px，`margin: 8px 0 0`（首块 0） |
| 无序列表 | `- ` / `* ` | `margin: 8px 0 0`；`padding-left: 18px`；`li` 13px/21px；`li + li` 间距 4px；`::marker` 颜色 `--muted` |
| 有序列表 | `1. ` | 同上，`<ol>` 起始值沿用文中的第一个数字 |
| 行内代码 | `` `x` `` | 12px/18px 等宽；`background: var(--code-bg)`；`border-radius: 4px`；`padding: 1px 4px`；`overflow-wrap: anywhere`（长标识符可折行） |
| 粗 / 斜体 | `**x**` / `*x*` `_x_` | 600 / `font-style: italic`；不改变字号与颜色 |
| 链接 | `[t](u)` | `color: var(--accent)`；`text-decoration: underline`；`text-underline-offset: 2px`；hover 时 `text-decoration-thickness: 2px` |
| 围栏代码块 | ```` ```lang ```` | 见 §5.3 |
| 引用 | `> ` | `margin: 8px 0 0`；`padding: 2px 0 2px 10px`；`border-left: 2px solid var(--hairline)`；文字 13px/21px，`--muted-text` |
| 分隔线 | `---`（≥3 个 `-`/`*`/`_` 独占一行） | `margin: 12px 0`；`border: 0`；`border-top: 1px solid var(--hairline)` |
| 表格（GFM） | 表头行 + `|---|` 分隔行 | 外层 `div.md-table { overflow-x: auto; margin: 8px 0 0; }`；`border-collapse: collapse`；12px/18px；`th/td { padding: 6px 8px; border: 1px solid var(--hairline); text-align: left; vertical-align: top; }`；`th { background: var(--surface-2); font-weight: 600; }`；单元格 `white-space: nowrap` 且 `max-width: 240px; overflow: hidden; text-overflow: ellipsis`（避免表格比面板宽太多） |

### 5.2 解析与渲染约定

- 逐行扫描分块：围栏代码块（``` 或 ~~~，闭合围栏需同字符且长度 ≥ 开头）、标题、分隔线、引用、列表、表格、段落。
- 行内先切最高优先级的 code span（`` ` ``），再 `**`，再 `*`/`_`，最后 `[..](..)`；纯函数、无状态、`useMemo` 按 `text` 缓存。
- 每个块渲染后追加一个 `{"\n"}` 文本节点：视觉上不占位（块级布局），但让 `.entry.agent` 的 `textContent` 保留换行，避免 bench 的 `reply()` 断言因跨块拼接而失配（见 §10）。
- 键：块与行内片段都用所在索引，消息一次性渲染后不再变化（无流式要求）。

### 5.3 代码块行为

| 项 | 决策 |
|---|---|
| 容器 | `<div class="md-code">`（`position: relative`）+ `<pre><code>` |
| 背景 / 边框 | `background: var(--code-bg)`；`border: 1px solid var(--hairline)`（深色下靠边框区分底与面板）；`border-radius: 8px` |
| 内边距 | `10px 12px` |
| 字体 | 12px/19.2px 等宽（`ui-monospace, SFMono-Regular, Menlo, monospace`） |
| 横向滚动 | `overflow-x: auto`；`white-space: pre`；`word-break: normal`；`tab-size: 2`；内层 `<code>` 不换行，超宽横向滚动 |
| 纵向滚动 | `max-height: min(240px, 45vh)`（窄档）/ `min(320px, 45vh)`（宽档）；`overflow-y: auto`；`overscroll-behavior: contain`（避免滚动链到日志区） |
| 行号 | **不要**。280px 下每行少 24px 可用宽度，而复制/阅读语义不需要行号 |
| 语言标签 | 围栏后的 `lang` 作为 `pre` 的 `data-lang`；若显示则在左上角以 11px `--muted-text` 展示（可选，见 §9），不显示时 `data-lang` 仅作语义保留 |
| 复制按钮 | **需要**。`position: absolute; top: 6px; right: 6px;` 22px 高，`padding: 0 6px`，`border-radius: 5px`，11px，`background: var(--panel)`，`border: 1px solid var(--hairline)`，默认 `opacity: 0`，`.md-code:hover` / `:focus-within` 时 `opacity: 1`；点击 `navigator.clipboard.writeText(code)`，按钮文案 `复制` → `已复制`（1.2s 后还原）；`aria-label="复制代码"` |
| 键盘 | `pre` 加 `tabindex="0"`，让横向/纵向滚动可用键盘完成 |
| 折叠 | 不做「展开全部代码」（不扩功能）；超出 `max-height` 就走内部滚动 |

### 5.4 链接行为

- 只允许 `http:` / `https:` / `mailto:`；其他协议（`javascript:`、`file:`、`data:`）一律按纯文本渲染，不产生 `<a>`。
- 点击：`preventDefault()` → `window.piBrowser.tabs.create()` 后 `window.piBrowser.tabs.navigate(url)`，在新标签打开，不劫持 Agent 正在操作的页面。
- 裸 URL（不在 `[]()` 内的 `https://…`）本轮不自动识别，只认标准链接语法 `[文字](url)`。

### 5.5 与现有 `.entry` 结构的关系

- Markdown 渲染结果必须整体位于 `.entry.agent`（或 `.entry.user`）元素**内部**，该类名与包裹关系不变（bench 用 `.entry.agent` 取最后一条回答）。
- `.entry` 上不再使用 `white-space: pre-wrap`（会破坏块级排版），改为 `.entry.agent` / `.entry.user` 内由块级元素控制；纯文本降级块使用 `.md-text { white-space: pre-wrap; }` 承载原本要保留的换行。
- `.entry.agent` / `.entry.user` 保持 `display: block`（不要用 flex/grid）：`§5.2` 为 `textContent` 追加的换行文本节点在块级容器里不产生可见高度，在 flex 容器里会变成匿名 flex 项。

### 5.6 不支持的语法如何降级

| 输入 | 降级 |
|---|---|
| 原始 HTML 标签（`<div>`、`<b>`） | 作为纯文本显示（React 默认转义，绝不解析） |
| 图片 `![alt](url)` | 渲染为链接，文字取 `alt`，`title` 为 url，不加载远端图片（隐私 + 布局稳定） |
| 任务列表 `- [ ]` / `- [x]` | 作为普通列表项，文本保留 `[ ]` |
| 嵌套列表（2 级以上） | 第 2 级用 `padding-left: 18px` 内的 16px 额外缩进，第 3 级起拍平到第 2 级 |
| 表格缺少分隔行 | 不识别为表格，按段落渲染 |
| 未闭合围栏 | 其后全部内容按代码块渲染到消息末尾 |
| 脚注、数学公式、`~~删除线~~`、HTML 表格 | 纯文本 |
| 超长无空格串（URL、路径、base64） | 正文 `overflow-wrap: anywhere`；代码块内横向滚动 |

## 6. 输入区设计

### 6.1 结构与层级

```
.agent-input          上沿 1px 细线，padding 12 / var(--pad-x) / 8
  input               36px，radius 10，占满剩余宽
  .send | .stop       36px，radius 8
.agent-bar            padding 0 var(--pad-x) 10
  .mode-switch       分段控件（24px）
  .agent-foot        模型 + token，右对齐（margin-left: auto）
```

| 元素 | 规格 |
|---|---|
| `input` | 高 36px；`padding: 0 12px`；`border-radius: 10px`；`border: 1px solid transparent`；`background: var(--panel)`；13px/20px；`color: var(--fg)`；`outline: none`（焦点用 ring，见下） |
| 占位符 | `::placeholder { color: var(--muted-text); opacity: 1; }`（不用默认的 0.54 透明度，否则对比度会跌到 3:1 以下） |
| 焦点态 | `border-color: var(--accent)`；`box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent)` |
| 占位文案 | 默认 `输入任务，让 Agent 去做`（实测 149px，280px 下可用 170px，不截断）；运行中 `执行中…可先写下来`（116px）；不再按模式切换出三种长句（旧文案实测 268px，必然截断；模式语义由状态栏控件承担） |
| `.send` | 36px；`padding: 0 14px`；`border-radius: 8px`；`background: var(--accent)`；`color: #fff`；13px/20px，500；文案 `发送` |
| `.send:disabled` | `background: var(--surface-2)`；`color: var(--muted-text)`；`border: 1px solid var(--hairline)`；`cursor: default`；无 hover（不用降低不透明度的蓝色块：白字会变成不可读的浅蓝） |
| `.stop` | 同尺寸；`background: var(--danger)`；`color: #fff`；文案 `停止`；hover 提亮 `color-mix(in srgb, var(--danger) 88%, #fff)` |
| 按钮 gap | 8px |
| 键盘 | Enter 发送（现状）。保持 `<input>` 元素，不换 `<textarea>`（bench 用 `fill(".agent-input input")`；自动增高见 §10 风险表） |

### 6.2 模型与 token（`.agent-foot`）

| 项 | 规格 |
|---|---|
| 位置 | `.agent-bar` 右端，`margin-left: auto` |
| 字体 | 11px/16px，`--muted-text`，`tabular-nums`，单行省略（`max-width: 60%`） |
| 结构 | 拆成两个 span：`.agent-model`（模型名，`title` 为「当前模型（设置页可改）」）与 `.agent-tokens`（`12.3k in / 0.8k out`）；窄档隐藏 `.agent-tokens` |
| 无数据时 | 只显示 `未配置模型`（现状文案），不显示 `0 in / 0 out` |

### 6.3 模式切换（`.mode-switch`）

| 项 | 规格 |
|---|---|
| 容器 | `display: flex; gap: 2px; padding: 2px; border-radius: 7px; background: var(--surface-2)`；无 `border-top` |
| 按钮 | 高 24px；`padding: 0 10px`；`border-radius: 5px`；12px/20px；`color: var(--muted-text)` |
| 选中（`.on`） | `background: var(--panel)`；`color: var(--fg)`；600；`box-shadow: 0 1px 2px rgba(0,0,0,.12)` |
| 选中且为本机 | 文字 `var(--warn-fg)`（深色下 `#fde68a`），底色不变——权限升级用字色提示，不再加第二块橙色 |
| 禁用（运行中） | 容器 `opacity: .5`；按钮 `cursor: default`；保留 `title="任务运行中不能切换模式"`（现状） |
| 保留 | `.mode-switch button` 两个按钮的类名与文案 `对话` / `本机`（bench 用 `:has-text('本机')`） |

### 6.4 运行中状态

- 输入框**保持可编辑**（现状已如此），占位改为 `执行中…可先写下来`；发送键替换为停止键。
- 页头状态文本 `执行中`（`--accent`）；工具组运行中显示转圈点 + 实时计时。
- 日志区 `aria-busy="true"`。
- 不做「运行中排队发送」（PRD 未含），本轮只做视觉与语义提示。

### 6.5 禁用与焦点

| 态 | 规格 |
|---|---|
| 页头图标禁用（运行时的「新对话」） | `opacity: .35`；`cursor: default`；保留 `title` |
| 悬停 / 按下反馈 | 所有按钮 hover 底色 `var(--surface-2)`（浅色） / `#2e2e33`（深色），150ms 过渡；模式切换与图标一致 |
| 焦点可见 | 全局 `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`；输入框用 ring（§6.1），不再叠加 outline |

### 6.6 空态

| 项 | 规格 |
|---|---|
| 容器 | `.agent-empty`：`padding: 24px 4px 0`（顶部 24 让引导与页头脱离）；`gap: 12px` |
| 正文 | 13px/21px，`--fg`；沿用现状按模式区分的两句文案（对话 / 本机各一句），不新增引导语 |
| chips | 高 28px；`padding: 0 12px`；`border-radius: 14px`；`border: 1px solid var(--hairline)`；12px/20px；`color: var(--fg)`；hover `background: var(--surface-2)`；`flex-wrap: wrap`；`gap: 8px` |
| 位置 | 顶部对齐（不垂直居中），避免小面板下出现「飞在半空」的引导 |

## 7. 滚动与边界

| 项 | 决策 |
|---|---|
| 日志底部留白 | `padding-bottom: 20px`（窄）/ `24px`（宽），配合输入区 `padding-top: 12px`，最后一行文字到输入框上沿的可视间距 ≥ 32px |
| 自动滚底时机 | 仅当更新前用户位于「距底部 ≤ 48px」时自动滚底；用户刚发出消息时无条件滚底 |
| 用户上滚不打断 | 用户滚离底部后停止自动滚动，也不弹「有新消息」；仅在运行中出现悬浮的「回到底部」按钮（28px 高胶囊，居中，距日志底 8px，`background: var(--panel)` + `border: 1px solid var(--hairline)` + 轻阴影，11px，`aria-label="回到底部"`），点击或滚回底部时消失 |
| 实现要点 | `onScroll` 记录 `atBottom`（`scrollHeight - scrollTop - clientHeight < 48`）；`useEffect([entries])` 内按 `atBottom` 决定是否 `scrollTo`；用 `requestAnimationFrame` 等一帧再滚，避免图片/代码块撑高后位置偏移 |
| 滚动链 | `.agent-log { overscroll-behavior: contain; }`，代码块同理，避免滚到头带动页面 |
| 长任务首屏 | 工具组默认折叠 → 一轮任务在首屏通常只占「用户气泡 + 若干 30px 摘要行 + 最终回答开头」，能读出「在做什么/做到哪」；滚动位置停在底部时，先看到最新回答，向上即是步骤摘要 |
| 滚动条 | 保持系统滚动条（不自定义宽度/颜色），与浏览器其他面板一致 |
| 搜索态 | 过滤后不再滚底（过滤结果就地显示），退出搜索恢复跟随底部 |

## 8. 可访问性

### 8.1 对比度（浅 / 深）

下表为本轮实际使用的色值对（脚本计算，非估计）。左为浅色、右为深色。

| 组合 | 比值 | 结论 |
|---|---|---|
| `--fg` / `--bg` | 16.12 / 14.94 | AAA |
| `--muted-text` / `--bg` | 4.80 / 6.41 | AA（11px 小字达标） |
| `--muted-text` / `--surface-2` | 4.93 / 5.88 | AA |
| `--muted-text` / `--panel` | 5.28 / 5.42 | AA |
| `--muted`（旧值，仅图标）/ `--bg` | 4.40 / 6.41 | 文字不可用，只做图标/细线（≥3:1） |
| `--accent` / `--panel` | 5.17 / 5.46 | AA（链接与焦点环） |
| `--warn-fg` / `--warn-bg` | 6.37 / 11.70 | AA / AAA |
| `--danger` / `--bg` | 5.89 / 5.94 | AA |
| `--fg` / `--user-bubble` | 15.83 / 12.61 | AAA |

规则：任何承载阅读的要素不得用 `--muted`；只用颜色传达状态时（如结果行失败）必须同时有文字（`失败`），色盲可辨；hover 与焦点态不得只靠颜色区分（焦点用 2px 环 + offset，不只变色）。

### 8.2 焦点与键盘

- 所有可点击元素有可见焦点环（`:focus-visible`，2px `--accent`，offset 2）。
- `.agent-log` 的 Tab 顺序：页头图标 → 搜索框 → 日志内按钮（工具组头、工具行、文件卡片）→ 输入框 → 发送/停止 → 模式切换。
- `.tool-detail`、`.md-code pre`、`.md-table` 滚动容器 `tabindex="0"`。
- Esc：关闭搜索条并清空过滤（现状仅开/关，补 Esc）。

### 8.3 语义与中文 aria-label

| 元素 | 属性 |
|---|---|
| 页头搜索 | `aria-label="搜索对话"`，`aria-pressed={searchOpen}` |
| 页头新对话 | `aria-label="新对话"` |
| 页头历史 | `aria-label="历史任务"` |
| 搜索框 | `aria-label="搜索对话内容"`；结果计数 `aria-live="polite"` |
| 工具组头 | `aria-expanded={open}`；`aria-controls` 指主体 id |
| 工具行 | `aria-expanded={expanded}` |
| 明细块 | `<pre class="tool-detail">` 加 `aria-label="工具参数与结果"`；不要给 `<pre>` 加 role（保持纯文本语义） |
| 文件卡片 | `aria-label="在 Finder 中显示 <文件名>"`，`title` 为完整路径 |
| 代码复制 | `aria-label="复制代码"` |
| 回到底部 | `aria-label="回到底部"` |
| 日志区 | `role="log"`，`aria-live="polite"`，`aria-relevant="additions"`；工具组内部 `aria-live="off"`（避免每 250ms 的计时刷屏） |
| 模式切换 | 容器 `role="group" aria-label="权限模式"`；按钮 `aria-pressed={mode === value}` |
| 发送 / 停止 | 文案即标签，保留 `title` 补充（`发送（Enter）` / `停止当前任务`） |

### 8.4 动效

- 转圈动画 0.8s linear infinite；`@media (prefers-reduced-motion: reduce)` 下 `animation: none` 并把 `border-top-color` 恢复为 `--muted`（显示为静态圆环），同时关掉 hover 过渡。

## 9. 落地清单

> 只列改动点，不写代码。全部落在渲染层；协议、主进程、其他面板不动。

### A 必做

| # | 文件 | 改动点 |
|---|---|---|
| A1 | `renderer/src/Markdown.tsx`（新建） | 导出 `Markdown({ text })`；`parseBlocks` / `parseInline` 纯函数；块级元素按 §5.1 输出；块后追加 `{"\n"}`；`useMemo` 缓存；链接走协议白名单与「新标签打开」 |
| A2 | `AgentPanel.tsx` | `kind === "agent"` 分支渲染 `<Markdown>`，外层仍是 `.entry.agent`；`kind === "user"` 同样走 `<Markdown>`，外层仍是 `.entry.user` |
| A3 | `AgentPanel.tsx` | 底部结构改为 `.agent-input`（输入 + 发送/停止，中文文案）与 `.agent-bar`（`.mode-switch` + `.agent-foot`）；`.agent-foot` 内部拆 `.agent-model` / `.agent-tokens` |
| A4 | `AgentPanel.tsx` | 页头：状态文本改中文（`未开始` / `当前页 · <title>` / `执行中`），去 `text-transform`；保留 `.badge-local` 但改紧凑样式；图标按钮加 `aria-label`，`＋` 换半角 `+` |
| A5 | `AgentPanel.tsx` | 工具组头/工具行：去掉 `◌/✓/⌄/⌃` 文本字形，改 CSS 圆点/转圈 + 10px 字符箭头；`.tool-detail` 加 `tabindex`；`.entry.handoff` / `.entry.blocked` 用 `需你接手` / `已拦截` 标签替换 emoji；`.entry.file` 用扩展名块替换 📄 |
| A6 | `AgentPanel.tsx` | 滚动：`atBottom` 跟踪 + 条件滚底 + 「回到底部」按钮；日志 `role="log"` / `aria-live` / `aria-busy` |
| A7 | `app.css` | `.sidebar` 定义 `--hairline / --surface-2 / --code-bg / --user-bubble / --muted-text / --danger / --warn-*` 与 `container-type`；`.agent` 定义 `--pad-x`；重写 `.agent* / .entry* / .tool-* / .mode-switch / .agent-bar / .md-*` 段（数值按 §3–§6）；不改其他面板选择器 |
| A8 | `HistoryDrawer.tsx` | 详情里的消息改用 `<Markdown>`（`entry.kind === "message"` / `handoff`）；文件卡片与面板同构（扩展名块） |
| A9 | 验证 | `pnpm typecheck` / `pnpm lint` / `pnpm build`；`bench.mjs` 16 项与改动前同水位；按 §1 的状态清单重截 280/560 两档对照 |

### B 可选 / 建议后续

| # | 内容 | 理由 |
|---|---|---|
| B1 | 历史抽屉把连续工具行用 `groupEntries` 聚合为「执行步骤」块 | 现状 74 行平铺（`08`），是抽屉里最大的可读性问题；与本轮面板改动同源，但抽屉不在本计划验收内 |
| B2 | 代码块左上角语言标签 | 语义有用，但会再占一行 280px 高度 |
| B3 | `.tool-group-body` 加 `max-height: 60vh` + 内部滚动 | 单组步骤极多时避免整块过长；等出现真实超长组再定 |
| B4 | 工具行 hover 显示「看截图」等等价物（无数据源） | 不做，避免暗示不存在的功能 |
| B5 | 表格单元格宽度自适应（按内容而非固定 240px） | 需要测量，先固定值 |

### C 明确不做

头像、角色名标签、时间戳、消息动作条（复制/重新生成）、分享导出、thinking 折叠、虚拟滚动、面板停靠、模式下拉、第三方 markdown 依赖、`dangerouslySetInnerHTML`。

## 10. 风险与取舍

| 风险 | 具体冲突 | 规避 |
|---|---|---|
| bench 读 `.entry.agent` 的文本 | Markdown 把一段话拆成多个元素，`textContent` 会丢掉块之间的换行，`reply()` 里跨行的断言可能失配 | 每块后追加 `{"\n"}` 文本节点（§5.2）；断言本身都是 `.includes()` / 单词级正则，中文短语不跨块时不受影响 |
| bench 读 `.entry.tool` 需含工具名 | 窄档把 `.tool-chip`（原名，如 `codemode`）`display: none` | `display: none` 仍保留在 DOM，`textContent` 可读；不要用条件渲染删除 chip |
| bench 的前导字形清洗 | `tools()` 用 `replace(/^[⚙◌✓]\s*/, …)`；把字形换成 CSS 圆点后该正则匹配不到 | 无副作用：正则不匹配即保留原文，工具名仍在；**不要**在行首插入其它可见文字 |
| `.tool-detail` 折叠时仍在 DOM | 明细块必须保留 `display: none`（不能用条件渲染） | 保持现有 `entry.expanded` 切换方式 |
| `.entry.result` 文本 | bench 断言 `已停止|失败` | 结果行只改样式，不改文案格式 |
| `.mode-switch button` 参与 bench 点击 | 容器从「两等分按钮」改为分段控件，仍必须是 `.mode-switch` 的 button | 类名、文案、DOM 层级（`.mode-switch` 仍在 `.sidebar` 内）保持不变；`.agent-bar` 只是包一层 |
| `.agent-input input` 被 bench `fill()` | 若换成 `<textarea>`（自动增高）选择器失效 | 本轮保持 `<input>`；需要自动增高时同步改 bench（本计划不做） |
| `.agent-input .stop` | bench 点击它停止任务 | 停止按钮必须仍是 `.agent-input` 的后代（中间可加 wrapper） |
| `.badge-local` 承担 bench 的分支判断 | 删除徽标会让 bench 每次都点「本机」（点是幂等，但失去意义） | 保留元素，只做紧凑化（11px、`flex: none`、`white-space: nowrap`） |
| `.entry.handoff` 计数 | `cross2` 断言 handoff > 0 | 保留类名，仅替换内部装饰 |
| `.entry.tool.running` | `stopkill` 等它出现 | 保留 running 类，仅换视觉 |
| 容器查询影响百分比高度 | `.sidebar` 加 `container-type: inline-size` 引入 inline-size 包含 | `.agent` 的 `height: 100%` 依赖 `.sidebar` 的确定高度（`top/bottom` 已定），验证两档截图 + 拖宽不变形；若有异常，退化为在 `.agent` 上加 `container-type` 并用 `--pad-x` 兜底 |
| 深色下淡色气泡/代码块对比 | `#232c44` 气泡与 `#1f1f23` 面板只差一档 | 深色下靠 `--hairline` 边框与 `--fg` 高对比文字保证可读；验收必须看深色（本轮因系统为浅色只做了模拟） |
| 表格与超长行在 280 下 | 表格比面板宽 | 外层横向滚动 + 单元格 `max-width` 截断；代码块横向滚动；正文 `overflow-wrap: anywhere` |
| 自研 parser 的边界 | 未闭合围栏、嵌套列表、表格误判 | 按 §5.6 明确降级；组件顶部注释写死支持的子集，不追 CommonMark |
| 复制按钮污染 `reply()` | 按钮文字 `复制` 进入 `.entry.agent` 文本 | 断言均为子串匹配，不受影响；若担心，按钮文字用 `aria-label` + 图标字形（推荐保留文字，可发现性更高） |

## 11. 待确认（见交付回复）

第 4、5 条是唯一的两个「纯视觉之外的小交互」（复制按钮、回到底部按钮），若希望本批严格只动样式，可降级为不做按钮（只保留横向滚动与滚动行为修正）。

1. 用户消息是否也走 Markdown（当前设计：是）。
2. 用户气泡配色：淡 accent 底（当前设计）vs 保留饱和蓝。
3. 结果行是否改为中性小字、无底色（当前设计）vs 保留绿色胶囊。
4. 代码块复制按钮与语言标签是否进本批（当前设计：复制按钮做，语言标签不做）。
5. 「回到底部」按钮与「上滚不打断」是否进本批（当前设计：做）。
