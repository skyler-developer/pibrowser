# 本地项目选择与会话工作目录

- 状态：已完成
- 创建：2026-12-06
- 对应里程碑：M1.3 上下文与交付；PRD §5.4「本地文件夹持久关联为项目上下文」

## 1. 目标（Goal）

在 Agent 输入区提供本地项目选择器。用户可打开一个目录、从最近项目切换，并让后续新对话在该目录中读取项目文件、执行本机任务和写入交付物；项目随任务历史恢复，切换项目不中止旧对话或后台任务。

## 2. 范围（Scope）

- 做：主进程项目注册表、原生目录选择、最近 24 个项目、默认选择持久化、按会话传递 cwd、历史项目元数据、输入区项目菜单、无项目回退、针对性自动化测试与文档。
- 不做：项目组、多目录项目、Git Clone、远程项目、项目归档/删除、Spaces、独立项目管理页、云同步、新的顶层 package。

## 3. 背景（Context）

- Tabbit 实测资料确认本地历史按项目分组、文件夹是本地任务授权维度；项目选择器的具体二级菜单未被实测覆盖。
- DeepSeek Harness 将 Workspace 绑定到 Session cwd，切换是导航而非停止任务；PI-Desktop 在新建会话前激活项目，并保存最近项目与当前项目。
- OAB 目前只有全局 `workspaceDir`，worker 从进程级 settings 读取 cwd 和交付物根；ADR 0013 已允许并行会话，因此项目路径必须成为会话配置，不能作为新的 worker 全局值。
- 会话仍归属标签页（ADR 0014）；项目选择只改变当前标签正在查看的对话，不移动浏览器标签。

## 4. 约束（Constraints）

- Electron 主进程独占原生目录对话框、路径规范化和项目注册表；渲染进程只传项目 id，不能传任意目录让 worker 执行。
- 未选择项目时保持 `workspaceDir` 的现有 cwd、交付和 reveal 行为。
- 已选项目同时作为对话/本机模式 cwd；对话模式工具集仍只读，本机模式终点动作门不变。
- 同一会话固定项目。选择另一个项目时，空草稿原地更新，已有对话切换到新草稿；运行任务继续。
- 历史继续对话使用任务记录的项目，而不是当前默认项目；目录已删除时明确失败并保留输入。
- UI 遵循 `docs/reference/ui-interaction-guidelines.md`：异步 busy、持久错误、Esc/方向键、焦点归还、长路径截断和减少动态效果。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 决策与项目注册表 | ADR 0016、`project-store.ts`、项目 IPC 类型与测试 |
| B | 会话工作目录链路 | prompt 项目 id 校验、worker 会话级 cwd、任务历史元数据、reveal 根校验 |
| C | 输入区项目选择器 | `ProjectPicker.tsx`、样式、preload/main handler、ConversationStore 项目状态 |
| D | 验证与回写 | 自动化测试、typecheck/lint/build、真实 Electron 主路径验证、PRD/架构/源码地图更新、独立 CR |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `node:test` 项目注册表测试 | 同路径幂等、最近排序、持久化恢复、非目录拒绝、无项目选择、损坏记录过滤 |
| B | 协议/会话/历史测试 | 项目随 prompt 固定到会话；并行会话 cwd 不串；历史恢复原项目；未选项目回退 |
| C | ConversationStore 与选择器测试/真实 Electron | 空草稿原地切换、已有对话开新草稿、后台任务继续；原生取消无变化；菜单键盘和焦点可用 |
| D | `pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm build`；针对性 Electron verify | 全部实际运行的检查通过；未运行的真实模型与视觉项明确记录 |

## 7. 风险（Risks）

- 会话续写时误用当前默认项目，导致跨目录上下文污染。
- worker 的全局 deliverable/write 闭包未改为会话 cwd，导致并行项目互相写错位置。
- 原生目录选择异步返回晚于另一次导航，覆盖用户最新选择。
- 项目路径被删除或替换为非目录；必须在选择和 prompt 两个边界重新验证。
- reveal 若只保留交付目录会误拦项目产物，若完全放开则扩大任意路径展示能力。

## 8. 进展（Progress）

- 已完成：三个参考实现调研；ADR 0016；项目注册表与原生目录 IPC；会话级 cwd、交付物和 reveal；输入区项目菜单；历史项目元数据与淘汰恢复；异步初始化和选择 pending 防竞态；280px 两行控件布局；Node 与真实 Electron 测试；长期文档回写。
- 当前状态：功能与验证完成，两轮独立只读 CR 均无阻塞问题。首轮建议已修复：历史项目淘汰恢复、切换在途禁止旧项目发送、显式空草稿不被默认覆盖、失效项目错误提示及 worker 项目复用测试。
- 下一步：无；稳定事实已回写，计划归档。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-06 | 项目按会话绑定，选择已有对话之外的项目会开启新对话 | 避免 cwd 漂移；与参考实现的新建会话语义一致 | 全局项目立即影响所有会话；允许同会话中途换 cwd |
| 2026-12-06 | 项目目录同时作为工作目录和交付根，未选项目回退 `workspaceDir` | 保持所有文件工具路径一致，避免同任务产物分散 | cwd 用项目、交付物仍写全局目录 |
| 2026-12-06 | 使用主进程 JSON 注册表和稳定 id，不引入 SQLite/Rust | 与当前设置存储一致，路径规范化后幂等 upsert | 以路径为 id；引入项目组数据库 |

## 10. 意外与发现（Surprises & Discoveries）

- OAB 已有并行会话，直接增加全局 `activeProject` 并让 worker 从 settings 读取会造成真实的数据串写风险，因此实现必须先收拢 cwd 所有权，再增加 UI。
- 现有内置 `write` 与 docx/xlsx 工具共用同一工作根；项目选择需要同时调整文件事件路径和 Finder reveal 白名单。
- 真实 Electron 验收发现 280px 侧栏的模型行横向溢出，改为项目与模式/发送同行、模型/token 第二行；完整 280/360/560 矩阵随后通过。
- 最近 24 项淘汰会让旧项目 id 无法解析；最终由主进程从匹配 sessionFile + projectId 的任务快照恢复并重新校验，不采信渲染层路径，也不改变默认项目。
- 初次截图捕获到主题过渡帧；验收改为等待菜单透明度与全部 CSS transition 结束，最终深浅色截图确认长路径换行与菜单锚点。

## 11. 结果与复盘（Outcomes & Retrospective）

- 交付：`ProjectStore`（稳定 id、realpath、24 个最近项目、原子 JSON 写）、项目 preload/IPC、会话级 `projectPath` 与 cwd、历史项目快照和恢复、`ProjectPicker`、窄侧栏响应式布局及 Finder reveal 项目根支持。
- 行为：空草稿原地换项目；已有/运行对话换项目开启新草稿；旧任务继续；显式空草稿不被其他默认选择覆盖；未选项目完全回退旧 workspaceDir/chat-cwd。
- 验证：`pnpm typecheck`、`pnpm lint`、`pnpm test`（81/81）、`pnpm build`、`pnpm verify:ui` 全套通过。Electron 覆盖原生取消、目录持久化、搜索与焦点、prompt 项目 id、后台任务保留、横竖标签、书签栏、深浅色、280/360/560px 和全屏等既有回归。
- 评审：两轮独立只读 CR 均无阻塞问题；第二轮确认历史恢复只使用主进程任务记录，pending 与 projectExplicit 无新增竞态或权限绕过。
- 未验证：未调用真实模型；Windows 仅做路径语义审查，未运行 Windows Electron；历史 session 文件在新 cwd 的实际 pi SDK 重开未用真实模型复测。
- 残余：项目目录失效在 worker 极晚失败时沿用既有事件错误路径；并行会话工具 callId 全局索引是既有风险，本任务未扩大也未修复。
- 回写：ADR 0016、PRD v0.26、架构设计 v0.22、`ARCHITECTURE.md`、UI 对齐矩阵 v0.9.0、`docs/README.md`。
