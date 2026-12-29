# ExecPlan：任务标签页对齐 Tabbit 标签组形态（B-034）

状态：进行中 · 2026-12-14 立项

## 背景与取证结论

PIB 的任务标签页目前在 tab 条上逐个显示文字徽标（`ROLE_LABEL`：临时 / 结果 / 待接管，
`plugin-top-tabs/TabStrip.tsx` 与 `plugin-vertical-tabs/TabRail.tsx` 的 `.role` span）。

Tabbit 2.0.47 实测（2026-12-14，Computer Use + AX + CDP，证据
`docs/research/tabbit/evidence/W-tab-task-group/`，截图未随库分发）：

- 云端任务执行时 agent 新开的标签页（即使同 URL 已有用户 tab 也新开副本）收进一个
  **原生标签组**，组名 =「任务：<会话标题>」（随会话标题更新，组名可编辑）。
- 组有桃棕色圆点（实测峰值 `#B28F67`，chip 背景 `#3D3D3D`、tab 条底 `#333333`）。
- 组 chip 可折叠（AX：`分组"任务：X"- N 个标签页 • 成员… - 已收起`，成员 tab 从
  AX/条上隐藏，只剩圆点+组名+箭头）；展开后成员 tab 内联显示在 chip 后。
- 点击折叠 chip 的展开箭头会打开 **「标签组首页」**（`web.tabbit.com/group-home/{id}`）：
  组标题（可编辑、带铅笔入口）+ 成员卡片（favicon、标题、页面预览缩略图、单卡关闭）+
  「收藏全部」按钮 + 「新建标签页」占位卡。
- 窗口标题对组内 tab 追加「属于“任务：X”群组」。
- **任务页本身没有任何逐 tab 文字/角标徽标**；任务结束后标签页不自动关闭。
- 会话 tab 本身也是组成员（PIB 的会话同样由新标签页承载，但按产品决策不进入任务组，此差异保留）。

用户拍板（2026-12-14）：方案 A，完整对齐——任务标签页收进「任务：<会话名>」标签组
（圆点 + 组名 + 折叠箭头 + 组首页），同时删除逐 tab 文字徽标。

## 设计

### 数据模型（阶段 1）

- `shared/ipc.ts`：`TabSummary` 增 `taskGroupId?: string`；`TaskPageRole` 保留（内部
  语义不变：result 保留复用、login-handoff 交接逻辑都不动，只是不再渲染文字徽标）。
- `tabs.ts`（TabManager）：`setTaskGroup(id, groupId)` + `summary()` 透出；组存活期 =
  组内仍有 tab。
- `task-browser.ts`：`createTaskTab` 后按 `this.conversation` 打组标；`retainResult` 时
  同样打组标（result 页与 conversation 已有关联记录）。claimed/borrowed 的用户 tab
  （user-original）不入组，与 Tabbit 一致（用户自己的 tab 不进任务组）。
- `plugin-sdk/src/tabs.ts`：`ProductTab` 增 `taskGroup?: { id: string; name: string }`。
- 渲染层 `product-plugin-host/tabs.ts`：`bindProductTabs(items, groupName?)`，组名由
  App 的会话状态 join（主进程不持有会话标题）；无标题时回退「任务」。

### Tab 条渲染（阶段 2）

- 删除两插件中的 `role` span、`title`/`aria-label` 里的角色文案。
- 组渲染：按 `taskGroup.id` 分块，chip（圆点 `#B28F67` → 走新 token
  `--agent-task-group-dot`，不硬编码；组名 = 任务：<会话名>；折叠箭头）+ 成员块。
  折叠时成员隐藏只剩 chip；展开时成员内联。新 tab 默认插入位置不插入组中间（组块
  视作一个单元）。拖拽重组最小实现：组内排序走现有 move；跨组拖拽先不支持（记录差异）。
- 竖排 TabRail 与顶部 TabStrip 行为一致。

### 组首页（阶段 3）

- `pibrowser://task-group/<id>` 动态内部页：`internalPageForUrl` 增匹配，
  `INTERNAL_PAGES` 增 `task-group`（标题动态 = 组名）。渲染层路由按 id 渲染：
  组标题（可编辑）+ 成员卡片（favicon、标题、`capturePage` 预览、单卡关闭）+
  收藏全部（bookmarks.add）+ 新建标签页。
- 组 chip 点击只切换折叠；组首页入口为成员标签右键「Open Task Group Home」与 SDK `tabs.openGroup`（提交前 CR 修正，2026-12-15 回写）。

### 验证与回填（阶段 4）

- `shell-ui.cjs`：更新依赖「临时」徽标的断言；新增用例：跑一个双开页任务 → 断言组
  chip 出现、成员入组、折叠/展开、组首页可达、任务结束后 tab 不自动关闭。
- `tools/gate-copy-lint.mjs` 覆盖新文案；`ARCHITECTURE.md` Shell UI 一节、
  `docs/reference/ui-parity-matrix.md`、doc14 矩阵（新格 W-tab-task-group）、
  backlog（B-034 新条目）回填。
- CR 子代理全量 diff 评审后 commit/push。

## 非目标

- 不做跨窗口组、不做组拖拽拆分/合并、不做 Tabbit 的「收藏全部」以外的组级批量操作。
- 不改 taskRole 内部语义与 agent 侧行为（保留复用、交接、收回）。
- PIB 的会话由新标签页承载，按产品决策不进入任务组，不仿造「会话 tab 入组」。

## 进展记录

- 2026-12-14：取证完成、方案 A 确认、ExecPlan 建立。
- 2026-12-14：阶段 1-3 全部落地（数据链 / 两插件组渲染与删徽标 / 组首页）；task-browser
  verify（更新徽标断言为组断言）、shell-ui 27/27、chrome-import、copy-lint 4 gate、
  typecheck、lint 全绿。
- 2026-12-14 CR 第一轮：P0-1 组首页打不开（loadUrl/register 把内部 URL 规范化为无 id
  形式，点 chip 得空白页且去重不命中连开坏 tab）→ 修：两处对 task-group 保留原始 URL；
  补组首页 verify 用例（可达/成员卡片/组名/去重复用）。P1-1 组名解析热路径同步全量
  扫描任务目录 → 尝试 1s TTL 缓存后在构建产物中组名解析回落「任务」（根因未明，已回退
  为内联查找），列入待办。P2 修复：claim 摘除旧组标、组 chip 拆双控件（键盘可折叠、
  aria-expanded 归位）、TaskGroupPage 受 pageHidden 门控、openTaskGroupPage IPC 参数
  校验、reloadTab 对 task-group 直接刷新（绕开 shell 信号通道）、openTaskGroupPage 的
  create 分支补 openerId（关闭组首页按 Chrome 规则回到打开者——verify 的 inventory
  源页断言抓到了这个回归）。P3：文档已知差异补记（omnibox 显示编码后本地路径）。
- 已知差异（记录在案）：组首页无页面预览缩略图（Tabbit 用 capturePage 类预览；PIB v1
  用 favicon+标题卡片）、无组名内联编辑（组名跟随会话标题）、组折叠状态不跨重启保存、
  跨组拖拽不支持（成员按规范序渲染，组块随首成员位置）、Tabbit 窗口标题追加「属于
  “任务：X”群组」未仿造、组首页「新建标签页」开普通 tab 不入组、omnibox 对组首页显示
  编码后的本地 session 路径。
- 待办（非阻塞）：①组名解析缓存/性能（P1-1，缓存失效根因待查）；②组块拖拽预览与
  落点在成员非连续规范序时的视觉背离（P2-1）；③（2026-12-28 已处理）favicon 曾硬编码
  #b28f67：现按主题强调色出图（浅 #1d4ed8 / 深 #60a5fa，主进程按 `nativeTheme` 选色，
  主题切换时重推标签摘要）。
