# 0003. Playwright 经远程调试端口接入，Agent 运行在 utility process

- 状态：已采纳
- 日期：2026-11-29
- 关联：ADR 0001（monorepo）、ADR 0002（复用 pi）

## 背景

Agent 需要控制 Electron 的标签页，而 Playwright 与 Electron 的结合方式决定了两件事：Agent 进程放在哪里，以及 `packages/browser-adapter` 与 `apps/desktop` 如何切分。

约束：

- `agent-core` 不依赖 Electron；`apps/desktop` 不依赖 Playwright（ADR 0001 的包边界）。
- Agent 必须能被硬停：脚本带着登录态失控时，杀掉 Agent 进程是最可靠的停止方式。
- 浏览器是产品本体，Agent 出错不能带走浏览器，也不能让界面卡住。

## 决策

1. **Agent 运行在 utility process**。pi 会话、codemode、`browser-adapter` 连同 Playwright 都在这个进程里。
2. **主进程开随机端口的远程调试**（`--remote-debugging-port=0`，仅绑 `127.0.0.1`），Agent 进程用 `chromium.connectOverCDP` 连接。Playwright 只在 Agent 一侧。
3. **标签页身份映射由主进程提供**：主进程用一个短暂的 `webContents.debugger` 会话执行 `Target.getTargetInfo` 取得每个标签页的 CDP target id（仅用于识别身份，不用于控制），经 `MessagePort` 发给 Agent 进程；`browser-adapter` 维护「标签页 id ↔ target id ↔ Playwright `Page`」的映射。
4. **主进程与 Agent 进程之间只有一条 `MessagePort`**，承载标签页生命周期（列表、新建、激活、关闭、事件）、确认弹窗和 Key 的传递。

## 备选方案

**Playwright 的 `_electron.launch`**：要求 Playwright 所在进程自己启动 Electron，即 Playwright 必须是 Electron 的父进程。这只适合端到端测试，不能用于产品内部控制。保留为端到端测试手段。

**Agent 运行在 Electron 主进程**：少一条进程边界，但无法硬停，Agent 崩溃会带走浏览器，模型流和工具执行会占主进程。落选。

**只用 `webContents.debugger` 自己实现驱动**：不依赖 Playwright，但要重写自动等待、定位器、输入事件等能力，且与「浏览器工具是 Playwright 的薄镜像」冲突。落选；仅在 `connectOverCDP` 被证明不稳定时作为退路。

## 验证

2026-11-29 在 Electron 45.5.0（内置 Node 24.22.3）、Playwright 1.65.1 上连跑 3 次，每次 7/7 通过（脚本：`apps/desktop/verify/main.cjs` 加 `packages/browser-adapter/verify/cdp-worker.mjs`）：

- utility process 内 `connectOverCDP` 成功，约 40 ms
- 通过 target id 把标签页 id 映射到正确的 `Page`，双标签页不串
- 对非激活标签页执行 `fill` / `click` 成功，不影响激活标签页
- 截图成功
- 主进程后来新开的标签页在 Agent 一侧可见且映射正确

## 后果

- 正面：Agent 可被硬停（杀掉 utility process），崩溃不连带浏览器，UI 不卡；`desktop` 对 Playwright 零依赖，`browser-adapter` 的边界是真实的进程边界而不是自觉。
- 代价：标签页生命周期要走一条 RPC；`browser-adapter` 需要维护两层映射。
- **已知安全风险**：远程调试端口开在回环地址上，本机其他进程理论上可以连接并控制浏览器。缓解：随机端口、仅绑 `127.0.0.1`、不设置 `--remote-allow-origins`。Demo 阶段接受此风险；长期解法是 Chromium fork 后改用管道（`--remote-debugging-pipe`）。
- 后续关注：多窗口、隐身会话分区（在 CDP 侧表现为独立 context）下的映射行为待验证；`webContents.debugger` 取 target id 的方式在标签页极多时的开销待观察。
- **补充（2026-12-03）：`connectOverCDP` 必须带 `noDefaults: true`。** 默认情况下 Playwright 会给默认 context 中的全部页面——包括浏览器自身的 UI 渲染进程——注入 `prefers-color-scheme: light`、`prefers-reduced-motion` 等媒体模拟，Agent 一连接 shell 就从深色跳成浅色。`noDefaults` 同时跳过 Playwright 的焦点模拟，而后台标签页的点击/填充依赖它做可操作性检查（rAF 驱动的 stable 判定），所以 `browser-adapter` 按页面自行下发 `Emulation.setFocusEmulationEnabled`（会话随页面存活）。`verify/main.cjs` 含两条回归检查。
