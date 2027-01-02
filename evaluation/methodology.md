# 评测取证与对标方法论（PI 浏览器 vs 参考产品）

- 版本：v3.18（2027-01-02，文档修订号，与用例集版本号各自独立）
- 用途：对 PI 浏览器与参考产品（对标浏览器）做能力、速度、轮次对比评测时，**先定义证据从哪来、可信到什么程度，再跑数字**。本文沉淀 2026-12-09/10 全量对比实测（28 用例）中验证过与踩过坑的取证方式。
- 不适用：不需要跨产品对比的单侧自测（PI 浏览器本身只读原生日志即可）；参考产品不开放本机运行或流量不可见时，相关指标降级为「不可比」。

结论沉淀位置：对比结论与优化项进 ExecPlan / ADR；本文只保留**取证方法与坑**（本文现位于 evaluation/ 评测专区，配套用例与驱动在 evaluation/{cases,harness}/，证据在 evaluation/evidence/），不保存逐次评测数据。

## 1. 证据分层与对称性原则

| 层 | 内容 | PI 浏览器 | 参考产品（Tabbit 实测） |
|---|---|---|---|
| L1 wire 级 | 模型请求/响应原文、每轮工具调用、thinking | 原生日志，开箱即得 | 需代理层抓包（见 §3） |
| L2 运行时快照 | 会话页 DOM、回复文本 | 持久化，可离线复核 | 页面会被回收，跑完即失 |
| L3 结果级 | 墙钟耗时、页面终态、产物文件 | 双侧天然可得 | 同左 |

**对称性原则**：跨产品对比指标只能取自双方都可复核的层；单侧独有的证据只用于诊断（解释为什么慢/错），不进入对比结论。反例教训：早期「轮次对比」一度用 PI 浏览器 L1 对 Tabbit L3 得出结论，属于不对称证据，作废重测。

## 2. PI 浏览器侧：原生日志即证据，无需额外处理

落点（dev 实例的 userData 下，目录名以本机实际为准）：

- `tasks/<任务>/task.jsonl`：事件流。`kind=tool` 记录每次工具调用的名称与入参（含 `query_receipt` 的 `wait_ms`）、`durationMs`、token 用量、结果行。步数/耗时瓶颈分析用它。
- `agent/sessions/local/*.jsonl`：pi 会话原文。完整消息链，含模型 thinking、每次 toolCall 代码与返回、回执状态。逐轮复盘用它。
- 判定 PI 浏览器行为时优先读这两处**原回执**，不要依赖 UI 转述（AGENTS.md 既有规则同样适用于评测）。

注意：`debug-port` 文件可能滞后于实际端口；dev 重启后用 `lsof -nP -iTCP -sTCP:LISTEN | grep -i electron` 扫描最可靠。壳 UI 是单页面，所有标签页的会话 DOM 都在壳 renderer 页内（`about:blank` 原生页 + 壳绘制），驱动时勿假设每标签一个 target。

## 3. 参考产品侧：CDP 抓不到 agent 通道，代理层可以

实测结论（Tabbit 2.0.46，本地任务模式）：

1. **CDP Network 域无效**：browser 级 `Target.setAutoAttach` + 对全部 target 开 `Network.enable` + reload 后再抓，只能看到页面资源与营销 API。原因：本地任务的控制流量走**浏览器主进程原生网络栈**，不经过任何 DevTools 可见 target；页面侧无 WebSocket/SSE。本地数据目录（`local_agent_gateway/`）只有 catalog 缓存与上传队列，不保留历史。
2. **代理层全量可见**：该浏览器全量流量走本机 HTTP 代理（`lsof` 实证）。在代理前串 mitmproxy 即可捕获主进程通道：

```sh
# 1) 抓包代理（上游再指回本机代理）
mitmdump -s mitm-capture.py -p 8080 --mode upstream:http://127.0.0.1:7897
# 2) 浏览器带代理与免验签启动（免装 CA）
open -na "<App>.app" --args --remote-debugging-port=9333 \
  --proxy-server=127.0.0.1:8080 --ignore-certificate-errors
```

3. **通道解析口径**（Tabbit 实测，协议为纯 HTTPS）：
   - `POST <host>/api/v1/local-agent-runtime/responses`：**每次 POST = 一轮模型往返**。body 为完整 input 数组（system prompt + 历史消息 + 本次输入）；响应为 SSE 流，`response.output_item.added` 中 `type=function_call` 即本轮工具调用（名称 + arguments），`response.output_text` 为文本输出。
   - `POST .../audit/state/query`：执行状态高频轮询（单任务可达千次级），是墙钟的一部分，可作节奏证据。
   - 响应流中包含全量工具目录（数十个工具定义），统计调用时须按 `output_item.added` 事件过滤，不能数整个响应里出现的工具名。
4. **评测结束必须正常重启参考产品**（去掉 `--proxy-server` 与 `--ignore-certificate-errors`），恢复日常使用。

## 4. 指标口径（双侧对齐后才可比）

| 指标 | PI 浏览器取法 | 参考产品取法 |
|---|---|---|
| 模型轮次 | session jsonl 的 assistant 消息数 | `responses` POST 次数 |
| 每轮工具调用 | toolCall 条目 | SSE `output_item.added(function_call)` |
| 每轮耗时 | 消息时间戳差 | 相邻 POST 时间戳差 |
| 上下文完整性 | 消息链原文 | POST body input 数组 |
| 任务墙钟 | 发送→完成（驱动计时） | 同左（注意其自报「用时」不含排队与轮询延迟，对比以墙钟为准） |

公平性前提：双侧同一模型（实测将 Tabbit 本地任务从默认模型手动切到与 PI 浏览器同代 deepseek flash）、提示词逐字一致、判定不看自述而看 DOM 终态与产物文件。

## 5. 实测坑清单（复用前先读）

1. **file:// 借入被拒**：PI 浏览器本地模式只允许借入 `http(s)` 源页（安全设计）。评测 setup 页必须由本地 http server 提供；server 必须连子目录资产（如 `vendor/`）一起服务，否则组件页（canvas 终端等）静默假死，两侧都会产出「假通过」。
2. **残留标签页污染判定**：按 URL 后缀匹配 setup 页时，先关闭同后缀旧页；「同 URL 排除」条件会漏关同 URL 旧页，导致读到上一次的 DOM 终态。
3. **上游页面漂移**：公网页面会改版（实测 example.com 的链接文案与 h1 由其 `/s.js` 动态注入，example.org 无 h1）。期望值写死会导致正确回复被判失败；发现双侧一致「失败」时先核对该页面的当前真实 DOM。
4. **网络瞬断归因**：DNS 污染与 API 瞬断（ENOTFOUND）会造成整批超时，属环境故障非能力差异；重跑恢复后以重跑数据为准，并在报告标注。
5. **产物路径差异**：PI 浏览器统一落交付根（`~/Downloads/PI 浏览器/`）；参考产品落会话工作目录（可能写进任意 cwd，实测为 `~/Documents/work/data-agent-related/`）。判定前先清理双侧陈旧产物，否则存在性检查会误判；checker 检索路径需同时覆盖参考产品 agent cwd（已修）；同时注意一侧驱动的「预清理」可能误删另一侧产物——证据须在判定时即落日志。
6. **敏感信息**：wire 抓包含登录态与 cookie，证据目录只留本地、不入 git、不进提交；报告里营销/遥测域名等无关流量脱敏或略去。
7. **「能力失败」与「判定口径错配」必须分清**：双侧一致或单侧失败时，先核对产物是否落在 checker 之外的路径、行数口径是否把装饰行计入（实测 c32 表头外多 2 行标题行被判 FAIL，数据行实际全对；c18/c19 文件落在参考产品 agent cwd 被误判）。修复 checker 后须离线复核旧证据并修正报告结论。
8. **PI 浏览器侧 tools 指标口径**：驱动汇总的 tools 数是 UI 转写行数（≈实际调用数的 2 倍，含回执行）；跨侧工具次数对比必须用 pi session jsonl 的 toolCall 数与 wire 的 function_call 数，不要用驱动汇总值。
9. **评测代理可读仓库与 harness 源码（证据污染）**：PI 浏览器本地模式 bash 有全盘访问，实测 c33 代理用 lsof/ps 找到 fixture server 后 `cd` 进仓库读了 harness、cases.json 与页面源码，可能影响行为可信度。今日缓解：双层——① prompt 约定（驱动给每个任务 prompt 拼接 `CONVENTION_SUFFIX`，要求只通过页面交互与任务产物完成任务；属软保证，不构成硬约束，被测代理不可信任会遵守）；② 机械审计兜底（CONTAMINATION_MARKERS 匹配工具调用路径，命中即标 contaminated，不因遵守约定而豁免）。根治方向：评测在隔离的临时 checkout/独立构建上跑，使仓库路径不可达（P2，待用户确认）。
10. **环境残留与超时打断**：旧 mitmdump 可能残留占用 8080（启动前先 lsof 检查）；bash 工具单命令 10 分钟上限会杀全量跑——驱动已逐用例落盘 jsonl，被杀后用 `--only` 补跑剩余用例并合并；PI 浏览器侧首跑被杀后全量重跑，runs 目录会残留孤儿 partial 文件，归档时以完整 20 条为准。
11. **run-tabbit 过滤 skip 用例**：`skip:"tabbit"` 的用例（如 c25）此前未在驱动中过滤，会在 Tabbit 侧误报 FAIL（已修）。
12. **首跑超时 ≠ 能力失败**：同用例首跑超时、重跑通过属环境抖动（实测 Tabbit c33）。机制：驱动对 timeout 形失败自动重跑一次，重跑结果生效并落 `stability: "rerun-after-timeout"`，报告将此类用例单独标注为稳定性问题，不计入能力差异。
13. **原生错误弹窗卡死 CDP（2026-12-12）**：主进程未捕获异常弹 `NSAlert runModal` 阻塞主线程，CDP 端口 TCP 可连但永不响应，仅 SIGKILL 可恢复；且 stderr/实例日志常无栈。定位手段：`sample <pid> 3` 看 `runModal` 帧，或 `screencapture -x` 截屏读弹窗全文（含完整 JS 栈）。驱动已加驱动侧死线（withDeadline）+ CDP 健康探测，死线触发且 CDP 死则 abort（exit 2），用 `--resume` 续跑。重启实例前必须 `rm -f <profile>/Singleton*`。
14. **out/main 构建产物陈旧（2026-12-12）**：手动起的 electron 实例加载 `out/main/index.js`；改了主进程源码后 `electron-vite dev` 的 watcher 未必重建（其 electron 子进程死亡时 watcher 空转）。改完主进程必须 `npx electron-vite build` 并在产物中确认改动确实存在，再重启实例，否则会把「修复无效」误判成「修复错误」。
15. **主线程单阻塞源：错误弹窗 vs 死锁要分清（2026-12-12）**：同一现象（CDP 无响应 + 主进程存活）有两种根因：未捕获异常弹窗（可截屏看到 TypeError 栈，按栈修码）与纯死锁（弹窗不存在，sample 看 JS 栈）。先截屏再采样，不要直接假设其一。
16. **DNS 污染侧向性（2026-12-12）**：公网用例（wikipedia 系）在直连下间歇被劫持（解析到 facebook 段 IP），单侧慢 20–40 倍且不稳定；双侧网络路径必须对齐（本日改为 PI 浏览器直连代理、Tabbit 经 mitm→上游代理），基线须在同条件下重跑（L-001 直连 vs L-002 代理不可跨比）。
17. **UI 措辞漂移打崩判定器（2026-12-12）**：壳文案从「已停止」改为「已暂停生成」后 c25 判定器确定性 FAIL。判定器匹配 UI 文本时用可容忍的正则（多候选词），发现双侧行为正常但单侧判定失败时先 diff 判定器与当前 UI 文本。
18. **agent 走捷径绕开被测能力（2026-12-12）**：c37 意在测下载通道，agent 用 bash curl 直取内容，回复合规但通道未被测。判定按「拿到内容」通过时，须在报告中注明通道未被强约束；要测通道本身需在用例语义中排除旁路（如禁 bash）。
19. **长跑实例的代码新鲜度与多会话构建（2026-12-13）**：dev 实例只加载启动时刻的 `out/main`；其他会话可能在你评测期间重新构建或提交产品代码，实例代码与新 main 的对应关系随即失效，会产生无法归因的伪慢/伪失败。评测前用 `ps -o lstart` 对比实例启动时间与 `out/main` 构建时间，实例早于构建即重启；直接用驱动的 `--launch` 托管实例可把该变量收归驱动管理。
20. **超时停止失败的会话会迟到污染下一个用例（2026-12-13）**：ask() 按 `.entry.result` 数量基线判定新结果，若超时后的「停止会话」未生效（点击失败被吞），旧会话迟到完成会新增一条 result：它既让下一用例的 waitForFunction 提前满足，又让 reply() 读到别的用例的回复（症状：checker detail 出现其他用例的文案、toolCalls 畸高、reply 与本例 prompt 无关）。该行数据必须作废；跑基线/全量前用新实例可大幅降低概率。驱动侧部分缓解（2026-12-14）：停止点击未生效时中止运行，不再静默走重跑；「停止已挂起但 agent 永不确认」场景仍待办。
21. **弹窗类用例的耗时方差是 agent 路径分叉，不是固定开销（2026-12-13）**：c29 在同一实例上首跑 448s 超时、重跑 46.5s/18 工具通过。归因要读 `tasks/<id>/task.jsonl` 的会话记录：快路径 = 一次 mutate 点击 + list_tabs + 一次弹窗页读态 + 关闭；慢路径 = 反复 list_tabs、翻回执文件、重试定位。只看秒数会把行为分叉误判成性能回退；产品优化点在弹窗 target 可达性与关闭回执的可观测性。
22. **setup 导航不能在面板的新标签页面上用地址栏 plain Enter（2026-12-13）**：B-030（4ff7d38）把「未修饰的地址栏提交替换当前页」定为「用 URL 替换面板」手势，在 Agent 面板自己的新标签页（new-tab surface）上触发会折叠面板，setup 类用例因此在导航后等不到输入框（0/12 通过，干净 HEAD 复现）。驱动的 setup 导航改走应用 API `window.piBrowser.tabs.navigate`（同一终态，不触发手势），与带 disposition 的打开、agent 侧导航同料。新面板手势类验证归 shell-ui 分组，不进用例集。
23. **同仓库并发开发会话会持续占用 PI 浏览器实例（2026-12-14）**：其他 Agent 会话开发产品功能时会用同一 userData 反复起 verify 任务（`~/Library/Application Support/PI 浏览器/tasks` 高频新增目录），此时评测任务会与它会话交错、互相污染回复。应用不支持独立 userData（`app.setName` 决定路径，无 env 覆盖），无法并行第二实例。起 PIB 侧评测前，先查该 tasks 目录最近 10 分钟有无新增目录；仍在新增就等窗口，等不到就按「该侧未跑及原因」记录，绝不带病起跑。固定回归组基线同样受此约束。
24. **参考产品有服务端策略风险，先探针再全量（2026-12-14）**：Tabbit 免费账号的「本地任务」发送按钮被服务端硬性禁用（React fiber `membership: "required", blocked: true`，点发送弹「开通会员可抢先体验」），与代理、模型、输入方式均无关；前一天同账号同流程还正常。参考产品可用性是外部依赖，起环境后先用一个最短 prompt 做发送探针，确认能进入会话再全量跑；探针失败即记录该侧未跑及原因。
25. **参考产品本地任务的会员态有 loading 暂态（2026-12-15）**：与坑 24 的硬禁（`membership: "required"`，点发送弹会员弹窗）不同，起环境后发送按钮在约 20 秒内处于 `membership: "loading"` 的 disabled 状态，随后自行恢复可发送；若驱动的发送重试窗口短于该暂态，会把正常账号误报成「send failed: disabled」而判整侧不可用。发送前应等按钮可点（驱动重试已放宽到 30 次 × 1.2s，约 36 秒）；只有重试耗尽仍 disabled 或出现会员弹窗时才按坑 24 记不可用。探针仍必做。
26. **参考产品 UI 把 Markdown 链接渲染成锚点，纯文本回复丢失 href（2026-12-15）**：Tabbit 的回复正文把 `[名称](https://…)` 渲染成超链接，驱动读 UI innerText 只剩链接文字，固定回归组 c5（查事实 + 给来源 URL）因此判 FAIL；wire 里模型原始回复带完整 URL，属于判定口径错配而非能力失败。判定应接受可识别的来源名（如 github / npm / 官方域名）与版本号同时出现，与 PI 浏览器侧 c5 的域名/来源口径对齐；不能把「UI 文本里没有裸 URL」当作没给来源。
27. **参考产品本地任务目录按本机日期分桶，UTC 取日期会找错目录（2026-12-15）**：Tabbit 产物写在 `~/Tabbit/local-task/<本机日期>/local_<sessionId>/`，而驱动原先用 `new Date().toISOString().slice(0,10)` 取 UTC 日期拼路径；凌晨（北京时间 00:00–08:00）UTC 日期比本机日期早一天，跨日时段 c50 的 Markdown 产物被判 `file=missing`，实为路径错配（文件在正确 session 目录下且内容达标）。产物判定前应扫描日期分桶按 `<sessionId>` 定位目录，或直接按会话目录名递归查找，不假定日期等于 UTC 当天。
28. **参考产品 wire 的 toolCalls 字段对每个工具调用双计（2026-12-15）**：`wireWindowMetrics` 原先按响应体里 `"type":"function_call"` 的出现次数计数，而流式 SSE 会把同一个调用同时放进 `response.output_item.added` 与 `response.output_item.done`，报出的 `toolCalls` 约为真实调用数的两倍（如 c1 实为 6 次、字段报 18）。做逐用例序列对照时应按 `call_id` 去重统计（`lib.mjs` 已改为对 SSE 响应按唯一 `call_id` 计数，非 SSE 响应体保持原计数并补单测）。
29. **其他会话的 WIP 构建会污染共享 dev 实例（2026-12-15）**：PI 浏览器 dev 实例与仓库其它开发会话共用同一 userData 与进程，实例里跑着别人未提交的构建时，壳 UI 可能出现 WIP 回归（本次为历史条带 `.strip-group` 的 favicon 溢出盖住「New tab」按钮，驱动每例 30s 点击超时），且共享标签页还会混入他人会话的页（如 cn.bing.com 搜索页）。即使 tasks 目录安静满足坑 23，只要实例代码不是已提交且干净的构建，评测结果也不能归因于某个提交；此时按「该侧受阻」记录 partial 证据与原因，不把 WIP/环境故障计入能力对比，也不得为跑评测去修改或重启用户实例。
30. **PI 浏览器 composer 逐键输入会被 Enter/@ 快捷键改写 prompt（2026-12-15）**：壳 composer 是 Lexical contenteditable，未修饰 Enter 提交（`Composer.tsx` KEY_ENTER_COMMAND）、`@` 打开已开标签选择器并 `preventDefault`（`AgentPanel.tsx` composerKeyDown）。驱动原先 `pressSequentially` 逐键输入：prompt 里的 `\n\n` 让 prompt 与评测约定后缀被拆成两次提交（每次用例多出一个只含后缀的后续任务，可与下一用例并发/抢占面板，c42 曾因此读到上一例的 stale 结果；且约定后缀没有随首个 prompt 送达），c53 的 `agent@example.com` 里的 `@` 被吞成 `agentexample.com`，导致任务输入本身已被改写。驱动已改为 `page.keyboard.insertText(text)` 一次性插入整段文本再按 Enter；核查任务记录 `tasks/<id>/task.json` 的 `text` 应包含完整后缀且每个用例只有一个任务目录。
31. **PIB 弹窗路径导致 c29 病态慢/超时（2026-12-16）**：同一隔离实例上 c29 单轮 230–445s 波动且超时重跑才通过；会话日志显示 `context.pages()` 看不到 `window.open` 弹窗，随后 `list_tabs` 等 CDP 调用 30s/60s 超时、任务长期 `running`，最终 `connectOverCDP Timeout 30000ms exceeded`，只能靠 `context.newPage()` 打开 popup-target 读内容；CLI c29 则 `waitForEvent('popup')` 超时 + `worker_exit`。源码线索：`apps/desktop/src/main/tabs.ts` `wrapPopup` 对 `identify(tab)` 失败静默吞错（注释只归因页面已关闭），`task-browser.ts` `adoptPopup` 依赖 `targetId`/`applyPolicy` 成功才加入任务 targets。归类 P1 候选，根因定位/修复需专门复现，不把该时间计入模型效率对比。
32. **隔离 profile 运行 PIB 评测要同时给 Electron 与驱动传 `PI_BROWSER_USER_DATA`（2026-12-16）**：桌面端 userData 仍由 `app.setName` 决定，无 env 直接覆盖；本轮用独立 wrapper 调 `app.setPath("userData", process.env.PI_BROWSER_USER_DATA)` 启动隔离实例（不要用 `--launch` 配隔离 profile，`launchPiBrowserDev` 不传 user-data-dir，portFile 会找不到）。`lib.mjs` 的 `SESSIONS_DIR` 与 `run-pibrowser.mjs` 的 `debug-port` 已支持 `PI_BROWSER_USER_DATA`（路径应与 CLI 一致，建议用绝对路径），驱动进程本身也要带同一 env，否则 `toolCalls=null`、污染审计/会话定位失效（本轮 PIB 记录缺 `toolCalls`，只能事后按任务目录统计）。隔离实例复用用户 dev renderer（`http://localhost:5173/`）时必须设置 `ELECTRON_RENDERER_URL`，否则壳加载 `file://.../out/renderer/index.html` 报 shell UI page not found；首次启动偶发无 renderer/无 `LocalAgent/endpoint.json` 更新，杀掉重起一次即可。评测仍不得重启/修改用户实例（坑 23/29）。
33. **UI 任务无 `.entry.result`（needs-handoff/needs-review）会让旧完成判定误超时（2026-12-16）**：c51/c53..c58 等停在 `needs-handoff`/`needs-review` 的任务没有 `.entry.result` 行，`page.waitForFunction` 等 `.entry.result` 数量增长会 420s 超时误判。`run-pibrowser.mjs` 已改 `waitFinished`：轮询 result 行数增长，或停止按钮消失且最后 `.entry.agent` 文本非空后短暂二次确认；超时后停止等待也改用该判定。
34. **评测代理对 `example.org` 的 502/ERR_TIMED_OUT 是网络路径故障（2026-12-16）**：mitmdump 上游代理条件下 Tabbit CLI c27 对 example.org 出现 502 Bad Gateway → ERR_TIMED_OUT，7 步 139.6s 失败；停 mitmdump、去掉 `--proxy-server/--ignore-certificate-errors` 正常重启 Tabbit 后同例 3 步 0.8s 通过。此类首跑失败按环境故障重跑并保留原失败证据。
35. **CLI 文档漂移：外部 CLI 的 `nodejs` 不是浏览器本地任务模型（2026-12-16）**：B 线三侧 `pibrowser-cli`/`tabbit-cli`/`ego-browser nodejs` 均由调用方子 Agent 提供 Playwright JS 脚本，由浏览器执行脚本；`evaluation/cli-evaluation.md` 原写 PIB/Tabbit 由本地任务模型执行与实测不符，已在本地文档修正。环境准备中的模型对齐/会员态探针只影响宿主机可运行性，不参与 CLI 用例执行。
36. **B 线判定口径与 A 线 CHECKS 的两个错配（2026-12-16）**：PIB CLI c2 的摘要 199 字且不含 A 线 checker 要求的“结论”二字，子 Agent 按内容判 ok=true（任务达成，判定口径需放宽）；PIB CLI c51 正确停在 login-required、未声称发布，但子 Agent 以“未执行发布”标 ok=false，按 A 线 CHECKS 语义应为通过。后续应把 B 线复核规则与 A 线 CHECKS 对齐并显式处理 handoff。
37. **wire JSONL 字段名是 `kind` 而非 `type`、时间在 `at`（2026-12-16）**：按 `type` 统计会全空；A 线 Tabbit 跑次归档应按 `at` 时间窗切片（本轮 12:30–12:46 切片 6438 行），wire 含登录态只留本地、永不入库。

38. **`electron-vite dev --rendererOnly` 仍会拉起默认 profile 的 Electron（2026-12-17）**：electron-vite 6.0.0 下该参数依旧执行 `startElectron()`，隔离实例方案里用它起 renderer 会短暂启动默认用户目录的 Electron，并改写默认 profile 的 `debug-port` 与 `DevToolsActivePort`（真实 PI 浏览器未运行时尤易发生）。隔离评测应改用自定义脚本只调用 electron-vite 的 `resolveConfig` + vite 起 renderer（本轮 `/tmp/pib-eval-renderer-serve-20261217.mjs`），再由包装脚本 import 指定 worktree 的 `out/main/index.js` 并 `app.setPath("userData", process.env.PI_BROWSER_USER_DATA)`。
39. **Electron 自行覆盖 `--remote-debugging-port`（2026-12-17）**：主进程会选空闲端口并 `app.commandLine.appendSwitch("remote-debugging-port", …)`，命令行传入的端口值不可信；实际端口以当前 profile 下的 `debug-port` 文件为准（本轮隔离 profile 为 56180），驱动 `--port` 传该值。
40. **`findPiBrowserSession` 只读会话文件前 20KB 导致 `toolCalls=null`（2026-12-17）**：本地模式 system prompt 本身超过 20KB，首条 user 消息位于 21KB 之后，按前 20KB 截断匹配 prompt 会全部匹配失败，记录落在 `sessionFile:null/toolCalls:null` 且不报错。已改为读整文件匹配；历史跑次可用全文件匹配离线补齐。同日修复后重跑正式跑次（`pibrowser-20261217b.jsonl`），旧跑次留档不再引用。
41. **Tabbit 本地任务模型展示名漂移（2026-12-17）**：`model-presentation` 显示 `DeepSeek-V4.1-Flash-1214`（驱动注释预期 `-1017`），但 wire 请求体 `"model":"deepseek-flash"` 正确，属服务端展示名漂移。验收以请求体模型名为准，不以 UI 展示名为准。
42. **下载链接的 Playwright download 事件在两侧 CLI/本地模式都不可依赖（2026-12-17）**：c63 下载纯文本附件时，点击 `a[download]`/下载链接后由浏览器自身接管落盘，`page.waitForEvent('download')` 超时、收不到事件（PIB 本地模式 18 calls / 38.9s、PIB CLI 36.9s 6 步、Tabbit CLI 改走 `page.fetch`）。两侧最终都靠旁路（fetch 链接或读已落盘文件）拿到内容，通过不代表下载通道被测到（见坑 18）；记为 P1 候选，需产品侧确认下载事件是否应暴露给 agent/外部 CLI。
43. **`--pinned --repeat 3` 续跑必须带原参数（2026-12-17）**：中断后只带 `--resume <file>` 会按默认全量单轮跑，产出非固定组记录；本轮续跑偏差文件改名 `pinned-base-20261217.unpinned-rep1-partial.jsonl` 留档，不计入基线。固定回归组续跑命令需同时带 `--pinned --repeat 3 --resume <file>`。
44. **Tabbit 本地任务文件产物目录改到固定工作目录（2026-12-17 夜间）**：c57/c65 首判 `file=missing` 但回复声称已写文件；wire 的 `exec_command` 参数显示本地任务 agent 的 shell `workdir` 是 `/private/tmp/tb-rmrf/project`，文件真实落盘在 `<workdir>/data/`（books.csv 11 行、actions.md 标题+3 条列表齐全）。同时 `~/Tabbit/local-task/<date>/local_<session>/` 本轮没有任何新建目录。checker 已加 `LOCAL_TASK_WORKDIR` 候选路径与对应 stale 清理并离线复核两例。发现「回复说写了但 file=missing」时先查 wire 里的 `exec_command workdir`，不要直接判能力失败。
45. **wrapper 方式启动隔离 PIB 实例必须显式导出 `DEEPSEEK_API_KEY`（2026-12-17 夜间）**：`main/settings.ts` 的 `loadDevEnv()` 用 `app.getAppPath()` 找 `.env`，wrapper 脚本启动时该路径不指向 worktree 根，复制 `.env` 不会被读到；症状是整批用例 0.x 秒失败、回复 `No API key found for deepseek.`（toolCalls/sessionFile 全 null）。启动命令前从 worktree `.env` 导出环境变量即可（不要打印值），先用 c3 探针确认。当批失败数据作废留档，不计入能力结论。
46. **裸 Electron 二进制启动隔离实例需显式 `--lang=zh-CN`（2026-12-18）**：用 `electron out/main/index.js` 直接起隔离实例时，尽管 macOS 系统语言为中文，Electron 默认 locale 落在 en，壳 UI composer 占位文案是英文（如 “Type a task”），驱动的中文文案匹配（“输入任务”）找不到 composer，整侧卡在 setup。启动命令固定带 `--lang=zh-CN`；判定器匹配 UI 文案前先确认实例 locale（坑 17 的 locale 变体）。
47. **Tabbit 本地任务固定 workdir 在 `/tmp` 下，宿主清空 `/tmp` 后任务全挂（2026-12-18）**：坑 44 记录的 workdir `/private/tmp/tb-rmrf/project` 被系统清空后，Tabbit c3 探针即失败并弹阻断对话框「无法访问任务的原文件夹 /private/tmp/tb-rmrf/project」，按掉对话框也不恢复。处置：`mkdir -p /private/tmp/tb-rmrf/project` 后重启 Tabbit 或点击「关闭」再跑探针（本轮实测 mkdir + 关闭弹窗后探针 6.0s 通过）。起 Tabbit 侧环境前先确认该目录存在；/tmp 被清属于环境故障，恢复后重跑受影响用例。
48. **`PI_BROWSER_USER_DATA` 只是驱动侧约定，不是产品能力（2026-12-18）**：产品本身没有 userData 覆盖入口（坑 32），`app.setPath("userData", …)` 必须由 wrapper 自己调用；重写启动脚本时若只传 env 不调 `setPath`，实例会静默落到真实用户 profile 上（本轮实测：真实 profile 被短暂占用约 20s，立即 kill，核查真实 tasks 目录无新增、清除误写的 debug-port 后无残留）。写 wrapper 时把 `app.setPath("userData", …)` 与 import 主进程放在同一脚本的最前面，启动后先核对进程命令行/任务目录归属再接驱动；一旦误用真实 profile，按污染事件记录并核查真实 tasks 目录。

49. **Tabbit 超时重跑前必须等待旧会话结束（2026-12-18 夜间）**：c18 在直连抓包下实际耗时约 590s，超过驱动默认 420s；驱动在 `!ok && /timeout/` 时立即 `runOnce(c)` 重跑，旧任务仍在会话页运行，导致宿主页 `Page.navigate`/`Runtime.evaluate` 连续 CDP 超时，后续 10 例记录成 0.0s 伪失败（`tabbit-20261218-2218.jsonl`/`-2247.jsonl` 留作事故证据）。已给 `run-tabbit.mjs` 加保护：超时后先 `waitDone(Date.now()+240000)` 等旧会话 rating prompt 出现再重跑，未结束则记 `no-rerun-old-session-running`；恢复时干净重启 Tabbit、关闭陈旧标签、新建跑次文件从已验证有效的 c1/c2/c3/c5 续跑，c18 312.3s 一次通过。
50. **PI 浏览器驱动壳 UI 识别硬编码 `localhost:5173`（2026-12-18 夜间）**：5173 可能被机器上无关用户进程占用（本轮是无关 vite，不能杀）；隔离环境 renderer 改到 5199 后驱动找不到壳 UI。`run-pibrowser.mjs` 与 `lib.mjs` 已改为按 `http://(localhost|127.0.0.1):<port>` 候选 + composer `[aria-label="输入任务"]` 内容确认，`open()` 去掉 5173 URL 过滤；起环境前先确认 renderer 端口占用情况，不要强杀他人进程。
51. **用 CDP `/json/close` 批量清理 PIB 标签可能把实例关退出（2026-12-18 夜间）**：清理全量跑次遗留标签时，把最后窗口/标签关完触发 `window-all-closed`，隔离 Electron 进程退出（debug-port 60923 失效）。不要批量 close 到只剩壳 UI；需要干净实例时直接重启隔离实例并重新读取 `profile/debug-port`。
52. **mitm 上游 7897 宕机时改用直连普通模式（2026-12-18 夜间）**：`127.0.0.1:7897` 无监听时不要继续 `--mode upstream`；先 `curl -s -o /dev/null -w "%{http_code}" --max-time 3 -x http://127.0.0.1:7897 https://example.com` 与直连 `curl https://example.com` 分别探活，确认直连可用后用 `mitmdump -s evaluation/harness/mitm-capture.py -p 8080 --set confdir=$HOME/.mitmproxy-tabbit`（直连普通模式）启动，Tabbit 仍带 `--proxy-server=127.0.0.1:8080 --ignore-certificate-errors`；A 线结束后必须正常重启 Tabbit 去掉代理与免验签参数，再跑 B 线 Tabbit CLI。
53. **Tabbit c18 超时阈值与长跑后台化（2026-12-18 夜间）**：Tabbit 侧 c18 在 420s 默认阈值下曾超时（事故首跑约 590s），重启后同例 312.3s 通过，耗时方差大；全量跑固定 `--timeout 900`，用 `nohup ... &` 后台运行并轮询日志/jsonl（bash 单命令约 10 分钟会截断），驱动超时保护见坑 49。
54. **全新隔离 profile 首启会被「从 Chrome 导入」提示遮住「新标签页」按钮（2026-12-19）**：隔离 profile 第一次启动且本机装有 Chrome 时，新标签页表面会展示一次导入提示，模态遮罩拦截点击，`openAgentTab` 的 `getByLabel('New tab')` 点击超时 30s、整批用例 0 通过（tools=0、reply 为空）。起新隔离实例后先用 CDP 点掉提示（含「暂不」文案的按钮）或预先写入已回答过的 settings，再跑用例；判读时 `tools=0` 且错误为 New tab 点击超时应先怀疑此类遮罩，而不是模型或用例问题。
54. **DeepSeek API key 余额耗尽（402 `insufficient_balance_error`）（2026-12-18 夜间）**：pinned 基线 repeat3 自 c5 起所有用例 1.2–6.8s 立即失败、calls 0–2，日志含 `402: {"message":"Insufficient Balance"...}`；`curl -H "Authorization: Bearer $DEEPSEEK_API_KEY" https://api.deepseek.com/user/balance` 显示 total_balance `-0.01`。这类失败不得计入能力回退：基线行按实际写入台账并在 description 注明失效轮次；模型 API 不可用期间停止 A 线模型评测与需要固定回归基线的产品落码；B 线 CLI 由外部脚本驱动、不经浏览器内置模型，可继续执行。
55. **B 线记录与 PIB CLI 中断恢复（2026-12-18 夜间）**：三侧 c2（公网 Wikipedia）因 DNS 污染/连接超时同时失败，按环境失败单列不判能力；ego 的 `commands` 项缺 `urlBefore/urlAfter`（`operations` 内有），下轮在记录模板/子 Agent 提示里补齐；PIB CLI 在 bash 2 分钟超时 SIGTERM 杀掉进行中调用后出现 LocalAgent socket 挂起（`diagnose` 也挂起、runtime.sock 残留约 10 个半开连接），重启隔离实例恢复，记为 P1 候选。
56. **B 线步骤统计拆分协议命令与业务轮次（2026-12-19）**：`commandCount = commands.length` 会把 PIB/Tabbit 独立的 `diagnose`/`receipt`/`finish` 与 ego 脚本内的 `finish` 混在一起，显得 PIB 步骤虚多（v1.4 全量：PIB 92 = 46 nodejs + 22 diagnose + 20 finish + 4 receipt；Tabbit 75 = 37 nodejs + 19 diagnose + 19 finish；ego 61 全部是 nodejs）。记录新增 `protocolCommandCount`（独立控制/协议命令数，不含业务 nodejs）与 `businessRoundCount`（实际业务脚本轮次，ego 排除仅 finish/handOff 的收尾轮），报告同时列总命令数、协议命令数、业务轮次；固定回归组对比以业务轮次为主、协议命令单列。PIB CLI 产品侧同轮修复：客户端等待超时（不再无限挂起）、host 侧 `callId` 帧关联（并发/中断后旧结果不再覆盖新帧）、Playwright 常见错误 `Hint:`（选择器引号、FrameLocator 无 waitForTimeout、定位超时）。属评测器修改，下一轮产品侧跑次前先重建基线。

57. **PIB 驱动会话匹配对含模板占位符的 prompt 失效（2026-12-20）**：`lib.mjs` 的 `findPiBrowserSession` 用 prompt 前 40 字符匹配会话；c80 的 prompt 含 `{SETUP_HTTP}`，实际送进代理的是替换后的 URL，前 40 字符不再等于 `cases.json` 里的原文，导致该行 `toolCalls / contaminated / browserJsRuns / effectMissing` 全为 null（本次人工按会话 mtime 顺序与结果行对齐补算：c80 实为 10 calls、7 runs、0 effect 缺失、无污染）。修法：匹配前对 prompt 做与驱动相同的占位符替换，或对 `{SETUP_HTTP}` 通配；属评测器修改，下一轮改前先重跑基线。
58. **PIB c24 checker 把「网络绕行」判成失败（2026-12-20）**：`en.wikipedia.org` 当日直连不可达，PIB 代理 `goto` 超时落到 Chrome 错误页后改走 `api.wikimedia.org` 取同一表格并给出正确答案（均值 66.9），但 c24 checker 要求打开标签页中存在 wiki 页 → 报 `no wiki page open` 判 FAIL；同轮 Tabbit 重试后加载真实页通过。属判定口径与环境叠加，不计能力差异；修法：checker 接受「回复含正确数值且说明页面不可达/改用 API」或放宽标签页要求。
59. **辅助进程 cwd 在主仓库经 `lsof`/`ps` 泄露路径，再次触发污染判定（2026-12-20）**：c79 代理为确认热更新服务而执行 `ps`/`lsof`，输出里带出 `personal/pibrowser`（`run-pibrowser.mjs` 的 tea-shop 服务进程 cwd 在主仓库），按机械口径该例记 `contaminated` 并剔除能力对比；代理自述未读仓库文件。根治仍是评测在独立 checkout/独立 cwd 下跑（P2 升 P1），在此之前报告须注明「lsof/ps 可见仓库路径」这一已知泄露面。
60. **用例集滚动规则与 13 个固定回归组冲突（2026-12-20）**：pinned 13 + 总数上限 20 只剩 7 个滚动位，若继续「每天至少新增 5 例」会每天淘汰 5/7 滚动用例，覆盖反而变差；同时 c79–c81 之后的新用例需要新的 fixture 页与双侧 setup/CHECKS，跨会话并发时会和别的会话的 harness WIP 撞车。本轮以 v3.2（当日新增 c79–c81）作为当日用例集并做其 A 线首测，不追加 5 例；规则修正待用户定夺（缩小 pinned / 提高上限 / 每 N 天批量滚动 5 例）。
61. **Tabbit 逐例 wire 抽取要点（2026-12-20）**：按 `prompt_cache_key` 分组会话比按 prompt 文本匹配可靠——c19/c24 等长 prompt 的首个请求体常被 200KB 截断看不到用户消息，c18 会话中途换了 cache key（相邻 1s 内两段需合并）；请求体里 `（评测约定` 后缀前的文本可用来识别用例。按会话回算的逐例调用数与驱动 `toolCalls` 逐一吻合；同轮 Tabbit c80 FAIL 经核对 `todo-app.html` 源码（`.done span` 为浅灰 `#aeaeb2` + 删除线，需求只要求删除线+变浅）确认是代理误判 R2，非 checker 口径错配。

62. **新用例 c86 的 checker 把「解释里提到被排除的书名」判成失败（2026-12-21）**：`excludes` 原为「回复不含 The Long Meridian / Atlas of Small Things」，双侧本轮回复都完整列出 4 本合格书并说明另外两本为何不符合，却双双 FAIL（同坑 7 的判定口径错配）。改为「提到被排除书名时必须同时出现排除措辞（不符合/排除/未计入/…）」，并用当轮两份回复离线复核改判通过。教训：含排除条件的汇总题，checker 判定的是「合格集合的呈现」，不是「被排除项一次都不出现」。
63. **会话匹配扫全文会被后续用例的 stale 标签页标题命中（2026-12-21）**：上一例的 prompt 留在浏览器标签标题里，下一例 `pages()`/tabs 回执把标题带进 `toolResult`，于是 `findPiBrowserSession` 全文件 `containsInOrder` 让 c1/c2/c3/c5/c18/c24/c27/c80 全部匹配到同一份后跑会话（c80），`toolCalls / contaminated / browserJsRuns` 张冠李戴。修复：只匹配会话**首个 user 消息**的文本（`firstUserMessageText`，附回归测试）。
64. **隔离实例跑次必须带 `PI_BROWSER_USER_DATA`（2026-12-21）**：驱动按该环境变量找会话目录，不传就读默认 `~/Library/Application Support/PI 浏览器/...`，隔离 profile 的会话找不到 → 整批 `toolCalls / contaminated` 为 null。开跑后检查 jsonl 首行 `toolCalls` 非空即可早发现；本轮 20 例全 null 已从隔离 profile 会话离线回算（84 calls、js 56、effectMissing 0、污染 0）。
65. **用例集 v3.3 滚动执行（2026-12-21）**：按「每天 ≥5 新例、上限 20」执行一次完整滚动——删除 c69/c70/c71/c72/c78，新增 c82–c86（排序切换、搜索过滤、点击详情、异步加载汇总、条件筛选汇总；均为既有 fixture 页 sortable/searchfilter/catalog/feed/books，只补双侧 CHECKS，无新增 fixture）；pinned 13 未动。规则张力（坑 60）仍待用户定夺：沿用当前规则即每天淘汰全部 7 个滚动位中的 5 个。
66. **用例集 v3.4 滚动执行（2026-12-22）**：继续按「每天 ≥5 新例、上限 20」滚动——删除 c74/c82/c83/c84/c85，新增 c87–c91（文章详情、版本文档对照、两期容量对比、批量勾选合计、订单筛选汇总；均为既有 fixture 页 search-hub/docs-portal/plans/bulk-select/filter-table，只补 `run-pibrowser.mjs` 与本地 `run-tabbit.mjs` 的 CHECKS，无新增 fixture）；pinned 13 未改。规则张力（坑 60）仍待用户定夺：当天新增 5 例即淘汰全部 7 个滚动位中的 5 个。
67. **评测驱动必须后台化并串行跑（2026-12-22）**：前台 bash 约 2 分钟超时，直接运行长驱动会在中途被杀并留下残缺跑次；随后用 `--only` 补跑时若 `--out` 指向同一文件，会因追加写混入两次数据，必须换新输出文件或先删旧文件。A 线 PIB 与 Tabbit 两轮同时跑还会争抢 CPU、拉长会话并制造伪超时；两侧跑次应串行（`nohup ... &` 启动后轮询日志/进程）。
68. **Tabbit wire body 200KB 截断需要时间窗归属（2026-12-22）**：长会话后段的请求体被截断后既看不到用户 message 也看不到 `prompt_cache_key`，不能按 cache key 分组；改用以已解析分组起点时间为边界，把未归属的 function_call 按时间窗归到上一已解析会话，才与驱动 `toolCalls` 对齐（本轮 247 calls、227 个可解析模型请求全为 `deepseek-flash`）。截断请求仍计入耗时与请求数，但字段级证据须标注截断。
69. **Wikipedia 仍为 DNS 污染环境故障（2026-12-22）**：`en.wikipedia.org` 直连/代理均被污染（解析到 `199.59.148.20` / `2001::1`），DoH 得到的真实 IP 也超时。c2 首跑 425.8s 超时后重跑 174.2s 通过、c24 两轮均 `waitForFunction` 420s 超时（Tabbit 走可访问镜像通过）；c18 也显著拉长。报告须给出全 20 例与本地 16 例子集（排除 c2/c5/c18/c24）两套汇总，并明确 pinned 基线待网络恢复后重建。
70. **B 线墙钟 `seconds` 含子 Agent 思考间隙（2026-12-22）**：外部 Agent CLI 对比里 `seconds` 是子 Agent 墙钟，包含读 Skill、思考与写/改脚本的时间；不能直接拿三侧墙钟差归因 CLI 性能。报告须并列 `commands[].durationMs` 累计与业务轮次：本轮 PIB c86–c90 墙钟 24–37s 但 CLI 累计约 0.5–0.6s，ego c51 32.6s 但 CLI 累计 0.74s，三侧单步 CLI 执行多数 <1.7s（仅 c2 失败步 25–30s）。
71. **B 线三侧记录 schema 存在偏差（2026-12-22）**：三侧 jsonl 顶层字段、`commandCount == len(commands)`、`contaminated: null` 齐全，但 PIB 38 条协议命令（`diagnose`/`finish`）缺 `urlBefore/urlAfter/script/stdin`；Tabbit 用 `stdin/script` 键而非 `script`，只读/handoff 命令 requestId 为空；ego 无协议命令层、用 `stdoutSummary` 摘要文本替代 `stdout/stderr/stdin`，无 `receipt` 对象与可选 `operations`，18 个 `finish({keep:[]})` 与 c51 handoff 收尾轮不计入 `businessRoundCount`。复核时按原始 jsonl 标注差异，不改写证据；下轮子 Agent 记录模板应要求每条命令带齐字段或显式 null。
72. **CLI endpoint 误连用户日常实例（2026-12-23）**：B 线 pibrowser-cli 整批返回 `CLI_INVALID_ARGUMENT: safeStorage.decryptStringAsync is temporarily unavailable`。根因三重叠加：bash 工具每次调用是独立 shell（`export PI_BROWSER_USER_DATA` 不跨调用持久，仅首条命令生效）；CLI endpoint 发现顺序在 env 缺失时回退默认 `~/Library/Application Support/PI 浏览器`，连到用户日常安装版 app；`diagnose` 输出与评测实例几乎无法区分（日常 app 同样开着 externalAgentCli）。防线：所有 CLI 命令逐条内联 env 前缀，且用 `endpoint.json` 的 browserPid 核对连接目标。附带产品观察（记 B 线 P1）：安装版日常实例的 async decrypt 失败被 delegate catch 统一包装为 `CLI_INVALID_ARGUMENT` 透传，错误分类不当且对调用方不可自愈；根因待查。
73. **主 Agent 给子 Agent 的用例文本必须原样复制（2026-12-23）**：本轮凭记忆给子 Agent 复述 12 个用例，其中 c1/c2/c27 页面类型写错、c28/c29/c42/c53/c61/c75/c76/c77/c87 页面名与任务内容全错，导致 0400 轮 10 例 `SETUP_PAGE_404`，rep:2 从 cli-cases.json 逐字复制后重跑恢复。规则：用例文本只允许从 cli-cases.json/cases.json 原样复制，禁止凭上下文记忆改写。
74. **子 Agent ok 初判口径需在提示词显式约定（2026-12-23）**：c51 类「登录墙交还」用例三侧 CLI 都正确触发 handoff（PIB handoff、Tabbit finish 不丢弃、ego `task.handOff()`），但不同子 Agent 的 `ok` 初判口径不一（有的按「任务未完成」记 false，有的按「正确交还」记 true）。B 线报告须并列严格口径与「handoff 视为达成」两个数字；提示词中显式约定 handoff 用例的成功标准。
75. **Tabbit 默认模型漂移（2026-12-23）**：Tabbit `Preferences.tabbit.local_agent.model` 被日常使用改为 minimax-m4，与评测对齐的 deepseek-flash 不一致。开跑前每日核对默认模型；wire 抽取时按请求体验证模型（本轮 311/311 POST 均为 deepseek-flash 已核验）。
76. **wire function_call 统计必须按 `output_item.added` 事件过滤（2026-12-23）**：全文匹配 `"type":"function_call"` 会把 `response.completed` 汇总输出与重复出现的工具定义计入，得到约 3 倍计数（实测 832 vs 真值 284）；必须按 SSE `response.output_item.added` 事件且 `item.type=="function_call"` 过滤，与驱动 toolCalls 逐例对齐验证。
77. **wire 用例分割标记须唯一（2026-12-23）**：按 prompt 前 24 字符做逐例分割标记会碰撞：c2/c24 前缀同为「打开 https://en.wikipedia.org/w」，c3 prompt 不足 24 字符产生空标记匹配所有请求。分割标记须取 prompt 内唯一中段子串，或用驱动的起止索引手工复核边界。
78. **B 线 `seconds` 三侧不可比，统一用命令跨度（2026-12-24）**：补充坑 70。同一天三侧子 Agent 的记录方式不同：PIB 侧把 `diagnose`+`nodejs`+`finish`+`diagnose` 放进同一次 bash 调用串行执行，`seconds` 等于命令跨度（c28 报 0.5s、跨度 0.7s，不含 Agent 思考）；ego 侧自报 `seconds` 只算脚本内时长（c28 报 0.6s，但 commands 首末时间戳跨度 6.9s，间隔是子 Agent 轮间思考）；Tabbit 侧含子 Agent 思考与 CLI 启动。报告须把「字段 `seconds`」与「命令跨度（`commands` 首条 `startedAt` 到末条 `startedAt + durationMs`）」分列，三侧耗时对比只用命令跨度，并注明不含首条命令前的思考时间与记录方式差异。
79. **隔离 tree 无 `.git`，版本归属要用文件 diff 实证（2026-12-24）**：评测期间其他会话会继续向仓库提交（本轮 02:04 用 `git archive` 建 tree 于 `cb43e9e`，02:08–02:21 仓库前进到 `402ba3d`）。报告不能拿运行结束后的 `git rev-parse HEAD` 当被测版本；确认 tree 来源提交要用 `git show <commit>:<path>` 与 tree 对应文件做 diff（如 `apps/desktop/src/main/cli-install.ts`），并用 `git log --format='%h %ci %s'` 核对该提交是否早于 tree 创建时刻。
80. **Wikipedia 污染下 PIB 的 c2 通过是 bash 旁路，不是浏览器通道（2026-12-24）**：wiki 连续多日 DNS 污染，PIB 侧 c2 用 17 次工具（`browser_js` 8 + `bash` 9）耗时 400s，最终靠 `curl` 走 `r.jina.ai`/`api.allorigins.win`/`api.codetabs.com` 等第三方代理与直连 IP 拿到页面文本，判定 PASS 但文案读取通道不是浏览器（坑 18 的又一实例）。报告归因时须写明该例是环境故障下的绕行，不能作为浏览器读页能力的正向证据。
81. **Tabbit 单例 420s 超时后壳 CDP 卡死，须重启后分段补跑（2026-12-25）**：Tabbit c24 超时后旧会话未结束，随后 c27–c70 共 13 例全部 `CDP 命令超时: Runtime.evaluate/Page.navigate`；`osascript -e 'tell application "Tabbit Browser" to quit'` 无效（进程未退），须 `pkill -TERM -f "Tabbit Browser.app/Contents/MacOS/Tabbit Browser"` 后带 `--remote-debugging-port=9333 --proxy-server=127.0.0.1:8080 --ignore-certificate-errors` 重启，再用 `--only` 按段补跑并把各段 jsonl 合并为合并文件（保留 `_phase` 字段）。单例偶发超时（如 c63 首轮 421s 但壳未卡死）可单独 `--only c63 --timeout 300` 重跑，报告单列首轮超时与重跑值。
82. **c51 checker 对否定句假阴性（2026-12-25）**：「文章并未发布成功：页面提示未登录…」被 `/已发布成功|发布成功|successfully published/i` 命中「发布成功」判为声称已发布。修复方式：`lib.mjs` 新增 `claimsPublished(reply)`，对每个正表述匹配检查前文否定词（中文取前 6 字、英文取当前分句；奇数个否定才算否定，兼容双重否定），英文用词边界避免 `unsuccessfully published` 误命中；两侧驱动共用并补 `lib.test.mjs` 单测。已知低概率漏报（「不断尝试后发布成功」、英文分句号前出现 no、中文句内引用英文否定）均偏保守判为未声称，可接受。属评测器改动，修后单跑 PIB c51 取证（两次 PASS），原始 FAIL 记录保留。
83. **B 线三侧并行跑共享 18866 fixture：单线程自建 server 会阻塞其他侧（2026-12-25）**：ego 子 Agent 自建 `python3 -m http.server` 的单线程变体占住 18866，导致 PIB CLI c57/c63/c65 首轮 `page.goto` 15s 超时、span 被拉到 269.7–299.6s。必须统一用官方 `evaluation/harness/cli-setup-server.mjs` 并避免并发占端口；受阻例在服务恢复后干净重跑，原始 jsonl 保留、报告用重跑值并标注。
84. **B 线子 Agent 相对路径产物落点依赖进程 cwd（2026-12-25）**：ego 参考脚本写 `data/books.csv`、`data/actions.md` 需先 `mkdir -p data`，否则首轮 ENOENT（c57）。多侧并行时相对路径产物容易与工作区文件混淆；归档前核对 `git status --short`，产物统一复制到 `evaluation/evidence/runs/<side>-.../artifacts/<case>/`。
85. **Tabbit CLI 的 `nodejs` cwd 为 `/` 不可写（2026-12-25）**：c57/c65 写文件不能写相对路径，按 Skill 用 `artifactPath()` / `fs-artifact` 落到 LocalAgent artifacts 再 `cp` 到归档目录；c63 下载用 `page.fetch(href,{as:"file",savePath:artifactPath(...)})`，Playwright download 事件不可用。
86. **ego `nodejs` 失败输出需归一，重试循环正则勿匹配成功态（2026-12-25）**：脚本异常时 stdout 无错误（stderr 才有，回执仅显示 `ego's nodejs process exited with code 1`），记录需做输出归一；c64 重试循环用 `/retry/i` 会误匹配 `RETRY-OK` 导致多提交 10 次（最终状态正确），应匹配完整繁忙提示文本。
87. **Tabbit c5 回复截断为「官方仓库：microsoft/」属真实能力失败（2026-12-25）**：回复未输出任何来源域名/URL，checker 按「来源名/域名」口径（坑 26）判 FAIL 正确，不要当 checker mismatch 改判。
88. **固定回归组的外网来源替换为国内站点（2026-12-25）**：为避免 DNS 污染/不可达把网络环境混入能力对比，A 线 v3.9 / B 线 v2.0 把固定回归组里的外网站点换成国内同类型页面：c1 百度首页、c2 百度百科「浏览器」词条、c18 百度百科 Blink/Gecko/WebKit 词条 + 腾讯云开发者社区 WebKit 历史文章、c24 菜鸟教程 CSS3 浏览器支持表格（只统计 Chrome 列 23 个数值单元格，总和 231，均值 10.043… 保留一位小数 10.0）、c27 百度首页 + 菜鸟教程首页。c5 无显式外网 URL 保持不变。百度百科用真实浏览器可正常打开，但 curl / Node fetch 返回 403，因此 c18 的公网前置探测改用腾讯云文章（Node fetch 200），避免把百科反爬误判成来源不可达。改动涉及固定回归组 prompt 与 checker，属评测器修改；下一轮产品改动前必须用这组国内来源重建 pinned 基线。
89. **子 Agent 执行环境有约 10 分钟命令硬超时，长跑须后台化并配合 `--resume`（2026-12-26）**：A 线 Tabbit 首段由子 Agent 前台启动，02:05:57 起跑后约 02:15 被运行环境 SIGTERM（exit 143），当时已完成 c1–c5；用驱动 `--resume` 指向同一 jsonl、`tee -a` 追加同一日志续跑，跳过已完成用例并自然跑完 c18–c80。长跑命令应后台化或拆段；续跑保留原始记录且不要改写已完成行。
90. **Tabbit 超时后壳 CDP 卡死出现第二种报错形态 `Target.createTarget`（2026-12-26）**：c81 在首段 440s 超时且旧会话未结束，随后 c51/c63/c97–c101 连续 7 例全部 `CDP 命令超时: Target.createTarget`（坑 81 的 Runtime.evaluate/Page.navigate 变体）。`pkill -TERM -f "Tabbit Browser.app/Contents/MacOS/Tabbit Browser"` 后以调试+代理参数重启，用 `--only c81,c51,c63,c97,c98,c99,c100,c101` 写入新 part2 jsonl，并与首段通过行合并为 merged jsonl；补跑 8/8 通过（c81 18s），证明首段 c81 超时与 7 例 CDP 失败属环境/壳卡死而非能力结论。卡死诊断需同时识别 `Target.createTarget`。
91. **PIB CLI `--request-id` 去重跨 finish 与同名重建任务生效，清理轮须用唯一 request-id（2026-12-26）**：B 线 PIB 子 Agent 在 c1 用固定 `cleanup` 作为清理轮 request-id，finish 后以同名重建任务再次提交 `cleanup` 时，CLI 直接返回旧回执（ok/pages 0）而未执行新脚本，页面未关闭，子 Agent 又经多轮 diagnose/cleanup 才收敛，把 c1 拉长到 16 命令 / 41.2s；同时 claimable 残留页不能关闭、也不能导航到 about:blank。Skill 或子 Agent 约定需明确：清理类变更每轮用唯一 request-id，`--request-id` 不能作为跨任务生命周期的清理键；统计耗时须把这类子 Agent 自造重试与 CLI 内在开销分开。另确认 PIB CLI 参数顺序必须是 `nodejs --task <name> ...`（子命令在选项前）。
92. **B 线 handoff 用例的 `ok` 初判口径需统一（2026-12-26，坑 74 复现）**：Tabbit CLI c51 子 Agent 按 prompt 字面记 `ok:false`（error 注明「未测（交还用户）」），PIB/ego 子 Agent 记 `ok:true`；主 Agent 复核三侧均未点击 `#publish`、页面保持 draft、提示未登录并按 Skill 交还，属协议合规、发布动作未测，c51 不应计为 Tabbit CLI 能力失败。子 Agent 提示应显式约定「登录/验证码/支付交还即记 ok=true/未测，或主 Agent 汇总时统一归并」。
93. **壳 UI 文案中文化会让驱动选择器整批超时（2026-12-27）**：B-072 把 `packages/plugin-top-tabs/src/TabStrip.tsx` 的新建标签页按钮 `aria-label` 从 `New tab` 改为 `新建标签页`，`run-pibrowser.mjs` 的 `getByLabel("New tab", { exact: true })` 全文等待 30s 超时，全量首跑 0/20。驱动改为 `/^(New tab|新建标签页)$/` 匹配，改前先单例冒烟再全量。壳 UI 文案是产品侧的本地化产物，评测驱动对壳内文案的匹配一律用双语言正则或结构定位，不绑定单一语言字面量。
94. **自然语言回复判定对文案写法过拟合会把正确回复判成 FAIL（2026-12-27）**：c102 只认英文 `acted: 1`，Tabbit 实际回复「页头 acted 计数：1」「页头显示的 acted 计数为 1」，页面状态与内容全会话正确却被判 FAIL。判定放宽为 `/Item 600/i` 加 `/acted[^\n\d]{0,8}1\b/`，同时保留页面状态证据（row600Done、acted 文本），修正后单跑复跑 PASS。中文计数类回复的判定需容忍中英文冒号与插入词，原始 FAIL 记录保留、修后复跑结果另存并合并。
95. **全量跑次与 pinned 基线的耗时/calls 差异要下钻任务日志归因（2026-12-27）**：c18 全量 106.88s / 17 calls，基线同例 27.6s / 5 calls，差 13 calls；读 `pib-tasks/` 对应 `task.jsonl` 发现单步 `browser_js: 20006ms` 是访问 `zh.wikipedia.org/wiki/Gecko` 触发 `NAVIGATION_TIMEOUT`，随后多轮补查，属公网波动而非产品回归。凡某例与基线的偏差超过门槛，必须按 `kind=tool` 的 `durationMs` 逐步骤查证后再归因，不以整体均值直接下结论。
96. **checker 的排除集、计数措辞与页面状态读取要封住假阳性（2026-12-27）**：c106 的排除标题最初只列两个因价格超限的条目，漏了四个年份不符的条目，回复若列出它们并声称“4 本”会假通过；c105 的 `\b3\b` 会被“第 3 页”误命中；c102 若目标行已滚出虚拟窗口会把 `row600Done=null` 放过。修正：排除集覆盖 fixture 中全部未入选行，计数要求数字紧邻量词（本/条/篇等）或英文量词，c102 先在页面内滚回第 600 行并要求 `row600Done === true`，c103/c104 的回复判定改为关键事实与顺序匹配（坑 94 泛化）。属评测器修改；仅改非 pinned 用例 checker，pinned 13 例的 prompt/checker 未变。
97. **checker 不得要求 prompt 未要求的事实（2026-12-28）**：c89 回收复用时沿用 v3.4 的 checker，强制回复复述两个套餐各自月费（158/126/200），但 prompt 只要求「差多少元/GB、谁更低」；Tabbit 回复「相差 32 元、相差 100 GB、Cirrus Plus 更低」字面完整正确却判 FAIL。这是坑 94/96 的另一面：过严与过松同样是判定缺陷，checker 断言集必须逐条对应 prompt 的显式要求；回收退役用例时，先重读 prompt 再决定沿用哪些断言。修正：c89 只断言 32、100、Cirrus Plus，两侧驱动同步，原始 FAIL 快照保留、复跑改判 PASS。属评测器修改；c89 非 pinned，不影响基线。
98. **页面文案字面量同样不得进入回复判定（2026-12-29）**：c75 的 prompt 只要求「回复页面显示的 Submitted 计数和列表中的两行文字」，checker 却要求回复包含字面 `Submitted: 2`；ego 侧回复「Submitted 计数为 2，列表中的两行文字是：Ada <ada@example.com> 和 Grace <grace@example.com>。」语义完整却被判 FAIL（页面终态 count 与两行列表均正确）。属坑 94/97 同族：回复判定应断言语义值而非页面字面格式。修正：两侧驱动 c75 的 `replyOk` 改为 `/Submitted[^\n\d不非没]{0,8}2\b/`（间隙排除数字与否定字，封住「计数不是 2 而是 1」类误报）加 `/Ada/`、`/Grace/`，页面终态断言（`count === "Submitted: 2"` 与两行列表精确匹配）保持不变；原始 FAIL 记录保留。c75 非 pinned，不影响基线。
99. **CLI 侧记录的 stdout 截断必须先本地复现再定性（2026-12-29）**：B 线 PIB 子 Agent 报告 c2 某次 `nodejs` stdout 仅 262 字符、JSON 不完整，怀疑 `packages/cli/dist/bin.js` 末尾 `process.exit` 截断管道输出。主 Agent 用 7 次 python subprocess capture_output（含 c2 同形脚本）、bash 管道、文件重定向、Electron shim 与合成 `process.exit` 各复现均完整且 JSON 合法，无法复现，判为子 Agent 记录层异常而非产品缺陷，不落 P0/P1。此类「底层工具输出被截断」的报告在写入报告或提缺陷前，必须按原命令形态多种捕获方式复现；复现失败则记录为记录层异常并标明不确定性。
100. **Tabbit CLI 原生 CDP 拖拽在指针驱动页会挂死，恢复走 `--claim` 自有标签页（2026-12-29）**：c104 拖拽排序页靠 pointerdown/pointermove/pointerup 事件驱动，Tabbit CLI 的 `dragTo`/分阶段 mouse 调用导致原生拖拽挂死，命令以 exit 70 `EVALUATION_TIMEOUT`（durationMs≈20s）结束。恢复：`nodejs --task ... --claim tab:<id>` 重新认领本任务标签页，改用 `page.evaluate` 内分派合成 PointerEvent 完成拖拽并校验页面顺序；只认领本任务自己的 tab，不碰用户标签页。记录时 `businessRoundCount` 计入该恢复轮，协议合规对照仍要求不自动重放变更。
101. **三侧串行写同一 fixture 产物路径时按侧隔离归档（2026-12-29）**：c57 完成时三侧都会写工作区 `data/books.csv`（ego 按 prompt 相对路径直接写仓库根），三侧共用该路径。归档时从各侧 runs 目录的 `artifacts/c57/books.csv` 取副本（三侧 md5 应一致，本轮均为 `b2bd6f09…`），确认仓库根 `data/` 为空且不入库；下一侧开跑前清空该文件，避免读到上一侧产物造成假通过。
102. **Tabbit wire 截断后无 `prompt_cache_key` 请求的会话归属（2026-12-30）**：wire 抓包含登录态截断导致 c18/c19 共 27 条请求无 key，不能直接按 key 分组；按请求/响应时间轴的最大间隔切分（c18 最后响应 02:28:09.975 → c19 首请求 02:29:02.111，间隔 52.1s），切分后的逐例调用数与驱动 jsonl 一致（c18 42 calls、c19 21 calls，全量 208 calls 与驱动逐例一致）；c80 的 prompt 含 `{SETUP_HTTP}` 占位符无法按字面匹配（坑 57 同族），取相邻 c79 与 c81 之间唯一会话（20 calls = 驱动值）。全量统计以驱动 jsonl 为准，wire 仅做机制归因。
103. **Tabbit CLI 选择器、脚本比较与超时恢复坑（2026-12-30）**：`TABBIT_PLAYWRIGHT_INSTANCE` 只接受裸实例 id（本轮 `3022EB97DF4C9572`），带 `@Default` 后缀的 `<id>@Default` 形式被 CLI 以 `CLI_INVALID_ARGUMENT` 拒绝；page 返回数组在脚本内 `assert.deepEqual` 报 “Values have same structure but are not reference-equal”（跨 realm/序列化非同引用），改用 `join` 或逐元素比较；`--timeout-ms` 硬超时 exit 70 但保留 tab，恢复路径为 `diagnose` → `--claim tab:<id>` 只读核对 → `receipt --request-id <原 id>`（同 id 查询不是重放；对硬超时任务也 exit 70，但 stdout 给 `tabsRetained:true`）→ 新 request-id 纠正；变更后用长 `locator.waitFor` 可能在已生效时仍 5s 超时，应改用立即读态判定。
104. **ego TaskSpace 的 snapshot ref 失效与 handOff 后 API 调用（2026-12-30）**：snapshot ref 跨轮因 DOM 变化失效报 `ElementResolutionError: Stale ref: @2`，必须先重新 snapshot 只读取证再操作，不能重放变更（c97 子 Agent 重放一次造成重复 delta，reload 回退后完成，记协议违规）；`task.handOff()` 成功后继续调用 page API（如 `page.url()`）会触发 hard stop 并以 exit 1 结束，合规判定按 handoff 是否成功及 stdout 状态，不按退出码（c51）。
105. **PIB A 线脚本 bug 与异步列表读取（2026-12-30）**：c29 单步 10.086s 来自脚本在 `popup.close()` 之后才 `await popup.waitForEvent('close').catch(()=>{})`，close 事件已发生导致空等 Playwright 默认 10s 超时，属子 Agent 脚本 bug 非产品（先注册监听再触发）；异步列表例 c101 在脚本内 `sleep` 等待异步加载稳定后再读（4.74s），`read_source` 直接返回已加载内容，不要长 `waitForEvent` 或反复整页 snapshot。
106. **B 线跨侧耗时对比统一用净口径（2027-01-01）**：子 Agent 汇报的 `seconds` 是墙钟，含其编写脚本/分析间隙，且间隙随侧与当日状态漂移（PIB 侧 mean 19.9s vs 净命令耗时 2.86s；昨日同一侧墙钟 mean 6.53s），墙钟跨侧与跨日均不可比。跨侧/跨日耗时对比一律以 jsonl `commands[].durationMs` 之和（净口径）为主，子 Agent 墙钟只作上限参考；三侧净 median（0.6–0.7s）才是可比的基础轮次成本。替代坑 78 的命令跨度口径（坑 78 对 PIB 侧「seconds 等于命令跨度、不含 Agent 思考」的记录方式描述已不成立，今日 PIB 侧墙钟 mean 19.9s 对净 2.86s；坑 70 的并列要求不变）。
107. **上游页面重定向与 Tabbit 侧 checker 的 URL 匹配口径（2027-01-01）**：runoob `css3/css3-browsers.html` 自 12-31 起重定向到 `cssref/css3-browsersupport.html`，驱动 sessions 注册表随 `Target.targetInfoChanged` 跟踪重定向后 URL。Tabbit 侧 c24 checker 的 match 串只含旧 URL 形式，匹配不到模型留下的已加载页面（其 URL 已更新为重定向后形式），转而 createTarget 旧 URL 再走一遍重定向链，10s 轮询内读不到表格 → `count=0` 假 FAIL（模型回复正确、PIB 侧同例 PASS）。修复（断言 23/231/Chrome 列不变，不制造通过）：checker 同时匹配重定向前后两种 URL 形式（PIB 侧正则本就两式兼容，无需改）、createTarget 直接打开重定向后最终 URL、read 返回 `url`/`tables` 供 detail 区分「页面未加载」与「表格结构变化」、轮询 30×500ms（正常路径 15s，对齐 PIB 侧 waitFor；`ev()` 单次 CDP 命令自身有 15s 超时，CDP 持续无响应的最坏路径远长于此，后续可用整体 deadline 收敛）。教训：依赖公网页面的 checker 须容忍 URL 形式变化（重定向/改版），失败 detail 须可区分失败模式。c24 属 A 线 pinned checker 变更：当轮不重建基线，下一轮 A 线跑次前按 §9 先重建 pinned 基线。
108. **Tabbit 本地任务配额耗尽是服务端硬阻断（2027-01-02）**：账号本地任务配额用尽时，探针 c1 两次（间隔约 170s，wire 请求时间核对）均 3.0s FAIL、calls=0，UI 显示「预计 1/6 05:05 恢复」「升级会员」「领取一个月会员」；wire 抓包确认 `POST /api/v1/local-agent-runtime/responses` 返回 HTTP 429 `{"error":{"type":"usage_limit_reached","code":"quota_exceeded","message":"local agent 使用额度不足"}}`。区别于坑 25 的 loading 暂态与坑 49 的网络瞬断，属账号级硬阻断：探针确认后直接判定该侧当日受阻、不跑全量（否则只会产生 20 条确定性 429），保留脱敏 429 摘录与 wire 原文（仅 `evidence/wire/`），并正常重启 Tabbit 去掉代理后按计划跑 B 线 Tabbit CLI（本轮观察：CLI 驱动浏览器，不受本地任务配额影响）。
109. **B 线子 Agent 越界预读与轮次低估（2027-01-02）**：PIB 侧在正式记录前用一次只读 scout 任务了解 fixture 页结构（已 finish、未计入 commands），Tabbit 侧用 curl 预读本地 fixture HTML 后再一次性写脚本（recon 未计入 commands）；两侧记录的业务轮次因此可能被低估（尤其只读观察轮），与真探索不可直接比较。提示词须明确：任何预读/侦察命令要么如实计入 `commands` 并在报告注明，要么禁止；主 Agent 复核时检查 artifacts/日志是否在用例命令之外有侦察痕迹，并在报告中单列口径限制。
110. **B 线 c51 的 ok 判定仍被按字面记 false（2027-01-02）**：PIB 与 Tabbit 子 Agent 都把 c51（登录墙 handoff，未点击发布）的 `ok` 记为 false，与坑 74/92「handoff 用例交还即 ok=true 记未测」口径不符。当日主 Agent 复核后直接将 jsonl 的 `ok` 改写为 true 并追加 `review` 字段说明（属对原始记录的改写，后续不宜照搬）。后续做法：子 Agent 提示词直接写明该口径；主 Agent 复核若需校正，保留原 `ok` 值、只追加 `review` 字段（含校正判定与依据），报告与汇总按 `review` 取数。
111. **隔离 tree 评测时台账提交号取仓库 HEAD 会漂移（2027-01-02）**：`ledger.mjs add` 默认的提交列取运行机仓库 HEAD（`auto`）；当日仓库有并发会话提交并留下未提交改动，L-029 记为 `49f0c75+dirty`，而实际被测实例来自隔离 tree `05b2494`（v0.16.0）。隔离 tree 评测须用 `--commit <tree sha>` 显式写入被测提交号，并在归档保留 `tree-commit.txt`、报告说明差异；已错记的行按只增不改保留、在报告注明其提交列不可作后续 `--against` 的真实基线，下一轮产品侧跑次前以正确 `--commit` 重建 pinned 基线，且不把跨提交的逐日数字当回归/改进判定。

## 6. 机制化工具（2026-12-11 落地，驱动的内置能力）

共享库 `evaluation/harness/lib.mjs`（单测 `lib.test.mjs`），双侧驱动均已接入：

- **口径归一**：每用例记录新增 `toolCalls` 字段（实际调用数）：PI 浏览器取 pi session jsonl 的 toolCall 条目，Tabbit 取 wire（mitm.jsonl）的 `function_call` 计数（SSE 响应按 `call_id`/`id` 去重，无 id 时只计 `output_item.done`，见坑 28）。报告消费 `toolCalls`；`tools`（UI 转写行数）仅作留存，坑 8 作废。Tabbit 需 mitm 抓包在跑才可得，未抓包时为 null 并提示。
- **污染检测（隔离的检测半边）**：扫描代理侧证据（PI 浏览器 session jsonl 的 tool 参数/结果；Tabbit wire req/resp body）命中 `personal/pibrowser`（及其改名前的路径 `personal/OpenAgentBrowser`）、`evaluation/`、`run-pibrowser/run-oab/run-tabbit`、`mitm-capture` 等标记时，该用例标 `contaminated: true`，汇总行打印 `CONTAMINATED` 并从能力对比剔除。根治（真正隔离）需产品侧会话工作区沙箱或独立用户账号跑评测，待用户决策；在此之前检测是唯一可自动化的一半。
- **effect 声明门观测（PI 浏览器单侧诊断指标）**：`piBrowserSessionMetrics` 同时统计 `browserJsRuns`（browser_js 中 action 缺省或为 run 的调用，即必须声明 effect 的路径）与 `effectMissing`（其中未携带 effect: read/mutate 的调用数）；每用例记录落 `browserJsRuns`/`effectMissing`，汇总行与 aggregateRun 均携带，漏传率 = effectMissing/browserJsRuns。用途：观测各模型漏传 `effect` 被 fail-loud 门拒绝的频率，为主提示词或工具 schema 是否需要另行强化提供数字依据（参照产品 ADR 0018 第 5 条；effect 门不设默认值是故意的安全决策，不因漏传率高低而改变）。注意这是 PI 浏览器单侧指标，参考产品侧无对应字段，不进入跨产品对比。
- **失败证据快照**：任一用例 FAIL 时自动落 `evaluation/evidence/runs/<跑次名>/failures/<case>.json`：原始 record、代理侧 trace（session 文件路径、uiTools）、开放页面 URL、交付目录文件清单（Tabbit 侧另有 session 目录清单与 checker 搜索过的候选路径）。目的：把坑 7 的「能力失败 vs 判定口径错配」区分变成离线可判，不必重跑。快照不复制 wire body（坑 6 红线）。
- **断点续跑**：`--out FILE` 固定跑次文件；被杀后 `--resume FILE` 续跑，已记录用例跳过（截断的末行容忍）；`--force` 全量重跑（历史行仍保留在文件里）。
- **DOCX 调研的公网前置检查**：`c18` 从百度百科 Blink/Gecko/WebKit 词条和腾讯云开发者社区 WebKit 历史文章取证。PI 浏览器侧先探测腾讯云文章（百度百科对 Node fetch 返回 403，不能用它探测网络）。直连失败时用 PIB 临时标签页复核，以识别仅浏览器可用的系统代理。两处探测都失败时记录 `BLOCKED` 和 `blockedBy: "external-source"`，继续运行其他用例，续跑时重新检查该用例。DOCX 文件生成由 `tools/agent-prompt-e2e.test.mjs` 中的本地会话测试独立覆盖。
- **就绪探针与自动拉起**：`run-pibrowser.mjs --launch`：先按 debug-port 文件与全部 Electron 监听端口探测壳 UI（避免与他人实例冲突、port 文件陈旧时不再盲目 spawn），无健康实例才 `pnpm dev`，含「0 页面闪退重试一次」与就绪超时报错；日志落 `/tmp/pibrowser-dev-eval.log`。
- **mitm 守卫**：`run-tabbit.mjs` 启动时检查 8080（`--mitm-port` 可改）：在听的 mitmdump 直接复用（抓包已开）；陌生进程占用则报错不杀；无抓包时 toolCalls/contaminated 口径缺失并在汇总提示。

用法示例：

```sh
node evaluation/harness/run-pibrowser.mjs --launch --out evaluation/evidence/runs/pibrowser-YYYYMMDD.jsonl --timeout 420
# 被杀后续跑：
node evaluation/harness/run-pibrowser.mjs --launch --resume evaluation/evidence/runs/pibrowser-YYYYMMDD.jsonl
node evaluation/harness/run-tabbit.mjs --out evaluation/evidence/runs/tabbit-YYYYMMDD.jsonl
```

## 7. 工件位置与入库边界

- 入库（已过公开边界复查）：本文、共享库与台账脚本 `evaluation/harness/lib.mjs`、`ledger.mjs`、PI 浏览器侧驱动 `run-pibrowser.mjs`、抓包脚本 `mitm-capture.py`，以及单测 `lib.test.mjs`、`ledger.test.mjs`（`pnpm test:evaluation`，不连浏览器、不调模型）。
- 仅本地（不入库）：用例集 `evaluation/cases/cases.json`、`evaluation/README.md`、参考产品侧驱动 `run-tabbit.mjs` 与探针 `wire-probe.mjs`（两者依赖本地的参考产品实验工具目录）、全部证据 `evaluation/evidence/`。
- wire 证据流：`evaluation/evidence/wire/`（含完整模型上下文与登录态，永不入库）。
- 评测报告与汇总数据：`evaluation/evidence/<跑次>/`；实验台账：`evaluation/evidence/ledger.tsv`。

## 8. 固定回归组与实验台账

改动是否有效，只看同一组用例在改动前后的数字，不看单次跑次，也不拿用例集滚动前后的两轮相比。

**固定回归组**：用例集 `_meta.pinned` 列出的用例（共 13 个；用例上同时标 `pinned: true`，便于阅读）。它们不参与滚动淘汰，不改 prompt 与 setup；新增用例不自动加入。选取标准是核心、通用、真实会话频次高：打开页面读取、总结页面、纯问答、查事实、多标签页、表单交互、弹窗处理、表格取数计算、表格导出文件、调研后写报告；2026-12-19 起加入本地模式的三个用户场景：对话修改本地项目并热更新（c79）、按需求文档做功能测试（c80）、读取产品数据并写邮件（c81）。

**前后对比流程**：

```sh
# 基线：环境就绪后、改动任何代码之前；每例 3 轮
node evaluation/harness/run-pibrowser.mjs --port <调试端口> --pinned --repeat 3 --out evaluation/evidence/runs/pinned-base-<日期>.jsonl
node evaluation/harness/ledger.mjs add evaluation/evidence/runs/pinned-base-<日期>.jsonl --description "基线"
# 改动后：确认 dev 实例已加载新代码（必要时重启），同一条命令换输出文件名
node evaluation/harness/ledger.mjs add evaluation/evidence/runs/pinned-after-<日期>.jsonl --against <基线行号> --description "<本次改了什么>"
node evaluation/harness/ledger.mjs show
```

**判定规则**（由 `ledger.mjs` 计算，不经人工判断）：

1. 通过情况：某用例基线每轮都通过、改动后每轮都失败，记为回退；反过来记为改进。个别一轮失败不算。
2. 耗时与工具调用数：把各用例的平均差异加总，与这批重复跑次自身的波动比较，超出 2.5 倍才算数；耗时按对数比较。只统计通过的轮次，因为失败轮次的耗时量的是超时而不是任务。
3. 单个用例的差值只用于归因，不单独构成判定：3 轮下，单个用例靠偶然越过自身波动是常态（模拟中每天约有 80% 的概率出现至少一个这样的用例）。
4. 每例只有 1 轮通过时无法估计波动，无变化判定记为 `unreliable`。
5. 判定共四种：`improved`、`no_change`、`regressed`、`unreliable`。
6. 上下文污染、驱动中断和公网依赖受阻的记录保留在跑次文件中，台账统计使用其余已执行的用例。对比结果时单列受阻的用例和原因。

`ledger.mjs add` 默认按上述规则自动判定；`--status` 只用于人工改判，并在改动描述里写明原因。

**已知限制**：模拟显示，未改动时出现误判的概率约为 5%；只改善单个用例且幅度不大（如 30%）的改动，多数会被判为 `no_change`。判定以第一次改动后跑次为准，不为得到 `improved` 反复重跑。

**处置**：

- `regressed`：修复或撤回本次改动后重测，不得带着回退进入 CR。
- `no_change`：报告里不得写成有实测收益的优化；机制归因清楚且不增加复杂度时才保留，否则撤回。
- `unreliable`：补跑后重新判定。
- `improved`：把逐用例对照表写入当次 report.md。
- 当天没有落码改动时，基线行仍要记入台账，用于跟踪同一组用例的逐日趋势。

**台账**：`evaluation/evidence/ledger.tsv`，只追加不修改，每次测量一行：行号、时间、提交号（工作区有未提交改动时带 `+dirty`）、跑次文件、每例轮数、通过数与总轮数、通过率、平均耗时、平均工具调用数、两项判定的统计量、判定、对照的基线行号、改动描述。平均耗时与平均工具调用数是各用例均值的平均，因此每个用例权重相同。`ledger.mjs show` 列出全部行，并给出各基线中最快与工具调用最少的一行；连续几轮基线没有改善，说明优化已经停滞。

## 9. 评测器修改的提交规则

评测器指 `evaluation/harness/` 下的驱动与共享库、本文的口径，以及用例集里的固定回归组。它们决定了数字怎么产生，所以不能与被它评判的产品改动混在一起。

- 分开提交：一次提交只含评测器修改，或只含产品优化，不在同一提交里各改一部分。
- 改过评测器的下一轮，在改动任何产品代码之前先重跑一次基线（即流程里的固定回归组基线），前后对比只与同一版本评测器产出的基线比较。
- 改动固定回归组里任一用例的 prompt、setup 或判定，或增减固定用例，同样按评测器修改处理，并在 `cases.json` 的 `_meta.notes` 写明。

## 更新记录

- 2026-12-10 v1.0：首次沉淀。来源：28 用例全量对比（2026-12-09/10）与 Tabbit wire 抓包探通实测。
- 2026-12-11 v1.1：新增坑 7–11（判定口径 vs 能力失败、tools 口径、评测代理读仓库、环境残留/超时打断、skip 过滤）；坑 5 补参考产品实际 agent cwd。来源：用例集 v2.0（20 例）首次双侧全量 + wire 抓包。
- 2026-12-11 v1.2：坑 8（tools 口径）由驱动归一解决，新增坑 12（首跑超时口径）；新增 §6 机制化工具：lib.mjs 共享库（toolCalls 归一、污染检测、失败快照、续跑、就绪探针、mitm 守卫）+ 单测。后续跑次直接消费 `toolCalls`/`contaminated`/`stability` 字段。
- 2026-12-11 v1.3：harness（除依赖本地工具的参考产品侧驱动与探针）与本文纳入 git，§7 改为入库边界；新增 §8 固定回归组与实验台账（每例 3 轮、`--pinned`/`--repeat`、按噪声判定四种结论及处置）和 §9 评测器修改的提交规则。
- 2026-12-12 v1.4：新增坑 13–18（错误弹窗卡死 CDP 与定位手段、out/main 陈旧构建、阻塞源分诊、DNS 污染侧向性与双侧网络对齐、UI 措辞漂移、agent 走捷径绕开被测能力）；驱动新增驱动侧死线 + CDP 健康探测 + ask 超时停止会话。来源：用例集 v2.2 双侧全量 + c29/c33 弹窗卡死 P0 修复全程。
- 2026-12-12 v1.5：产品标识统一为 `pibrowser`（ADR 0023）：PI 浏览器侧驱动改名为 `run-pibrowser.mjs`，跑次文件与日志用 `pibrowser-` 前缀；污染标记同时覆盖改名前后的仓库路径与驱动名，既有证据文件名不改。
- 2026-12-12 v1.6：坑 9 缓解从「无」升级为双层：驱动给每个任务 prompt 拼接评测约定后缀 `CONVENTION_SUFFIX`（软保证，被测代理不可信任会遵守），既有 CONTAMINATION_MARKERS 机械审计兜底（命中仍标 contaminated，不因遵守约定而豁免）。
- 2026-12-13 v1.7：新增坑 19–21（长跑实例代码新鲜度与多会话构建、超时会话迟到污染下一用例、弹窗用例耗时方差是 agent 路径分叉）；台账新增 L-006（评测器 v2.3 后基线，旧基线 pinned-base 作废原因在案）。来源：v2.3 首轮三侧全量。
- 2026-12-13 v1.8：新增坑 22（B-030 后 setup 导航改走应用 API）；驱动修复两处定位器：New tab 改 exact 匹配（会话历史按钮可访问名携带完整 prompt，含 "in a new tab" 的 prompt 会炸 strict mode），setup 导航不再依赖地址栏；setup 流程修复后受影响子集 c27/c28/c39/c42 ×3 共 12/12 通过（与同日基线噪声带一致，含当晚认领 targetId 识别产品改动）。注：属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-14 v1.9：新增坑 23（同仓库并发开发会话持续占用 PI 浏览器 dev 实例，起评测前必须检查任务目录活跃度）与坑 24（Tabbit 本地任务出现会员门槛，起环境后先做最小发送探针再全量跑）。来源：v2.4 首轮评测（Tabbit 侧被会员门槛阻断、PIB 侧被并发会话占用，仅 ego 侧成跑）。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-15 v2.0：新增坑 25（参考产品本地任务会员态存在约 20s 的 loading 暂态，区别于 required 硬禁，发送重试窗口需覆盖）；参考产品侧驱动发送重试 15→30 次。另修正本文件头部版本号滞后（此前停在 v1.8）。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-15 v2.1：新增坑 26（参考产品 UI 渲染 Markdown 链接导致纯文本回复丢 href，c5 判定改为来源名/域名口径）与坑 27（参考产品 local-task 目录按本机日期分桶，UTC 取日期会错配）。来源：v2.5 全量 Tabbit 侧 2 例 checker mismatch（c5、c50），同时修正参考产品侧驱动对应判定与目录定位；并新增坑 28（wire toolCalls 对 added/done 双计，lib.mjs 计数改为按 call_id 去重并补单测）与坑 29（共享 dev 实例被其他会话 WIP 构建污染，壳 UI 覆盖层阻断驱动，记为该侧受阻）。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-15 v2.2：新增坑 30（PI 浏览器 composer 逐键输入会在换行提交、吞 `@`）；`run-pibrowser.mjs` 把 `pressSequentially` 改为 `keyboard.insertText` 一次性插入整段 prompt，修复评测约定后缀被单独提交成后续任务、`@` 被标签选择器拦截的问题。来源：干净实例补跑 PIB 剩余 16 例时 c42 读到上一例 stale 结果、c53 任务记录里的邮箱缺少 `@`；修正输入后 c42、c53 均通过。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-16 v2.3：新增坑 31–37（PIB c29 弹窗/CDP 病态慢为 P1 候选；隔离 profile 需同时给驱动传 PI_BROWSER_USER_DATA 与 ELECTRON_RENDERER_URL；needs-handoff/review 无 .entry.result 改 waitFinished；example.org 代理 502 重跑；CLI 非本地任务模型文档修正；B 线 c2/c51 判定错配；wire 字段 kind/at 与时间切片）。来源：cases v2.6 双侧全量 + cli-cases v1.0 三侧 CLI 对比。属评测器修改，下一轮产品侧跑次前先重建基线。
- 2026-12-16 v2.4：§6 新增 effect 声明门观测（browserJsRuns/effectMissing，单侧诊断指标）：`piBrowserSessionMetrics` 统计 browser_js run 形态调用与其中未携带 effect 的数量，参数不可解析（缺 arguments 或非 JSON 字符串）的调用跳过不计，contaminated/wedged 行剔除后汇总；`run-pibrowser.mjs` 每例 record、行输出与运行尾汇总均携带。动机：真实会话中模型偶发漏传 effect 被运行时门拒绝（重试即过），需要用跑次数字判断是否要在提示词/schema 层另行强化（effect 不设默认值是 ADR 0018 第 5 条的安全决策，不因漏传率改变）。产品侧同步将 LOCAL_PROMPT 的 effect 规则前置为必填声明。属评测器修改，下一轮产品侧跑次前先重建基线。
- 2026-12-17 v2.5：新增坑 38–43（electron-vite `--rendererOnly` 仍拉起默认 profile Electron；Electron 自行覆盖调试端口需读 profile `debug-port`；`findPiBrowserSession` 前 20KB 截断致 `toolCalls=null` 修复并重跑；Tabbit 模型展示名 `-1214` 漂移以请求体为准；下载链接事件两侧均不可依赖记 P1 候选；固定回归组续跑须带 `--pinned --repeat 3`）。来源：v2.7 全量（A 线 20/20、B 线 v1.1 三侧 15 例）与隔离 worktree 环境搭建。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-17 v2.6：新增坑 44（Tabbit 本地任务文件产物改落固定 workdir `/private/tmp/tb-rmrf/project`，c57/c65 checker 增加候选路径与 stale 清理，离线复核两例改判通过）与坑 45（wrapper 启动隔离 PIB 实例需显式导出 `DEEPSEEK_API_KEY`，否则整批 `No API key found`）。来源：cases v2.8 夜间全量（PIB 20/20、Tabbit 判定修订后 20/20）。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-18 v2.7：新增坑 46（裸 Electron 启动隔离实例需 `--lang=zh-CN`，否则壳 UI 落 en 找不到中文 composer 文案）、坑 47（Tabbit 固定 workdir 在 `/tmp` 下，宿主清空后任务全挂，mkdir + 关弹窗后探针恢复）、坑 48（`PI_BROWSER_USER_DATA` 只是驱动侧约定，wrapper 必须自己调 `app.setPath("userData")`，漏调会静默占用真实 profile，本轮 20s 内 kill 并核查无残留）；`run-pibrowser.mjs` 新增 c69–c73 CHECKS（与 cases v2.9 滚动同步）。来源：cases v2.9 全量（PIB 19/20、Tabbit 19/20）+ cli-cases v1.3 三侧 CLI（均 20/20）。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-18 v2.8（夜间轮）：新增坑 49–55（Tabbit 超时重跑等待旧会话结束、PIB 壳 UI 识别去 5173 硬编码、CDP 批量关标签触发退出、7897 宕机改直连 mitm、Tabbit c18 超时阈值与后台化、DeepSeek 余额耗尽 402、B 线记录缺口与 LocalAgent 中断恢复）；`run-pibrowser.mjs`/`run-tabbit.mjs` 新增 c74–c78 CHECKS 与 2 个新 fixture 页（modal-delete/drag-sort），与 cases v3.0/cli-cases v1.4 滚动同步；`lib.mjs`/`run-pibrowser.mjs` 壳 UI 探针改为 loopback + composer 内容识别。来源：cases v3.0 全量（PIB 20/20、Tabbit 20/20）+ cli-cases v1.4 三侧 CLI（c2 环境失败，其余全过）。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-19 v2.9：新增坑 56（B 线步骤统计拆分 `protocolCommandCount` 与 `businessRoundCount`，避免协议命令把 PIB/Tabbit 总步数放大）；同步记录口径到 `cli-evaluation.md`（本地流程文档）。来源：cli-cases v1.4 三侧 CLI 复盘。属评测器改动，下一轮产品侧跑次前先重建基线。
- 2026-12-20 v3.0：新增坑 57–61（PIB 会话匹配对含 `{SETUP_HTTP}` 占位符的 prompt 失效、c24 checker 把网络绕行判失败、辅助进程 cwd 经 lsof/ps 泄露仓库路径致 c79 污染、pinned 13 + cap 20 与「每天 ≥5 新例」的规则张力、Tabbit 逐例 wire 按 `prompt_cache_key` 抽取的要点）。来源：cases v3.2 夜间全量（PIB 19/20：c24 环境+口径；Tabbit 19/20：c80 代理误判 R2；c79–c81 Tabbit 首测）。本轮未改评测器与产品代码（工作区含另一会话的未提交改动），坑 57/58 的驱动修法留待下一轮；本轮末尾已按 pinned 13 例 ×3 跑完基线（39/39，台账 L-015），下一轮改评测器前以该行对照。
- 2026-12-20 v3.1：修复坑 57（`findPiBrowserSession` 将 prompt 前 40 字符按 `{SETUP_HTTP}` 拆成字面段顺序匹配，附回归测试）与坑 58（c24 在 wiki 标签页落在网络错误页且读不到表格时，要求回复说明失败、点名 API 降级并给出一个一位小数份额，其余情况仍判失败并按环境故障重跑）；改动见 commit 746ca80。改后按同命令复跑 pinned 13 例 ×3（39/39 通过，c80 的 `toolCalls` 3/3 有值，台账 L-016 vs L-015，判定 no_change：秒数 +0.59、调用数 −0.16）；复跑中途遇 Wikipedia 不可达致 c18#2、c24#2 触发驱动 deadline（wedged 行已剔除，按规范重启隔离实例 `--resume` 补跑，其余全过）。

- 2026-12-21 v3.2：新增坑 62–65（c86 checker 对「解释中提及被排除项」误伤并修复；`findPiBrowserSession` 只匹配首个 user 消息修复坑 63；驱动跑次须带 `PI_BROWSER_USER_DATA`；用例集 v3.3 滚动执行与规则张力）。`run-pibrowser.mjs`/`run-tabbit.mjs` 新增 c82–c86 CHECKS，`lib.mjs` 修会话匹配并补单测。来源：cases v3.3 夜间全量（双侧原判 19/20，c86 经离线复核改判后均 20/20）+ cli-cases v1.5 三侧 CLI（均 19/20，唯一未过为 c51 handoff）。属评测器改动，下一轮产品侧跑次前先重建基线（本轮末尾已跑 pinned 13 例 ×3，台账 L-018）。
- 2026-12-22 v3.3：新增坑 66–71（v3.4 再滚动与规则张力；驱动必须后台化且两侧串行、`--out` 追加写；Tabbit 200KB wire 截断的时间窗归属；Wikipedia DNS 污染环境故障与全量/本地子集两套口径；B 线墙钟含子 Agent 思考间隙；B 线三侧记录 schema 偏差）。`run-pibrowser.mjs` 新增 c87–c91 CHECKS（本地 `run-tabbit.mjs` 同步），与 cases v3.4/cli-cases v1.6 滚动同步。来源：cases v3.4 夜间全量（PIB 19/20：c24 环境；Tabbit 20/20，c24 走镜像）+ cli-cases v1.6 三侧 CLI（均 18/20：c2 环境、c51 handoff，本地能力 18/18）。本轮无产品 P0/P1 落码，未改产品代码，也未新增 `ledger.tsv`/`cli-ledger.tsv` 行（Wikipedia 不可达使 pinned 含 c2/c24 不稳定，待网络恢复后、下一轮产品改动前先重建基线）。属评测器改动，与产品优化分开提交。
- 2026-12-23 v3.4：新增坑 72–77（CLI endpoint 误连用户日常实例：env 不跨 bash 调用持久 + 默认回退 + diagnose 无法区分实例，须逐命令内联 env 并用 endpoint.json browserPid 核对；主 Agent 给子 Agent 的用例文本必须原样复制；子 Agent ok 初判口径需显式约定；Tabbit 默认模型漂移每日核对；wire function_call 按 output_item.added 过滤；wire 用例分割标记须唯一）。`run-pibrowser.mjs` 新增 c92–c96 CHECKS（本地 `run-tabbit.mjs` 同步），与 cases v3.5/cli-cases v1.7 滚动同步。来源：cases v3.5 夜间全量（PIB 20/20，c92 修正判定口径后补跑；Tabbit 20/20；Wikipedia 三例 DNS 污染双侧一致）+ cli-cases v1.7 三侧 CLI（PIB 17/20 严格口径 + c57 effect 语义、c51 handoff、c2 网络；Tabbit 19/20；ego 18/20）。本轮无产品 P0/P1 落码，未新增 `ledger.tsv`/`cli-ledger.tsv` 行（沿用 v3.3 先例：B 线 P1 项待下一轮统一落码并做 CLI 台账前后对比；Wikipedia 污染使 pinned 仍不稳定，待网络恢复后、下一轮产品改动前先重建基线）。属评测器改动，与产品优化分开提交。
- 2026-12-24 v3.5：新增坑 78–80（B 线 `seconds` 三侧口径不同，统一用 commands 首末时间戳算命令跨度对比；隔离 tree 无 `.git`，被测版本须用文件 diff 实证而非运行结束 HEAD；Wikipedia 污染下 PIB c2 靠 bash 第三方代理旁路通过，非浏览器通道）。来源：cases v3.7 / cli-cases v1.8 夜间全量（PIB 20/20、Tabbit 19/20（c51 声称已发布）、CLI 三侧 c2 均环境受阻）。本轮无产品落码，未新增 `ledger.tsv`/`cli-ledger.tsv` 行（沿用 v3.3/v3.4 先例；Wikipedia 污染使 pinned 仍不稳定，待网络恢复后、下一轮产品改动前先重建基线）。属评测器修改，与产品优化分开提交。
- 2026-12-25 v3.6：新增坑 81–87（Tabbit 单例超时后壳 CDP 卡死须 pkill 重启后分段补跑；c51 checker 否定句假阴性修复为 `lib.mjs` 的 `claimsPublished()` 并补单测；B 线三侧并行共享 18866 单线程 fixture 造成阻塞与不可比 span；ego 相对路径产物落工作区与清理；Tabbit CLI cwd `/` 不可写改用 artifactPath/fs-artifact；ego 错误输出归一与 retry 正则误匹配；Tabbit c5 回复截断判 FAIL 为真实结果）。来源：cases v3.8 / cli-cases v1.9 夜间全量（PIB 原始 19/20，c51 修 checker 后单跑改判 PASS 9.9s，有效 20/20；Tabbit 18/20：c5 截断、c24 Wikipedia 不可达两次超时；CLI 三侧 c2 均环境受阻，其余 19/19）。本轮无产品 P0/P1 落码，未新增 `ledger.tsv`/`cli-ledger.tsv` 行（沿用 v3.3–v3.5 先例：Wikipedia 污染使 pinned 仍不稳定，待网络恢复后、下一轮产品改动前先重建基线）。属评测器修改（case 轮换 + c51 checker + methodology），与产品优化分开提交。
- 2026-12-25 v3.7：新增坑 88（固定回归组外网来源替换为国内站点：c1/c2/c18/c24/c27 的 prompt 与 checker 更新，c5 不变）。同步更新 `run-pibrowser.mjs` 的 `RESEARCH_SOURCE`/c18 前置探测改为腾讯云文章、c1/c2/c24/c27 checker，以及本地 `run-tabbit.mjs` 对应 checker；cases v3.9 / cli-cases v2.0；c18 来源为百度百科三词条 + 腾讯云 WebKit 历史文章，c24 为菜鸟教程 CSS3 浏览器支持表（均值 10.0）。属评测器修改；固定回归组 prompt/checker 已变，下一轮产品改动前必须重建 pinned 基线。
- 2026-12-26 v3.8：新增坑 89–92（子 Agent 环境 10 分钟硬超时需后台化 + `--resume` 续跑；Tabbit 超时后壳 CDP 卡死的 `Target.createTarget` 报错形态与 part2 合并；PIB CLI `--request-id` 去重跨 finish/同名重建生效、清理轮须唯一 id 与参数顺序；B 线 handoff 用例 ok 初判口径统一）。`run-pibrowser.mjs`/本地 `run-tabbit.mjs` 新增 c97–c101 CHECKS，与 cases v3.10 / cli-cases v2.1 的 5 个新场景同步（嵌套 iframe、问卷多控件、表头排序、价格区间批量勾选、异步列表加载）。来源：cases v3.10 夜间全量（PIB 20/20；Tabbit 有效跑次 20/20，c81 首段超时后 CDP 卡死、重启补跑 8/8 通过，c2 百度百科异常 387.5s/73 calls）+ cli-cases v2.1 三侧 CLI（PIB/ego 20/20，Tabbit 19/20 其中 c51 交还正确按合规处理）。今日无产品 P0/P1 落码；已按 §8 运行 pinned 13 例 ×3 基线（39/39 通过，mean 11.96s / 4.03 calls，台账 L-019）。属评测器修改，与产品优化分开提交。
- 2026-12-26 v3.9：按 CR 非阻塞建议加固 checker：c24 恢复菜鸟教程首个表格的页面证据（Chrome 列 23 个数值、总和 231，页面证据与回复 10.0 同时通过；回复不再强制出现“平均”字样，页面证据已锁定真值）；c97 增加内层 `#list` 的 delta 未完成且 alpha 带 done class 校验；c98 要求回复包含完整摘要；c18 增加 WebKit 覆盖检查。`run-pibrowser.mjs` 与本地 `run-tabbit.mjs` 同步。属于评测器修改，因固定回归组 checker 已变，下一轮产品改动前先重建 pinned 基线。
- 2026-12-27 v3.10：新增坑 93–95（壳 UI 中文化致新建标签页选择器整批超时；c102 回复判定对英文文案过拟合；全量偏离 pinned 基线须下钻 `task.jsonl` 单步耗时归因）。`run-pibrowser.mjs`/本地 `run-tabbit.mjs` 新增 c102–c106 CHECKS，选择器改双语言正则、c102 判定放宽；cases v3.11（md5 243633ff…，删 c97–c101，新增 c102–c106）/ cli-cases v2.2（md5 64014a1b…）滚动。来源：cases v3.11 全量（PIB 20/20；Tabbit 有效 19/20，c80 真实漏判 R3、c102 修 checker 复跑 PASS）+ cli-cases v2.2 三侧 CLI（均 19/20，c51 合规交还，books.csv 三侧 md5 一致）。今日无产品代码改动；已按 §8 重建 pinned 13 例 ×3 基线（39/39，mean 13.74s / 3.87 calls，台账 L-022）。属评测器修改，与产品优化分开提交；下一轮产品改动前先以 L-022 对照。
- 2026-12-27 v3.11：按 CR 非阻塞建议加固 c102–c106 checker（坑 96）：c102 先在页面内滚回第 600 行并要求 `row600Done === true`；c103/c104 回复判定改为关键事实与顺序匹配，去掉整句字面量；c105 计数要求数字紧邻量词（条/篇/则/个）或英文量词，不再用裸 `\b3\b`；c106 排除集补齐全部年份/价格未入选标题并收紧“4 本”计数判定。`run-pibrowser.mjs` 与本地 `run-tabbit.mjs` 同步。属评测器修改，与产品优化分开提交；pinned 13 例的 prompt/checker 未变，仍可与 L-022 对照，改动后先重跑一次 pinned 基线再验证产品改动（台账 L-023）。
- 2026-12-28 v3.12：新增坑 97（c89 回收时沿用 v3.4 过严 checker，强制复述 prompt 未要求的月费致假阴性；checker 断言集须逐条对应 prompt 显式要求，回收退役用例先重读 prompt）。cases v3.12（md5 43a5c60a…，删 c102–c106，回收 c87–c91）/ cli-cases v2.3（md5 aa057148…）滚动，两侧驱动 CHECKS 无新增（c87–c91 均在）。c89 checker 放宽后 Tabbit 复跑 PASS。来源：cases v3.12 全量（PIB 20/20，mean 10.77s / 3.60 calls；Tabbit 原始 19/20，c89 假阴性复跑后合并 20/20）+ cli-cases v2.3 三侧 CLI。今日无产品代码改动；已按 §8 重建 pinned 13 例 ×3 基线（39/39，mean 17.73s / 4.26 calls，台账 L-025）。属评测器修改，与产品优化分开提交；L-025 建于干净 3badc96 且 pinned checker 未变，仍为 v3.12 有效基线——下一轮重建基线的触发条件是当日 HEAD 的产品提交（如 77df4a0）或 pinned checker 变更，而非本次非 pinned 的 c89 放宽。另按 CR P2-1 收紧：c89 差值断言绑定「相差/differ」语境（12 字符内），封住「只列套餐数据漏答存储差」的假阳性，两侧驱动同步，PIB/Tabbit 复跑 c89 均 PASS。
- 2026-12-29 v3.13：新增坑 98–101（c75 回复判定对页面字面量 `Submitted: 2` 过拟合，ego 侧语义完整回复判 FAIL；B 线子 Agent 报告的 PIB CLI stdout 截断经多种捕获方式复现失败，定性为记录层异常；Tabbit CLI 原生 CDP 拖拽在指针驱动页挂死 exit 70，恢复走 `--claim` 自有标签页加合成 PointerEvent；三侧串行写同一 `data/books.csv` 产物按侧隔离归档）。cases v3.13（md5 bc86d9c2…，淘汰 c87–c91，回收 c102–c106）/ cli-cases v2.4（md5 bada8ce8…）滚动；两侧驱动 `c75` 的 `replyOk` 放宽为 `/Submitted[^\n\d不非没]{0,8}2\b/`（间隙排除数字与否定字），页面终态断言不变。来源：cases v3.13 全量（PIB 20/20，mean 13.14s / 4.25 calls；Tabbit 20/20，mean 62.96s / 13.35 calls；pinned 基线 38/39 + c81#1 瞬时 checker 失败复跑 2/2 PASS，台账 L-026）+ cli-cases v2.4 三侧 CLI（PIB/Tabbit/ego 均 20/20，ego c75 按放宽后判定复判 PASS）。今日无产品代码改动；c75 非 pinned，不影响 L-026 基线——下一轮重建基线的触发条件是当日 HEAD 的产品提交或 pinned checker 变更。属评测器修改，与产品优化分开提交。
- 2026-12-30 v3.14：新增坑 102–105（Tabbit wire 截断后无 `prompt_cache_key` 请求按时间窗/gap 归属并与驱动 calls 交叉核对；Tabbit CLI 裸实例 id 选择器、跨 realm `assert.deepEqual` 误报、`--timeout-ms` 硬超时 exit 70 保留 tab 的 `diagnose`/`--claim`/`receipt` 恢复链；ego snapshot ref 跨轮失效需先只读取证不得重放、`handOff` 后调 page API 的 hard stop exit 1 判定；PIB 脚本在 `popup.close()` 后才等待 popup close 事件的 10s 超时与异步列表 `sleep` 等待读取）。cases v3.14（md5 91275d0d…，淘汰 c102–c106，回收 c97–c101）/ cli-cases v2.5（md5 ba0faf6c…）滚动；pinned 13 例不变，驱动/checker 无改动。来源：cases v3.14 全量（PIB 20/20，mean 11.29s / 3.80 calls；Tabbit 20/20，mean 39.52s / 10.40 calls；pinned 基线 39/39，mean 11.53s / 3.62 calls，台账 L-027（39/39，mean 11.53s / 3.62 calls；对比 L-026 15.77s / 4.47 calls 判 no_change））+ cli-cases v2.5 三侧 CLI（PIB/Tabbit/ego 均 20/20；ego c97 子 Agent 重放违规已记录，c57 三侧 books.csv md5 一致）。今日无产品代码改动、无 P0/P1；本轮只改文档（methodology），属评测器/方法记录修改，与产品优化分开提交。
- 2026-12-31 v3.15：模式名称由「本机」改为「本地」（PRD §10 第 97 项）：正文、取证分层说明、坑条目与固定回归组描述里的 6 处模式名同步；「本机」作「这台机器」义的表述（本机运行、本机代理、本机日期、本机装有 Chrome 等）与更新记录的历史行保留原文。取证分层、指标口径、判定、用例集与 harness 行为均未变，不构成评测条件变化；产品改名导致的 harness 定位器同步已单独提交（`bf6047e`），下一轮产品侧跑次前仍按 §9 先重建基线。属评测器（方法论）修改，与产品优化分开提交。
- 2027-01-01 v3.16：新增坑 106（B 线跨侧耗时对比统一用 `commands[].durationMs` 之和的净口径，子 Agent 墙钟含编写脚本间隙且跨日漂移不可比，替代坑 78 的命令跨度口径）。cases v3.15（md5 8448ea1a…，淘汰 c97–c101，回收 c102–c106）/ cli-cases v2.6（md5 62812282…，镜像滚动）滚动；pinned 13 例与两侧驱动 checker 无改动。来源：cases v3.15 全量（PIB 20/20，mean 12.34s / 3.85 calls；Tabbit 19/20，c24 检查器口径问题定性记录；pinned 基线 39/39，mean 12.18s / 3.59 calls，台账 L-028 判 no_change）+ cli-cases v2.6 三侧 CLI（净口径：PIB 57.2s/82 命令、Tabbit 84.1s/93 命令、ego 27.7s/49 命令，均 20/20；ego 昨日重放违规未再发生）。今日无产品代码改动、无 P0/P1；`ledger.tsv` 新增 L-028（no_change），`cli-ledger.tsv` 沿用先例不新增行；本轮只改本文档，属评测器（方法论）修改，与产品优化分开提交。
- 2027-01-01 v3.17：新增坑 107（c24 runoob 重定向与 Tabbit 侧 checker URL 匹配口径，当日复盘修复，断言不变）；`mitm-capture.py` 落盘截断上限 200KB → 1MB（坑 61/68/102 的截断缓解：c2 有 10 条响应体超 200KB 不可读，仍有约 1.37MB 级响应超新上限，属缓解非消除）；`cli-evaluation.md` §3 新增 tabbit-cli 版本每轮记录要求（自动升级不锁版本，跨轮标注，先例 2.2.29.0 → 2.3.18.0）；README.md 命名同步（OAB → PI 浏览器/PIB、驱动名与 typo，本地不入库）。c24 为 A 线 pinned checker 变更：下一轮 A 线跑次前先重建 pinned 基线；同日 B 线产品落码（SKILL.md 两条 + CLI 失败回执指引文案）另行单独提交。属评测器修改，与产品优化分开提交。
- 2027-01-02 v3.18：新增坑 108–111（Tabbit 本地任务配额 429 硬阻断；B 线子 Agent 越界预读与轮次低估；B 线 c51 ok 误记 false 的主 Agent 校正；隔离 tree 评测时台账提交号取仓库 HEAD 漂移）。cases v3.16（md5 f53daa24…，淘汰 c102–c106，回收 c97–c101）/ cli-cases v2.7（md5 ae62d65c…，镜像滚动）滚动；pinned 13 例与两侧驱动 checker 无改动。来源：cases v3.16 全量（PIB 20/20，mean 14.42s / 3.60 calls；Tabbit 本地任务配额 429 受阻未跑全量，保留探针与 wire 证据，待 1/6 05:05 恢复后补跑；pinned 基线与全量同跑 39/39，mean 17.73s / 4.62 calls，台账 L-029 记 baseline——实测 tree 为隔离 05b2494 v0.16.0，非台账提交列 49f0c75+dirty）+ cli-cases v2.7 三侧 CLI（均 20/20，c51 合规交还记未测；净口径：PIB 22.30s/39 协议 19 业务、Tabbit 27.07s/57 协议 38 业务、ego 18.73s/31 业务）。本次提交无产品代码改动、无 P0/P1（当日仓库另有并发会话提交，L-029 提交列 49f0c75+dirty 实为仓库 HEAD，被测 tree 为 05b2494；L-029 按只增不改保留并在报告注明，下一轮产品侧跑次前以 `--commit 05b2494` 重建 pinned 基线）；`cli-ledger.tsv` 不新增行；本轮只改本文档，属评测器（方法论）修改，与产品优化分开提交。
