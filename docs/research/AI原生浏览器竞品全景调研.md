# AI 原生浏览器竞品全景调研（Tabbit 之外）

- 调研时间：2026-11-30
- 版本：v1.2（2026-12-14 协议口径注记，见文末更新记录；正文为 2026-11-30 时点快照）
- 调研方式：外部公开资料（web_search），未使用内部资料
- 用途：验证 OpenAgentBrowser 的差异化定位（独立 Electron 浏览器 + 纯 BYOK + 纯本地交付 + AGPL-3.0 开源）是否仍成立，为产品与架构决策提供参照
- 关系：Tabbit 本身的拆解见[Tabbit 调研（模块化）](tabbit/README.md)系列，本文不重复；本文覆盖 Tabbit 之外的整个赛道

---

## 一、核心发现（TL;DR）

1. **「独立 AI 浏览器」赛道在 2026 年出现明显退潮与分化**：OpenAI 的 ChatGPT Atlas 已于 2026-08-09 停运（存活 292 天），能力收回 ChatGPT/Codex；The Browser Company 的 Arc 也宣布 2026-12-22 停服。教训一致：**维护一款完整浏览器的基础成本（扩展、密码、IME、DevTools、安全更新）远超 AI 能力本身**。
2. **闭源产品全部是云端聚合订阅模式**：Perplexity Comet（Max 订阅）、Dia、Opera Neon、夸克、360 均绑定自家模型与账号体系。**没有任何主流闭源产品做 BYOK**——Tabbit 调研结论在更大范围内成立。
3. **开源路线存在两个近邻，但都没占住 OpenAgentBrowser 的位置**：BrowserOS 经物种修正更接近「面向 Agent 的浏览器」（见 §五.1），ego lite 浏览器本体闭源免费、只开源 skill。**「开源浏览器本体 + 纯 BYOK + 纯本地交付」的 AI 原生浏览器仍是空位**。
4. **Coding-first 执行范式获得独立佐证**：ego lite（2026 年开源、4-6 个月拿下 14.7K-18K star）的核心理念就是「Code Base，不是 CLI Base」——与 Tabbit CLI 的 Coding-first 转型相互印证，支持 [ADR 0002](../adr/0002-reuse-pi-agent.md) 的 pi codemode 决策。
5. **「本地 CDP + 复用登录态」已成主流技术共识**：月之暗面 Kimi WebBridge（2026-05）明确采用原生 CDP 直连、会话镜像复用登录态、数据不出本机——与 [ADR 0003](../adr/0003-playwright-cdp-utility-process.md) 的 connectOverCDP 路线同向。

## 二、赛道地图

按产品形态分三类：

| 形态 | 代表 | 与 OpenAgentBrowser 的关系 |
|---|---|---|
| A. 独立 AI 浏览器（闭源云端） | ChatGPT Atlas（停）、Perplexity Comet、Dia、Opera Neon、Fellou、夸克、360 | 直接对标；差异在 BYOK/本地/开源 |
| B. 面向 Agent 的浏览器（智能在浏览器外，供 Claude Code/Codex 等外部 Agent 操控） | chrome-devtools-mcp、Kimi WebBridge、browser4agent、Opera Browser Connector、BrowserOS（偏此类） | 非同物种；技术路线参照（本地 CDP、登录态复用、控制面设计） |
| C. Agent 浏览器基础设施/框架 | Browser Use、Stagehand、Browserbase、Vercel agent-browser、ego lite | 非终端产品，但争夺同一批用户心智 |

**物种判别标准**：「AI 原生浏览器」= Agent 寄生在浏览器内、AI 是第一交互范式，砍掉 AI 产品不成立（Tabbit/Comet/Dia/夸克）；「面向 Agent 的浏览器」= 浏览器只是能力端点，智能在外部编码 Agent，砍掉 Agent 只剩一个带工具端点的 Chromium。两者技术栈重叠（登录态复用、页面操作工具化），但产品形态与竞争对手完全不同。

## 三、海外独立 AI 浏览器

### 1. ChatGPT Atlas（OpenAI）——已停运，最重要的一面镜子

- 发布 2025-10-21，停运 2026-08-09，共 292 天。能力转入 ChatGPT 桌面应用、Chrome 扩展/sidebar 与 Codex，官方口径「将浏览器智能体能力引入 ChatGPT 和 Codex」。
- 架构：Chromium 内核 + 自建 **OWL（OpenAI Web Layer）**，把 Chromium browser process 与用 SwiftUI/AppKit/Metal 重建的原生界面分离。
- 停运原因（多方复盘一致）：① 做完整浏览器要持续补齐扩展、密码、Cookies、IME、DevTools、安全更新等成熟浏览器已有能力，投入无底洞；② Agent 体验不稳定（The Verge 实测：Amazon 加购约 10 分钟，同期 Comet 约 2 分钟；长流程任务仍需用户持续干预）；③ 与 ChatGPT 主入口重复，「Atlas 死于 ChatGPT」。
- 来源：https://baijiahao.baidu.com/s?id=1873129342904934007 、https://www.tmtpost.com/8068694.html

### 2. Perplexity Comet

- 2025-07-09 上线（需 Max 订阅），Chromium 内核 + 内置 Comet Assistant；2026-03-10 登陆 iOS，至此 Mac/Windows/Android/iOS 全平台。
- 定位「Agentic Browser」：理解网页、代执行任务、管理标签页；Perplexity 公司估值 2026-08 后超 300 亿美元，浏览器是其「Agent 需要浏览器作为操作环境」判断的落地。
- 纯云端订阅制，无 BYOK。
- 来源：https://www.donews.com/news/detail/8/6460756.html 、https://baike.baidu.com/item/Perplexity/69888948

### 3. Dia（The Browser Company）

- 2025 年初推出，Arc 的 AI-first 继任者；**Arc 已宣布 2026-12-22 停服、数据 30 天内删除**——团队彻底转向 Dia。
- 差异化能力：Morning Brief（整合日历/收件箱/链接）、跨上下文问答（GSuite、Slack、tabs）、自定义 Skill 工作流；macOS 14+（M1+）优先。
- 来源：https://segmentfault.com/a/1190000047768347 、https://www.163.com/dy/article/LCPF6AFC05561FZQ.html

### 4. Opera Neon

- Opera 的「experimental agentic browser」，定位研究/导航/创作/完成任务；集成 **MCP 与 Opera Browser CLI**，外部 Agent 可接入。
- Opera PC 端用户 2026-11 突破 1 亿；同厂还推出 Browser Connector（把浏览器上下文共享给 ChatGPT/Claude 等）与 WebAI（网站可调用本机模型）——「浏览器侧把上下文开放给外部 Agent」的代表性思路。
- 来源：https://www.opera.com/zh-cn/download 、https://stock.10jqka.com.cn/20261116/c681877203.shtml

### 5. Fellou（中国创业者出海）

- Authing 创始人谢扬创立，2025-04 发布，提出「行动型浏览器（Agentic Browser）」：深度行动、主动智能、混合影子空间（隔离任务执行环境）、Agent 网络。
- 2.0（2025-06）任务成功率 31%→80%，平均任务耗时约 3.7 分钟；底层 **Eko 框架已开源**（GitHub FellouAI/Eko，v4.1.3，2026-03 仍在迭代，支持浏览器/计算机双环境、依赖感知并行、暂停恢复）。
- 来源：https://baike.baidu.com/item/Fellou/67334471 、https://github.com/FellouAI/Eko

## 四、国内产品

### 1. 夸克（阿里）

- 阿里 AI 旗舰应用，2026-06 MAU 约 1.59 亿（全球 AI 应用第 5）；PC 端定位「AI 浏览器」，内置 Qwen/千问助手（侧边栏、划词、截屏），2025-03 升级「AI超级框」。
- 与本项目相关的关键点：夸克**把浏览器、网页、网盘、文件处理能力开放给外部 AI Agent**——与 OpenAgentBrowser「能力开放而非封闭」方向一致，但它绑定自家账号与云端。
- 来源：https://baike.baidu.com/item/夸克/23394027 、https://mydown.yesky.com/pcsoft/413566915.html

### 2. 360

- 360AI 浏览器：AI 搜索/摘要/思维导图等叠加型功能（行业普遍评价：国内多数产品是「传统浏览器 + AI 模块」，与深度代理式有差距）。
- 值得单独注意：360 人工智能研究院的 **VisFlow 浏览器智能体**——「从你的演示中学习，像人一样看屏幕、做判断、去执行」，走演示学习路线。
- 来源：https://research.360.cn/ 、https://soft.3dmgame.com/down/382781.html

### 3. Kimi WebBridge（月之暗面）——技术上最值得对标的一环

- 2026-05-15 发布。不做独立浏览器，而是「浏览器扩展 + 系统级本地桥接服务」双进程架构；**原生 CDP 直连（明确不依赖 Puppeteer/Playwright 封装层）**，扩展注入用户当前活跃的常规浏览器窗口，完整复刻网络栈与存储上下文（会话镜像），复用登录态。
- 端侧隐私默认：指令解析、DOM 分析、截图全部本地内存完成，桥接服务不缓存不上传。兼容 Kimi Code、Claude Code、Cursor、Codex 等；固定流程可固化为不消耗 token 的专用 CLI。已集成进 Kimi Work Beta（2026-06，本地 Agent 操作系统形态，Agent Swarm 最多 300 子 Agent）。
- 对本项目的意义：印证「本地 CDP + 登录态复用 + 外部 Agent 可接入」是被主流玩家验证过的技术路线；同时说明大厂正选择**不做独立浏览器**，而是寄生在 Chrome 上。
- 来源：https://baike.baidu.com/item/Kimi%20WebBridge/67801997 、https://www.163.com/dy/article/KUTAU1210512B07B.html

## 五、开源路线（与本项目同赛道，重点）

### 1. BrowserOS（browseros-ai，前身 Nxtscape）——开源，但更接近「面向 Agent 的浏览器」

- 自称「开源 Agentic browser，Atlas/Comet/Dia 的替代品」：从 Chromium 内核层面改造，隐私优先、数据处理优先本地；内置 53+ 浏览器自动化工具，支持 MCP（Claude Code/Cursor 可直接指挥）。仓库极活跃（4000+ commits，2026-10 仍在提交），形态是 Chromium fork，长期内核维护成本是它要独自扛的。
- **物种修正（2026-11-30 复核）**：其架构重心（`browseros-agent/apps/controller-ext`：后台 service worker + WebSocket 客户端 + actions/adapters）与差异化（53+ 工具、MCP 接入）都压在「让外部编码 Agent 操控浏览器」上，内置 AI 助手偏薄——按上文判别标准，它更接近 B 类「面向 Agent 的浏览器」，营销口径（对标 Atlas/Comet/Dia）与实际物种不一致。
- 对本项目意义相应变化：它不是「开源 AI 原生浏览器」的直接对标，但作为 Chromium fork 的维护成本教训仍有效；其控制面设计可作 B 类参照。
- 来源：https://github.com/browseros-ai/BrowserOS 、https://blog.csdn.net/weixin_27031001/article/details/160722954

### 2. ego lite（Citro Labs）——最近的直接参照物

- 2026-04-16 建仓，4-6 个月 14.7K-18K star；定位「你和 AI Agent 并行工作的浏览器」：**Space 隔离工作区**（人的标签页与 Agent 任务互不抢占，可随时切入接管处理验证码）、一键继承 Chrome 登录态/Cookie/扩展、内核级页面快照（Shadow DOM/跨域 iframe 稳定）。
- 执行范式与本项目高度同源：**Code Base 而非 CLI Base**——把浏览器能力暴露为 JS 函数，Agent 一次输出多步代码跑完，官方 benchmark 称复杂任务快 2.5 倍、token 更省（口径未独立核验）。
- 关键差异：**浏览器本体闭源免费**，仓库（MIT）只开源 skill/CLI；macOS 优先，Windows 有包、Linux 在路线图。也就是说，「开源浏览器本体」这个位置它没有占。
- 来源：https://cloud.tencent.com/developer/article/2739390 、https://zhuanlan.zhihu.com/p/2098696544073659255 、https://blog.csdn.net/wukuncsdn/article/details/164340560

### 3. 基础设施/框架类（非终端产品）

| 项目 | 定位 | 备注 |
|---|---|---|
| Browser Use | 浏览器 Agent 框架 | 10 万+ star 常青树，已发 1.0；Python 生态 |
| Stagehand（Browserbase） | Agent 浏览器 SDK | act/observe/extract 三原语，2.6 万 star，MIT；「密码只待在你自己的代码里，不进模型上下文」的 observe 模式值得借鉴 |
| Browserbase | 云端浏览器基础设施 | 成立一年估值上亿美金，Agent 云执行环境 |

### 4. chrome-devtools-mcp（Chrome 官方）

- MCP 服务，让编程 Agent 操控真实 Chrome，58.1K star；非独立浏览器，但代表 Chrome 官方下场做 Agent 接口。

### 5. browser4agent（mantou132，开源）——B 类物种最纯粹的样本

- 浏览器扩展 + Native Messaging Host 双进程，让任何 MCP 客户端（Claude Code/Codex/Cursor/Zed 等）用你的真实浏览器和登录态，本机通信、无云端、无遥测。
- 值得借鉴的工程细节：页面工具返回结构化数据而非整页塞给模型（700 条评论的 HN 帖约 8.4 万 token，对比 Playwright MCP 约 39 万）；工具集市场（社区订阅/自写页面工具，网站可经 WebMCP 暴露工具）；明确披露提示词注入风险。
- 来源：https://github.com/mantou132/browser4agent

- 来源：https://cloud.tencent.com/developer/article/2795061 、36kr 报道 https://36kr.com/p/3271114913128836

## 六、对 OpenAgentBrowser 的启示

1. **定位空位确认**：全部闭源产品都是「云端聚合 + 订阅 + 自家模型」；开源侧经物种修正后更空——BrowserOS 属 B 类「面向 Agent 的浏览器」，ego lite 浏览器本体闭源。「开源浏览器本体 + Electron（非内核 fork）+ 纯 BYOK + 纯本地交付」的 A 类 AI 原生浏览器位置在 2026-11 仍无人占据。
2. **Atlas/Arc 双停运是本项目最重要的风险提示**：完整浏览器的地基成本（兼容性、IME、密码管理、DevTools、安全更新）是压垮 OpenAI 和 TBC 的主因。对策与现行架构一致——不自研/深度 fork 内核（Electron 跟随），UI 对齐 Chrome 基线降低用户预期差，把投入集中在 Agent 与交付物上。
3. **Coding-first 与本地 CDP 两条技术判断均获行业印证**：ego lite 的 Code Base 范式佐证 ADR 0002（pi codemode）；Kimi WebBridge 的原生 CDP + 会话镜像佐证 ADR 0003（connectOverCDP 复用登录态）。
4. **「能力开放给外部 Agent」成为新共识**：Opera（MCP + CLI）、夸克（能力开放给 Agent）、Kimi WebBridge（兼容任意编码 Agent）。本项目基于 pi 的 `pi.registerTool` 扩展体系天然顺应这一方向。
5. **可借鉴的具体设计**：ego lite 的 Space 隔离（人与 Agent 不抢标签页）与「切入 Agent 空间处理验证码」的接管交互；Stagehand 的 observe 模式（敏感信息不进模型上下文）；Fellou 的影子空间。这些均可在 Demo 后的产品化阶段评估，不进入当前 M0 范围。

## 更新记录

| 日期 | 版本 | 变更内容 |
|---|---|---|
| 2026-11-30 | v1.0 | 首次发布：Tabbit 之外的 AI 原生浏览器全景调研（Atlas/Comet/Dia/Opera Neon/Fellou/夸克/360/Kimi WebBridge/BrowserOS/ego lite/框架类），及对 OpenAgentBrowser 定位的六条启示 |
| 2026-11-30 | v1.1 | 物种修正：新增「AI 原生浏览器 vs 面向 Agent 的浏览器」判别标准；BrowserOS 重分类为 B 类（控制面为主、内置 AI 薄）；新增 browser4agent 条目；启示 1 结论相应加强 |
| 2026-12-14 | v1.2 | 口径注记（不改历史正文）：项目已更名 PI 浏览器（ADR 0023），开源许可证已由 AGPL-3.0 改为 Apache-2.0（ADR 0027）；正文的旧代号与 AGPL 定位描述为 2026-11-30 调研时点原貌，「AGPL 开源防闭源套壳」这条差异轴不再成立 |
