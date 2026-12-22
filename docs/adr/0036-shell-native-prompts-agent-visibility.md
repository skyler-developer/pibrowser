# 0036. 壳层原生弹窗对 Agent 可见性：非阻塞化 + 结构化回执

- 状态：已确认并实施（2026-12-20 草案，同日用户确认方向后落地；PRD §10 第 70 项）
- 日期：2026-12-20
- 关联：[ADR 0018](0018-local-mode-repl.md)（本机模式信任模型：行为契约 + 审计）、[ADR 0030](0030-remove-bash-destructive-gate.md)（同一信任取向）、[ADR 0035](0035-task-page-raw-cdp-session.md)（raw CDP 可达 `Security.setIgnoreCertificateErrors` 等，约束在提示词层）

## 背景

问题：壳层（主进程/渲染进程 UI）存在一类「需要用户决定」的原生弹窗与提醒。Agent 运行在 utility process，只能通过 Playwright/CDP 看页面内容，对这类弹窗**无感知**；其中一部分还会**阻塞** Agent 正在执行的动作（导航挂起、主进程被同步对话框卡住），Agent 只能干等超时且不知道原因。首例是证书错误（2026-12-20 实测实例：任务导航 `staging-bing-int.com` 时原生证书弹窗阻塞导航，Agent 在「等待命令返回」干等）。

调研（2026-12-20，细节见当日子代理报告）：

- **Tabbit**（Chromium 内核）：不在壳层拦截；导航失败时页面工具不报错，回执带结构化 `issuesDelta`（`code:"NAVIGATION_FAILED"` + `networkError`），Agent 据此识别失败并报告用户。
- **ego-lite**（ego-browser SDK）：无专门处理，Agent 收到普通导航失败后按 SKILL 规则 hand-off 给用户。

### 实测感知矩阵（2026-12-20）

方法：隔离 profile 启动真实壳，通过外部 CLI socket 驱动任务 REPL（与面板 Agent 同一 `browser_js` 路径），本地夹具覆盖各场景，抓收回执。

| 场景 | 壳行为 | Agent 感知 | 结论 |
|---|---|---|---|
| JS dialog（alert/confirm/prompt） | 无壳 UI，页面级 | `BLOCKING_DIALOG` issue + 自动 dismiss，脚本继续 | ✓ 可感知 |
| 证书错误 | 原生模态对话框阻塞导航 | **75s+ 无任何回执**；且此 dev 构建中主进程随之热循环（100% CPU、DevTools 无响应） | ✗ 不可见且阻塞 |
| HTTP 基本认证 | 渲染进程内嵌表单挂住请求 | 只有 `TimeoutError` + `NAVIGATION_TIMEOUT`，无任何「等用户输密码」信号 | ✗ 不可见 |
| 权限请求（geolocation） | 渲染进程对话框挂住 JS promise | `issues: []`，promise 永不 settle，无任何信号 | ✗ 不可见 |
| 外部协议（mailto:）点击 | `will-navigate` 对任务页静默 `preventDefault` | `page.click` 超时，无原因说明，`issues: []` | ✗ 不可见且误导 |
| 文件选择框（无监听点击） | 原生选择面板 | click 正常返回，`issues: []` | ✗ 不可见（有监听时 `filechooser` 事件可用 ✓） |
| window.print() | 原生打印面板冻住渲染进程 | 后续动作回执仅 `status:"running"`、`pageStillResponsive:null`，零原因 | ✗ 不可见 |
| beforeunload（任务自有页） | 壳自动放行 + dialog 自动 dismiss | 明确报错 `navigation cancelled by beforeunload dialog` + `BLOCKING_DIALOG` issue | ✓ 可感知（但导航被取消） |
| beforeunload（认领的用户标签页） | `showMessageBoxSync` 同步阻塞主进程 | 未实测（实例无可认领页）；代码证据：注释明确「CDP 桥会被卡住」 | ✗ 不可见且阻塞（代码级） |

结论：这不是证书一个点的问题，而是一类「壳知道、Agent 不知道」的状态。已有的 `BrowserReceiptCollector.issues` 回执通道正是 Tabbit `issuesDelta` 的等价物，缺的是把这些壳事件接进该通道。

## 决策

总原则：**壳永远不用 Agent 看不见的弹窗去阻塞 Agent 的动作；每个需要用户决定的壳事件，都以结构化 issue 进入该任务的回执流；用户的决定解除挂起状态。** 分四类处理：

### A. 阻塞型弹窗 → 非阻塞化

1. **证书错误**（`certificate-error` handler）：移除原生确认对话框；host 已在 `insecureHosts` 则 `callback(true)`，否则 `callback(false)`（默认拒绝，安全默认不弱化）。「仍要访问」入口移到壳 `navigation-error` 错误面（`describeNavigationError` 已覆盖 -202 证书文案）：证书错误码时错误面在「重新加载」旁提供「仍要访问」，点击经 IPC 记入 `insecureHosts`（保留「按 host 记到退出」语义）并重载。Agent 侧零新增：`page.goto` 立即以 `net::ERR_CERT_*` reject，现有 `requestfailed → NAVIGATION_FAILED` 回执直接生效。
2. **认领标签页的 will-prevent-unload 同步对话框**：与任务自有页同处理——任务相关标签页（`releaseTask`/`borrowedForTask`）一律自动放行（`event.preventDefault()`），不再弹 `showMessageBoxSync`。认领页离开前的数据丢失风险由「用户已把标签页交给任务」的认领语义承担；认领流程的提示文案需覆盖这一点。

### B. 渲染进程挂起型 → 新增「等待用户」issue 通道

3. **HTTP 认证 / 权限请求**：主进程在 `login`（`requestAuth`）与 `requestPermission` 时，若来源标签页属于某任务（任务页或已认领），向该任务的回执流注入 `WAITING_FOR_USER` issue（details 区分 `http-auth` / 权限种类与 origin）；用户提交/取消后注入对应的解除事件（或在下一条回执中不再携带 pending 标记）。这需要在 `BrowserReceiptCollector` 增加外部注入口，并让 task-page-cdp 桥把主进程的提示事件转发给 agent-core。Agent 据此向用户报告并等待，而不是盲等超时。

### C. 静默阻止 → 显式化

4. **外部协议（`mailto:`/`tel:` 等）在任务页被 `preventDefault`**：注入 `NAVIGATION_BLOCKED` issue（details 含目标 URL 与原因「外部协议不在浏览器内打开」），让点击失败有因可查。

### D. 页面级原生面板 → 契约 + 提示

5. **文件选择**：Playwright 的 `filechooser` 事件路径已可用（实测 ✓），在 SKILL/提示词层明确「设文件用 `waitForEvent('filechooser')` + `setInputFiles`，不要裸点击后等待」。
6. **window.print()**：任务页注入的页面保护层 hook `window.print` 为 no-op 并注入 `PRINT_BLOCKED` issue（打印不是 Agent 任务的交付路径）；文档化「网页报告输出为自包含 HTML」的既定交付方式。

### 行为契约（提示词层）

模型不得绕过上述保护：包括经 raw CDP（ADR 0035）调用 `Security.setIgnoreCertificateErrors` 等；遇 `WAITING_FOR_USER`/`NAVIGATION_FAILED(ERR_CERT)` 等状态，停止该方向操作并向用户报告。与 ADR 0018/0030/0035 同级：提示词契约 + transcript 审计，无执行层拦截。

## 备选方案

- **Chromium 原生拦截页（Tabbit 路线原样照搬，仅证书场景）**：完全移除 handler，露出 chrome-error 拦截页由用户点「高级 → 继续」。代码最少，但出现第二套错误 UI，与壳自绘错误面（E6：Chromium 拥有导航历史、壳绘错误 UI）冲突，`insecureHosts` 废弃。落选，保留为证书场景的退回方案。
- **保留弹窗 + 给 Agent 发中间态**：弹窗期间 Agent 的调用不返回，回执送达不到，核心问题依旧。落选。
- **ego-lite 式纯 hand-off**（任务页证书错误自动拒绝、只有用户标签页才弹窗）：Agent 侧收益相同，但用户在任务页上没有继续路径。落选。
- **逐点修复、不建统一通道**：每个场景单独打补丁。落选——实测矩阵证明这是一类问题，统一「等待用户」issue 通道比五个特设机制更可维护，且与既有 `issues` 回执同构。

## 后果

- 正面：Agent 不再被无声挂起；所有「需要用户」状态对 Agent 可见、可报告、可恢复；安全默认不弱化（证书默认仍拒绝，仅显式用户动作放行）；与 Tabbit 的 `issuesDelta` 范式对齐，复用既有 `issues` 通道，新增概念只有 `WAITING_FOR_USER`/`USER_ACTION`/`NAVIGATION_BLOCKED`/`PRINT_BLOCKED` 四个 issue code。
- 代价与已知风险：需要打通「主进程提示事件 → task-page-cdp 桥 → 回执收集器」的注入链路（B 类是主要工作量）；认领页 beforeunload 自动放行有数据丢失风险，靠认领语义覆盖；HSTS 站点 Chromium 不允许证书例外，`callback(true)` 对其无效；实现按固定可绕过错误码集合展示「仍要访问」，但 `certificate-error` 事件无法区分目标是否启用 HSTS，故 HSTS 站点上按钮仍可能出现而重载依旧失败（复审记录为已知限制，后续可按 Chromium 可绕过判定收窄）；原生弹窗移除后，对应用户习惯从模态变为非模态（与其他浏览器一致，属预期变化）。
- 实测遗留：dev 构建中证书对话框挂起期间主进程热循环（100% CPU、DevTools 无响应）是本次探针的附带发现，移除该对话框后此路径自然消失；若后续在其他场景复现类似热循环需单独排查 CDP 桥。
- 验证：`apps/desktop/verify/shell-ui.cjs` 证书用例改写（默认拒绝、无对话框、IPC 授权、host 记忆）；`tools/browser-receipts.test.mjs` 断言 host 事件到 issue 的映射与 print hook；`tools/browser-error-hints.test.mjs` 断言证书提示；同日实测探针（隔离 profile + 外部 CLI 驱动任务 REPL）复跑全部场景：证书快速失败带 `NAVIGATION_FAILED`、HTTP 认证与权限带 `WAITING_FOR_USER`、mailto 带 `NAVIGATION_BLOCKED`、print no-op 且页面保持响应带 `PRINT_BLOCKED`、JS alert 既有路径不变；提交前用评测用例集复跑确认无回退。

## 实施记录（与草案的差异）

- 外部协议点击实际走 `will-frame-navigate`（Electron 45 下 `mailto:` 点击不触发 `will-navigate`），`NAVIGATION_BLOCKED` 的发射点落在 `createTaskTab` 的 `will-frame-navigate` 与 `register()` 内认领页同款 handler；`will-navigate`/`will-redirect` 保留发射作为其余路径的覆盖，重复事件由回执去重吸收。
- 注入通道命名为合成 CDP 事件 `PI_BROWSER.hostEvent`，经既有 worker ↔ 主进程传输下发，`BrowserReceiptCollector.reportHostEvent` 映射为 issue；`window.print` hook 用 `context.addInitScript` no-op + 控制台标记检测实现。
- 新增 issue code 四个：`WAITING_FOR_USER`（warning）、`USER_ACTION`（info）、`NAVIGATION_BLOCKED`（warning）、`PRINT_BLOCKED`（info）。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-20 | 首次记录（草案），范围从「证书错误」扩展为「壳层原生弹窗可见性」整类 |
| 2026-12-20 | 用户确认方向后实施并转正式（PRD §10 第 70 项），补实施记录 |
| 2026-12-20 | 首轮 CR 修复（P0/P1 全修、P2 部分记录为限制）并复验 |

## 首轮 CR 修复记录（2026-12-20）

独立 CR 子代理返回 1 个 P0 与 5 个 P1，全部修复并复验通过：

- **P0**：注入的 issue 原只落在 worker 内 collector，运行中查询与 deadline 的 uncertain 回执拿不到。改为 worker 把 host issue 同时流式回传 REPL host（`hostIssue` 消息），`browser-repl.ts` 并入运行中 `ActiveCall.evidence` 与 uncertain 回执；探针 S4b 断言运行中与 uncertain 回执均携带 `WAITING_FOR_USER`。
- **P1-1**：`hostEventForContents` 改为按连接的 `visibleTargets` 匹配（含 source 页），不再漏 source、不错投不可见 target。
- **P1-2**：无连接时 main 侧缓冲（连接建立后按新连接 visibleTargets 重放），worker 侧无 collector 时缓冲（collector 创建后重放）。
- **P1-3**：`window.print` hook 从整个 BrowserContext 收窄为 `scope === "task"` 的任务页逐页覆盖（当前文档 + `addInitScript`）。
- **P1-4**：`tabs:allow-insecure-host` 校验发送方窗口、活动标签当前证书错误与 URL 匹配、仅 https。
- **P1-5**：`window.open("mailto:…")` 从任务页/认领页改为阻断 + `NAVIGATION_BLOCKED`，不再走不可见的原生确认框。
- **P2**（已修）：auth 系统解除区分 superseded/page closed（不再误报为用户作答）；外部协议目标经脱敏；claimTab 提示词补 beforeunload 放行风险；缩进修正。
- **P2**（记录为已知限制）：issue 跨页面归属不含 target 身份（同一 mailto 在不同任务页被阻止会去重合并）；print 控制台标记可被页面伪造（info 级 issue、无权限提升）。

