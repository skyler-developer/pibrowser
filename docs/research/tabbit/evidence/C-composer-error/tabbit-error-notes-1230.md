# Tabbit 错误态实测（2026-12-30，Tabbit 2.2.29.0，临时会话 local 环境）

- 制造方式：临时 page target 打开 `https://web.tabbit.com/newtab` → 输入短提示发送（建临时会话 `<redacted>`）→ 用 CDP `Fetch.enable` 拦截 `POST /api/v3/chat/rooms/{id}/runs` 返回 500 JSON `{"code":500,"message":"mock server failure"}` → 会话流渲染错误块。
- 错误块结构：`div.workspace-theme.flex.min-w-0.max-w-full.flex-col` 内：
  1. `div.MessageStatus_message__MwmtG.mb-2` 文本 = 服务端 `message` 字段（"mock server failure"）；14px/20px 400，color rgba(255,255,255,.6)，margin 0 0 8px，`overflow-wrap:anywhere`，无底色/边框/图标。
  2. `button` 文案「重试」：52.6×32，r999px，padding 4px 12px，bg rgba(255,255,255,.1)，color rgba(255,255,255,.9)，14px/24px 500，gap 6，cursor pointer；hover 500ms 后 bg/color 不变（rgba(255,255,255,.1)），无 transition 背景变化。
  - 无 `role="alert"` / `aria-live`；页面无红字。错误块与助手内容左缘对齐（x=345.5），位于用户消息行之后。
- 行为：
  - 点击「重试」→ 重新 `POST /runs` 并追加一条同 prompt 的新回合（原错误块保留）；拦截持续时再出同样错误块；放行后新回合成功出现正文 + 「由 … AI 生成」页脚。
  - 不同响应体：`{"message":"mock server failure"}` → 显示 `mock server failure`；`{"code":500}`（无 message）→ 显示 `room request failed: HTTP 500`；502 纯文本 `Bad Gateway` → 显示 `room request failed: HTTP 502`。
- 参考：i18n 表（chunk 33781/4200）含 `networkError: 网络连接失败，请检查网络设置后重试`、`genericError: 发生错误，请重试`、`genericErrorWithCode: 发生错误：{code}，请重试。`、`httpError: 接口异常：{status}，请重试`、`genericRateLimitError: 当前模型【{modelName}】暂时不可用，请尝试切换模型后重试`、`retry: 重新回答`（动作条）等；错误块按钮文案为「重试」不在该表内（组件内文案）。
- 离线直接点发送：不产生消息流错误块，编辑器上方出现「消息未发送 / 恢复原文」提示（attachmentRecoveryUnsent 形态），单独记录。
