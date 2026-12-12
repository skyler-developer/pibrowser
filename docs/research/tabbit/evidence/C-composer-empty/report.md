# 状态格 C-composer-empty 候选差异报告
- 两侧：tabbit（https://web.tabbit.com/newtab，2026-12-12T07:27:57.305Z） vs oab（http://localhost:5173/，2026-12-12T07:28:02.115Z）
- 根元素：`[class*="HomeComposerAppearance_root"]` / `.agent-composer`；几何容差 8px
- 骨架规模：tabbit 61 节点 / oab 30 节点

## 候选差异（自动）
### 同语义节点几何或样式不同

| 语义（文本/aria） | 几何 a→b (x,y,w,h) | 差异 | 样式差异 |
|---|---|---|---|
| 添加引用内容 | (312,361,32,32) → (299,574,32,32) | Δx,y,w,h = -13, +213, 0, 0<br>color: rgba(255, 255, 255, 0.75) ≠ rgb(151, 151, 155); borderRadius: 50% ≠ 999px; fontSize: 14px ≠ 15px; fontWeight: 500 ≠ 400 |
| 对话 | (354,361,32,32) → (335,574,32,32) | Δx,y,w,h = -19, +213, 0, 0<br>color: rgba(255, 255, 255, 0.75) ≠ rgb(151, 151, 155); fontSize: 12px ≠ 15px; fontWeight: 500 ≠ 400 |

### 仅一侧出现的可见文本

- 仅 tabbit：问答搜索，快速浏览或跳转网页
- 仅 tabbit：​
- 仅 tabbit：输入模式
- 仅 tabbit：云端任务
- 仅 tabbit：本地任务
- 仅 tabbit：妙招
- 仅 tabbit：切换模型·gemini-4-hydrogen
- 仅 tabbit：gemini-4-hydrogen
- 仅 tabbit：高
- 仅 oab：输入任务
- 仅 oab：描述要处理的网页或本机任务
- 仅 oab：@
- 仅 oab：权限模式
- 仅 oab：本机
- 仅 oab：不关联项目
- 仅 oab：deepseekv4.1flash
- 仅 oab：发送

## 结构概览（人工比对区）

### token 实测值
- `--intensity-5`: tabbit rgba(255, 255, 255, 0.05) ／ oab rgb(24, 24, 27)
- `--intensity-8`: tabbit rgba(255, 255, 255, 0.08) ／ oab rgb(24, 24, 27)
- `--intensity-10`: tabbit rgba(255, 255, 255, 0.1) ／ oab rgb(24, 24, 27)
- `--intensity-40`: tabbit rgba(255, 255, 255, 0.4) ／ oab rgb(24, 24, 27)
- `--intensity-60`: tabbit rgba(255, 255, 255, 0.6) ／ oab rgb(24, 24, 27)

### tabbit 骨架

```
div .LightNewTabChatInput_environmentComposer__QXQBq  [300,285,824,120]
div .flex  [300,285,824,120]
span   [300,285,824,120]
div .LightNewTabChatInput_modeSwitchGlow__R8f1l  [300,285,824,120]
  span .LightNewTabChatInput_modeSwitchDotRipple__l_O0p  [262,-105,900,900]
div .svg-nine-slice-frame  [300,285,824,120]
div   [300,285,824,120]
div .flex  [300,285,824,64]
div .mt-2.75  [312,297,32,24]
svg .[object  [320,301,16,16]
div .group/editor  [345,297,775,52]
div .absolute  [345,297,763,24]
div .relative  [345,297,763,24]
div .absolute “问答搜索，快速浏览或跳转网页” [345,297,763,24]
  div .contents  [0,0,0,0]
div .relative  [345,297,767,50]
div .outline-none “​” [345,297,767,50]
  div .relative  [300,349,824,56]
div .flex  [312,361,184,32]
button .inline-flex (添加引用内容) [312,361,32,32]
svg .[object  [320,369,16,16]
div .inline-flex  [352,361,144,32]
div .tabbit-home-mode-segments (输入模式) [352,361,104,32]
span .inline-flex  [354,361,32,32]
button .HomeComposerAppearance_modeIconTab__elNbo (对话) [354,361,32,32]
svg .[object  [362,369,16,16]
span .inline-flex  [388,361,32,32]
button .HomeComposerAppearance_modeIconTab__elNbo (云端任务) [388,361,32,32]
svg .[object  [396,369,16,16]
span .inline-flex  [422,361,32,32]
button .HomeComposerAppearance_modeIconTab__elNbo (本地任务) [422,361,32,32]
svg .[object  [430,369,16,16]
span .ComposerSkillRecommendation_entry__Y_kk7  [464,361,32,32]
span .ComposerSkillRecommendation_trigger__8QxTO  [464,361,32,32]
button  (妙招) [464,361,32,32]
svg .[object  [472,369,16,16]
div .flex  [504,361,608,32]
div .min-w-8  [912,361,160,32]
button .inline-flex (切换模型 · Gemini-4-Hydrogen) [912,361,160,32]
div .h-8  [912,361,160,32]
  svg .[object  [0,0,0,0]
span .flex-1 “Gemini-4-Hydrogen” [920,365,111,24]
span .flex  [1035,365,13,24]
span .shrink-0 “高” [1035,365,13,24]
svg .[object  [1052,370,14,14]
button .inline-flex  [1080,361,32,32]
svg .[object  [1087,368,18,18]
  div .data-[home-suggestion-overlay]:shrink-0  [300,405,824,0]
  div   [300,411,828,0]
  div   [300,411,828,0]
  div   [300,405,824,0]
  div   [300,405,824,0]
  div   [300,405,824,0]
    div .RecommendationTransition_root__5q3F1  [0,0,0,0]
```

### oab 骨架

```
div .new-tab-mark  [280,319,840,112]
img   [644,289,112,112]
  div .agent-input  [280,461,840,164]
div .composer  [299,478,802,84]
div .composer-editor (输入任务) [299,478,802,84]
p   [301,480,798,24]
br   [301,483,0,18]
span .composer-placeholder “描述要处理的网页或本机任务” [301,480,798,24]
  div .agent-bar  [299,570,802,40]
  div .bar-left  [299,572,611,36]
  button .bar-pill (添加引用内容) [299,574,32,32]
span .bar-at “@” [308,580,14,20]
div .mode-pills (权限模式) [335,574,68,32]
button .bar-pill (对话) [335,574,32,32]
svg .[object  [342,581,18,18]
button .bar-pill (本机) [371,574,32,32]
svg .[object  [378,581,18,18]
div .settings-select  [407,572,86,36]
button .settings-select-trigger  [407,572,86,36]
span .settings-select-value “不关联项目” [411,582,61,16]
span .settings-select-caret  [475,583,14,14]
svg .[object  [477,585,10,10]
div .bar-right  [918,572,143,36]
div .settings-select  [918,572,143,36]
button .settings-select-trigger  [918,572,143,36]
span .settings-select-value “DeepSeek V4.1 Flash” [922,582,118,16]
span .settings-select-caret  [1043,583,14,14]
svg .[object  [1045,585,10,10]
button .send (发送) [1069,574,32,32]
svg .[object  [1076,581,18,18]
```
