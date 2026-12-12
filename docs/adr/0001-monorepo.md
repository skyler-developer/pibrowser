# 0001. 采用 monorepo 组织代码仓库

- 状态：已采纳
- 日期：2026-11-28

## 背景

架构设计要求「Agent 核心独立包，不依赖 Electron，便于未来迁移 Chromium fork」（架构设计 §9 第 2 条），但此前没有明确这是**包边界**还是**仓库边界**。两种理解都能满足该约束，仓库形态因此成为脚手架之前必须先定的决策。

相关约束：

- 壳与 Agent 解耦：Agent 核心不依赖 Electron API，通过抽象接口访问浏览器与存储。
- 后期可能评估 Chromium fork，届时浏览器访问层需要被单独替换。
- 项目为单人开发、AI Coding 为主，当前没有对外发版需求。

## 决策

采用 monorepo，使用 pnpm workspace 管理，首批划分为：

| 路径 | 职责 |
|---|---|
| `apps/desktop` | Electron 壳：主进程、渲染进程 UI、扩展兼容层、本地服务 |
| `packages/agent-core` | Agent 核心：任务路由、规划、双范式执行器、状态机、上下文管理、回放记录 |
| `packages/browser-adapter` | 浏览器访问层：向 Agent 核心暴露浏览器抽象接口，内部封装 Playwright / CDP |

规则：

- 「独立包」指**包边界**，不是仓库边界。边界由 TypeScript project references 和 lint 规则强制，不靠拆仓库。
- `packages/agent-core` 不得 import 任何 Electron 模块；访问浏览器一律经过 `packages/browser-adapter` 的接口。
- 其余模块（工具层、模型路由、存储等）暂不预先拆包，默认先落在 `packages/agent-core` 内，是否拆出在脚手架 ExecPlan 中按实际依赖决定。
- 当前不对外发布任何包。

## 备选方案

**Polyrepo**：壳、Agent 核心、浏览器适配层各自成仓，靠 npm 包或 git submodule 引用。

- 落选原因 1：本项目最复杂的接口在「壳 ↔ Agent 核心 ↔ 浏览器访问层」这条链上，拆仓库后 Agent 在最需要跨模块理解的边界上只能看到 API，看不到实现与影响面。
- 落选原因 2：改接口需要先发包再升依赖，多一轮往返，对单人项目是纯开销。
- 落选原因 3：polyrepo 的主要好处是独立发版与权限隔离，本项目当前都不需要。

**单包**：所有代码放在一个包内，用目录区分。

- 落选原因：包边界没有任何强制力，「Agent 核心不依赖 Electron」只能靠自觉，解耦约束容易随时间失效。

## 后果

- 正面：Agent 可跨模块理解、修改和验证；一次提交即可贯穿壳与 Agent；迁移 Chromium fork 时只需替换 `packages/browser-adapter`。
- 代价：需要在脚手架阶段就配好 workspace、project references 和边界 lint 规则，这部分属于一次性成本。
- 后续关注：
  - `packages/browser-adapter` 与 `apps/desktop` 的职责切分（谁持有 WebContents、Playwright 在哪一侧连接）待脚手架 ExecPlan 确定。
  - 若日后希望 Agent 核心被社区独立复用，可再单独发版或拆仓；从 monorepo 拆出比从 polyrepo 合回容易。
