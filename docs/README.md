# 文档地图与记录规则

这是仓库知识库的文档地图。`docs/` 下的 Markdown 文档均已逐份通过公开边界复查并随 Git 分发；少数含内部信息的文档与全部非 Markdown 过程材料由 `.gitignore` 排除在仓库外（见文末[本地与公开边界](#本地与公开边界)）。Agent 协作入口见 [AGENTS.md](../AGENTS.md)。

## 按问题查阅

| 问题 | 唯一维护位置 | 其他文档怎么用 |
|---|---|---|
| 当下代码在哪里、怎么运行、边界如何执行？ | [源码地图](../ARCHITECTURE.md) | 模块目录、命令和已实现的运行时契约不跨文档复制 |
| 产品做什么、何时算验收？ | [PRD](product/开源Agent浏览器-需求文档-v0.1.md) | §3–§5 管范围，§10 保留变更索引与 M0 历史，不拿旧条目覆盖新决策 |
| 系统如何演进、哪些只是设计目标？ | [MVP 技术架构设计](architecture/开源Agent浏览器-MVP技术架构设计.md) | 只把有实现证据的内容当现状；草案和历史快照按标记阅读 |
| 为什么做这个取舍，旧决策何时被替换？ | [ADR 索引](adr/README.md) | 技术取舍写这里；影响产品时再回写 PRD |
| 界面怎么设计和验收？ | [DESIGN.md](../DESIGN.md)（视觉与动效）；[UI 与交互规范](reference/ui-interaction-guidelines.md)（交互、实现边界与通用验收）；[UI 对齐矩阵](reference/ui-parity-matrix.md)（逐项规格、验收标准与未落地项） | 矩阵不写实现状态，接线见源码地图；界面与交互以 Tabbit 的实际表现为准（仅主题色沿用本项目规范），两份文档与 Tabbit 实际表现不一致时先按 Tabbit 改界面，再反向更新文档 |
| Chrome 扩展实际兼容到了哪里？ | [Chrome 扩展兼容现状](reference/chrome-extensions.md) | PRD 的 Top 20 是验收目标，不是已通过数量 |
| 外部 Agent 怎么接入（CLI 命令、协议、错误码）？ | [外部 Agent CLI 契约](reference/external-agent-cli.md) | 命令、回执与错误码的契约速查；ADR 0028 记取舍，源码地图记接线 |
| 某项工作做到哪，还缺什么？ | [ExecPlan 入口](exec-plan/README.md) | 进行中才看 `active/`（专项调研计划在 `active/research/`）；`completed/` 里状态为「待验收」的按页首剩余验收继续（已归档调研在 `completed/research/`）；`completed/` 的进展、设计稿和证据不当作现行规范 |
| 对标依据是什么？ | [Tabbit 模块索引](research/tabbit/README.md)、[其他调研](research/) | 专项、实测和历史证据保持分层，不再合成单一大报告 |
| 怎样描述任务和协作？ | [Agent 约定](../AGENTS.md)、[任务模板](practices/task-template.md) | 先对齐目标、约束、非目标与验收 |
| 要把某块 UI / 交互对齐到参考产品，怎么拿到准确依据？ | [参考实现取样方法](practices/reference-ui-probing.md) | 读参考实现的 DOM、计算样式与交互变化；结论仍回写到 DESIGN.md、UI 与交互规范和 UI 对齐矩阵 |
| 要做跨产品评测，证据怎么采集、口径怎么对齐？ | [评测取证与对标方法论](../evaluation/methodology.md)（评测专区 `evaluation/`，含用例、驱动与证据归档） | 先分层取证再跑数字；对比结论回写 ExecPlan / ADR，方法论只留方法与坑 |

## 维护规则

- **一处维护，一处链接。** 代码和运行时验证说明当前实现；PRD 说明产品目标；ADR 解释有效取舍。冲突时在相应事实源纠正，阶段性差异写明「未实现」或「已被取代」，不把未验收结果写成已通过。
- **过程结束就回写。** ExecPlan 只管目标、验证、遗留和证据；结项时把稳定事实回到上表对应位置，保留过程记录和历史附件。
- **长期文档记录修订。** `product/`、`architecture/`、`research/` 文首标注版本，文末维护日期 / 版本 / 变更；纠错和去重不升版，改变范围、验收或决策时升小版本。ADR 用 `NNNN-<英文短名>.md`，ExecPlan 用 `YYYY-MM-DD-<英文短名>.md`。已有路径不为统一命名随意改动。
- **能由代码保证的规则，优先做成检查。** Markdown 说明边界、依据与例外，不替代工程约束。

## 本地与公开边界

`docs/` 下的 Markdown 文档随 Git 分发，均已逐份通过公开边界复查（根目录 `README.md`、`AGENTS.md`、`ARCHITECTURE.md`、`DESIGN.md` 与 `packages/cli/skill/` 的 Skill 文档 `SKILL.md`、`references/*.md`、`packages/agent-core/skills/` 的内置 Skill 文档 `SKILL.md` 同样入库）。`.gitignore` 排除的是少数含内部信息的文档与全部非 Markdown 过程材料（截图、抓取 JSON、探针脚本），排除清单以 `.gitignore` 为准。调用方仅有干净克隆时，不应依赖被排除的本地文件。公开文档里的相对链接必须指向 Git 跟踪的路径；指向本地文件时只写成代码形式，不做链接。

公司内部资料、链接、标题、摘要、人员信息以及抓取原始数据均不进入公开仓库、代码注释、提交、PR 或 issue。新增可公开文档时逐份复核内部信息引用；含内部信息的文档与原始抓取留在本地，由 `.gitignore` 排除；公开文档对它们只写代码形式路径与「未随库分发」标注，不出现内部来源名。
