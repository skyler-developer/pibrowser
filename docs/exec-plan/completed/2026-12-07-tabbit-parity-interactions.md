# Tabbit 2.0 对标：四项 AI 交互功能

- 状态：待验收（2026-12-08 归档；已提交 `53acf02`，两轮 CR 复审通过，仅剩下列验收）
- 剩余验收：
  - 真机手动验收：按 §7 清单逐项走（需 `pnpm dev` 起应用），含浅/深色、键盘路径与焦点归还
  - F1：输入法与长选文实测
  - F5：任务运行中排队的实测
  - F6：换模型全链路实测
  - 解除条件：上述实测通过并把结论与回写位置写进本计划后，状态改为「已完成」
- 创建：2026-12-07
- 对应里程碑：MVP 迭代；对标依据 `docs/research/tabbit/06-Agent面板与交互.md`（2.0.45 实测）与 [08 §5](../../research/tabbit/08-对本项目的启示.md)「2.0 交互启示」第 1/3/5/8 条

## 1. 目标（Goal）

一次交付四项独立但同属「面板交互与反馈层」的功能（编号沿用调研结论里的条目号）：

- **F1 划词自动挂 chip**：用户在网页选中文字，面板 composer 自动生成引用 chip（不自动发送、无浮动按钮）。
- **F5 执行中不锁输入 + 会话内模式粘性**：任务运行中 composer 保持可发送（消息排队，任务结束后自动续发）；模式（对话/本机）成为会话属性——发起任务后该会话锁定模式，新任务沿用会话模式而不是每次读全局开关。
- **F6 重新生成可换模型**：agent 消息 footer 增加「重新生成」入口，可选其他模型；实现走「fork 最后一轮 + 以所选模型重新发送」。消息署名「由 XX 生成」已存在，不改。
- **F8 模型供应商预设列表**：设置页「添加供应商」提供预设模板（对标 Tabbit 的 93 家预设形态）：选预设回填 name/baseUrl/authStyle/常见模型 id。

## 2. 范围（Scope）

- 做：上述四项的最小完整实现，含 IPC、持久化、历史回放一致性与设置页 UI。
- 不做（明确非目标）：
  - F1 不做浮动划词按钮、不做自动发送、不做图片引用（只做纯文本选区）；右键菜单「询问选中文本」已有链路不动。
  - F5 不改 pi worker 的「同会话同时只跑一个 prompt」约束，排队在主进程实现；不做跨会话队列。
  - F6 不做多模型同屏对比、不改动 fork 语义本身（复用 `history.fork`）。
  - F8 预设数据为静态本地数据，不联网拉取目录；预设数量以常用为主（第一批 ~15 家），不做 93 家全覆盖；存储格式复用 `CustomProviderConfig`，不改 settings.json 结构。
  - 不做妙招选择器、任务评价表单、审批三档（后续单独任务）。

## 3. 背景（Context）

代码摸底（2026-12-07，Explore 子代理）要点：

- composer 已是 Lexical 编辑器（`Composer.tsx`），图片 chip 是原子节点 `ImageChipNode`（`markup` 序列化 `@name`），F1 的 QuoteChip 仿此模式。
- F5：composer 运行中 placeholder 已是「执行中…可先写下来」，但 `submit` 被 `active.running` return 拦住（`AgentPanel.tsx:476`）；模式是全局 `AgentProcess.mode`，`AgentPrompt.mode` 协议字段已存在但未按会话粘性使用。
- F6：署名链路完整（`Entry.model: TaskModelInfo`，`agent.ts:110` 发 `model` 事件）；重生成不存在；`history.fork`（`AgentFork.turnIndex`）已支持按轮分叉。
- F8：`CustomProviderDialog` 纯表单；存储链路 `ModelSettings` → `SETTINGS_SAVE` → `SettingsStore`（`custom-` 前缀校验）→ worker `registerProvider` 全部现成，只缺预设数据与选择入口。

## 4. 约束（Constraints）

- 壳与 Agent 解耦：渲染层不接触 pi；新 IPC 通道同步改 `shared/ipc.ts` 常量表、`preload/index.ts`、`pibrowser.d.ts` 三处。
- ADR 0013（多会话并发）与 0014（tab 绑定会话）：运行态按 task id 路由；F1 的 selection 事件、F5 的队列不得破坏现有事件路由。
- F5 排队语义：补充消息在任务结束后作为同一会话的新 prompt 自动发出；若用户在任务结束前取消或分叉，队列随之作废。
- UI 遵循 `docs/reference/ui-interaction-guidelines.md`：新控件命中区 ≥24×24、禁用不只靠变淡、错误文案「对象+下一步」、流式输出无入场动效；模式切换必须符合 §5「下次任务的选择不能被误读为已切换运行中任务」。
- 仅实现本计划列出的四项交互，不扩展 MVP 已确认范围。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| P0 | 本计划 | 本文件 |
| P1 | F8 供应商预设 | `provider-presets.ts` + `CustomProviderDialog` 预设下拉 |
| P2 | F6 重生成换模型 | `AgentPanel` message footer 入口 + fork+model 重发 |
| P3 | F5 模式粘性 + 排队 | `Snapshot.mode` + 主进程 per-conversation 队列 |
| P4 | F1 划词 chip | selection IPC + `QuoteChipNode` + 自动注入 |
| P5 | 验证收口 | typecheck/lint/相关测试 + 手动验收清单 + 回写 |

## 6. 进展记录（Updates）

- 2026-12-07 P0：计划创建。
- 2026-12-07 P1 完成（F8 供应商预设）：`provider-presets.ts` 17 家预设（官方厂商/国内/网关/本机 Ollama·LM Studio）+ Dialog 顶部「从预设选择」下拉（仅新增态显示，回填后可改可发现）。typecheck 通过。
- 2026-12-07 P2 完成（F6 重生成换模型）：协议 `AgentPrompt` 增加 `provider?/apiKey?` per-prompt 覆盖；worker `open()` 接受 override 并存进 Conversation（fork 出的新会话沿用 override 直到 settings 变更 dispose）；main `AgentProcess.prompt` 支持 `modelOverride`（模型事件/任务记录用覆盖后的模型）；IPC 边界只收 providerId/modelId，全量 provider 与 key 在主进程从 settings 解析（渲染层不可伪造 baseUrl）；渲染层 footer 新增「重新生成」按钮 → 内联模型菜单（当前模型/可换模型/取消）→ fork(N-1 轮) + `continued` 重发该轮 user 文本。实现于 AgentPanel.tsx / PanelIcon(refresh) / agent-panel.css(.regen-menu)。typecheck 通过。
- 2026-12-07 P3 完成（F5 模式粘性 + 排队）：`Snapshot.mode` 会话粘性（beginPrompt 记录、loadFromHistory 从最后 turn 恢复）；submit 解除 `active.running` 拦截改为排队——main `AgentProcess` per-sessionFile 队列（`conversationsByPrompt` 映射 in-flight 会话，`finishPrompt` 时 `drainQueue`，失败停在队首不叠发；reset/release/process exit 清队）；排队返回 `"queued"`，渲染层显示「已排队」状态；模式锁定 UI（mode-locked 指示 + trigger title 说明「切换只对之后的新会话生效」）；`AgentPrompt.mode` per-prompt 传会话粘性模式（IPC 校验 chat|local）。typecheck 通过。
- 2026-12-07 P4 完成（F1 划词挂 chip）：TabManager 在 active tab 的 mouseUp 后 `executeJavaScript` 读选区（按 tab 记上次文本去重，清空也上报，脚本失败静默）→ 新 IPC `tabs:selection`（tabId/text/url，text 截 4000）→ preload `onSelection` → AgentPanel 订阅（仅当前活跃 tab、非 inert）→ `Composer.insertQuote` 插入 `QuoteChipNode`（原子节点，同文本不重复，无光标时尾部追加，截 2000 字标 …）；chip 呈现 origin+摘录+移除钮，`segmentsMarkup` 序列化为「“选文”（选自 origin）」随 prompt 发送。typecheck/lint/102 测试全绿。
- 2026-12-07 P5 验证记录：`pnpm typecheck`（0 错）、`pnpm lint`（0 错 0 警）、`pnpm test`（tools 套件 102/102 过）。未做：真机手动验收（需 pnpm dev 起应用，按 §7 清单逐项走）、F1 的输入法/长选文实测、F6 换模型全链路实测、F5 排队实测。
- 2026-12-07 F1 修复（用户实测反馈：chip 只堆不消失）：语义改为「实时选区镜像」——`ComposerQuote.live` 标记唯一实时 chip，`updateLiveQuote(origin, text|null)` 替换/移除（removeChip 连同后随空格一并移除；同文本同源不动）；空选区事件不再被丢弃，划新词替换旧 chip、取消选区即消失。typecheck/lint 全绿。
- 2026-12-07 F1 二次修复（用户实测反馈：知乎上取消划词后 chip 概率残留）：残留根因是「click 后清空」与「无 mouseUp 的清空」两条路径上报不到——mouseUp 后延迟 120ms 复检一次（`scheduleSelectionRecheck`，捕捉页面自身 click 处理器里的清空，如知乎划词工具条）；`activate` 切标签页时重读新活跃 tab 选区（跨 tab 同步）；`did-navigate` 时清零上报；`close` 清理 per-tab 状态与定时器。typecheck/lint 全绿。
- 2026-12-07 提交前 CR（两轮，均只评审不改码）：第一轮判阻塞（2 P0：排队任务无法路由回会话、新会话首 prompt 后续消息排队失明；5 P1：取消不清队、队列/重生成丢 mode、tasks.begin 记全局 mode、chip 移除钮 20×20、drainQueue 失败无提示）。修复：合成事件 `queued`（drain 后回传新 taskId，渲染层按 sessionFile attach）与 `queued-dropped`（取消时清队并移除排队气泡）；session 事件回填 `conversationsByPrompt`；队列携带 mode；`tasks.begin` 用 promptMode；重生成补图片重发/markup/mode/queued 守卫；命中区 24×24。复审结论：可提交，无新问题。已知限制（非阻塞）：queued 路径无单测；多快照共享 sessionFile 时 attach 取首个匹配（低概率）；in-page 导航不清 chip；键盘选区不触发。typecheck/lint/test（102/102）全绿。

## 7. 验收（Acceptance）

- F1：网页选中文字 → composer 光标处出现引用 chip，包含来源域名与选文摘录；不自动发送；可整块删除；随消息发送后模型收到「页面选文」上下文；历史回放可见。
- F5：任务运行中发送消息 → 提示已排队；任务正常结束后消息自动续发；模式在会话内粘性（同会话第二 prompt 沿用第一 prompt 模式，UI 明示）。
- F6：agent 消息 footer「重新生成」→ 模型选择 → 新分叉会话尾部生成新回答，署名为所选模型；原会话不动。
- F8：添加供应商对话框可从预设列表选择并回填全部字段，保存后可直接用。
- 全部：`pnpm typecheck`、lint 通过；受影响界面按 UI 规范 §7 清单过一遍（浅/深色、键盘路径、焦点归还）。
