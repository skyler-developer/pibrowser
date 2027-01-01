# 界面语言跟随浏览器运行语言

> 状态：待验收（实现、静态检查与 macOS 真实窗口验证已于 2027-01-01 完成；Windows 待实机验收）。创建：2026-12-14。

## 目标

界面文案跟随浏览器运行语言：macOS 给 PI 浏览器指定的语言是中文时显示中文，是英文时显示英文。与 Chrome 一致（Chrome 的界面语言即其运行语言，应用内没有单独的界面语言设置）。

## 背景

- 2026-12-14 用户提出：页面右键菜单要按浏览器语言显示，且不接受同一界面中英混排。
- 现状盘点（2026-12-14）：应用没有「界面语言」设置，也没有多语言框架。唯一的语言信号是 `app.getLocale()`。
- 文案分布（按含中文的字符串字面量计，约 1000 条、45 个文件）：
  - 渲染进程界面约 810 条（`AgentPanel.tsx` 136、`SettingsPage.tsx` 135、`agent-entries.ts` 81、`HistoryDrawer.tsx` 80 等），全部写死中文。
  - 主进程界面约 125 条：对话框与报错为中文；页面右键菜单、标签页右键菜单、地址栏菜单为英文；应用菜单中英混排（2 条中文）。
  - 产品插件界面约 60 条（`plugin-tab-groups`、`plugin-vertical-tabs`、`plugin-top-tabs`），写死中文。
  - 主进程与 `packages/agent-core` 中面向模型或代理的文案（提示词、任务前缀、代理回复）不在本计划范围内：它们不是界面文案，语言由模型决定。

## 方案

- 语言来源：`app.getLocale()`，归一为 `zh`（`zh*`）与 `en`（其余）。macOS 上应用语言变化需要重启应用，不做运行时切换。
- 文案写法：中英并排，`t("设置", "Settings")`。两个语言都是必填参数，编译期保证不缺翻译，不需要字典文件和缺键检查；主进程通过 `apps/desktop/src/main/ui-text.ts`；渲染进程通过 `apps/desktop/src/renderer/src/ui-text.ts`，语言由主进程经同步 IPC（`ui:language`）交给 preload 暴露的 `window.piBrowserUiLanguage`，在模块加载时读取一次，因此模块级的常量表也能拿到语言。
- 范围：用户能看到的界面文案，包括原生菜单、系统对话框、校验报错、窗口标题、渲染进程界面与产品插件界面。不改动：面向模型的文案、写入磁盘或日志的文本、协议字段、命令行与 IPC 名称。
- 英文文案的来源：与 Chrome 相同的界面用 Chrome 自身的英文与简体中文文案；PI 自有功能由本计划撰写，英文用句首大写。

## 阶段

| 阶段 | 范围 | 状态 |
|---|---|---|
| 1 | 主进程的原生菜单与窗口文案：页面右键菜单、标签页右键菜单、地址栏菜单、应用菜单、右键翻译项、窗口标题、退出与证书等系统对话框 | 已完成 |
| 2 | 渲染进程界面：同步 IPC 传递语言、逐文件替换为 `t()`、静态检查 | 已完成，包括 Agent 面板及其拆分模块；无 `PENDING` 豁免 |
| 3 | 产品插件界面：`plugin-tab-groups`、`plugin-vertical-tabs`、`plugin-top-tabs` 与共享 SDK | 已完成；宿主经 `ProductTabs.language` 注入语言，插件调用 SDK 的 `t(language, zh, en)`，静态门覆盖插件源码 |
| 4 | 收尾：主进程标题与任务组前缀、翻译错误、对照矩阵与 PRD | 已完成（macOS 已验收，Windows 待实机）；翻译批次携带 `uiLanguage`，worker 与壳的错误使用同一语言 |

四个阶段均已完成；静态门不再持有面板豁免清单，并对内置产品插件执行同一检查。

阶段 4 的原遗漏已处理：所有内部页标题带英文翻译，新标签页、导航失败、任务和任务组前缀跟随运行语言；主进程翻译超时与 worker 配置、请求和模型错误均按批次语言返回。模型提示词、落盘文本与协议字段不翻译。

## 验收

- 阶段 1：`node --test tools/page-menu.test.mjs` 覆盖两种语言下的页面右键菜单；`verify:page-menu` 在真实窗口分别以 `zh-CN` 与 `en` 运行，逐变体比对菜单文案；应用菜单、标签页右键菜单、地址栏菜单在两种语言下逐项比对。
- 阶段 2、3：渲染进程与插件界面在两种语言下没有另一种语言的文案；用一条静态检查保证新增的用户可见文案必须经过 `t()`。
- 2027-01-01 收口：`node --test tools/ui-language.test.mjs` 两项通过；`pnpm test` 共 787 项，784 通过、3 个既有平台跳过；`pnpm typecheck`、`pnpm lint` 与 `pnpm build` 通过。`PI_BROWSER_VERIFY_UI_LANGUAGE=en-US` 与 `zh-CN` 的 `verify:page-menu` 均通过，覆盖真实标签条、Agent 输入器、内部页标题和原生菜单。`verify:translate` 首次在「语境解释」等待点超时，原样复跑通过；`verify:ui` 全量通过。Windows 实机待验收。

## 进度

- 2026-12-14：盘点文案分布，确定语言来源与并排写法。阶段 1 完成：页面右键菜单、标签页右键菜单、地址栏菜单、应用菜单、书签栏菜单、右键翻译项、窗口标题、外部应用 / 登录 / 证书 / 退出对话框跟随运行语言；`verify:page-menu` 两种语言逐变体比对通过。应用菜单中带 role 的项（关于、服务、隐藏、退出、撤销等）由 Electron 命名，目前仍是英文。
- 2026-12-14：阶段 1 CR（独立子代理）一轮。已修复：其他真实窗口脚本按标签名查找菜单项，现在统一把运行语言固定为 `en-US`（`translate.cjs`、`chrome-import.cjs`、`plugins.cjs` 的标签同步改为英文；阶段 2 起统一改为 `zh-CN`，见下条）；书签删除确认对话框补上双语；简体中文文案改为 Chrome 的写法（网页另存为…、链接另存为…、图片另存为…、强制重新加载）；粤语（`yue`）归入中文。`verify:page-menu`、`verify:tab-visual`、`verify:chrome-import` 通过；`verify:plugins`（标签组在垂直栏中的排布）、`verify:shell-ui`（临时配置文件 settings.json 写入被拒、代理阶段状态）、`verify:translate`（页内翻译的标题替换）的失败与界面语言无关，未在本次改动范围内处理。
- 2026-12-14：阶段 2 第一批完成。渲染进程除 `AgentPanel.tsx`、`agent-entries.ts` 外的 30 个文件、约 700 处文案改为 `t()`；`Composer.tsx` 中随任务发给模型并落盘的引用标记保持中文（`not-ui-text:` 标记）。新增静态检查 `tools/ui-language.test.mjs`（实现在 `tools/ui-text-gate.mjs`）：渲染进程里不在 `t()` 中的中文或全角标点即失败，豁免 `keywords:` 属性（设置搜索的中英双语关键词）与带 `not-ui-text:` 注释的行，`PENDING` 列表暂列两个未处理的文件。英文文案里的产品名用 `PI Browser`（待确认）。真实窗口脚本统一固定为 `zh-CN` 运行，菜单与属性的查找文字同步为中文。`verify:page-menu`、`verify:chrome-import`、`verify:tab-visual`、`verify:plugins` 通过；`verify:shell-ui` 在代理面板的 Markdown 检查处超时，该面板尚未本地化，属于第二批。CR 一轮：修复了只给主窗口暴露语言（站点信息、翻译气泡等窗口会显示英文）、发给模型的引用标记被翻译、两处被拆开的句子、13 个只写英文的属性名、产品名与「清空历史记录」的英文用词。
- 2026-12-14：提交前 CR（独立子代理）与修复一轮。修复：全局六态结局文案被误折叠（`OUTCOME_LABEL`、历史列表恢复「完成但有警告」，PRD §10 第 49 项要求状态行与历史列表保留六态，只有实时结果行折叠）；`sources → error` 无回答回合 live 与回放来源行不一致（回放不再把来源挂到错误 entry）；同标签「选区＋网页引用」且选区 chip URL 过期时产生指向旧 URL 的重复来源（`references.ts` 先读网页引用，选区复用解析后 URL）。`shell-ui.cjs` 的 newtab 段「导航后恢复页面标题」超时在 HEAD 基线（cb4e78a 独立 worktree 构建）同样复现，为既有环境问题，不属于本批改动；`PI_BROWSER_VERIFY_ONLY=model`（B-038 回执断言）通过。单测 219 项、typecheck、lint 全绿。
- 2026-12-19（每日审查）：进度不变——阶段 2 仍余 `AgentPanel.tsx` 与 `agent-entries.ts`（`PENDING` 列表见 `tools/ui-language.test.mjs`；这两个文件正被另一会话的改动占用，待其提交后进行）；阶段 3、4 待排期。
- 2027-01-01：在专用 worktree `pibrowser-worktrees/ui-language` 完成阶段 2–4。面板 206 处扫描项分别改为双语调用或标记为模型输入 / 错误匹配等非 UI 文本；建议区的可见说明与原模型提示词分离，英文界面不展示中文 prompt。标签插件通过 SDK 显式接收宿主语言，并保留旧宿主省略语言、旧静态可选元数据的兼容；省略语言时统一回退中文并有单测。新增英文翻译错误测试；既有中文单测显式固定 `piBrowserUiLanguage: "zh"`，英文回放测试改验完整英文标签。独立 CR 的类型与混排问题已修复，逐包 `noEmit` 和强制全量类型检查纳入复验。长期文档与对齐矩阵同步，计划归档为 Windows 待验收。
