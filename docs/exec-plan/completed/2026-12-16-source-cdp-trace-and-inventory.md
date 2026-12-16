# 源页 CDP 分段诊断与标签清单解队列

- 状态：已完成
- 创建：2026-12-16
- 对应里程碑：MVP 本机模式可靠性

## 1. 目标（Goal）

消除 `list_tabs` 被卡住的源页脚本拖慢的问题，并为源页 `openSource → connect → attach → CDP command → script return` 留下可按请求关联的分段诊断，使后续卡死可以定位到具体阶段，而不是只看到 120 秒后的 `uncertain`。

## 2. 范围（Scope）

- 做：`list_tabs` 改走宿主标签快照的独立轻通道；保持原页、任务页、认领页与可认领页的清单语义；源页关键生命周期和 CDP 命令记录无参数、无结果的分段 trace；补队列与真实 Electron 回归。
- 不做：不改变 source/task 权限边界，不自动重放变更，不调整 `wait_ms`/`deadline_ms` 默认值，不根据本次间歇现象猜测并改写 Playwright 命令。

## 3. 背景（Context）

真实会话已证明：源页脚本偶发不完成，实际导航可能已成功但最终回执仍等到 deadline；`BrowserRepl.inventory()` 进入同一 `this.queue`，使一次 `list_tabs` 显示 67.679 秒。任务页与 `read_source` 正常。现行决策见 ADR 0018、0019、0021；源码入口见根目录 `ARCHITECTURE.md`。

## 4. 约束（Constraints）

- Agent 核心不依赖 Electron；Playwright 只留在 browser-adapter 与 REPL worker；宿主与 Agent 仍经既有 MessagePort 通信。
- 清单不执行模型代码、不写浏览器回执，也不扩大模型可见页面范围。
- trace 不记录脚本正文、CDP 参数、响应体、Cookie、凭据或完整 URL；只记录阶段、作用域、请求/命令关联 ID、结果与耗时。
- 保留工作区已有未提交修改，提交只包含本任务文件；每次提交前独立 CR。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 为宿主标签快照增加独立 inventory 请求/响应，移除 `list_tabs` 对 REPL queue 的依赖 | 协议、TaskBrowser、worker、BrowserRepl 与单测 |
| B | 在 source 生命周期、adapter connect、CDP 收发和脚本返回处记录分段 trace | 每任务诊断 JSONL、关联字段与脱敏单测 |
| C | 真实 Electron 验证源页操作、scope 切换、清单字段与卡住时的独立性 | `verify:task-browser` 回归证据 |
| D | 回写 ARCHITECTURE，收口检查并独立 CR | 长期文档与评审结论 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | BrowserRepl/协议单测：前一个 run 保持 running 时 inventory 立即返回 | 不等待 run/deadline；清单字段与现有真实 Electron 断言一致 |
| B | trace 单测与真实 Electron 源页运行 | 能按 request/command ID 串联 connect、openSource、attach、CDP 与 script result；无脚本、参数、响应或完整 URL |
| C | `pnpm verify:task-browser`、相关 node 测试、typecheck、lint | 全绿；真实源页填写、导航、读取和 scope 切换不回退 |
| 全部 | 改动 diff 与独立 CR | 无阻塞项；验证结果和未验证风险明确记录 |

## 7. 风险（Risks）

- 宿主快照与 Playwright 页面对象的角色、弹窗和 source 清单顺序必须一致。
- trace 跨 Electron 主进程、utility 与 worker，不能因诊断写入失败影响浏览器执行。
- 现有真实会话没有 CDP 方法级证据；本轮先获得可定位能力，不声称已修复间歇卡死根因。

## 8. 进展（Progress）

- 已完成：独立宿主 inventory、source 分段 trace、卡住源页时的清单回归、正常源页 trace 断言与 source 弹窗 scope 切换回归；ARCHITECTURE 已回写。
- 当前状态：实现、自动化验证、独立 CR 与修正后复审均已完成，两轮均无 Blocker/Major。
- 后续：下一次真实源页卡死读取 `browser-trace`；只有方法级证据指向具体阶段后再处理底层原因。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-16 | `list_tabs` 走宿主元数据独立通道，不进入 REPL queue | 清单只需宿主已有的地址、标题、角色与认领状态；串行等待与用途不符 | 保留 queue 并只缩短 title 超时，仍会等待整个源页脚本 |
| 2026-12-16 | trace 只记元数据和分段时序，不记输入输出 | 卡死定位需要关联和耗时，不需要敏感页面数据 | 记录完整 CDP wire，信息过度且含敏感上下文 |

## 10. 意外与发现（Surprises & Discoveries）

- 同类源页卡死早于本轮「原标签页优先」提示词修订；提示词提高了 source 路径命中频率，但不是执行故障的起点。

## 11. 结果与复盘（Outcomes & Retrospective）

- 已验证：`pnpm test` 259/259；`pnpm typecheck`；`pnpm lint`；`pnpm verify:task-browser`；`pnpm verify:external-cli`；`node tools/check-model-visible.mjs`。
- 行为结果：源页脚本持续 running 时，`list_tabs` 由宿主快照直接返回，不再等待脚本 deadline；真实 Electron 用例断言其工具耗时小于 2 秒。
- 诊断结果：正常 source 用例覆盖 source.open/policy/attach、adapter.connect、CDP 三跳与 script 完成；卡住用例有 script.start、无 script.ok，trace 不含脚本正文或 CDP 载荷。
- 弹窗结果：source 弹窗在 source 清单保持 `user-original`；切换到 task 后只作为可认领用户页出现，不会短暂变成 `scratch`。
- 边界：本轮未声称修复源页间歇卡死的底层原因；下一次真实卡死可用任务 `task.jsonl` 中的 `browser-trace` 定位最后完成阶段。
- 长期回写：根目录 `ARCHITECTURE.md` 的 Browser tools、Shell ↔ agent protocol、5 秒 inventory 超时与诊断事件说明。
- 独立 CR：首轮无 Blocker/Major；已修正 source 弹窗 scope 切换、revoked-source 错误语义、deadline 真实耗时、adapter 回调异常隔离，trace 改为只落盘且不触发 renderer 更新。修正后针对性复审仍无 Blocker/Major。
- 残余小项：5 秒 inventory 超时与 revoked-source 清单错误无专门断言；Stop/worker_exit 没有独立终止 trace；未回复 CDP 命令的元数据在单个 deadline 周期内有界增长，worker 退出即释放。均不阻塞本次交付。

## 12. 后续根因确认（2026-12-16 历史补充）

- 使用真实 Electron、假模型和全新临时 profile 重复“同一原页、同一文档、独立 source 任务”：修复前第二轮复现 deadline。`pw:api,pw:channel` 证明 `evalOnSelectorAll` 已从 Playwright 客户端发出；原始 CDP trace 证明后一个逻辑连接只收到新建 utility world，没有收到已有 main world，`frame.context("main")` 因此永久等待。
- 根因是多个逻辑 Playwright 连接复用目标的原生 Electron debugger session，后一个连接的首次 `Runtime.enable` 未重放既有 execution context。宿主现在对每个逻辑页面 session 的首次 `Runtime.enable` 先重置一次 Runtime domain，强制重放当前 context。
- 修复后压力验证：本地重复读取 30/30、本地导航与读取 20/20、真实 Bing 重复读取 10/10、真实 Bing 导航与读取 5/5；正式 `verify:task-browser` 新增两个连续独立 source 读取任务，旧实现会在第二个任务超时。
- 正式收口：`pnpm test` 259/259、`pnpm typecheck`、`pnpm lint`、`pnpm verify:task-browser`、`pnpm verify:external-cli`、`node tools/check-model-visible.mjs` 全部通过；独立只读 CR 无 Blocker/Major。
- OOPIF 补充：以 `127.0.0.1 → [::1]` 建立 processId 不同的真实跨进程 iframe，连续 12 个独立 source 任务均从 child main world 读出非空 DOM；测试直接记录 native 命令并断言每轮 alias `Runtime.enable` 前均有同 session 的 `Runtime.disable`。受控跳过 alias reset 时该断言失败，恢复后全绿。
