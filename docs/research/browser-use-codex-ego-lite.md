# Browser Use 实现：Codex App 与 ego lite（第三方逆向分析）

- 版本：v1.0
- 性质：对标调研。核心材料为公众号逆向分析文章（非官方），Codex App 与 ego lite 的内部实现细节**均未经本仓库独立验证**；引用其结论时须保留此标注。
- 回答的问题：新一代 Browser Use 的通用主链路是什么；Codex / ego lite / Tabbit / OpenAgentBrowser 在感知、执行、通道、安全四层的实现差异；对本项目的可借鉴点。

---

## 1. 文章主链路：新一代 Browser Use 的共同形态

文章（《小议 Browser Use 与 Computer Use 的设计与实现》，公众号 gaocedidi，2026-12）认为上一代「二三十个原子 MCP 工具」路线有三个致命问题：工具 schema 占上下文且每步一次 LLM 往返；整页 HTML 或纯截图的页面表示要么噪音大要么精度差；真实浏览器有跨域 iframe、Shadow DOM、反爬合成事件检测、原生弹窗卡死、点击后未 settle 等工程陷阱。

新一代方案（Codex App 与 ego lite）的共同主链路：

1. **Snapshot**：工程侧把页面压缩成带短数字编号的轻量文本树（跨 iframe），连同按需文档喂给模型。
2. **Plan / Code-Act**：模型输出一整段 JavaScript（点击、输入、循环、等待组合在一次返回），不再是单步原子调用。
3. **Grounding**：本地确定性代码拿编号反查底层节点，穿透 Shadow DOM 与跨进程 iframe，滚动进视口、命中测试、算真实坐标——不是视觉模型猜像素。
4. **Act & Bridge**：经 CDP 或内核 IPC 从宿主层注入可信输入（绕过页面伪造事件检测）；原生弹窗、文件选择框由底层协议桥接，不卡死流程。
5. **Settle & Observe**：动作后等导航/异步落定，采集新快照（或 diff）作为本次执行返回值，进入下一轮。

与 Tabbit 官方复盘（[03-页面操作与执行范式](tabbit/03-页面操作与执行范式.md) §7）的范式演变结论一致：Code-Act 单轮多步取代原子工具多轮往返是方向；Tabbit BU Bench V1 的 -47.2% 输入 token 是该方向的量化背书。

## 2. Codex App 与 ego lite 的实现对比 [文章逆向，未独立验证]

| 维度 | Codex App | ego lite |
|---|---|---|
| 执行载体 | 常驻 JS REPL（node_repl → 迁移中 cua_repl；约 22MB Rust 二进制），`js` / `js_reset` 两入口；`turn_ended` 钩子每轮清理临时剪贴板、临时标签页、CDP 连接；跨轮顶层变量与页面句柄留存 | 复用宿主 Agent 的 Shell 工具，`ego-browser nodejs <<'EOF'` 跑短生命周期嵌入式 Node v26；跨轮状态靠 append-only 版本化 JSON 账本持久化（顺带规避 Windows 文件锁冲突） |
| 通道 | 标准 Chrome 外部驱动，CDP | 自有 Chromium fork，Named Mojo IPC（ipcz），**无 `--remote-debugging-port`** |
| 感知层 | 4.08MB Brotli → 20.2MB WASI 模块，源码为内部 Swift 库 ComputerUseCore。CDP 拉原始结构（DOMSnapshot / AX 树）喂进 Wasm：清洗为 macOS 风格 AX 角色、拍平布局层、关联表单标签、分配编号；与上一轮 Revision 算**结构化 diff**（变更/新增/删除，仅首次全量）；Revision 留在 Wasm 线性内存供下轮反查 | Chromium 内核层 C++ 视口快照：默认 `only_within_viewport`，屏外裁掉、末尾提示 `[more content below the viewport]`；**无跨轮 diff、无状态**；grounding 双轨 `@ref` 短编号 + `loc=css:/role:` 稳定选择器，穿透 Shadow DOM 与跨进程 iframe，要求唯一命中否则报错 |
| 文档工程 | 三层渐进式：绑定时注入、按需检索、高敏 CDP/鉴权调用前强制校验已读；compaction 后上下文丢失有 `rewriteDocumentation()` 恢复约定 | 常驻 SKILL.md 仅 36 行，入口命令从 C++ 二进制输出按 OS 裁切的 doc（带版本哨兵防截断）；废弃接口用 acorn 解析 JSDoc AST 纠正 |
| 防幻觉 | 标签页列表显式标 untrusted；@Tab 引用 URL/标题漂移 fail-closed | 外层全局作用域拦截 `document`/`localStorage` 等误写（点名让放 `page.evaluate()`）；硬 Stop 时丢弃缓冲业务日志，防半截日志误导重试 |
| 安全 | 宿主层软边界：四级确认、browserAuth 不透明凭据句柄（明文密码不进上下文）、禁 localhost/127.*/169.254.*、Rust Guardian 分类器（执行高危 REPL 调用前带前 5 步 + 预测后 2 步审查） | 内核硬隔离：TaskSpace 模型（用户接管或 18 种系统权限提示弹出任一，浏览器主进程硬性拒绝 agent 全部变更与 CDP 调用）；内核默认拒绝 CDP 读 cookie；私有 `egoAutomated` 域隐藏 `Runtime.consoleAPICalled` 等自动化侧信道 |
| 工程补丁 | 训推一致 + 跨平台复用（Wasm 复用同一 Swift 实现，避免 TS 重写树处理与 diff） | click probe：后台窗口遮挡时 `Input.dispatchMouseEvent` 可能 1s 超时但实际已收到点击，先注入探针确认再决定报失败，防表单/支付双击 |

两派取舍：Codex 的 diff 路线省 token 但有状态（某轮错位可污染整棵树理解），动机是对齐模型后训练用的 macOS AX 树格式（训推一致）；ego 的视口快照路线多花 token 但无状态，对齐「人看网页」习惯，适合适配任意第三方模型。

## 3. 与 Tabbit 的对比（本仓库实测调研交叉）

Tabbit 与两家同属 Code-Act 派，但在关键处走第三条路（对照 [tabbit/03](tabbit/03-页面操作与执行范式.md)）：

| 维度 | Codex App | ego lite | Tabbit [本仓实测] |
|---|---|---|---|
| 模型看到的 API | 自定义 REPL 语法 | 自定义 runtime API | **原生 Playwright**（"training data > prompt"，仅两处增补） |
| 感知表示 | 自研 AX 树 + diff | 自研视口快照 | `ariaSnapshot({mode:"ai"})` 等 Playwright 自带能力 |
| 执行环境 | 常驻 REPL，Rust 二进制内 | 短生命周期 Node，无沙箱但有 Proxy 防幻觉层 | 持久 `node:repl`，**全权 Node**（`require`/`process` 可用），信任模型 + receipt 事后审计 |
| 通道 | CDP over 调试端口 | Named Mojo IPC | CDP over 继承 fd（socketpair），无调试端口 |
| settle | 引擎自动等落定 + 回传快照 | 引自动等落定 | `tabbit.observe()`/`triggerAndObserve()` 模型显式协调；回执 `outcome` 带 `urlChanged/pageCount` 等，错误带 `nextAction` |
| 安全 | 宿主分类器 + 确认策略 | 内核硬拒绝 + CDP cookie 拦截 | 页面认领（claimed/owned）+ 敏感操作暂停确认 + 站点黑名单 |

三方共同点印证了本仓库双范式设计的两个前提：原子工具路线的上下文经济学失败是行业共识；「模型写整段代码」必须配套结构化回执（receipt/outcome/nextAction）与任务级页面隔离。

## 4. 与 OpenAgentBrowser 的对比（2026-12-07 时点快照）

> 下表记录首版撰写时的实现状态，不反映 ADR 0018 之后的本机 per-task REPL + 真实 Playwright、ADR 0024 的对话单工具 `browser`（移除 `page_evaluate`）与 ADR 0030 的取消 bash 破坏性命令门；表中「OAB 现状」不作现行能力引用，现行实现见 [源码地图](../../ARCHITECTURE.md)。

| 维度 | OAB 现状 | 文章方案 | 评估 |
|---|---|---|---|
| 工具形态 | 探索式：N 个 Playwright 薄镜像工具；批量：codemode 生成整段 JS | 单一 Code-Act 入口 | 探索式仍是「一动作一往返」，即文章批评的上下文经济学问题；批量范式已对齐。缓解方向见 §5.1 |
| 感知层 | locator → 精简可交互 DOM → 截图+坐标；无编号树、无 diff | 编号树 + diff-only（Codex）/ 视口快照（ego） | 无自研快照层，单轮 token 成本高于 Codex 的 diff 路线；但符合 Tabbit「不发明表示」原则。两派取舍，非缺陷 |
| Grounding | Playwright locator（引擎内穿透 Shadow DOM/iframe + actionability） | 编号反查（Codex）/ @ref+loc 双轨（ego） | OAB 与 ego 的 loc 选择器路线同源，三者中最简单；「training data > prompt」下 locator 是模型最熟的定位语法 |
| 执行位置 | QuickJS 沙箱（pi codemode），工具 RPC 间接调用 | 全权 Node REPL（Codex/ego/Tabbit 均是） | OAB 是四方中唯一硬沙箱：ego 需 Proxy 拦截的「控制层误写 `document`」幻觉在 QuickJS 天然不存在。代价是每次工具调用一次 RPC 往返 + 状态 JSON ≤1MB（ADR 0002 已知取舍） |
| 通道 | 回环随机端口 + `connectOverCDP`（ADR 0003） | CDP / Mojo IPC / 继承 fd | 暴露面四方最大，调研已标注待补 token 校验；去端口化（ego/Tabbit）是自有内核红利，Electron 壳拿不到 |
| 安全 | 双模式权限（ADR 0005）+ 硬编码终点动作类别门（ADR 0006） | Guardian 分类器 / 内核硬拒绝 | Electron 无自有内核做不了 ego 的进程级拦截；终点门是硬编码类别启发式，比分类器粗糙但可预测、可解释 |
| 防注入 | 无专门机制 | Codex：标签列表标 untrusted、@Tab 漂移 fail-closed | 可低成本借鉴，见 §5.3 |

## 5. 对 OAB 的启示

1. **探索式范式可局部 Code-Act 化**：不可预测任务单步决策仍走观察-动作循环，但「翻几页表格找一条记录」「填一个带下拉的表单」这类局部可预测片段，应允许规划器把多步打包成一段脚本下发（codemode 已具备执行条件），省往返。属规划器的粒度选择问题，不改变双范式架构。
2. **回执语义**：工具返回值附带操作后 `outcome`（`urlChanged`、`pageCount` 等），错误附带 `nextAction`；与 Tabbit 回执设计同构，成本低的工程补丁。
3. **prompt injection 防护**：把标签页列表等网页来源内容显式标注 untrusted；`@` 引用的标签页若 URL 漂移应 fail-closed 报错而不是继续用旧引用。落点在架构 §2.2 上下文管理器。
4. **click probe 问题待验证**：桌面端后台窗口遮挡可致输入事件派发超时但实际生效，重试即双击。Electron 常驻用户桌面同样会遇到。应作为一条待验证项立项（架构设计 §12.1 已不再收新项，随任务写进对应 ExecPlan），用 `BrowserWindow` 失焦场景实测 Playwright `connectOverCDP` 是否复现。
5. **「自有 Chromium 是巨大优势」的论断**：与 ADR 0003 及架构 §1「为后期 Chromium fork 留迁移路径」的设计预留一致——壳与 Agent 解耦、Playwright 只在 browser-adapter 侧，是保留这条迁移路径的前提，反向确认其长期价值。
6. **ego 的无状态视口快照 vs Codex 的有状态 diff**：若未来 OAB 自研页面表示层（MVP 不做），无状态路线容错性更好，符合纯本地、多模型 BYOK 的产品定位——用户换模型不应导致 diff 状态错位。

## 来源

- 公众号文章（唯一来源，逆向分析，未独立验证）：https://mp.weixin.qq.com/s/GSvTrRAHbEK74TiOtQHA1g （gaocedidi《小议 Browser Use 与 Computer Use 的设计与实现》）
- 对照材料（本仓实测）：[Tabbit 调研 02/03](tabbit/02-架构与运行时.md)、[tabbit/03-页面操作与执行范式.md](tabbit/03-页面操作与执行范式.md)、[MVP 技术架构设计](../architecture/开源Agent浏览器-MVP技术架构设计.md)

## 更新记录

| 日期 | 版本 | 变更内容 |
|---|---|---|
| 2026-12-07 | v1.0 | 首版：整理文章主链路与两产品实现对比，交叉 Tabbit 实测调研与 OAB 架构，形成六条启示 |
| 2026-12-20 | v1.0（纠错） | §4 标题与表前注明为 2026-12-07 时点快照，补 ADR 0018/0024/0030 指针 |
