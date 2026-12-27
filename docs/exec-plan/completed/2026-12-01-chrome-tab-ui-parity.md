# Chrome / Tabbit 标签栏与浏览器壳 UI 对齐

- 状态：已完成
- 创建：2026-12-01
- 对应里程碑：MVP 浏览器基础 UI；前置为 [UI 全面对齐](../completed/2026-11-29-ui-parity.md) 与产品插件架构 ADR 0010 / 0011

## 1. 目标（Goal）

参考 `references/` 中的浏览器实现，把横向标签页、垂直标签页、标签页组及浏览器壳的高频样式和交互尽量对齐真实 Chrome；AI 面板继续保持已确认的 Tabbit 形态。验收以可感知的产品行为为准，不做独立的新视觉体系，也不只做静态皮肤。

## 2. 范围（Scope）

- 做：
  - 横向标签：Chrome 式选中/悬停背景、分隔线、关闭按钮、固定标签、拖拽位置与插入反馈、新建按钮。
  - 垂直标签：相同语义和状态，清晰的选中/悬停/按压、折叠态、关闭与新建反馈、拖拽插入位置。
  - 标签组：彩色组头、原位展开/折叠、命名和颜色菜单、拖入/拖出、解散；横竖布局保持同一组状态与原子标签操作。
  - 壳层：地址栏、导航按钮、书签栏、建议/查找/权限等通用弹层的 Chrome 式密度、描边、hover/pressed/focus 和动效。
  - 真实 Electron 中覆盖横竖布局、分组、深浅色、窄窗口和原生网页边界。
- 不做：
  - 不重做已按 Tabbit 实机对齐的 Agent 面板，不改变双模式、终点动作门或 Agent 协议。
  - 不引入 Spaces、分屏、多任务并行、Chrome 数据导入、自动分组、组保存/共享或第三方 React UI 动态加载。
  - 不承诺本轮补齐拖出成窗、多选标签、完整 Chrome 下载/书签管理器等既有矩阵中的独立能力缺口。

## 3. 背景（Context）

- 产品基线：[UI 对齐矩阵](../../reference/ui-parity-matrix.md)，浏览器基础 UI 对齐 Chrome，AI 面板对齐 Tabbit。
- 交互约束：[UI 与交互规范](../../reference/ui-interaction-guidelines.md)。
- 插件边界：`@pibrowser/plugin-top-tabs`、`@pibrowser/plugin-vertical-tabs`、`@pibrowser/plugin-tab-groups` 各自拥有组件、业务状态和样式；宿主只提供公开标签快照与原子操作。
- 参考优先级：Chrome 现有行为与 UI 矩阵 > `references/chrome-tabs` 的标签形态和拖拽反馈 > 其他参考仓库的壳层布局。无许可证仓库只看思路，不复制代码。

## 4. 约束（Constraints）

- 保留用户工作区已有的未提交修改，尤其是 Agent 面板、错误页和 shell 回归改动。
- 不把分组状态、菜单或条件分支移入 `App.tsx`、主进程或私有 IPC；确需能力时只扩展通用 SDK 原子操作。
- 原生 `WebContentsView` 几何继续使用共享 `LAYOUT`；不用 React 叠层遮盖网页，不给真实布局尺寸加过渡。
- 保留既有测试依赖的主要 DOM 钩子，或在变更同时更新验证脚本。
- 所有图标按钮有可访问名称，键盘/IME、焦点归还、减少动态效果和深浅色对比度按 UI 规范验收。

## 5. 计划（Plan）

| 阶段 | 内容 | 产物 |
|---|---|---|
| A | 盘点参考与当前差距，运行改动前 UI 基线 | 差距清单、基线结果、本计划 |
| B | 改造共享标签主题、横向与垂直插件 | Chrome 式普通标签与拖拽反馈 |
| C | 重构分组插件的原位组头、折叠与组菜单 | 横竖一致的 Chrome 式分组交互 |
| D | 统一壳层工具栏、地址栏、书签栏和弹层微交互 | 浏览器壳样式与状态反馈 |
| E | 静态检查、Electron 自动化与截图验收，修复回归 | 验证记录和截图 |
| F | 回写 UI 矩阵与 ExecPlan | 长期事实和剩余差异 |

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | `pnpm verify:ui` | 记录现有工作区基线；若失败先区分既有问题与本轮问题 |
| B–D | `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build` | 全绿，无包边界回退 |
| E | `pnpm verify:ui` / `pnpm verify:plugins` | 横竖切换、分组增删改/拖拽/回退、焦点与原生几何全过 |
| E | 真实 Electron 截图与交互检查 | 深浅色、横竖、分组展开/折叠、长标题、多标签与窄窗口无明显破版；减少动态效果可用 |

## 7. 风险（Risks）

| 风险 | 对策 |
|---|---|
| 分组视觉重排与真实标签顺序不一致 | 所有排序仍调用宿主 `move`；组视图按 canonical order 投影，拖入组时同步移动标签 |
| 横竖区域切换导致组状态丢失 | 验证同一插件跨区域替换时的状态保留；必要时在插件包内提升共享状态，不进宿主 |
| 为贴近 Chrome 使用装饰动效而拖慢高频操作 | 切换立即生效，仅颜色/透明度走 120ms；不做布局等待 |
| 与未提交的错误页和 AI 面板改动冲突 | 只改通用壳层变量和明确相关规则，保留现有组件行为 |

## 8. 进展（Progress）

- 2026-12-01：读取产品、研究、架构、UI 规范和插件 ADR；确认用户目标为尽量贴近 Chrome / Tabbit，而非新设计风格。
- 2026-12-01：定位主要差距：横栏蓝色选中条和弱分隔不像 Chrome；竖栏状态反馈不足；分组使用独立详情视图而非原位组头/折叠，缺少颜色与 Chrome 式组菜单。
- 2026-12-01：阶段 A 基线通过：Node 22 环境下 `pnpm build && pnpm --filter @pibrowser/desktop verify:ui` 全过；后续检查显式切换 Node 24。
- 2026-12-01：阶段 B/C 首轮实现：普通横竖标签更新 Chrome 式状态与拖放；分组改为原位彩色组头、折叠、内联重命名、原生菜单和拖入/拖出。SDK 新增有界通用原生菜单契约，宿主不解析分组业务。
- 2026-12-01：阶段 D 完成：工具栏、导航按钮、地址胶囊、建议选中态、书签栏与 Chat 开关统一 Chrome 式底色、密度和状态反馈；未改动 Agent 面板的 Tabbit 形态。
- 2026-12-01：阶段 E 完成：普通横栏增加前置/末尾插入排序回归；分组重命名保存或 Escape 后焦点归还组头。真实 Electron 截图覆盖普通横栏浅色、分组横竖浅色/深色及 960px 窄窗口，未发现溢出、遮挡或原生网页几何错位。
- 2026-12-01：阶段 F 完成：回写 UI 对齐矩阵、源码地图、技术架构 §12.2 与文档索引。
- 最终验证（Node 24.14.0）：`pnpm typecheck`、`pnpm lint`、`pnpm test`（12/12）、`pnpm build`、`pnpm --filter @pibrowser/desktop verify:ui`、`pnpm --filter @pibrowser/desktop verify:plugins` 全部通过；`pnpm --filter @pibrowser/desktop exec electron verify/tab-visual.cjs` 通过，6 张截图生成于 `/tmp/pib-*.png`。

## 9. 决策记录（Decision Log）

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-01 | 浏览器壳和三种标签视图以 Chrome 为直接基线，Tabbit 仅保留 AI 面板与新标签页既有形态 | 用户补充与 PRD §10 第 24/32 项 | 全部仿 Tabbit；重新设计独立风格 |
| 2026-12-01 | 分组改为原位彩色组头 + 展开/折叠 + 弹出组菜单 | Chrome 标签组基本交互；避免当前详情页式导航 | 保留底部 select 和组详情页 |

## 10. 意外与发现（Surprises & Discoveries）

- 用户所称 `reference` 实际目录为 `references/`，其中 `chrome-tabs` 提供可借鉴的 MIT 标签形态；`browser-base` 无许可证，只用于理解交互。

## 11. 结果与复盘（Outcomes & Retrospective）

本轮把浏览器基础 UI 的直接基线收敛到 Chrome，同时保留 Tabbit AI 面板，不再让标签栏使用独立蓝色选中条或详情页式分组导航。分组业务仍完整留在可选插件内；宿主只增加通用、有界的原生菜单能力，没有引入分组专用状态或 IPC 动作。

长期事实已回写：

- `docs/reference/ui-parity-matrix.md`：C7 与横竖标签/壳层的当前实现、验证证据和剩余差异。
- `ARCHITECTURE.md` 与 `docs/architecture/开源Agent浏览器-MVP技术架构设计.md` §12.2：`openMenu` 的通用契约、校验和插件边界。

剩余差异是有意保留的范围边界：拖出标签直接成窗、⌘点选多标签拖动和触控板手势未实现；组状态按当前窗口保存，不做跨重启保存、自动分组或共享。截图是固定数据场景的视觉回归，真实网页 favicon、音频指示和中键仍按矩阵人工抽验。
