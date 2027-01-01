# 架构决策记录（ADR）

ADR 记录一次取舍的背景、决策与后果。它回答的是「为什么是这样，而不是另一种」，写的是当时的判断，结论写后不改——要改就写一份新的 ADR 取代旧的。

## 什么需要记

- 架构边界与模块划分（如 Playwright 如何接入 Electron 标签页）
- 技术选型与依赖引入、替换、移除
- 范围与验收标准的变更
- 安全模型的调整

拼写修正、目录搬迁之类的日常变更不需要。

## 与 PRD 的分工

- ADR 负责背景、取舍、结论与取代关系；涉及产品行为、范围或验收时，再回写 PRD 对应章节与 §10 的一句结论和链接。纯技术取舍不再同步复述到 PRD。
- 早期没有 ADR 的确认项可在 PRD §10 与架构设计 §9 追溯；旧条目不能覆盖后续决策。当前实现见 [源码地图](../../ARCHITECTURE.md)。

## 按主题查找

| 主题 | 决策 |
|---|---|
| 仓库、Agent 与浏览器接入 | [0001 monorepo](0001-monorepo.md)、[0002 复用 pi](0002-reuse-pi-agent.md)、[0003 utility process](0003-playwright-cdp-utility-process.md)、[0018 本机 REPL](0018-local-mode-repl.md)、[0028 外部 Agent CLI](0028-external-agent-cli.md)、[0044 对外通用 MCP Server](0044-external-mcp-server.md)、[0039 Windows 本机管道](0039-windows-local-cli-pipe.md)、[0040 外部 Agent 后端](0040-external-agent-backend.md)、[0029 目标模式](0029-goal-mode.md)、[0032 本机模式发现 pi 扩展与技能](0032-discover-extensions-skills.md)、[0033 Agent 能力沉淀](0033-agent-capability-promotion.md)、[0035 任务页裸 CDP 会话](0035-task-page-raw-cdp-session.md)、[0036 壳层原生弹窗对 Agent 可见](0036-shell-native-prompts-agent-visibility.md)、[0019 原标签页与结果页](0019-original-tab-and-result-pages.md)、[0021 标签页清单与认领](0021-tab-inventory-and-claim.md)、[0023 统一标识 pibrowser](0023-unified-pibrowser-identifier.md) |
| 权限、会话持久化与日志 | [0004 M0 试用历史](0004-demo-open-permissions.md)、[0005 双模式](0005-mode-based-permissions.md)、[0006 终点动作类别门](0006-terminal-action-gate.md)、[0030 取消 bash 破坏性命令门](0030-remove-bash-destructive-gate.md)、[0034 默认模式改为本机](0034-local-mode-by-default.md)、[0007 持久分区](0007-persistent-session-default.md)、[0008 标签网络日志](0008-network-log-per-tab.md)、[0025 标签控制台日志](0025-per-tab-console-log.md)；浏览器门的修订见 [0018](0018-local-mode-repl.md)；对话模式单工具见 [0024](0024-chat-single-browser-tool.md) |
| 产品插件 | [0009 第三方命令插件](0009-external-plugins.md)、[0010 宿主边界](0010-plugin-first-product-ui.md)、[0011 独立插件包](0011-product-plugin-packages.md) |
| 手机伴侣 | [0041 手机伴侣预览](0041-mobile-companion.md) |
| 浏览器数据与迁移 | [0026 Chrome 导入（书签、历史、登录态、扩展）与书签文件夹](0026-chrome-import-and-bookmark-folders.md)、[0037 发布前不做旧数据兼容](0037-no-legacy-data-compatibility.md) |
| Chrome 扩展更新 | [0043 商店扩展的权限复核与原子更新](0043-store-extension-updates.md) |
| 许可与治理 | [0027 Apache-2.0 许可证](0027-apache-2.0-license.md) |
| 界面、模型与会话 | [0012 面板对齐](0012-agent-panel-tabbit-parity.md)、[0015 模型目录](0015-model-provider-catalog.md)、[0016 本地项目](0016-project-selection.md)、[0031 项目规则文件注入](0031-project-context-files.md)、[0020 会话面板与输入框](0020-conversation-panel-and-composer.md)、[0022 会话流对齐](0022-conversation-stream-tabbit-alignment.md)（取代并删除了 0013 并行会话、0014 会话归属标签、0017 Lexical）、[0038 Agent 页内光标](0038-agent-cursor-overlay.md)、[0042 只读运行失败不降级结局](0042-read-run-failure-outcome.md) |

## 命名

`NNNN-<英文短名>.md`，四位序号从 `0001` 起，只增不改。新 ADR 取代旧 ADR 时，旧文件的状态改为「已被 NNNN 取代」，文件保留。

## 模板

```md
# NNNN. <决策标题>

- 状态：已采纳 / 已废弃 / 已被 NNNN 取代
- 日期：YYYY-MM-DD

## 背景

当时面对什么问题，有哪些约束。

## 决策

做出了什么选择。

## 备选方案

考虑过哪些方案，各自为什么落选。

## 后果

这个选择带来的正面影响、代价和需要后续关注的事项。
```
