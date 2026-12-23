# Tabbit Browser Agent 侧边面板 — 桌面调研报告

- 范围：Tabbit 的 Agent 侧边面板与同类产品的交互设计。本文记录调研阶段的观察与对 PI 浏览器的设计建议。
- 可复核的产品观察见 [Tabbit 面板实测](../../../../research/tabbit/06-Agent面板与交互.md)、[执行范式调研](../../../../research/tabbit/03-页面操作与执行范式.md)及公开产品资料。

---

## 一、Tabbit 面板相关（功能 / 实现原理 / 工程优化）

### 1.1 面板功能

- 侧边面板可在浏览网页时打开。输入器支持引用页面、收藏或文件，也能切换对话与任务模式。[面板实测](../../../../research/tabbit/06-Agent面板与交互.md)
- 妙招将提示词、脚本或任务做成可重复使用的入口。截图可作为消息附件，工具执行和生成的文件会在会话中呈现。[面板实测](../../../../research/tabbit/06-Agent面板与交互.md) · [生态与扩展](../../../../research/tabbit/07-生态与扩展.md)
- 面板任务与浏览上下文可以分开组织。单独的任务标签组能保留执行现场；面板负责展示步骤与可介入的入口。[官方工程复盘](https://hub.baai.ac.cn/view/59891)

### 1.2 已知问题与局限（面板相关）

- 旧版公开评测观察到对话入口有登录要求。多页任务仍受网站改版、动态界面与执行引擎能力限制，生成的文件也需要核对格式和内容。[公开评测](https://www.tmtpost.com/8030487.html)

### 1.3 实现原理（面板及其与执行层的关系）

1. Tabbit 基于 Chromium。任务的页面和执行状态与侧边交互分层，面板可展示进度，同时让用户继续浏览。[架构实测](../../../../research/tabbit/02-架构与运行时.md)
2. 公开工程复盘记录了 Playwright、DOM 操作、视觉操作和 CDP 的分层路径。对外 CLI 可以接收整段 JavaScript，并返回结构化结果与回执。[执行范式调研](../../../../research/tabbit/03-页面操作与执行范式.md)
3. CLI 用随包的 `SKILL.md` 介绍调用方法；应用的妙招目录支持按域名判断是否可用。[生态与扩展](../../../../research/tabbit/07-生态与扩展.md)

### 1.4 工程优化（公开数据与做法）

公开工程复盘分别比较了整段脚本执行与逐步操作的成本和耗时，结果与所用模型及题集有关。实验版本、题量和指标口径见 [执行范式调研 §6](../../../../research/tabbit/03-页面操作与执行范式.md#6-benchmark-与量化数据-官方)。

---

## 二、竞品 Agent 面板形态对比（Dia / Arc / Comet，附 Atlas）

### Dia（The Browser Company）

1. **输入框即唯一入口**：新标签页只有一个输入框，网址 / 搜索 / AI 提问同一入口；提问后弹 Google / Chat 二选一候选，「AI 不会是一个按钮，而是环境」。
   - 来源：baijiahao.baidu.com/s?id=1828992811490150801（2025）；tuoluo.cn/article/detail-10121127（2025）
2. **Chat 面板依附页面存在**：主页打不开 AI 侧边栏，必须进入具体网页后点右上角 chat 或 **Cmd+E** 唤起——聊天天然与当前页上下文绑定。
   - 来源：微博万字四浏览器评测 weibo.com/ttarticle/p/show?id=2309405195856386588788（2025）
3. **chat with tabs**：`@` 引用已打开标签页作为上下文，跨标签综合问答。
   - 来源：同上；zhuanlan.zhihu.com/p/1921507875450250328（2025）
4. **Skills + Personalize**：自定义快捷指令（提示词封装）；Personalize Dia 设定回答风格 / 人设，持久影响面板输出。
   - 来源：tuoluo.cn 10121127；baijiahao 1836973080658329998（2025）
5. **无真 Agent 执行**：以对话 / 写作 / 编程三卡片为主，Agent 自动化能力弱（2025 年各评测共识），公司后被 Atlassian 收购，方向转向企业场景。
   - 来源：少数派 sspai.com/post/106847（2026-03）

### Arc（The Browser Company，已停更）

1. **Arc Max 五件套**（2023-10 上线）：Ask on Page（Cmd+F 页内问答）、5-Second Previews（Shift+hover 链接出摘要）、Tidy Tab Titles（AI 重命名标签）、Tidy Downloads、Command Bar 内 ChatGPT。
   - 来源：uisdc.com/arc-2（2023-10）；zhuanlan.zhihu.com/p/664795806（2023）
2. **反「侧边栏 ChatGPT tab」立场**：Josh Miller 明确批评「不能单单在侧边栏提供个 ChatGPT 的 tab 就算完」，AI 功能全部做成**嵌入既有操作的微交互**（页内问答、悬停预览），而非常驻面板。
   - 来源：uisdc.com/arc-2
3. Arc 把 AI 交互放进页面内问答、悬停预览等浏览器操作，提供了把功能放在操作现场的参照。

### Comet（Perplexity）

1. **常驻侧边栏 Assistant**：右上角 Assistant 标识点击召唤，随时理解当前屏幕 context，帮助填信息 / 答疑。
   - 来源：36kr 36kr.com/p/3427783658638723（2025）；微博四浏览器评测
2. **跨标签情境感知**：把「每个标签页是信息孤岛」连为统一智能体——可跨所有打开标签总结、综合信息（smart summarization across tabs）。
   - 来源：163.com/dy/article/K4ETOPNM05119FMA（极客公园，2025）；Google Play Comet 应用页（2026-10 更新）
3. **代理执行可见可介入**：多步任务（如「找某司 5 年经验斯坦福工程师→整理表格→邮件发送」）自主执行；官方明确「you can see exactly what actions your Comet Assistant is taking, and **step in at any time**」。
   - 来源：36kr 3427783658638723；Google Play 应用页
4. **语音 + 移动端**：Voice Mode 与所有打开标签对话；移动端定位为「口袋里的 agentic browser」。
   - 来源：Google Play 应用页（2026-10）

### 附：ChatGPT Atlas（OpenAI，2025-10）

- 侧边栏「随行聊天」（任意页面唤起、理解当前页）、浏览器记忆（可查看 / 归档 / 删除）、**Agent Mode**（付费档预览，**每步执行前征求用户确认**）、页面可见性开关（逐站控制 ChatGPT 是否可读）。
- 来源：澎湃 m.thepaper.cn/newsDetail_forward_31825280（2025-10）；少数派 sspai.com/post/103275（2025-10）

### 形态小结

- Tabbit、Comet 和 Atlas 都把侧边栏作为浏览中的 AI 入口。Dia 把入口绑定到页面，Arc 多用页内与悬停操作。
- 多步任务应呈现当前步骤和中间结果，提供及时可见的停止或接管入口。

---

## 三、工程实践提炼（做法 + 为什么 + 我们能否直接采用）

### 实践 1：Electron 布局用 WebContentsView 承载页面，面板是壳 UI 的一部分

- **做法**：嵌入第三方网页用 `WebContentsView`（由主进程创建、定位、缩放），不要用 `<webview>` tag（Electron 官方明确不推荐，架构变动大）；侧边面板与网页视图并列，由主进程统一布局。
- **为什么**：WebContentsView 不属于 DOM、独立进程，面板 UI 与网页内容彻底隔离；面板不会被页面 CSS/脚本影响，窗口缩放时由主进程精确控制几何（官方 2026 年还在修 resize 相关 bug，说明这是活跃维护路径）。
- **我们能否直接采用**：**能**。与 ADR 0003（Agent 跑 utility process、壳与 Agent 一条 MessagePort）天然契合：渲染进程壳 UI 内含面板，网页用 WebContentsView 承载。
- 来源：Electron 官方文档 electronjs.org/docs/latest/tutorial/web-embeds（长期有效）；electronjs.org/blog/tags/internals

### 实践 2：流式 Markdown 增量更新

- 流式 Markdown 可复用已完整解析的块，只更新尚在接收的块。对很长的会话，列表虚拟化和批量更新可以减少渲染开销。
- PI 浏览器将分块增量更新保留为长会话卡顿时的候选优化。[富文本调研 §10](../../../../research/tabbit/12-面板消息区富文本.md)

### 实践 3：Agent 状态外化为「任务面板」，而非塞进聊天流

- 任务面板提供执行步骤、中间结果和停止入口，使用户能检查进度并介入。先把这些能力放在常用交互路径上，再根据实际使用增加复杂视图。[产品需求 §5.3](../../../../product/开源Agent浏览器-需求文档-v0.1.md)

### 实践 4：Prompt 前缀稳定性设计 + 长会话压缩，把缓存命中率当基建指标

- 对支持提示缓存的模型，把较稳定的系统提示与工具说明放在前面，逐轮更新的对话消息放在后面。长会话按模型能力选择恢复或压缩历史，并以实际 token 用量验证效果。

### 实践 5：执行层做「逐步指令 + requestId receipt」的 JSON 边界，面板只是边界的一个消费者

- 壳与 Agent 通过 `MessagePort` 交换任务事件；面板和外部 CLI 可以复用执行与回执能力。回执用请求标识关联到本次操作，便于检查结果和恢复任务。[ADR 0003](../../../../adr/0003-playwright-cdp-utility-process.md) · [ADR 0028](../../../../adr/0028-external-agent-cli.md)

### 备选（P1+，Demo 不做）：生成式 UI 协议（A2UI）

- A2UI 用结构化数据描述界面，由客户端登记的组件渲染。PI 浏览器的交付物是自包含 HTML，面板里的动态表单是独立的设计议题。[A2UI 项目](https://github.com/google/A2UI)

---

## 四、信息可信度备注

公开产品材料适合核对入口和展示形态。动画、空闲态、错误态和长任务通知依赖版本，规格以对应版本的界面实测为准。[UI 对齐矩阵](../../../../reference/ui-parity-matrix.md)
