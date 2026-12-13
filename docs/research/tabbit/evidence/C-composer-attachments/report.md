# C-composer-attachments — 附件 · 已粘贴图片形态取证（2026-12-13 晚间轮）

结论先行：**双侧能力一致（都能粘贴图片并回显），但形态相反**——Tabbit 2.0.47 把粘贴图片渲染为编辑器文本流内的行内 chip（与引用 chip 同机制），PIB 渲染为文本上方的独立附件卡行（每图一整行）。B-003 原记录（「PIB 行内 chip vs Tabbit 独立附件卡」）的前提已过时反转，形态差异清单更新后待用户决策（纪律⑥：不单方面对齐）。

## 驱动方式

- 双侧均以合成 `ClipboardEvent('paste')` + `DataTransfer` + `File`（1×1 PNG data URL，文件名 `probe.png`）向 `[contenteditable]` composer 派发；两侧 `defaultPrevented === true` 证实应用侧接管了粘贴（非浏览器默认插入）。
- Tabbit 侧探针 `tabbit-paste.cjs` / `tabbit-scan.cjs` / `tabbit-chip2.cjs`（CDP 9333，newtab target，`/json/list` 验证 target 归属）；PIB 侧 `pib-paste.cjs` / `pib-card.cjs`（CDP 49187 dev 实例）。探针脚本为过程材料未入库。
- Tabbit 取证后已清理测试 chip（恢复编辑器空态）。

## Tabbit 2.0.47 侧（截图 b003-tabbit-paste-chip.png，未随库分发）

粘贴后图片不在 composer 上方任何容器，而是作为**行内 chip 出现在编辑器文本流**（与 2026-12-13 B-023 取证的引用 chip 同为 `span[data-chip-type="mention"]` 机制）：

- chip 本体：透明底（无卡片背景）、暖橙文字 `rgb(255,215,183)` 14px/500、line-height 24px（chip 高 24px）、rounded-full、padding 0 6px、margin 0 3px；
- 缩略图：18×18、radius 2px、底 `var(--intensity-10)`（white 10% 叠加）；
- 文件名：`max-width: 12rem` truncate，扩展名独立 span；
- 删除钮：hover / focus-within 门控显示（absolute 右缘 0.5，内容以 `clip-path: inset(0 22px 0 0)` 收纳），非常驻；
- chip 随文本换行、随光标移动，是编辑器节点而非浮层。

## PIB 侧（渲染源码 + dev 实例 CDP 证实，agent-panel.css 498-504）

粘贴图片是**编辑器上方的独立附件卡列**（`Composer.tsx` 文件头注释亦言明该形态决策）：

- 容器 `.composer-attachments`：纵向 flex 列，gap 6px，padding 0 2px 4px——每图独占一整行，位于文本区上方；
- 行 `.composer-attachment`：全宽、padding 5px 8px 5px 5px、radius 10px；缩略图 26×26 radius 6px；label 不限宽（flex:1）；删除钮 static 右置常驻可见；
- 与 Tabbit 的差异维度：位置（文本流内 vs 文本上方）、占位（行内 24px 高 chip vs 每图一整行卡片）、可见性（删除钮 hover 门控 vs 常驻）、底色（透明 vs `--agent-inset` 卡片）。

## 与 B-003 原记录的关系

B-003（2026-12-11）记录的方向恰好相反：「PIB 行内 chip vs Tabbit 独立附件卡」。本轮双侧实测证明 Tabbit 2.0.47 当前形态是行内 chip，PIB 是独立附件卡——前提反转，差异本身仍成立，待用户决策是否对齐（对齐方向若为 Tabbit 形态，PIB 的粘贴图片需要从 Composer 附件列迁入编辑器行内节点，涉及 composer 数据模型，工作量中等）。

## 取证局限

- PIB 侧截图未归档：dev 实例（49187）当时被并行任务的会话占用，避免向其会话注入粘贴事件，PIB 形态以渲染源码数值 + CDP 结构证实（选择器、层级、computed 样式与 CSS 规则一一对应）。
- 合成 paste 事件验证了应用接管路径，未覆盖系统级剪贴板粘贴（含文件管理器拖拽）路径；两侧同用 `[contenteditable]` paste 入口，风险一致。
