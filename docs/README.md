# 文档地图与记录规则

这是仓库知识库的文档地图。`docs/` 下的 Markdown 文档逐份复查后随 Git 分发。原始资料索引和非 Markdown 过程材料由 `.gitignore` 排除。Agent 协作入口见 [AGENTS.md](../AGENTS.md)。[本地与公开边界](#本地与公开边界)

## 按问题查阅

| 问题 | 唯一维护位置 | 其他文档怎么用 |
|---|---|---|
| 如何配置开发环境、运行源码与执行验证？ | [开发环境](../ARCHITECTURE.md#development-setup)、[构建与验证命令](../ARCHITECTURE.md#commands) | 开发与验证命令统一在源码地图维护 |
| 当下代码在哪里、边界如何执行？ | [源码地图](../ARCHITECTURE.md) | 模块目录和已实现的运行时契约统一在源码地图维护 |
| 产品做什么、何时算验收？ | [PRD](product/开源Agent浏览器-需求文档-v0.1.md) | §3–§5 管范围，§10 保留变更索引与 M0 历史，不拿旧条目覆盖新决策 |
| 系统如何演进、哪些只是设计目标？ | [MVP 技术架构设计](architecture/开源Agent浏览器-MVP技术架构设计.md) | 只把有实现证据的内容当现状；草案和历史快照按标记阅读 |
| 为什么做这个取舍，旧决策何时被替换？ | [ADR 索引](adr/README.md) | 技术取舍写这里；影响产品时再回写 PRD |
| 界面怎么设计和验收？ | [DESIGN.md](../DESIGN.md)（视觉与动效）；[UI 与交互规范](reference/ui-interaction-guidelines.md)（交互、实现边界与通用验收）；[UI 对齐矩阵](reference/ui-parity-matrix.md)（逐项规格、验收标准与未落地项） | 矩阵不写实现状态，接线见源码地图；界面与交互以 Tabbit 的实际表现为准（仅主题色沿用本项目规范），两份文档与 Tabbit 实际表现不一致时先按 Tabbit 改界面，再反向更新文档 |
| Chrome 扩展实际兼容到了哪里？ | [Chrome 扩展兼容现状](reference/chrome-extensions.md) | 逐项兼容现状、实测通过数与已知缺口；PRD §5.6 定范围 |
| 外部 Agent 怎么接入（CLI 命令、MCP Server、协议、错误码）？ | [外部 Agent CLI 契约](reference/external-agent-cli.md) | 命令、MCP 工具、回执与错误码的契约速查；ADR 0028 / 0044 记取舍，源码地图记接线 |
| 手机伴侣怎么连接、配对与授权？ | [ADR 0041](adr/0041-mobile-companion.md)（取舍与协议契约） | 产品行为见 PRD §10 第 86 项，接线见源码地图 |
| 某项工作做到哪，还缺什么？ | [ExecPlan 入口](exec-plan/README.md) | 进行中才看 `active/`（专项调研计划在 `active/research/`）；被外部条件卡住的在 `blocked/`（文件内写明阻塞原因与解除条件）；`completed/` 里状态为「待验收」的按页首剩余验收继续（已归档调研在 `completed/research/`）；`completed/` 的进展、设计稿和证据不当作现行规范 |
| 对标依据是什么？ | [Tabbit 模块索引](research/tabbit/README.md)、[其他调研](research/) | 专项、实测和历史证据保持分层，不再合成单一大报告 |
| 怎样描述任务和协作？ | [Agent 约定](../AGENTS.md)、[任务模板](practices/task-template.md) | 先对齐目标、约束、非目标与验收 |
| 要把某块 UI / 交互对齐到参考产品，怎么拿到准确依据？ | [参考实现取样方法](practices/reference-ui-probing.md) | 读参考实现的 DOM、计算样式与交互变化；结论仍回写到 DESIGN.md、UI 与交互规范和 UI 对齐矩阵 |
| 要做跨产品评测，证据怎么采集、口径怎么对齐？ | [评测取证与对标方法论](../evaluation/methodology.md)（评测专区 `evaluation/`，含用例、驱动与证据归档） | 先分层取证再跑数字；对比结论回写 ExecPlan / ADR，方法论只留方法与坑 |

当前版本的评测结果以对应版本的复跑记录为准。M0 的验收结果见 [M0 三个基准任务](exec-plan/completed/2026-11-29-m0-benchmarks.md)。

## 维护规则

- **一处维护，一处链接。** 代码和运行时验证说明当前实现；PRD 说明产品目标；ADR 解释有效取舍。冲突时在相应事实源纠正，阶段性差异写明「未实现」或「已被取代」，不把未验收结果写成已通过。
- **过程结束就回写。** ExecPlan 只管目标、验证、遗留和证据；结项时把稳定事实回到上表对应位置，保留过程记录和历史附件。
- **长期文档记录修订。** `product/`、`architecture/`、`research/` 文首标注版本，文末维护日期 / 版本 / 变更；纠错和去重不升版，改变范围、验收或决策时升小版本。ADR 用 `NNNN-<英文短名>.md`，ExecPlan 用 `YYYY-MM-DD-<英文短名>.md`。已有路径不为统一命名随意改动。
- **能由代码保证的规则，优先做成检查。** Markdown 说明边界、依据与例外，不替代工程约束。

## 本地与公开边界

`docs/` 下的 Markdown 文档复查后随 Git 分发。根目录 `README.md`、`README.zh-CN.md`、`AGENTS.md`、`ARCHITECTURE.md`、`DESIGN.md`，以及 CLI 与内置 Skill 的公开文档也随库分发。原始资料索引及截图、抓取 JSON、探针脚本等过程材料按 `.gitignore` 留在本地。评测专区只分发方法论（`evaluation/methodology.md`）、`.gitignore` 按文件名逐份放行的驱动，以及整目录放行的用例模板（`evaluation/harness/fixtures/`）；其余驱动、用例与证据留在本地。公开文档里的相对链接须指向随库分发的路径。

公开调研保留可由已发布产品、公开资料或本仓库实现独立核对的结论。公开前逐份复查正文、表格、更新记录与索引。内部链接、来源标记、文档标题和摘要、人员和账户信息以及抓取原始数据均留在本地，仓库、代码注释、提交、PR 和 issue 遵守同一边界。公开文档提到本地取证产物时使用代码形式的路径及「未随库分发」标注。

宣传草稿与素材放在 `pi-browser-promo/`，仅保留在本地，由 `.gitignore` 排除。
