# Electron 45 浏览器 UI 特性覆盖度调研报告

**项目**：OpenAgentBrowser（Electron 独立浏览器，React+TS 壳，主进程摆放原生 WebContentsView）
**目标**：对每个 Chrome 桌面版（macOS）基础 UI 特性，给出精确 API 名、能拿到什么、缺什么、成熟度与已知问题。
**文档基线**：electronjs.org/docs/latest（当前 stable 即 45.x 线；引用时以 `docs/latest` 链接给出，API 名均已逐一核对官方文档原文）。

覆盖度分级：**内置**（API 直接可用）/ **部分**（有 API 但有明显缺口或需配合自建）/ **全自建**（无内置 API）。

---

## 1. 标签条（Tab Strip）

| 特性 | API | 覆盖度 | 说明与局限 |
|---|---|---|---|
| favicon | `webContents` 事件 `'page-favicon-updated'`（参数 `favicons: string[]`） | 内置 | 只有 URL 数组，下载/缓存/解码 favicon 图像是自己的事。页面不声明 favicon 时无回调。 |
| 标题 | 事件 `'page-title-updated'`（`title`, `explicitSet`）；方法 `contents.getTitle()` | 内置 | `explicitSet=false` 表示标题由 file URL 合成，可用于降级显示。 |
| 加载态 | `'did-start-loading'` / `'did-stop-loading'`（对应 tab spinner 起止）；`isLoading()` / `isLoadingMainFrame()` | 内置 | 精确对应 Chrome 的 spinner 语义。`did-start-navigation`/`did-navigate` 用于 URL 级更新，两者别混用。 |
| 音频指示 | 事件 **`'audio-state-changed'`**（参数 `audible: boolean`——一个或多个 frame/子 webContents 正在发声）；旧事件 `media-started-playing` / `media-paused` 仍可用但粒度是媒体元素级 | 内置 | 注意：`audio-state-changed` 是正确的"标签喇叭图标"信号（45 文档确认仍在）；`contents.isCurrentlyAudible()` 可主动查询。 |
| 静音 | `contents.setAudioMuted(muted)` / `contents.isAudioMuted()` | 内置 | 纯 API，无 UI。 |
| 标签右键菜单 | `webContents` 事件 `'context-menu'` + `Menu.buildFromTemplate` + `menu.popup({ window })` | 部分内置 | 事件参数很全（见 §3），但**没有任何"标签栏自身"的右键事件**——标签条是 React 自绘的，右键菜单完全走 React 层，无需 Electron API。 |
| 拖拽排序 | 无 API | 全自建 | 标签条是 React 组件，用 HTML5 drag 或指针事件自己实现。 |
| 固定标签（pin） | 无 API | 全自建 | 纯 tab 元数据状态。 |
| 最近关闭 | 无 API | 全自建 | 自维护数组；可配合 `app.addRecentDocument(path)` 做 macOS 文件级最近打开（语义不同，仅文件）。 |
| 关闭/新建/切换 | 自建 tab 状态机（项目已有），底层由 `WebContentsView` 的创建/销毁支撑 | — | `new WebContentsView({ webPreferences })`，`win.contentView.addChildView(view)`，`view.setBounds()`。 |

来源：<https://electronjs.org/docs/latest/api/web-contents>（`page-favicon-updated`、`page-title-updated`、`audio-state-changed`、`setAudioMuted`）、<https://electronjs.org/docs/latest/api/web-contents-view>

---

## 2. Omnibox

| 特性 | API / 挂钩点 | 覆盖度 | 说明与局限 |
|---|---|---|---|
| URL vs 搜索判定 | 自建；`did-navigate` / `did-navigate-in-page` 事件回填真实 URL | 全自建 | 判定逻辑（scheme 有无、空格、TLD 合法性）完全自写。可用 WHATWG `URL` 构造 + 自定义 heuristic。 |
| 建议下拉：历史 | **无任何 API**。`session` 不提供浏览历史查询（已核对 session 文档全文，只有 `NavigationHistory`——那是 per-webContents 的 back/forward 栈，不是全局历史） | 全自建 | 必须自建存储（SQLite/JSON），录入事件见 §4。这是 omnibox 建议里工作量最大的一块。 |
| 建议下拉：书签 | 无 API | 全自建 | 见 §6。 |
| 搜索引擎 suggest | 自建 | 全自建 | 对 Google/Brave/Bing 的 `suggest` 端点自定义请求（`net.fetch` 或 renderer 端 fetch），解析 JSON。注意用 `session` 的 `net` 模块可绕 CORS；Electron 无内置搜索引擎管理。 |
| ⌘L 聚焦 | 首选：**应用菜单 accelerator**（macOS 菜单栏必须有，⌘L 挂在 View 菜单项上，聚焦动作通过 IPC 发到 React 壳）；备选：`webContents` 事件 `'before-input-event'` 拦截 | 部分 | 取舍：菜单 accelerator 是 macOS 正道（菜单栏可见、可自定义 key）；`before-input-event` 只应在菜单覆盖不了的键上用。注意 `before-input-event` 拦截后**必须调用 `event.preventDefault()`** 否则页面还会收到。 |
| 粘贴并前往 | `context-menu` 事件参数**不含剪贴板内容**；需 `clipboard.readText()`（main process 可直接调）后自行组合菜单项 | 部分 | 组合可行：在 context-menu 回调里读 clipboard 判断是否是 URL，动态加菜单项。剪贴板读取在 macOS 上无权限弹窗（App Sandbox 打包后同）。 |
| 站点信息/证书 | `app` 事件 `'certificate-error'`（`url`, `error`, `certificate`, `callback`）；`session.setCertificateVerifyProc` 可自定义校验 | 部分 | Electron 无"安全指示器"（锁图标）API。锁图标只能基于 `new URL(url).protocol === 'https:'` 自绘；证书详情弹窗需自己解析 `Certificate` 结构体展示。注意：**不处理 `certificate-error` 时默认拒绝**，是安全默认。混合内容（https 页面里 http 子资源）无直接事件，可用 `webRequest` 钩子。 |
| 刷新变体 | `contents.reloadIgnoringCache()`；`contents.reload()` | 内置 | 菜单 role 也有 `forceReload`（对应 ⌘⇧R）。 |
| 缩放指示 | 事件 `'zoom-changed'`（参数只有 `zoomDirection: 'in' \| 'out'`——**仅鼠标滚轮触发的缩放意图**）；`getZoomFactor()`/`getZoomLevel()` 主动查询；`contents.setZoomMode()`（44+：`default`/`isolated`/`manual`/`disabled`） | 部分内置 | 关键坑：**没有"zoom 值变化"的通用事件**。要显示当前 zoom 百分比，需在调 `setZoomLevel` 后自查 + 监听 `zoom-changed`。Chrome 的 default 模式 zoom 按 origin 传播（同域所有 webContents 共享），标签级独立需 `setZoomMode('isolated')`。 |
| 权限指示（omnibox 里的麦克风/位置图标） | 依赖 `setPermissionRequestHandler` 的记录 | 部分 | 无"当前权限状态"查询 API（除 `setPermissionCheckHandler` 回调内返回值），UI 完全自建（见 §7）。 |

来源：<https://electronjs.org/docs/latest/api/app>（`certificate-error`、`login`）、<https://electronjs.org/docs/latest/api/session>（`setCertificateVerifyProc`）、<https://electronjs.org/docs/latest/api/web-contents>（`zoom-changed`、`setZoomMode`、`before-input-event`）、<https://electronjs.org/docs/latest/api/clipboard>

---

## 3. 页面层

### 3.1 页内查找（⌘F）

- API：`contents.findInPage(text, options)` → 请求 id；结果走事件 `'found-in-page'`（`requestId`, `matches`（总数）, `selectionArea`（首个匹配矩形）, `finalUpdate`）；`contents.stopFindInPage('clearSelection' | 'keepSelection' | 'activateSelection')`。
- **覆盖度：部分内置。**
  - 内置部分：查找引擎本身（含大小写 `matchCase`、方向 `forward`、增量 `findNext`）。
  - 自建部分：**完全没有 UI**——输入框、匹配计数（1/N）、上/下一个、Esc 关闭全部自建；`findInPage` 没有高亮样式选项（无自定义颜色/加粗），高亮是 Chromium 内置渲染。
  - ⌘G 接法：初始调用 `findInPage(text, { findNext: true })` 用 `findNext: true` 表示继续会话？**注意坑**：文档语义是 `findNext: true` 用于**新会话的首次请求**，后续跟随请求 `findNext: false`。实测社区惯例：⌘F 发 `findNext: true` 开新会话，⌘G/⇧⌘G 发 `findNext: false` 同文本继续。方向用 `forward: true/false`。
- 来源：<https://electronjs.org/docs/latest/api/web-contents>（`findInPage`、`found-in-page`、`stopFindInPage`）

### 3.2 页面右键菜单（Chrome 各变体）

事件 `'context-menu'` 的 `params` 字段（45 文档全文核对）：

`x`, `y`, `frame`(WebFrameMain|null), `linkURL`, `linkText`, `pageURL`, `frameURL`, `srcURL`, `mediaType`(`none|image|audio|video|canvas|file|plugin`), `hasImageContents`, `isEditable`, `selectionText`, `titleText`, `altText`, `suggestedFilename`, `selectionRect`, `selectionStartOffset`, `referrerPolicy`, `misspelledWord`, `dictionarySuggestions`, `frameCharset`, `formControlType`(细到 `input-password` 等), `editFlags`(`canUndo/canRedo/canCut/canCopy/canPaste/canDelete/canSelectAll/canEditRichly`)，以及 media 细节 `canShowMediaStats`、`isMediaLoading`、`canLoop`、`canRotate`、`canShowPictureInPicture`、`canPrint` 等。

- **覆盖度：内置（数据）+ 全自建（行为）。** 字段足够撑起 Chrome 的链接菜单 / 图片菜单（图片检查/新标签打开/下载/复制） / 视频菜单（循环/画中画） / 编辑菜单（拼写建议用 `dictionarySuggestions`）等所有变体。
- 行为挂载：菜单项执行调 webContents 方法：`copyImageAt(x,y)`、`copy()`、`cut()`、`paste()`、`pasteAndMatchStyle()`、`selectAll()`、`saveVideoFrameAs`、拼写 `replaceMisspelling(text)` 等。
- 坑：`context-menu` 的 x/y 是**窗口坐标系**（不是屏幕坐标），`menu.popup({ window, x, y })` 直接可用；`params.frame` 可能为 null（frame 已销毁）。
- 来源：<https://electronjs.org/docs/latest/api/web-contents>（`context-menu`）

### 3.3 打印

- API：`contents.print(options, callback)`（silent/打印机名/边距/landscape 等）；`contents.printToPDF(options)` 出 PDF；`contents.getPrintersAsync()` 枚举打印机。
- **覆盖度：内置。** ⌘P 直接调 `print()`，弹系统打印面板。无"打印预览 UI"（Chromium 打印预览页不在 Electron 里），如需预览走 `printToPDF` + 自渲染。

---

## 4. 历史

### 4.1 单 tab back/forward 栈：`contents.navigationHistory`（32+）

- **可以枚举！**（这是 45 的关键能力）：
  - `getActiveIndex()` / `length()` / `getAllEntries()` → `NavigationEntry[]`（45 文档确认 `getAllEntries` 返回完整历史栈）；`getEntryAtIndex(index)`（越界返回 null）。
  - `canGoBack()` / `canGoForward()` / `goBack()` / `goForward()` / `goToIndex()` / `goToOffset()` / `removeEntryAtIndex()` / `clear()`。
  - `restore({ entries, index })` 可恢复栈（含表单值/滚动位置 best-effort）——**做"撤销关闭标签/恢复会话"的现成底座**。
  - 旧的 `contents.canGoBack()` 等顶层方法已 deprecated（32+）。
- **覆盖度：内置（per-tab 栈）；坑：无任何"栈内容变化"事件**——goToIndex 后 UI 要靠 `did-navigate`/`did-navigate-in-page` 刷新按钮态。
- 来源：<https://electronjs.org/docs/latest/api/navigation-history>

### 4.2 全局浏览器历史（chrome://history 页）

- **结论：必须全自建。** `session` 无任何浏览历史存储/查询 API（文档全文核对：只有 cookies、cache、storage、download 等，无 history）。
- 可靠记录的事件组合（Chrome 语义对齐）：
  - `'did-navigate'`（主 frame 文档导航完成，含 `httpResponseCode`）——记一条。
  - `'did-navigate-in-page'`（SPA pushState/hash）——Chrome 的历史里记的是**最终 URL**，建议记 `url` 且替换同 tab 上一条 in-page 记录（或按 Chrome 行为记新条目）。
  - 用 `'did-navigate'` + `'did-navigate-in-page'` 两个事件即可覆盖 99%；`did-frame-navigate` 不要用（iframe 噪声）。
  - 另有 `will-navigate`（用户触发前）不适合记录。
- 隐私模式 = 用非 `persist:` partition 的 session，自建历史表记 tab 的 session 归属即可。
- **覆盖度：全自建**（存储 + 查询 + history 页 UI 全部自写）。
- 来源：<https://electronjs.org/docs/latest/api/web-contents>（导航事件表）

---

## 5. 下载

- 事件：`session` 的 `'will-download'`（`event`, `item: DownloadItem`, `webContents`, `frame: WebFrameMain | null`——frame 参数 45 新增）。`event.preventDefault()` 取消下载。
- `DownloadItem` 方法/事件（全）：
  - 控制：`pause()` / `resume()` / `cancel()` / `canResume()`；`setSavePath()`（不设则弹系统保存对话框）/ `setSaveDialogOptions()`。
  - 状态：`'updated'` 事件（`progressing | interrupted`）、`'done'` 事件（`completed | cancelled | interrupted`）。
  - 数据：`getURL()` / `getURLChain()` / `getInitiatorOrigin()`（45 新增，判归属用它而不是 getURL）、`getFilename()`（注意保存对话框改名后与磁盘名可能不同）/ `getMimeType()` / `getTotalBytes()` / `getReceivedBytes()` / `getPercentComplete()` / `getCurrentBytesPerSecond()` / `getState()` / `getStartTime()` / `getEndTime()` / `getETag()` / `getLastModifiedTime()` / `hasUserGesture()` / `savePath` 属性。
  - 断点续传坑：**`resume()` 丢字节重来**，除非服务器支持 Range 且带 `Last-Modified` + `ETag`。
  - `ses.createInterruptedDownload()` 可恢复上次会话的未完成下载（下载管理器自建时配合用）。
  - 主动下载：`webContents.downloadURL(url)` / `ses.downloadURL(url)`。
- 打开文件：Electron 无"打开/在 Finder 中显示"API，用 `shell.openPath(path)` / `shell.showItemInFolder(path)`（`shell` 模块，内置）。
- **确认：无任何内置下载 UI / 下载页 / 下载货架**——图标、气泡、进度、下载页全部自建。**覆盖度：数据与控制内置，UI 全自建。**
- 来源：<https://electronjs.org/docs/latest/api/download-item>、<https://electronjs.org/docs/latest/api/session>（`will-download`）、<https://electronjs.org/docs/latest/api/shell>

---

## 6. 书签

- **确认：无任何内置书签 API / 存储 / UI。全自建。**
- ⌘D 流程挂点：
  1. 快捷键：菜单 accelerator（⌘D 在 macOS 是 "Add Bookmark" 标准 role 无此 role，需普通 menu item + accelerator）或 `before-input-event`。
  2. 数据：当前 URL `contents.getURL()` + 标题 `contents.getTitle()` + favicon（§1 的 `page-favicon-updated` 缓存）。
  3. 书签栏 UI、管理器、导入（HTML 格式解析 Chrome 导出文件）全部自建。
- 覆盖度：全自建。
- 来源：<https://electronjs.org/docs/latest/api/web-contents>（`getURL`/`getTitle`）

---

## 7. 权限提示（麦克风/位置/通知等）

- API：`session.setPermissionRequestHandler(handler)`（`webContents`, `permission`, `callback(allowed)`，callback 可带 extensions 参数如媒体流选择）+ `session.setPermissionCheckHandler(handler)`（同步检查，`requestingOrigin`, `details.embeddingOrigin/securityOrigin/requestingUrl/isMainFrame` 等）+ `ses.setDevicePermissionHandler`（HID/USB/serial 设备级持久授权）。
- 能拿到的信息：请求来源 `webContents` + **subframe 时要用 `requestingUrl`/`requestingOrigin` 判定真实 origin**（官方明确提示）；权限类型是 Chromium 全量枚举（`media`、`geolocation`、`notifications`、`clipboard-read`、`display-capture`、`fileSystem`、`midi`、`hid`、`serial`、`usb`、`idle-detection`、`local-network` 等，45 文档有完整清单）。
- **UI：完全自建。** Electron 不弹任何权限气泡；不设 handler 时默认全部**拒绝**（无默认提示）。通知权限另有 `ses.setNotificationPosition` 无关 UI。
- 已知坑：**两个 handler 都要设**——文档明确 "you must also implement setPermissionRequestHandler to get complete permission handling"（多数 Web API 先 check 后 request，check 拒了不一定走 request）。`webContents` 为 null 的情况（service worker / 通知 check）要兜底。
- 覆盖度：逻辑内置，UI 全自建。
- 来源：<https://electronjs.org/docs/latest/api/session>

---

## 8. 错误页

- 事件：`'did-fail-load'`（`errorCode`, `errorDescription`, `validatedURL`, `isMainFrame`）与 `'did-fail-provisional-load'`（被取消，如 `window.stop()`——**这条不要渲染成错误页**）。错误码表即 Chromium net_error_list。
- 方案：`did-fail-load` 且 `isMainFrame` 且 errorCode 非 0（-3 aborted 也要过滤）时，记录失败 URL → `wc.loadFile('error.html', { searchParams: {...} })` 或 `loadURL('app://error?...')` 渲染自建错误页；"重试"按钮调 `loadURL(原URL)`。404 之类 HTTP 层错误不触发 `did-fail-load`（只有网络/证书层失败触发），要判 404 得看 `did-navigate` 的 `httpResponseCode`。
- 覆盖度：部分（事件内置，页面全自建）。**坑：无 `loadFile` 回退时保持地址栏显示原 URL 的机制**，自己记。
- 来源：<https://electronjs.org/docs/latest/api/web-contents>

---

## 9. beforeunload 弹窗 与 HTTP 认证

### beforeunload
- 事件：`webContents` 的 `'will-prevent-unload'`。**不监听 = 默认行为是直接离开（不弹任何窗）**；要弹窗必须自己 `dialog.showMessageBoxSync` 或 React 模态，用户选"离开"后 `event.preventDefault()`（preventDefault 的语义是**忽略 beforeunload、允许卸载**，反直觉，文档原文如此）。
- **坑（45 文档明确）**：BrowserView 场景此事件会被发出但**不被尊重**；WebContentsView 场景正常（本项目架构无碍）。
- 覆盖度：事件内置，UI 自建。

### HTTP Basic/Digest 认证
- 事件：`app` 的 `'login'`（`webContents`, `authenticationResponseDetails`（`url`, `isRequestForNavigation`, `firstAuthAttempt`）, `authInfo`（`isProxy`, `realm` 等）, `callback(username, password)`）。
- **默认行为：取消所有认证（直接 401 失败），无任何 UI。** 要自定义凭据 UI 必须 `event.preventDefault()` + 异步收集 + callback。`isProxy` 为 true 时是代理认证。
- 覆盖度：事件内置，UI 全自建。
- 来源：<https://electronjs.org/docs/latest/api/web-contents>、<https://electronjs.org/docs/latest/api/app>

---

## 10. macOS 菜单栏

### Menu roles（免费标准行为，45 全量核对）
与浏览器直接相关的：
- `reload`（⌘R）、`forceReload`（⇧⌘R，对应 reloadIgnoringCache）、`toggleDevTools`、`resetZoom`/`zoomIn`/`zoomOut`（⌘0/⌘+ /⌘-）、`togglefullscreen`、`toggleSpellChecker`。
- 编辑全套：`undo/redo/cut/copy/paste/pasteAndMatchStyle/delete/selectAll` + 拼写 `showSubstitutions/toggleSmartQuotes/...`。
- 窗口：`minimize/zoom/close/window/front/mergeAllWindows`。
- macOS **tab roles（专为多 tab 窗口设计，与本项目高度相关）**：`toggleTabBar`、`selectNextTab`（⌃⇥）、`selectPreviousTab`（⌃⇧⇥）、`showAllTabs`、`moveTabToNewWindow`——**注意：这些 role 操作的是原生 NSWindow tabbing（Apple 的窗口合并 tab），不是自绘标签条**。项目用自绘标签条时这些 role 不可用（无对应实体），需普通 menu item + 自定义 click。
- 结构 roles：`appMenu/fileMenu/editMenu/viewMenu/windowMenu/recentDocuments/clearRecentDocuments/shareMenu/about/services/hide/hideOthers/unhide/quit/startSpeaking/stopSpeaking/help`。
- 覆盖度：**内置**。标准菜单几乎免费；浏览器特定项（新建标签 ⌘T、关闭标签 ⌘W、重新打开关闭标签 ⌘⇧T、跳转历史 ⌘[ ⌘]）全是普通 menu item + accelerator + click。
- 45 新增：MenuItem `badge`（macOS 14+）、`sharingItem`/`SharingItem` 结构。

### titleBarStyle: 'hiddenInset'
- 语义：隐藏原生标题栏但保留红绿灯按钮，且按钮**比 `hidden` 更内缩**——为自绘标签条让出空间的标准形态。配 `trafficLightPosition` 可自定义红绿灯坐标；`vibrancy` 决定背景材质。覆盖度：内置。
- 来源：<https://electronjs.org/docs/latest/api/base-window>、<https://electronjs.org/docs/latest/api/menu-item>

---

## 11. 主题

- `nativeTheme`：`shouldUseDarkColors`（只读）、`themeSource`（`system|light|dark` 可写）、事件 `'updated'`（系统主题变化时触发）。深浅色跟随系统 = 壳内 CSS 变量 + `updated` 事件切换。`shouldUseHighContrastColors`、`prefersReducedTransparency` 等辅助。
- `vibrancy`（BaseWindow 构造项 / `setVibrancy`，macOS）：`under-window`、`titlebar`、`sidebar`、`content`、`fullscreen-ui` 等——标签条/工具栏的毛玻璃。`setVibrancy(type, { duration })` 可动画过渡（不同 vibrancy 类型间不可动画）。
- React 壳里 WebContentsView 无"系统适配"概念——页面主题自管。
- 覆盖度：内置。
- 来源：<https://electronjs.org/docs/latest/api/native-theme>、<https://electronjs.org/docs/latest/api/browser-window>（`setVibrancy`）

---

## 12. 触控板后退/前进手势 ⚠️ 重点核对项

**结论：Electron 内置只有 `BaseWindow`/`BrowserWindow` 的 `'swipe'` 事件，且它不完全等价 Chrome 的两指滑动翻页。**

- 事实（45 文档原文）：`Event: 'swipe'`（macOS）——3 指 swipe，方向 `up/right/down/left`。文档明确说明：底层机制是**旧式 macOS trackpad swipe**（内容不跟手），**大多数现代触控板默认配置不触发**，必须把系统设置 `Trackpad > More Gestures > Swipe between pages` 设为 "Swipe with two or three fingers" 才会发出。回调里自己调 `navigationHistory.goBack()/goForward()`（right→back? 方向映射需实测，社区惯例 right=前进/left=后退，**未在文档写明，标注为需实测**）。
- **缺：Chrome 的现代两指滑动翻页（内容跟手、有 snapshot 过渡动画）在 Electron 无原生支持**——Chromium 的 history navigation gesture 层被 Electron 剥离。要做跟手效果需自接（无公开 API，不现实）；普通两指滑动退/进在默认系统配置下大概率**不工作**，这是对齐 Chrome 体验时一个已知 gap，建议 MVP 接受 `'swipe'` 事件（覆盖改过设置的用户）+ 菜单/按钮兜底。
- 来源：<https://electronjs.org/docs/latest/api/base-window>（`'swipe'`，已逐字核对限制条件）

---

## 13. 新标签页（React 壳 + WebContentsView 分层）

项目已有 overlay / `setPageHidden` 机制。可选方案（简述）：
1. **纯 React 面板（推荐）**：新标签页不是 WebContents，只是壳内的一个 React view；激活新标签时把 WebContentsView `setBounds` 移出/隐藏（或用现有 `setPageHidden` 机制），React 层渲染 NTP（搜索框聚焦转给 omnibox、常用网站从自建历史/书签取）。无多进程成本，实现最省。
2. **NTP 也是 WebContentsView**：加载本地 HTML（`loadFile('ntp.html')`），享受独立渲染进程与未来扩展性（如内嵌壁纸/iframe），但要管理 view z-order/焦点链和 IPC。
- 注意焦点：方案 1 里 NTP 的搜索输入是 React 元素，⌘L 仍聚焦 omnibox 统一入口。覆盖度：全自建（无内置 NTP）。
- 来源：<https://electronjs.org/docs/latest/api/web-contents-view>（构造项 `webContents` 可**收养已有 WebContents**——切方案时 tab 的 WebContents 可平移）

---

## 14. 快捷键

| 机制 | 适用边界 |
|---|---|
| **Menu accelerator（local shortcut）** | 应用有焦点时生效；**页面有焦点时也触发**（macOS 菜单快捷键优先于网页按键，⌘T/⌘W/⌘F/⌘L 等 Chrome 保留键不会被网页吃掉）。**浏览器快捷键的正道**：⌘T/⌘W/⌘F/⌘L/⌘R/⌘D 全挂菜单项。前提：macOS 必须有应用菜单（无菜单栏的 app 这些键全失效）。 |
| `contents.setIgnoreMenuShortcuts(ignore)` | 页面全屏/游戏态临时屏蔽菜单快捷键。 |
| `'before-input-event'`（webContents 级） | 精细拦截（如 Escape、输入法合成期间、菜单覆盖不了的键）。坑：必须 `event.preventDefault()`，且**每个 webContents 都要挂**（tab 数量动态，需要在创建 tab 时统一 attach）；它拿到的是原始键事件，菜单 accelerator 拿不到的场景（如菜单项 hidden 且 `acceleratorWorksWhenHidden:false`）可用它补。 |
| `globalShortcut` | 仅**应用无焦点**也要触发的场景（如全局呼出）。不要用于普通浏览器快捷键——全局键会抢系统其他 app 的键，用户预期是浏览器行为而非全局行为。 |

正确接法总结：⌘T/⌘W/⌘F/⌘L/⌘R 走菜单 accelerator（click 里 IPC 给主控制器切 tab/关 tab/开查找框/聚焦 omnibox）；`before-input-event` 只兜底（如 ⌘G 查找继续、⌥⌘←→ 历史导航若不想进菜单）。

来源：<https://electronjs.org/docs/latest/api/menu-item>（`acceleratorWorksWhenHidden`）、<https://electronjs.org/docs/latest/api/global-shortcut>（模块自述 "Detect keyboard events when the application does not have keyboard focus"）、<https://electronjs.org/docs/latest/api/web-contents>（`before-input-event`、`setIgnoreMenuShortcuts`）

---

## 汇总：工作量风险最大的缺口（必须大量自建）

1. **全局浏览历史**（chrome://history）：零内置（连查询 API 都没有），存储 + 录入管线 + 查询 + UI 全自建，是 omnibox 建议与历史页的共同底座。
2. **Omnibox 整体**：URL 判定、历史/书签建议、搜索引擎 suggest 请求、锁图标/证书详情——Electron 把 omnibox 当普通输入框，全链路自建。
3. **权限气泡 UI**：逻辑 API 齐全但**不设 handler 默认全拒且无任何 UI**，每个权限类型都要自绘。
4. **下载 UI 全套**（货架/气泡/下载页）：数据与控制 API 很全，UI 为零。
5. **书签系统**：零内置。
6. **标签拖拽排序/固定/最近关闭**：零内置（React 层自建，量可控）。
7. **现代两指滑动后退手势**：内置 `'swipe'` 事件与 Chrome 体验不等价（见 §12），属"文档易漏"的坑。

## 有现成 API 但容易用错的部分

1. `findInPage` 的 `findNext` 语义（首次 true / 后续 false）与无内置 UI。
2. `'will-prevent-unload'` 的 `preventDefault()` 是"允许离开"（反向语义）。
3. `zoom-changed` 事件只报鼠标滚轮缩放方向，无通用 zoom 变更事件；同域 zoom 传播需 `setZoomMode('isolated')`。
4. 权限两个 handler 必须**都**设置；subframe 请求要用 `requestingUrl` 判 origin。
5. `did-fail-load` 会被 `window.stop()` 触发（`did-fail-provisional-load`），错误页要过滤 aborted/非主 frame。
6. macOS tab roles（`selectNextTab` 等）作用于**原生 NSWindow tabbing**，对自绘标签条无效。
7. `swipe` 事件需要系统触控板设置改为两/三指才触发。
8. `context-menu` 的 x/y 是窗口坐标；`params.frame` 可能为 null。
9. `reloadIgnoringCache` 有，但菜单 role 名是 `forceReload`。
10. `will-download` 的归属判定用 `getInitiatorOrigin()`（45 新增），不是 `getURL()`。

## 附：核对文档清单（均为 45 线 docs/latest）

- https://electronjs.org/docs/latest/api/web-contents
- https://electronjs.org/docs/latest/api/web-contents-view
- https://electronjs.org/docs/latest/api/navigation-history
- https://electronjs.org/docs/latest/api/session
- https://electronjs.org/docs/latest/api/download-item
- https://electronjs.org/docs/latest/api/app
- https://electronjs.org/docs/latest/api/base-window
- https://electronjs.org/docs/latest/api/browser-window
- https://electronjs.org/docs/latest/api/menu-item
- https://electronjs.org/docs/latest/api/native-theme
- https://electronjs.org/docs/latest/api/global-shortcut
