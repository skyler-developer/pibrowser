# 0024. 对话模式单工具 browser（action 白名单）

- 状态：已采纳
- 日期：2026-12-12
- 关联：取代 [ADR 0005](0005-mode-based-permissions.md) 中"chat = 一组原子 page_* 工具"的形态（0005 的读+导航权限边界不变）

## 背景

对话模式（chat）此前注册 11 个原子工具（`list_tabs`、`page_goto`、`page_click_link`、`page_scroll`、`page_scroll_into_view`、`page_inner_text`、`page_read`、`page_markdown`、`page_wait_for`、`page_screenshot`、`page_evaluate`，另加 pi 内建 `read`）。边界由"注册了哪些工具"构成——写操作（fill/press/click 非链接）没有对应工具，模型在协议层无法表达。

用户提出合并动机：原子工具逐个调用轮次开销大，单入口 + 一段参数更顺；同时保留白名单式边界，不引入 `browser_js` 式的任意 JS 执行。

## 决策

chat 模式收敛为**单一 `browser` 工具**，其 `action` 参数的枚举即白名单本身：

`list_tabs` / `goto` / `click_link` / `scroll` / `scroll_into_view` / `inner_text` / `read` / `markdown` / `wait_for` / `screenshot`

外加 pi 内建 `read`（网络日志，ADR 0008 不变；由 `chat-read-guard` 限定只能打开窗口的网络与控制台日志目录）。

边界语义不变：仍只读 + 导航 + 跟链。**`page_evaluate` 不进白名单**——任意 JS 求值不能在"工具集即权限"模型里保留，这是 chat 收敛为单工具时唯一被移除的能力（它此前也是 prompt 级约束，非沙箱）。执行环境也不是本机模式的 Playwright REPL：每个 action 走既有 BrowserAdapter 路径，无回执、无 request_id、无任务专属标签页/认领机制。

被删除的 `BROWSER_TOOL_NAMES` 超集（本机模式从未使用的镜像工具）随本次清理一并移除。

## 后果

- 权限边界依旧可机械验证：schema 的 `enum` 就是白名单，非法 action 在参数校验层被拒。
- 模型上下文里少 10 个工具定义，调用更紧凑；工具描述与 `CHAT_PROMPT` 同步改为 action 语义。
- 渲染层为 `browser` 增加标签/图标/分类；旧 `page_*` 标签保留用于磁盘旧会话的历史回放。
- 旧会话文件中的原子工具调用记录仍可回放显示（渲染层映射保留），但新会话不再出现这些工具名。
- 后续若 chat 需要新能力，改 `ACTIONS` 枚举 + 工具描述 + `CHAT_PROMPT` 三处同步。

## 验证

- `tools/browser-tools.test.mjs`：扩展页守卫（导航前后、frame、已打开）、必填参数与未知 action 拒绝、`list_tabs` 结构化输出。
- `apps/desktop/verify/task-browser.cjs`：chat 模式工具集断言更新为 `["browser", "read"]`。
- `pnpm test`（155 过）/ `pnpm typecheck` / `pnpm lint` 全绿。
