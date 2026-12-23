# LLM 网页翻译调研（Tabbit 实测 + 业界方案 + 开源项目）

- 版本：v1.2（2026-12-14 技术选型再评估：新增 §6 候选对比、D vs A 架构之争与分期建议；结论维持自建产品插件）
- 主题：用模型 API 做网页翻译（非 Chrome 内置机翻）的产品形态与实现方案，为 PI 浏览器自建翻译能力提供依据
- 渠道：公开资料、本机 Tabbit 2.x 实测与开源项目源码。
- 置信度标注沿用 [tabbit/README.md](tabbit/README.md)：**[实测]** / **[官方]** / **[自述]** / **[二手]**

---

## 1. 结论速览

1. **Tabbit 的翻译是一个随包分发的内置 Chrome 扩展** [实测]（`chrome-extension://iobiajbbjgoiehijaledajjiainhmafb/`，options 页映射显示为 `tabbit://translation`），不是浏览器壳层功能，也不是 Chrome 内置机翻。
2. **该扩展 fork 自开源项目 read-frog（陪读蛙，GPL-3.0）** [二手][官方]：公测次日被原作者指认 GPL 违规，Tabbit 移除模块并开源 fork（`github.com/Tabbit-Browser/read-frog`），后获原作者商业授权（限 v1.21.3 前版本）。
3. **交互形态**：整页双语对照（译文块插在原文段后，可一键还原）、快速翻译独立页（左右双侧同步高亮）、划词翻译弹层（默认关闭）、悬停翻译（默认关闭）。
4. **Tabbit 翻译是托管服务，用户不可选模型** [实测]——纯 BYOK 的 PI 浏览器可提供「翻译用哪个 provider/key」配置作为差异化点。
5. **业界共性方案**：段落级分块 + 行内标签占位符（`<gN>`）→ 批量并发请求 LLM → 流式回填为双语段 → 本地缓存；视口优先懒翻译 + MutationObserver 增量。
6. **没有一家用 Playwright 高层 API 逐节点操作 DOM 做翻译**；正确分层是「页面注入脚本做 DOM 遍历/回填 ⇄ 消息桥 ⇄ 宿主侧做 LLM 调用/并发/缓存」，契合本项目插件优先原则（AGENTS.md 约束 11）。
7. **License**：PI 浏览器原为 AGPL-3.0，2026-12-14 起改为 Apache-2.0（ADR 0027）——GPL-3.0 代码**不能**再并入主仓库，仅作设计参照；MIT 项目（pure-translate / duallens / margin-read）可直接改写借鉴，不受影响。
8. **技术选型（v1.2 再评估维持）**：不 fork read-frog，以 MIT 基底自建翻译产品插件；宿主补「页面脚本注入」通用原子能力，模型调用走 utility process 复用 BYOK 管线。分期见 §6。

## 2. Tabbit 翻译实测（本机 2.x，2026-12-14）

取证方式：Computer Use 操作真实 Tabbit 窗口，16 张截图存 `docs/research/tabbit/evidence/2026-12-14-translate-*.png`（本地证据区，不入库）。实测后现场已还原（划词开关关回原状，临时标签页已关）。

### 2.1 整页翻译 [实测]

- **入口三处**：页面空白处右键菜单「翻译」；地址栏右侧「文A」按钮（无障碍名「翻译此页」）打开扩展 popup；popup 内「翻译」按钮。实测右键入口两次点击未观察到页面变化（疑似静默失败或时序问题，未查明），工具栏入口稳定可用。
- **popup 配置项**：来源语言（自动检测）、目标语言（默认简体中文）、翻译模式（**双语对照 / 仅显示翻译**两档）、翻译/显示原文切换、「自动翻译」总开关（默认开）、悬停翻译配置（默认「鼠标悬停 + Ctrl 翻译段落」，开关默认关）、站点规则、「快速翻译」和「选项」入口。
- **加载过程**：点「翻译」后按钮即时变「显示原文」，出现进度文本「已翻译 15 段」——按段计数推进，逐段流式落地，而非整页 spinner。
- **双语渲染**：原文段落完整保留，译文作为**新块插入在原段落之后**，字号略小、颜色更浅；图片说明、副标题同样处理；链接等行内元素保留在原文内，译文块为纯文本。「仅显示翻译」模式的实际渲染未实测。
- **还原**：popup「显示原文」一键还原，页面完全回到原貌（译文块即删即还原，原文 DOM 未动）。
- **懒翻译**：设置页有「预翻译范围」（预加载距离默认 1000px、可见度阈值），文案明示「以节省 API 费用」——证实走模型 API 且按视口渐进翻译。

### 2.2 快速翻译 [实测]

1.21 changelog 的「流式输出 + 原文片段同步高亮」本体。popup 点「快速翻译」打开完整标签页（`tabbit://translation#/quick-translate`）：

- 左侧输入框（上限 10000 字，带清空），右侧译文区（带复制按钮），顶部来源/目标语言 + 互换；停止输入自动翻译，⌘+↩︎ 立即翻译。
- 309 字与 1107 字英文均在约 1–2 秒内完整出现，未能截获流式中间帧（速度快，Computer Use 往返粒度不够；抓流式帧需 CDP/mitmproxy 路径）。
- **双向同步高亮**：左侧选中原文片段，右侧译文对应整句以背景色同步高亮，反向亦可；页面提示「在任意一侧选中文字，另一侧会同步高亮对应内容」。

### 2.3 划词翻译 [实测]

- 「启用选择工具栏」开关**默认关闭**。开启后选中网页文本，选区末端浮出小「文A」图标；点击弹出对话卡片：标题「翻译」+ 关闭按钮，上部原文（带朗读按钮），下部译文，底部目标语言下拉（弹层内可切换）+ 复制译文按钮（复制经 pbpaste 验证成功）。
- 另有「选中后自动翻译」选项（默认关）：选中即弹译文；输入框内选区仍只显示工具条。

### 2.4 设置页（`tabbit://translation`）[实测]

- 通用：目标语言（整页与划词共用）、完全禁用翻译的网站名单、清理翻译缓存。
- 翻译网页：翻译模式、翻译范围（主要内容/所有内容）、快捷键、悬停翻译、最小段落长度（短段落不译以保留 UI 标签）、预翻译范围、译文自定义 CSS/预设样式。
- 自动翻译：总开关 + 站点/语言双向黑白名单。
- **没有任何模型选择项**——翻译是托管服务。Tabbit 设置页的「模型配置」属于 Agent，与翻译无关。

### 2.5 来历：read-frog fork 与 GPL 事件 [二手][官方]

- 2025-12 Tabbit 公测，翻译模块被指直接 fork 开源项目 read-frog（GPL-3.0）；公测次日原作者公开指认违规；Tabbit 移除该模块、完整开源 fork（`github.com/Tabbit-Browser/read-frog`），2026-03-03 获原作者免费商业授权（限 v1.21.3 前版本）。
- 对本项目的镜鉴已登记在 [tabbit/01-产品与商业化.md](tabbit/01-产品与商业化.md)（风险镜鉴）；翻译专题补充结论：本项目立项时为 AGPL-3.0，与 GPL-3.0 兼容（AGPL-3.0 §13 允许并入 GPL 作品），彼时不存在同类合规障碍；**2026-12-14 改为 Apache-2.0（ADR 0027）后，GPL-3.0 代码不能再并入主仓库**，只能作设计参照或重写，依赖合规审查义务不变（非法律意见）。

### 2.6 Tabbit 2.1.42.0 复测

- 地址栏面板空闲时为 320 × 328px。整页翻译后，主按钮保持原位置，下方新增一行「已翻译 N 段」。在 W3C 公共文档上验证了双语对照、仅显示翻译及显示原文。
- 划词浮钮为 36 × 36px，悬停出现关闭按钮，菜单支持在当前网站或所有网站停用工具栏。420px 宽的结果卡片可拖动标题，提供译文、语境解释、重新生成、朗读原文和复制。页面滚动时保留卡片，点击外部收起。
- 快译导航宽 256px，两侧文本区最低 288px，随长文增长。来源待检测时不可互换，已明确两种语言后空态也可互换。重新翻译时保留前次译文直到新结果回填。离开快译分区或刷新会清空文本，保留所选语言。

## 3. 业界共性技术方案 [官方][二手]

沉浸式翻译 / read-frog / FluentRead / KISS Translator 的实现高度同构，共性链条：**段落级分块 + 行内标签占位符 → 批量并发请求 LLM → 流式回填为双语段 → 本地缓存**。

### 3.1 文本提取与分块

- 智能识别主内容区（沉浸式翻译用启发式；read-frog 可选 defuddle 提正文；KISS Translator 用 CSS 选择器站点规则）。
- 段落为最小翻译单位，跳过代码块、公式、输入框、空节点；排除不可译内容是成本控制的大头。
- **占位符协议（保版式核心）**：行内标签（a/em/code）与 emoji 编码为占位符发翻译、译后还原——沉浸式翻译支持 `{0}` 或 `<b0></b0>` 两类；FluentRead 用 `<gN>…</gN>`，`<code>` 等不可译元素编码为原子 `<gN/>`，回填前校验标记配对/嵌套/原子未改动，失败则确定性降级为纯文本；read-frog 把公式/KaTeX 编码为 `{{n}}`，回填时放回净化后的克隆节点。

### 3.2 双语渲染与布局保持

- 译文作为块级元素**插入原文节点之后**而非替换文本节点，继承父样式 + 可自定义视觉样式；还原 = 删译文块。
- Shadow DOM 隔离注入 UI 防宿主页 CSS 污染（KISS Translator；read-frog 还对 Tailwind 自定义属性改名 `--tw-` → `--rf-tw-`）。
- SPA 动态内容用 MutationObserver 增量翻译；read-frog 每 12ms 切片后 `scheduler.yield()` 让出主线程；kiss-translator 流式译文用 rAF 合并渲染。

### 3.3 LLM 调用、Prompt 与成本

- 批量分段数组一次请求（沉浸式翻译 text_list 协议），减少请求数与系统提示词重复开销。
- read-frog：系统提示词按「稳定规则 → 页面标题/摘要 → 术语」排序以命中模型前缀缓存，对 Anthropic 显式打 `cache_control` 断点；完整提示词即缓存键，只传当前批次命中的术语。
- FluentRead：页面摘要包在 `<webpage_context>` 中并转义定界符、声明为不可信内容，检测译文回显上下文则触发重译；紧凑批次协议流式输出每行一个 `{"i":n,"t":"…"}`。
- 并发控制按秒节流（沉浸式翻译默认 10 req/s）、429 退避冷却、多 Key 负载均衡；划词翻译走流式实时上屏。
- 缓存：read-frog 用 Dexie（IndexedDB）；duallens 缓存键含 profile/模型/语言/上下文/提示词/术语表哈希，默认 30 天。

### 3.4 长尾兼容与产品化

- 站点规则系统：KISS Translator 按站点/URL/元素定义翻或不翻（订阅规则可被个人规则覆盖）；read-frog 把内置站点规则放 rules.json 随 main 分支远程下发（6 小时生效，minExtensionVersion 门控 + CSS 加载安全校验）。
- pure-translate 的两阶段做法：先让模型读页面产出 `{summary, domain, terms}` JSON 作为页面笔记，再用于后续翻译批次；段落分九类（SKIP/WALL/BLOCK/INLINE/BREAK/ATOM/WORDS/IMAGE/VOID）。
- duallens 的 `mt+llm` 混合模式：机翻结果先上屏，LLM 在延迟窗口内完成精修——用机翻兜底首屏速度。

## 4. GitHub 开源项目对比（2026-12-14 GitHub API 数据）

| 项目 | Star | License | 最近推送 | 核心思路与可复用点 |
|---|---|---|---|---|
| [read-frog](https://github.com/mengxi-ream/read-frog) | 10.7k | GPL-3.0 | 2026-12-14 | React 19 + WXT；提示词分块前缀缓存、Anthropic cache_control、rules.json 远程下发、`{{n}}` 原子占位 |
| [kiss-translator](https://github.com/fishjar/kiss-translator) | 13.8k | GPL-3.0 | 2026-12-13 | TreeWalker 扫块级元素、IntersectionObserver 视口懒翻、占位符还原、rAF 流式合并 |
| [FluentRead](https://github.com/FluentRead/FluentRead) | 11.4k | GPL-3.0 | 2026-12-13 | 工程最重：`<gN>` 标记校验与确定性降级、global/service/model 三级限流桶、上下文泄漏检测 |
| [pure-translate](https://github.com/Liu-Bot24/pure-translate) | 24 | MIT | 2026-12-04 | 两阶段（先摘要/术语后翻译）+ 九类元素分类器；模块划分最清晰，适合直接改写 |
| [duallens](https://github.com/ray-oriental/duallens) | 81 | MIT | 2026-12-04 | `mt`/`llm`/`mt+llm`/`auto` 模式；合法切点切分；模型输出只经 `createTextNode` 不进 innerHTML |
| [margin-read](https://github.com/withmargin/margin-read) | 34 | MIT | 2026-07-22 | 约 100 行的视口距离优先级并发队列；CJK 最短长度阈值单独调低 |
| [ImmerseFree](https://github.com/chang416/ImmerseFree) | 23 | MIT | 2026-09-11 | 条数不符时二分拆批重试；Gemini 多 Key 冷却轮转 |
| [OpenImmersive-Translator](https://github.com/OpenImmersive/OpenImmersive-Translator) | 19 | AGPL-3.0 | 2026-12-09 | 单文件扩展；发送前脱敏（邮箱/手机/银行卡/API Key） |
| [PairTranslate](https://github.com/Cookee24/PairTranslate) | 485 | GPL-3.0 | 2026-12-06 | JSON 协议 + `json-autocomplete` 流式容错 |
| [nextai-translator](https://github.com/nextai-translator/nextai-translator) | 25.1k | AGPL-3.0 | 2026-12-12 | 划词翻译弹窗 + Tauri 桌面端；无整页翻译，不同类 |
| [immersive-translate](https://github.com/immersive-translate/immersive-translate) | 20.0k | 闭源 | 2026-12-12 | 仓库只放 Release 与 Issue；无可复用代码。`immersive-translate/prompts`（62 个领域提示词 YAML）无 LICENSE，不宜直接复制 |

「近一年仍维护且用模型 API 做整页翻译」的头部项目实际是 kiss-translator / FluentRead / read-frog 三个（均 GPL-3.0）；MIT 活跃实现都在 100 star 以下，其中 pure-translate 与 duallens 质量最好。调研克隆在 `/tmp/xlate-research/`，未入库。

**适合直接改写（MIT）**：`pure-translate` 的 prompts/context-service/segmenter（两阶段上下文 + 九类分类）、`duallens` 的 batch/serialize/cache（贪心分批、`<gN>` 编码、缓存键）、`margin-read` 的优先级并发队列。

**适合借鉴设计（GPL-3.0/AGPL-3.0；本项目改为 Apache-2.0 后不可再并入其代码，仅读思路）**：FluentRead 的标记校验降级与三级限流；read-frog 的提示词前缀缓存；kiss-translator 的「取到并发名额后复查节点仍在文档」。

## 5. 对 PI 浏览器的启示

1. **形态：翻译做成内置产品插件，不进宿主内核**（契合 AGENTS.md 约束 11）。Tabbit 已用内置扩展形态验证了可行性；当前 `packages/plugin-sdk` 尚无页面脚本注入类接口，宿主需新增「页面注入脚本」这一通用原子能力，翻译插件经 `@pibrowser/plugin-sdk` 使用该能力。
2. **分层**：页面注入层（DOM 遍历 → 分块 → 占位符 → 回填，MutationObserver 增量 + 视口优先）⇄ 消息桥（可复用现有 MessagePort 管线）⇄ utility process（复用 Agent 侧 BYOK 密钥、并发限流、流式分派、缓存）。不用 Playwright 逐节点操作 DOM。
3. **默认双语对照 + 译文独立成块**：原文 DOM 不动、译文插段后、「显示原文」即删译文块；按段流式落地 + 「已翻译 N 段」进度计数优于整页 spinner。
4. **快速翻译的双侧同步高亮**是低成本高感知的差异化交互（选区映射到译文句），可在翻译/摘要类功能复用。
5. **BYOK 缺口即机会**：Tabbit 用户无法选翻译模型；PI 浏览器提供翻译专用 provider/key 配置，并沿用站点黑白名单、悬停翻译、预翻译距离等省费设计。模型调用走主进程/utility process，避免渲染进程跨域直连（nextai-translator 用长连接 Port 桥接流式响应可参考）。
6. **入口状态要可见**：Tabbit 右键翻译实测出现静默无响应；进行中/失败重试状态必须显式呈现，不做 fire-and-forget。
7. **建议的提示词协议**（综合各项目共识）：系统提示词固定前缀（角色 + 输出格式 + 标记规则），页面标题/摘要/术语放其后且只传当前批次命中的术语；输入为 JSON 字符串数组，输出要求同长度同顺序；行内标签 `<gN>…</gN>`、不可译元素 `<xN/>`；条数/格式不符先重试一次再二分拆批；缓存键含模型、目标语言、提示词摘要、术语表哈希。
8. **关键难点排序**：占位符协议与校验失败回退（模型漏占位时丢段重试而非错位回填）＞ 流式解析部分 JSON 的鲁棒性 ＞ 缓存键设计 ＞ 站点规则下发 ＞ CSP 严格站点的注入兼容。

## 6. 技术选型再评估（2026-12-14，v1.2 新增）

前提变化：协议已改 Apache-2.0（ADR 0027，GPL 并入通道关闭）；Chrome MV3 扩展兼容层已交付（沉浸式翻译已实测商店安装、选项页加载、MV3 后台 worker、重启恢复与卸载，见 [chrome-extensions.md](../reference/chrome-extensions.md)；完整网页/PDF/视频翻译、登录同步与全部 AI 服务不在实测范围）；宿主已有 utility process + MessagePort 管线（ADR 0003）。在此前提下重评四条候选路线：

| 方案 | 结论 | 核心理由 |
|---|---|---|
| A. 自建产品插件（MIT 基底改写） | **采纳** | 契合约束 10/11；BYOK 密钥与限流管线单一来源；「页面脚本注入」是其他插件也要用的通用原子能力 |
| B. Fork read-frog（Tabbit 路线） | 排除 | fork 必须留在 GPL-3.0 单独仓库，Apache 主仓无法吸收，修复要在双仓间治理；还要剥离托管 AI / 云同步 / 分析上报，UI 对不齐 DESIGN.md；换来的只是省掉 DOM 层开发 |
| C. 预装 / 引导第三方扩展 | 保留为 Phase 0 | 沉浸式翻译可在已交付的 MV3 兼容层安装运行（已验证安装、选项页、后台 worker、重启恢复与卸载；完整翻译与自定义 OpenAI 兼容端点未在兼容现状中实测，见 chrome-extensions.md），用户今天就有可尝试的翻译入口，零开发成本；但隐私信任链在第三方、配置与设置页割裂、无差异化 |
| D. 自研 MV3 扩展（WXT，MIT） | 排除 | 见下方 D vs A |

### 6.1 D vs A：架构之争

翻译的本质需求是「页面内脚本能力」，D 的诱惑是跑在已交付的扩展层上、宿主零改动。仍选 A 的三个理由：

1. **约束 11（插件优先）**：D 会造出与 `@pibrowser/plugin-sdk` 平行的第二套插件体系。「页面脚本注入」不是翻译独享——可读性模式、标注、页面增强类插件都要用，宿主迟早要补，翻译恰好是最好的驱动需求。
2. **模型调用位置**：D 方案里扩展 background worker 直连模型 API，BYOK 密钥要有第二套管理和 CORS 处理；A 方案走 utility process，复用 agent-core 已有的密钥管理、并发限流和流式管线。
3. D 省掉的只是宿主注入 API 的一次性成本，代价是永久的架构分裂。

### 6.2 为什么值得自己造（C 已免费可用）

C 给不了的四点：① **BYOK 统一配置**——设置页已配的 key 直接用于翻译，正对 Tabbit 托管服务不可选模型的缺口；② **隐私链**——页面内容不过任何第三方扩展的服务；③ **快速翻译双侧同步高亮**的差异化交互；④ **与 Agent 页面抽取管线复用**——翻译和摘要/引用共享主内容区提取。

### 6.3 选型细节与分期

- **MIT 基底**：pure-translate（分段器 + 两阶段上下文）、duallens（贪心分批 + `<gN>` 序列化 + 缓存键）、margin-read（视口优先级队列）。
- **GPL 项目纯设计参照**（Apache-2.0 后不可并入，实现需重写）：FluentRead 的标记校验确定性降级与三级限流桶、read-frog 的提示词前缀缓存与 Anthropic `cache_control`、kiss-translator 的「取到并发名额后复查节点仍在文档」。这使自研成本较 v1.0 评估略升，但不改变选型——MIT 基底从「推荐」变为「唯一合理选项」。
- **分期**：P0 不开发（用户自装扩展）→ P1 MVP：整页双语对照 + BYOK 翻译配置 + 「已翻译 N 段」进度 + 一键还原（只做主内容区启发式 + 最小内置站点规则，不背长尾包袱）→ P2 划词翻译 + 快速翻译页（双侧同步高亮）→ P3 站点规则远程下发 + 悬停翻译。

## 7. 未验证项

| # | 问题 | 原因 |
|---|---|---|
| 1 | Tabbit「仅显示翻译」模式渲染、悬停翻译（Ctrl+hover）、字幕/输入框翻译子功能 | 未实测 |
| 2 | Tabbit 整页翻译的流式中间帧与中断行为、右键翻译静默失败原因 | Computer Use 往返粒度不够；需 CDP/mitmproxy 路径（方法见 [tabbit/README.md](tabbit/README.md)「本机取证方法」） |
| 3 | 各开源项目的实际翻译效果与测试通过率 | 结论仅基于源码阅读，未运行 |
| 4 | Tabbit 翻译请求的后端端点与协议 | 扩展内请求，未抓包 |

## 8. 来源

- Tabbit 实测：本机 Computer Use 取证（2026-12-14），截图见 `docs/research/tabbit/evidence/`（本地，不入库）；背景结论见 [tabbit/01-产品与商业化.md](tabbit/01-产品与商业化.md)、[tabbit/06-Agent面板与交互.md](tabbit/06-Agent面板与交互.md)
- read-frog GPL 事件：[百度百家号报道（含时间线）](https://baijiahao.baidu.com/s?id=1858633242628852554)、[Tabbit 团队开源的 fork](https://github.com/Tabbit-Browser/read-frog)、[read-frog 官方仓库（含授权声明）](https://github.com/mengxi-ream/read-frog)
- 沉浸式翻译：[OpenAI 服务配置文档（限流/成本/多 Key）](https://immersivetranslate.com/docs/services/openai/)、[自定义接口协议（text_list/占位符规范）](https://immersivetranslate.com/docs/services/custom/)
- 其余开源项目见 §4 表格链接

## 更新记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-14 | v1.2 | 技术选型再评估：新增 §6（A/B/C/D 候选对比、D vs A 架构之争、差异化依据与 P0–P3 分期）；§1 新增结论 8；未验证项与来源顺延为 §7/§8。结论维持自建产品插件，GPL 项目从「可并入的后路」收紧为「纯设计参照」 |
| 2026-12-20 | v1.2（纠错） | §6 把沉浸式翻译的实测范围收回 chrome-extensions.md 的记录（商店安装、选项页、后台 worker、重启恢复、卸载），删除「全路径实测通过」与「含自定义 OpenAI 兼容端点」的过度表述 |
| 2026-12-14 | v1.1 | 协议变更同步：PI 浏览器由 AGPL-3.0 改为 Apache-2.0（ADR 0027）；§1 结论 7、§2.5、§4 的 GPL 并入结论改为「仅作设计参照」，MIT 基底选型不受影响 |
| 2026-12-14 | v1.0 | 初版：Tabbit 实测、公开资料与开源方案对比，以及对 PI 浏览器的启示 |
