# 模型供应商目录与自定义模型

- 状态：已完成
- 创建：2026-12-04
- 完成：2026-12-04
- 对应里程碑：M1 MVP 的「模型与隐私 / 多模型切换」（PRD §5.2、§5.5）

## 1. 目标（Goal）

把当前「DeepSeek 或一个 OpenAI 兼容端点 + 全局单 Key + 手填模型 ID」升级为完整的 BYOK 模型配置：

1. 供应商列表与聊天模型列表直接来自 OAB 当前锁定版本的 pi，不再为每个内置供应商手填 Base URL 或模型 ID。
2. 用户按供应商保存独立 API Key，切换供应商后选择该供应商的模型；已保存的 Key 和上次模型选择互不覆盖。
3. 支持添加多个自定义供应商，覆盖 `openai-completions` 与 `anthropic-messages` 两种响应格式；支持自动获取模型列表，失败时仍可手动维护模型。
4. 设置页负责完整配置，Agent 输入区提供轻量模型切换；运行中的任务不被切换打断，任务记录能说明实际使用了哪个模型。

最终用户路径：选择供应商 → 填入 Key → 搜索并选择模型 → 保存 → 在侧边面板或新标签页发起任务。

## 2. 范围（Scope）

### 做

- pi 内置目录中「支持 API Key、具有聊天模型、且不需要 OAuth / 订阅 / 云端环境凭据 / 额外账号参数」的供应商。
- 每个供应商独立 Key 的保存、替换、清除和状态展示；旧配置与旧 Key 自动迁移。
- 内置模型搜索、能力标签与上下文长度展示；记住各供应商最近一次选择的模型。
- 多个自定义供应商：显示名称、Base URL、API 格式、可选 Key、模型列表。
- 自定义 OpenAI / Anthropic 标准模型列表接口的主动拉取；不支持或失败时手动添加、编辑、删除模型 ID。
- 自定义模型的必要元数据：显示名称、上下文窗口、最大输出 tokens、输入模态；提供合理默认值，高级项折叠。
- 设置页完整模型选择、Agent 输入区快捷切换、任务实际模型记录。
- 无网络的协议与配置测试，以及有用户 Key 时的代表性真实供应商验收。

### 不做

- 不接入 OAuth、订阅额度、托管模型、免费额度或项目服务器中转；不实现 pi 的 `/login`。
- 不承诺首版支持 pi 的 Bedrock、Vertex、Azure、需要额外账号 ID 的供应商，以及只有 OAuth 的供应商。
- 不开放 pi 的自定义 provider extension、任意响应协议、任意请求头或全部 `compat` 字段。
- 不做 classifier、image generation 模型选择；本功能只选择 Agent 对话与工具调用所需的 chat models。
- 不自动从 pi.dev 更新目录，不在后台访问供应商；目录随 OAB 锁定的 pi 版本更新。
- 不用付费的最小生成请求做「连接测试」，不把「Key 已保存」表述为「Key 已验证」。
- 不做自动模型路由、按价格排序、失败自动切换模型、温度等采样参数配置。
- 不新增顶层 package，不改变浏览器工具、权限模式或终端动作门。

## 3. 背景（Context）

### 当前实现

- 设置页只有 `DeepSeek / OpenAI 兼容（自定义）` 两项，模型 ID 为文本框：[SettingsPage.tsx](../../../apps/desktop/src/renderer/src/SettingsPage.tsx)。
- 主进程只有一份全局 `apiKey`，`secrets.json` 也只有单槽位：[settings.ts](../../../apps/desktop/src/main/settings.ts)。
- `AgentSettings` 每次只传当前 provider/model/key；自定义模型被写成单模型 `models.json`，上下文窗口与最大输出固定为 128000 / 16384：[index.ts](../../../packages/agent-core/src/index.ts)、[protocol.ts](../../../packages/agent-core/src/protocol.ts)。
- 设置变更会释放空闲会话，但运行中的旧会话可能在下一条消息继续复用旧模型；本计划需要补齐配置版本语义。
- 当前未知模型已在会话工厂中严格报错，不能退回 pi 的默认模型替换行为。

### pi 已核实能力

- `ModelRuntime.getProviders()` / `getModels(providerId)` 可读取不依赖凭据的本地目录；`getAvailable()` 会按认证状态过滤，不适合用来展示待配置的完整目录。
- 内置模型带有名称、API、Base URL、输入模态、reasoning、上下文窗口、最大输出、价格等元数据。
- 自定义供应商可通过公开的 `ModelRuntime.registerProvider()` 注入；`api` 支持 `openai-completions` 与 `anthropic-messages`，无需把 Key 写进 `models.json`。
- pi 没有通用 `GET /models` 拉取器；动态发现由具体 provider 自己实现。因此 OAB 的自定义端点发现是一个薄适配层，不应假设所有兼容端点都实现该接口。
- pi 同时存在 API Key、OAuth、云环境凭据和额外配置等认证方式，不能把全部内置供应商无差别渲染成「只需 Key」。
- 参考：pi 仓库的 `packages/coding-agent/docs/models.md`、`docs/models-configuration.md` 与 `src/core/model-runtime.ts`。

### Tabbit 交互参考

- 设置页管理全局默认，输入区提供当前模型标识和快速切换；消息或任务结果能追溯实际模型。
- 借鉴其轻量切换，不引入托管配额、消耗倍率排序或云端任务入口。
- 参考：[Agent 面板与交互](../../research/tabbit/06-Agent面板与交互.md)、[对本项目的启示](../../research/tabbit/08-对本项目的启示.md)。

## 4. 约束（Constraints）

- 纯 BYOK、纯本地；模型目录读取默认离线，模型列表拉取和模型请求只直连用户选择的供应商。
- Key 只在主进程解密并随当前选中配置传给 utility process；渲染进程只能拿到 `hasApiKey` 等状态，不能读回已保存 Key。
- `apps/desktop` 不新增 pi 运行时依赖；目录与自定义模型发现仍由 `agent-core` 提供，沿用现有单条 `MessagePort`，主进程只做转发。
- 不把供应商的 stream 函数、认证对象、请求头或原始 Provider 实例传给主进程 / 渲染进程；目录必须映射成有界、可结构化克隆的 DTO。
- 自定义模型注册使用 pi 公开 API，不读取或修改 pi 的生成目录，不访问用户的 `~/.pi`。
- 新 UI 遵循 [UI 与交互规范](../../reference/ui-interaction-guidelines.md)，设置覆盖原生页面时不得出现点击穿透；快捷菜单支持键盘、Esc 与焦点归还。
- 模型选择只影响之后发送的 prompt；并行会话与正在运行的 prompt 保持各自配置，不能因设置保存而中断。
- 真实供应商验收不消耗用户 Key，除非用户在该阶段明确提供并同意；协议测试默认用本地假服务。

## 5. 计划（Plan）

### 5.1 UI 与交互设计

#### 设置页「AI 与 Agent → 模型与 API」

1. **供应商**：可搜索下拉，依次展示「已配置」「常用」「全部支持 API Key」「自定义」。常用项只作为排序，不维护另一份模型数据。
2. **模型**：选择供应商后展示对应本地模型列表；支持按名称 / ID 搜索，行内显示模型名、ID、`推理` / `图像输入` 标签和上下文长度。无结果显示「无匹配模型」，不清空已保存选择。
3. **API Key**：随当前供应商切换，显示该供应商的「已设置 / 未设置 / 钥匙串不可用」。输入新 Key 只替换当前供应商；提供清除入口，留空表示不修改。自定义本地端点允许无 Key。
4. **默认模型**：供应商和模型共同构成新对话默认模型；只有 provider 与 model 都有效时才允许保存。切换供应商不自动发起网络请求，也不自动验证 Key。
5. **自定义供应商**：下拉底部「添加自定义供应商…」打开模态；已添加项可编辑或删除。删除时明确会同时删除其 Key；若它是当前默认，先要求用户选择替代模型。历史任务记录不删除。

#### 自定义供应商模态

- 基础字段：显示名称、API 格式（`OpenAI Chat Completions` / `Anthropic Messages`）、Base URL、API Key（可选）。
- 模型区：「获取模型列表」是显式动作，显示 `获取中 / 已获取 N 个 / 不支持自动获取 / 获取失败`；失败保留当前列表与输入，并允许「手动添加模型」。
- 手动模型至少填模型 ID；高级折叠项包含显示名称、上下文窗口、最大输出 tokens、文本 / 图像输入。
- Anthropic 默认使用 `x-api-key`；高级项提供「使用 Authorization: Bearer」以兼容相应网关。首版不开放其他自定义请求头和 compat 开关。
- 保存只表示配置已落盘；拉取成功才显示「模型列表获取成功」，不能混淆为生成请求已验证。

#### Agent 输入区快捷切换

- 在现有模式入口旁增加当前模型按钮，文案使用模型短名；未配置时显示「选择模型」。
- 向上弹出可搜索菜单，只列「已有 Key 的内置供应商 + 可用的无 Key 自定义端点」中的模型，避免把完整 pi 目录塞进高频菜单；底部固定「管理供应商与 Key…」进入设置。
- 菜单支持方向键、Enter、Esc、焦点归还与输入法组词；不新增快捷键。
- 运行中仍可为下一条消息切换模型，按钮下方说明「用于之后发送的消息」；不显示「已切换当前运行任务」。
- 任务结局与历史详情记录并展示实际 `供应商 / 模型`；不引入云端徽标或价格倍率。

### 5.2 配置与目录设计

#### 设置数据

`settings.json` 拆分为以下概念，具体 TypeScript 名称在实现时按现有风格落地：

- `selectedModel: { providerId, modelId }`：新对话默认。
- `modelByProvider: Record<providerId, modelId>`：切换回来时恢复上次选择。
- `customProviders: CustomProviderConfig[]`：只保存用户自定义配置，不复制 pi 内置目录。
- 其余外观、权限和交付设置保持原样。

`secrets.json` 改为按 `providerId` 保存加密 Key 的映射。加载旧版本时，把现有唯一 Key 归到旧 `provider.id`；旧 `custom` 配置迁移成一个自定义供应商及其唯一模型。迁移必须先读旧文件、成功写新结构后再更新版本标记，不能把 Key 写进 `settings.json`。开发态 `DEEPSEEK_API_KEY` 只作为 DeepSeek 的既有回退。

#### 内置目录 DTO

在 `agent-core` 新增模型目录模块：

- 用独立的 `ModelRuntime.create({ modelsPath: null, refreshOnCreate: false, allowModelNetwork: false })` 创建离线目录。
- 通过 `getProviders()` + `getModels()` 取 chat models，映射为 `{ id, name, api, input, reasoning, contextWindow, maxTokens }`；不传价格、认证细节或函数。
- 供应商准入至少要求：声明 API Key auth、有聊天模型、不属于明确的 OAuth / 云凭据 / 额外账号参数排除项。阶段 A 必须输出实际排除清单及理由，不能只凭供应商名称猜测。
- 目录按 provider id 缓存；只在应用 / pi 版本更新后失效。目录为空或序列化失败要显式报错，不能回退到一份硬编码旧目录。

#### shell ↔ agent 协议

在现有 `MessagePort` 增加带 `requestId` 的请求 / 响应：

- `modelCatalog.list`：主进程请求离线内置目录，可缓存后供多个设置视图使用。
- `modelCatalog.discover`：只对当前编辑的自定义配置主动调用；参数含 API 格式、Base URL、可选 Key 和 Anthropic 鉴权方式。
- 响应区分 `ok / unsupported / invalid / network / unauthorized`，错误文本不含 Key、Authorization 头或 URL userinfo。

主进程仍只把「当前选中的一个 provider + model + 对应 Key」解析为 `AgentSettings` 发给 worker；不把完整 Key 映射广播给所有会话。

#### 自定义模型发现与注册

- OpenAI 兼容：按标准 `/models` 路径请求，使用 Bearer Key（如有）。
- Anthropic 兼容：按标准 models 路径请求，使用 `x-api-key` 与所需版本头；用户选择时改用 Bearer。
- 两种响应都只接受预期 JSON 数组结构，按模型 ID 去重；限制响应大小、条目数与请求超时，支持取消和最后一次请求生效。
- 404 / 405 / 不支持列表接口时返回 `unsupported`，UI 引导手动添加；401 / 403 提示检查 Key，其他网络错误保留重试入口。
- 允许 `http(s)`，包括 localhost；拒绝非 HTTP 协议和 URL userinfo。错误日志对 query 等潜在敏感信息脱敏。
- 自定义模型缺省 `contextWindow=128000`、`maxTokens=16384`、`input=["text"]`、cost 为 0；UI 不展示自定义价格或成本估算。
- 会话工厂用 `ModelRuntime.registerProvider()` 注册当前自定义供应商，再用严格 provider/model ID 查找；移除共享 `models.json` 写入，避免并行会话互相覆盖。

### 5.3 会话与任务语义

- 每条 prompt 发送时解析一次模型配置快照；运行中保存设置或切换默认模型不改变它。
- 每个内存会话记录配置版本。空闲会话配置过期时释放；运行会话先继续，结束后若已过期再释放，下一条消息从原会话文件恢复历史并使用新模型。
- 同一对话允许跨模型继续，但必须通过新会话 / `model_change` 留下实际模型记录；不能静默替换未知模型。
- 历史继续对话若原自定义供应商或 Key 已删除，展示可行动错误并让用户重新选择可用模型；不自动切到 DeepSeek。
- 任务开始记录 `providerId / providerName / modelId / modelName`，usage 仍按真实返回展示；自定义 cost 为 0 时不展示误导性的成本。

### 5.4 阶段拆解

| 阶段 | 内容 | 产物 |
|---|---|---|
| A 技术验证与目录契约 | 核对锁定 pi 版本公开 API；产出供应商准入与排除清单；实现离线目录 DTO、MessagePort 查询与缓存 | 可搜索的本地供应商 / 模型数据，无 Key、无网络 |
| B 多供应商存储与会话工厂 | settings/secrets 结构及迁移；按供应商 Key；自定义配置校验；`registerProvider` 替代共享 models.json；严格模型解析 | 旧配置无损迁移，多个供应商配置与 Key 可共存 |
| C 内置供应商设置 UI | 供应商 / 模型搜索下拉、能力标签、每供应商 Key 状态与保存 / 清除、空态和错误态 | 不改 `.env` 即可配置任意准入的内置供应商 |
| D 自定义供应商 | 添加 / 编辑 / 删除模态；OpenAI / Anthropic 模型发现；手动模型与高级元数据；本地假服务验证 | 两类兼容端点均可配置，发现失败仍有完整兜底 |
| E 快捷切换与收口 | 输入区模型菜单；会话配置版本；任务实际模型；真实 Electron 验收；文档与 ADR 回写 | 默认配置、并行会话、历史与任务记录行为一致 |

依赖顺序：A → B → C → D → E。C 与 D 的展示组件可并行准备，但存储与协议必须先稳定。

## 6. 验证（Verification）

| 阶段 | 验证方式 | 通过标准 |
|---|---|---|
| A | agent-core 单元测试 + 目录快照统计 | 目录来自锁定 pi；无网络、无 `~/.pi` 读写；每个列出的供应商有 chat models；排除项均有原因；DTO 不含 Key / headers / 函数 |
| B | SettingsStore 与 session factory 测试 | 旧 DeepSeek / custom 配置及 Key 正确迁移；两个供应商切换 Key 不串用；secrets 无明文；未知模型严格失败；不再写共享 models.json |
| C | 真实 Electron 设置页 + 键盘测试 | 搜索、选择、保存、替换、清除、重载均正确；慢加载 / 空列表 / 无匹配 / 保存失败可恢复；已保存 Key 不回显 |
| D | 本地 OpenAI / Anthropic 假 HTTP 服务 | 分别验证 models 路径、鉴权头、响应解析、超时、401、404、畸形 JSON、超限响应；手动模型可完成一次流式回复和一次工具调用 |
| E | 并行会话专项 + UI / 回归检查 | A 会话运行中切到 B 模型，A 当前任务仍用旧模型，下一条用新模型；B 会话互不影响；任务与历史记录实际模型 |
| 全部 | `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm verify:agent`、桌面 `verify:ui` | 全部通过；若某真实模型验证缺 Key，明确标为未验证而不是跳过记成功 |
| UI | 浅色 / 深色、设置页与 280 / 360 / 560px 面板、减少动态效果 | 无溢出、遮挡、点击穿透；键盘可完成；焦点可见且关闭菜单后归还；状态不依赖颜色 |
| 真实 API（需用户同意） | 至少 DeepSeek 内置、一个 OpenAI 兼容自定义、一个 Anthropic 兼容自定义 | 各完成一次普通回复与一次浏览器工具调用；失败记录供应商原文但不泄露 Key |

不逐一调用目录中的所有供应商。「来自 pi 目录」表示配置与协议来自 pi，不等于 OAB 已对每家供应商做真实账号兼容性认证。

## 7. 风险（Risks）

| 风险 | 影响 | 对策 |
|---|---|---|
| pi 供应商认证方式差异无法用一个 Key 表单覆盖 | 用户保存后仍无法调用 | 阶段 A 做准入审计并显式排除；不展示误导性的「全部支持」 |
| pi 升级带来目录或 `ModelRuntime` 行为变化 | 模型消失、配置不兼容 | 锁定版本；目录契约测试；升级时重新做准入审计与迁移检查 |
| 兼容端点并不实现标准 models API | 无法自动列出模型 | `unsupported` 与手动模型是同级正式路径，不阻塞保存 |
| 自定义上下文窗口 / 输出上限填错 | 截断、请求拒绝或上下文压缩异常 | 正整数与上限校验；高级项标注需按供应商文档填写；保留默认值 |
| 多会话与设置更新产生旧模型复用 | UI 显示模型与实际请求不一致 | 配置版本 + prompt 快照 + 任务模型记录；运行中与下一条消息分别验收 |
| Key 在目录、发现、日志或任务记录中泄露 | 凭据泄露 | DTO 白名单、错误脱敏、secrets 独立加密、专项扫描 settings/tasks/logs |
| 自动发现访问不可信地址或超大响应 | 卡死、内存占用或敏感地址访问 | 用户显式触发；http(s) 限制、超时、响应 / 条数上限、取消与最后一次请求生效 |
| 面板出现完整大目录导致性能与可用性下降 | 菜单卡顿、选择困难 | 设置页展示完整目录；快捷菜单只展示已配置模型并使用搜索 |

## 8. 进展（Progress）

- 已完成：现状核对；pi `ModelRuntime`、内置目录、两种自定义 API 与认证边界调研；Tabbit 设置 / 快速切换参考；UI、数据、协议、迁移、会话语义和验证方案设计。
- 当前状态：仅完成 ExecPlan，未修改功能代码，未运行应用或真实模型请求。
- 下一步：确认本计划后执行阶段 A，先给出基于锁定 pi 版本的供应商准入 / 排除清单，再开始存储与 UI 改造。

## 9. 决策记录（Decision Log）

以下为本计划拟定的设计决策，随计划确认生效；重大架构结论在收口时写正式 ADR。

| 日期 | 决策 | 依据 | 备选方案 |
|---|---|---|---|
| 2026-12-04 | 内置目录来自锁定 pi 的离线数据，不启用 pi.dev 远程覆盖 | 离线、可复现，UI 与实际 SDK 行为一致 | 启动时拉取 pi.dev；自维护模型清单 |
| 2026-12-04 | 只开放单 API Key 即可使用的 pi 供应商 | 符合纯 BYOK，不把 OAuth / 云凭据硬塞进同一表单 | 全供应商无差别展示；首版实现 OAuth |
| 2026-12-04 | 目录与模型发现留在 agent-core，经现有 MessagePort 查询 | 保持壳与 Agent 解耦，desktop 不新增 pi 依赖 | main 直接依赖 pi；渲染进程访问供应商 |
| 2026-12-04 | 自定义供应商支持 OpenAI Completions 与 Anthropic Messages，发现失败允许手动模型 | 覆盖用户指定两种格式，同时承认兼容端点差异 | 只允许自动发现；支持全部 pi API / compat |
| 2026-12-04 | Key 按 providerId 独立加密保存，旧单 Key 自动迁移 | 多供应商共存且不互相覆盖 | 继续全局单 Key；把 Key 放 settings.json |
| 2026-12-04 | 模型切换用于之后的 prompt，运行中任务不变，下一条消息可跨模型继续 | 不打断任务，同时保持对话连续性和实际模型可追溯 | 切换即中断；每条对话永久锁死模型 |
| 2026-12-04 | 快捷菜单只列已配置模型，完整目录留在设置页 | 对齐 Tabbit 的轻量切换并控制菜单规模 | 面板展示全部供应商和模型 |

## 9.5 实施进展（2026-12-04 后端会话）

阶段 A/B 的后端与主进程部分已落地（渲染 UI 未动，由下一阶段处理）：

- `packages/agent-core/src/model-catalog.ts`：离线目录（modelsPath:null、refreshOnCreate:false、allowModelNetwork:false、空内存凭据）；排除清单：amazon-bedrock、azure、cloudflare-ai-gateway、cloudflare-workers-ai、google-vertex、openai-codex、radius、typesafe（含注释理由）；DTO 字段白名单，无 Key/头/价格。
- `packages/agent-core/src/model-discovery.ts`：OpenAI `/models` 与 Anthropic `/v1/models` 薄客户端；Bearer / x-api-key / Anthropic Bearer 选项；401/403、404/405、超时、取消、响应大小与条数上限、URL userinfo 校验、消息脱敏。
- 协议与 MessagePort：`modelCatalog.list` / `modelCatalog.discover` 带 requestId；主进程缓存目录；发现仅显式调用，新请求中止旧请求（旧请求仍收到取消结果，不悬空）。
- 设置存储：`selectedModel` / `modelByProvider` / `customProviders`；secrets 按 providerId 独立加密 Key，支持清除；旧 provider/apiKey 与旧 custom 自动迁移；DeepSeek env 回退保留；`AppSettingsView` 提供 `hasApiKeys` 等状态不回传 Key。
- `SettingsApi`：`setApiKey(providerId, key)`（兼容旧单参调用）、`clearApiKey`、`modelCatalog`、`discoverModels`；所有 IPC 输入在主进程校验。
- 会话工厂：`registerProvider` 替代共享 models.json（写入已删除）；内置与自定义统一严格 `getModel`。
- worker 配置版本：运行 prompt 保持快照；设置变化释放空闲会话，运行结束后如配置过期释放；下一条消息从同一 session file 用新模型继续。
- TaskStore/TaskMeta 记录 providerId/providerName/modelId/modelName，取当前 AgentSettings 快照。
- 测试（tools/）：目录（含 pi 升级快照审计）、迁移与 Key 隔离、发现路径鉴权与错误、严格模型解析，共 26 个新用例；全部无网络。

遗留：阶段 C/D 渲染 UI；旧设置页 `provider` 字段是兼容层，渲染重构后应移除；ADR 与文档回写按 §11 收口。

## 9.6 实施进展（阶段 E 前端会话）

阶段 C/D 的设置页 UI 已由前一渲染会话落地（ModelSettings/CustomProviderDialog/SearchableSelect/SettingRow）；本会话完成阶段 E 的前端与收口项：

- 输入区快捷切换：新增 `ModelSwitcher`（复用并适度扩展 `SearchableSelect`：`className` / `forceUp` / `note` 三个可选 prop，设置页行为不变），放在 composer 条原「agent-model」位置；触发器显示当前模型短名（无配置显示「选择模型」），菜单强制向上展开，只列「已有 Key 的内置供应商模型 + 全部自定义供应商模型」，当前选中的无 Key 内置模型保留并标注「未设置 Key」；底部固定「管理供应商与 Key…」并附「用于之后发送的消息」说明。选择后走 `settings.save({selectedModel, modelByProvider})`（新增 `ModelSelectionUpdate` 契约类型），失败保留原选择并经面板 action-error 行显示可重试错误。
- 设置入口：App 传入 `onOpenSettings(trigger)` 打开现有设置 overlay，关闭后焦点归还切换器触发器（沿用 openOverlay 的 returnFocus 机制）。
- 任务实际模型：`AgentEvent` 新增 `kind:"model"`；主进程 `AgentProcess.prompt` 在任务建立后、prompt 下发前发出并写入 task event log；ConversationStore Snapshot 记录该模型，model event 不产生消息 entry；新 prompt 先清空旧模型（页脚回落到当前默认占位），历史 replay 从 turn metadata 恢复并在每轮 mode 行显示模型名；历史列表行的 title/aria 附带 providerName · modelName（`ConversationSummary` 增加这两个字段）。
- 并行会话隔离：模型随会话快照走，切换默认只影响之后 prompt；两个 tab 的会话各自保留实际模型（Electron verify 覆盖）。
- 主进程健壮性：`SETTINGS_SAVE` 改为先持久化再提交（`computeSettingsUpdate`），保存失败时内存与磁盘保持原选择，不中断运行中任务。
- 验证：新增 `tools/conversation-model.test.mjs`（5 用例：无 entry、并行不串、新 prompt 清空、先到事件缓冲重放、历史元数据恢复）；`verify/shell-ui.cjs` 新增 `verifyModelSwitcher`（真实 Electron：打开/向上/搜索/键盘选择/Esc 与焦点归还、chmod 只读模拟保存失败与重试恢复、manage 打开设置并归还焦点、model event 页脚展示、双会话模型隔离），并让 harness 打印 renderer 控台错误。`pnpm typecheck / lint / test / build / verify:ui` 全部通过；未做真实付费 API 调用，未改自定义供应商后端。

## 9.7 实施进展（独立 CR 修复会话）

修复独立 CR 提出的问题，全部无网络、无真实 API：

- worker 并发防护：`open()` 对运行中会话收到第二个 prompt 明确报错（`该会话正在执行上一个任务…`），不再复用并覆盖 `promptId`；原任务事件路由不受影响（prompt 处理的 catch/finally 保证）。`cancelled` 集合改在 prompt 的 finally 中清理。该路径依赖 `BrowserAdapter.connect` 的真实 CDP 连接，无法 node:test 直测；验证方式为真实 Electron 手动路径：同一会话运行中再发一条消息 → 第二条收到 error 事件与任务 failed，第一条继续接收自己的事件并正常 done。
- prompt 端到端测试：新增 `tools/agent-prompt-e2e.test.mjs`（7 用例），本地假 HTTP 服务走真实 `createBrowserAgentSession` + `AgentSession.prompt`，覆盖 openai-completions 与 anthropic-messages 的路径、鉴权头（Bearer / x-api-key / Anthropic Bearer）、流式普通回复与各一次工具调用。
- 无 Key 自定义端点：pi 对无凭据 provider 一律拒绝发请求（"Provider is not configured"），且 `authHeader` 无 Key 会抛 requires key；会话工厂改为无 Key 自定义供应商注入占位凭据（pi 对 Ollama 等本地服务的文档化模式），anthropic bearer 仅在有真实 Key 时设置 `authHeader`。已知差异：bearer + Key 时 pi 客户端会同时带 x-api-key（与 discovery 客户端只发 Authorization 不同）。
- discovery 请求解析抽离：`main/discovery-request.ts` 纯模块（`parseDiscoverRequest` / `resolveDiscoverRequest`，注入 customProviders 与 loadApiKey），保留「显式新 Key 优先、复用仅限全匹配、providerId 不透传 worker」约束；新增 `tools/discovery-request.test.mjs`（8 用例，含改 baseUrl 取不到 Key）。
- 顺手项：`modelCatalog` 请求 30s 超时（超时后设置页可重试，不再永久 loading）；删除 `SETTINGS_SET_KEY` 单参数 shim（shared/preload/主进程同步为双参契约）；`parseCustomProvider` / `parseDiscoverRequest` 非法 URL 给中文可行动错误。
- 验证：`pnpm test`（68 用例含 15 个新增）、`pnpm typecheck`、`pnpm lint`、`pnpm build` 全部通过。

## 10. 意外与发现（Surprises & Discoveries）

- pi 的 `getAvailable()` 与认证状态相关；设置页要展示「尚未配置 Key 的供应商有哪些模型」，必须使用 `getModels()` 并自行做供应商准入，而不是复用 `/model` 的可用列表语义。
- pi 没有通用模型发现；`models.json` 的自定义供应商本质上是静态模型列表，自动获取需要 OAB 自己实现标准 models endpoint 的薄客户端。
- 自定义 Anthropic 与 OpenAI 的默认鉴权头不同，且部分 Anthropic 兼容网关需要 Bearer，不能只换响应解析器。
- 现有共享 `models.json` 写法在并行会话与多自定义供应商下会产生覆盖风险，公开 `registerProvider()` 是更合适的边界。
- 现有「运行会话保留、空闲会话释放」不足以保证设置变更后的下一条消息使用新模型，需要显式配置版本。

## 11. 结果与复盘（Outcomes & Retrospective）

已按 A–E 阶段完成实现与收口：

- pi 1.7.0 离线目录准入 35 个供应商；OAuth、云凭据与额外账号参数供应商有明确排除清单。设置页可搜索完整目录，composer 只列已配置模型。
- Key 按供应商独立加密保存，旧配置与单 Key 自动迁移；多个 OpenAI / Anthropic 自定义端点支持自动发现和手动模型，已存 Key 复用有端点全匹配保护。
- 自定义模型通过公开 `registerProvider` 注入，不再写共享 models.json。模型切换保持运行任务快照；任务与每条回答记录实际模型；同一运行 session 文件的重复提交被 renderer 与 worker 双层拒绝。
- 独立 CR 后修复同会话并发路由、两种协议真实 prompt 验证缺口与已存 Key 发现测试缺口；复审无 P0/P1/P2 遗留，最终 lint 问题也已修复。
- 已回写 ADR 0015、PRD v0.25、架构设计 v0.21、ARCHITECTURE、README 与 UI 对齐矩阵。
- 最终验证：`pnpm test` 69/69、`pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm verify:ui` 全部通过。两种自定义协议均通过本地假服务的普通流式回复和工具调用回环；未调用真实付费 API。

剩余限制：真实供应商未逐一认证；跨窗口续写同一 session 文件尚无全局锁；pi 的 Anthropic Bearer 请求可能同时携带 x-api-key。上述事项记入 ADR 0015，后续分别按兼容性反馈、会话锁与 pi 能力演进处理。
