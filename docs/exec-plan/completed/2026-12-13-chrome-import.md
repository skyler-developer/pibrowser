# 从 Chrome 导入书签、历史与扩展

- 状态：待验收（2026-12-18 归档；实现、自动化验证与 CR 通过，本机真实 Chrome 只读预检通过，仅剩下列验收）
- 剩余验收：① 真实导入（会写入用户配置并弹扩展权限确认）尚未执行；② 商店扩展与本地扩展的真实安装路径（单测仅替身覆盖）；③ 真实钥匙串解密本机 Chrome Cookie（需用户在系统弹窗授权；算法仅由合成数据验证）。
- 解除条件：真实导入验收通过并回写本页状态后改「已完成」；Windows / Linux 与非 Chrome 浏览器不在本期范围。
- 2026-12-26 补记：Windows 路径与 Cookie 导入（DPAPI `v10`；`v20` 应用绑定加密单独计数报告）已由 2026-12-24 的 Windows 兼容批次另行实现（ADR 0026 更新记录），其验收归该批次；本页剩余验收仍指 macOS 真实导入。
- 创建：2026-12-13
- 对应里程碑：MVP；见 PRD §3.1、§5.1、§5.6

## 1. 目标（Goal）

用户在 PI 浏览器里选择一个 Chrome 配置文件，一键导入书签（含文件夹）、最近的历史记录、登录状态（Cookie）和已启用的扩展。设置页常设入口，首次启动且检测到 Chrome 时引导一次。

## 2. 范围（Scope）

- 做（第一期）：书签文件夹支持（数据模型、书签栏文件夹菜单、溢出菜单）；导入 Chrome 书签与历史；导入登录状态（Cookie，导入时请求一次系统钥匙串授权）；设置页「从 Chrome 导入」；首次启动引导。
- 做（第二期）：读取 Chrome 的扩展清单，商店扩展按 ID 重新安装，本地 unpacked 扩展复制安装，不兼容项逐条说明原因。
- 不做：密码导入；Windows / Linux 与 Chrome 之外的浏览器；多 profile 合并；扩展设置与数据的迁移；历史记录超过 500 条的部分。

## 3. 背景（Context）

- PRD §3.1「支持导入 Chrome 的登录态、书签、密码与扩展」，§5.1 与 §5.6 列为 P0；此前没有任何实现。
- 书签此前是「无文件夹的扁平列表」（范围决策），本次由用户确认改为支持文件夹，见 [ADR 0026](../../adr/0026-chrome-import-and-bookmark-folders.md)。
- 扩展安装沿用现有闸门：商店与本地安装都按实际待安装清单弹出原生权限确认（[Chrome 扩展兼容现状](../../reference/chrome-extensions.md)）。
- 实测（2026-12-13，本机 Chrome 155）：扩展登记在 `Secure Preferences` 的 `extensions.settings`，`state` 字段已不存在，启用状态只能由 `disable_reasons` 推断；`visits.visit_time` 超出 JavaScript 安全整数范围，必须先在 SQL 中换算成毫秒。

## 4. 约束（Constraints）

- 导入核心不依赖 Electron，放在 `apps/desktop/src/main/chrome-import.ts`，由 `node:test` 直接驱动；读钥匙串、写会话、弹菜单这些 Electron 能力留在 `index.ts`。
- 只读取 Chrome 的 `Local State`、`Bookmarks`、`Secure Preferences` / `Preferences`，以及 `History` 的临时副本；不修改 Chrome 的任何文件。
- 书签与历史的导入幂等：已存在的地址不重复添加，重复导入不会产生重复项。
- 书签栏上的菜单会盖在网页区域之上，React 无法覆盖原生网页视图，因此文件夹菜单、溢出菜单和右键菜单使用原生菜单。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 书签数据模型增加文件夹；书签栏显示根级条目，文件夹与溢出项走原生菜单 | `bookmarks.ts`、`BookmarksBar.tsx`、`index.ts` 菜单 |
| B | 导入核心：检测 Chrome 与配置文件、解析书签、读取历史、列出扩展 | `chrome-import.ts` |
| C | 导入编排：写入书签、历史与 Cookie，按 ID 安装商店扩展、复制本地扩展，生成报告 | `index.ts`、`chrome-extensions.ts`、`chrome-keychain.ts` |
| D | 设置页「从 Chrome 导入」分组与首次启动引导 | `ChromeImportSettings.tsx`、`ImportPrompt.tsx` |
| E | 测试、文档回写与 CR | `tools/*.test.mjs`、ADR、PRD、ARCHITECTURE |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `tools/bookmarks-store.test.mjs`；真实窗口检查文件夹菜单、溢出菜单与右键菜单 | 旧版扁平书签文件能加载；删除文件夹同时删除其内容；菜单可用键盘操作 |
| B | `tools/chrome-import.test.mjs`（合成 Chrome 配置目录） | 书签树、历史排序与去重、扩展分类符合预期；`History` 副本在读取后删除 |
| C | `pnpm typecheck`、`pnpm lint`、`pnpm test`；`pnpm verify:chrome-import`；本机真实 Chrome 配置导入一次 | 报告数字与实际一致；取消权限确认的扩展记为已取消；解密后的 Cookie 写入会话后值、域名、有效期、SameSite 正确 |
| D | 浅色 / 深色下检查设置分组与引导对话框；仅用键盘走完引导 | 焦点、Esc、焦点归还正确 |

## 7. 风险（Risks）

- Chrome 的内部文件格式没有兼容性承诺，版本升级后解析可能失效；解析失败时导入报告需要指出是哪一类数据失败，其余数据照常导入。
- 商店扩展逐个弹出权限确认，扩展较多时确认次数多；这是现有安装闸门的代价，本计划不绕开。
- 首次启动引导与「新标签页自动打开历史侧栏」同时出现时会叠在一起；引导显示期间暂缓侧栏的自动打开。

## 8. 进展（Progress）

- 已完成：阶段 A–D 的代码，`tools/bookmarks-store.test.mjs`、`tools/chrome-import.test.mjs`，`apps/desktop/verify/chrome-import.cjs`（`pnpm verify:chrome-import`），ADR 0026 与 PRD、源码地图回写。
- 当前状态：代码、测试与文档已提交；三轮独立 CR 完成，应修项已修复（含登录状态导入的两项阻塞：仅导入登录状态时被参数校验拒绝、登录状态默认开启）。
- 下一步：用本机真实 Chrome 配置导入一次并核对报告（会弹出扩展权限确认，需要人工操作）。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-13 | 书签改为支持文件夹，导入保留 Chrome 的文件夹结构 | 用户确认 | 压平为「文件夹 / 标题」前缀 |
| 2026-12-13 | 历史维持 500 条上限，导入最新 500 条 | 用户确认 | 为导入扩大历史存储 |
| 2026-12-13 | 密码导入列为 P1，依赖密码管理功能 | 用户确认 | 本期一并实现密码存储 |
| 2026-12-13 | 入口放在设置页，并在首次启动时引导一次 | 用户确认 | 只放设置页 / 只做首次启动引导 |
| 2026-12-13 | 补充导入登录状态（Cookie）：导入时用系统 `security` 命令读取钥匙串一次，接受授权弹窗显示为该命令 | 用户确认（推翻上一条「第一期不访问钥匙串」） | 不导入登录态；用签名的小型原生程序读取钥匙串使弹窗显示应用名 |
| 2026-12-13 | 第一期不访问钥匙串，因此不导入登录态（Cookie）（已被上一条取代） | 用户确认；Cookie 值用钥匙串中的密钥加密 | 用系统 `security` 命令读取钥匙串 |

## 10. 意外与发现（Surprises & Discoveries）

- Chrome 扩展登记已迁到 `Secure Preferences`，`Preferences` 中为空；读取时先看前者，再回退到后者。
- `disable_reasons` 是数组，存在且非空即表示被停用；`state` 字段在当前版本不存在。
- `visit_time` 是自 1601-01-01 起的微秒数，直接读成 JavaScript 数字会抛出范围错误；Cookie 的 `expires_utc` 同样如此，两者都在 SQL 中先换算。
- Chromium 规定 Cookie 最长保存 400 天：Chrome 中有效期到 2999 年的测试 Cookie 写入会话后，过期时间被限制为导入时间起 400 天。
- Electron 的 `cookies.set` 一旦传入 `domain` 就会把 Cookie 扩大到子域名；仅对当前主机有效的 Cookie 必须不传 `domain` 才能保持原样。

## 11. 结果与复盘（Outcomes & Retrospective）

- 验证结果：`pnpm typecheck` 通过；`pnpm test` 173 项全部通过；`pnpm lint` 剩两处错误，均在本次未改动的文件（`evaluation/harness/panel-probe.mjs`、`tools/gate-copy-lint.mjs`）；`pnpm verify:chrome-import` 通过。
- 用本机真实 Chrome 配置做了只读预检：识别到 1 个配置文件，43 个书签、3 个文件夹，最近 500 条访问记录，5 个商店扩展与 1 个本地扩展可安装，8 个内置、1 个已停用的扩展会被跳过。真实导入（会写入用户配置并弹出扩展权限确认）尚未执行。
- CR 修复项：点击「去导入…」后同时记录引导已回应；历史数据库拷贝改为异步并在启动时清理中断残留；四个导入 IPC 统一拒绝临时窗口；预览不再向渲染进程传递本地扩展目录；书签栏在增删与窗口缩放后重新测量完整列表。
- 遗留：商店扩展与本地扩展的实际安装路径只由单元测试用替身覆盖，真实安装需要人工验收；用真实钥匙串解密本机 Chrome 的 Cookie 尚未执行（需要用户在系统弹窗中授权），解密算法只由按 Chrome 方式加密的合成数据验证；Windows、Linux 与 Chrome 之外的浏览器未实现。
- 复盘：Chrome 的 `History` 时间戳超出 JavaScript 安全整数范围，必须在 SQL 中先换算；扩展启用状态只能由 `disable_reasons` 推断。书签栏条目过多时原有样式会把标题挤没，本次一并修正。
