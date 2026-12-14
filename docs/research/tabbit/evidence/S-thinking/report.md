# S-thinking · 消息流 · 思考过程折叠块

- 日期：2026-12-12（晚间轮，B-015 决策采纳）
- 驱动：差集披露（双向节点枚举）→ 用户决策落地（「展示思考过程，UI 节点对齐 Tabbit」）
- 截图：`screenshots/2026-12-12/pm/thinking-collapsed.png`（收起态）、`thinking-expanded.png`（展开态）；dev 实例 DeepSeek V4.1 Flash 真实一轮（2026-12-12 晚）

## Tabbit 基线（2026-12-12 CDP 实测，会话 2d1282fd）

- 消息流内嵌「思考过程」折叠块：药丸开关 999px 圆角 / 28px 高 / 14px 字号 / rgba(255,255,255,0.6)（muted），与「执行步骤」折叠开关同形。
- 思考进行中展开显示思考文本，完成后自动收起为药丸。
- 节点垂直间距（2026-12-14 补测，会话 885707a2）：消息流 scroller flex gap 16px（消息级）；消息内节点包裹层 `workspace-theme my-2`（8px 上下边距，块布局坍缩）→ 节点间视觉间距 8px。PIB 已按此对齐（backlog B-037）；思考节点包裹层未单独复测，按与执行步骤同构推断。

## 落地实现（PI 浏览器）

- 根因：pi SDK（@earendil-works/pi-coding-agent）的 openai-completions provider 本就解析 `reasoning_content` 流为 thinking 事件与 `type:"thinking"` 内容块；瓶颈在 agent-core worker 的两处过滤（message_update 只转发 text_delta、message_end 只取 text 块）。
- 协议（packages/agent-core/src/protocol.ts AgentEvent）：新增 `thinking_delta`（流式瞬态，30Hz 批量，不落盘）与 `thinking`（收口，落盘可回放）。
- worker（worker.ts）：delta 通道泛化为 text/thinking 双通道；message_end 先发射 thinking 再发射 message（节点位于回答上方）。
- 渲染（AgentPanel.tsx / conversations.ts / agent-entries.ts）：thinking entry + 折叠节点，复用 `.tool-toggle` 药丸（999px/28px/14px/muted，与 Tabbit 实测规格一致）；思考中流式展开、`thinking`/`done` 收口后自动收起；历史回放（replayEntries）与搜索按 entry.text 同权。
- 持久化（apps/desktop/src/main/agent.ts）：thinking_delta 与 text_delta 同为瞬态不落 task.jsonl；thinking 落盘。

## 验证

- tools/thinking-stream.test.mjs 6/6（流式累积、收口替换、独立事件、done 关闭、新 prompt 新节点、entry 映射与历史回放）。
- tools/agent-prompt-e2e.test.mjs 新增 reasoning_content 用例：钉住 pi 的 reasoning_content → thinking_delta 流 + thinking 内容块契约，防 SDK 升级漂移；全套 14/14。
- 仓库工具测试全量 154/154 通过。

## 结论

- 已对齐（行为与形态）；DeepSeek v4.1flash 等 reasoning 模型的思考过程已展示。
