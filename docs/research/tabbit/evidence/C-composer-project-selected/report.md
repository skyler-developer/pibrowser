# C-composer-project-selected — 项目已选态（B-013 对齐）

对比日期：2026-12-12。驱动：CDP（Tabbit 9333 实例 / OAB 调试端口）。

## 结论

差异确认并已修复（两轮）：第一轮把项目选择放进输入卡内部头部条（c2d0f05）；随后实机调试 Tabbit 发现真实附着形态是**卡外**——taskBar 为 absolute 定位、各级祖先背景全透明、位于输入卡正上方 6px，卡的九宫格边框只包住编辑器与工具条。第二轮把 `.composer-project-row` 移出 `.agent-input` 作为其前置兄弟节点，并对齐 6px 间距与未选态全前景色（详见 backlog B-013、ui-parity-matrix A9、DESIGN.md §7.7 v2.0）。

## Tabbit CDP 实测（NTP 已选态，dark）

- 头部行 `HomeComposerTaskControls_taskBar`：高 34px（28px 内容 + 6px 底距），flex，gap 8px，`position: absolute`，位于输入卡正上方卡外（透明底，与输入卡无同一实底容器；与卡的间距 6px 由 padding-bottom 提供）。
- 透明性取证：taskBar 及其各级祖先的 computed background 均为 transparent，卡片视觉边界由 `svg-nine-slice-frame` 装饰提供；容器拓扑以结构关系（相邻/包含）判定，不依赖坐标差（见 doc 14「容器拓扑对照」）。
- 已选 chip：`button` 28px 高、999px 圆角、padding 0 8px、透明底无边框、`rgb(255,255,255)` 文字 13px/20px、gap 6px；内含 14×14 folder SVG + 截断标签；悬停另有浅色叠加。
- chip 的 clear ×：常驻 DOM（`LocalAgentProjectSelector_clear`），默认 `opacity: 0`，悬停 chip 时 0→1；**位于 chip 左缘**（rect x 比容器大 3px，24×28，中心与 folder 图标中心重合），悬停时覆盖/替换 folder 图标位，标签位置不变。首轮取证曾误记为「右侧常驻按钮」——两个信号（opacity:0、左缘 rect）当时已入档但未读出，机制修复见 doc 13 §5.1（真指针 hover 双行采样/可见性报警/rect 推导位置）。
- 头部行右端为权限选择（完全访问 ∨），不属于项目选择本格。
- 数据：`tabbit-chip-cdp.json`（样式链与子元素）、`tabbit-taskbar-topology.json`（composer 卡片子区拓扑：taskBar 在上、输入卡在下）。

## OAB 改造后实测（CDP 截图与几何）

- 未选：`.composer-project-row` 内 folder 图标 +「选择项目」入口（前景全色，对齐 Tabbit 未选态白字；悬停 agent-hover 胶囊；未选态悬停不影响 folder）。
- 已选：28px 胶囊 chip（999px 圆角、0 8px 内边距、13px/20px、14px folder 图标、截断，颜色映射 PIB token）；悬停 chip 时 folder 淡出、同位 ×（24×28，`left: 3px` 中心重合）淡入，移开恢复；行位于 `.agent-input` 卡外正上方（composer 网格 gap 8px + `margin-bottom: -2px` = 6px，与 Tabbit 一致）。
- CDP 几何复验：未选行 y=694 h=28（底 722），输入卡 y=728 → 间距恰为 6px；hover 复核：默认 clear opacity 0/pointer-events none（folder 1），悬停 clear 1/folder 0，× 中心 295 = folder 中心 295，点击 × 解除关联回「选择项目」，未选态悬停 folder 不受影响。
- 截图：`docs/research/ai-feature-clicktest/screenshots/2026-12-12/b013-oab/`（unselected / menu-open / selected）；hover 态截图见当轮验证记录（/tmp 已清理，形态同 Tabbit 截图）。
- 验证：`shell-ui` verify 全量 27/27 PASS（含项目选择段：cancel/persist/search/focus、id-only prompt binding、切换运行中会话开新草稿、取消关联按钮分支含 hover 门控默认隐藏断言）。

## 残留差异（进台账/矩阵）

- Tabbit 未选态 NTP 头部条内联「最近项目 chips」；PI 浏览器最近项目保留在下拉菜单分组（矩阵 §11 A9 已知偏差，待用户决策是否补内联 chips）。
- Tabbit 头部行右端权限选择（完全访问）对应 PIB 的模式药丸，仍在工具条（B-016 语义，不在本格范围）。
