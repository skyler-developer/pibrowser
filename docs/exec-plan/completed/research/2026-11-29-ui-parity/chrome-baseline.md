# Chrome 桌面版（macOS）UI 行为规格清单 — OpenAgentBrowser 对齐基线

> 调研日期：2026-11-29
> **基线版本**：Chrome Stable **157**（157.0.8103.79，2026-11-11 发布，Chrome 4 周一大版本节奏）。
> 本报告行为细节以 **Chromium `main` 分支源码**（`chrome/VERSION` = 160.0.8191.0，即 157 之后约 3 个大版本的 dev 主线）为首要依据。147→160 期间标签条与菜单结构基本稳定，但 AI Mode / Glic / Split View（拆分视图）等条目为较新特性，157 stable 中可能默认未启用。
> **方法说明**：support.google.com / developer.chrome.com 在本环境不可直接抓取，故改用第一手等价物——Chromium 官方源码中的菜单构建代码、快捷键表、字符串资源文件（.grd/.grdp，en-US 原文），精确度高于二手评测。查不到公开依据处标「未验证——建议实操补充」。
> **macOS 特有规则**（源码内注释明确）：原生 macOS 菜单栏与标签右键菜单使用 Title Case（Apple HIG 风格，字符串带 `_MAC` 后缀变体）；其他平台用 sentence case。对齐时 macOS 版必须用 Title Case。

---

## 1. 标签条（Tab Strip）

### 1.1 标签内容
- 1.1.1 标签从左到右依次显示：favicon、标题（超过宽度时尾部省略）、关闭按钮（×）。音频状态时 favicon 位置被音频指示图标替代。
- 1.1.2 加载中：favicon 位置显示旋转加载指示（蓝色转圈）；加载完成后替换为 favicon 或站点图标。加载时关闭按钮位置变为 ×（macOS 上加载标签的关闭按钮仍显示 ×，与 Windows 不同——后者变 × 但点击即关闭）。【细节为实操常识，转圈/替换时机标注：未验证——建议实操补充】
- 1.1.3 音频指示：正在播放的标签 favicon 位置显示扬声器图标；鼠标悬停该图标变为静音按钮（点击仅静音该站点）。标签处于静音状态时图标为带斜线扬声器。
- 1.1.4 关闭按钮：活动标签始终显示 ×；非活动标签悬停整卡时显示 ×（非悬停态隐藏，给标题让位）。【精确出现时机：未验证——建议实操补充】
- 1.1.5 标题加载前显示 "Loading…" 或空。崩溃标签显示悲伤图标。

### 1.2 固定标签（Pinned）
- 1.2.1 固定后标签收缩为仅 favicon 的窄卡（约 46px），无标题、无关闭按钮（悬停也不显示 ×）。
- 1.2.2 固定标签始终位于标签条最左侧区域，排在所有非固定标签之前。
- 1.2.3 取消固定恢复普通标签形态，回到非固定区域末尾。右键菜单项文本：Pin / Unpin（macOS Title Case，源码 `IDS_TAB_CXMENU_PIN_TAB` = "Pin"）。

### 1.3 右键标签完整菜单（macOS Title Case，源码 `tab_menu_model.cc` Build() 顺序）
按源码构建顺序（普通浏览器窗口，非 PWA），启用条件随上下文：
1. New Tab to the Right（`IDS_TAB_CXMENU_NEWTABTORIGHT`；垂直标签模式下显示 "New Tab Below"）
2. Split View 相关（Add Tab to New Split / Swap with Active Split / Arrange Split View，新特性，157 未必默认可见）
3. Focus on Tab Group / Focus on Tabs（tab groups focusing 实验）
4. Add Tab to New Group / Add Tab to Group ▸（有现存组时为子菜单列出各组）
5. Remove from Group（所选标签已在组中时）
6. Move Tab to New Window / Move to Another Window ▸（有其他窗口时为子菜单）
7. Reload
8. Duplicate
9. Pin / Unpin（依据 `WillContextMenuPin` 切换文案）
10. Mute Site / Unmute Site（复数标签时 "Mute Sites"，依据 `WillContextMenuMuteSites`；静音粒度是**站点级**而非单标签）
11. Add Tab to Reading List（登录账户时）
12. Copy Link / Copy Links（多选时复数）
13. Send to Your Devices（多设备同步可用时）
14. Show Tabs Vertically / Show Tabs Horizontally（垂直标签实验开关）
15. （扩展 contextMenus API 注入的项，如有）
16. ——分隔符——
17. Close（`IDS_TAB_CXMENU_CLOSETAB` = "Close"）
18. Close Other Tabs
19. Close Tabs to the Right（`IDS_TAB_CXMENU_CLOSETABSTORIGHT`；RTL 下为 "Close Tabs to the Left"；垂直标签模式显示 "Close Tabs Below"）。右端标签上该项置灰（源码 `IsContextMenuCommandEnabled` 检查）。
- 注：多选标签（⌘点击若干标签）时菜单以复数文案作用于全部选中标签；Glic / AI Mode 分享条目按 feature flag 出现，属 157+ 实验特性。
- macOS 菜单栏另有一个「Tab」菜单（见 §7），两者菜单项高度重合。

### 1.4 收缩与溢出
- 1.4.1 标签数量超出宽度时各标签等比收缩，最小约 ~30px（仅 favicon 可见）。
- 1.4.2 收缩后 Tab Strip 右侧出现**下拉箭头（Tab Search，v 形图标）**，点击打开「Search Tabs」面板（快捷键 ⌘⇧A），列出全部窗口的标签 + Recently Closed，支持搜索。157 的溢出主要靠此面板而非传统 tab-scroller 按钮。【箭头出现阈值与精确布局：未验证——建议实操补充】
- 1.4.3 固定标签不参与收缩（保持固定宽度），仅非固定区收缩。

### 1.5 拖拽
- 1.5.1 按住标签可水平拖动排序；拖出标签条松手 = 移到新窗口（drag-to-window）。
- 1.5.2 拖到另一 Chrome 窗口的标签条可跨窗口移动标签。
- 1.5.3 多选标签（⌘/⇧点选）后拖动整组移动。【RTL/组内拖拽细节：未验证——建议实操补充】

### 1.6 标签相关快捷键（源码 `accelerators_cocoa.mm` kAcceleratorMap，精确）
| 动作 | 快捷键 | 源码依据 |
|---|---|---|
| 新建标签 | ⌘T | IDC_NEW_TAB |
| 关闭当前标签 | ⌘W | IDC_CLOSE_TAB |
| 关闭窗口 | ⌘⇧W | AcceleratorForCloseWindow()（PWA 窗口内为 ⌘W） |
| 重开最后关闭的标签/窗口 | ⌘⇧T | IDC_RESTORE_TAB |
| 切换到第 1–8 个标签 | ⌘1–⌘8 | IDC_SELECT_TAB_0..7（browser_command_controller） |
| 切换到最后一个标签 | ⌘9 | IDC_SELECT_TAB_8 = 最后一个（**不是**第 9 个） |
| 下一个标签 | ⌃⇥（Control-Tab） | IDC_CYCLE_TO_NEXT_TAB |
| 上一个标签 | ⌃⇧⇥ | IDC_CYCLE_TO_PREV_TAB |
| 新建窗口 | ⌘N | IDC_NEW_WINDOW |
| 无痕窗口 | ⌘⇧N | IDC_NEW_INCOGNITO_WINDOW |
| 标签搜索面板 | ⌘⇧A | IDC_TAB_SEARCH |
| 垂直标签折叠切换 | ⌘⇧L | IDC_TOGGLE_VERTICAL_TABS_COLLAPSE（新特性） |
| 分屏 | ⌘⌥N | IDC_NEW_SPLIT_TAB（实验） |
| 反向遍历：历史 Back / Forward | ⌘[ / ⌘] | IDC_BACK/IDC_FORWARD（RTL 下两者互换，源码显式 swap） |
- ⌘1–9 在标签不足时行为：⌘8 超出标签数时无操作或跳到最后（未验证——建议实操补充）。

### 1.7 触控板手势
- 1.7.1 双指左右横扫 = 页面历史 后退/前进（macOS 系统级「在页面间轻扫」手势，Chrome 原生支持，带页面滑动动画）。
- 1.7.2 双指在标签条区域横扫切换标签：**未验证——建议实操补充**（Chrome 不官方声明支持，实测行为依系统版本）。
- 1.7.3 双指捏合进入标签页全屏/管理视图（Tab Overview，系统手势）：未验证——建议实操补充。

---

## 2. Omnibox 地址栏

### 2.1 URL vs 搜索判定（源码 `autocomplete_input.cc` Parse()，规则逐条）
- 2.1.1 输入含**空格且主机部分非法** → QUERY（搜索）。
- 2.1.2 显式 http:// 或 https:// 前缀 → URL。
- 2.1.3 已知 scheme 但非 http(s)（如 `file:`、`view-source:`）：按 scheme 分类表定 URL/QUERY；未知 scheme（如 `site:foo bar`）→ UNKNOWN（默认搜索但提示可导航）；形如 `user:pass@host` 的可解析为 URL。
- 2.1.4 主机是合法 IPv6 → URL；IPv4 需 4 段完整数字（如 192.168.1.1）→ URL，2–3 段（如 1.2）→ QUERY；首段为 0 的 IP → QUERY。
- 2.1.5 主机带**已知 TLD**（公共后缀表）→ URL；未知 TLD 且无其他 URL 特征 → QUERY。
- 2.1.6 以 `/` 或 `\` 结尾（有路径）→ URL。
- 2.1.7 端口号存在（`host:port`）→ URL。
- 2.1.8 `localhost` → URL（RFC6761）；`.example`/`.test`/`.local`/`.internal` 需带子域 → URL。
- 2.1.9 多个非主机组件（端口+路径等）→ URL；仅 `user@host` 且无 TLD → UNKNOWN（更像 email）。
- 2.1.10 单词输入（如 `invalid`、`foo`）→ QUERY。
- 2.1.11 QUERY 时 Enter 走默认搜索引擎；UNKNOWN 时显示「意外搜索」提示条允许改走导航。
- 2.1.12 搜索意图强转：输入含空格一定是 QUERY（如 `new york times`）。

### 2.2 未聚焦 vs 聚焦显示
- 2.2.1 未聚焦：默认**显示完整 URL**（去掉 `https://` scheme；`www.` 前缀同样隐藏）。Chrome 86 起的「仅显示主域」实验（elide to registrable domain）未在 stable 全面铺开——157 stable 默认仍是「隐藏 scheme + 尾部超长省略（elide tail）」。
- 2.2.2 源码确认（`omnibox_view_views.cc`）：文本框采用 `gfx::ELIDE_TAIL`（尾部省略）；聚焦时执行 `SelectAll(true)` 全选并保持 unelide（不省略、可横向滚动）；失焦时 `ElideAfterPress()` 重新收缩。
- 2.2.3 View 菜单提供 **Always Show Full URLs**（`IDS_CONTEXT_MENU_SHOW_FULL_URLS`，IDC_SHOW_FULL_URLS）勾选项，开启后取消隐藏 scheme。
- 2.2.4 ⌘L 聚焦：全选当前 URL 文本（再按一次恢复选中/清除选择的行为——未验证——建议实操补充）。

### 2.3 建议下拉组成与排序
- 2.3.1 输入前缀建议来源：历史URL（HistoryURL provider）、书签（Bookmark provider）、搜索建议（Search provider，默认搜索引擎下发）、**clipboard 建议**（剪贴板含 URL/文本/图片时出现「Link you copied」「Text you copied」「Image you copied」行）、零前缀建议（聚焦即显示，需登录）。
- 2.3.2 每行显示：图标（历史=时钟、书签=星、搜索=放大镜、剪贴板=剪贴板图标）+ 匹配文本（**加粗**显示匹配片段）+ 副标题（URL 或 "Google Search"）。
- 2.3.3 排序由各 provider 的 relevance 分数合成（源码注释：match/history/bookmark/adaptive 分量），默认首行**自动选中**（inline autocompletion 直接补全到输入框并以灰色显示补全部分）；↓↑ 键选择，Esc 关闭。
- 2.3.4 可用键盘删除建议：选中历史/书签建议后 ⇧⌫（Windows 为 Shift+Del）移除该历史记录。
- 2.3.5 建议条目上悬停显示 X 按钮（"Remove suggestion"）。
- 2.3.6 精确分数与最终排序权重：不公开（内部打分），对齐时只需复现「URL 类通常优先于纯搜索、后缀匹配历史优先」的经验序。【未验证——建议实操补充】

### 2.4 ⌘L / 右键菜单
- 2.4.1 ⌘L 聚焦 omnibox（IDC_FOCUS_LOCATION）；⌥⌘F = 聚焦并搜索网页内当前选中词（"Search the Web for…"，IDC_FOCUS_SEARCH）。
- 2.4.2 omnibox 右键菜单（系统 textfield 菜单 + Chrome 项）：Cut / Copy / Paste / **Paste and Go to <URL>**（剪贴板为 URL 时）/ **Paste and Search for "…"**（剪贴板为普通文本时）——源码 `IDS_PASTE_AND_GO`、`IDS_PASTE_AND_SEARCH`。另有 Select All、Clear input（`IDS_OMNIBOX_CLEAR_ALL`）。macOS 上还出现"粘贴并前往"对应 Paste and Go 的系统变体。【完整逐项与 macOS 系统菜单合并结果：未验证——建议实操补充】

### 2.5 站点信息图标（左侧调音符/tune 图标）
- 2.5.1 点击左侧图标打开 Site Information 弹出：头部显示站点名 + 权限行（每项权限一个可点击入口）+ **Cookies and site data** 行 + **Site settings** 链接 + **Show connection details**（`IDS_PAGE_INFO_SECURITY_SUBPAGE_BUTTON`，安全页子页）。
- 2.5.2 安全摘要文案（`page_info_strings.grdp`）：Connection is secure / Connection is not secure / Your connection to this site is not fully secure（混合内容）。
- 2.5.3 详情子页（Show connection details）：Certificate is valid、TLS 版本与加密套件文案（"The connection uses TLS 1.3."、"encrypted and authenticated using AES_128_GCM…"）、Certificate details 入口。
- 2.5.4 非 https 页图标为"调音符"（调节滑块图标）；https 为锁图标；含混合内容/危险状态有对应警示变体。
- 2.5.5 弹出权限区每项可展开（"Allow on every visit" / "Manage" 去设置）。

### 2.6 刷新按钮三变体（长按/右键）
源码确认存在长按菜单，三选项（`IDS_RELOAD_MENU_*`）：
1. Normal Reload（正常重载）
2. Hard Reload（忽略单个资源缓存）
3. Empty Cache and Hard Reload（清空该站缓存并硬重载）
对应快捷键：⌘R 普通刷新；⌘⇧R 硬刷新（IDC_RELOAD_BYPASSING_CACHE）。
【长按 vs 右键在 macOS 上的触发方式：未验证——建议实操补充】

### 2.7 缩放与权限指示（omnibox 内）
- 2.7.1 非默认缩放时 omnibox 右端出现缩放指示：显示如 "110%" 的按钮，悬停 tooltip "Zoom: 110%"（`IDS_TOOLTIP_ZOOM`）。点击弹出 Zoom Bubble：−/100%/+/Reset to default zoom level 按钮（`IDS_ZOOM_SET_DEFAULT`），带 Zoom In/Out 可访问名（Make text larger / smaller）。
- 2.7.2 权限使用中指示：站点正在使用摄像头/麦克风/位置等时，omnibox 左侧图标区出现对应图标，点击打开权限弹出（含 "Stop"/"Manage" 动作）。
- 2.7.3 通知被自动屏蔽、剪贴板读写、二维码生成器、安装 PWA 等图标按需出现于 omnibox 右侧 page action 区。
- 2.7.4 扩展导致缩放时 tooltip 特别文案："This page was zoomed by the … extension"。

---

## 3. 页面层

### 3.1 右键菜单各变体（源码 `render_view_context_menu.cc`，逐变体逐项）
**A. 空白处（无选中文本，页面菜单 ITEM_GROUP_PAGE）**：
1. Exit Full Screen（仅全屏中）
2. Back / Forward / Reload（各按历史可用性置灰）
3. Save As…（`IDS_CONTENT_CONTEXT_SAVEPAGEAS`）
4. Print…
5. Translate to <语言>（可翻译时）
6. Listen to This Page / Open in Reading Mode（按 feature）
7. Cast…（Media Router 可用时）
8. Create QR Code for This Page（IDC_GENERATE_QR_CODE）
9. Send to Your Devices（可用时）
10. （Lens/Glic/Memory 相关实验项）
11. ——分隔——
12. Inspect（`IDS_CONTENT_CONTEXT_INSPECTELEMENT` = "Inspect"；开发者菜单组）
- 注：View Page Source（⌥⌘U）主要在开发者子菜单/Windows 菜单；页面右键的简化菜单（MenuSimplification）布局随 flag 变化，stable 默认以上传统序为准。【stable 精确项序：未验证——建议实操补充】

**B. 链接上（`AppendLinkItems`）**：
1. Open Link in New Tab
2. Open Link in New Window
3. Open Link in Incognito Window
4. （Open Link in Split View，实验）
5. Open Link With…（协议处理器存在时）
6. ——分隔——
7. Save Link As…
8. Copy Link Address（`IDS_CONTENT_CONTEXT_COPYLINKLOCATION`）
9. Copy Link Text（`IDS_CONTENT_CONTEXT_COPYLINKTEXT`）
10. Add Link to Reading List（登录时）
11. Open Link in <已装 PWA> / Open Link As ▸（多 Profile 时）

**C. 图片上（`AppendImageItems`）**：
1. Open Image in New Tab
2. Save Image As…
3. Copy Image
4. Copy Image Address
5. Search Image with Google Lens（`IDS_CONTENT_CONTEXT_SEARCHLENSFORIMAGE`；旧版为 "Search Google for image"）
6. Create QR Code（无链接图片时）
7. Load Image（仅当图片加载被省流拦截时出现 "Load Image"）
（若图片同时是链接，前面叠加链接菜单组）

**D. 选中文本上（ITEM_GROUP_COPY + SEARCH_PROVIDER）**：
1. Copy
2. Copy Link to Highlight（部分站点支持时，`IDS_CONTENT_CONTEXT_COPYLINKTOTEXT`）
3. Search Google for "…"（`IDS_CONTENT_CONTEXT_SEARCHWEBFOR`）
4. （Glic/AI 询问项，实验）
5. Translate Selection to <语言>（部分翻译，实验）
6. Listen to This Page（有时）

**E. 视频上（`AppendVideoItems`）**：
1. Picture in picture（勾选项）
2. ——分隔——
3. Loop（勾选）
4. Show All Controls（勾选）
5. ——分隔——
6. Open Video in New Tab
7. Save Video Frame As… / Copy Video Frame（实验 flag）
8. Save Video As…
9. Copy Video Address
10. Cast…

**F. 音频上（`AppendAudioItems`）**：
1. Loop（勾选）/ Show All Controls（勾选）
2. Open Audio in New Tab
3. Save Audio As…
4. Copy Audio Address

**G. 可编辑文本框（`AppendOtherEditableItems`）**：
1. Undo / Redo（**macOS 特例：始终显示**，因右击会选中最接近的词——源码显式 `#if IS_MAC` 分支）
2. ——分隔——
3. Cut / Copy / Paste
4. Paste As Plain Text（`IDS_CONTENT_CONTEXT_PASTE_AND_MATCH_STYLE`；macOS 菜单栏对应 ⌥⌘V）
5. Select All
6. （拼写建议列表在顶部；Add to Dictionary）
7. （搜索选中/翻译等附加项按可用性）

### 3.2 页内查找 ⌘F（find_in_page_strings.grdp 精确文案）
- 3.2.1 ⌘F 打开浏览器窗口**右上角**浮动的 Find 栏（非页面内嵌）。
- 3.2.2 组成：输入框 + 匹配计数 "n/m"（`IDS_FIND_IN_PAGE_COUNT` = "ACTIVE/TOTAL"）+ 上一处(Previous)/下一处(Next) 按钮 + 关闭按钮("Close find bar")。无结果时计数显示 "0/0" 且输入框**变红**。
- 3.2.3 ⌘G 下一个 / ⌘⇧G 上一个；Enter 也可下一个（未验证方向惯例——建议实操补充）；Esc 关闭。
- 3.2.4 匹配项逐个高亮：当前项为**橙黄色**大高亮，其余项黄色小高亮（Find Bar 出现时页面其余内容压暗为新 macOS 版行为——未验证——建议实操补充）。
- 3.2.5 大小写：默认大小写**不敏感**；存在 "Match case" 勾选按钮（字符串 `IDS_FIND_IN_PAGE_MATCH_CASE_TOOLTIP` 已在源码但标注 `translateable=false`、feature kFindInPageMatchCase 未启用——157 stable 尚无此按钮，即无大小写开关）。
- 3.2.6 输入实时增量查找；每键更新计数。
- 3.2.7 关闭后再次 ⌘F 恢复上次查找词并全选。
- 3.2.8 菜单栏路径：Edit ▸ Find ▸ Find… / Find Next / Find Previous / Use Selection for Find（⌘E）/ Jump to Selection（⌘J）。

### 3.3 缩放
- 3.3.1 ⌘+（实际注册的是 ⌘⇧=，即 ⌘Shift+=；US 键盘 ⌘= 也生效，源码注释确认）/ ⌘− / ⌘0（复位，IDC_ZOOM_NORMAL）。
- 3.3.2 缩放步进为固定预设档：25%–500%，常用序列 67/80/90/100/110/125/150/175/200…（`zoom::PageZoom::PresetZoomFactors`）。
- 3.3.3 **按源（origin）记忆**：每站点缩放持久保存（除 chrome:// 内部页），重开该站仍生效。
- 3.3.4 指示位置：omnibox 右端缩放按钮（见 §2.7.1）；点击弹出缩放气泡含 Reset。
- 3.3.5 全局默认缩放（设置页）独立于每站记忆。
- 3.3.6 菜单栏：View ▸ Zoom In / Zoom Out / Actual Size。

---

## 4. 历史 / 下载 / 书签

### 4.1 历史 ⌘Y（chrome://history）
- 4.1.1 ⌘Y 打开全量历史页（IDC_SHOW_HISTORY）。页面 Web UI：搜索框（Search history）+ 按日期分组（今天/昨天/更早）的列表，每行显示页面标题+URL+时间，悬浮显示删除入口；左侧栏含 Tabs from other devices。
- 4.1.2 分组方式：按天分组倒序；同日多访合并显示访问次数。
- 4.1.3 搜索支持模糊匹配标题与 URL。
- 4.1.4 批量删除：多选 + Delete；单条 hover 显示菜单（Delete / Delete from history）。

### 4.2 最近关闭
- 4.2.1 菜单栏 History ▸ Recently Closed 段（`IDS_HISTORY_CLOSED_MAC` = "Recently Closed"）：列出最近关闭的标签与窗口，窗口项显示 "N tabs"（`IDS_RECENTLY_CLOSED_WINDOW`）。
- 4.2.2 关闭的标签组显示 "组名 - N tabs"，恢复条目 Restore Group。
- 4.2.3 ⌘⇧T 重开**最近一次**关闭的对象（先标签后窗口，递归可继续恢复更早的）；File ▸ Reopen Closed Tab（`IDS_REOPEN_CLOSED_TABS_MAC` = "Reopen Closed Tab"）。
- 4.2.4 Tab Search 面板（⌘⇧A）内也含 Recently Closed 段，可点击恢复单项。

### 4.3 收藏 ⌘D
- 4.3.1 ⌘D（IDC_BOOKMARK_THIS_TAB）弹出书签气泡（页面右上附近）：Name（预填页面标题）+ Folder（下拉，默认 "Bookmarks Bar"，`IDS_BOOKMARK_BAR_FOLDER_NAME`；其他可选 Other Bookmarks / Mobile Bookmarks / Choose Another Folder...）+ Done / Remove。
- 4.3.2 未收藏时星形按钮 tooltip "Bookmark this tab"（`IDS_TOOLTIP_STAR`）；已收藏 tooltip "Edit bookmark for this tab"（`IDS_TOOLTIP_STARRED`），图标实心蓝星。
- 4.3.3 已收藏页面按 ⌘D 再次弹出气泡可编辑或 **Remove**（`IDS_BOOKMARK_BUBBLE_REMOVE_BOOKMARK`）；气泡标题 "Bookmark added"（`IDS_BOOKMARK_BUBBLE_PAGE_BOOKMARKED`），编辑态标题 "Edit bookmark"。
- 4.3.4 ⇧⌘D = Bookmark All Tabs（`IDS_BOOKMARK_ALL_TABS_MAC`），弹窗输入组名，将全部标签存入新文件夹。
- 4.3.5 Choose Another Folder 打开完整书签编辑器（Bookmark Editor，Name/URL/New Folder 按钮）。

### 4.4 书签栏 ⇧⌘B
- 4.4.1 ⇧⌘B 切换书签栏显示（IDC_SHOW_BOOKMARK_BAR）；菜单 View ▸ Always Show Bookmarks Bar。
- 4.4.2 项显示 favicon+标题；文件夹可直接点击展开子菜单；右侧 ⌥ 按住时 "Hidden bookmarks" 溢出按钮（`IDS_BOOKMARK_BAR_OVERFLOW_BUTTON_TOOLTIP`）收纳放不下的项。
- 4.4.3 书签右键菜单：Open in New Tab / Open in New Window / Open in Incognito Window / （Open All、Open All (N)、Open All in New Window/Incognito/Tab Group——文件夹上，`IDS_BOOKMARK_BAR_OPEN_ALL_COUNT` 系列）/ Rename… / Delete / Copy（剪切/粘贴）/ Add Folder…（空白处）/ Hide Bookmarks Bar（条上空白处）/ Manage（打开 chrome://bookmarks）。
- 4.4.4 拖拽：书签间拖动排序；拖入文件夹；拖到窗口区打开为链接（拖拽目标反馈——未验证——建议实操补充）。
- 4.4.5 Bookmarks 菜单栏：Open Bookmark Manager（⌥⌘B）/ ——分隔—— / Bookmark This Tab…（⌘D）/ Bookmark All Tabs…（⇧⌘D）/ ——分隔—— / 其他书签文件夹（含书签栏文件夹展开树）。

### 4.5 下载
- 4.5.1 下载开始时：工具栏出现**下载气泡按钮**（圆形图标带进度环/箭头）；Chrome 117 起取代旧底部下载栏，锚定 omnibox 右侧工具栏（右端）。自动弹出最近下载列表（partial view）。
- 4.5.2 气泡内容：头部 "Recent download history"（`IDS_DOWNLOAD_BUBBLE_HEADER_LABEL`）+ 每项行（文件图标/文件名/状态行 "100/120 MB • Opening in 10 seconds…" `IDS_DOWNLOAD_BUBBLE_DOWNLOAD_STATUS_MESSAGE_WITH_SEPARATOR` / 站点来源行 From <origin>）+ 行内快捷按钮（进行中：Cancel / Pause / Resume；完成：Open / Show in Finder；`IDS_DOWNLOAD_BUBBLE_OPEN_QUICK_ACTION` 等）+ 底部链接 **Full download history**（打开 chrome://downloads 新标签，footer tooltip "Show full download history in a new tab"）。
- 4.5.3 危险文件：显示警告条（Download suspicious file / Open anyway 等 `IDS_DOWNLOAD_BUBBLE_CONTINUE_SUSPICIOUS_FILE`）。
- 4.5.4 下载页 chrome://downloads：⌘⇧J（IDC_SHOW_DOWNLOADS）直达；菜单 Window ▸ Downloads。页面含搜索、Clear all、每项 Pause/Resume/Cancel/Show in Finder/Open，删除后 toast "Deleted … from download history, but it's still on your device"。
- 4.5.5 macOS 上 "Show in Folder" 对应 Finder 中显示（Reveal）。精确按钮标签（Open with Finder…）：未验证——建议实操补充。
- 4.5.6 多个并行下载进度在工具栏按钮上以环形进度聚合显示。

---

## 5. 新标签页（NTP）

- 5.1.1 布局：居中 Google 搜索框（placeholder "Search Google or type a URL" 同 omnibox），下方两行"快捷方式"（Most visited tiles，favicon+标题，默认自动按访问频率生成），右下角 **Customize Chrome** 按钮（铅笔图标）。
- 5.1.2 快捷方式默认自动填充最常访问站点；每个 tile 右上 ··· 菜单（Remove / Edit shortcut）；可手动添加。Customize 中 Shortcuts 面板可切 "My shortcuts / Most visited"。
- 5.1.3 Customize Chrome 面板（右侧抽屉）：Appearance（Background 壁纸/Color and theme 主题色）、Cards（如 Shopping insights 等，按地区特性）、Shortcuts。
- 5.1.4 无痕 NTP 为深色隐私说明页；企业管控/访客模式显示对应说明文案（`IDS_NEW_TAB_GUEST_SESSION_HEADING` = "You're browsing as a Guest"）。
- 5.1.5 主题背景图片署名显示在底部（attribution）。
- 5.1.6 157 时代 NTP 搜索框可能与 AI Mode/Gemini 入口整合（`IDS_NTP_ACTION_CHIP_STARTER_*`），灰度不一。【当前 stable 具体形态：未验证——建议实操补充】

---

## 6. 提示与错误

### 6.1 权限提示（源码 `permissions_strings.grdp`，嵌入口径）
- 6.1.1 结构：地址栏下方左侧弹出权限气泡/chip，文案 "example.com wants to" + 动词短语（`IDS_PERMISSIONS_BUBBLE_PROMPT`）。标准动词短语：位置 = "Know your location"（`IDS_GEOLOCATION_INFOBAR_PERMISSION_FRAGMENT`）；摄像头 = "Use your cameras"（**复数**，源码如此）；麦克风 = "Use your microphones"；摄像头+麦克风 = 两行并列；通知 = "Show notifications"；剪贴板 = "See text and images copied to the clipboard"；本地网络 = "Access other devices on your local network"；MIDI = "Control and reprogram your MIDI devices"；动作传感器 = "Use your motion sensors"。
- 6.1.2 按钮组：**Allow / Don't allow**（通知、剪贴板等低危）；**Allow this time / Allow on every visit / Never allow**（位置、媒体等含一次性授权——`IDS_PERMISSION_ALLOW_THIS_TIME`、`IDS_PERMISSION_ALLOW_EVERY_VISIT`、`IDS_PERMISSION_NEVER_ALLOW`）。
- 6.1.3 位置请求含精确度选择：Precise（Exact location）/ Approximate（Neighborhood）两勾选。
- 6.1.4 未决请求在 omnibox 左侧显示"待处理"图标（chip）；用户无操作时请求过期消失。
- 6.1.5 处理结果以 toast 确认（"Allowed" / "Not allowed"）并撤销按钮。
- 6.1.6 多权限合并提示；屏幕阅读器公告 "Permission requested, press F6 to respond"。

### 6.2 beforeunload 弹窗（javascript_dialogs_strings.grdp 精确文案）
- 6.2.1 标题 "Leave site?"，正文 "Changes you made may not be saved."，按钮 **Leave**（确认离开）/ Cancel（取消）。PWA 中标题 "Leave app?"。
- 6.2.2 导航前重载拦截变体：标题 "Reload site?"，按钮 **Reload**。
- 6.2.3 JS alert/confirm/prompt 标题 "<origin> says"，iframe 中 "An embedded page at <origin> says"。重复弹窗时附勾选框 **"Prevent this page from creating additional dialogs"**。
- 6.2.4 自动忽略：同一页面短时间内第二次 JS 弹窗直接显示勾选框且不自动勾选（细节未验证——建议实操补充）。

### 6.3 错误页类型（error_page_strings.grdp 标题）
- 6.3.1 DNS/不可达："This site can't be reached"（`IDS_ERRORPAGES_HEADING_NOT_AVAILABLE`）；"www.x.com page can't be found"（404）；"No internet" / "You're offline"；"Your connection was interrupted"；"This site can't provide a secure connection"；"This page isn't working"（5xx）；"Access to … was denied"；"This page is blocked"（企业/家长管控）；"This site can't be loaded from the cache"。
- 6.3.2 每页含错误码（如 ERR_NAME_NOT_RESOLVED）、Try Again/Reload 按钮、诊断建议列表（检查网络电缆、DNS、代理防火墙等）。SSL 错误页可 "Advanced → Proceed to <host> (unsafe)"。
- 6.3.3 沙盒/崩溃页（Aw, Snap! / He's Dead Jim 系列见 new_or_sad_tab_strings）："Oh no!" 崩溃页含 Reload 按钮。

---

## 7. macOS 特有

### 7.1 菜单栏结构（源码 `main_menu_builder.mm` 逐项，全部 Title Case）
**App 菜单（Chrome）**：
1. About Google Chrome →（About 面板）
2. Preferences…（⌘, → 设置页）
3. ——
4. Delete Browsing Data…
5. Import Bookmarks and Settings…
6. ——
7. Services ▸（系统服务子菜单，注入系统项）
8. ——
9. Hide Google Chrome（⌘H）
10. Hide Others（⌥⌘H）
11. Show All
12. ——
13. Warn Before Quitting (⌘Q)（勾选项，开启后需按住 ⌘Q 退出）
14. Quit Google Chrome（⌘Q）

**File 菜单**：
1. New Tab（⌘T）
2. New Window（⌘N）
3. New Incognito Window（⌘⇧N）
4. Reopen Closed Tab（⌘⇧T）
5. Open File…（⌘O）
6. Open Location…（⌘L，功能同聚焦 omnibox）
7. ——
8. Close Window（⌘⇧W）
9. Close All Windows（⌥⌘W，长按 ⌥ 的 alternate 项）
10. Close Tab（⌘W）
11. Save Page As…（⌘S）
12. ——
13. Share ▸（系统分享子菜单）
14. ——
15. Print…（⌘P）
16. Print Using System Dialog…（⌥⌘P，alternate 项）

**Edit 菜单**（标准 AppKit + 浏览器扩展）：
1. Undo ⌘Z / Redo ⇧⌘Z
2. Cut ⌘X / Copy ⌘C / Paste ⌘V / **Paste and Match Style**（⌥⌘V，作用于页面可编辑区；页面右键对应项为 "Paste As Plain Text"）/ Delete / Select All ⌘A
3. Find ▸：Search the Web…（⌥⌘F）/ —— / Find… ⌘F / Find Next ⌘G / Find Previous ⇧⌘G / Use Selection for Find ⌘E / Jump to Selection ⌘J
4. Spelling and Grammar ▸（⌘: 显示检查面板、⌘; Check Document、边打边查、检查语法）
5. Substitutions ▸ / Transformations ▸（大写/小写/Capitalize）/ Speech ▸（朗读）
6. （系统注入 Start Dictation…、Emoji & Symbols）

**View 菜单**：
1. Always Show Bookmarks Bar（⇧⌘B）
2. Always Show Toolbar in Full Screen
3. Always Show Full URLs（omnibox 显完整 URL 勾选）
4. Show <Lens> Shortcut（Lens 快捷图标开关）
5. Show <AI> Shortcut（AI 入口开关）
6. Show Search Tools（按实验）
7. Show Tabs Vertically / （垂直标签时的折叠项，⌘⇧L）
8. Customize Touch Bar…（无 Touch Bar 机型隐藏）
9. ——
10. Stop（⌘.）
11. Reload This Page（⌘R）/ Force Reload This Page（⌥⌘R，alternate）
12. ——
13. Enter Full Screen（⌃⌘F；fn F 也注册：AcceleratorForEnterFullscreen() = fn+F）
14. Actual Size（⌘0）/ Zoom In（⌘⇧=）/ Zoom Out（⌘−）
15. ——
16. Cast…
17. ——
18. Developer ▸：View Source（⌥⌘U）/ Developer Tools（⌥⌘I）/ Inspect Elements（⌥⌘C）/ JavaScript Console（⌥⌘J）/ Allow JavaScript from Apple Events（勾选）

**History 菜单栏**：
1. Home（⇧⌘H）
2. Back（⌘[）/ Forward（⌘]）
3. —— Recently Closed 段（动态填充最近关闭项）
4. —— History 段（动态填充最近访问，由 HistoryMenuBridge 填充，按时间排序）
5. Show Full History（⌘Y）

**Bookmarks 菜单栏**：
1. Open Bookmark Manager（⌥⌘B）/ Open Bookmark Manager V2（MenuSimplification 开启时不同字符串）
2. Bookmark This Tab…（⌘D）
3. Bookmark All Tabs…（⇧⌘D）
4. —— 其余文件夹书签树动态填充

**Profiles 菜单**：动态（多 Profile 切换/编辑）。

**Tab 菜单**（菜单栏特有，Title Case）：
1. New Tab to the Right
2. Select Next Tab（⌃⇥）/ Select Previous Tab（⌃⇧⇥）
3. Duplicate Tab（⌥点击普通 Duplicate 的 alternate 变体为 Duplicate Target Tab）
4. Mute Site
5. Pin Tab / Unpin Tab
6. Group Tab
7. Close Other Tabs
8. Close Tabs to the Right
9. Move Tab to New Window
10. Add Tab to New Split（实验）
11. Search Tabs…（⌘⇧A）
（源码确认 ⌥-alternate 变体：Duplicate/Mute/Pin/Group Target Tab，按住 Option 时菜单项替换为作用于特定标签）

**Window 菜单**：
1. Minimize（⌘M）/ Zoom
2. ——
3. Show As Tab（弹出型窗口转标签）
4. Name Window…（命名窗口）
5. ——
6. Downloads（⌘⇧J）/ Extensions / Task Manager（⇧Esc 系统级——未验证，建议实操补充）
7. ——
8. Bring All to Front
9. （打开窗口列表动态填充，系统行为）

**Help 菜单**：
1. Report an Issue…
2. Google Chrome Help（⇧⌘/ 即 ⇧⌘?）
3. （系统注入搜索框）

### 7.2 深浅色与全屏
- 7.2.1 深浅色跟随系统（Chrome 设置内无主题明暗开关时用系统 Appearance；另支持 force dark 增强实验）。Chrome 主题与应用框架（菜单栏、弹窗）由系统外观决定。
- 7.2.2 全屏：⌃⌘F（Control-Command-F，标准 macOS）或 fn+F；全屏中工具条与标签条自动隐藏（immersive mode），移动鼠标到顶部边缘重现；View ▸ Always Show Toolbar in Full Screen 控制保持显示。
- 7.2.3 全屏内菜单栏仍可下拉显示。
- 7.2.4 Warn Before Quitting 为 macOS 独有防误退机制：按住 ⌘Q 直至提示后再松手退出。
- 7.2.5 深浅色下各弹窗（权限、下载、缩放）均随系统切换渲染。

---

## 8. macOS 快捷键总表（浏览器相关，源码精确核对）

| 快捷键 | 动作 | 源码依据 |
|---|---|---|
| ⌘T | 新建标签 | IDC_NEW_TAB |
| ⌘W | 关闭标签 | IDC_CLOSE_TAB |
| ⌘⇧W | 关闭窗口 | IDC_CLOSE_WINDOW |
| ⌘⇧T | 重开最后关闭的标签 | IDC_RESTORE_TAB |
| ⌘N / ⌘⇧N | 新窗口 / 新无痕窗口 | IDC_NEW_WINDOW / IDC_NEW_INCOGNITO_WINDOW |
| ⌘1–8 | 跳第 1–8 个标签 | IDC_SELECT_TAB_0..7 |
| ⌘9 | 跳最后一个标签 | IDC_SELECT_TAB_8 |
| ⌃⇥ / ⌃⇧⇥ | 下/上一标签 | IDC_CYCLE_TO_NEXT/PREV_TAB |
| ⌘⇧A | 搜索标签（Tab Search） | IDC_TAB_SEARCH |
| ⌘L | 聚焦地址栏 | IDC_FOCUS_LOCATION |
| ⌥⌘F | 用选中词搜索 | IDC_FOCUS_SEARCH |
| ⌘[ / ⌘] | 后退 / 前进 | IDC_BACK / IDC_FORWARD |
| ⌘R / ⌘⇧R | 刷新 / 强制刷新（绕过缓存） | IDC_RELOAD / IDC_RELOAD_BYPASSING_CACHE |
| ⌘. | 停止加载 | IDC_STOP |
| ⌘D / ⇧⌘D | 收藏本页 / 全部标签 | IDC_BOOKMARK_THIS_TAB / IDC_BOOKMARK_ALL_TABS |
| ⌥⌘B | 书签管理器 | IDC_SHOW_BOOKMARK_MANAGER |
| ⇧⌘B | 书签栏开关 | IDC_SHOW_BOOKMARK_BAR |
| ⌘Y | 历史页 | IDC_SHOW_HISTORY |
| ⌘⇧J | 下载页 | IDC_SHOW_DOWNLOADS |
| ⌘F / ⌘G / ⌘⇧G | 查找 / 下一个 / 上一个 | IDC_FIND / IDC_FIND_NEXT / IDC_FIND_PREVIOUS |
| ⌘E / ⌘J | Use Selection for Find / Jump to Selection | macOS 菜单栏专属 |
| ⌘+（⌘⇧=）/ ⌘− / ⌘0 | 放大 / 缩小 / 复位缩放 | IDC_ZOOM_PLUS / MINUS / NORMAL |
| ⌘P / ⌥⌘P | 打印 / 系统对话框打印 | IDC_PRINT / IDC_BASIC_PRINT |
| ⌘S | 保存页面 | IDC_SAVE_PAGE |
| ⌘O | 打开文件 | IDC_OPEN_FILE |
| ⇧⌘H | 主页 | IDC_HOME |
| ⌥⌘I / ⌥⌘J / ⌥⌘C | DevTools / 控制台 / 检查元素 | IDC_DEV_TOOLS / CONSOLE / INSPECT |
| ⌥⌘U | 查看源码 | IDC_VIEW_SOURCE |
| ⌘⇧BSP（退格） | 删除选中历史/建议 | 删除建议惯例（Windows ⇧Del 对应） |
| ⌃⌘F | 进入/退出全屏 | IDC_FULLSCREEN |
| ⌘, | 偏好设置（设置页） | IDC_OPTIONS |
| ⇧⌘⌫ | 清除浏览数据对话框 | IDC_CLEAR_BROWSING_DATA |
| ⌘Q | 退出（可配 Warn Before Quitting） | IDC_EXIT |
| ⌘M / ⌘H | 最小化 / 隐藏应用 | IDC_MINIMIZE_WINDOW / IDC_HIDE_APP |
| ⇧⌘/ (⇧⌘?) | 帮助页 | IDC_HELP_PAGE_VIA_MENU |
| ⌥⌘I（Google Chrome 品牌） | 报告问题 | IDC_FEEDBACK |
| ⌘A | 全选（页面/omnibox/文本框内） | IDC_CONTENT_CONTEXT_SELECTALL |
| ⌘X / ⌘C / ⌘V / ⌥⌘V | 剪切/复制/粘贴/无格式粘贴（可编辑区） | IDC_CONTENT_CONTEXT_* |
| ⇧⌘I | 邮寄页面位置（email page location） | IDC_EMAIL_PAGE_LOCATION |
| ⌥N（实验） | 新建分屏标签 | IDC_NEW_SPLIT_TAB |
| ⌘⇧L（实验） | 折叠垂直标签 | IDC_TOGGLE_VERTICAL_TABS_COLLAPSE |
| ⌘⇧F | 全屏中始终显示工具条 | IDC_TOGGLE_FULLSCREEN_TOOLBAR |

未注册（macOS 无此快捷键）：数字键盘缩放、Ctrl+数字直达窗口等 Windows 专属项。⌘⌥←/→ 移动标签顺序：**非默认**（源码无此映射，属第三方扩展——勿对齐）。

---

## 来源

**Chromium 源码（GitHub 官方镜像 chromium/chromium，main 分支，拉取于 2026-11-29，对应 Chrome 160 dev 主线）**——本报告菜单/快捷键/文案的第一手依据：
- chrome/browser/ui/tabs/tab_menu_model.cc —— 标签右键菜单逐项
- chrome/browser/ui/cocoa/main_menu_builder.mm —— macOS 菜单栏九个菜单逐项
- chrome/browser/ui/cocoa/accelerators_cocoa.mm —— macOS 快捷键表
- chrome/browser/ui/browser_command_controller.cc —— 标签选择命令（⌘1–9）
- chrome/browser/renderer_context_menu/render_view_context_menu.cc —— 页面右键菜单所有变体
- components/omnibox/browser/autocomplete_input.cc —— URL vs 搜索判定规则
- chrome/browser/ui/views/omnibox/omnibox_view_views.cc —— omnibox 聚焦/全选/省略行为
- chrome/browser/ui/views/find_bar_view.cc + components/find_in_page_strings.grdp —— 查找栏
- chrome/browser/ui/views/location_bar/zoom_bubble_view.cc —— 缩放气泡
- chrome/browser/ui/views/bookmarks/bookmark_bubble_view.cc —— 书签气泡
- chrome/app/bookmarks_strings.grdp / components/bookmark_bar_strings.grdp / components/bookmark_component_strings.grdp —— 书签文案（含 star tooltip）
- components/permissions_strings.grdp + chrome/browser/ui/views/permissions/embedded_permission_prompt_ask_view.cc —— 权限提示文案
- components/javascript_dialogs_strings.grdp —— beforeunload / JS 对话框文案
- components/error_page_strings.grdp —— 错误页标题
- components/page_info_strings.grdp —— 站点信息弹出文案
- chrome/app/generated_resources.grd / chromium_strings.grd（en-US 原文）—— 全部菜单字符串
- chrome/app/resources/generated_resources_en-GB.xtb —— 翻译校验参考
- chrome/VERSION —— 源码版本号

**公开网页**：
- Chrome Release Channels（dev.chromium.org/getting-involved/dev-channel）—— stable 4 周发版节奏
- LambdaTest Latest Versions（lambdatest.com/latest-version）—— Chrome Stable 157（157.0.8103.79，2026-11-11）
- Chrome 86 地址栏 elide 实验（oschina.net/news/117951）—— 历史背景
- Download bubble 迁移（php.cn 多篇，Chrome 117 引入）—— 下载气泡背景
- Google Chrome tips（google.cn/chrome/tips）—— 标签组操作参考

**标注「未验证——建议实操补充」的项**建议在真机 Chrome 157 stable 上实测：转圈与关闭按钮出现时机、⌘8 越界行为、触控板切换标签、长按刷新在 macOS 的触发方式、stable 中 MenuSimplification 各实验项的默认态、NTP AI 入口形态、Finder 精确按钮文案。
