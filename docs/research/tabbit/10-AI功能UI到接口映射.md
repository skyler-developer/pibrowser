# Tabbit 10 · AI 功能「UI → 接口载荷」映射（实测抓包）

模块范围：Tabbit（页问浏览器 2.0.45）每个 AI 功能在 UI 上呈现什么、用户操作后发给后端什么。方法：本机真实操作 + 接口抓取（CDP 页面级 + mitmproxy 整浏览器），辅以前端 bundle / 应用包静态分析与 rollout 日志。
返回 [索引](README.md)。UI 形态本身见 [06](06-Agent面板与交互.md)，架构与执行范式见 [02](02-架构与运行时.md)、[03](03-页面操作与执行范式.md)。原始数据：两份离线分析草稿 `_appendix/抓取日志端点分析.md`、`_appendix/应用包静态盘点.md`（本篇只收结论）。

证据标记：**[实测]** 本机操作并抓到载荷；**[抓取分析]** 从已有抓取/rollout 离线分析；**[静态]** 前端 bundle 或二进制字符串推断，未实测。

---

## 0. 方法与环境

- Tabbit 以 `--remote-debugging-port=9333` + `--proxy-server` 指向 mitmproxy 启动（登录态、会话保留），实验脚本通过 CDP 在会话页 composer 注入文本/点击，mitm 旁路落 JSONL。工具与用法在仓库 `tools/tabbit-lab/`（本地，不入库）。
- 页面级 CDP 只能看见属于某个页面的请求；**浏览器主进程发出的请求（本地任务网关、PoP 鉴权、模型目录）只有整浏览器代理能抓到**。
- 锁屏/窗口被遮挡时页面 `visibilityState=hidden`，React 弹层不渲染、划词 overlay 不创建；用 `Emulation.setFocusEmulationEnabled` 可恢复页面交互，但 chip 仍需真实可见窗口。

## 1. 三条链路的架构骨架 [实测]

| 链路 | 入口 UI | 请求发起方 | 接口族 | 鉴权 |
|---|---|---|---|---|
| 云端对话 / 云端任务 | 会话页、侧边面板（都是 `web.tabbit.com` 的 Next.js 应用） | 页面自身 | `POST /api/v3/chat/rooms/{room}/runs` → `POST .../join`(SSE) → `POST .../runs/{run}/commands` | 登录态 Cookie/OAuth |
| 本地任务 | 会话页（本地模式）| **浏览器主进程当网关**：`codex-app-server`(XPC) ↔ 主进程走回环 socket，主进程经 NetworkService 发 HTTPS | `queries → audit/checks → responses(SSE) → audit/turns/finalize → billing/close` | PoP 设备签名（`x-tabbit-pop-*`）+ 600s JWT |
| 侧边面板宿主 | 浏览器右侧面板 | Chromium 内建 | `chrome://glic/` WebUI（Gemini in Chrome 壳）内嵌 `<webview src="web.tabbit.com/panel/{session}">` | — |

要点 [实测]：
- 侧边面板不是自研 WebUI，直接复用 Chromium Glic 的侧边栏容器，面板内容是远程 web 应用（`surface: panel`）；会话标签页是同一应用的另一 surface（`surface: session`）。
- 本地任务模型请求**不经 codex 直连供应商**，统一走 Tabbit 后端 `/api/v1/local-agent-runtime/responses`（OpenAI Responses API 格式），因此后端可做审计、计费、模型路由。
- 前端 bundle 不在应用包内（资源在 cdn.tabbit.com），Chromium 内建服务（uma / variations / update / sync）全部回宿到 Tabbit 域 [抓取分析]。

## 2. 发送链路：composer UI → `runs.input_payload`

### 2.1 固定字段 [实测]

```json
{
  "task_name": "chat",
  "content": "用户文本（含 chip 的文字形式）",
  "parent_message_id": null,
  "selected_model": "自动 | 默认 | <模型名>",
  "references": [],
  "metadatas": { "html_content": "<p>…含 mention/skill 节点…</p>" },
  "page_info_list": [],
  "is_mobile": false,
  "agent_mode": true,
  "moa": 1,
  "audit_reply_policy": "reply_v1",
  "thinking": "low"            // 仅显式选模型时出现
}
```

响应：`{run_id, room_id, status:"QUEUED", agent_context_version, selected_model_key:"mdl_…", selected_model}`。

### 2.2 模式三态 [实测]

| UI（composer 副标题 / 按钮 aria-pressed） | `agent_mode` | `selected_model` | `agent_context_version` | `selected_model_key` | 备注 |
|---|---|---|---|---|---|
| 对话「问答搜索，快速浏览或跳转网页」 | `false` | `"默认"` | `null` | `null` | 模型由服务端路由，UI 不给选模型 |
| 云端任务「云端执行，查资料、写文档、操作浏览器」 | `true` | `"自动"` 或具体模型 | `3` | `mdl_…` | 新对话沿用上次模式 |
| 本地任务 | 不走 `runs`，走 §5 | — | — | — | 旧云端会话锁定模式（对话/本地按钮 disabled） |

### 2.3 模型选择（云端任务）[实测]

UI 下拉「切换模型」：**自动**（限时 1 折）/ LongCat-EVA / LongCat-NaVigator-Canary / Kimi-K3.1-Pro（高·专业版）/ MiniMax-M4（低·专业版）/ DeepSeek-V4.1-Flash（低）。

| UI 选择 | `selected_model` | `thinking` | 响应 `selected_model_key` |
|---|---|---|---|
| 自动 | `"自动"` | 不带 | `mdl_cc06…`（路由器） |
| DeepSeek-V4.1-Flash · 低 | `"DeepSeek-V4.1-Flash"` | `"low"` | `mdl_324f…` |

模型目录来自网关 `GET /proxy/v1/model_config/models`，请求带 `x-tabbit-catalog-revision / -etag` [抓取分析]。

### 2.4 @ 引用 [实测]

UI：键入 `@` 或点「妙招」按钮打开 `home-reference-surface`（四个 tab：所有 / 标签页 / 收藏 / 妙招）。标签页 tab 列出「所有已打开标签页 (N)」、标签页组、单标签页；另有 上传本地文件 / 选择本地文件夹 / 连接器。

| 选中项 | composer 呈现 | `content` | `metadatas.html_content` | `references` |
|---|---|---|---|---|
| 所有已打开标签页 (6) | 胶囊「所有已打开标签页 (6)」 | `@所有已打开标签页 (6) 文本` | `<tab-mention-node data-id="mention-…" data-reference='{"id":"all-tabs","type":"all-tabs","title":"所有已打开标签页 (6)"}'>` | 6 × `{type:"webpage", title, content:<整页 markdown 全文>, metadata:{path:url}}` |
| 单个标签页 | 同上，单条 | — | `data-reference='{"type":"tab"…}'` | 1 × webpage |

关键结论：**页面内容由客户端抽成 markdown 内联发送**（含 Tabbit 自家页面全文，体积可达数十 KB），服务端不再抓取；`page_info_list` 在会话标签页 surface 下恒为空。

`references[].type` 全集 [静态]：`image / dom / chat-selected-text / web-selected-text / webpage-history-summary / document / webpage / bookmark / current-webpage / past-chat / folder-mount`。

### 2.5 妙招 chip [实测]

UI：@ 菜单「妙招」tab 列出内置「总结 / 润色 / 解释」与任务型「生成网页 / 生成PPT / 网页脚本 / 生成Excel / 生成PDF / 在线表格 / 在线文档 / 生成任务妙招 / 生成Word / B站内容研究 / 深度研究 / 金融市场分析 / 生成图片 / AI卡片生成 …」，底部提示「当前域名不可运行」（按 `url_patterns` 做域名门控）。

点选「生成网页」后：

- composer 插入 `<span contenteditable=false data-chip-type="skill" data-slash-skill="true" data-skill-kind="generation" data-generation-skill-type="web-page">生成网页</span>`，**模式自动切到云端任务**；
- 发送时新增 `input_payload.slash_skill_ids: ["777441"]`，`html_content` 内为 `<tab-skill-node data-skill-id="777441" data-skill-type="2" data-category="4" data-slash-skill-resource-type="runtime_skill" data-skill-resource-id="777441" data-skill-version-id="851477" data-skill-kind="generation" data-generation-skill-type="web-page" data-agent-mode="true">`；
- 产物出现在 UI「生成的文件」卡片：`artifacts/hello-world.html`，提供 发布为网页 / 新标签页打开 / 下载。

`task_name` 枚举 [静态]：`chat / ai-card / script / image_generation / web_gen / gen / parallel_best_of_all / parallel_comparison`；实测妙招运行仍为 `chat`。

## 3. 选中 chip（划词）[实测]

- **UI**：2.0.45 划词后**不再弹出浮动 chip**，选中文本自动作为「引用块」挂进侧边面板 composer（带引用图标，可「取消引用」），面板同时自动挂上当前标签页引用（显示页面标题）。面板宿主是 `chrome://glic/` WebUI，内嵌 `<webview src="web.tabbit.com/panel/{sessionId}">`。
- **实现**：无自研 content script，复用 Chromium Glic 划词体系——`selection_overlay_controller.cc` + untrusted WebUI overlay（`glic.selection.SelectionOverlayPageHandler`）；受 `glicSelectionFeatureEnabled`、站点例外 `GlicSelectionDefaultBlockedSites` 控制；bundle 仍保留整页截图能力（`kGlicSelectionOverlayFullSizeScreenshot`，截图经脱敏）。
- **发送载荷**（面板 surface）：
  - `content`: 用户文本（选区不进 content）
  - `metadatas.selected_text`: `{id:"web-selected-text", type:"web-selected-text", title:<选区截断>, content:<选区全文>}`
  - `metadatas.current_webpage`: `{title, url}`
  - `references`: `[{type:"current-webpage", title, content:<整页 markdown>, metadata:{path}}, {type:"web-selected-text", title, content, metadata:{}}]`——**选区与整页同时发送**，模型既看局部又看全文
  - `entity`: `{key:<页面指纹>, extras:{type:"tab", url}}` 把消息绑定到当前标签页；会话标签页 surface 没有此字段
  - 面板 surface 下 `selected_model` 为数组 `["DeepSeek-V4.1-Flash"]`，会话标签页 surface 为字符串
  - `html_content` 只含 `<p>用户文本</p>`，选区引用不进 html
- 对话内二次引用选区时 `type` 为 `chat-selected-text` [静态]。

## 3.1 站点级上下文增强：B 站视频字幕 [实测]

**现象**：在 B 站视频页打开侧边面板提问，无需 @ 引用，AI 直接知道标题、UP 主、简介与视频内容。

**UI**：面板 composer 只显示「在页面划词，或截图提问」，不显示任何字幕/摘要胶囊——字幕是静默注入的。

**发送载荷**（面板 surface，对话模式）：`references[0] = {type:"current-webpage", metadata.path:<视频 URL>, content}`，其中 `content` 是拼接的 markdown：

```
# 📹 视频字幕
**视频标题:** …  **视频ID:** BV…  **平台:** bilibili.com/video
## 中文（中国） (zh-CN)
**[0:00 - 0:05]**  字幕行 …        ← 按语言分节、带时间轴
# 📄 页面内容
### 标题 …                              ← 通用 DOM → markdown（推荐视频、评论等）
```

即 **站点专用增强（视频字幕）+ 通用页面 markdown** 两段拼接，整段内联发送，服务端不接触 B 站。

**取数链路**（发送前 0.5s 内，mitm 抓到，按时间）：

| 时间 | 请求 | 发起方 | 说明 |
|---|---|---|---|
| -0.8s | `POST web.tabbit.com/panel/session` | 面板 webview | 为当前标签页建立/绑定面板会话 |
| -0.6s | `GET /api/v1/skill-management/skills/slash-list?page_url=<视频URL>` | 面板 webview | 拉取该域名可用妙招/连接器 |
| -0.5s | `GET api.bilibili.com/x/web-interface/view?bvid=…` | **B 站页面主世界** | 带 Cookie（登录态） |
| -0.4s | `GET api.bilibili.com/x/player/wbi/v2?aid&cid&…` | B 站页面主世界 | 返回 `subtitle.subtitles[].subtitle_url` |
| -0.3s | `GET aisubtitle.hdslb.com/bfs/subtitle/<hash>.json` | B 站页面主世界 | 跨站、不带 Cookie，取字幕正文 |
| 0 | `POST /api/v3/chat/rooms/{room}/runs` | 面板 webview | 字幕 markdown 已内联 |

**判定依据**：三条 B 站请求的 `origin=https://www.bilibili.com`、`sec-fetch-mode=cors`、`referer` 带登录后的 `vd_source` 参数，而播放器自身的 `wbi/v2` 请求 referer 不带该参数——说明是 Tabbit 注入到页面主世界的脚本（与 playbook 文档「`page.evaluate(FUNCTION)` 在页面主世界执行」一致），而非 Tabbit 后端或面板跨域抓取。页面 DOM 中无注入的 `<script>` 标签，脚本由浏览器进程直接注入执行。

**与妙招/连接器的关系**：本地 playbook `TabbitDance/skills/tabbit/playbooks/bilibili/webmcp.js` 的 `bilibili_get_video_context` 用的是同一数据源（`window.__INITIAL_STATE__.videoData` + `window.__playinfo__`，缺字幕时补调 `x/player/wbi/v2`），被动字幕注入可视为该 recipe 的「静默预执行」；同一套 playbook 还覆盖 `bilibili_export_subtitles`（导出 srt/vtt/json）、`bilibili_download_video`、`bilibili_extract_comments`，并按 `url_patterns` 做域名门控。

**登录态的影响**：未登录时 `__INITIAL_STATE__.videoData.subtitle.list[].subtitle_url` 为空、`__playinfo__.data.subtitle.subtitles` 为空，字幕取不到；登录后 `wbi/v2` 下发带 `auth_key` 的字幕 URL。

## 4. 云端任务回流：`join` SSE 事件与 `commands` [抓取分析]

`POST /api/v3/chat/rooms/{room}/join` → `text/event-stream`，信封 `{event_id, room_id, event_type, payload, created_at}`，一条流 22 种事件，按阶段：

| 阶段 | 事件 | 要点 |
|---|---|---|
| 快照 | `snapshot_begin` → `message_history` → `active_runs_snapshot` → `snapshot_end` | 重连时先拉历史，再续流 |
| run | `run_queued` → `run_started` → `run_completed` | `room_reset_required` 提示客户端重新 join |
| 用户消息 | `user_message_created` | 先 `provisional:true`，再 `chunk_type:"ready"` 换服务端 id（乐观 UI） |
| 助手消息 | `assistant_message_started` / `event_message_chunk` / `assistant_message_finished` | 主模型的 chunk 里只有工具调用 |
| 主模型工具 | `tool_started` / `tool_finished`，`tool_call_name:"agent_v2_subagent"` | 主模型唯一强制工具 |
| 子代理 | `agent_v2_task_started` → `agent_v2_control`(`agent_e2b_session_ready`: sandbox_id, ws_endpoint, mount_request_id) → `agent_v2_thinking` → `agent_v2_tool_calls`（`termination`）→ `agent_v2_streaming_content`（`execute_content`）→ `agent_v2_tool_finish` → `agent_v2_task_completed` | 子代理在 E2B 云沙箱运行 |
| 保活 | `channel_refresh_required`（约 60s） | 客户端带 `last_event_id` 重连 |

`POST .../runs/{run}/commands` 的 `command_type` 仅两种 [实测]：

- `agent_e2b_mount_ack`：`{client_command_id, command_type, payload:{mounts:[], error:"no local folder selected"}}`——前端确认沙箱挂载；未选本地文件夹时 `mounts` 为空并带 error。
- `agent_tool_result`：`{client_command_id, command_type, payload:{tool_call_id, data:{call_id, tool_name, success, content, page_info_list}}}`——前端代执行浏览器工具后回传。

实测前端注册的工具见 `show_widget`（渲染 UI 组件）；子代理发出的 `termination` 在前端未注册（`success:false, "Tool \"termination\" not registered in frontend"`），run 结束由服务端判定。命令在 run 结束后到达会返回 `409 Room run is not active`。**浏览器操作由前端代执行、结果经 commands 回传**，这是云端任务能操作用户本地浏览器的通道。

## 5. 本地任务

### 5.1 审批三档 → `permissionPreset` [实测]

UI（composer「审批策略」下拉）：项目读写「可读写项目内文件，修改项目外文件时由你审核」/ 智能审批「由 AI 审核权限，在发现潜在风险时由你审核」/ 完全访问「可不受限制地访问你电脑上的任何文件」。

| UI | `queries.permissionPreset` |
|---|---|
| 项目读写 | `project` |
| 智能审批 | `auto_review` |
| 完全访问 | `full_access` |

bundle 另有 `read_only / advanced` [静态]。

### 5.2 模型与推理强度 [实测]

UI 下拉「模型与推理强度」：页问分组 DeepSeek-V4.1-Flash-1017 / GLM-5.3-Flash / Kimi-K3.1-Pro / Kimi-K3 / DeepSeek-V4-Pro / GLM-5.3，均标「低」。

| UI | `queries.modelId` | `responses.model` | `responses.reasoning` |
|---|---|---|---|
| DeepSeek-V4.1-Flash-1017 · 低 | `deepseek-flash` | `deepseek-flash` | `{effort:"low"}` |
| GLM-5.3-Flash · 低 | `glm-5.3-flash` | `glm-5.3-flash` | `{effort:"low"}` |

推理档位枚举 [静态] `low / high / max`。

### 5.3 一次回合的接口序列 [实测]

1. `POST /api/v1/local-agent-runtime/queries`：`{sessionId:"local_…", threadId, inputId, auditTurnId, inputKind:"start", queryText, cwd:<项目目录>, modelId, permissionPreset, submissionState:"submitted"}` → 先 `accepted`，再以 `submissionState:"accepted", turnId` 重发一次。
2. `audit/checks`（输入审计，verdict allow）→ `GET audit/events?cursor=`（SSE，`event: audit`，按 `auditJobId` 分输入/输出/推理/工具四类审计，心跳 `: heartbeat`，60s 重连）。
3. `POST /api/v1/local-agent-runtime/responses`（§5.4）。
4. `audit/turns/{id}/finalize`、`billing/pending`（轮询）→ `billing/close`。

审计旁路不阻断：`verdict:"degraded", reasonCode:"provider_error"` 也放行 [抓取分析]。

### 5.4 `responses` 请求体结构 [实测]

- 顶层：`model, input[], tools[], reasoning:{effort}, include:["reasoning.encrypted_content"], stream:true, store:false, parallel_tool_calls:true, tool_choice:"auto", prompt_cache_key(=threadId), tabbit_audit{auditTurnId, queryContext{inputId, sessionId, threadId, turnId}, reasoningVisibility:"full", requestKind:"turn"}, tabbit_usage{runtimeId, taskId, threadId, turnId}`。
- `input[0]`：role `developer` 的基础系统提示词，17,838 字符，14 个标题（Personality / Writing style / Technical communication / Working with the user / Intermediate commentary / Final answer / Formatting rules / Visualizations / Rules for getting work done / File editing constraints / Autonomy and persistence / Destructive Actions / Using skills …），开头 `You are Tabbit, an agent in a desktop browser…`；与 rollout `base_instructions` 逐字节相同。
- 其后 developer 消息：Workspace Dependencies（`mcp__tabbit_workspace`）、`<skills_instructions>`（8 个内置 skill）、`<permissions instructions>`（`sandbox_mode: danger-full-access`、approval `never`）、多代理团队说明（4 并发槽位）[抓取分析]。
- `tools`（15）：`exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, request_user_input, request_permissions, apply_patch(custom), view_image, collaboration(namespace), mcp__tabbit_workspace(namespace), get_goal, create_goal, update_goal, web_search`。
- 请求头：`accept: text/event-stream`、`x-client-request-id`(=threadId)、`x-tabbit-pop-timestamp / -jti / -signature`、`x-tabbit-catalog-revision / -etag`。
- 响应 SSE（GLM 200 实测）：标准 Responses 事件 `response.created → response.in_progress → response.output_item.added → response.content_part.added → response.output_text.delta → response.output_text.done → response.content_part.done → response.output_item.done → response.completed`。供应商限速时 `429 {"error":{"code":"upstream_rate_limited"}}`，UI 提示「已达到模型的请求速率上限，请发送“继续”」。

### 5.5 本地 rollout

`~/Library/Application Support/Tabbit Browser/LocalAgent/data/sessions/<date>/rollout-*.jsonl`：Codex 会话日志，`session_meta{model_provider:"tabbit-local", cli_version:"0.170.0", originator:"tabbit_browser", cwd}`，含完整 `base_instructions` 与逐轮事件 [抓取分析]。

## 6. 管理类页面 [实测]

| 页面 | URL | UI | 接口 |
|---|---|---|---|
| 定时任务 | `web.tabbit.com/scheduled-tasks` | 全部/生效中/已暂停计数；创建表单：任务名称*、任务详情*（0/5000，可「从妙招导入」）、执行时间（每周 周一~周五 10:00-10:30，可添加时段）、结束时间（按执行次数）；说明「任务将通过页问浏览器执行，在任务模式下运行，同一时间多个任务依次执行」 | `GET /api/v0/schedule-task/list`（创建接口未实测，bundle 有 `schedule_execution_id` 回填到消息载荷） |
| AI 资产 | `web.tabbit.com/tabbit-space` | 文件 / 个性化资产 / 自定义主题 / AI 卡片 / AI 看板；AI 卡片可上传 | 见草稿 §1.9 |
| 妙招广场 | `web.tabbit.com/plaza/skills/{id}` | SKILL.md 原文展示（name/title/description/when_to_use/url_patterns/allowed_tools + Workflow）、安装数、适用网站 `*.bilibili.com*` | `GET /api/v1/skill-management/skills/slash-list`、`/api/v1/prompts/plaza/recommend` |
| 连接器 | @ 菜单 | 「连接器」tab + `personal-authorization` | `GET /api/v1/connectors`（高频轮询）、`/connectors/catalog`、`/connectors/{id}/personal-authorization` |
| 配额 | composer 底部「剩余 19.69%」 | — | `GET /api/commerce/quota/v1/usage` |
| 「页问」工具栏按钮 | 主工具栏右侧 | 实为 Chromium 应用菜单（「您的 Tabbit」、10 借用量、设为默认浏览器…），AI 入口只有「全部对话」「妙招」两项 | — |
| 地址栏搜索 | omnibox | 默认引擎 Microsoft Bing，无 AI 路由入口（1.x 的双路由已收敛进面板对话模式） | `GET www.bing.com/osjson.aspx?query=…&language=zh-CN`（标准建议） |

## 7. 对本项目的启示（详见 [08](08-对本项目的启示.md)）

1. **引用即上下文**：Tabbit 把「@ 标签页」做成客户端抽取 markdown 内联，而不是让模型自己去读页面——简单、可审计、体积可控；我们的 browser-adapter 可对应提供「页面 → markdown」原子 API，并在 UI 上显示引用体积。
2. **chip/胶囊即结构化节点**：mention / skill 在 `html_content` 里保留 `data-*` 属性，服务端据此解析，而 `content` 仍保留可读文本——双轨（展示用 html_content、模型用 content+references）值得借鉴。
3. **本地任务仍走自家网关**：审计、计费、模型目录、PoP 签名全在后端可控；我们是纯 BYOK + 纯本地，对应能力要放在本地（本地审计日志、本地用量统计），并明确不复刻签名鉴权与计费链。
4. **审批三档映射到一个 `permissionPreset` 字符串**：与 ADR 0005 的「对话 / 本机」双模式 + 终点动作门同构；可参考其命名（`project / auto_review / full_access`）设计我们的本机模式子档位。
5. **站点级上下文增强是“客户端预取 + 内联”而非服务端抓取**：B 站字幕走页面主世界、复用用户登录态调站点自身接口（view → wbi/v2 → 字幕 json），格式化成 markdown 后作为 `current-webpage` 引用的一部分内联发送；本地不存 Cookie、服务端不碰第三方站点。我们的 browser-adapter 可对应设计「站点 recipe」机制：按域名注册提取函数，在 Agent 侧执行 Playwright `page.evaluate`，输出统一 markdown，再与通用 DOM → markdown 拼接。

## 8. 待补实测

- 云端任务中前端代执行的浏览器工具完整清单（目前只观察到 `show_widget`；「列出所有页面」等步骤未以 `tool_started` 形式出现）
- 定时任务创建/执行链路、AI 资产上传/卡片生成、分享与 HTML 发布接口
- 图片引用（`inline_base64 / cos_signed_url`）、文件/文件夹引用（`folder-mount`）与 `mounts` 非空时的载荷
- Alt+Space 快捷框、智能截图（若 2.0.45 仍保留）
- 1.23/1.24 基线里「双路由搜索」「深度研究/PPT 模板」在 2.0 的落点

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-07 | 初版：CDP + mitmproxy 实测 composer 各入口（模式/模型/@ 引用/妙招 chip）、本地任务审批与模型档位、`responses` 结构与 SSE、定时任务页；合并两份离线分析（端点 schema、join 事件全集、系统提示词、chip 静态线索） |
| 2026-12-07 | 补实测：选中 chip（面板引用块 + `selected_text`/`current_webpage`/`entity` 载荷）、`commands` 两种载荷、`show_widget` 工具、「页问」菜单、地址栏路由 |
| 2026-12-07 | 补实测 §3.1：B 站视频字幕感知链路（页面主世界调 view/wbi/v2/字幕 json → 「📹 视频字幕」markdown 内联） |
