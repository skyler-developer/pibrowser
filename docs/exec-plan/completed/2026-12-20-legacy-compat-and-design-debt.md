# ExecPlan：旧数据兼容清理与设计债清理（2026-12-20）

状态：已完成（第一、二、三批、2026-12-21 收口与第二次审计清理均已落地并验证；超大文件拆分、日志实现合并等后续事项见「非目标」）。

## 目标

产品尚无真实用户（ADR 0037），删除全部为旧数据/旧协议保留的兼容代码，并修复审计发现的高优先级设计问题。第一批已完成（分区迁移、settings/provider 迁移、handoff 事件链、死导出）并经 CR 评审通过；本计划覆盖第二批（跨文件同步删除）与第三批（需重构的设计问题）。v0.1.0（2026-12-17）起已公开发布，ADR 0037 第 4 条自此生效：后续批次若涉及已发布的持久化格式，必须带迁移，不再按本计划删除兼容代码。

## 参考对象

- 审计结论（2026-12-20 全仓代码审计，三子代理报告 + 抽查验证）
- ADR 0037 发布前不做旧数据兼容
- ARCHITECTURE.md（进程边界：desktop 只 type-import agent-core；cli-validate/blocked-host 为有意镜像拷贝）

## 约束

- 保留两类「看似兼容」的代码：崩溃残留容错（.corrupt 旁置、坏行丢弃）、外部输入边界的宽容校验
- 保留 `needs-handoff` 完成态（browser-receipt 驱动的活路径）
- 每批完成后跑 build/typecheck/lint/test 与受影响面的 verify；提交前子代理 CR
- 工作区有其他任务的未提交改动（omnibox 建议），提交时按文件区分

## 非目标

- AgentPanel/index.ts 的全面领域拆分（超大文件重构，另行专项）
- network/console-log 双份实现合并、SettingsSelect/SearchableSelect 统一、focus-trap 提取（后续批次）
- i18n 半覆盖补全

## 验收方式

- 全部相关测试与 verify 脚本绿；删除项无残留引用
- CLI 协议两端（packages/cli 与 desktop cli-bridge/cli-validate/agent-core cli-protocol）同步收紧
- 第三批重构行为保持：面板/插件 UI 与 worker 消息应答逐字节等价

## 工作方式

分批推进，每批独立验证 + CR；每批完成后更新本文件的进展记录。

## 进展

### 第一批（已完成，2026-12-20）

分区迁移、settings/provider 迁移链、handoff 事件链、裸 custom id、死导出/死 token；CR 2 个 BLOCKER（注释与文档残留）已修复。验证：build/typecheck/lint/test 360/360、verify:task-panel、verify:task-browser 全绿；verify:ui 唯一失败属 omnibox 任务 WIP。

### 第二批（已完成，2026-12-20）

- [x] #6 旧图片任务兼容链：删 IMAGE_ONLY_TEXT、无 markup 补布局、重新生成补值；composer-images 的旧记录回放场景同步删除
- [x] #7 严格读取：bookmarks 无 kind 的条目丢弃；project-store 缺 addedAt 的记录判无效；history 的 `nextId ?? max+1` 复核为从现有条目推导的数据不变量（非格式兼容），保留
- [x] #8 CLI effect 必须显式声明：cli-protocol/cli-validate/cli-bridge/packages/cli 四处同步；skill 文档与 ADR 0028/契约文档同步
- [x] #9 删 finish --discard 桩（CLI/帧类型/桥接拒绝分支/文档）
- [x] 验证：build/typecheck/lint/test 363/363、verify:external-cli、verify:images 全绿；verify:ui 唯一失败属 omnibox 任务 WIP

### 第三批（已完成，2026-12-20）

- [x] ComposerErrorBoundary 真实错误边界（React class，失败 chip 不再拖垮面板）
- [x] index.ts 五个方法（publishSettingsChange 至 removeBookmark）缩进错乱修复
- [x] 三份 serialize 队列提取为 serialized-queue.ts（SerializedQueue，三处旧手卷链与新实现行为等价，均为失败不断链）；新增单测覆盖提交顺序与失败不断链
- [x] worker.ts 四段同构 CLI 应答块抽取 answerCli（错误文案统一为带提示版本）
- [x] tab 插件去重：plugin-sdk 新增 tabs-view.tsx（TabIcon/tabLabel/stripEntries/TabTaskRow/TabItem/tabDropIndex），TabStrip/TabRail 重写复用，GroupedTabs 换用共享 Icon/label；空白页标题规则统一为 strip 的规则（rail 从丢弃 title 改为保留）
- [x] Entry.markup 双格式拆分：新增 capsuleMarkup 字段（回放取 task 记录的 htmlContent），渲染不再靠 `data-type="capsule"` 内容嗅探；历史回放的 capsule 行补齐 chips 渲染（原来只显纯文本，与 ADR 0020 回放对齐原则一致）
- [x] 验证：build/typecheck/lint/test 全绿；verify:external-cli、verify:images、verify:task-browser、verify:plugins、verify:ui（本任务相关段全部 PASS，唯一失败为 omnibox 任务 WIP 断言）

### 收口（2026-12-21）

omnibox 有意差异跟进（历史恒在引擎建议前、两路到齐或 400ms 死线后显示、字段仅键盘选中时被行内容改写）随本计划一并落地：第三批记录中的「verify:ui 唯一失败为 omnibox WIP 断言」已由夹具清理（关闭前面场景遗留的同 URL 标签）与断言/注释更新消除，verify:ui 全量 27 段 PASS。最终验证：build/typecheck/lint/test 364 全绿、verify:external-cli PASS；CR 两轮（初审 2 BLOCKER + 5 non-blocker 全部修复，复审通过）。

### 第二次审计的清理

- [x] 由设置、插件、任务和回执的现行写入格式定义读取边界。坏数据隔离，当前格式的未完成回执在恢复时标记为结果待核对。
- [x] 以会话记录保存稳定标识、标题和置顶。裁剪保护各窗口运行中的任务，分叉按任务记录的 pi 会话边界复制。
- [x] 接通取消引用，修复交付目录保存失败和 CLI 启动重试。用隔离配置测试取消后发送、立即追问后分叉、并行任务裁剪和 CLI 生命周期。

本次变更通过构建、类型检查、lint、仓库与评测工具单测，以及 Electron 的 UI、CLI、插件、任务浏览器、会话回放、图片与 CDP 验证。侧栏夹具覆盖任务运行中与释放后的两个状态。首次按轮重跑验证等候瞬时 UI 状态而超时，夹具改为等待模型返回的新回复并复跑通过。现行存储和协议回写至源码地图。
