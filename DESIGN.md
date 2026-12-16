---
name: PI 浏览器 Design System
version: "2.12"
description: 克制、清晰、可访问的桌面浏览器与 Agent 工作区视觉系统。
colors:
  window:
    light: "#f4f4f5"
    dark: "#1f1f23"
  content:
    light: "#ffffff"
    dark: "#2c2c31"
  inset:
    light: "#eeeef1"
    dark: "#323234"
  chrome:
    light: "#dee1e6"
    dark: "#202124"
  toolbar:
    light: "#ffffff"
    dark: "#303134"
  text:
    light: "#18181b"
    dark: "#f4f4f5"
  text-secondary:
    light: "#62626b"
    dark: "#aaaab2"
  divider:
    light: "#e4e4e7"
    dark: "#414145"
  control-border:
    light: "#80808a"
    dark: "#82828d"
  accent-fill:
    light: "#2563eb"
    dark: "#60a5fa"
  accent-on-fill:
    light: "#ffffff"
    dark: "#0f172a"
  accent-text:
    light: "#1d4ed8"
    dark: "#60a5fa"
  brand-symbol: "#2563EB"
  brand-base: "#FAF7EF"
  success:
    light: "#166534"
    dark: "#86efac"
  warning:
    light: "#92400e"
    dark: "#fde68a"
  error:
    light: "#b91c1c"
    dark: "#fca5a5"
derived:
  hover: "color-mix(in srgb, var(--fg) 7%, var(--panel))"
  pressed: "color-mix(in srgb, var(--fg) 13%, var(--panel))"
  accent-soft: "color-mix(in srgb, var(--accent) 12%, var(--panel))"
typography:
  interface:
    fontFamily: system-ui
  code:
    fontFamily: monospace
  page-title:
    fontSize: 20px
    lineHeight: 28px
    fontWeight: 600
  section-title:
    fontSize: 16px
    lineHeight: 24px
    fontWeight: 600
  control:
    fontSize: 13px
    lineHeight: 20px
  reading-body:
    fontSize: 13px
    lineHeight: 21px
  chat-body:
    fontSize: 15px
    lineHeight: 26px
    paragraphGap: 8px
  auxiliary:
    fontSize: 12px
    lineHeight: 16px
  compact-meta:
    fontSize: 11px
spacing:
  unit: 4px
  scale: ["4px", "8px", "12px", "16px", "24px", "32px"]
  inline: "4–8px"
  control: "8–12px"
  section: "16–24px"
rounded:
  small-control: 6px
  control: 8px
  overlay: 12px
  pill: 9999px
borders:
  hairline: 1px
  focus: 2px
elevation:
  popover: "0 8px 24px light-dark(#18181b1f, #0006)"
icons:
  regular: 16px
  emphasized: 20px
  compact-inline: 14px
targets:
  minimum: "24 × 24px"
  toolbar: "28–32px"
  primary-control-height: "32–36px"
focus:
  width: 2px
  color: "{colors.accent-text}"
  compact-offset: -2px
  default-offset: 1px
motion:
  direct: 0ms
  micro: 120ms
  overlay-enter: 160ms
  overlay-exit: 120ms
  drawer-enter: 200ms
  drawer-exit: 160ms
  maximum: 240ms
  streaming: 0ms
  enter-easing: "cubic-bezier(0.16, 1, 0.3, 1)"
  exit-easing: "cubic-bezier(0.4, 0, 1, 1)"
components:
  button-primary:
    backgroundColor: "{colors.accent-fill}"
    textColor: "{colors.accent-on-fill}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "{targets.primary-control-height}"
  button-secondary:
    backgroundColor: "{colors.content}"
    textColor: "{colors.text}"
    border: "1px solid {colors.control-border}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "{targets.primary-control-height}"
  icon-button:
    backgroundColor: transparent
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.small-control}"
    target: "{targets.minimum}"
  text-input:
    backgroundColor: "{colors.content}"
    textColor: "{colors.text}"
    border: "1px solid {colors.control-border}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "{targets.primary-control-height}"
  menu:
    backgroundColor: "{colors.content}"
    textColor: "{colors.text}"
    border: "1px solid {colors.divider}"
    rounded: "{rounded.overlay}"
    elevation: "{elevation.popover}"
  list-row-selected:
    backgroundColor: "{derived.accent-soft}"
    textColor: "{colors.text}"
    rounded: "{rounded.small-control}"
  tool-detail:
    backgroundColor: "var(--agent-inset)"
    textColor: "var(--muted)"
    typography: "{typography.auxiliary}"
    rounded: "{rounded.control}"
  session-column:
    maxWidth: 50rem
    blockGap: 16px
    rowInset: 8px
  session-user-bubble:
    backgroundColor: "color-mix(in srgb, var(--agent-accent) 15%, transparent)"
    border: "0.5px solid color-mix(in srgb, var(--agent-accent) 10%, transparent)"
    textColor: "{colors.text}"
    typography: "{typography.chat-body}"
    rounded: 24px
    padding: "8px 12px"
    maxWidth: 600px
  session-meta-row:
    typography: "{typography.auxiliary}"
    textColor: "{colors.text-secondary}"
    gap: 4px
    marginBottom: 12px
  session-message-footer:
    typography: "{typography.auxiliary}"
    textColor: "{colors.text-secondary}"
    gap: 6px
    minHeight: 32px
    marginTop: 6px
  session-composer:
    rounded: 24px
    padding: "12px 4px 12px 12px"
    editorTypography: "14px / 24px"
    editorMinHeight: 50px
    toolbarHeight: 56px
    pillSize: 32px
  execution-node-toggle:
    backgroundColor: transparent
    hoverBackgroundColor: "var(--agent-hover)"
    textColor: "{colors.text-secondary}"
    titleColor: "{colors.text}"
    fontSize: 14px
    lineHeight: 16px
    rounded: "{rounded.pill}"
    height: 28px
    padding: "0 4px 0 8px"
    marginLeft: -8px
    gap: 2px
    width: "hug content"
  execution-node-body:
    backgroundColor: "var(--agent-inset)"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "{spacing.control}"
    margin: "8px 0"
  execution-node-command:
    textColor: "{colors.text-secondary}"
    typography: "{typography.code}"
    fontSize: 12px
    lineHeight: 16px
    marginBottom: 8px
    wrap: "pre-wrap + break-all"
  execution-node-output:
    textColor: "{colors.text}"
    typography: "{typography.code}"
    fontSize: 12px
    lineHeight: 20px
    maxHeight: 256px
    overflow: auto
    wrap: "pre-wrap + break-all"
    recentLines: 12
    recentChars: 2000
  execution-node-meta:
    textColor: "{colors.text}"
    typography: "{typography.auxiliary}"
    marginTop: 8px
  execution-turn-toggle:
    backgroundColor: transparent
    hoverBackgroundColor: "var(--agent-hover)"
    textColor: "{colors.text-secondary}"
    titleColor: "{colors.text}"
    fontSize: 14px
    lineHeight: 16px
    rounded: "{rounded.pill}"
    height: 28px
    padding: "0 4px 0 8px"
    marginLeft: -8px
    gap: 2px
    order: "title → chevron → duration"
    wrapperMarginBottom: 8px
  execution-rail:
    borderLeft: "1px solid color-mix(in srgb, var(--fg) 10%, transparent)"
    margin: "4px 0 4px 8px"
    paddingLeft: 12px
    gap: 4px
  execution-run-rail:
    maxHeight: 384px
    overflow: auto
    overscrollBehavior: contain
  deliverable-card:
    backgroundColor: "{colors.content}"
    textColor: "{colors.text}"
    border: "1px solid {colors.control-border}"
    rounded: "{rounded.overlay}"
    padding: "{spacing.control}"
---

# PI 浏览器 DESIGN.md

> 本文件是 PI 浏览器桌面自有界面的视觉与动效事实源。所有新增或修改桌面 UI 的开发必须同时阅读本文件与 [UI 与交互规范](docs/reference/ui-interaction-guidelines.md)：本文件定义界面看起来如何，后者定义界面如何行为、如何验证。
>
> 适用范围包括标签栏、地址栏、新标签页、Agent 面板、设置、历史、下载、菜单、弹层与权限提示；不覆盖第三方网页，不改变功能范围、快捷键或权限策略。本文是新实现和所改造部分的基线，不表示未触及的旧界面已经一次性重做。

## 1. 设计方向：克制的桌面工具

PI 浏览器的视觉辨识度来自**紧凑的中性桌面壳、清晰的蓝色操作体系、原生网页内容，以及可扫读的 Agent 工作区**，而不是品牌色铺满界面或营销页式装饰。

- **浏览器操作熟悉，Agent 工作区清晰。** 浏览器基础 UI 延续 Chrome 的操作习惯；Agent 面板突出「正在做什么、是否需要我、结果在哪」，不与网页争夺注意力。
- **用排版和留白建立层级。** 壳层使用中性色，正文与内容区使用清晰底色。一组操作通常只有一个主按钮，普通区域用细分隔线，浮层才使用轻阴影。
- **内容优先于容器。** 卡片只用于需要独立操作或分组的内容，例如交付物；不要把每条消息、每个设置项都装进卡片。
- **蓝色表达行动，不承担装饰。** 强调色用于主操作、链接、选中与焦点；成功、警告、错误只表达对应状态。
- **动效解释变化，不表演。** 高频操作优先速度、位置稳定和即时反馈，不用装饰动画增加等待。
- **状态真实可见。** 已点击、正在处理、已完成是不同状态；颜色、图标和动画必须配合真实状态文字，不能提前展示成功。

## 2. 变量与代码实现

- 新样式按语义复用 CSS 自定义属性。先检查 `apps/desktop/src/renderer/src/app.css` 的根变量和 `agent-panel.css` 的面板变量；语义和对比度符合要求就复用，否则在公共主题层补充，不在组件内各写一套固定值。
- 产品插件使用 `@pibrowser/plugin-sdk/theme.css` 提供的默认主题和公开的 `--pibrowser-tab-*` 覆盖变量，不依赖宿主私有 CSS 文件。
- 前置 YAML 是视觉决策的紧凑索引；正文说明使用条件。`components` 是默认原语，专用区域可以定义局部语义变量，但不得新增强调色相或绕过状态规则。
- 修改设计值时同步更新 YAML、相关说明和实现，不让组件私有值成为第二个事实源。面板基于对齐基线保留局部表面变量时，仍须遵守本文的语义、对比度和状态区分。
- 浅色、深色跟随系统。`LAYOUT` 管理的窗口几何不是间距 token，不能为了套用间距尺度而改变网页矩形契约。

## 3. 色彩与表面层级

### 3.1 表面分工

| 层级 | Token | 用途 | 不应承担 |
|---|---|---|---|
| 窗口底 | `colors.window` | 应用窗口与普通背景 | 输入框、浮层的独立表面 |
| 浏览器框 | `colors.chrome` / `colors.toolbar` | 标签栏、地址栏等高频浏览器框架 | Agent 正文、内容卡片 |
| 内容面 | `colors.content` | 输入、菜单、设置内容、交付物等可读或可操作表面 | 用阴影重复抬高同一内容 |
| 内嵌面 | `colors.inset` | 工具明细、代码、上下文和局部次级区域 | 主按钮或整页背景 |
| Agent 局部面 | `--agent-bg` / `--agent-surface` / `--agent-inset` | 对话背景、输入器与工具明细 | 另建一套全局颜色体系 |

- 层级优先来自**底色差、排版、留白和细分隔线**，不是每一层都加阴影。
- 同一组件最多落在一个主要表面上；不要同时叠加内容面、粗描边和浮层阴影。
- 网页内容是原生视图，不给网页区域套装饰性卡片、圆角或阴影。

### 3.2 文字、边界与状态色

- **正文与次要文字**分别用于主要信息和元信息；次要色不能降低到影响阅读。
- **装饰分隔线与必要控件边界**不是同一强度：分隔可以轻，必须靠边界辨认的输入框或控件要足够清晰。
- **强调填充、填充上的文字、强调文字与焦点**分别用于主按钮、选中标识、链接和焦点。正文链接还需要下划线或等效的非颜色提示。
- **成功、警告、错误**只表达对应语义，并搭配状态文字；使用彩色底时重新检查实际组合，而不是直接沿用文字色。

正常文字对比度至少 **4.5:1**；用于识别控件的边界、状态图标与焦点指示至少 **3:1**。按实际叠加后的底色验收默认、悬停、选中、焦点和深色状态，不能只验色表。

### 3.3 品牌资产与色彩预算

- 品牌符号使用电光蓝 `colors.brand-symbol`，Logo 底板使用米白 `colors.brand-base`；界面强调色使用 `colors.accent-*`，不另建第二套蓝色。
- 带米白底板的完整 Logo 只出现在新标签页中央、关于页和应用图标；同屏最多出现一次。
- 工具栏「对话」开关可使用无米白底板的蓝色品牌符号作为产品识别；它不是带底板的完整 Logo。其他发送键、状态点、链接等功能图形仍使用强调变量，不复用品牌图片或新增品牌色值。
- 米白底板不用作界面大面积背景；品牌蓝不额外制造渐变、投影或描边变体。需要软背景时使用 `--accent-soft` / `--agent-accent-soft`。
- 一个操作组通常只有一个强调填充主按钮。选中、焦点、链接同时出现时，按第 7 节的状态规则区分，不把整个区域都染成品牌蓝。

## 4. 排版与信息密度

### 4.1 字体角色

| Token | 用途 | 设计意图 |
|---|---|---|
| `typography.page-title` | 页面级标题 | 建立页面层级，不用于卡片标题 |
| `typography.section-title` | 设置分组、区块标题 | 与正文形成明确但不过度的层级 |
| `typography.control` | 按钮、输入、菜单、工具栏 | 保持桌面工具的紧凑和扫描效率 |
| `typography.reading-body` | Agent 正文、说明性内容 | 比控件略松弛，支持连续阅读 |
| `typography.chat-body` | 会话页的消息正文（用户气泡与助手正文） | 15px/26px、段距 8px，与参考实现一致，服务长文连续阅读 |
| `typography.auxiliary` | 时间、模型、说明、工具明细 | 降低层级但保持可读 |
| `typography.compact-meta` | 非关键紧凑元信息 | 不用于错误、关键状态或主操作 |
| `typography.code` | 代码和需要对齐的数字 | 保持字符与数字对齐 |

- 界面使用系统字体；代码和需要对齐的数字使用等宽字体。
- 层级优先通过字号、字重、颜色和位置建立，不为普通状态变化临时改变字重或字号。
- 同一区域不使用过多文字层级。主标题、正文和一种辅助信息通常已经足够。

### 4.2 密度与溢出

- 用容器宽度决定布局。窄面板先压缩留白、截断次要文字或收纳次级操作，不压缩主操作命中区。
- 长标题可以省略，但完整内容必须可查看；长链接可断行，代码和表格需要时在自身容器内横向滚动。
- 状态变化不得通过改变边框厚度、字重、字号或控件尺寸挤动相邻内容。
- 连续列表使用稳定行高和基线；图标、主文本和辅助文本按同一网格对齐，不逐行随意缩进。

## 5. 间距、形状与层级

- 间距使用 4px 基础尺度。行内、控件内部和区块分别采用对应范围；与窗口几何绑定的尺寸按 `LAYOUT` 契约处理。
- 小控件、普通控件、浮层或交付物分别使用对应圆角。全圆角保留给头像、简短徽标、地址栏等已经确立的形态，不作为所有控件的默认样式。
- 优先复用现有 SVG 图标。常规与强调图标使用对应尺寸；图标按钮必须有可访问名称，悬浮提示补充用途与快捷键，不用 emoji 或字符字形代替功能图标。
- 命中区不小于 `targets.minimum`；高频工具栏和主要按钮/输入框使用对应目标尺寸。
- 普通区域依靠底色、排版和细分隔线分组；只有浮层、模态和需要独立操作的内容使用 `elevation.popover` 或卡片容器。
- `elevation.popover` 是默认浮层层级，不通过增加阴影模糊、扩散或不透明度制造更多等级。普通内容卡片优先描边而不是浮层阴影。

## 6. 适配策略

### 6.1 Agent 侧栏

| 宽度 | 适配目标 |
|---|---|
| 280px | 紧凑模式：保留主操作与状态，模型/token 等次要信息可换到第二行；不允许关键控件横向溢出 |
| 360px | 默认模式：保持标准留白、消息宽度和底部操作布局 |
| 560px | 宽模式：把额外空间交给正文与工具明细，不按比例放大控件、图标或标题 |

- 改变宽度时保持输入、停止、主操作和当前阅读位置稳定。
- 先压缩留白，再收纳次要操作，最后才截断次要文字；不能以隐藏错误或权限信息换取整齐。

### 6.2 窗口与内容

- 水平/垂直标签布局、书签栏显隐和较窄窗口都使用相同语义 token 与命中区，不为每种布局创造新主题。
- 新标签页与侧栏共享 Agent 组件语言，但全页空间用于阅读和输入，不机械复制侧栏的窄列 paddings。
- 长中文、英文单词、URL、文件路径和模型名都必须有明确的换行、截断或滚动策略。
- 窗口几何变化与视觉过渡分开处理；原生网页矩形始终按 [UI 与交互规范](docs/reference/ui-interaction-guidelines.md)同步。

## 7. 组件视觉契约

这些规则定义视觉表达；键盘、焦点、异步和关闭行为见 [UI 与交互规范](docs/reference/ui-interaction-guidelines.md)。

### 7.1 状态矩阵

| 状态 | 视觉表达 | 必须避免 |
|---|---|---|
| 默认 | 使用组件对应表面、文字和边界 token | 为吸引注意无故增加阴影或高饱和底 |
| 悬停 | 使用 `derived.hover` 或局部等义变量；只改变局部表面 | 位移、缩放、布局抖动 |
| 按压 | 使用 `derived.pressed`，反馈立即 | 用延迟动画、位移或缩放代替按压色 |
| 键盘焦点 | 2px 强调焦点环；紧凑控件向内侧，一般控件向外侧，均不得裁切 | 用选中底代替焦点、直接移除 outline |
| 选中/展开 | 使用 `derived.accent-soft`、选中标识或明确文本，持续到状态结束 | 与悬停完全相同、只靠浅颜色区分 |
| 禁用 | 保留可辨认的文字/边界，并在附近说明原因 | 只降低透明度、让用户悬停寻找原因 |
| 处理中 | 保持原尺寸与位置，使用真实进度或处理中文本 | 伪造百分比、把可用停止入口伪装成禁用 |
| 成功 | 在实际确认后使用成功色与结果文字 | 仅凭请求已发送就展示成功 |
| 警告/错误 | 使用对应语义色、明确说明与恢复入口 | 只靠颜色或短暂提示 |

**焦点、选中与悬停是三个独立状态。** 焦点表示键盘当前位置，选中表示已生效选择，悬停表示指针预览；三者可以叠加，不能共用一套无法区分的底色。

### 7.2 按钮与操作

- 一组操作通常只设置一个主按钮；主按钮使用 `components.button-primary`，次级操作使用中性表面、清晰边界或文字表达。
- 图标按钮默认透明，悬停和按压再显示局部表面；危险操作使用错误语义，而不是品牌蓝。
- 主按钮、次级按钮和文字按钮的层级来自表面强度，不通过给所有按钮加粗描边区分。
- 处理中保留控件原有尺寸与位置；已有停止或取消能力时，不用视觉上的禁用掩盖真实可用状态。

### 7.3 输入、菜单与浮层

- 输入框使用 `components.text-input`；聚焦时增加焦点环，不以边框从 1px 变 2px 的方式挤动内容。
- 菜单、建议列表和小浮层就近锚定触发点，使用 `components.menu`，不以大面积遮罩替代局部选择。
- 菜单行默认透明，选中行使用 `components.list-row-selected`；当前键盘项、指针悬停项和已选择项必须能区分。
- 模态与抽屉要与普通内容面区分，但避免重阴影、厚描边和默认玻璃模糊。

### 7.4 列表、设置与空态

- 设置项、历史记录、下载记录等可扫描列表优先使用行、分隔线和分组标题，不逐行套卡片。
- 空状态、无匹配和加载失败必须具有不同的内容层级与下一步操作；错误不能只是一条短暂提示。
- 主要操作在长中文、URL、路径和窄窗口下保持可见；次要元信息先截断或换行。
- 空态插画或品牌标记只承担定位和下一步引导，不压过主操作，也不用于填充每个空白区域。

### 7.5 Agent 工作区

- 对话内容以可扫读正文为主，不把每条消息都做成卡片；用户、助手、工具明细和交付物通过排版、间距及必要表面区分。
- 展开的工具明细使用 `components.tool-detail` 与 `components.execution-node-body`（见 §7.6）；语义状态色只辅助真实状态文字，不替代交互规范定义的状态行为。
- 交付物可以使用 `components.deliverable-card`，其打开入口和上下文行为按交互规范实现。
- 代码、路径、工具名和需要对齐的数字使用等宽字体；正文不滥用等宽字体或 badge。
- 流式输出、日志追加和进度更新不逐 token、逐行或逐字节播放入场动画。
- **思考过程节点**（reasoning 模型）：模型的思考文本是一个独立的可折叠节点，位于对应回答的上方；开关复用执行节点的药丸形态（标题「思考过程」 · 箭头，最弱文字角色），展开后是最次要色 12px/20px 原样换行文本，封顶 256px 内部滚动。思考进行中展开显示（附「思考中…」状态），收口后自动收起；只展示真实模型事件里有的思考，非 reasoning 模型不渲染占位节点。
- **侧栏空会话建议**（2026-12-14 用户按 Tabbit 右侧 AI 面板对话模式参考图修订，随后以调试端口复测 DOM）：仅对话模式在输入器上方显示「总结 / 解释」两条建议行；每行依次是建议图标、短标题、单行省略的 prompt 预览和「荐」标，使用 30px 高胶囊面，行间距 10px，窄面板只截断预览。本机模式不渲染说明或建议区；两种模式都不显示额外空态说明。没有真实推荐轮换能力时不显示「换一换」。
- **右侧 AI 面板中性色**（2026-12-14，Tabbit 2.0.47 调试端口 DOM / 计算样式 / 实际 hover / 截图像素联合取证）：浅深面板底色为 `#f4f4f6 / #343434`，输入器为 `#fff / #3f3f3f`，弹出层为 `#fff / #2e2e2e`。列表、引用与模型 hover 为 5% 黑 / 7% 白，工具按钮 hover 为 6% 黑/白；推荐行默认 5% 黑 / 7% 白，hover 用 97% 默认填充 + 3% 黑/白；工具输出等通用内嵌面独立保持 5%。正文 80% 前景、次要文字 50%、建议标题 100% / 90%、prompt 预览 65% / 60%、占位符 35%。深色 `#343434` 是透明 webview 与原生底合成后的截图像素，不误用仅为中间变量的 `--background: #232324`。PIB 的 `--agent-accent`、选中药丸、发送按钮、用户气泡及成功/警告/危险色不跟随 Tabbit 改色。
- **侧栏历史弹层**（2026-12-15 用户按 Tabbit 参考图确认）：依次显示「与当前页面相关对话」（页面图标）与「全部对话」（对话图标）两个可折叠分组；相关组为空时显示「暂无历史」，组间保留细分隔线。相关项也会出现在全部组；行只显示标题与相对时间，不使用完成、失败、警告或运行中状态点（2026-12-15 Tabbit 2.0.50 DOM 确认无圆点或伪元素）。既有行动作保留，不再叠加收藏/日期分组。新标签页历史栏保留原有分组。历史行高 32px、圆角统一 12px（新标签页列与侧栏浮层同值；2026-12-16 实测，B-044）。

### 7.6 执行步骤树（执行节点）

一次任务的过程是一个可逐层展开的树，回合行在最外层，每一层默认折叠、展开后才渲染下一层：

| 层级 | 形态 | 内容 |
|---|---|---|
| 回合行 | `components.execution-turn-toggle`：药丸开关，**无行首图标**，顺序为标题「执行步骤」→ 箭头 → 耗时（`用时 9 分 13 秒`，等宽数字、最弱文字角色）；外层下边距 8px | 这一轮做了多少事、花了多久 |
| 阶段行 | 药丸开关：类别图标 + 一句摘要（「浏览了网页」「运行了命令」「读取了文件」「修改了文件」「搜索了网页」）+ 状态 | 这一段在做什么；摘要只来自本段步骤的真实类型 |
| 同类聚合行 | 药丸开关：工具图标 + `名称 ×N`；**只在同一工具连续调用多次时出现**，单次调用直接显示节点 | 重复操作收成一行 |
| 命令节点 | 见下表 | 一次调用的命令、返回与退出码 |

- **容器与竖线**：阶段与聚合的子级都挂在 `components.execution-rail` 上（左侧 1px 竖线、10% 前景色、左缩进 12px、子项间距 4px）；同类聚合的容器额外使用 `components.execution-run-rail`，封顶 384px 并在自身内滚动，不把长任务撑出面板。
- **折叠即不渲染**：折叠的层级不渲染子级，所以收起后只剩一行 28px 的开关。
- **不套卡片阴影**；除回合行外每层开关都带行首图标，图标、箭头与文字共用 `currentColor`。

命令节点展开后是**一个内嵌面块**，块内自上而下固定三段——命令内容、命令返回、退出码：

| 部位 | 契约 | 视觉意图 |
|---|---|---|
| 开关行 | `components.execution-node-toggle`：药丸按钮，宽度随内容收缩，行首 `icons.compact-inline` 线性图标（按调用类型选终端/文件/地球/搜索等，未知用通用页面图标），随后是标题、状态、耗时；箭头在行尾，展开时旋转 180° | 一行读懂「做了什么、什么状态、多久」，悬停与焦点只改局部表面 |
| 标题 | 正文色、单行截断 | 主要信息；完整内容可由悬浮提示查看 |
| 状态与耗时 | 次要色；耗时使用等宽数字 | 元信息不与标题争层级；耗时跳动不改变行高 |
| 节点块 | `components.execution-node-body` | 与对话背景只差一层底色，不叠加描边与阴影 |
| 命令内容 | `components.execution-node-command` | 完整换行展示，不设高度上限；次要色表明它是「输入」 |
| 命令返回 | `components.execution-node-output` | 正文色；**默认只显示最近一段**（最后 12 行且不超过 2000 字符），完整输出同样封顶并在自身内滚动 |
| 展开更多输出 | 文字按钮，下划线，12px | 只在返回长于「最近一段」时出现；展开后显示完整输出，按钮文案变为「仅显示最近输出」 |
| 退出码 | `components.execution-node-meta` | 工具真实报告时才出现；没有退出码的工具不显示占位 |

- 原始工具名不占视觉层级：放在开关的悬浮提示与数据属性里，保证可核对而不打断扫读。
- **步骤行与回合行、阶段行同款**（2026-12-14 三次修订，Tabbit 2.0.50 调试端口实测）：阶段内的聚合行与命令节点药丸与回合行同款——28px 高、14px 字号、999px 圆角、内边距 0 4px 0 8px，默认透明，悬停与键盘焦点时用面板通用悬停色（`--agent-hover`，浅色 5% 黑 / 深色 7% 白，Tabbit 实测 rgba(255,255,255,0.07)），标题色同阶段行；重复调用下的步骤列表带 1px 左轨（`--agent-line`，Tabbit 实测 border-l 10%）与 12px 左内边距。2.0.47 时记录的 26px/11px/60px 暖色常驻胶囊与 2.0.45 的无左轨形态均已作废，以 2.0.50 为准，原 `--agent-step-tint` 变量已删除。
- **回执不占步骤树节点**（2026-12-14 修订，B-038，Tabbit 实测步骤树无回执行）：浏览器回执的状态只落在回执步骤行（状态词与圆点），阶段头的状态词只有执行中与已完成，不在树内渲染「浏览器任务 · 完成」行；游离在树外的回执仍以安静行呈现（ADR 0022 收敛保留的安静形态不变）。
- **步骤问题只在步骤行出现一次**（2026-12-16 修订，PRD §10 第 56 项）：步骤失败与结果未确认只在对应步骤行显示（状态词「失败」「结果待核对」「未收到完成结果」），回合行与阶段行不重复标「有失败」「结果未确认」「结果未记录」，回合行状态词只有执行中；含此类步骤的阶段行不显示状态词；失败步骤行不做红色强调，标题、状态、耗时与回执圆点均用常规色。
- 状态用文字表达（执行中 / 已完成 / 失败 / 结果待核对 / 未收到完成结果）；语义色可以辅助，但不作为唯一区分。
- 节点的图标、箭头与文字共用 `currentColor`，不引入第二套颜色。

### 7.7 会话页（新标签页会话视图）

新标签页有消息后就是会话页。它没有页头，页面的全部操作收在左侧可折叠侧栏里：

| 部位 | 契约 | 视觉意图 |
|---|---|---|
| 侧栏开关 | 左上角 32×32 圆角 10px 的图标按钮，距边 8px；侧栏展开后由侧栏头部的「收起侧边栏」接管 | 页面上只留一个入口，不把工具栏压在内容上 |
| 侧栏头部 | 承载会话自身操作（新对话、搜索对话）与收起 | 操作跟着列表走，而不是跟着内容走 |
| 会话列 | `max-width: 50rem` 居中；滚动容器上内边距 16px、消息级块间距 16px、回合内节点间距 8px（2026-12-14 修订：回合＝一条 Tabbit 助手消息，节点包裹层 `my-2` 坍缩为 8px，CDP 实测）；每个块左右各 8px 行内缩进 | 消息之间一条稳定的阅读轨，回合内过程节点收紧不散架 |
| 用户行 | 右对齐的列：气泡（圆角 24px、内边距 8px 12px、强调色 15% 底 + 同色 10% 的 0.5px 描边、`typography.chat-body`、最大 600px），下面一行元信息（时间 + 图标按钮，12px/16px，下边距 12px） | 用户的话是一个轻量填充块，元信息不与内容争层级 |
| 助手行 | 执行步骤回合行 → 正文（`typography.chat-body`，段距 8px）→ 底部动作条；回合内节点间距 8px（见会话列） | 过程、内容、动作自上而下分层 |
| 底部动作条 | 最小高 32px、上边距 6px、间隙 6px：复制、模型下拉（图标 + 箭头，模型名在悬浮提示与菜单里）、分叉，最后是时间 | 动作是图标级的，元信息是时间级的 |
| 输入器 | 圆角 24px 的框架；输入卡内顶部的页面附着 chip（全宽 tint 行：favicon/页图标 + 截断标题 + 右侧 link 图标，距卡边 6px，圆角 8/8/6/6）；输入卡正上方卡外的项目附着条（透明底、6px 间距，未选时「选择项目」前景全色入口，已选时 28px 胶囊 chip + 取消关联按钮）；输入区上内边距 12px、左右 12px/4px，编辑区 14px/24px、最小高 50px；工具条高 56px，左侧为 @ 引用与模式药丸组，右侧为模型、token 表与 32px 圆形发送 | 一个完整的输入面板，页面附着在卡内顶部、项目附着在输入卡上方卡外，按钮都是药丸 |

- **不展示没有真实能力的入口**：参考实现里的妙招、连接器、定时任务、AI 资产、收藏、分享与云端任务在 PI 浏览器没有对应能力，不做占位入口。
- **模式药丸**：会话页用图标药丸标明本会话下一条任务将执行的模式（两个互斥的按下按钮）；任务运行中或状态未就绪时保持可聚焦并说明原因（「任务运行中不能切换模式」），不另加「已锁定」标签。任务空闲时切换即时改写当前会话的 sticky 模式，并同步更新之后新会话的默认值（ADR 0020 决策 2，2026-12-15 修订）。
- **共享工具条**：新标签空态、会话页与普通侧栏使用相同的控件顺序、药丸形态和 32px 发送/停止按钮；280px 时模型/token 移到第二行，不通过隐藏控件解决拥挤。项目入口不在本工具条，见下条。
- **引用弹层**（2026-12-16 修订，B-043）：`@` 弹层锚定输入卡 padding box、左右与卡对齐、距卡 6px，优先向上展开；下方可用空间大于上方时翻转到卡下方，并用内联 `max-height` 钳制在可视区内（96–280px，长列表在弹层内滚动），窗口 resize 时重算，新标签页空态不得顶部裁切标题行或首行。行高 34px、圆角 10px、14px 字号，无搜索框与范围页签。
- **项目附着条**（2026-12-12 修订）：项目选择不在工具条里，而是附着在输入卡正上方、卡之外的透明条（Tabbit 2.0.47 CDP 实测：taskBar 为 absolute 定位、各级背景透明，位于输入卡上方 6px），**仅本机模式显示**（Tabbit 对话/云端任务模式不渲染此行，2026-12-12 实测；PIB 用 CSS 隐藏保持注册表引导挂载，对话会话仍携带已绑定项目）——未选时显示 folder 图标 +「选择项目」入口（28px 高、999px 圆角、13px/20px 前景全色文本、14px 图标），已选时为同规格胶囊 chip（超长截断）；悬停 chip 时左侧的 folder 图标淡出、同位的 ×（24×28，中心与图标中心重合）淡入，移开即恢复；点 chip 换项目，点 × 解除关联，键盘路径走菜单里的「不关联项目」。卡的边框只包住编辑器与工具条，不包项目条。
- **页面附着 chip**（2026-12-12 修订，Tabbit 侧边面板 CDP 实测；2026-12-13 补齐能力）：活动标签页附着在**输入卡内部顶部**的全宽 tint 行（距卡边 6px、高 28、圆角 8/8/6/6，底色映射 `--agent-inset`——Tabbit 深色实测 5% 白叠加，与回执卡 B-008 同款映射），内容只有 favicon（无则页图标回退）+ 截断页标题，URL 不占版面只进 tooltip；全模式渲染（项目条的门控不适用于它）。右侧 link 按钮是隐式页面授权的开关（B-020，对齐 Tabbit connected/disconnected 行）：仅**本机模式渲染**——只有本机任务借入源页并携带 sourcePage 元数据，chat 的页面上下文由代理只读工具自己发现、无授权可撤（与 Tabbit 全模式渲染按钮的差异，已在此记录）；点「取消引用」后整行半透明、标题转 muted 色、按钮变「恢复引用」，再点复原；切活动标签页即复位（新页面重新授权）；断开后发送的下一条 prompt 不携带该页上下文（不传 sourcePage 元数据、本机任务不借入源标签页，`sourceDetached` 契约）。
- **时间**：元信息行的时间写为「今天 21:38 / 昨天 09:05 / 3月2日 21:38」，属于这一轮的真实时间，回放时取该轮开始时间。
- **会话流对齐 Tabbit，不特有保留 PI 浏览器形态**（2026-12-12 修订，ADR 0022）：浏览器回执只呈现一行状态药丸（状态文字与色点承载完成/失败/待核对/已结束），错误码、结果摘要与恢复细节只留在会话日志的任务回执里，不渲染进会话 UI；结果行收敛为完成 / 已暂停生成 / 失败三态并只保留耗时（2026-12-14 用户拍板，PRD §10 第 49 项，已完成；不再删除独立行），接管/拒绝态由「需你接手」行与阶段状态文字承载；回合元信息行与当前页条按 exec plan 分轮对齐退场；接管/拒绝提示保留——它是权限边界交互（ADR 0005/0018），不是展示形态。

### 7.8 粘贴图片行内 chip（输入器；2026-12-14 修订，B-003 反转旧附件卡决策）

粘贴位图后，图片以**编辑器文本流内的行内原子 chip** 出现在光标处（与引用/页面 chip 同机制：Lexical `ImageChipNode`，光标整体跨过、Backspace 整体删除），不再是文字上方的附件卡，视觉契约：

| 部位 | 契约 | 视觉意图 |
|---|---|---|
| 图片 chip | 文本流内行内胶囊：18×18 圆角 2px 缩略图 + 14px/500 文件名（高 24px，label 上限 12rem 超长省略）；透明底，文字色走 `--agent-accent`，底衬走 `--agent-inset`，无硬编码色 | 与引用 chip 同形态，图片是输入内容的一部分 |
| 移除控件 | 悬停门控淡入淡出（opacity + pointer-events 过渡）；仅悬停或聚焦时可见 | 草稿期可整体删除，不占用常驻版面 |
| 悬停预览 | 浮层展示原图完整分辨率，chip 上方优先、无空间落到下方 | 快速确认粘贴内容，不遮挡输入区 |
| 结果行回声 | 发送后用户气泡内的图片仍是行内小 chip（缩略图 + 文件名），悬停按原尺寸预览；草稿 chip 与回声 chip 同为行内形态 | 草稿与回声形态一致，均为记录的一部分 |

### 7.9 标签条任务标签页（标签页；B-034，Tabbit 对齐，2026-12-15 改版）

任务浏览器新开或收养的标签页按会话归入任务组，默认横条与竖栏都以一个「任务标签页」打头呈现，成员紧随其后：

| 部位 | 契约 | 视觉意图 |
|---|---|---|
| 任务标签页 | 与普通标签同一盒、同一悬停与分隔线（横条 34px 高、圆角 10px 10px 0 0；竖栏同行高与圆角），12px 文字、muted 色；内容 = 8px 圆点（`--tab-task-dot`，默认 #b28f67，`--pibrowser-tab-task-dot` 可覆盖，占 16px favicon 槽位）+ 组名「任务：<会话名>」（由宿主给出，超长省略）+ 折叠箭头（占关闭按钮槽位，仅悬停或聚焦时显示，收起时 chevron-right、展开时 chevron-left）；它不是真实标签，无 id，不能激活、关闭或拖动 | 任务读作一枚普通标签，成员读作紧随其后的普通标签；桃色圆点承载任务组身份 |
| 窄宽 | 横条任务标签页内容宽不足 68px 时隐藏组名，只留圆点与绝对定位的箭头（最小宽 48px）；竖栏不做窄宽分支 | 与普通标签「以标题换关闭按钮」的规则一致，箭头不溢出到相邻标签 |
| 折叠 | 点任务标签页折叠，成员标签从条上隐藏；再点展开；键盘 Enter / 空格同样折叠（输入法合成中不触发） | 条面在多任务下仍可扫读 |
| 组首页入口 | 组首页是内部页 `pibrowser://task-group/<id>`，入口在成员标签的右键菜单「Open Task Group Home」（仅会话自己的任务页可见）与 SDK `tabs.openGroup`；点击任务标签页只折叠，不开页 | 组是一等对象，可从成员页总览与收纳；入口不抢占 strip 点击 |
| 边界 | 会话自身与被认领的用户标签页不入组；条是拖拽区，任务标签页恢复点击（`no-drag`） | 任务归属清晰，不劫持窗口手势 |
| 多标签溢出 | 标签列表位于 `.tabstrip-list` 横向滚动容器内（隐藏滚动条）；外层 `.tabstrip` 设 `min-width:0; overflow:hidden`，`+` 按钮留在滚动容器外恒定可见；激活标签变化时自动调整 `scrollLeft` 将其滚入可视区；双击空白新建同时绑到 header 与列表（2026-12-16，B-042） | 标签再多也不撑宽壳文档、不挤掉新建入口；当前标签始终可读 |
| Agent 操作中 | 任务正在操作（借入或自建）的标签页：标签盒上叠一层软强调光带（`--tab-operating` 令牌，`::before`、`z-index:-1`、圆角继承、宽为标签一半），以 1.45s 线性循环自左向右扫过（从左缘外进入、右缘外离开，每轮一次完整过扫）；浅色下光带权重与 `--tab-accent-soft` 一致（强调色 12%），深色下加重至强调色 30%（12% 在深色面板上几乎不可辨）；光带不改变标签自身的 hover/active 背景与分隔线；任务标签页的圆点在任一成员被操作时同步呼吸（同 1.45s 周期）；任务释放（轮次结束、用户收回、认领归还）后光带与圆点动画立即消失，恢复默认样式；`prefers-reduced-motion: reduce` 时光带改为静态着色、圆点常亮（无动画，状态仍可辨）；可访问名称追加「Agent 正在操作」 | Agent 正在操作哪个页面一眼可辨；扫过是真实进行中状态，停止即恢复 |

## 8. 动效

前置 YAML 的时长是**过渡历时**，不是人为等待。首个按压、选中或处理中反馈应在下一次可绘制时出现，正常负载下目标不超过 **100ms**；事件处理、焦点和业务状态不能等待动画结束。

| 场景 | 默认表现 |
|---|---|
| 直控操作：按键、拖拽、选区、输入、切换标签内容 | 立即生效；拖拽跟手，不对真实网页做切场动画 |
| 微反馈：悬停、按压、选中、收藏图标 | 局部颜色或透明度过渡；焦点环即时，不平移、放大或抖动整个按钮 |
| 小浮层、折叠明细、局部状态替换 | 透明度配合可选的 4–8px 方向性位移；不压扁内容或导致长列表跳动 |
| 壳内抽屉、面板或设置内容切换 | 先让布局与目标区域到位，再淡入或最多移动 12px；无正当理由不超过最大时长 |
| Agent 输出、日志和进度 | 同一条消息持续更新，不逐项做入场动画 |

- 入场、离场使用前置 YAML 的曲线；颜色反馈可使用 `ease-out`。优先 CSS 过渡和关键帧，避免 `transition: all`、过冲回弹和大范围实时模糊。
- 折叠开关的箭头旋转属于微反馈：200ms 内完成，减少动态效果时不过渡，展开状态与可点击性不变。
- 循环动画只允许用于真实进行中的指示，不得作为常态装饰；加载指示必须有对应业务状态。唯一例外是新标签页空态的品牌标记：它是无光晕、无投影的裸 Logo，空闲时循环跳动并旋转，用户在页面任意位置第一次按键或按压后，用 640ms 缓动回到原位并停止，本标签页内不再重新开始；减少动态效果时保持静止。
- 位移与入退场优先使用 `transform` / `opacity`。影响网页矩形的真实尺寸调整必须遵守 Electron 布局契约，不能只在渲染端给侧栏宽度加过渡。
- 连续开关或快速切换以最后一次操作为准。正在退出的层立即退出命中与键盘焦点；失去焦点、取消或卸载时正确清理，不只依赖 `transitionend`。
- 遵守 `prefers-reduced-motion: reduce`：关闭位移、缩放、平滑滚动和循环装饰；加载动画可替换为静态图标加文字。减少动态效果后，业务状态、键盘行为、焦点和可读进度保持一致。

## 9. Do's and Don'ts

### Do

- 复用语义变量、现有组件和图标，并为浅色、深色及实际叠加状态验收。
- 让内容、主操作和真实状态成为视觉层级的主角。
- 区分焦点、选中、悬停、禁用和处理中，并允许状态合理叠加。
- 在窄面板中优先保留主操作、焦点和命中区。
- 用短而可中断的反馈解释局部变化，同时支持减少动态效果。
- 为每个新组件定义默认、悬停、焦点、选中、禁用、处理和错误中适用的状态。

### Don't

- 不在单个组件中新增未经公共主题层确认的颜色、字体、圆角或间距体系。
- 不大面积使用高饱和色、重阴影、厚描边、玻璃模糊或品牌渐变。
- 不把每条消息、每个设置项或每个列表行都卡片化。
- 不用颜色、图标、动画或短暂提示代替关键状态文字。
- 不用同一种强调底同时表示悬停、键盘焦点和已选项。
- 不用动画延迟业务状态，不为装饰效果牺牲滚动、输入、焦点或网页几何稳定性。

## 10. 规范边界

- 交互、键盘、焦点、异步恢复、可访问性交互和验收清单：[UI 与交互规范](docs/reference/ui-interaction-guidelines.md)。
- Electron 原生网页视图、窗口几何和实现边界：[UI 与交互规范](docs/reference/ui-interaction-guidelines.md)及[源码地图](ARCHITECTURE.md)。
- 本文件不取代具体功能的行为验收，也不授权新增产品能力或改变既定权限策略。

## 更新记录

| 日期 | 版本 | 变更内容 |
|---|---|---|
| 2026-12-08 | v1.0 | 从现行 UI 与交互规范提炼 PI 浏览器自有视觉与动效事实源，建立语义 token、组件视觉契约及开发入口；不改变既有视觉方向。 |
| 2026-12-08 | v1.1 | 保持品牌主色与蓝色强调阶不变；参考优秀桌面工具规范，补充表面层级、派生状态、组件原语、焦点/选中/悬停矩阵、浮层层级与分宽度适配规则。 |
| 2026-12-08 | v1.2 | 新增 §7.6 执行节点（命令块）视觉契约与对应组件原语：药丸开关行（图标 + 标题 + 状态 + 耗时 + 旋转箭头）、单一内嵌面块内的命令内容 / 封顶返回 + 展开更多输出 / 退出码；补充 `icons.compact-inline` 与箭头微反馈时长。 |
| 2026-12-08 | v1.3 | 按参考实现实测校正 §7.6：开关行宽度随内容收缩（28px 高、14/16 文字、2px 间隙、左移 8px 对齐文本列），节点块圆角 8px，命令 12/16、返回 12/20 且均 `break-all`；返回默认只显示最近一段（最后 12 行、不超过 2000 字符），完整输出同样封顶 256px 内部滚动，按钮文案为「展开更多输出 / 仅显示最近输出」。 |
| 2026-12-08 | v1.4 | §7.6 扩展为执行步骤树：回合行（无图标、标题 → 箭头 → `用时 …`）、阶段行（类别图标 + 摘要 + 状态）、同类聚合行（`名称 ×N`，仅重复时出现，容器封顶 384px 内部滚动）与命令节点四层；补充竖线容器与折叠不渲染子级的规则。 |
| 2026-12-09 | v1.5 | 新增 §7.7 会话页：去掉页头、侧栏开关与侧栏内操作、50rem 会话列、用户气泡与元信息行、助手正文 15px/26px 与底部图标动作条、24px 圆角输入器与药丸工具条；新增 `typography.chat-body`。 |
| 2026-12-11 | v1.6 | 新增 §7.8 粘贴图片附件卡：输入框上方整行附件卡（26px 缩略图 + 文件名 + 卡内移除控件与 256px 悬停预览），与用户气泡内的行内回声 chip 区分为两种形态。 |
| 2026-12-12 | v1.7 | §8 为新标签页空态品牌标记增加循环动画例外：去掉椭圆光晕与投影，只保留裸 Logo；空闲时跳动并旋转，用户第一次按键或按压后 640ms 缓动回位并停止。 |
| 2026-12-12 | v1.8 | 产品名与代码标识统一：文档标题与正文中的旧代号改为 PI 浏览器，主题覆盖变量改为 `--pibrowser-tab-*`；不改变任何视觉或动效结论。 |
| 2026-12-12 | v1.9 | §7.5 新增思考过程节点（reasoning 模型）：回答上方独立可折叠节点，开关复用执行节点药丸形态，展开为次要色 12/20 原样换行、封顶 256px 内部滚动；思考中展开、收口后自动收起；只展示真实模型事件里的思考。 |
| 2026-12-12 | v2.0 | §7.7 输入器项目选择改为头部条形态：项目入口从工具条移入输入卡内部、编辑器正上方——未选时「选择项目」静默入口，已选时 28px 胶囊 chip（999px 圆角、13px/20px、14px folder 图标、截断）+ 24×28 取消关联按钮；工具条左列不再含项目。 |
| 2026-12-12 | v2.1 | §7.7 修正项目条容器归属（Tabbit 2.0.47 CDP 实测）：附着条在输入卡正上方**卡外**（透明底、6px 间距，卡边框只包编辑器与工具条），不在卡内；未选态为前景全色入口（Tabbit 深色实测为白字，浅色主题映射前景色）；间距用 `--composer-gap` 变量抵消，空态 30/20px 网格间距下仍保持 6px。 |
| 2026-12-12 | v2.2 | §7.7 取消关联交互对齐 Tabbit 实测：已选 chip 悬停时左侧 folder 图标淡出、同位 ×（24×28）淡入，移开恢复；非右侧常驻按钮。键盘解除关联走菜单「不关联项目」。 |
| 2026-12-12 | v2.3 | §7.7 项目条按模式门控：仅本机模式显示（Tabbit 对话/云端任务模式实测无此行）；对话会话仍携带已绑定项目，只是 UI 不提供入口。 |
| 2026-12-12 | v2.4 | §7.7 页面附着 chip 对齐 Tabbit 侧边面板实测：从卡外独立行（页面图标 +「当前页」文字 + 标题 + URL）改为输入卡内部顶部全宽 tint 行（favicon/图标 + 标题，距卡边 6px、高 28、圆角 8/8/6/6），URL 只进 tooltip；全模式渲染。取消引用能力未跟进（backlog B-020）。 |
| 2026-12-13 | v2.5 | §7.7 页面附着 chip 补齐取消引用能力（B-020，Tabbit disconnected 行实测）：link 图标改为按钮，点「取消引用」整行半透明 + 标题转 muted + 按钮变「恢复引用」，断开后下一条 prompt 不携带该页上下文（`sourceDetached` 契约）。按钮仅本机模式渲染（chat 无授权可撤，与 Tabbit 的差异已记录）；切活动标签页复位。 |
| 2026-12-14 | v2.6 | §7.8 由「粘贴图片附件卡」反转为「行内 chip」（B-003，用户拍板对齐 Tabbit 2.0.47 实测）：图片以编辑器文本流内行内原子 chip 呈现（18×18 缩略图 + 14px/500 文件名、高 24px、accent/inset token 着色），光标整体跨过、Backspace 整体删除，悬停预览与回声 chip 不变；附件卡形态作废。新增 §7.9 标签条任务组 chip（B-034）：任务组胶囊（`--tab-task-dot` 桃色圆点 +「任务：<会话名>」+ 折叠箭头）、chip 只承担折叠，组首页从成员标签右键菜单「Open Task Group Home」或 SDK `tabs.openGroup` 进入，会话与认领页不入组。 |
| 2026-12-14 | v2.7 | §7.5 修订侧栏空会话：本机模式移除说明与建议区；对话模式对齐 Tabbit 右侧 AI 面板，保留「总结 / 解释」两条推荐行（图标、prompt 预览与「荐」标），不额外显示说明或无真实能力的「换一换」。 |
| 2026-12-14 | v2.8 | §7.5 通过 Tabbit 2.0.47 调试端口实测右侧 AI 面板 DOM、计算样式、真实指针 hover 与原生合成像素，统一 PIB 右侧面板的中性背景、输入器、弹出层、文字和交互色；推荐行修正为 30px 胶囊。PIB 品牌蓝及语义色不变，新标签页保留既有表面覆盖。 |
| 2026-12-14 | v2.9 | §7.7 步骤行改回与回合行、阶段行同款药丸（用户拍板 + Tabbit 2.0.50 调试端口实测）：28px/14px/999px 圆角，默认透明，悬停与键盘焦点时用 `--agent-hover` 中性灰；重复调用的步骤列表恢复 1px 左轨；删除 `--agent-step-tint` 与 26px/11px/60px 暖色胶囊覆盖；2.0.47 时记录的形态作废。 |
| 2026-12-15 | v2.10 | §7.5 新增侧栏历史弹层两类分组：「与当前页面相关对话」与「全部对话」，均支持折叠，相关空态与分隔线对齐参考图；新标签页历史栏不改。 |
| 2026-12-15 | v2.11 | §7.5 按 Tabbit 2.0.50 实际 DOM 移除历史行的绿/黄/灰及运行中状态点；历史行只保留标题与相对时间，任务结果仍在详情和会话页呈现。 |
| 2026-12-15 | v2.12 | §7.9 由「任务组 chip 胶囊」改为「任务标签页」：任务以一枚普通标签（圆点占 favicon 槽位、组名为标题、箭头占关闭按钮槽位且悬停显示）打头，成员作为普通标签紧随其后，不再有胶囊包裹；补充横条 68px 窄宽分支与键盘折叠。 |
| 2026-12-15 | v2.13 | 模式药丸放开会话中切换（ADR 0020 决策 2 修订，PRD §10 第 54 项）：按下态改标下一条任务将执行的模式，任务空闲时切换即时改写当前会话 sticky 模式并同步更新新会话默认值，运行中锁定；历史行新增模式图标（与药丸同一词汇，两模式同 muted 色），轨迹进 tooltip。 |
| 2026-12-16 | v2.14 | §7.7 引用弹层锚定输入卡并在空间不足时翻转/限高滚动，新标签页空态不得裁切首行（B-043）；§7.9 标签条新增多标签溢出规则：列表在条内横向滚动、新建按钮恒定可见、激活标签自动滚入可视区、壳文档不被撑宽（B-042）；§7.5 历史行高 32px、列与浮层圆角统一 12px（B-044）。 |
| 2026-12-16 | v2.15 | §7.9 新增「Agent 操作中」契约（PRD §10 第 55 项）：任务正在借入或自建的标签页以 `--tab-accent-soft` 软强调光带 1.6s 自左向右循环扫过，任务标签页圆点随成员同步呼吸；任务释放后立即恢复默认样式，`prefers-reduced-motion` 时静态呈现。 |
| 2026-12-16 | v2.16 | §7.6 步骤问题只在步骤行出现一次（PRD §10 第 56 项）：步骤失败与结果未确认只在对应步骤行显示，回合行状态词只留「执行中」，阶段行状态词只留「执行中 / 已完成」，含失败或未确认步骤的阶段行不显示状态词；失败步骤行不做红色强调（标题、状态、耗时与回执圆点均用常规色）；回执状态词列表同步收敛。 |
| 2026-12-16 | v2.17 | §7.9「Agent 操作中」光带改用 `--tab-operating` 令牌：浅色维持强调色 12%，深色加重至 30%（原 12% 在深色面板上几乎不可辨）。 |
| 2026-12-16 | v2.18 | §7.9「Agent 操作中」扫光周期由 1.6s 加快 10% 至 1.45s（速度 ×1.1，PRD §10 第 55 项同步），圆点呼吸同周期。 |
