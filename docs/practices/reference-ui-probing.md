# 参考实现取样方法（UI 与交互对齐）

- 版本：v1.0（2026-12-08）
- 用途：需要把本项目某块 UI / 交互对齐到参考产品时，**直接读参考实现的 DOM、计算样式和真实交互变化**，而不是靠截图目测或让人手工粘贴片段。
- 不适用：参考实现不可在本机运行、或不允许连接其调试端口时，退回截图 + 人工粘贴，并在此文档记录该限制。

结论沉淀位置：视觉契约进 [DESIGN.md](../../DESIGN.md)，交互与验收进 [UI 与交互规范](../reference/ui-interaction-guidelines.md)，逐项规格进 [UI 对齐矩阵](../reference/ui-parity-matrix.md)。本文只保留**方法**，不复制样式数值。

## 1. 两条通道与各自边界

| 通道 | 能看到什么 | 看不到什么 | 何时用 |
|---|---|---|---|
| 浏览器自带 CLI（示例：`tabbit-cli`） | 已打开的**标签页**目标：可 `diagnose` 列出、`--claim tab:<id>` 接管、在页面里 `evaluate` / 点击 / 观察 | 侧边面板这类 `webview` 目标；面板 URL 单独打开会卡在「正在加载」（依赖宿主引导，脱离宿主起不来） | 只需要工作台 / 普通标签页里的同一组件时，最快 |
| DevTools 协议直连（`--remote-debugging-port`） | `page` **和** `webview` 全部目标，含侧边面板本体 | 需要重启浏览器（丢未保存页面状态）；默认不开启 | 必须取**面板本体**的样式与交互时 |

同一产品的面板与工作台往往是同一套组件的多个 surface：**结构与语义可共用，但 token 与字号可能不同**。每条结论都要标注取自哪个 surface，否则会把工作台的数值套到面板上。

## 2. 直连取样步骤

1. 优雅退出后带端口重启（端口按需替换）：
   `osascript -e 'tell application "<应用名>" to quit'`，再 `open -a "/Applications/<应用>.app" --args --remote-debugging-port=9333`。
2. 确认端口与目标：`curl -s http://127.0.0.1:9333/json/version`；`curl -s http://127.0.0.1:9333/json/list` 枚举目标（`type` 为 `page` / `webview`，`url` 用来挑 surface）。
3. 用 Node（22+ 自带全局 `WebSocket`）连目标的 `webSocketDebuggerUrl`，发 `Runtime.evaluate`（`returnByValue: true`，需要等待时 `awaitPromise: true`）。最小骨架：

```js
const targets = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const target = targets.find((t) => t.type === "webview" && t.url.includes("/panel"));
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => { socket.onopen = resolve; });
const result = await new Promise((resolve) => {
  socket.onmessage = (event) => { const m = JSON.parse(event.data); if (m.id === 1) resolve(m.result); };
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "JSON.stringify({ w: innerWidth, rows: document.querySelectorAll('[data-x]').length })", returnByValue: true } }));
});
socket.close();
console.log(result.result.value);
```

4. 逐目标处理：每个目标单独超时（25s 量级）、打印进度、结果写文件；长任务放后台跑，避免一次卡死整轮。

## 3. 取样清单（每类节点都要拿全）

- **结构**：`outerHTML` 片段（截断即可）+ 子节点顺序。
- **计算样式**：每个部位的 `color` / `background` / `font(size/line-height/family)` / `padding` / `margin` / `radius` / `max-height` / `overflow` / `gap` / 实际盒尺寸。
- **语义 token**：部位上的自定义属性实际取值（如 `--intensity-*`、`--text-tertiary`），用来判断「这是设计变量还是硬编码」。
- **交互探针**：点击 / 悬停前后的 `aria-expanded`、按钮文案、`clientHeight` vs `scrollHeight`、文本长度与行数、节点是否从 DOM 移除。
- **可访问性**：开关是不是 `button`、有没有可访问名称、焦点是否可见。

只量静态样式会漏掉语义。示例：命令节点的按钮文案在两种状态下不同（「展开更多输出」/「仅显示最近输出」），且两种状态**都**封顶滚动——只截图看不出后者。

## 4. 已知坑与对策

| 坑 | 表现 | 对策 |
|---|---|---|
| 折叠容器不渲染子节点 | 收起时查不到子节点数量，误判为「没有」 | 先展开再查询；用标记属性（如 `data-<本项目>-opened`）记录点开过的开关，采完统一点回去 |
| surface 差异 | 面板与工作台字号、强度 token 不同 | 每条结论标注 surface；需要面板真值就直连 `webview` 目标 |
| 目标超时 / 重渲染 | 一次 `evaluate` 挂住整轮 | 逐目标超时 + 进度日志 + 结果落文件；必要时缩小选择器范围重试 |
| 面板无法单独打开 | 面板 URL 在普通标签页里卡在加载 | 只能走调试端口枚举 `webview`，不要指望 CLI 的标签页列表 |
| 命令行限制换行 | 多行脚本被拒 | 脚本写临时文件再执行；用完删除 |
| 采到的是别的会话 | 目标里没有目标类型的节点 | 先用轻量探针打印路由类型 / 视口 / 节点种类与数量，确认是想要的那条会话 |

## 5. 只读与还原纪律

- 只读优先：查询、读样式、读文本；任何点击都要能还原（记录点开了什么，采完点回去）。
- 不导出账号信息、Cookie、接口凭证；截图只留在本机临时目录，用完删除。
- 自建的临时标签页用完关闭；CLI 任务结束用 `finish` 释放标签；调试端口用完后按需重启浏览器恢复原状。
- 采到的原始数据放 `/tmp` 等临时位置，不入库；只有**结论**进规范文档。

## 6. 沉淀方式

- 结构 / 语义 / 度量 → 写进 `DESIGN.md` 对应组件契约，并同步前置 YAML 的组件原语。
- 展开时机、滚动归属、可核对性、键盘焦点、还原与减少动态效果 → 写进 `UI 与交互规范` 对应章节与验收清单。
- 逐项规格与验证状态 → 追加到 `UI 对齐矩阵` 的更新记录。
- 本方法本身的坑与新通道 → 回到本文「已知坑与对策」。

## 更新记录

| 日期 | 版本 | 变更内容 |
|---|---|---|
| 2026-12-08 | v1.0 | 建立参考实现取样方法：两条通道与边界、调试端口直连步骤与脚本骨架、取样清单、已知坑与对策、只读与还原纪律、结论沉淀位置。 |
