# 扩展 action popup 不显示修复

- 状态：已完成并归档；实现、回归与独立评审已完成
- 创建：2026-12-05
- 对应里程碑：MVP 迭代（Chrome 扩展兼容层缺陷修复）

## 1. 目标（Goal）

修复「点击工具栏 Chrome 扩展图标无反应」：以 Dark Reader 为代表，点击后应像 Chrome 一样弹出悬浮面板，实际却没有任何可见反馈。

## 2. 范围（Scope)

- 做：electron-chrome-extensions PopupView 的兜底补丁（preferred-size-changed 不触发时也能显示 popup），回归验证
- 不做：追查/修复 Chromium 层 `preferred-size-changed` 被抑制的根因；改动 agent 的 CDP 连接方式；改动 PIB 自身架构

## 3. 背景（Context）

扩展兼容层现状见 [`ARCHITECTURE.md`](../../../ARCHITECTURE.md) 与 `apps/desktop/src/main/chrome-extensions.ts`。扩展 action 条使用上游 `browser-action-list` Web Component，点击后经 `browserAction.activate` IPC 到主进程，主进程创建 PopupView（frameless 子 BrowserWindow）加载 `action.default_popup` 页面。

## 4. 约束（Constraints）

- 不 fork 上游库；沿用仓库既有 `pnpm patchedDependencies` 机制（参照 `patches/electron-chrome-web-store@0.13.0.patch`）
- 补丁同时改 `dist/esm/index.mjs` 与 `dist/cjs/index.js`（桌面 ESM 走 esm，保持两边行为一致）
- 兜底不能影响正常路径：preferred-size-changed 正常触发时行为不变
- agent 依赖 remote-debugging-port（ADR 0003），不能通过移除调试端口来绕过

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 复现与根因定位 | 诊断结论（见 §10） |
| B | PopupView 兜底补丁：load 完成后若限定时间内未收到 preferred-size-changed，用 executeJavaScript 量取文档尺寸后 setSize + updatePosition + show() | `patches/electron-chrome-extensions@4.10.0.patch` |
| C | 回归验证：真实实例 Dark Reader 点击显示；`pnpm verify:extensions` 全套；外置 bundle 模式 | 验证记录 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| B | dev 实例点击 Dark Reader 图标 | popup 可见、尺寸 276×580、内容可交互 |
| C | `pnpm verify:extensions`（含 PI_BROWSER_VERIFY_EXTENSION_DIR 外置扩展模式） | 全部 PASS，fixture popup 行为不变 |

## 7. 风险（Risks）

- 兜底尺寸的取数时机早于内容二次排版时，popup 可能先以初始尺寸出现再被 preferred-size-changed 纠正——事件失效场景下会停留在初始测量尺寸，可接受
- 上游库升级时补丁需重新适配（版本钉死 4.10.0）

## 8. 进展（Progress）

- 已完成：阶段 A（诊断）、B（补丁）、C（回归验证）、提交前独立 CR（通过，无阻塞；采纳 1 条非阻塞建议：await 后复查 hidden）
- 当前状态：已提交并推送（83aec32 address.ts 修复 + 28cf8cb popup 兜底补丁）
- 归档说明：Chromium 层原因与真实启动路径覆盖缺口仍保留为后续项，不是本次修复的未完成验收。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-05 | 修 PopupView 兜底，不改 agent/CDP 启动方式 | 事件失效是环境性问题，兜底对所有失效场景都有效；移除调试端口会破坏 agent 能力 | 移除 remote-debugging-port（不可行，agent 依赖）；追查 Chromium 根因（成本高，不阻塞修复） |

## 10. 意外与发现（Surprises & Discoveries）

诊断过程与证据（2026-12-05）：

1. **点击链路正常**：CDP 实测点击后 popup 页面完整加载（readyState complete、正文 1126 字符、rAF/定时器正常），只是窗口从未显示。
2. **失效点**：PopupView 以 `show: false` 创建窗口，只在 Chromium `preferred-size-changed` 事件里 show()；PIB 正常启动（`Electron .` / electron-vite dev）下该事件对 popup webContents 永不触发。
3. **触发条件**（A/B 对照）：移除主进程 `app.commandLine.appendSwitch("remote-debugging-port", …)` 后事件恢复（复验两次）；agent utility 进程启动即 `connectOverCDP` 并 auto-attach 到所有页面 target。杀掉 agent 后事件恢复过一次，但另一实例杀 agent 未恢复——失效表现为实例级粘性。
4. **不充分的解释**：在最小 Electron 环境用相同 Playwright 连接序列（auto-attach + Emulation.setFocusEmulationEnabled + Target.getTargetInfo）无法复现；单独开调试端口也不复现。Chromium 层精确门控点未查明。
5. **verify 脚本此前为何没抓到**：`verify/extensions.cjs` 走"包装器 import"路径，remote-debugging-port 注册时机晚于 app ready、端口未生效，agent 连不上 CDP，popup 一直正常——真实启动路径缺覆盖。
6. **顺带发现既有 bug（4c8e3ff 引入）**：`address.ts` 的 `PAGE_SCHEMES`/`KNOWN_SCHEMES` 缺少 `chrome-extension`，`externalProtocolOf` 误判扩展页为外部协议走 `openExternal` 丢弃——扩展选项页（设置页"选项"按钮、`openOptions`）打开的是空白标签，`verify:extensions` 的 "extension options tab" 步骤因此超时失败。与本次补丁无关（不打补丁同样复现），已在 `address.ts` 两个 scheme 集合补上 `chrome-extension` 修复。

## 11. 结果与复盘（Outcomes & Retrospective）

- 补丁 `patches/electron-chrome-extensions@4.10.0.patch`：PopupView.load() 在 usingPreferredSize 分支安排 250ms 兜底定时器，未收到 preferred-size-changed 时用 executeJavaScript 量取文档尺寸后 setSize + updatePosition + show()；正常路径（事件按时触发）行为不变（hidden 检查使兜底自动跳过）。
- 验证记录（2026-12-05）：dev 实例 cn.bing.com 点击 Dark Reader → popup 可见，276×580，面板完整可交互（截屏确认）；`pnpm verify:extensions` 全套 PASS（含外置 Dark Reader 模式）；`pnpm lint`、`pnpm typecheck` 通过。
- 附带修复：`apps/desktop/src/main/address.ts` 的 `PAGE_SCHEMES` 与 `KNOWN_SCHEMES` 增加 `chrome-extension`，修复扩展选项页空白标签。
- 遗留：Chromium 层 `preferred-size-changed` 被抑制的精确机制未查明（与 remote-debugging 端口生效 + agent auto-attach 相关，实例级粘性，单因素不复现）；verify 脚本的真实启动路径覆盖缺口（发现 5）可后续补。
- 回写：[Chrome 扩展兼容现状](../../reference/chrome-extensions.md)「已知边界」。
