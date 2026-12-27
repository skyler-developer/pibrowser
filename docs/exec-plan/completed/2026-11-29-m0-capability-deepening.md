# M0 能力深化：复杂页面的 AI 操作专项

- 状态：已完成
- 创建：2026-11-29
- 完成：2026-11-30
- 对应里程碑：M0 之后、MVP 之前的能力深化（见 PRD §7）；承接 [M0 三个基准任务](../completed/2026-11-29-m0-benchmarks.md)

## 1. 目标（Goal）

让 Agent 在三类**复杂页面**上也能可靠地操作，并把验证手段固化为可重复的基准：

1. **iframe 嵌套**：两层嵌套的 iframe 内有表单与列表（常见于后台系统、支付页、嵌入式编辑器）。
2. **虚拟列表**：上千行、只渲染可视区的滚动列表（常见于表格、信息流、日志面板）。
3. **伪终端**：页面本身是一个远程终端（xterm.js 一类），内容渲染在 canvas/WebGL，普通读 DOM 读不到（常见于服务器控制台、云端 IDE）。

附带交付：把基准驱动从临时脚本固化为仓库内的 `verify:bench`，对三个基准任务与三个复杂场景各重复运行，产出成功率与耗时表——这是用户要求「后期需要重复稳定性验证」的落地。

## 2. 范围（Scope）

- 做：
  - 三张本地测试页（`apps/desktop/verify/pages/`）：`frames.html`、`virtual-list.html`、`terminal.html`（xterm.js + 假 shell）
  - 浏览器工具补齐：`frame` 参数（`frameLocator`）、无选择器的键盘输入、`page_scroll`、`page_read` 的可视区模式；终端读屏方案按实测决定
  - 每个场景 3 个难度任务，记录成功率与失败原因；失败即调工具或提示词，再测
  - `verify:bench`：CDP 驱动真实壳，可重复运行，输出表格
- 不做：
  - 会话持久化、任务历史、设置页（归下一个「日常可用」ExecPlan）
  - 规划器、显式范式路由
  - 真实远程终端的对接（测试页的假 shell 只模拟 ls / cat / echo / pwd）
  - 扩展兼容、回放、其余 Demo「不做」清单项

## 3. 背景（Context）

- 三个基准任务已在真实壳跑通（见上一份 ExecPlan）；工具集 14 个，均以 CSS 选择器定位，`page_read` 读的是 `body` 的 `innerText`。
- 已知缺口：`page_*` 工具没有 `frame` 参数，进不了 iframe；键盘输入必须先定位到元素，xterm 这类隐藏 textarea / canvas 终端未必可行；虚拟列表只渲染可视行，`page_read` 读不到未渲染的行，也没有滚动工具。
- 终点动作门（ADR 0006）已按用户决定放宽：登录表单只拦密码框与提交控件。
- 远端提交：`d53f01f`。

## 4. 约束（Constraints）

- 遵守根目录 `AGENTS.md`：包边界、单通道 `MessagePort`、Playwright 只在 `browser-adapter`、代码注释不含内部信息。
- 新增工具必须是 Playwright `page` API 的薄镜像，并同步到 `BROWSER_TOOL_NAMES` / `CHAT_TOOL_NAMES`。
- 新依赖一律官方源、精确版本、带安装脚本的在 `allowBuilds` 显式审阅。
- 产品功能或架构设计的决策先停下确认；风险小的自行闭环。
- 重复稳定性验证：本次基准任务允许跳过，但在本计划的阶段 D 必须补上。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A 测试页 | `frames.html`（外层 iframe 嵌内层 iframe，内层有表单与列表）；`virtual-list.html`（1000 行，固定行高容器，滚动时渲染 ±10 行，每行有按钮与编号）；`terminal.html`（xterm.js，假 shell 支持 `ls` / `cat <file>` / `echo` / `pwd` / `clear`，有滚动历史） | 三张可在 `file://` 打开的页面 |
| B 工具补齐 | `frame` 参数贯穿 `page_*`（`page.frameLocator(selector)`）；`page_keyboard_type` / `page_key_press`（`page.keyboard`，无选择器）；`page_scroll`（`window.scrollBy` / 元素 `scrollIntoView`）；`page_read` 加 `viewportOnly`；终端读屏先验证 `page_screenshot` 能否胜任，再决定是否做 `page_read_terminal`（读 xterm buffer 或 accessibility 树） | 工具与提示词更新，`ARCHITECTURE.md` 工具表同步 |
| C 专项测试与调优 | 每个场景 3 个任务：基础（读 / 定位）、中等（填 / 点）、复杂（跨 frame 或跨滚动位置的多步操作）；每轮记录成功率、耗时、失败原因；迭代到基础与中等 100%、复杂 ≥ 2/3 | 测试记录表 + 调优清单 |
| D 重复稳定性 | 把 CDP 驱动固化为 `packages/agent-core/verify/bench.mjs`（任务定义 + 产物检查 + 结果表），根脚本 `verify:bench`；三个基准 + 三个复杂场景各重复 3 次 | 成功率与耗时表，写入本计划 |
| E 收口 | 回写 `ARCHITECTURE.md`、README、架构设计 §2.3（工具清单）与 §12（遗留） | 文档更新 |

A → B → C 有依赖；D 在 C 之后；E 最后。

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | CDP 打开并操作三张页面 | 通过：两层 iframe 内可填表、可点按钮；虚拟列表滚到第 500 行只渲染附近行、可点击；终端用 canvas 渲染器（DOM 无输出文本）、可输入并回显。`@xterm/xterm@5.5.0` + addon-fit 0.10.0 + addon-canvas 0.7.0，均无安装脚本；运行时文件由 `pnpm --filter @pibrowser/desktop vendor` 复制到 git 忽略的 `vendor/`。**已完成** |
| B | 场景任务实跑 | 通过：`frame` 参数贯穿 9 个工具（`frameLocator`）；`page_keyboard_type` / `page_key_press` 可在终端输入；`page_scroll` 后 `page_read` 读到新行；`page_click` 加 `force`。工具数 14 → 18。**已完成** |
| C | `verify:bench` 单次 | 首轮单跑：iframe 3/3、虚拟列表 3/3、终端 3/3。调优两处后耗时：F2 65 s → 9 s，T1 47 s → 11 s。**已完成** |
| D | `verify:bench` 重复运行 | **9 轮完整重复，12 个任务 120/120 通过，0 失败**（原始记录：`2026-11-29-m0-capability-bench.jsonl`）。平均耗时：research 13.3 s、extract 6.7 s、batch 4.0 s、frames 3.5–4.6 s、list 3.1–7.3 s、term 10–20 s。**已完成** |
| E | 人工加脚本 | `ARCHITECTURE.md` 工具表与命令表已更新；本计划归档。**已完成** |

每个阶段结束都要写明：哪些已验证、哪些未验证、还剩什么风险。

## 7. 风险（Risks）

| 风险 | 影响 | 对策 |
|---|---|---|
| xterm.js 内容在 canvas 上，`page_read` 与 `page_screenshot` 都读不准 | 终端场景无法闭环 | 先验证截图可读性；不行则读 xterm 的 buffer API（`term.buffer.active`）或开启 accessibility 树做专用工具 |
| 虚拟列表的行没有稳定选择器 | 定位失败 | 测试页给行加 `data-index`；真实页面靠 `page_evaluate` 滚动 + 文本匹配，提示词里写清套路 |
| 复杂页面把上下文撑满 | 任务中断 | `page_read` 的可视区模式与 `maxChars`；必要时分步 |
| 调优变成对测试页的过拟合 | 真实页面无效 | 每个调优点要对应一类通用能力（工具 / 提示词），不写针对某页的特判 |
| 重复运行耗时与 token 成本 | 验证一次要很久 | `verify:bench` 支持按任务运行；默认单次，`--repeat 3` 才重复 |

## 8. 进展（Progress）

- 已完成：阶段 A–E 全部完成。
- 当前状态：已归档。
- 下一步：「日常可用」ExecPlan（会话持久化 ADR 0007、任务历史、设置页），或继续扩展复杂场景。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-11-29 | MVP 切入点选「能力深化」，专攻 iframe / 虚拟列表 / 伪终端 | 用户确认 | 先做「日常可用」（会话、设置页） |
| 2026-11-29 | 终点动作门的登录类放宽为只拦密码框与提交控件 | 用户确认；用户名等普通字段允许 Agent 填 | 维持全字段拦截 |
| 2026-11-29 | 重复稳定性验证本次跳过，但在本计划阶段 D 必须固化并补做 | 用户确认 | 现在就重复跑基准 |
| 2026-11-29 | 会话持久化默认开启 + 临时会话入口；实现排在「日常可用」ExecPlan | 用户确认按建议执行；见 ADR 0007 | 默认不持久化 |
| 2026-11-30 | 终端读屏用 `page_screenshot`，不做终端专用工具 | 实测 deepseek-flash 能从截图准确读出 canvas 终端内容（`ZEBRA-42`、`ls` 输出）；专用工具会绑定具体终端实现 | 读 xterm buffer；accessibility 树 |

## 10. 意外与发现（Surprises & Discoveries）

- **终点动作门在 frame 内曾造成每次操作固定 30 秒延迟**：门用 `page.locator(selector)` 在顶层文档找元素，元素在 frame 里就要等满 Playwright 默认超时再放行。修复：门跟随 `frame` 参数，分类检查只用 1 秒超时。教训：任何在钩子里碰页面的代码，必须和工具一样尊重 `frame`，并用短超时。
- **canvas 覆盖的容器点不动**：对 xterm 的外层 `#terminal` 调 `click()`，Playwright 的命中检查发现事件落在 canvas 上，重试到 30 秒。修复：`page_click` 加 `force` 参数（镜像 Playwright），提示词建议直接点 canvas / screen 元素。
- `@xterm/*` 插件只兼容改名后的 `@xterm/xterm`，与旧包 `xterm@5.3.0` 混用会报 `undefined.createElement`；且 addon-canvas 必须在 `term.open()` 之后加载。
- xterm 5 默认是 DOM 渲染器，`innerText` 能读到输出；真实终端多用 canvas / WebGL。测试页必须用 canvas 渲染器才贴近真实。
- `verify:bench` 的 `--repeat` 解析曾把端口号当成重复次数，于是意外跑了 9 轮——反而拿到了远超计划的稳定性数据；解析已修。
- 嵌套 iframe、虚拟列表、canvas 终端三类场景都不需要专用工具，补齐 `frame`、无选择器键盘、滚动、`force` 四个通用能力后即可覆盖；模型在 20 条批量、10 行跨滚动点击上都自发使用 codemode。

## 11. 结果与复盘（Outcomes & Retrospective）

### 结果

- **目标达成**：三类复杂页面（两层嵌套 iframe、1000 行虚拟列表、canvas 渲染终端）各 3 个任务全部通过；连同三个 M0 基准任务，12 个任务在 9 轮重复中 120/120 通过。
- 新增能力：`frame` 参数、`page_keyboard_type` / `page_key_press`、`page_scroll`、`page_click` 的 `force`、`page_read` 指定容器；工具 14 → 18。
- 基础设施：三张测试页、`verify:bench`（可重复、可选任务、可输出 JSONL）、主进程写入调试端口文件。

### 验证结论与未验证项

- 已验证：9 轮 × 12 任务；每轮平均耗时 3–20 s。
- 未验证：真实网站的 iframe（跨域、sandbox 属性）；真实远程终端（xterm 以外的实现，如 ttyd、wetty 的键盘细节）；数百行表格对 `create_xlsx` 参数体积的影响；终端任务单次耗时波动较大（term3 见过 31 s），原因未查。

### 遗留问题

- 对话模式与本地模式各自记忆；任务历史不跨会话；Key 仍走 `.env`。
- 真实页面的虚拟列表不一定有稳定的 `data-index`，依赖提示词套路（滚动 + 读 + 文本匹配），未在真实页面上验证。

### 可复用经验

- 复杂页面先问「缺的是通用能力还是页面特判」：本计划四个通用能力覆盖了全部场景，没有写任何页面特判。
- 钩子代码与工具代码要共享同一套定位逻辑（tab、frame、短超时），否则会在最隐蔽的地方引入固定延迟。
- 测试页要贴近真实（canvas 渲染器），否则会得出「`page_read` 能读终端」的错误结论。

### 回写位置

- `ARCHITECTURE.md`（工具表、复杂页面套路、`verify:bench`）；`ARCHITECTURE.md` Demo 设置（登录拦截范围）。
- ADR 0006（登录类范围）；ADR 0007（会话持久化）。
