# 引用内联与站点 recipe（ExecPlan）

- 状态：待验收（2026-12-08 归档；已提交 `df9114f`，CR 已复审，仅剩下列验收）
- 剩余验收：
  - Electron 内手测：面板输入 `@` 选标签页发送后，会话日志里的用户消息含该页 markdown
  - Electron 内手测：B 站视频页划词后提问，引用块含字幕
  - 解除条件：两项手测通过并把结论写进「进度」后，状态改为「已完成」
- 日期：2026-12-07
- 依据：[Tabbit 10 · UI 到接口映射](../../research/tabbit/10-AI功能UI到接口映射.md) §2.4、§3、§3.1；[08 启示](../../research/tabbit/08-对本项目的启示.md) §5.8
- 约束：纯本地（无服务端抓取）、`apps/desktop` 不依赖 Playwright（ADR 0003）、模型可见内容必须进会话日志

## 目标

三项对齐 Tabbit 的实现：

1. **引用内联**：composer 里的 @ 标签页引用、划词引用在发送前由 Agent 侧把页面抽成 markdown，随用户消息内联进模型上下文；Agent 不需要再自己去读页面。
2. **两层页面上下文**：browser-adapter 提供「通用 DOM → markdown」抽取 + 按域名注册的站点 recipe；首个 recipe 是 B 站视频字幕（页面主世界读 `__INITIAL_STATE__` / `__playinfo__`，缺字幕时调站点接口）。
3. **消息双轨**：消息同时带可读 `text` 与结构化 `htmlContent`（引用 chip 保留 `data-*`）；`text` 给人读、`htmlContent` 给回放还原 chip、`references` 给模型。

## 非目标

- 不做云端抓取、不做「当前页自动挂 chip」、不做引用体积展示（后续）。
- 不改 `page_read` 工具语义。

## 设计

- `packages/browser-adapter/src/page-context.ts`
  - `extractPageContext(page, { maxChars })` → `{ url, title, markdown, recipe? }`
  - 通用抽取：`page.evaluate` 运行自包含函数 `domToMarkdown(maxChars)`（不依赖外部作用域），按 `article → main → body` 选根，输出标题/段落/列表/链接/代码/表格/引用，跳过 `nav/aside/script/style/noscript/footer`，超限截断。
  - 站点 recipe：`SiteRecipe { id, matches(url), enrich(page, base) → string | null }`，`SITE_RECIPES` 内置列表 + `siteRecipeFor(url)`；匹配时把 recipe 的 markdown 前置到通用正文之前。
  - bilibili recipe：`bilibili.com/video` 匹配；读 `window.__INITIAL_STATE__.videoData`（title/owner/desc/bvid）与 `window.__playinfo__.data.subtitle.subtitles`，为空时在页面内 `fetch(api.bilibili.com/x/player/wbi/v2)`；取到字幕 URL 后 `fetch` 字幕 JSON，格式化为「# 📹 视频字幕」+ 元数据 + 分语言带时间轴字幕行。
- `packages/agent-core/src/protocol.ts`
  - `AgentReference = { type: "webpage"; tabId; title; url } | { type: "selection"; tabId; title; url; text }`
  - `AgentPrompt.references?: AgentReference[]`、`AgentPrompt.htmlContent?: string`
- `packages/agent-core/src/references.ts`
  - `resolveReferences(adapter, references)`：webpage → `extractPageContext`；selection → 选中文字 + 同一标签页的页面 markdown（与 Tabbit 一致，两条）
  - `renderReferences(resolved)`：生成追加到用户消息末尾的引用块
- worker：`prompt` 到达后先 `resolveReferences`，把渲染结果追加到 `promptText`，再 `session.prompt`；页面不可用时在该条引用处写明「页面不可用」，不中断任务。
- 新工具 `page_markdown`（读页面 markdown，含 recipe），加入 `BROWSER_TOOL_NAMES` 与 `CHAT_TOOL_NAMES`。
- desktop
  - `shared/ipc.ts`：`PromptReference` 类型、`prompt()` 选项加 `references` / `htmlContent`
  - `main/prompt-references.ts`：IPC 边界校验（数量 ≤ 10、字符串长度上限、类型枚举）
  - `main/index.ts` / `main/agent.ts`：校验后透传；任务记录保存 `htmlContent`
  - renderer
    - `Composer`：新增 `ReferenceChipNode`（页面引用 chip，显示标题 + 可删除），`ComposerSegment` 加 `reference`；`segmentsHtml()` 生成结构化 HTML；`ComposerHandle.insertReference()`；`ComposerQuote` 增加 `url` / `tabId`
    - `AgentPanel`：`@` 键打开标签页选择浮层（列出已打开标签页，支持「所有已打开标签页」）；发送时把 `reference` 与 `quote` 段组装为 `references`

## 验收

- `pnpm lint`、`pnpm typecheck`、`pnpm test` 全绿
- 新增 `tools/page-context.test.mjs`：通用抽取结果拼接、bilibili 字幕格式化、`resolveReferences` 在页面不可用时的降级、`renderReferences` 输出、IPC 边界校验
- 手测：面板输入 `@` 选标签页发送，Agent 日志里用户消息含该页 markdown；B 站视频页划词后提问，引用块含字幕

## 进度

- [x] browser-adapter `page-context.ts`（通用抽取已在真实页面验证输出；bilibili recipe 已单测格式化与匹配）
- [x] agent-core 协议 + `references.ts` + worker + `page_markdown`
- [x] desktop main / ipc
- [x] renderer composer chip + `@` 选择器 + 发送组装
- [x] 测试与检查（`tools/page-context.test.mjs` 11 项；`pnpm lint` / `pnpm typecheck` / `pnpm test` 113 项全绿）
- [x] 文档回写（ARCHITECTURE「References」、08 §5.8）和 CR 复审
- [ ] 手测：Electron 内 `@` 选标签页发送后，会话日志里的用户消息含该页 markdown；B 站视频页划词后提问，引用块含字幕

已知局限：引用体积尚未在输入器显示；回放尚未从 `htmlContent` 还原引用 chip（当前仅保留数据）；`@` 在正文中间输入也会触发选择器，Escape 可取消。

## CR 记录（2026-12-07）

- 第一轮（子代理，只评审）：2 项阻塞——`ReferenceChipNode` 未注册进 Lexical `nodes`（插入即崩）、`@` 触发条件排除 `shiftKey`（Shift+2 布局永不触发）；非阻塞——`pageFor`/`extractPageContext` 异常未捕获、字面 `@` 无法输入、`tabPicker` 无外部点击关闭/异步竞态、同 tab 多 selection 去重、`htmlContent` 仅限长。
- 修复：三项（节点注册、允许 Shift、异常降级 + 补测试）。修复后 `pnpm lint` / `pnpm typecheck` 通过，`pnpm test` 114/114。
- 复审（子代理）：无阻塞；剩余建议（异步 `tabs.list()` 竞态、降级原因区分、chip 标题截断）记入已知局限。
- 手测（Electron 内 `@` 选标签页、B 站划词）尚未执行。
