# Tabbit 调研（模块化）

- 版本：v2.3（2027-01-01 [06-Agent 面板与交互](06-Agent面板与交互.md) 按 2.3.18.0 增量实测工作台路由与右侧 AI 面板浮窗）
- 版本：v2.1（2026-12-30 [12-面板消息区富文本](12-面板消息区富文本.md) 按 2.2.29.0 增量重测 §5 / §10：本机文件路径的链接化与点击预览）
- 版本：v2.0（2026-12-18 [03-页面操作与执行范式](03-页面操作与执行范式.md) 新增 §9：潦草学者《The Bitter Lesson of Browser Use》官方复盘增量——Seed 1.8/2.0 GUI 模型边界、Google GLIC/APC 内核级集成未翻盘、Browser-use 转向时间线与 Playwright/CDP 两种 taste、Jev 小模型长程实测不支持、batch tools 误差累积；启示同步 [08](08-对本项目的启示.md) §1.7 / §6 / §7）
- 版本：v1.9（2026-12-17 [05-权限与安全](05-权限与安全.md) 新增 §3.1：本地任务破坏性命令门实测（2.0.50）——执行层只拦 `rm -f` 写法，模型改用 `rm -r` 后删除成功、不转交用户，附脱敏证据）
- 版本：v1.8（2026-12-12 新增 [14-功能状态对比矩阵](14-功能状态对比矩阵.md)：功能×状态注册表与发现机制——状态格模型（行为/结构/样式/文案四维）、逐格取证探针 `state-matrix-probe.cjs`（DOM 骨架+boundingBox+截图）与候选差异报告器 `state-matrix-diff.cjs`（脚本均未随库分发），补齐 doc 13 只测样式不测几何的盲区，每日点击测试改按注册表跑空白格）
- 版本：v1.7（2026-12-11 新增 [13-UI取证与样式对齐方法](13-UI取证与样式对齐方法.md)：调试端口路径 B 的全流程手册——虚拟化还原、样式链提取、token 映射与 PI 浏览器对齐落地，附可复用探针脚本）
- 来源：由四份历史报告重组而来——`Tabbit-技术调研报告`（v1.0）、`Tabbit-权限设计调研报告`（v1.0）、`Tabbit-Agent面板调研`（v0.1）、`Tabbit-深度调研报告`（v1.3）。原始文件已删除，逐节内容按模块迁入本目录，并按「一个事实只写一处」去重。
- 调研对象：Tabbit Browser（页问），覆盖公测期到 2.x，各模块记录对应版本。
- 渠道：公开资料与已发布版本的本机实测（界面操作、随包文件及可观察的运行时行为）。
- 置信度标注：**[实测]** 本机可验证 ｜ **[官方]** 官网/博客/发布会/工程文章 ｜ **[自述]** 产品方或侧边 AI 原话，未独立验证 ｜ **[二手]** 媒体转述、社区观察

---

## 模块地图

| 文件 | 基于版本 | 覆盖什么 | 什么时候读 |
|---|---|---|---|
| [01-产品与商业化](01-产品与商业化.md) | 1.23 → 2.0.45 | 定位、时间线、版本演进、功能全景、模型策略与定价、竞品格局、开放许可风险 | 判断定位差异、做功能取舍 |
| [02-架构与运行时](02-架构与运行时.md) | 2.0.45（抓包修正） | 浏览器形态、内嵌组件、进程与通信、本地任务网关、任务数据落盘、打包与许可 | 做架构决策、对照 ADR |
| [03-页面操作与执行范式](03-页面操作与执行范式.md) | 1.23 → 2.0.45 | Playwright/CDP 实现、分层、Codex 调用粒度、CLI 契约、benchmark、范式演变、路线竞争与模型侧证据（Seed/GLIC/Jev）、batch tools | 设计与实现浏览器工具层 |
| [04-上下文工程与交付物](04-上下文工程与交付物.md) | 2.0.45 | 上下文组装结论（引用内联、两层页面抽取、站点 recipe）、上下文压缩、交付物路径 | 设计上下文与产物链路；载荷细节转到 10 |
| [05-权限与安全](05-权限与安全.md) | 1.23 → 2.0.50 | 双模式、终点动作门、本地任务破坏性命令门实测、资源所有权 claim、登录态、提示注入与对照产品 | 设计权限模型（ADR 0005/0006） |
| [06-Agent 面板与交互](06-Agent面板与交互.md) | 2.0.45 + 2.3.18.0 增量 | 壳层触点、侧边面板与浮窗、输入器与模式系统、引用与妙招调用、工作台模块、设置页、工程优化清单、竞品对照、采纳建议 | 做任何 AI UI/交互设计 |
| [07-生态与扩展](07-生态与扩展.md) | 1.23 → 2.0.47 | 妙招、Skill 目录协议、Chrome 扩展兼容、站点 playbooks、WebMCP | 做扩展与能力开放 |
| [08-对本项目的启示](08-对本项目的启示.md) | 2.0.45 | 跨模块结论汇总、与 ADR 的映射、明确不采纳清单 | 决策前一次性对齐 |
| [10-AI 功能 UI 到接口映射](10-AI功能UI到接口映射.md) | 2.0.45 | 每个 UI 入口发给后端的载荷：composer（模式/模型/@ 引用/妙招 chip）→ `runs`，云端 join 事件与 `commands`，本地任务审批/模型档位与 `responses`，划词引用，B 站字幕感知，管理页接口 | 设计输入器、引用/上下文注入、本地任务网关与权限档位时对照 |
| [11-AI 站点黑名单](11-AI站点黑名单.md) | 2.0.45 | 「在以下网站或域名中，屏蔽AI功能」：设置页 UI、匹配算法（精确/模糊子串）、采集与引用组装层拦截、`tab_ai_privacy` 存储与账号作用域、组织策略通道、上游 Glic 同构机制对照 | 做站点级 AI 权限/隐私设置时 |
| [12-面板消息区富文本](12-面板消息区富文本.md) | 2.0.45（2026-12-30 补 2.2.29.0 增量） | 消息区富文本形态与交互：代码块头部（语言标签/下载/复制/折叠）、表格悬停动作（展开/CSV 下载/Markdown 复制）、裸链接识别、本机文件路径链接与点击预览、任务列表、公式、图片、长用户消息折叠、消息级复制格式；对比 PI 浏览器的追齐清单 | 改 Agent 面板消息渲染、代码块/表格/链接交互时 |
| [13-UI取证与样式对齐方法](13-UI取证与样式对齐方法.md) | 2.0.45（2026-12-11 实测） | 调试端口路径 B 全流程：启动验证 / CDP 连接 / 虚拟化还原 / cardChain 样式提取 / token 探针 / 状态态扫描 / 映射 PIB token / 落地验证文档；附可复用探针脚本 `tabbit-extract.cjs`（未随库分发）与坑清单 | 用户拿截图指出 PI 浏览器与 Tabbit 视觉差异、需要取真值对齐时 |
| [14-功能状态对比矩阵](14-功能状态对比矩阵.md) | 2.0.45（2026-12-12 机制验证） | 功能×状态注册表（格 id、驱动方式、最近对比、结论）+ 取证/对比流程 + 维护规则；附探针 `state-matrix-probe.cjs` 与差异报告器 `state-matrix-diff.cjs`（均未随库分发），证据落 evidence/<cell>/ | 每轮对比前扫空白格；回答「哪些状态从未对照过」「这轮测哪些格子」 |

`AI原生浏览器竞品全景调研.md` 不在本目录：它覆盖 Tabbit 之外的整个赛道，属独立主题。

### 原始分析附录（`_appendix/`，只读）

| 文件 | 内容 |
|---|---|
| [_appendix/抓取日志端点分析.md](_appendix/抓取日志端点分析.md) | 抓取日志的逐端点 schema、SSE 事件全集、系统提示词分节与工具定义清单（10 的原始依据） |
| [_appendix/应用包静态盘点.md](_appendix/应用包静态盘点.md) | 应用包与前端 bundle 的静态盘点：30 项功能入口、i18n 文案、设置键、`/api/` 端点全集（06/07/10 的原始依据） |

附录只作证据留存，结论一律写在正式文档里；附录更新后要同步正式文档。

## 阅读路径

- **只要结论**：本篇「关键结论速览」→ [08-对本项目的启示](08-对本项目的启示.md)
- **做架构决策**：[02-架构与运行时](02-架构与运行时.md) → [03-页面操作与执行范式](03-页面操作与执行范式.md) → [10](10-AI功能UI到接口映射.md) §1、§4、§5（三条链路的接口骨架）
- **做面板或输入器设计**：[06-Agent 面板与交互](06-Agent面板与交互.md) → [10](10-AI功能UI到接口映射.md) §2、§3（UI 元素到载荷的对照）
- **做权限设计**：[05-权限与安全](05-权限与安全.md) → [10](10-AI功能UI到接口映射.md) §5.1（审批三档的接口映射）
- **要拿参考实现的真实 DOM / 样式 / 交互**：本篇「本机取证方法」（先看能读到什么、面板 webview 的限制与两条补齐路径）

## 关键结论速览

1. **执行范式已转向 Coding-first**：公测期截图/DOM 逐步点击路线真实成功率约 60%，团队在看到 Codex 扩展用 for 循环完成 200+ 条配置后重做 Tabbit CLI（2026-08），接口分层为 Playwright 首选 → DOM-CUA → 视觉 CUA → 原始 CDP 兜底。与 ADR 0002 双范式判断一致。
2. **页面操作 = Playwright API + CDP over 继承 fd**：`chromium.connectOverCDP(transport)`，transport 是浏览器递给 Node 运行时的 socketpair；默认不开放 TCP 调试端口（唯一回环 59041 是带鉴权的 Local Agent HTTP API）。调试时可用 `--remote-debugging-port` 启动，不影响产品形态（2.0.45 实测）。
3. **Agent 与页面严格分层，对象不跨界**：Codex 只有 shell 工具，模型写的整段 JS 经 stdin 进入浏览器侧运行时，在 `node:repl` 里拿到真实 `page` 对象（同进程引用）。中间态留在 Node 内存，只有 `return` 值进上下文——这是 47.2% token 节省的主因。
4. **本地任务的模型请求走浏览器主进程网关**：codex-app-server（XPC）不直接出网，只连主进程回环端口；主进程经 NetworkService 把请求发到 Tabbit 后端的 Responses 接口，由后端做审计、计费、模型路由（2.0.45 抓包实测，见 [10](10-AI功能UI到接口映射.md) §5）。
5. **上下文由客户端抽取后内联发送**：@ 标签页、划词、当前页都是客户端把页面抽成 markdown 放进 `references`，服务端零抓取；页面内容 = 通用抽取 + 按域名注册的站点增强（B 站为字幕，取数在页面主世界复用登录态调站点接口）。
6. **权限模型不是弹窗**：对话只读 / 任务执行双轨，无逐次确认，靠「全程透明 + 随时打断 + 资源所有权 + 终点动作硬门」兜安全；本地任务另有审批三档（项目读写 / 智能审批 / 完全访问），映射为一个 `permissionPreset` 字符串。
7. **资源所有权是结构性边界**：任务开始时可列出全部标签页，但只能操作自己 claim 的标签页，一个标签页同一时间只归一个任务，浏览器侧强校验（2026-12-12 实测补充，见 ADR 0021）；外部变更必须带 `requestId` 防不安全重复。
8. **模型策略是托管聚合**：国内 10+ 国产模型 + 国际版海外旗舰，订阅制（免费周额度 + Pro 9.9 元/周）；本地任务模式已支持个人 API key（2.0.45 实测可用，模型列表带推理强度档位）。
9. **交付物有云端出口**：HTML 可一键发布成公开链接，与本项目纯本地交付约束相反，明确不采纳。
10. **生态靠妙招 + Skill 目录协议**：妙招按域名绑定（prompt 型/脚本型/任务型），Skill 遵循 `~/.agents/skills` 与 Codex/CatPaw 互通，兼容 Chrome 扩展商店。
11. **工程上值得抄的**：逐动作 receipt（含增量 outcome）、持久 REPL 作用域、`nextAction` 错误字段、`defer_loading` 工具定义延迟加载、执行步骤聚合与实时计时、引用块 + markdown 内联的上下文注入。
12. **2.0 交互形态（2026-12-06/07 实测 2.0.45，见 [06](06-Agent面板与交互.md)）**：产品改名「页问」；AI 触点收敛为壳层/侧边面板/网页工作台三层；深度研究等旧模式收敛为任务型妙招；划词自动挂引用块、云端任务自动建标签组 + 跟随/接管/终止三态、完成后用户评价表单。
13. **风险镜鉴**：read-frog GPL 争议（公测次日）、内嵌 Codex 未随包附 License/NOTICE、Arc/Atlas 停运揭示完整浏览器地基成本。
14. **站点黑名单是独立自研链路**（`mt_ai_privacy`，非 Glic pref）：拦截在内容采集与引用组装层（@ 菜单置灰、chip 提示、发送前剔除、云端服务端拒绝），不隐藏 AI 触点；匹配为精确/子串两种，无域名归一化，见 [11](11-AI站点黑名单.md)。
15. **本机文件路径在 2.2.29 已是一等引用**：本地任务消息里的本地路径链接会被识别（白名单根目录 / Windows 盘符 / `file://`，剥掉 `:行[:列]`），点击弹模态预览并内嵌内置扩展查看器；侧栏不嵌查看器，裸路径与 markdown 图片仍不处理，见 [12](12-面板消息区富文本.md) §5。

## 调研方法与局限

- 公开文章提供产品口径和量化数据，本机实测核对界面、随包文件与运行行为。
- 本机实测版本 1.23.15，验证期间自动更新至 1.24.11；2026-12-06/07 专项实测 2.0.45（UI 走查 + CDP/mitmproxy 接口抓取），版本号以 Info.plist 为准。
- 接口抓取环境：Tabbit 以 `--remote-debugging-port` + `--proxy-server` 指向 mitmproxy 启动；页面级 CDP 只能看到属于页面的请求，浏览器主进程发出的请求（本地任务网关、鉴权、模型目录）只有整浏览器代理能抓到；锁屏/窗口遮挡时页面 `visibilityState=hidden`，弹层不渲染、划词 overlay 不创建。
- 侧边 AI 回答含营销成分，只采信机制性描述，不采信价值判断。
- CSDN 存在多篇 AI 生成的伪「Tabbit 技术拆解」（声称 Phi-3 本地推理、WebAssembly 引擎等），与实际云端聚合格局不符，已剔除。

## 本机取证方法（对标 UI/交互时先看这里）

需要拿到参考实现的真实结构、样式和交互时，按下面走，不必靠截图猜。

### 1. 能直接读的：会话（工作台）标签页

- 工具：随 Tabbit 安装的 `~/.local/bin/tabbit-cli`（macOS/Linux；Windows 见 CLI 文档）。先 `diagnose`，确认 `controller: running`、`connection.browser: connected`。
- 目标：标题/URL 为 `https://web.tabbit.com/session/{id}` 的标签页（`data-route-kind="session"`）。它与侧边面板是**同一个 Next.js 应用的 `session` / `panel` 两个 surface，组件同一套**——面板里的 `data-local-agent-activity*`、`chat-progress-toggle--pill`、`data-local-agent-command-output` 在这里都能查到。
- 能力：读 DOM、读 `getComputedStyle`、读 CSS 变量，并且可以**真实点击/悬停**量交互变化（展开前后、按钮文案、滚动高度）。
- 用法要点：
  - 程序走 **stdin**（CLI 不接受位置参数）；脚本里用 `page.evaluate(() => …)` 取 DOM，`return` JSON。
  - 只读已有标签用 `--claim tab:<id>`；自己开的临时标签用完 `finish --discard`，已有标签用 `finish`（不关）。
  - 采样要**还原现场**：点开的开关/按钮都点回去；不要提交表单或改动用户内容。
  - 一次取样把「结构 + 各部位计算样式 + 交互前后快照」一起返回，避免反复往返。

### 2. 读不到的：侧边面板 webview

- 面板是 `chrome://glic/` 里的 `<webview src="web.tabbit.com/panel/{session}">`，**不是标签页**，`diagnose` 不列出；Tabbit 默认不开 TCP 调试端口（只有回环的本地 Agent 网关），所以外部枚举不到这个目标。
- 直接打开 `https://web.tabbit.com/panel/{id}` 也不行：页面能开，但卡在「正在加载 / 重试」——它依赖宿主侧 `__glicBootstrapPromise`，脱离侧边面板起不来。
- 后果：**结构与语义可以沿用会话页的实测结果；颜色、间距等 surface 相关 token 需要面板侧再确认**（已知差异：面板行用 `--intensity-60`，会话页用 `--intensity-40`）。

### 3. 补齐面板真值的两条路径

- **A. 面板 devtools Console 粘贴取证脚本**（不动浏览器）：在已打开的面板 devtools Console 里粘贴脚本（Chrome 首次要求先输入 `allow pasting`），脚本只读并还原现场，最后用 devtools 内置 `copy(JSON)` 放进剪贴板；协作方用 `pbpaste` 读取后逐项 diff。模板：

```js
(() => {
  const css = (n) => { if (!n) return null; const c = getComputedStyle(n); return { cls: (n.className || "").toString().slice(0, 140), color: c.color, bg: c.backgroundColor, font: `${c.fontSize}/${c.lineHeight} ${c.fontFamily.split(",")[0]}`, padding: c.padding, margin: c.margin, radius: c.borderRadius, maxHeight: c.maxHeight, overflow: c.overflow, gap: c.gap, w: Math.round(n.getBoundingClientRect().width), h: Math.round(n.getBoundingClientRect().height) }; };
  const out = { url: location.href, routeKind: document.querySelector("[data-route-kind]")?.getAttribute("data-route-kind"), viewport: { w: innerWidth, h: innerHeight }, nodes: [] };
  for (const [i, el] of [...document.querySelectorAll('[data-local-agent-activity-kind="commandExecution"]')].entries()) {
    const toggle = el.querySelector(".chat-progress-toggle");
    const wasCollapsed = toggle?.getAttribute("aria-expanded") === "false";
    if (wasCollapsed) toggle.click();
    const body = el.querySelector("[data-local-agent-command-output]");
    const pres = body ? [...body.querySelectorAll("pre")] : [];
    const more = body?.querySelector("button");
    const snap = () => ({ label: more?.textContent.trim() ?? null, expanded: more?.getAttribute("aria-expanded") ?? null, chars: pres[1]?.textContent.length ?? 0, lines: pres[1]?.textContent.split("\n").length ?? 0, clientHeight: pres[1]?.clientHeight ?? 0, scrollHeight: pres[1]?.scrollHeight ?? 0 });
    const before = snap();
    let after = null;
    if (more) { more.click(); after = snap(); more.click(); }
    out.nodes.push({ i, html: el.outerHTML.slice(0, 1200), row: css(el), toggle: css(toggle), main: css(toggle?.querySelector("span")), title: css(toggle?.querySelector("span")?.children[1]), state: css(toggle?.querySelector("span")?.children[2]), time: css(toggle?.querySelector("span")?.children[3]), chevron: css([...(toggle?.querySelectorAll("svg") ?? [])].pop()), body: css(body), command: css(pres[0]), output: css(pres[1]), more: css(more), exit: css(body?.querySelector("p")), vars: ["--intensity-5", "--intensity-40", "--intensity-60", "--text-tertiary"].reduce((a, k) => { a[k] = getComputedStyle(el).getPropertyValue(k).trim(); return a; }, {}), recentVsFull: { before, after } });
    if (wasCollapsed) toggle.click();
  }
  copy(JSON.stringify(out));
  return `dumped ${out.nodes.length} nodes`;
})()
```

- **B. 以调试端口重启 Tabbit**（全自动）：`--remote-debugging-port=9333` 启动后枚举 `/json/list`，找到面板 webview 目标直接读 DOM 与计算样式。代价是重启浏览器（登录态保留，未保存的页面状态会丢）；仅在需要多轮、批量取证时用。

### 4. 纪律

- 结论写回正式文档，原始抓取与含账号信息的截图只留本机、不入库。
- 实测值要标明取自哪个 surface（`session` 还是 `panel`），面板侧的差异登记进「未验证项」。

## 未验证项汇总

| # | 问题 | 原因 | 所在文档 |
|---|---|---|---|
| 1 | 站点黑名单遗留：云端名单同步通道、Glic 默认名单内容（Finch 参数）、划词 chip 是否被抑制、任务能否操作被屏蔽站点、策略 `AIPrivacyList` schema | 需运行时取证或真实任务；设置页 UI 与拦截层已完整实测，见 [11](11-AI站点黑名单.md) | [11](11-AI站点黑名单.md) |
| 2 | 「授权的受保护流程」是提示词层还是运行时强制 | 仅见 SKILL.md 文本约束，未见运行时拦截实证 | [05](05-权限与安全.md) |
| 3 | 电商任务是否真的止步于支付前 | 实测仅记录到加购与红包提醒 | [05](05-权限与安全.md) |
| 4 | 收藏语义索引实现（embedding/存储） | 无公开资料 | [04](04-上下文工程与交付物.md) |
| 5 | 「深度研究」小产品的具体工具编排 | 未实测 | [04](04-上下文工程与交付物.md) |
| 6 | Alt+Space 快捷框、计划审阅 UI、分享发布、多模型对比等 UI 形态 | 入口已见，流程未走完 | [06](06-Agent面板与交互.md) §12 |
| 7 | 前端代执行的浏览器工具完整清单、图片/文件引用与 `mounts` 载荷、定时任务创建链路 | 只观察到部分事件 | [10](10-AI功能UI到接口映射.md) §8 |
| 8 | 侧边面板（`panel` surface）与会话页（`session` surface）的样式 token 差异 | 面板 webview 无法从外部枚举，单独打开面板地址起不来；已知面板行用 `--intensity-60`、会话页用 `--intensity-40`，其余间距/字号未逐项实测，取证路径见「本机取证方法」 | [06](06-Agent面板与交互.md) |

## 外部来源总表

- 官方：https://www.tabbit.com/blog/2026-09-18-tabbit-cli-quick-start 、https://www.tabbit.com/blog/2026-10-27-tabbit-cli-engineering 、changelog 1.18/1.19/1.20
- 官方复盘：https://mp.weixin.qq.com/s/_naibi2haIyT6kIxd-AjBA （潦草学者《The Bitter Lesson of Browser Use》，2026-12，[03](03-页面操作与执行范式.md) §9）
- 一手访谈/复盘：[Founder Park 工程复盘](https://hub.baai.ac.cn/view/59891) · [公开访谈](https://tech.ifeng.com/c/8tpG7QqNDGL)
- 媒体与实测：https://www.nbd.com.cn/articles/2026-06-10/4422886.html 、https://sspai.com/post/106847 、https://news.qq.com/rain/a/20261113A0BKB200 、https://36kr.com/p/3846828295293186 、https://post.smzdm.com/p/ae6mkvrk
- 腾讯云开发者社区：2740048 / 2699833 / 2707096（GPL 事件）/ 2739390
- 提示注入：https://tech.ifeng.com/c/8m8Fqv4RYYZ

## 更新记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-11-30 | v1.0 | 四份历史报告拆为模块文件，补入 Codex 内嵌许可核查结论 |
| 2026-12-06 | v1.1 | 新增 09（AI 功能 UI 与交互全景专项，基于 2.0.45 实测与官方 changelog），06 补 2.0 版本说明 |
| 2026-12-06 | v1.2 | 事实归位聚合：09 的妙招交互细节迁入 07 §1、逐版时间线迁入 01 §2、启示迁入 08 §5；01 时间线补全 1.21–1.24/2.0.45 并修正 BYOK 结论；09 收窄为 2.0 交互专题 |
| 2026-12-07 | v1.3 | 09 并入 06，06 重写为 2.0.45 当前态（1.23 差异压成 §11）；新增 10 接口映射；04 瘦身为上下文组装结论；02/03 回写抓包实测修正（本地任务网关、面板宿主、调试端口）；两份原始分析转 `_appendix/` 并登记；未验证项按文档归位；索引加「基于版本」列与阅读路径 |
| 2026-12-07 | v1.4 | 新增 11（AI 站点黑名单专项：静态分析 + 2.0.45 本机实测 + 上游 Chromium 对照，四路并行调研）；确认黑名单为自研 `mt_ai_privacy` 链路、与 Glic 划词 pref 相互独立（修正 v1 附录 #27 的并系推测）；未验证项 #1 收敛为黑名单遗留问题 |
| 2026-12-08 | v1.5 | 新增 12（面板消息区富文本专项：2.0.45 实测代码块/表格/链接/任务列表/公式/图片/消息级交互及追齐清单） |
| 2026-12-08 | v1.6 | 新增「本机取证方法」：用 `tabbit-cli` 读会话页 DOM/计算样式/交互的可行范围与用法要点、面板 webview 读不到的原因、两条补齐路径（面板 devtools 取证脚本模板 / 调试端口重启）与取证纪律；未验证项新增 #8（两个 surface 的 token 差异） |
| 2026-12-11 | v1.7 | 新增 13（UI 取证与样式对齐方法）：B-008 对齐时把调试端口路径 B 跑通成手册——端口归属验证、虚拟化还原、自有文本节点匹配、cardChain 样式提取、token 探针、状态态扫描、映射 PIB token 与落地验证；附可复用探针脚本 tabbit-extract.cjs |
| 2026-12-12 | v1.8 | 新增 14（功能状态对比矩阵）：功能×状态注册表与发现机制——状态格模型（行为/结构/样式/文案四维）、逐格取证探针 state-matrix-probe.cjs 与候选差异报告器 state-matrix-diff.cjs，补齐 doc 13 只测样式不测几何的盲区，每日点击测试改按注册表跑空白格；正文、索引与更新记录中的旧代号统一为现名（ADR 0023） |
| 2026-12-18 | v2.0 | 03 新增 §9（潦草学者《The Bitter Lesson of Browser Use》官方复盘增量：Seed 1.8/2.0、GLIC/APC、Browser-use 转向时间线、Jev 实测、batch tools 误差累积、eval_javascript 时间线）；08 §1 补第 7 条、§6 补「小模型接管单步决策」不采纳项、§7 补 WebMCP 跟踪项；外部来源总表补复盘链接 |
| 2026-12-20 | v2.0（纠错） | 指向未跟踪探针脚本（tabbit-extract.cjs、state-matrix-probe.cjs、state-matrix-diff.cjs）的 Markdown 链接改为代码形式并标「未随库分发」（公开文档链接规则） |
| 2026-12-30 | v2.1 | 12 按 2.2.29.0 增量重测 §5 / §10：本机文件路径的链接化与点击预览（内嵌扩展查看器）、侧栏差异与缩略图边界；关键结论速览补第 15 条 |
| 2027-01-01 | v2.2 | 06 按 2.3.18.0 增量实测工作台导航：项目/定时任务/会话复用当前标签与文档，输入器「管理项目」新建相邻标签，工作台页保留右侧 AI 面板并同步当前页 chip |
| 2027-01-01 | v2.3 | 06 增测右侧 AI 面板浮窗：同 WebContents 的停靠/浮窗往返、原生窗口几何与真实拖动缩放、关闭与切回行为；补 GlicFloatingUi 实现依据 |
