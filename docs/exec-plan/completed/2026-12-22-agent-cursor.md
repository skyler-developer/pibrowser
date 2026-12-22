# ExecPlan：Agent 页内光标 + 动作标签（ego-lite 对齐）

- 状态：待验收（归档 2026-12-23；阶段 A–F 已落码并随 c5daf52 入库，单测、`pnpm typecheck` / `lint` / `test` 与 `verify:task-browser` 已过，仅剩下列人工复核）
- 剩余验收：① 浅色 / 深色网页与减少动态效果下的人工复核（§6 E、§8）；② 真实窗口补验无标签动作的动词回退、键盘动作落在聚焦元素旁、拖拽 / 滚动 / 触摸、任务页与认领页作用域、Stop 中断时隐藏、页面后开 `<dialog>` 的层叠顺序（§8 未覆盖项）
- 解除条件：上述验收通过并回写本计划 §8 / §11 与 [UI 对齐矩阵](../../reference/ui-parity-matrix.md) 后，状态改为「已完成」
- 创建：2026-12-22
- 对应里程碑：M1 MVP（Agent 执行过程可视化，PRD §5.3 P0「执行过程可视化：步骤流、当前标签页高亮、失败原因」）

## 1. 目标（Goal）

本机模式的 Agent 在任务页、认领页和借入的原标签页上执行指针 / 键盘动作时，页面上出现一枚带动作标签的 Agent 光标：
用户在网页里直接看到「Agent 此刻点在哪里、在做什么」，与标签条上的扫过光带（PRD §10 第 55 项）互为补充。
形态对齐 ego-lite 的 Agent cursor + action label（指针动作带 3–6 词 `label`，显示在 Agent 光标旁）。

## 2. 范围（Scope）

- 做：
  - 宿主（`apps/desktop/src/main/task-browser.ts`）在转发页面会话的 `Input.*` CDP 命令时读取坐标与类型，驱动页面内的光标覆盖层；
  - 覆盖层由宿主经 `webContents.executeJavaScriptInIsolatedWorld` 注入隔离世界（closed shadow root + top-layer `popover`），`pointer-events: none`，不受页面 CSP 影响，不进入壳层 React；
  - 标签来源两层：无标签时按动作类型显示动词（点击 / 滚动 / 拖拽 / 输入 / 按键名），有标签时显示模型给的文字；
  - Agent 侧（`packages/agent-core/src/browser-repl-worker.ts`）：`page.mouse.*` 的 `click / move / down / up` 接受 `{ label }`，`wheel` 接受第三个参数 `{ label }`；新增注入函数 `agentLabel(text)` 为紧接着的任意指针 / 键盘动作（含 locator 动作）设置标签；标签随对应的 `Input.*` 命令送达宿主；
  - 键盘 / 输入类动作的光标位置取页面当前聚焦元素（隔离世界与主世界共享 DOM），没有聚焦元素时沿用上一次指针位置；
  - 任务释放页面（轮次结束、停止、认领归还、原标签页收回、任务结束）时覆盖层淡出；最后一次动作 1.6s 后自动淡出；
  - 动效遵守 DESIGN §8：位移 120ms、按压 240ms 单次涟漪、减少动态效果时静态；浅色 / 深色页面均以深色玻璃 chip 保证可读；
  - `verify/task-browser.cjs` 增加断言；`tools/agent-cursor.test.mjs` 覆盖事件分类与标签状态机；
  - 文档：ADR 0038、PRD §5.3 / §10 第 76 项、源码地图、DESIGN §7.11、交互规范 §4.2 / §8、外部 Agent CLI 参考。
- 不做：
  - 不做跨进程 iframe 内部的独立光标（覆盖层在主框架，坐标是视口 CSS 像素，iframe 上的动作同样落位）；
  - 不在壳层新增原生视图（`WebContentsView` 无法点击穿透）；
  - 不改对话模式（只读，无指针动作）；
  - 不改 CLI 协议与 Skill 文档之外的外部契约；不把标签写入任务记录或回执；
  - 不处理 `page.touchscreen.*` 之外的触摸手势，不做「跟随 Agent 切换标签页」。

## 3. 背景（Context）

- ego-lite 的形态：`ego-browser` 要求指针动作带 `label`（3–6 词），「it is shown next to the Agent cursor」；其浏览器本体闭源，光标由内核绘制。依据见 `package/ego-browser/skill-body/SKILL.md`（本机 ego-lite 仓库）与 [Browser Use 实现对比](../../research/browser-use-codex-ego-lite.md)。
- PIB 现状：任务正在操作的标签页在标签条上以软强调光带扫过（PRD §10 第 55 项，DESIGN §7.9），页面内部没有任何指示。
- 现有机制：`TaskBrowser.dispatch` 对页面会话的每条 CDP 命令都经 `webContents.debugger.sendCommand` 转发（含 Playwright 的 `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` / `Input.insertText`），坐标是视口 CSS 像素；`readSource` 已用 `executeJavaScriptInIsolatedWorld(1001)` 在隔离世界读页面；REPL 的 `transport.send` 看得到 Playwright 发出的每条命令，`hostCommand` 以负 id 在同一 transport 上发送 `PI_BROWSER.*` 命令。
- Playwright 1.65.1 的 `Mouse.*` 把 options 展开进 channel 参数，客户端校验只遍历 schema 已知字段，未知键不报错（已核对 `coreBundle.js` 的 `validate`）。

## 4. 约束（Constraints）

- 壳与 Agent 解耦：覆盖层是宿主 UI，Agent 只上报「标签」这一意图；坐标来自宿主已经经手的 CDP 流量，不要求模型报告坐标。
- 不扩大 Agent 权限：光标标签是展示元数据，不作为参数传给页面；标签长度上限 120 字符，超长截断。
- 页面可见性：覆盖层是页面 DOM 里的一个节点（页面脚本能看到该节点存在，但 closed shadow root 内部与标签文字不可读）；这是 Electron 壳相对 ego-lite 内核绘制的已知差距，记入 ADR。
- 覆盖层不拦截输入、不改变页面布局（`position: fixed` + `pointer-events: none`），不进入页面焦点序列。
- 用户可见文字走 `t(zh, en)`（`main/ui-text.ts`）。
- 减少动态效果：`prefers-reduced-motion: reduce` 时无位移过渡与涟漪动画。
- 工作区有其他任务的未提交改动（含 `area-capture` WIP），本任务只改自己的文件与 hunk。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 宿主纯逻辑：`Input.*` → 光标事件分类、标签状态机（Electron 无关） | `apps/desktop/src/main/agent-cursor-event.ts`、`tools/agent-cursor.test.mjs` |
| B | 页面覆盖层脚本（隔离世界）：安装 / 更新 / 隐藏 / 状态读取 | `apps/desktop/src/main/agent-cursor-script.js` |
| C | 宿主 glue：按 webContents 排队注入、节流、隐藏；`TaskBrowser` 挂钩（`Input.*`、跨运行标签清理、释放路径），光标实现由 `agent.ts` 构造时注入（`CursorInput`，测试默认无操作） | `apps/desktop/src/main/agent-cursor.ts`、`agent-cursor-event.ts`、`task-browser.ts`、`agent.ts` |
| D | Agent 侧：transport 标签帧、`agentLabel()`、`page.mouse.*` 包装、工具描述与 LOCAL_PROMPT 一句 | `packages/agent-core/src/browser-repl-worker.ts`、`browser-js-tool.ts`、`prompt.ts` |
| E | 验证：`verify/task-browser.cjs` 增加标签点击 / 输入 / 释放后隐藏断言；`pnpm typecheck` / `lint` / `test` / `verify:task-browser` | 验证记录写回本文件 §8 |
| F | 文档：ADR 0038、PRD、ARCHITECTURE、DESIGN、交互规范、external-agent-cli.md | `docs/` |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `node --test tools/agent-cursor.test.mjs` | 事件分类、标签粘滞 / 动词回退、长度截断全部断言通过 |
| B–C | `pnpm typecheck`、`pnpm lint` | 全绿 |
| D | `pnpm test`（含 `tools/agent-prompt-e2e.test.mjs` 等既有用例） | 全绿 |
| E | `pnpm verify:task-browser`：原标签页上带标签的 `page.mouse.click` 与 `locator.fill` 之后，隔离世界里的光标状态为可见、坐标与点击位置一致、标签为模型文字 / 动词；轮次结束后状态为隐藏 | 断言通过；人工复核浅色 / 深色页面与减少动态效果（未自动化的部分在 §8 注明） |

## 7. 风险（Risks）

- 页面脚本可检测到覆盖层节点（反爬站点可能当作自动化信号）；Chrome 扩展内容脚本同样注入节点，信号强度低，接受并记录。
- 页面把节点移除或反复开启 top-layer 元素：下一次更新会重新挂载并重新置顶。
- 高频 `mouse.move({ steps })` 产生大量注入：按 webContents 串行排队，队列超过 16 条时丢弃最早的移动事件。
- `Input.*` 经模型自开的 raw CDP 会话发出时同样被观察到（这是期望行为），但 raw 会话发往子框架会话的输入不会被记录（Playwright 的输入始终走页面会话）。

## 8. 进展（Progress）

- 已完成：阶段 A–F 全部落码（2026-12-22），随 c5daf52 入库（2026-12-22）；归档待验收（2026-12-23）。
- 验证结果：
  - `node --test tools/agent-cursor.test.mjs` 8/8；`tools/task-browser-cdp.test.mjs` 4/4（该测试直接加载 `task-browser.ts`，因此 `TaskBrowser` 不能带 Electron 运行时导入，见 §10）；
  - `pnpm typecheck` 全绿；本任务触及的文件 `eslint` 全绿（工作区里 `ScheduledTaskForm.tsx` / `ScheduledTasksPage.tsx` 的两条报错属并行会话的定时任务 WIP）；
  - `pnpm test` 428/428（中途一度 417/418：并行会话在 `task-browser.ts` 新增的参数属性 `private readonly taskPagesOnly = false` 被 Node strip-only 模式拒绝，已改为显式字段赋值）；
  - `verify:task-browser`（真实 Electron）PASS，新增 `cursor-mode`：带 `{ label }` 的 `page.mouse.click` 后隔离世界状态为 `{shown:true, label:'focus the draft field', kind:'release'}` 且坐标与点击点一致；`agentLabel` + `locator.fill` 后为 `{shown:true, label:'type into the draft', kind:'text'}`；页面主世界读 `shadowRoot` 为 null；轮次结束后 `shown:false`。
- 未覆盖（真实 Electron 只验证了原标签页上带标签的点击与 `locator.fill`）：无标签动作的动词回退、键盘动作落在聚焦元素旁、拖拽 / 滚动 / 触摸、任务页与认领页作用域、Stop 中断时的隐藏，均只有单测或未测；浅色 / 深色网页与减少动态效果的人工复核（单次探针截图确认深色 chip 与蓝白箭头在浅色页面可辨）；页面在光标之后打开 `<dialog>` 的层叠顺序未实测。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-22 | 覆盖层由宿主注入隔离世界，而不是原生视图或 Agent 侧 `page.evaluate` | `WebContentsView` 不能点击穿透；主世界注入可被页面脚本改写且让模型控制 UI；隔离世界与 `readSource` 的 1001 号世界同一机制 | 壳层 `insertCSS` + 主世界 DOM；独立透明 `WebContentsView` |
| 2026-12-22 | 坐标取自宿主经手的 `Input.*`，标签由 Agent 侧单独上报 | 不改 Playwright，locator / mouse / keyboard 动作全覆盖；模型不需要也不能伪造坐标 | 要求模型在 `browser_js` 里回报坐标 |
| 2026-12-22 | `page.mouse.*` 的 `{ label }` 与 `agentLabel(text)` 并存 | 前者对齐 ego-lite 的写法，后者覆盖 locator 动作 | 只做其一 |
| 2026-12-22 | 标签不进任务记录与回执 | 它是展示元数据，不是可审计证据；回执仍只记录真实结果 | 写入 `browser-receipt` 事件 |

## 10. 意外与发现（Surprises & Discoveries）

- Playwright 1.65.1 的 `Mouse.click` 把 options 原样展开进 channel 参数，`{ label }` 不会被拒绝；包装函数仍先摘掉它再调用原方法，避免依赖这一行为。
- `DESIGN.md` 头部 YAML 版本一度落后于更新记录（2.40 vs v2.42），本次按下一版 v2.44 对齐（并行会话同日已升到 2.43）。
- `executeJavaScriptInIsolatedWorld` 在脚本抛错时不会把异常传回主进程的 Promise（表现为「Script failed to execute」且拿不到错误对象），所以「覆盖层尚未安装」用返回值 `false` 表达而不是靠异常；另外以 `?raw` 引入的脚本是带结尾分号的语句，安装时必须作为语句执行而不能包在括号里当表达式。
- `tools/task-browser-cdp.test.mjs` 以 Node 类型剥离直接加载 `task-browser.ts`：任何 `import { app } from "electron"` 或 `?raw` 导入进它的依赖图都会让单测挂掉，因此光标实现改为在 `agent.ts` 构造 `TaskBrowser` 时注入（`CursorInput`，默认无操作）。同一原因下，并行会话新加的参数属性被改成显式字段。
- `verify/task-browser.cjs` 的 source 作用域按「发送时所在标签页」解析，驱动光标用例前必须先把原标签页切到前台，用例后恢复到原状态，否则后续 `blocked-source` 用例的前提被破坏。

## 11. 结果与复盘（Outcomes & Retrospective）

- 结果：本机模式的每个指针 / 键盘动作在网页内显示 Agent 光标与动作标签；模型可用 `agentLabel(text)` 或 `page.mouse` 的 `{ label }` 命名动作，未命名时显示动词；轮次结束、认领归还、原标签页收回时消失。文档回写：ADR 0038、PRD §5.3 / §10 第 76 项（v0.75）、源码地图（Layout 与 Browser tools）、DESIGN §7.11 与 `agent-cursor` 组件（v2.44）、交互规范 §4.2 / §8（v3.17）、外部 Agent CLI 契约。
- 复盘：注入式依赖（`CursorInput`）不只是为了测试——它把「宿主经手 CDP 流量」与「宿主绘制 UI」分成两层，后续若换成内核级绘制或其他覆盖层形态，只换注入实现；用「返回值而非异常」表达隔离世界里的状态，是 Electron 这条通道的固有约束，后续同类注入都应沿用。
- 遗留：页面模态层后开时盖住光标；跨进程 iframe 内无独立光标；浅色 / 深色与减少动态效果的人工复核待用户实机确认。
