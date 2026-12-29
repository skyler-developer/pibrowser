# 0018. 本机模式改为 Tabbit 式 REPL 执行（真实 Playwright 对象 + 审计）

- 状态：已采纳
- 日期：2026-12-07
- 阅读提示：初版决策的第 6、8 条已被「专用页与黑名单修订」替换；回执与恢复以 2026-12-08 修订为准；第 4 条中的「bash 破坏性命令门保留」已被 [ADR 0030](0030-remove-bash-destructive-gate.md) 取消。当前实现见 [源码地图](../../ARCHITECTURE.md#browser-tools)。
- 关联：修订 [ADR 0002](0002-reuse-pi-agent.md) 第 3、4 项（浏览器代码生成范式）、[ADR 0006](0006-terminal-action-gate.md)（浏览器类终点门的实施方式）；[ADR 0003](0003-playwright-cdp-utility-process.md)（通道不变）、[ADR 0005](0005-mode-based-permissions.md)（双模式不变）；[Tabbit 执行范式调研](../research/tabbit/03-页面操作与执行范式.md)、[权限与安全调研](../research/tabbit/05-权限与安全.md)

## 背景

M0 以来本机模式的执行范式是「pi codemode 沙箱 + 15 个 Playwright 薄镜像工具」：模型逐工具调用，批量任务在 QuickJS 沙箱里编排镜像工具。该方案安全性最好（每次调用结构化、可校验、可拦截），但对照 Tabbit 的实测数据暴露了上下文经济学上的差距：整段 Playwright JS 一次执行，中间状态留在运行时内存，只有 `return` 摘要进上下文，官方 benchmark 每正确答案输入 token 节省 47.2%；「training data > prompt」原则下，原生 Playwright 语法（代码示例采纳率 63%，文字指引 4%）远比镜像工具子集贴合模型能力。镜像工具的固有开销——覆盖面决定能力上限、每次往返携带完整历史——是该范式的结构性代价。

Tabbit 路线的成立前提是「自有内核 + 信任模型代码 + 资源所有权审计」。PIB 没有自有内核（但 Electron 主进程原生拥有全部 webContents，通道按 ADR 0003 不变），且为 BYOK 任意模型。经过对齐（2026-12-07），用户接受以「行为契约 + 审计」替代「结构化拦截」作为本机模式的浏览器安全兜底，换取 token 与能力收益。

## 决策

1. **本机模式执行范式改为 per-task REPL + 真实 Playwright 对象**：注册单一浏览器执行工具（暂名 `browser_js`，参数：整段 JavaScript、task 标识、request_id；实现期定名），在现有 utility process（`browser-adapter` 宿主，决策第 8 条）内为每个任务维护持久 `node:repl` 上下文，注入真实 `browser/context/page/pages()/usePage()/artifactPath()/assert/expect`——模型代码与 Playwright 同进程直调，无序列化、无工具白名单。
2. **直接替换，不并存**：本机模式不再注册 15 个 Playwright 镜像工具（`page_*` 系列）；非镜像工具（`list_tabs`、`page_markdown` 等，见 `browser-tools.ts` 分类）在本机模式保留与否由实现期按模型提示策略定。**对话模式完全不变**：11 个只读镜像 + pi `read` 原样保留。（2026-12-20 注：对话模式此后收敛为单一 `browser` 工具与 pi `read`，`page_evaluate` 移除，见 [ADR 0024](0024-chat-single-browser-tool.md)）
3. **codemode 保留但退出浏览器策略**：工具注册保留（交付物编排等用途），LOCAL_PROMPT 移除「浏览器批量走 codemode」的指引，避免模型在两条路线间摇摆。
4. **终点动作门降级为提示词行为契约**（Tabbit 同款）：登录提交、密码框、支付/下单、验证码、敏感值——模型行为契约为「报告并保留现场，转交用户完成」，不自行执行；对话确认框不预授权一律拒绝并报告。**bash 破坏性命令门保留**（ADR 0006 中 `bash` 行不变；2026-12-20 已由 [ADR 0030](0030-remove-bash-destructive-gate.md) 取消，shell 命令不再有执行层拦截）。该契约是本决策明确接受的风险：提示注入可诱导绕过契约，兜底依赖 requestId 幂等（第 5 条）与全程可观测。
5. **requestId 幂等与回执（必须件）**：变更类调用（保存/提交/下单等外部副作用）必须显式指定 `request_id`，只读调用可自动生成；同 ID 重跑返回原始结果不重执行，改代码必须换 ID；receipt 落盘（会话数据目录，任务结束保留，用于崩溃后查证）；提供 `finish` 释放标签页与任务变量。动机：Agent 对「回执丢失」与「未执行」不可区分，重试会造成重复下单/重复提交。
6. **站点黑名单迁移至 `context.route()`**：adapter 建立 context 时挂浏览器上下文级请求拦截，取代工具层黑名单（工具层在本机模式已不存在），两种模式都生效。
7. **执行预算替代 codemode 的沙箱控制**：调用级死线（120s 起步，按实测调整）、90s 空闲销毁任务 worker（变量与页面对象随之销毁，任务状态不保活是接受的代价）、超时/用户 Stop 杀整个 worker；codemode 的 token 预算、单调用 abort、确定性重放在本机模式失效。
8. **不做页面归属模型（一期）**：Agent 可操作任意标签页（`context.pages()` 可枚举全部页面，接受）；REPL 对象注入与 adapter 接口为未来按任务收窄页面集预留扩展点（注入函数 `pages()/usePage()` 即未来归属校验的挂点）。
9. **不做 BYOK 模型门槛**：不按模型能力开关该范式，不提供镜像回退档位。
10. 落地流程按仓库规则：ExecPlan（`docs/exec-plan/completed/2026-12-07-local-mode-repl.md`，已归档为「待验收」）推进，验证后回写架构设计与 ADR 0002 关联文本。

## 备选方案

**保持现状（codemode + 薄镜像）**：隔离与结构化门最好，但轮次开销与覆盖面上限是结构性的；Tabbit 数据表明收益差距在 40%+。落选——已运行两个迭代，收益上限明确。

**单工具 api+code 分发**（第一个参数当权限抓手）：门只有 API 名粒度，终点门判据（selector/value）仍在代码字符串里；一次调用仍是一个动作，往返不变，两头不占。落选。

**终点门上移 webContents 层检测**：PIB 特有机会（壳原生持有全部 webContents），但可行性未经验证，作为后续研究项不阻塞本决策。

**webContents/AST 硬检测 + 提示词契约组合**：本决策选择仅契约（用户确认），组合方案作为关注项。

## 后果

- 正面：本机模式 token 消耗预期下降 40%+（以 ExecPlan benchmark 实测为准）；全量 Playwright API 可用，镜像覆盖面问题消失；REPL 变量持久支撑跨调用状态；与模型训练数据最大对齐。
- 代价：浏览器类终点门从硬编码拦截降级为行为契约（已知残余风险，将来可追加 webContents 层检测补强）；任务状态随空闲销毁丢失；codemode 的预算与重放能力在本机模式失效；`context.pages()` 枚举全部标签页（一期接受）。
- 后续关注：benchmark 实测收益是否兑现；REPL 死线对长任务（下载等待）的影响与豁免机制；页面归属模型引入时机（ADR 0006 备选中的 claim 方向）；webContents 层终点检测可行性。
- 已知限制（在制品记录）：提示注入诱导下浏览器动作的拦截上限 = 行为契约的遵循率；重复副作用防线只有 requestId 幂等。

## 待验证（见 ExecPlan）

- 3 个基准任务在 REPL 范式下的 token / 成功率 / 耗时对比。
- `context.route()` 黑名单与 CDP 附着的初始化次序、拦截稳定性。
- `node:repl` 在 Electron utility process 内的约束（worker_threads 与 REPL 的组合方式，参照 Tabbit `persistent-evaluator`）。

## 专用页与黑名单修订（2026-12-07，用户确认）

替代第 6、8 条：本机浏览器工具只操作本次任务由宿主创建的专用页，支持多页，使用当前窗口的同一 Electron partition，无需迁移 Cookie。主进程在页面加载外部站点前登记目标，按 `WebContents` ID 在请求层检查每一跳。真实 Playwright 对象连接的是任务范围内的 CDP 通道，非全局调试端口；原始 CDP、浏览器级会话操作和弹窗不开放。任务结束或停止后释放标签，不关闭现场。对话模式不修改工具、提示词或黑名单路径。

共享 `context.route()` 的原方案不采用：实测既会影响普通浏览，也漏掉重定向目的地。页面工具的范围不是本机系统权限沙箱。相关实测和仍待验证的性能数据见 ExecPlan。

## 异常证据与异步回执修订（2026-12-08）

1. 每次执行回执携带 `issues/outcome/recovery`：运行时独立监听导航、XHR/fetch、页面脚本、对话框与 renderer 异常，脚本 catch 后正常返回不会抹掉导航证据。`status:"ok"` 只表示 JavaScript 返回，不代表页面或业务成功。
2. 保留 `ok/error/uncertain` 终态，新增 `queued/running` 非终态。`deadline_ms` 限制执行，`wait_ms` 只限制本次等待；`query_receipt` 查询原 request_id，等待超时或查询被中断不会终止或重放脚本。旧 journal 缺少终态时归一为 `uncertain + transport_closed`。
3. `reportIssue()` 仅接受认证、访问阻断、浏览器错误页与目标未就绪四类业务证据；`setPageRole()` 标记 scratch/result。普通 finish 释放控制权并保留现场，源标签始终不可由任务关闭。
4. `browser-receipt` 是面板与任务历史的可靠事件源，不从截断的工具文本反解状态。任务结局区分完成、完成但有警告、需要接管、结果待核对、停止与失败；标签角色通过公开 ProductTab 契约展示。
5. 不新增变更自动重试或通用业务成功判定。执行失败、模型自述和真实标签清单分别记录，UI 以后两者核对。

## 衍生弹窗修订（2026-12-11，用户确认方案 A）

修订「弹窗不开放」：任务控制的页面（任务创建的专用页、显式借入的用户源页、保留的结果页）以 `window.open` 打开的弹窗**自动收养进任务 scope**，而不是直接拒绝。规则：

- 源页派生的弹窗继承用户站点名单拦截、页面策略（焦点模拟、Service Worker bypass、CSP）与借入释放生命周期；用户收回源页时弹窗一并归还。
- 任务页派生的弹窗不适用站点名单（任务页本可打开任意常规网页），且只在任务 scope 收养；任务结束后不再收养。
- 借入源页本身仍不可由任务关闭；派生弹窗可以。弹窗链（弹窗再开弹窗）沿开启页的 scope 继续收养。
- 任务页在后台运行，其弹窗不抢前台（进标签栏但不激活）；源页弹窗保持 Chrome 式激活。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-07 | 首次记录 |
| 2026-12-07 | 用户确认专用页边界，改由主进程按任务目标逐跳拦截，本机使用受限浏览器通道 |
| 2026-12-08 | 新增结构化异常证据、执行/等待双预算、异步回执查询、恢复字段、面板结局与标签角色 |
| 2026-12-11 | 用户确认方案 A：任务控制页面的 window.open 弹窗自动收养进任务 scope（源页弹窗继承站点名单；任务页弹窗不抢前台） |
| 2026-12-20 | 决策 2 加注：对话模式工具形态已由 ADR 0024 修订（单一 `browser` 工具，`page_evaluate` 移除） |
