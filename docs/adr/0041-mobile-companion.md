# 0041. 手机伴侣预览：传输、配对、权限与协议契约

- 状态：已采纳（决策与实现于 2026-12-27 完成，随 77df4a0 于 2026-12-28 提交；2026-12-28 补录决策记录）
- 日期：2026-12-28（决策与实现于 2026-12-27 完成）
- 关联：[ADR 0001](0001-monorepo.md)（monorepo）、[ADR 0003](0003-playwright-cdp-utility-process.md)（utility process 与 MessagePort）、[ADR 0005](0005-mode-based-permissions.md) / [0006](0006-terminal-action-gate.md) / [0030](0030-remove-bash-destructive-gate.md) / [0034](0034-local-mode-by-default.md)（模式与终点动作）、[ADR 0015](0015-model-provider-catalog.md)（模型目录与 BYOK）、[ADR 0018](0018-local-mode-repl.md)（任务页与 REPL）、[ADR 0019](0019-original-tab-and-result-pages.md)（原标签页与结果页）、[ADR 0020](0020-conversation-panel-and-composer.md)（会话面板）、[ADR 0023](0023-unified-pibrowser-identifier.md)（统一标识）、[ADR 0027](0027-apache-2.0-license.md)（许可证）、[ADR 0040](0040-external-agent-backend.md)（外部 Agent 后端——手机侧不接）；产品范围见 PRD §3.2 与 §10 第 86 项

## 背景

用户诉求：在手机上使用桌面端的 PI 浏览器 Agent——发起会话、看流式回复、续聊桌面历史、停止任务，必要时让 Agent 在电脑上执行本机任务。

现状与约束：

- 完整的手机浏览器在首版范围之外（PRD §3.2）；本诉求是「手机驱动桌面 Agent」的**伴侣预览**，不是把浏览器搬上手机。
- 不可违背的约束：纯 BYOK、不经任何项目服务器中转（约束 2）；纯本地交付（约束 3）；权限按模式收口（约束 5）；macOS 与 Windows 双端兼容（约束 12）；新增顶层包前先向用户确认（约束 8——ADR 0040 确认的是 `packages/external-agent`；`apps/mobile` 与 `packages/companion-protocol` 随实现落地，本次补录 ADR 时由用户确认，2026-12-28）。
- 面板会话已有「一个会话一个窗口」的任务模型（ADR 0020）、按模式裁剪的工具面（ADR 0005 / 0018 / 0024）与结构化回执；手机侧必须复用这条执行链路，而不是开第二条浏览器执行路径。
- 外部 Agent 后端（ADR 0040）刚落地：手机会话是否可以由外部 CLI 回答需要明确。

## 决策

1. **形态与范围：伴侣预览，桌面是唯一事实源。** 手机是桌面内置 Agent 的远程对话面：Agent、会话、模型与项目配置全部留在桌面；手机只发送文本、接收有界回复与进度、停止任务。桌面须联网、保持唤醒并保留普通窗口——手机本机执行是「让电脑干活」，不是把执行搬到手机。完整手机浏览器仍按 PRD §3.2 排除。
2. **落点：两个新顶层位置 + 桌面宿主。** `apps/mobile`（私有包 `@pibrowser/mobile`，Expo + React Native，覆盖 iOS / Android，开发期有本地 Expo Web 预览；只依赖 `@pibrowser/companion-protocol` 与 Expo / RN 本身）；`packages/companion-protocol`（版本化消息契约：zod schema、端点校验、配对深链编解码、中继加密；依赖 zod 与 tweetnacl / @noble/hashes / @scure/base 三个纯 JS 包，无平台依赖，不反向依赖 Electron 或桌面模块，包边界由 `tools/boundary-rules.test.mjs` 执行）；桌面宿主在 `apps/desktop/src/main/companion.ts`（Electron main 进程：配对、HTTP/WS 服务、任务提交与事件转发——不经 agent utility process，浏览器执行沿用 ADR 0003 的既有链路）。
3. **传输与网络边界。** 手机连接默认关闭，用户可选择自建中继或 Tailscale。Tailscale 模式保留 IPv4 回环 `127.0.0.1:43176` 和用户自有的 Tailscale Serve，校验 Host/Origin，限制请求体 96 KB、请求头 8 KB 和订阅连接 24 条。自建中继模式下，桌面和手机使用出站 WebSocket，不开启伴侣 HTTP 监听。用户提供公网 HTTPS 中继地址和桌面注册密钥，手机在扫码时获取连接信息。服务端只在内存里转发密文，并限制连接、帧和缓冲大小：每条路由最多 32 台手机，路由满时淘汰最久未发出请求的槽位，订阅不会被淘汰。模型调用与交付物仍在桌面完成，项目不运营中继。[部署步骤](../../ARCHITECTURE.md#self-hosted-companion-relay)
4. **配对与设备信任。** 一次性邀请码为 24 字节随机值，有效期 3 分钟。Tailscale 使用原有 v1 深链及手机生成的 token。中继使用 v2 深链，附中继地址、桌面路由 ID 与 X25519 公钥。每次连接导出临时双向加密密钥，手机用保存在 SecureStore 的 Ed25519 私钥签名握手记录；桌面根据已确认的手机公钥摘要鉴权。双方根据桌面身份、邀请码和手机公钥计算 6 位比对号，桌面确认后才保存设备（上限 10 台）。设备名单存 `userData/companion.json`，桌面私钥与中继注册密钥经系统凭据存储加密后保存。更换传输或地址需要重新配对，同一地址更新注册密钥保留设备名单。设备名拒收控制符与双向文本字符。
5. **权限模型：配对即授予「本机执行 + 全部已保存历史」，准入时复核。** 授予范围随配对一次确定（PRD v0.92 并入，既有已配对设备同样生效）；每次任务提交（准入）时复核该设备仍在名单中，撤销时断开其全部连接并主动取消其发起的在途本机任务（见已知边界：任务开始后不再逐步复核）。本机模式任务在开始前先落一条**不含 prompt 与结果**的 admission 标记（寿命 15 分钟、上限 2000 条）：进程重启后即使任务历史被删，同一请求也以 `uncertain`（而非 `not-found`）作答，不自动重放——沿用「操作结果不明不重放」的既有契约。
6. **手机会话只走内置 Agent，只收文本。** 手机 prompt 一律由内置 Agent 回答，`backend` 强制清除；外部后端（ADR 0040）答过的会话在手机上**只读**（转写可看、不能续写）。手机 prompt 不收图片、引用、项目与目标，提示把所需网页与文件写进消息。两种模式：
   - **对话**：纯文本对话——空工具面 + 专属系统提示（无网页、无工具、无本地文件访问），用桌面配置的模型（ADR 0015）；这不是 ADR 0005 / 0024 的对话模式（那个带浏览器工具与导航），是更窄的纯文本档。
   - **本机**：内置本机工具集 `COMPANION_LOCAL_TOOLS`（`browser_js`、平台 shell、`read`/`write`/`edit`、交付物工具），但**不发现扩展与技能**（`discoverExtensionsAndSkills` 对 companionLocal 关闭）；浏览器工具只见本会话的任务页与保留结果页（ADR 0019），系统提示明示「无原标签页」，要用桌面标签页先问地址；登录、验证、支付等终点动作仍在桌面完成并显示接管提示（约束 5）。bash 口径与桌面本机模式一致（ADR 0030：不做执行层拦截）。
7. **事件面与隐私边界：有界、结构化、原始证据不出桌面。** WS 订阅以会话为单位，先鉴权后入册（首帧 5 秒内完成版本与 token 校验）；事件只有快照 / 轮次 / 增量三种。回传内容有界：prompt 12 000 字符、回复 32 000 字符、每页 30 轮、500 会话。执行进度只给**结构化摘要**（活动类别 browser/command/file/other、完成计数、attention：sign-in / desktop-action / blocked-site / review）；原始工具调用与浏览器回执留在桌面历史。历史条目带项目标签但**不带目录路径**；临时会话与临时窗口轮次排除；外部后端转写与缺会话文件的桌面历史标 `readOnly`。
8. **协议版本与兼容：手机与桌面分开分发，版本协商先于一切。** `COMPANION_VERSION = 1`；版本不匹配以 close code 4426 明示，手机提示两端版本不兼容并**停止重连**（不无限重试一个永远过不了的请求）。订阅可协商 `details`：未协商的老客户端按原始严格 turn schema 校验，宿主对它裁掉 `mode`/`progress` 字段。历史变更以 4411 通知 history 订阅者重新拉取，删除以 4404 通知。
9. **幂等与限流：请求 id 派生任务 id，重放返回同一回执。** 请求带 `requestId`（毫秒时间戳 + 随机），宿主派生 `mobile-<sha256(deviceId, requestId)>` 任务 id 并保存请求哈希：同请求重放返回同一回执；不同内容撞同一 id 以 `conflict` 拒绝；会话级并发互斥（同一会话提交中或运行中即 `busy`）；请求寿命 15 分钟（时钟回拨容忍 60 秒）；限流：发送中 8、live+发送中 16、socket 24。
10. **断线语义：断开不取消任务。** 手机断开（包括息屏、切网）**不取消**任务——任务留在桌面的普通窗口继续跑；重连后从任务记录 + live 快照恢复选中会话；执行中请求的回执按 `GET /requests/:id` 轮询补领，不依赖连接存活。

## 备选方案

- **完整手机浏览器**：PRD §3.2 明确排除；伴侣预览先验证「手机驱动桌面 Agent」的价值，正式化与否看预览验收。
- **经项目服务器的中继 / 托管配对服务**：违背「纯本地、不经项目服务器」（约束 2/3），落选；Tailscale 是用户自己的既有私网设施，不新增任何项目侧依赖。
- **桌面直接监听公网 / 局域网地址**：暴露面与证书管理不可接受；host 只绑回环，可达性交给用户自己的 Tailscale Serve。
- **手机复用外部后端通道（MCP / ACP）或直连 agent utility process**：外部后端通道是 CLI 专用（ADR 0040），账号与语义都不同；手机是内置 Agent 的远程面，走 main 进程的任务提交与事件转发即可，浏览器执行不经新路径。
- **协议 schema 放进 desktop/shared**：Expo / RN 的手机包不能依赖 Electron 侧模块；独立 `companion-protocol` 让两端共享同一份带版本号的契约，且不把桌面类型带进手机。
- **局域网 / 蓝牙发现**：跨网络不可用；深链 + Tailscale 地址内外网通吃，配对保持显式动作。

## 后果

- 正面：使用自建中继可省去两端的 Tailscale，沿用配对、撤销、准入复核与任务回执。原始工具与浏览器证据留在桌面。
- 代价：用户需自备可访问的 HTTPS 中继或 Tailscale 私网。手机与桌面分开分发，升级需保持协议兼容。桌面须联网、唤醒并保留普通窗口，手机重连只读取原请求回执。
- 已知边界（2026-12-28 每日审查登记，随中继更新，未修）：任务开始后不再逐步复核设备归属，撤销的执行力依赖取消路径；WS 升级在鉴权前计入连接配额（可用性问题，鉴权不受影响）；停止任务接口校验任务与会话匹配，但不校验发起设备归属；Tailscale 模式 `fullHistory` 响应不受会话数上限约束；token 摘要以 `===` 比较（比较对象是 SHA-256 摘要，时序侧信道不可反推，与回环网关的 timingSafeEqual 口径不一）；endpoint 配置不合法时整份配置被静默丢弃（含设备名单与中继身份）；中继手机侧在服务端无鉴权，路由 ID 视为半机密，占位只由槽位上限、空闲淘汰和握手窗口兜底，限速依赖反向代理；持有注册密钥者可注册任意路由 ID 并顶替同 ID 的桌面；Windows 全链路未实机验证。
- 分发路径（2026-12-28 用户确认）：单独打包 iOS / Android 安装包，应用商店另行决策。Android 走 `pnpm dist:mobile:android`，公开分发使用发布签名；iOS 经 `pnpm prebuild:mobile:ios` 生成 Xcode 工程后归档签名，需完整 Xcode 与相应 Apple 签名配置。

## 验证

- 端到端：`pnpm verify:companion`（真实 Electron 外壳）：配对与比对号、设备隔离、准入与撤销、幂等 / 冲突 / uncertain、流式回复、断线恢复、续聊、停止、历史分组与只读标记；`PI_BROWSER_COMPANION_EXPO_URL` 指向本地 Expo Web 预览时同一脚本走完手机侧 UI（抽屉、搜索、宽屏侧栏、项目历史与分页），`PI_BROWSER_COMPANION_PREVIEW=1` 只保活预览供人工核对。
- 中继回归：在 `pnpm verify:companion` 上增加 `PI_BROWSER_VERIFY_COMPANION_RELAY=1`，使用真实 Electron、Expo Web 与回环中继覆盖配对、重连、丢失提交回复后的回执恢复、流式续聊及撤销。`tools/companion-relay.test.mjs` 覆盖端点校验、密钥验证、重放与篡改拒绝、注册鉴权和路由隔离。
- 单测：`tools/conversation-model.test.mjs`（手机轮次与桌面会话的并发归属）、`tools/history-actions.test.mjs`（设备变更后的记录与回执跟随发送方、重启后 companionRecord/companionReceipt 的设备隔离）、`tools/boundary-rules.test.mjs`（`apps/mobile` 只许引用 `@pibrowser/companion-protocol` 的包边界例外）。
- 类型：`pnpm --filter @pibrowser/mobile typecheck`（CI 单列步骤，根 `pnpm typecheck` 不含 mobile）。
- 打包（2026-12-28 实测）：`pnpm dist:mobile:android` 在 macOS 上用 Homebrew JDK 17 + `~/Library/Android/sdk` 完成本地 APK 构建（首跑 52 分钟，含 NDK 27.1 与 Build-Tools 36 的自动安装）；产物 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`（87 MB，调试密钥签名，可侧载安装）。
- 未跑（待验收）：版本不匹配停连（关闭码 4426 与手机侧停连处理只有代码路径，未入自动化用例）；Windows 全链路；iOS 归档与签名（本机只有 CommandLineTools，无完整 Xcode）；真机安装验证（Android APK 侧载与 iOS 安装）；发布密钥签名。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-28 | 补录 2026-12-27 完成、随 77df4a0（2026-12-28 提交）落地的手机伴侣决策：形态与范围、两个新顶层位置、回环 + Tailscale 传输、邀请码 + 比对号 + 摘要存储的配对、配对即授权与准入复核、内置 Agent 与两种模式、有界事件面、协议版本协商、幂等与限流、断线不取消；同步登记 ADR 索引、PRD §10 第 86 项、AGENTS.md 仓库形态、源码地图与文档地图 |
| 2026-12-28 | 正式化路径决策（用户确认）：手机伴侣单独打包 iOS / Android 安装包，不并入桌面安装包，应用商店另行决策；新增 `pnpm dist:mobile:android`（expo prebuild + assembleRelease，本地 APK，调试密钥签名）与 `pnpm prebuild:mobile:ios`（生成 Xcode 工程，归档签名需完整 Xcode 与 Apple Developer 身份）构建命令，源码地图与命令表同步 |
| 2026-12-29 | 增加用户自建的加密 WebSocket 中继与 v2 配对链接；保留 Tailscale 模式和既有配对。中继只转发密文，手机改用设备密钥证明身份，待确认的发送请求在恢复连接后查询原回执。 |
| 2026-12-29 | 中继评审加固：路由满时淘汰最久未发请求的槽位（订阅不淘汰），桌面握手窗口 5 秒、槽位比路由上限多 8 个；邀请码改为常量时间比较；中继入口判断改用真实路径以兼容 Windows 盘符大小写。 |
| 2026-12-29 | 手机端应用图标与启动图换成产品图标（素材由桌面 `icon.iconset` 派生）：新增 `expo-splash-screen` 让原生启动图保持到首帧，启动与配对等待改用图标转圈 loading，不再使用 RN 默认启动图与 `ActivityIndicator`；系统开启「减少动态效果」时图标静止。 |
