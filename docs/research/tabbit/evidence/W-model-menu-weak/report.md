# W-model-menu-weak — 模型菜单推理强度档位（2026-12-13 首次双侧对比）

驱动：自动（两侧 CDP 打开 composer 模型菜单）

## Tabbit 侧（CDP 9333）

- 菜单：`tabbit-panel-surface`，304×268，头部「可用模型」+ 分组标签「页问」
- 每个模型行（`group/model-row`）右侧带内联档位徽标「高」，纯文本 12px / rgba(255,255,255,0.4)
- 行序：DeepSeek-V4.1-Flash-1017（高）/ GLM-5.3-Flash（高）/ Kimi-K3.1-Pro（高）/ Kimi-K3（高）/ DeepSeek-V4-Pro（高）/ GLM-5.3（高）
- 证据 tabbit-rows.json（含行几何与徽标文本）；候选扫描原始抓取含本地会话噪音，未保留；截图 screenshots/2026-12-13/tabbit-model-menu.png

## OAB 侧（CDP 60960）

- 菜单 330×126，行高 50，无输入框（B-007 修复保持），页脚「管理供应商与 Key…」
- 每行 = 模型名 + 供应商名（DeepSeek），**无推理强度档位徽标**（items[].badge 全部 null）
- 证据 oab.json；截图 oab-model-menu.png

## 结论

能力差：Tabbit 模型行有「高/低」推理强度档位（当前全为「高」），OAB 的 BYOK 模型无推理强度概念（供应商 API 未暴露）。按「不展示没有真实能力的入口」不采纳徽标（本轮自动化的定性判断，如需升级为正式决策走用户确认），登记为已知能力差，不建 backlog 修复项；本格结论记「能力差 → 不采纳（2026-12-13）」。
