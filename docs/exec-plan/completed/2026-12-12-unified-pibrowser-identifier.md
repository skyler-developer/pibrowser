# 产品名与代码标识统一为 pibrowser（ADR 0023 落地）

- 状态：待验收（2026-12-19 归档；改名、分区迁移与迁移测试已完成，仅剩下列验收）
- 剩余验收：① 无其他窗口抢焦点时复跑 `pnpm verify:ui`，确认地址栏建议「移除一行后焦点回到地址栏」断言通过，或确认其为改名前既有问题；② 退出开发实例、移走空的 `Partitions/pibrowser-main` 后重启，真机确认 `oab-main` 目录迁移为 `pibrowser-main`；③ 真实模型跑一次评测驱动 `run-pibrowser.mjs`。
- 解除条件：以上验收通过后状态改为「已完成」，补「结果与复盘」；回写位置为 ARCHITECTURE.md「Layout」「User data」「Permission modes」与分区迁移说明、AGENTS.md 命名约定、ADR 0023。
- 创建：2026-12-12
- 决策依据：[ADR 0023](../../adr/0023-unified-pibrowser-identifier.md)

## 目标

对外名称、仓库与代码标识统一按产品名「PI 浏览器」派生的词干 `pibrowser` 命名，旧代号 OpenAgentBrowser / `oab` 退役；旧用户数据（登录态、扩展、交付目录设置）无损迁移。

## 范围

- 做：包名与根包名、`window.piBrowser`、`pibrowser://`、持久分区名及其目录迁移、默认交付目录及其设置迁移、环境变量、CSS 变量与 data 属性、文件名、评测驱动、随 Git 分发的文档、PRD 与 ADR 索引。
- 不做：已归档 ADR 与执行计划的回写；既有评测证据文件改名；移动已写入旧交付目录的文件（本机一次性手动改名）；仓库目录改名（会话外执行）。

## 验证

| 项目 | 方式 | 结果 |
|---|---|---|
| 依赖与锁文件 | `pnpm install`（官方源，经本机代理） | 通过，锁文件只改了工作区包名 |
| 类型与构建 | `pnpm typecheck`、`pnpm build` | 通过 |
| 静态检查 | 改动文件 ESLint | 0 错误；全仓 `pnpm lint` 有 6 个错误，均在未跟踪的本地调研脚本 `docs/research/tabbit/*.cjs`，与本次无关 |
| 单元测试 | `pnpm test`、`pnpm test:evaluation` | 146/146、16/16 通过 |
| 分区迁移 | `tools/partition-migration.test.mjs` | 3/3 通过 |
| 设置迁移 | `tools/settings-store.test.mjs` | 通过 |
| Electron 检查 | `pnpm verify:cdp`、`pnpm verify:plugins` | 9/9 通过；插件检查退出码 0 |
| Electron 界面检查 | `pnpm verify:ui` | 未通过：前 13 组通过（含改名后的桥接、内部页、内置与第三方插件路径），在地址栏建议「移除一行后焦点回到地址栏」的键盘焦点断言超时，重跑一次结果相同；未确认是否为改名前既有问题 |
| CR | 只评审不改码的子代理 | 一轮完成，见下 |

## 进展

- 2026-12-12：完成代码与文档改名，新增 `apps/desktop/src/main/partition-migration.ts` 与两条迁移测试。CR 发现并已修复：预加载桥接暴露名误写为 `pibrowser`（应为 `piBrowser`，首轮 `verify:ui` 因此失败）、评测库两个函数名与验证脚本的两个全局名未改。CR 指出本机已存在中间构建创建的空 `Partitions/pibrowser-main`，旧配置不会被迁移，需先移走空目录。
- 2026-12-12：GitHub 仓库已改名为 `skyler-developer/pibrowser`；本机交付目录已改名为 `~/Downloads/PI 浏览器`，本地仓库目录已改名为 `~/Documents/personal/pibrowser`，三个相关定时任务（名称、提示词里的旧标识、项目目录）已同步更新。

## 风险与遗留

- 正在运行的开发实例仍占用空的 `pibrowser-main`；需退出开发实例、移走该空目录后重新启动，迁移才会把 `oab-main` 改名。
- `verify:ui` 的焦点断言未通过，待在无其他窗口抢焦点时重跑，或确认与本次改名无关。
- 评测驱动 `run-pibrowser.mjs` 需要真实模型，本轮只验证其共享库的单测。
