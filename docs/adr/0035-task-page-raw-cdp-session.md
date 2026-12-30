# 0035. 任务页裸 CDP 会话：模型可用的第四层降级

- 状态：已采纳（2026-12-19 用户确认；已登记 PRD §10 第 68 项）
- 日期：2026-12-19
- 关联：[ADR 0018](0018-local-mode-repl.md)（本机模式信任模型：行为契约 + 审计）、[ADR 0019](0019-original-tab-and-result-pages.md)（原标签页不可关闭）、[ADR 0021](0021-tab-inventory-and-claim.md)（认领的标签页保留用户站点名单）、[ADR 0030](0030-remove-bash-destructive-gate.md)（取消 bash 门：同一信任取向）

## 背景

PIB 本机模式的浏览器定位分三层：Playwright locator（含 role/label 定位）→ canvas 场景下截图 + 坐标点击（回执附带图像尺寸与 devicePixelRatio）。宿主此前在任务页 CDP 通道上做方法白名单（仅放行 Page/Runtime/DOM 等「页面本地」域，排除 Browser/Storage/ServiceWorker/Target/Security），并在根会话拒绝 `Target.attachToTarget`——因此模型无法通过 `context.newCDPSession(page)` 取得裸 CDP 会话，Playwright 未暴露的底层能力够不到。

参考产品（Codex 浏览器扩展）以「Playwright → DOM-CUA → 视觉坐标 → 裸 CDP」四层作为完整降级链；PIB 缺第四层。2026-12-19 用户确认：补第四层，允许模型代码绕过 CDP 白名单，**仅提示词层面做说明限制**。

## 决策

1. **宿主接受 `Target.attachToTarget`（仅 `flatten: true`）**：为目标登记一个 `raw` 会话（`randomUUID()` 作 sessionId），后续按 sessionId 路由到该目标的页面会话路径；目标销毁时对所有 raw 会话补发 `Target.detachedFromTarget`，Playwright 的 CDPSession 据此关闭。模型用法：`const cdp = await context.newCDPSession(page); await cdp.send('...')`。
2. **raw 会话放开方法级守卫**：方法白名单（含 Browser/Storage/ServiceWorker/Target/Security 域）、`Page.setBypassCSP` 禁用、任务页 URL 协议限制、Service Worker 强制旁路——对 raw 会话不生效。Playwright 未暴露的一切 CDP 能力模型都可达。
3. **保留目标级不变量（非 CDP 能力边界，属用户数据/标签页安全）**：
   - 用户原标签页不可被任务关闭（ADR 0019）；`Page.close` 一律经宿主处理（任务页与认领页都真正关闭，均不触发 beforeunload；认领页的关闭时机由提示词约束，ADR 0021 决策 3 已于 2026-12-30 修订为「认领即转移所有权」）；
   - 用户自己的标签页（source 页与认领页）在任何会话导航时仍受用户站点名单约束（ADR 0021）；source 文档与框架检查在每条命令前照常执行；
   - 浏览器级自动附接（`Target.setAutoAttach`）与 `Page.bringToFront` 仍由宿主管理，raw 会话不得重设。
4. **限制只在提示词层**：LOCAL_PROMPT 将裸 CDP 定位为「Playwright 无路可走时的最后手段」，要求仅用于 Playwright 做不到的事、自行校验结果、不越出用户请求范围——不得用于绕过用户设置（如站点名单）、触达任务不拥有的标签页、或超出任务需要削弱页面安全。与 ADR 0018/0030 同级信任模型：行为契约 + transcript 审计，不做执行层拦截。

## 备选方案

- **保持白名单、不开第四层**（2026-12-19 日内先前的建议）：理由是安全边界；用户决策为补齐能力、约束放到提示词。落选。
- **受控裸 CDP（宿主再放行一组只读/低风险命令）**：比全放开安全，但需逐命令定级，且仍会被「Playwright 没暴露的那一个命令正好不在名单」卡住。用户明确选择仅提示词约束。落选。
- **浏览器级裸会话（`browser.newBrowserCDPSession()`）**：Playwright 先以 `Target.attachToBrowserTarget` 取得浏览器级会话、再在其上 `Target.attachToTarget` 附接页面，所以宿主接受该命令并把这类会话当作根会话调度——但 Electron 没有浏览器级原生调试会话，根上只有宿主自己处理的命令（`Browser.getVersion`、`Target.getTargets` 等），其余仍报不可用。它不是第四层的入口，页面级 raw 会话才是。

## 后果

- 正面：四层降级链完整，Playwright 未暴露的 CDP 能力可达；raw 会话仍走宿主的页面会话路径，用户原标签页不可关闭与用户标签页的名单约束保持；目标销毁时会话正确关闭。
- 代价与已知风险：raw 会话可执行 `Security.setIgnoreCertificateErrors`、`Page.setBypassCSP`、关闭 Service Worker 旁路等——这些只靠提示词约束与审计，无执行层拦截（与本机模式 bash 无门同级，ADR 0018/0030 已接受的信任模型）；raw 会话命令绕过 Playwright 的等待与校验，结果需模型自行断言。
- 后续关注：评测集中 raw CDP 的实际使用率与用途；若出现滥用模式，再评估「受控裸 CDP」名单方案。
- 验证：`apps/desktop/verify/task-browser.cjs` 断言 `context.newCDPSession(page)` 可用、可发白名单外命令（`Browser.getVersion`）、`Target.getTargetInfo` 绑定到页面；`tools/agent-prompt-e2e.test.mjs` 断言提示词的第四层引导与约束。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-19 | 首次记录 |
| 2026-12-20 | 落实决策 3：页面会话（含 raw）上除 `Target.getTargetInfo` / `Target.setAutoAttach` 外的 `Target.*` 一律拒绝，Target 路由只在任务浏览器根级执行；根级新增 `Target.detachFromTarget`，释放 raw 与浏览器级会话条目（模型调用 `cdpSession.detach()` 后不再累积） |
| 2026-12-23 | 同属决策 3 的宿主不变量：页面会话（含 raw）拒绝 `Emulation.setVisibleSize`——原生视图尺寸是宿主管理的不变量（越界绘制会覆盖相邻标签与侧栏，同 `setDeviceMetricsOverride` 强制 `dontSetVisibleSize` 的理由），Playwright 1.65.1 不发送该命令，拒绝不影响任何原语 |
| 2026-12-30 | 随 ADR 0021 决策 3 修订（认领即转移所有权）：`Page.close` / `Target.closeTarget` 对认领页真正关闭，不再归还；raw 会话不改变这一点（`Target.*` 仍只在任务浏览器根级执行，范围外目标报 `Target is not owned by this task`）。原标签页不可关闭的不变量不变 |
