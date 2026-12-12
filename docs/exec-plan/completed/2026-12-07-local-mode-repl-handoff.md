# 交接文档：本机模式 REPL 执行范式（实现交接）

> **历史交接附件，不是当前实现指令。** 下文保留接入前快照；任意页与 `context.route()` 方案已被替换。现行浏览器边界见 [源码地图](../../../ARCHITECTURE.md#permission-modes) 与 [ADR 0018](../../adr/0018-local-mode-repl.md)，剩余验收见 [主计划](2026-12-07-local-mode-repl.md)。
> 岗位分工：方案设计已定稿（ADR 0018，用户逐项拍板），你的职责是按 ExecPlan 阶段 A→E 实现、验证、回写文档。**决策不要翻案；发现决策级问题（如阶段 A 摸底不通、benchmark 不达标）停下问用户，不要自行改方向。**

## 0. 一句话任务

本机（local）模式的浏览器执行从「15 个 Playwright 薄镜像工具 + codemode 沙箱」改为「单工具 `browser_js`（整段 JS）+ utility process 内 per-task 持久 REPL 注入真实 Playwright 对象」，配套 requestId 幂等、receipt 落盘、站点黑名单迁 `context.route()`、提示词改写。对话（chat）模式**一行都不动**。

## 1. 必读（按顺序，别跳）

1. 仓库根 [`AGENTS.md`](../../../AGENTS.md) —— 11 条不可违背约束 + 工作方式（提交前 CR、文档同步、官方源、防内部信息泄露）
2. [`docs/adr/0018-local-mode-repl.md`](../../adr/0018-local-mode-repl.md) —— **本次的唯一权威规格**，10 条决策 + 已知风险全在里面；同时看被它修订的两份：[ADR 0002](../../adr/0002-reuse-pi-agent.md)（第 3、4 项）、[ADR 0006](../../adr/0006-terminal-action-gate.md)（浏览器类终点门）
3. [`docs/exec-plan/completed/2026-12-07-local-mode-repl.md`](2026-12-07-local-mode-repl.md) —— 五阶段计划、验证通过标准、决策日志（已归档为「待验收」，剩余真实模型 A/B）
4. [`docs/research/tabbit/03-页面操作与执行范式.md`](../../research/tabbit/03-页面操作与执行范式.md) —— 被复刻对象：Tabbit 的 REPL 注入、CLI 契约、requestId/receipt、-47.2% 数据依据；[05-权限与安全.md](../../research/tabbit/05-权限与安全.md) —— 终点动作行为契约的措辞来源
5. [`ARCHITECTURE.md`](../../../ARCHITECTURE.md) —— 现有模块边界与进程模型（阶段 E 要回写它）

## 2. 决策速查（详见 ADR 0018，此处只列容易记错的）

| # | 决策 | 注意 |
|---|---|---|
| ① | local 走 REPL，chat 的 11 个只读镜像原样保留 | **local 模式不注册任何 `page_*` 镜像工具，不并存**（用户明确：直接替换） |
| ② | 终点门浏览器类 = 提示词行为契约（Tabbit 同款措辞：登录/验证码/支付/敏感值 → 报告并保留现场转交用户） | **bash 破坏性命令门保留**（`terminal-gate.ts` 里 bash 部分不动） |
| ③ | codemode 工具保留注册（交付物等用途），LOCAL_PROMPT 摘除浏览器批量指引 | 不是下架 codemode |
| ④ | receipt **落盘**（会话数据目录，任务结束保留） | 不是仅内存 |
| ⑤ | 不做页面归属模型；agent 可操作任意页面 | 但注入接口 `pages()/usePage()` 就是未来归属校验的挂点，实现时保持注入侧可收窄 |
| ⑥ | 站点黑名单迁到 `context.route()`，两种模式都生效 | route 必须在 context 建立即挂，先于任何模型可达请求 |
| ⑦ | 调用死线 120s（起步值，按实测调）、90s 空闲销毁 worker、超时/Stop 杀整 worker | 任务变量随之销毁是**接受的代价**，不做持久化恢复 |
| ⑧ | REPL 宿主 = 现有 utility process（`browser-adapter` 所在） | 不新开进程；若阶段 A 发现不可行，备选方案（独立 Node 子进程）先回报用户 |
| ⑨ | 不做 BYOK 模型门槛、不设镜像回退档 | benchmark 成功率显著下降时停下问用户 |
| ⑩ | **requestId 幂等是必修件**：变更类调用（保存/提交/下单类副作用）必须显式 `request_id`；只读可自动生成；同 ID 重跑返回原结果不重执行；改代码必须换新 ID | 这是防「回执丢失导致重复下单」的唯一硬防线，测试必须覆盖幂等路径 |

## 3. 代码地图（改哪里、动什么）

```
packages/agent-core/src/
  worker.ts          ← 主装配点。extensions() 装扩展、toolNames(mode) 定各模式工具集
                       （CHAT_TOOL_NAMES / BROWSER_TOOL_NAMES / COMPUTER_TOOL_NAMES），
                       createCodemodeExtension({mode:"on"}) 在这里。local 模式的工具集
                       要在这里改：去掉 page_* 系列、加 browser_js。另注意 worker.ts 里有
                       监听 pi 内置 write 工具完成事件转 file 事件的逻辑——交付物依赖它，别误删
  browser-tools.ts   ← 15 个 Playwright 镜像 + 4 个非镜像（list_tabs / page_click_link /
                       page_scroll / page_markdown）。local 模式摘除镜像；非镜像在 local 的
                       去留是开放点（见 §5），readonly 集合 CHAT_TOOL_NAMES 不动
  terminal-gate.ts   ← 终点门。bash 破坏性命令保留；浏览器类拦截随 page_* 消失自然失效，
                       确认无死代码残留
  site-blocklist.ts  ← 工具层黑名单，要迁到 adapter 的 context.route()（对话模式是否同步
                       迁移按实现统一，倾向统一，见 ExecPlan 阶段 C）
  prompt.ts          ← LOCAL_PROMPT 改写重点：整段 JS 范式牵引、终点行为契约、
                       requestId 契约、摘除 codemode 浏览器指引
  deliverables.ts    ← 不动（create_docx/xlsx 与本范式无关）
packages/browser-adapter/  ← CDP 通道与 Page 对象所在（pageFor/activeTab/tabs()）。
                       新执行器要从这里拿真实对象；黑名单 route() 挂在 context 建立处
packages/agent-core/verify/bench.mjs  ← pnpm verify:bench（12 任务回归）
```

依赖：`@earendil-works/pi-coding-agent` **精确钉版 1.7.0**，升级守 ADR 0002 补充的同步纪律（逐版本 bump 读 CHANGELOG、重跑基准任务）。本地 pi 检出在 `/Users/skyler/Documents/personal/pi`（earendil-works/pi，只读参照，不发布、不是本项目依赖）。

REPL 参照实现：Tabbit 的 `persistent-evaluator.mjs`（`node:repl` + `useGlobal:false`，对象 `Object.assign` 进 context，模型代码包 async IIFE 执行，同任务多次调用共享作用域）与 `task-worker.mjs`（`connectOverCDP` + worker 线程）。Tabbit 已安装在本机，runtime 源码位置与证据链见调研 03 的「来源」节。

## 4. 为什么是这条路（预答你可能会问的）

- **为什么不合并成「一个工具，参数是 api+代码」**：一次调用仍是一个动作，往返不变；终点门判据（selector/value）埋进代码字符串拿不出来——两头不占。已否决。
- **为什么不留在 codemode 沙箱**：隔离最好但轮次开销结构性存在；Tabbit 实测整段 JS -47.2% 输入 token。用户知情选择了「信任 + 审计」。
- **为什么 requestId 是必修件**：Agent 对「回执丢失」与「未执行」不可区分，重试本能会造成重复下单；幂等键是唯一硬防线。测试中必须模拟「执行成功但回执丢失→同 ID 重跑」断言不重复执行。
- 注入对象最小集（ADR 0018 第 1 条）：`browser/context/page/pages()/usePage()/artifactPath()/assert/expect`。是否补观察类 helper（Tabbit 的 `observe/triggerAndObserve` 对应物）是开放点，阶段 D 按提示词实测定。

## 5. 开放点（阶段内自决，决策级再问用户）

1. 非镜像工具（`list_tabs`/`page_markdown`/`page_read` 等）在 local 模式的去留——倾向保留少量只读便利工具，以提示词实测模型行为定。
2. receipt 落盘的清理策略（跟随任务历史删除）与文件格式（建议 append-only JSONL）。
3. 长任务（下载等待）是否需要死线豁免机制。
4. `context.route()` 与 CDP 附着的初始化次序实测。

## 6. 工作方式与验证（仓库硬规则）

- **推进节奏**：每完成一个阶段更新 ExecPlan 的进展/意外与发现；阶段 E 结束回写 `ARCHITECTURE.md`（执行范式章节）并在 ADR 0018 追加更新记录（如有实测修正）。
- **提交纪律**：用户明确要求才 commit+push；每次提交前启动**只评审不改码的子代理 CR**（提示附完整 diff、ADR 0018 链接、仓库路径）；push 走本机代理环境变量（`https_proxy=http://127.0.0.1:7897`，不改 git config）。
- **验证命令**：`pnpm build` → `pnpm typecheck` → `pnpm lint`；浏览器链路回归 `pnpm verify:bench`（12 任务）；涉及真实 agent 链路的验证脚本注意坑：必须在脚本顶层同步 `require("../out/main/index.js")`（详见 `apps/desktop/verify/composer-images.cjs` 的模式），且**不要连用户正在跑的 `pnpm dev` 实例的调试端口**。
- **环境**：先 `PATH="$HOME/.nvm/versions/node/v24.14.0/bin:$PATH"`（不要动用户级 npm prefix）；corepack 装 pnpm 前 `export COREPACK_NPM_REGISTRY=https://registry.npmjs.org`；Electron 二进制缺失时 `https_proxy` 走 GitHub 官方源。
- **红线**：代码/提交/PR 里不得出现公司内部链接与出处；依赖一律官方源；agent-core 不得 import Electron 模块。

## 7. 当前状态（2026-12-07）

- 已完成：ADR 0018 + ExecPlan + PRD v0.28 §10 第 38 项 + ADR 0002/0006 状态标注。代码零改动，工作区干净。
- 从阶段 A 开始：utility process 内 `node:repl` + worker_threads 组合摸底（约束、注入方式、`usePage` 语义），结论写进 ExecPlan「意外与发现」。

## 8. 用户偏好的沟通方式

产品/架构决策停下确认，风险小的自行闭环；发现与预期不符时先报数据再提建议；汇报要区分已验证/未验证/剩余风险。
