# Agent 输入框支持粘贴图片

- 状态：已完成并归档；图片粘贴及回显已提交（`84d67e4`、`44765a0`）
- 创建：2026-12-06
- 对应里程碑：MVP 迭代（PRD §10 P0「本地文件作为上下文：…图片」）

## 1. 目标（Goal）

用户在 Agent 输入框里 ⌘V 粘贴剪贴板里的图片（截图、复制的网页图片），图片以缩略图留在输入框里，可移除，可单独或连同文字一起发送；模型收到图片并在对话里、历史回放里都能看到这张图。行为口径对齐 Tabbit 1.23.15 的实测结果（见 §3）。

## 2. 范围（Scope）

- 做：
  - 剪贴板位图（`clipboardData.items` 中 `kind: "file"` 且 `type: image/*`）粘贴进输入框，支持一次多张；纯文字粘贴行为不变。
  - **图片以行内原子 chip 留在文字中**（对齐 Tabbit）：回形针 + 文件名、随光标定位、退格整块删除、复制得到 `@image.png`；悬停出现 `Remove @image.png` 与 256px 预览；仅图片时发送键可用。
  - 为此输入框从 `<textarea>` 迁移到 Lexical 纯文本编辑器（独立 `Composer` 组件，ADR 0017），原有行为逐项保持：Enter 发送、Shift+Enter 换行、输入法组词不误发、高度自增、Tab 移焦、⌘Z 撤销、粘贴纯文本、Escape / ArrowDown 交给面板。
  - 图片经 IPC → 主进程 → `MessagePort` → pi `session.prompt(text, { images })` 送模型；pi 负责格式归一化与缩放。
  - 用户气泡显示图片；历史回放从任务目录读回图片；分叉会话时一并复制。
  - 当前模型不支持图片输入时给出明确错误并保留输入。
- 不做：
  - 拖拽文件、「+」上传文件、非图片文件（PDF/Office）：留待后续「本地文件作为上下文」专项。Finder 里复制的图片文件在剪贴板里同样是 `image/*` 文件项，OAB 按图片处理（Tabbit 实测对 Finder 文件粘贴无动作，这一点有意不与它对齐——用户已把图片放进剪贴板，没有理由忽略）。
  - 点击查看原图、图片编辑。
  - 截图工具（Tabbit 的「划词/截图提问」是另一条链路）。

## 3. 背景（Context）

### 3.1 Tabbit 实测（2026-12-06，Tabbit Browser 1.23.15，macOS）

方式：Computer Use 操作实机 + 应用数据目录静态分析 + 本地任务会话记录（rollout jsonl）反查。

| 环节 | 观察 | 证据 |
|---|---|---|
| 粘贴位图 | 输入框是富文本编辑器，粘贴后插入一个原子 chip `@image.png`（回形针 + 文件名），作为光标可定位的行内节点；仅图片无文字时发送键也可用 | AX 树：`文本输入区 v="…image\n.png…"`，新增 `组 h=image.png`、`文本 v=image .png` |
| 悬停 / 删除 | chip 悬停出现 `Remove @image.png` 按钮与 256px 预览浮层；⌘A + Delete 一并删除 | AX 树 `按钮 t=Remove @image.png`；截图预览浮层 |
| 粘贴 Finder 文件 | 在 Finder 复制 `测试截图.png` 后 ⌘V **无任何变化**（不插入、不报错） | 粘贴前后 AX 树 diff 仍只有 1 个 chip |
| 粘贴不缩放 | 4000×4000 PNG（562,945 B）粘贴后缓存条目里的 PNG 仍是 4000×4000、563,166 B | Service Worker CacheStorage 条目按字节解析 PNG IHDR |
| 临时附件 URL | 原生层通过同源 URL 提供预览：`https://tabbit.local/__chat_image_attachment__/temp-<ms 时间戳>-<10 位随机>-<文件名>`，响应头 `content-type: image/png`、`x-tabbit-expires-at: <24h 后>`；位图无文件名时叫 `image.png`，截图叫 `SelectedImage_<yyyyMMdd_HHmmss>.png` | 缓存条目头部与 `strings` |
| 发送时落盘（本地任务） | 原生层把临时附件持久化到 `…/Default/Local Agent/Temp Attachments/<会话 uuid>/<uuid>.png`，并复制一份到 `Audited/`；框架二进制里有 Mojo 方法名 `tabLocalAgent.persistImageAttachment` / `releaseImageAttachment` | 目录结构、`strings` |
| 送模型 | 消息文本里图片用 `@image.png` 占位，再为每张追加 `<image name=[Image #1] path="…/Audited/<uuid>.png">` + `data:image/png;base64,…` + `</image>`；**送给模型的是长边缩到 2048 的副本**（原图 3014×1734、348,618 B → 2048×1178、275,085 B），磁盘原图不变 | rollout jsonl 第 124 行 base64 解码后与 `Audited/` 原图比对哈希与尺寸 |

要点：Tabbit 的分工是「粘贴时原样保存 + 原生层按 URL 供预览；发送时才落盘、审计、缩放后送模型」。面板前端 bundle 不在磁盘缓存里（由原生层内嵌提供），本次没有拿到粘贴处理函数的源码；上述前端行为均为实机观察，后端行为为数据文件反推。

### 3.2 OAB 现状

- 输入框是普通 `<textarea>`（`AgentPanel.tsx`），`onPaste` 未处理，粘贴图片等同于粘贴了文件名文本或无动作。
- `AgentApi.prompt(text, options)` → `IPC.AGENT_PROMPT` → `AgentProcess.prompt` → `HostToAgent` 的 `prompt` 消息只有 `text`。
- pi SDK 1.7.0 的 `AgentSession.prompt(text, { images })` 原生支持图片附件，并在发送前用 `processImage` 归一化（png/jpeg/gif/webp，其余转 PNG；默认自动缩放到长边 ≤ 2000、≤ 4.5 MB，并在文本里追加尺寸说明）；纯文本模型由 pi-ai 把图片替换为占位文本，不会报错。
- 任务记录 `tasks/<id>/task.json` + `task.jsonl`；历史回放只重建文字条目。

## 4. 约束（Constraints）

- 壳与 Agent 解耦：渲染层不接触 pi；图片以 `{ mimeType, data(base64) }` 跨 IPC 与 `MessagePort`，`agent-core` 不引入 Electron。
- 输入校验在主进程的 IPC 边界（渲染层是信任边界之外）：数量、MIME、base64 合法性与大小上限；worker 只信主进程。
- 不改持久化语义：旧 `task.json` 没有 `attachments` 字段时一切照旧；图片字节不进 `task.json`（列表加载会解析每个 `task.json`），存为任务目录内的文件。
- 遵循 UI 与交互规范：缩略图移除按钮 ≥ 24×24 命中区且有可访问名称；错误文案「对象 + 下一步」并保留输入；不做入场动效。
- 不扩大 Demo 范围（PRD §10 第 14 项）：不借机做文件上传、拖拽或截图工具。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A 协议与 worker | `AgentPrompt.images`；worker 把图片传给 `session.prompt` | `packages/agent-core/src/{protocol,worker}.ts` |
| B 主进程 | IPC 校验与透传；`TaskStore.begin` 落盘附件并写入元数据；`readConversation` 带回 data URL；`forkCopy` 复制附件文件 | `apps/desktop/src/main/{index,agent,task-store}.ts`、`shared/ipc.ts`、`preload/index.ts` |
| C 渲染层 | `onPaste` 读取位图；缩略图条与移除；仅图片可发送；用户气泡与历史回放显示图片；非视觉模型报错 | `AgentPanel.tsx`、`conversations.ts`、`agent-entries.ts`、`ModelCatalogClient.ts`、`agent-panel.css` |
| D 验证与回写 | 单测、真实 Electron 自动化、文档回写 | `tools/*.test.mjs`、`apps/desktop/verify/shell-ui.cjs`、ARCHITECTURE、UI 对齐矩阵、Tabbit 调研 06 |
| F 图片回显对齐（2026-12-06 追加） | 实测 Tabbit 的历史回显：历史列表只显示标题；用户气泡里图片是行内小 chip（缩略图 + 文件名，缩略图不可用时回退回形针），悬停按原尺寸浮出预览（非模态、压在正文上）。OAB 改为同样的回显：发送时随任务保存草稿的文本形式 `markup`（每张图片以 `@文件名` 占位，主进程按 64 KB 上限校验），回放时据此把 chip 放回文字之间；抽出共用 `ImageChip`（草稿 chip 用回形针、消息 chip 用缩略图；预览先定位再渲染，草稿在上、消息在下） | `UserImages.tsx`、`ImageChip.tsx`、`shared/ipc.ts`、`main/prompt-images.ts`、`task-store.ts` |
| E 输入框迁移（2026-12-06 追加） | 用户要求对齐 Tabbit 的行内 chip 形态：`textarea` → Lexical 纯文本编辑器，图片为 `DecoratorNode`；`verify/composer.cjs` 给验证脚本提供编辑器定位/设值/读值；`shell-ui.cjs` 12 处 textarea 操作改为编辑器操作 | `apps/desktop/src/renderer/src/{Composer,PanelIcon}.tsx`、`apps/desktop/verify/composer{,-images}.cjs`、ADR 0017 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `tools/agent-prompt-e2e.test.mjs` 新增图片用例：本地假 OpenAI / Anthropic 服务端收到 `image_url` / `image` 块 | 请求体含图片，回复正常结束 |
| B | `tools/task-store.test.mjs`：附件落盘、读回 data URL、分叉复制、删除清理 | 断言通过 |
| C | `pnpm lint`、`tsc`；真实 Electron：粘贴两张 → 移除一张 → 仅图片发送 → 用户气泡显示图片 → 刷新历史后图片仍在 | 自动化通过并截图 |
| E | `verify:ui` 全量（输入框行为回归：Enter/IME/建议/项目/模型切换/并行会话）+ `verify:images`（chip 文本形式、`Remove` 名称、悬停预览、键盘退格、粘贴后输入、280/360/560px） | 全部通过 |
| D | 文档回写完成 | ARCHITECTURE / 矩阵 / 调研 06 更新 |

## 7. 风险（Risks）

- 大图跨 IPC 为 base64 字符串（几十 MB 级）会占内存；用 20 MB / 张、9 张 / 次的上限挡住极端情况。
- pi 的缩放走 Photon WASM worker；在 Electron utility process 里若 worker 加载失败，pi 回退到进程内缩放（`resizeImage` 文档），需在真实进程里验证一次大图。
- 模型不支持图片时 pi-ai 只会把图片换成占位文本，模型会「假装看见」；渲染层必须在发送前拦截。

## 8. 进展（Progress）

- 已完成：Tabbit 实测与数据链路反查（§3.1）；阶段 A–D 全部落地。
- 归档依据：实现、单测、真实 Electron 验证、文档回写和独立复审均完成，相关提交已进入主分支。未覆盖项仍见 §11。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-06 | 粘贴时保留原图字节，缩放交给 pi（发送时） | 与 Tabbit 一致；pi 已有成熟实现，渲染端 canvas 重编码会改变像素且多一份实现 | 渲染端 canvas 预缩放后发送 |
| 2026-12-06 | 附件存任务目录文件，元数据进 `task.json`，历史读回时内联 data URL | 列表加载要解析全部 `task.json`，不能塞 base64；内联读回避免新增图片 IPC 通道 | 自定义协议按 URL 读文件；新增 `history:attachment` IPC |
| 2026-12-06 | 仅图片发送时用一个固定占位文本替代空文本 | 任务标题、历史列表、`title` 都取自 `text`，空串会制造「无标题」记录；占位文本在气泡里隐藏 | 允许空文本并修改各处标题逻辑 |
| 2026-12-06 | 不支持非图片文件粘贴与拖拽；Finder 复制的图片文件按图片处理 | 避免顺带扩成文件上传；图片文件成为 chip 是用户意图的自然结果 | 只收位图、拒绝一切文件项（与 Tabbit 一致） |
| 2026-12-06 | 真实 Electron 验证用独立脚本 `verify/composer-images.cjs`，同步 `require` 构建产物后启动 | `shell-ui.cjs` 在 app ready 之后才导入壳，远程调试端口开关不生效，agent 进程必然连不上（只能桩掉目录接口）；`--user-data-dir` 对 Electron 的 `userData` 无效（`app.setName` 会重算），独立进程拿不到独立 profile | 给壳加环境变量覆盖调试端口；在 `shell-ui.cjs` 里加用例 |
| 2026-12-06 | 输入框迁移到 Lexical 纯文本编辑器，图片为 `DecoratorNode` 行内原子 chip | 用户要求与 Tabbit 的行内 chip 形态一致；`textarea` 放不了行内元素；手写 contenteditable 要自己兜退格/撤销/光标/组词边角 | 手写 contenteditable；ProseMirror/Tiptap；`textarea` 末尾叠加假 chip |
| 2026-12-06 | 草稿由编辑器派生，面板只镜像；提交失败用快照恢复 chip 位置 | 避免面板与编辑器各持一份附件状态而不同步 | 面板持有独立的附件 state |
| 2026-12-06 | `Remove` 与预览用 mouseover/mouseout + `relatedTarget` 判断 | chip 的按钮与预览是独立悬停目标，`onMouseEnter/Leave` 在合成事件下不稳定 | `onMouseEnter/Leave` |

## 10. 意外与发现（Surprises & Discoveries）

- Tabbit 送给模型的图片是缩放副本而磁盘与预览是原图，这一点只能从会话记录反推，UI 与文档都没有说明；OAB 直接复用 pi 的自动缩放得到同样的效果。
- pi 对不支持图片的模型是「静默替换为占位文本」，不会报错，所以能力检查必须由调用方做。
- 壳的启动顺序里 `remote-debugging-port` 开关在 `await freeLoopbackPort()` 之后才追加，与 `ready` 存在竞态：在 ready 之后导入构建产物时开关被忽略，agent 进程 `connectOverCDP` 被拒且 worker 的 `run()` 以未处理拒绝退出（目录请求 30 秒后超时、后续 prompt 无响应）。正常启动下端口先于 ready 就绪，本次未在真实启动中复现，但这是一个潜在的健壮性缺口，记录待单独处理。
- 会话标题取自最旧一轮的 `text`；主进程 `CUSTOM_PROVIDER_ID` 要求自定义供应商 ID 以 `custom-` 开头；侧栏设为 280px 时渲染层量到 279px（边框取整），断言需留 1px 容差。
- Lexical 0.53 的细节（实测）：`DecoratorNode` 默认 `isInline` + 可键盘选中 + 不隔离，宿主 DOM 自动 `contenteditable=false`，退格相邻即整块删除；段落末尾会有一个只用于光标落点的视觉 `<br>`（不在状态里），空段落则是一个 `LineBreakNode` 节点——读文本时「只有换行节点的段落」必须当空，否则清空后占位符不回来；`registerCommand` 必须传优先级；`focus()` 不接受 `preventScroll`，要先对根元素调 `focus({ preventScroll })`；`editor.isComposing()` 期间 Lexical 完全不处理 keydown。
- 预览定位的 `useEffect` 若每次 `setPreview({...})` 都换新对象会自己触发自己（无限重渲染），`setPreview(null)` 会被排队中的写入覆盖——位置不变时必须复用同一对象。
- 验证脚本：`js` 辅助函数把函数序列化进页面，页内代码不能引用模块作用域；`execCommand` 改选区后要等一个事件循环编辑器才认；`sendInputEvent({type:"mouseLeave"})` 在 Electron 45 报 Invalid event；真实指针若停在窗口上会让悬停用例漂移，先发一次真实 `mouseMove` 到角落即可。
- `verify:ui` 的焦点类用例会随机漂：迁移后 6 次运行里 2 次中途失败（地址栏建议：焦点被侧栏「返回对话」按钮拿走），其余 21/21 通过。为确认是否为回归，在基线（HEAD）worktree 上跑 3 次：1 次在「项目切换打开空草稿」超时、2 次全过——**既有抖动，与本次改动无关**（超时时 `shellFocus=true documentFocus=true`，是产品里延迟的焦点恢复与自动化抢焦点，疑似历史抽屉关闭后的焦点归还）。`until` 超时信息现在附带窗口/文档焦点状态，便于下次定位。

## 11. 结果与复盘（Outcomes & Retrospective）

- 图片回显：发送后与历史回放中，图片以行内小 chip（缩略图 + 文件名）出现在用户气泡的文字之间，悬停按原尺寸预览（最大 320×240，压在正文上）；历史列表只显示标题；旧记录没有 `markup` 时 chip 排在文字前。
- 第三轮 CR（图片回显）：子代理结论「需修改后复审」，阻塞 2 项——① 旧记录没有 `markup` 时，仅图片的历史消息会把占位文本渲染出来；② `readImages` 跳过缺失文件但名字取自全部 `attachments`，会让后面的 chip 张冠李戴。已修：渲染时无 `markup` 且文本等于占位符则不产生文字片段，纯空白片段一律丢弃；`readImages` 成对返回 `images` 与 `imageNames`（`TaskDetail.imageNames`），跳过时名字一起跳过。采纳的非阻塞项：缩略图加载失败或无字节时回退回形针且不提供预览、消息预览 `object-fit: contain`、`segmentsMarkup` 只算一次、验证脚本文案。复审结论「阻塞解除，可提交」。
- 结果：输入框支持 ⌘V 粘贴位图（最多 9 张、单张 ≤ 20 MB、单次 ≤ 50 MB），图片以行内 chip 留在文字中（回形针 + 文件名、文本形式 `@image.png`、退格整块删除、悬停 `Remove` 与 256px 预览），仅图片可发送；图片经 IPC → 主进程 → `MessagePort` → pi `session.prompt(…, { images })` 送模型；用户气泡与历史回放显示图片，分叉会话复制图片；非视觉模型拒绝发送并保留输入（含 chip 位置）。输入框已迁移到 Lexical 纯文本编辑器（ADR 0017）。
- 验证：`pnpm lint`、`pnpm typecheck` 通过；`pnpm test` 101/101（新增 `tools/prompt-images.test.mjs` 7 例、`tools/agent-prompt-e2e.test.mjs` 新增 4 例，含 2400×2400 → 2000×2000 的 pi 缩放实测与纯文本模型占位行为）；真实 Electron `verify:images` 连续 3 次通过（两张粘贴 → 悬停预览 → 键盘退格删一张 → 粘贴后继续输入 → 纯文本模型拦截 → 真实 agent 进程到本地假模型 → 仅图片发送 → 历史回放 → 280 / 360 / 560px 侧栏，深浅色截图）；`verify:ui` 全量 21/21（输入框迁移后的 Enter / IME / Bing 建议 / 项目 / 模型切换 / 并行会话回归）。
- CR：子代理评审结论「可提交」；采纳的建议已落地：粘贴余量竞态改为在函数式更新里截断、附件文件名白名单（防 `task.json` 被改后越界读文件）、单次图片总量 50 MB 上限、360 / 560px 侧栏覆盖、用户字面输入占位文案不被吞。未采纳：把 `image/*` 收紧为四类白名单（剪贴板位图只给 PNG，其余格式由 pi 转 PNG）。
- 未覆盖：真实视觉模型的端到端回答质量（只验证了请求体）；真实 Finder 文件粘贴（合成事件等价于 Chromium 暴露的形态，未在实机验证）；拖拽（明确不做）。
- 第二轮 CR（输入框迁移）：子代理结论「需修改后复审」，阻塞 1 项——提交失败时先 `setText` 再 `restore` 只含 chip 的快照，第二步把刚写回的文字清掉。已改为一次写入（文字 + chip），并在 `verify:images` 里注入 IPC 失败断言「文字与 chip 都回来」。采纳的非阻塞项：`$writeSegments` 把 `\n` 拆成 `LineBreakNode`；`isAtEnd` 处理光标在 chip / 换行之后落在段落节点上的情况；插入数量用 `null` 区分「没有选区」与「超出上限」，溢出提示不再误报；chip 外层去掉 `role="img"`，可访问名移到标签上，`Remove` 按钮对辅助技术可见；粘贴时按 `file.size` 预检 20 MB；`clear()` 后清空撤销历史（已发送内容不会 ⌘Z 回来）；文档里「不支持 Finder 文件粘贴」改为事实陈述（`image/*` 文件项都按图片处理），包体改为实测值。验证脚本：360 / 560px 也断言 chip 在编辑器框内。未采纳：`composerText` 不再吞尾随换行（视觉 `<br>` 与状态里的换行节点在 DOM 上无法区分）。多窗口下两个 composer 同时粘贴；真实指针悬停时 `Remove` 按钮的 CSS `:hover` 显隐（自动化用合成事件验证了 React 侧的进入/离开，`:hover` 样式未在真实指针下跑通）。
- 第三轮 CR：见下方。
- 包体：渲染层 bundle 939,000 B → 1,263,779 B（+325 KB 未压缩，+87 KB gzip），迁移前后各构建一次实测。
- 回写：`ARCHITECTURE.md`（Layout、Commands、Shell UI、Shell <-> agent protocol「Pasted images」、User data）、`docs/reference/ui-parity-matrix.md`（A10 + v0.10.0 / v0.10.1）、ADR 0017、PRD §10 第 37 项（v0.27）、`docs/research/tabbit/06-Agent面板与交互.md`（输入器「粘贴图片」实测）。
