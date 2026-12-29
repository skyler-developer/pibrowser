# 0038. Agent 页内光标与动作标签：宿主经隔离世界注入的覆盖层

- 状态：已确认并实施（2026-12-22 用户要求对齐 ego-lite 的 Agent cursor + action label；PRD §10 第 76 项）
- 日期：2026-12-22
- 关联：[ADR 0018](0018-local-mode-repl.md)（本机 REPL 与任务页作用域）、[ADR 0021](0021-tab-inventory-and-claim.md)（认领页始终是用户的页面）、[ADR 0035](0035-task-page-raw-cdp-session.md)（页面会话的 CDP 路由）、PRD §10 第 55 项（Agent 操作中的标记；2026-12-28 起为悬停提示与任务标签页圆点呼吸）

## 背景

本机模式的 Agent 在任务页、认领页和借入的原标签页上点击、滚动、拖拽、输入时，用户在网页内部看不到任何「Agent 正在何处做什么」的指示；现有反馈只有标签页上的悬停提示与任务标签页圆点呼吸（PRD §10 第 55 项；2026-12-28 起，原标签条扫光已取消），它们说明的是「哪个标签页正在被操作」，不是页面上的哪一点。ego-lite 的 `ego-browser` 要求每个指针动作带 3–6 词的 `label`，「it is shown next to the Agent cursor」——光标由其内核绘制，用户在网页里直接看到 Agent 的指针和意图。

PIB 是 Electron 壳，没有内核绘制能力；可选的实现路径有三条：

| 路径 | 结论 |
|---|---|
| 壳层叠一个透明的原生 `WebContentsView` | `WebContentsView` 没有忽略鼠标事件的接口，会截走用户在光标处的点击；排除 |
| Agent 在 REPL 里用 `page.evaluate` 往页面主世界注入 | 由模型控制的代码绘制产品 UI，页面脚本可改写、受页面 CSP 约束；违反「壳与 Agent 解耦」；排除 |
| 宿主用 `executeJavaScriptInIsolatedWorld` 在页面隔离世界里安装覆盖层 | 与 `readSource` 读原标签页（world 1001）同一机制；不受页面 CSP 约束；closed shadow root 让页面样式与脚本够不到内部；采用 |

## 决策

1. **覆盖层归壳，Agent 只上报意图。** 宿主（`TaskBrowser`）本来就经手页面会话的每一条 CDP 命令，`Input.dispatchMouseEvent` / `dispatchKeyEvent` / `insertText` 等自带视口 CSS 像素坐标，宿主直接据此驱动光标；Playwright 的 locator、mouse、keyboard 动作因此全部覆盖，模型不需要、也不能伪造坐标。
2. **标签是元数据，走同一 transport。** REPL 的 `page.mouse.*` 接受 ego 式 `{ label }`，标签随该次调用产生的输入命令一起发送。注入函数 `agentLabel(text)` 也覆盖 locator 等动作，worker 将标签附在下一条 `Input.*` 命令上，由宿主在该手势内延续。标签不进任务记录与回执，长度上限 120 字符，只描述紧接着的一个动作，一次 `browser_js` 运行结束即清空。
3. **标签与动词。** 模型给的标签被下一条输入命令消费，并在该手势内保持（点击 = 移动 + 按下 + 释放，模型的话描述整个点击）；没有标签的手势按类型显示动词（点击 / 滚动 / 拖拽 / 输入，按键显示键名），手势之间的移动不显示文字。动词用 `t(zh, en)`，随壳层 UI 语言。
4. **绘制。** 覆盖层是页面 DOM 中一个 `popover="manual"` 的宿主元素（top layer，压过页面内容与 `z-index`），内为 closed shadow root：强调蓝白描边的箭头光标、按下时 240ms 的单次涟漪、深色玻璃 chip 显示标签；`pointer-events: none`，不进焦点序列，不改变页面布局。位移 120ms、出现 160ms、消失 120ms；`prefers-reduced-motion: reduce` 时无过渡与涟漪。键盘与输入类动作没有坐标，光标落在页面当前聚焦元素的右端（隔离世界与主世界共享 DOM），没有聚焦元素时沿用上一次指针位置。
5. **生命周期。** 最后一次动作 1.6s 后自动淡出；轮次结束、停止、任务结束、认领归还、原标签页收回时立即淡出。按页面串行排队注入，队列超过 16 条时丢弃最早的移动事件；页面导航后覆盖层随文档消失，下一次动作重新安装。
6. **注入方式。** `TaskBrowser` 保持只做类型导入 Electron（单测直接加载它），`AgentCursor` 由 `agent.ts` 在构造 `TaskBrowser` 时注入，测试用无操作的默认值。

## 后果

- 用户在网页里直接看到 Agent 的指针和动作，与标签条上的「Agent 使用中」提示互补；BYOK 下不增加模型成本（标签是可选的，只在动作目的不从页面可辨时才建议模型写）。
- 页面脚本能察觉 DOM 中多了一个 `[data-pibrowser-agent-cursor]` 节点（与 Chrome 扩展内容脚本注入节点同级的一类信号），但读不到 shadow root 内部与标签文字；反爬站点可能把它当作自动化信号，这是 Electron 壳相对 ego-lite 内核绘制的已知差距。
- 页面可以移除该节点，或在它之后打开 `<dialog>`：每一次动作都会重新挂载并重新置顶（top layer 按加入顺序叠放），所以光标只在两次动作之间可能被后打开的模态层盖住。
- 跨进程 iframe 上的动作同样落位（坐标是视口像素，覆盖层在主框架），但 iframe 内部没有独立光标。
- `agentLabel` 是 worker 里的单个待发槽位。脚本并行调用 locator 时，标签落在最先发出输入的页面。要为每个 locator 动作命名，先设置标签，再按顺序等待动作完成。并行的 `page.mouse.*` 调用可各自传入 `{ label }`。
- 对话模式没有指针动作，不受影响；外部 Agent 经 CLI 使用同一 REPL，光标与 `agentLabel` 同样可用。

## 验证

- `tools/agent-cursor.test.mjs`：输入命令分类、标签规范化、标签粘滞与动词回退。
- `verify/task-browser.cjs` 的 `cursor-mode`：原标签页上带 `{ label }` 的 `page.mouse.click` 之后，隔离世界里的光标状态为可见、坐标与点击位置一致、标签为模型文字；`agentLabel` + `locator.fill` 之后标签为模型文字且类型为输入；页面主世界读不到 shadow root；轮次结束后光标隐藏。
- 未自动化：浅色 / 深色页面与减少动态效果的人工复核（见执行计划 §8）。
