# Agent 面板 UI 专项优化

- 状态：待验收（2026-12-08 归档；实现、自动化回归与多轮用户复查均已完成，仅剩下列验收）
- 剩余验收：
  - 用户对 v2 面板（Tabbit 对齐版）的观感复查结论尚未登记
  - 真机触控板上的日志回弹观感未验证（合成 wheel 事件触发不了 compositor 弹性路径）
  - 真实模型 benchmark 未运行（需要 API Key）
  - 解除条件：上述三项有结论并登记到本计划与 UI 对齐矩阵后，状态改为「已完成」
- 创建：2026-11-29
- 前置：[UI 全面对齐](2026-11-29-ui-parity.md)（A–G 已完成）与本主题的调研文档 `docs/research/tabbit/06-Agent面板与交互.md`

## 1. 目标（Goal）

上一轮把面板的**功能**补齐了（拖宽、三动作、执行步骤聚合、模型+token、空态 chip），但**视觉与排版仍是工程原型水平**。2026-12-01 用户进一步明确：当前面板要对齐 Tabbit 实机的交互与样式，不再沿用「视觉自行设计」的旧口径（[ADR 0012](../../adr/0012-agent-panel-tabbit-parity.md)）。本轮把 Agent 对话面板做成「可以给用户看的成品界面」，重点：

- **Markdown 渲染**：助手消息目前是纯文本 `{entry.text}`，标题、列表、代码块、行内代码、粗体、链接、表格都原样显示
- **间距与层级**：消息之间、日志区与输入区之间、输入框与模式切换之间拥挤；工具块与正文缺乏视觉区分
- **滚动与长内容**：长代码块横向溢出、长任务滚动无内边距、贴边
- **输入区**：输入框、Send/Stop、模型/token、模式切换四层堆叠在城市感布局里，需要重新分配
- **空态与细节**：空态建议、时间/耗时、工具 chip、文件卡片的观感统一

对齐口径：**页头、消息流、执行步骤、页面上下文、输入器、模式菜单与宽视图按 Tabbit 实机对齐；无实际能力的云端、分享、截图和妙招入口不伪造**。

## 2. 实施前基线（历史）

渲染层文件：`apps/desktop/src/renderer/src/AgentPanel.tsx` + `app.css` 中 `.agent* / .entry* / .tool-*` 段。

| 问题 | 位置 |
|---|---|
| 助手消息为纯文本，无 markdown 渲染（`{entry.text}` 直接输出） | AgentPanel `kind === "agent"` 分支 |
| 消息行 `white-space: pre-wrap` + `font: inherit`，代码与正文同字体 | `.entry` 样式 |
| 日志区 `overflow-y: auto` 无内边距收尾，最后一条常被输入区压住 | `.agent-log` |
| 输入区、模型行、模式切换三层各自 `padding`，纵向节奏不均 | `.agent-input / .agent-foot / .mode-switch` |
| 长代码块/长 JSON 无横向滚动容器，撑破面板 | 无 `.code` 样式 |
| 链接不可点击 | 纯文本渲染 |
| 工具组标题与内部行字号、颜色区分弱 | `.tool-group*` |
| 用户消息无气泡区分，与助手消息同级 | `.entry.user` 无样式 |

**契约（不可破坏）**：`verify/bench.mjs` 依赖 `.entry.tool` 的 textContent（含工具名，如 `codemode`）、`.entry.result`、`.entry.agent`、`.mode-switch button`；工具详情 `pre.tool-detail` 折叠时仍需在 DOM 中；CSS 类名 `.agent-log / .agent-input / .mode-switch / .agent-head / .entry.*` 保持不变或同步更新 bench。

## 3. 范围（Scope）

- 做：`AgentPanel.tsx` 的渲染层重构、轻量 markdown 渲染、Tabbit 风格页头与四动作、消息本地复制动作、无卡片执行步骤、页面上下文条、大圆角 composer、可键盘操作的模式菜单、360 / 560px 宽视图切换、`agent-panel.css` 重写
- 不做：Agent 协议与模型行为改动、流式 thinking、消息虚拟滚动、面板左右停靠、云端任务、在线分享、虚假功能入口、主题体系重做
- 不改：其他面板（设置/历史/下载）的样式，除非复用变量

## 4. 计划（Plan）

| 阶段 | 内容 | 产出 |
|---|---|---|
| A 设计+实施（子代理） | 子代理读现状代码与调研文档 → 给出布局/字号/间距/token 方案 → 直接实现（markdown 渲染组件 + 样式） | 代码 + 设计说明 |
| B 验收 | typecheck / lint / build；bench 16 项回归（选择器契约）；CDP 截图逐屏检查（空态 / 对话中 / 长代码 / 工具组展开 / 历史） | 截图与结论 |
| C 收口 | 用户复查；矩阵 v0.1.x 记录；提交推送 | 文档与提交 |

## 5. 验证（Verification）

- 静态：`pnpm typecheck` / `pnpm lint` / `pnpm build` 全绿
- 契约：`node packages/agent-core/verify/bench.mjs <port>` 与改动前同水位（16/16 或 cross2 参考项波动）
- 视觉清单：markdown 六类元素（标题/列表/行内代码/代码块/粗斜体/链接）、长代码横向滚动、日志底部不被输入区遮挡、输入区四层节奏、空态、工具组折叠/展开、窄面板（280px）与宽面板（560px）两档不破版
- 用户复查：确认观感可接受

## 6. 风险（Risks）

| 风险 | 对策 |
|---|---|
| 自研 markdown 覆盖不全 | 明确支持的语法子集，写入组件注释；不追求 CommonMark 全量 |
| 样式重写破坏 bench 选择器 | 契约写死在本计划 §2，改类名必须同步 bench |
| 面板变宽/变窄两档破版 | 验收强制两档截图 |
| 与后续「思考过程折叠」「虚拟滚动」冲突 | 组件结构预留（消息渲染函数独立），但本轮不实现 |

## 7. 进展（Progress）

- 2026-11-29 计划建立。
- 2026-11-29 设计阶段：子代理（UI/交互设计 + 产品视角，只设计不写码）产出 [面板 v1 设计（历史附件）](2026-11-29-agent-panel-ui-polish-design.md)（594 行：10 条问题清单、4 的倍数尺度、字号三档、底部两层、markdown 九元素规格、可访问性、落地清单、bench 契约风险表），并发回 16 张基线截图（`/tmp/pib-ui-research/design-baseline/`）。
- 2026-11-29 与用户逐条确认 5 个开放问题：用户消息走 markdown、淡 accent 气泡、结果行弱化但保留状态点、代码复制做/语言标签不做、上滚不打断 + 回到底部纳入本批。
- 2026-11-29 实现（主代理，非子代理）：
  - 新增 `Markdown.tsx`：自研轻量渲染（h1–h3 / 段落 / 有序无序列表 / 围栏代码 / 引用 / 分隔线 / 表格；行内 code/粗/斜/链接），全 React 节点、无 `dangerouslySetInnerHTML`、无第三方依赖；代码块横向+纵向滚动、hover 复制（`navigator.clipboard` + `execCommand` 兜底）；链接白名单且开新标签。
  - `AgentPanel.tsx` 重构：用户/助手消息走 Markdown、用户气泡右对齐、结果行中性小字+状态点、文件卡片用扩展名徽标、handoff/blocked 中文标签、工具组行内 CSS 圆点（取代 ✓/◌ 字形）、日志自动滚底改为「仅在底部时跟随 + 非底部显示回到底部」、底部四层压成「输入行 + 状态栏」。
  - 新增 `agent-panel.css`（app.css 之后加载，作为面板权威样式）：--pad-x 容器查询两档、4 倍数尺度、--surface-2/--code-bg/--user-bubble/--muted-text 等语义变量、对比度修复、`prefers-reduced-motion`。
  - `HistoryDrawer.tsx` 复用 Markdown 与同款状态点/徽标。
  - 顺带修复真 bug：地址栏 `onFocus` 同步 `select()` 被随后的 React 重渲染顶掉，点地址栏后直接输入会「追加」而非「替换」；改用 `useLayoutEffect` 在值提交后全选。`tabs.create(url)` 扩为可选 URL（markdown 链接开新标签）。
- 2026-11-29 验证：typecheck / lint / build 全绿；CDP 实测 markdown 六类元素（h2/列表/代码块/表格/链接/行内代码）与用户气泡、空态 chip、回到底部显隐、280/560 与深浅色截图；bench cross1/batch 契约通过，全量 15/16（extract 失败为环境：该实例未走代理，维基直连超时；代理 curl 200、直连超时已验证）。
- 2026-11-29 用户复查反馈：正文最后一行与输入框过近；并要求清理旧样式。处理：`.agent-log` 底部留白 20/24 → 32/40（实测 360px 下间距 32px）；删除 app.css 中被 agent-panel.css 覆盖的面板规则（entry/tool/mode/empty/foot 等，文件 1371→979 行），并为历史抽屉补回行内边距（`.history .entry:not(.tool)` 6px/10px），保留共享类（sidebar/nav/strip-actions/status-text）。
- 2026-11-29 用户二次复查：「继续对话」上方的间距仍紧（实为历史详情页脚，此前后改的是面板输入框，改错了位置）；面板出现横向滚动条。处理：`.history-body` 底部留白 12 → 32（实测最后一条到按钮 32px）；面板与历史全面禁用横向滚动，长内容换行——`.agent-log` overflow-x hidden、`.md-code-pre` 改 pre-wrap + anywhere、表格 table-layout fixed + 单元格换行（去省略号）、`.tool-detail` overflow-x hidden。实测 scrollWidth==clientWidth。
- 2026-11-29 三次复查：用户要求「滚到文字底部还能再滚出一段空白」（看清是否到底）。处理：在历史详情与聊天日志末尾各加真实占位元素——`.history-tail` 40px + 容器底部 padding 32px ≈ 72px；`.agent-tail` 24px + 32px ≈ 56px。padding 单独存在时不够显眼，真实元素保证任何宽度都有可滚动的空白区。
- 2026-11-29 四次复查（新增需求）：点「继续对话」后，面板只写一行「已加载历史对话」，看不到原会话内容。处理：历史抽屉把整条 `TaskDetail` 交给面板，`AgentPanel` 新增 `replayEntries()` 从存储事件重建消息——用户气泡、模式/结果行、工具行（按 callId 合并 start 的输入到 end 行，成组折叠）、markdown 消息、文件卡片、结果汇总行（无秒数，因为历史任务没有可靠的起点时间），末尾追加「已加载历史对话」提示；同时恢复 usage 累计、清空展开态覆盖、滚动到底。
  - 验证：新增 `packages/agent-core/verify/replay-check.mjs`（选一条含工具与消息的历史任务 → 历史抽屉 → 继续对话），断言用户/助手/模式/结果行数量、用户文本一致、无横向溢出、工具组展开有内容、回放后停在底部、后续提问继续原 session。实测 956 事件 / 475 次工具调用的任务回放正确，后续提问得到第 2 条结果行，PASS。
- 2026-11-29 五次复查：用户认为「继续对话」是多余的二次点击——选中会话即进入。处理：删掉历史抽屉的详情视图与「继续对话」按钮，列表点击即取 `TaskDetail` 回灌面板并关闭抽屉（无 sessionFile 的任务回灌时提示「没有保存会话记录」），回灌后自动聚焦输入框；顺带清理 `.history-continue`、`.history-tail`、`.history .entry` 等失效样式，抽屉列表底部留白恢复常规。验证：`replay-check.mjs` 改为「一次点击即回灌」，并断言抽屉已关闭、输入框已聚焦，PASS。
- 2026-11-29 六次复查：回灌后底部多出「完成 · N 次工具调用」与「已进入该会话…」两行，都是噪声。处理：回灌跳过 `done`/`cancelled` 事件，不再合成结果行（结果已写在顶部模式行「本机 · 完成 · 时间」里），也不追加提示行——只有任务没有 sessionFile 时才提示「新的提问会开启新对话」。附带修掉一个真 bug：抽屉关闭与新标签页挂载在同一 commit，新标签页搜索框的 autofocus 会把面板输入框的焦点抢走，改为下一帧聚焦。`replay-check.mjs` 断言 `result === 0`、`mode === 1`、无「已进入该会话」文案、输入框聚焦，PASS。
- 2026-11-29 七次复查：会话区上下滚动要有触顶/触底回弹。处理：`useElasticScroll()`（`AgentPanel.tsx`）在 wheel 越过任一端时以 `tanh` 阻尼位移拖动日志本体，松手 120ms 后按 240ms `cubic-bezier(0.22,1,0.36,1)` 归位；`prefers-reduced-motion` 直接不启用。
  - 关键取舍：一开始把位移加在日志的**子元素**上，实测会污染可滚动溢出区——回弹时 `scrollHeight` 变大、松手后 `scrollTop` 被夹到新上限并「跳一下」。改为在日志外包一层 `overflow: hidden` 的 `.agent-log-viewport`，位移加在 `.agent-log` 自身，滚动偏移、滚动高度、自动跟随全部不受影响；裁剪层同时保证回弹不会盖住头部和输入区。
  - 验证：新增 `packages/agent-core/verify/bounce-check.mjs`，断言触顶时位移为正（内容下移）、触底为负（内容上移）、`scrollTop` 与 `scrollHeight` 在回弹前后不变、松手归零、向内滚动不触发回弹，PASS。截图：`/tmp/pib-bounce-top.png`、`/tmp/pib-bounce-bottom.png`。
- 2026-11-29 八次复查：自研回弹手感不自然，用户要求「像 web 页面上纵向滚动那样自然」。子代理调研结论：
  - **不需要自研**。Chromium 145 起（`cc/base/features.cc` 的 `kOverscrollEffectOnNonRootScrollers`，2025-12-19 翻为默认开启）在 macOS 上给**任意合成器滚动容器**提供原生弹性回弹；Electron 45 = Chromium 156，已在范围内。原生实现的常量：拉伸是线性 `round(force/20)`（无上限，越界位移累计 10px 才起效），回弹为 `x(t)=(x₀+v₀·t·0.31)·e^(−20t/1.6)`，动量阶段继续驱动拉伸、事件间隔超 0.10s 速度归零。老版本 `(1-1/(x·0.55/d+1))·d` 的 UIKit 曲线已不在 Chromium/WebKit 现行实现里。
  - 我们手感不自然的根因就是 `useElasticScroll` 在两端 `preventDefault()`，把原生手势喂断了。处理：删除该 hook、`--elastic`/`translate`/`[data-elastic]` 样式与 `.agent-log-viewport` 裁剪层（回弹由合成器绘制，不产生溢出，包层已无必要），`.agent-log` 恢复为普通 `flex:1; overflow-y:auto`，保留 `overscroll-behavior: contain`（允许本地回弹、不向上链式滚动）。
  - 验证：`bounce-check.mjs` 删除，换成 `packages/agent-core/verify/scroll-check.mjs`——断言日志不注册取消手势的 wheel 监听、`overscroll-behavior-y` 非 `none`、两端越界滚动不改变 `scrollTop`、向内滚动仍正常、无残留 `--elastic`/包层，PASS。**未验证项：真机触控板上的回弹观感**（合成 wheel 事件无法触发 compositor 弹性路径）。
- 2026-11-29 九次复查：面板文字相互折叠。**我先误判为合成器残影，实际是类名冲突**（用户指出，实测坐实）：
  - 根因：外壳与助手消息都用 `agent` 类——`AgentPanel.tsx` 的 `<div className={`agent ${mode === "local" ? "local" : ""}`}>` 与 `className={`entry ${entry.kind}`}`（`kind === "agent"`）。`agent-panel.css` 给外壳的 `display: flex; height: 100%; min-height: 0` 因此套到了每条消息上；消息作为纵向 flex item 被压到 `rectHeight: 0`（实测某条内容 893px、溢出 893px），正文溢出后压到下一条，且下一条的不透明背景 `var(--bg)` 盖住上半截，形成「半行字 + 白带 + 鬼影」的观感，看起来像残影。
  - 处理：外壳类改名 `.agent-panel`（含 `.agent-panel.local` 与容器查询里的 `.agent`），消息仍为 `.entry.agent`（bench/replay-check 选择器不变）；CSS 里加注释说明为什么外壳不能叫 `.agent`。
  - 顺带做了类名审计：`AgentPanel.tsx`/`Markdown.tsx` 的类名与 `app.css` 逐一比对，除 `.agent` 外只有 `.nav`/`.send`/`.on`/`.done`/`.running` 这类有意复用的共享类，无其他冲突。
  - 防回归：`replay-check.mjs` 增加 `squeezed` 断言（任何 `.entry` 自身 `scrollHeight - clientHeight > 4` 即失败），PASS。
- 当前状态：实现完成，待用户复查观感。
- 遗留：历史抽屉工具行未做聚合（设计 B1，留后续）。
- 2026-12-01 用户复查提出新目标：不完全接受 v1 的自行设计，要求全面对齐 Tabbit 侧边 AI 面板。建立 ADR 0012，计划继续推进 v2：四动作页头、暖灰 / 橙色视觉、棕色气泡与工具 chip、消息复制与模型署名、上下文条、大圆角 composer、自定义模式菜单、宽视图切换；同步更新依赖原生 `select` 的验证脚本。
- 2026-12-01 v2 实现：四动作页头、宽视图、消息本地复制与模型署名、轻量执行步骤、页面上下文条、大圆角 composer 和圆形发送 / 停止 / 回到底部已落地；原生模式 `select` 改为可键盘操作的向上菜单。样式按 Tabbit 截图实测色值校正为中性灰面板、独立深色输入器、棕色用户气泡与工具 chip，浅色同步适配；280px 隐藏次要 URL 与 token，560px 使用宽视图 gutter。
- 2026-12-01 v2 验证：`replay-check.mjs` 增加模式菜单方向键 / Home / End / Escape 焦点归还 / 外部点击关闭断言，并支持通过 `PI_BROWSER_PANEL_SCREENSHOT_DIR` 输出面板截图；真实 Electron + 本地 mock 模型已生成 280 / 360 / 560px、深浅色、空态、对话、工具组与模式菜单截图（`/tmp/pib-panel-v2/`）。复制回答实测发现 `file://` 下异步剪贴板不可用，已复用 Markdown 代码复制的 fallback，并在复制后恢复键盘焦点。
- 2026-12-01 最终回归（Node 24.14）：`typecheck`、ESLint（排除第三方 `references/`）、单元测试 12/12、`verify:ui`、`verify:plugins`、Agent 回放全部通过。真实模型 benchmark 未运行（需要 API Key）；用户观感复查待完成。
- 2026-12-01 新标签页对齐：删除独立的 `NewTabPage` 草稿/提交实现，复用同一 `AgentPanel` 作为全页新标签页表面。空态为暖色品牌标记与居中大输入器；提交后同页切换为消息流与底部输入器，不再同时显示侧边 Chat 输入面板。新建其他空白标签页开启新对话；历史、模式、停止、token 与 ⌘Enter 网页搜索保留，不添加未实现的推广、妙招或分享入口。`shell-ui.cjs` 覆盖全窗口/窄窗口与单输入器，`replay-check.mjs` 覆盖模拟模型的空态→全页对话及新标签页重置，并输出深浅色截图。
- 2026-12-04 动效与拖拽专项：对比既有 Tabbit 实机调研后，确认 PIB 的主要差距是历史层和模式菜单只有入场、拖拽命中区窄且原生网页仅按 40ms 节流更新。侧栏历史会话改为带遮罩的浮动模态框，增加焦点循环、遮罩关闭、焦点即时归还和可中断入退场；新标签页历史栏仍为非模态。模式菜单补 120ms 退场和箭头反馈。侧栏抓取区扩至 12px，增加悬停/焦点/拖拽握柄，原生网页改为 `requestAnimationFrame` 按帧同步并在所有结束路径提交最终值。
- 2026-12-04 验证：Node 24.14 下 `typecheck`、ESLint、单元测试 16/16、构建、`verify:ui` 和 `replay-check.mjs` 全部通过。真实 Electron 新增模态语义/焦点循环/遮罩/快速重开、拖拽状态与原生几何断言；`replay-check` 输出 280 / 360 / 560px、深浅色、历史与模式菜单截图到 `/tmp/pib-panel-motion/`。Tabbit 实时 Computer Use 窗口读取两次超时，竞品依据为仓库既有实机调研；未做本轮逐帧录像，动效可按「历史 → Esc/遮罩 → 快速重开」和「模式菜单 → Esc」步骤复验。
- 2026-12-08 AI 观感专项续作：浏览器回执并入普通「执行步骤」组，完成组默认折叠但保留「结果未确认」摘要；模型/项目选择器限制在可用宽度内并补完整名称悬浮提示；工具栏 `Chat` 改为「对话」及品牌标记/收起图标双态；侧栏显隐以共享宽度同步驱动原生网页与 React 面板，支持快速反向切换与减少动态效果。真实 Electron 增加首帧、反向切换、回执分组和 280/360/560px 深浅色检查，截图输出 `/tmp/pib-ai-polish/`。全量 `verify:ui` 在无关的 API Key 设置用例受本机钥匙串交互权限阻挡，使用 `PI_BROWSER_VERIFY_ONLY=shell` 完成本次相关回归。

## 8. 结果与复盘

（待验收：验收完成后再写收口结论）
