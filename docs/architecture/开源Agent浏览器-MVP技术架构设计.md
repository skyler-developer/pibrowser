# PI 浏览器 MVP 技术架构设计

- 项目名：**PI 浏览器**（仓库与代码标识 `pibrowser`，ADR 0023；文档文件名保留旧代号供既有链接使用）
- 版本：v0.31（2027-01-02：§2.3、§7 更新 MCP Server 为已落地（ADR 0044），§7.2 工具清单替换为现行六工具）；v0.30（2026-12-22：§2.1 壳 UI 几何约束改写为内部页标签机制，删除 `shell.setPageHidden` 覆盖层表述；v0.29：§7.1 命令面同步 ADR 0028 的 2026-12-20 修订，`nodejs` 必填 `--effect`、删 `finish --discard`；v0.28：安全默认值改为本机默认（ADR 0034）；§2.3 工具层按 ADR 0024 与现行交付物工具更正；§4.3 更正 Chrome 数据导入已实现；§10 会话分区引用改为 PRD §10 第 21 项；v0.27：§7.1 CLI 更新为已落地的 pibrowser-cli 接口（ADR 0028）；§10 同步 ADR 0030 的本机拦截取消；v0.26：§6.3 同步 ADR 0030，本机模式 bash 命令不再有类别门；v0.25：项目名与代码标识统一为 PI 浏览器 / `pibrowser`，ADR 0023；v0.24：文档瘦身，§11 排期下沉、§12.1 验证记录下沉、§12.2 改为指向源码地图）
- 对应 PRD：见 [PRD](../product/开源Agent浏览器-需求文档-v0.1.md) 文首版本（本文不逐次同步修订号）
- 目标：维护系统设计与演进方向。当前源码、运行时契约与验证命令见 [源码地图](../../ARCHITECTURE.md)；产品范围见 [PRD](../product/开源Agent浏览器-需求文档-v0.1.md)，取舍见 [ADR 索引](../adr/README.md)。图示和接口中的未落地方案不视为现行能力。

---

## 1. 架构总览

下图为目标态分层，不是当前部署拓扑；SQLite、妙招运行时等仍是预留方向。

```mermaid
flowchart TB
    subgraph Shell["浏览器壳（Electron）"]
        UI["渲染进程<br/>标签页 / 侧边栏 / 任务面板 / 设置"]
        Main["主进程<br/>窗口管理 / 扩展宿主 / 本地服务 / 安全策略"]
        Ext["扩展兼容层<br/>electron-chrome-extensions"]
    end

    subgraph Agent["Agent 核心"]
        Router["任务路由器<br/>对话 / Agent / 脚本妙招"]
        Planner["规划器<br/>任务拆解 / 范式选择"]
        Exec["双范式执行器"]
        GUI["观察-动作循环<br/>探索式任务"]
        Code["代码生成执行循环<br/>批量 / 可预测任务"]
        State["持续执行环境<br/>变量 / 页面对象 / 任务进度"]
    end

    subgraph Tools["工具层"]
        PW["Playwright 一级接口"]
        CDP["CDP 兜底通道"]
        DOM["DOM-CUA / 视觉 CUA"]
        File["本地文件读写"]
        Doc["文档生成<br/>md / docx / xlsx / HTML"]
        Skill["Skill / 妙招运行时"]
    end

    subgraph Models["模型路由（纯 BYOK）"]
        MR["统一模型接口"]
        GLM["GLM"]
        DS["DeepSeek"]
        LC["LongCat"]
        OAI["OpenAI 兼容"]
        OL["Ollama 本地"]
    end

    subgraph Store["本地存储"]
        SQLite["SQLite<br/>会话 / 任务 / 收藏 / 设置"]
        FS["文件系统<br/>截图 / 日志 / 交付物 / 扩展"]
        Keys["Keychain / 加密存储<br/>API Key"]
    end

    UI --> Main
    Main --> Router
    Router --> Planner
    Planner --> Exec
    Exec --> GUI
    Exec --> Code
    GUI --> State
    Code --> State
    State --> PW
    State --> CDP
    State --> DOM
    State --> File
    State --> Doc
    State --> Skill
    GUI --> MR
    Code --> MR
    Planner --> MR
    MR --> GLM & DS & LC & OAI & OL
    Main --> SQLite & FS & Keys
    State --> SQLite & FS
```

设计原则：
- **壳与 Agent 解耦**：Agent 核心不依赖 Electron API，通过抽象接口访问浏览器与存储，为后期 Chromium fork 留迁移路径。
- **Playwright 驱动，CDP 连接**：对话用只读工具；本地通过任务 REPL 调用 Playwright，由宿主限定可访问的浏览器目标（见 ADR 0018）。
- **复用 pi**：Agent 核心基于 pi 的 SDK、扩展机制与 codemode 沙箱构建，自研限于浏览器适配、交付物与任务编排（见 ADR 0002）。
- **纯本地**：无项目服务端；模型请求直连厂商；交付物写本地磁盘。
- **安全默认值**：未保存默认模式的配置以本地模式启动（ADR 0034，取代原「默认对话模式」）；浏览器能力按任务限定，执行可观测且可打断。用户接管与硬拦截的区别见 §6。

## 2. 模块划分

### 2.1 浏览器壳（Electron）

| 模块 | 职责 | 关键技术 |
|---|---|---|
| 主进程 | 窗口/标签生命周期、扩展宿主、本地 HTTP 服务、权限仲裁、密钥管理 | Electron `BrowserWindow` / `WebContentsView` |
| 渲染进程 | 浏览器 UI：水平标签栏（默认，可在「显示」菜单切回垂直图标栏）、omnibox 顶栏（后退/前进/刷新 · 站点信息 · 地址输入 · 收藏星 · 缩放 · Chat 开关）、可拖宽可隐藏的 AI 侧边栏、书签栏带、页内查找、设置 / 历史 / 下载 / 扩展 / 项目等内部页标签、新标签页面板、设置页左侧分组导航 | React + TypeScript |
| 扩展兼容层 | 加载 unpacked / 商店扩展，实现 `chrome.tabs/windows/cookies/storage` 等 API 子集 | `electron-chrome-extensions` + 自研补丁 |
| 页面容器 | 每个标签页一个独立 `WebContentsView`；主进程开随机端口的远程调试，Agent 在 utility process 内用 `connectOverCDP` 控制（见 ADR 0003） | 远程调试端口 + Playwright `connectOverCDP`；`webContents.debugger` 仅用于取标签页的 target id |

**壳 UI 几何约束（2026-11-29 落地，2026-11-30 随水平标签栏修订）**：页面是原生 `WebContentsView`，React 无法在其上方叠加元素，因此所有布局数字必须双端一致——`src/shared/ipc.ts` 的 `LAYOUT`（omnibox 顶栏高、水平标签栏高、垂直标签栏宽/折叠宽、侧栏宽）与主进程 `contentBounds` 使用同一组值，并叠加运行时状态（`tabLayout` / `railCollapsed` / `panelWidth` / `panelVisible` / `showBookmarksBar`）；渲染层通过 `--panel-w` / `--rail-w` / `--strip-top` / `--header-h` / `--page-top` / `--panel-top` 变量镜像。水平布局下面板从整个头部（标签栏 + omnibox + 书签栏）下方开始，垂直布局下书签栏只占页面区宽度、面板紧贴 omnibox 行。需要替换页面区域的 UI（设置、历史、下载、扩展、项目、定时任务、任务组主页）是内部页标签：该标签的原生视图保持隐藏（`TabManager` 的 `register` / `applyVisibility`），由壳层按当前激活标签绘制页面；新标签页面板以同样方式隐藏 `about:blank` 视图。壳层不再有盖在页面区域上的覆盖层；侧栏拖拽柄必须位于侧栏内侧，拖拽时实时缩放页面视图（隐藏视图会造成黑屏）。

### 2.2 Agent 核心（`packages/agent-core`）

基于 pi 的 `@earendil-works/pi-coding-agent` SDK 构建（见 [ADR 0002](../adr/0002-reuse-pi-agent.md)）：LLM 循环、会话持久化、上下文压缩、扩展运行时与 codemode 沙箱由 pi 提供；工具、事件挂钩与命令通过 pi 扩展注册。下表是在 pi 之上自研的模块。

| 模块 | 职责 |
|---|---|
| 任务路由器 | 识别输入类型：普通对话 / Agent 任务 / 妙招调用 / 外部 CLI 指令 |
| 规划器 | 拆解任务、选择执行范式、生成计划与确认点 |
| 观察-动作执行器 | 探索式任务：感知页面 → 模型决策 → 单步执行 → 循环 |
| 代码执行器 | 本地模式：模型生成 JavaScript → per-task REPL 直调真实 Playwright 对象 → 按结构化异常证据核对或改代码 |
| 持续执行环境 | 维护任务浏览器上下文、变量、回执与错误现场；支持等待查询、停止、接管和 fail-closed 恢复 |
| 上下文管理器 | `@` 引用解析：标签页、截图、收藏、本地文件；token 预算策略自研，压缩由 pi 提供 |
| 回放记录器 | 记录每一步输入、模型输出、动作、截图、代码版本 |

### 2.3 工具层

- **浏览器工具**：对话模式收敛为单一 `browser` 工具（`action` 枚举即只读白名单，ADR 0024）加 pi 内建 `read`；本地模式以 pi 扩展注册单一 `browser_js`，在任务 REPL 内注入真实 `browser/context/page/pages()` 等 Playwright 对象，支持 `query_receipt`、`reportIssue` 与页面角色。Playwright 只由 `browser-adapter` 驱动，桌面壳不依赖 Playwright；任务 CDP 通道仍复用唯一 MessagePort。
- **文件工具**：读取 PDF/Word/Excel/Markdown/图片；授权目录白名单。
- **交付物工具**：`create_docx`、`create_xlsx`，以及 pi 内建 `write` 写 Markdown 与自包含 HTML 等文件；写入所选项目目录，未选项目时写交付目录（见源码地图 Deliverables）。
- **Skill 运行时**：加载 `SKILL.md` 与妙招脚本；支持 Prompt 型与脚本型；脚本按 URL glob 注入。
- **外部接口**：本地 CLI（ADR 0028）、MCP Server（ADR 0044，`pibrowser-cli mcp`）。

### 2.4 模型路由

模型调用由 pi 的 `pi-ai` 承载，不自行实现响应协议适配层（见 [ADR 0015](../adr/0015-model-provider-catalog.md)）。

- 内置目录：`agent-core` 从锁定 pi 的离线 `ModelRuntime.getProviders/getModels` 生成供应商与聊天模型 DTO；不启用 pi.dev 远程覆盖，不访问 `~/.pi`。只准入可单 API Key 使用且无 OAuth、云凭据或额外账号参数的供应商，排除清单随 pi 升级审计。
- 自定义供应商：支持多个 `openai-completions` / `anthropic-messages` 端点，通过公开 `ModelRuntime.registerProvider()` 注入，不写共享 `models.json`。模型列表可由用户显式拉取标准 models endpoint，不支持时手动维护；上下文窗口、最大输出和输入模态可配置。
- Key 存储：按 providerId 独立保存；macOS Keychain 先行，通过 `SecureStore` 抽象预留 Windows DPAPI / Linux libsecret。已保存 Key 不回传渲染进程，主进程只把当前选中供应商的 Key 发给 worker；无 Key 本地自定义端点使用 pi 的占位凭据约定。
- 请求边界：目录查询和模型发现沿用唯一 MessagePort；发现限制 http(s)、超时、响应大小与条目数，复用已存 Key 时要求端点配置完全匹配。模型请求默认不经过任何项目服务器。
- 会话语义：模型切换只影响之后的 prompt；运行任务保留配置快照，下一条消息从同一 session 文件按新配置继续。任务和每条回答记录实际模型，未知模型严格失败，不静默替换。

### 2.5 本地存储

| 数据 | 存储 | 说明 |
|---|---|---|
| 设置 / 模型配置 | SQLite | Key 只存引用，不存明文 |
| 会话 / 任务 / 步骤 | SQLite + JSONL 日志 | 支持回放与导出 |
| 收藏 / 语义索引 | SQLite + 向量表 | MVP 可先全文检索，P1 加本地 embedding |
| 截图 / 交付物 / 日志 | 用户数据目录 | 可一键清除 |
| 扩展文件 | 用户数据目录 `Extensions/`；清单为 `chrome-extensions.json` | 与 Chrome 导入路径隔离 |

> **当前实现（2026-12-06）**：SQLite 尚未引入。设置为 `settings.json`（默认模型、各供应商模型记忆与自定义供应商配置）；项目注册表为 `projects.json`（稳定 id、realpath、显示名、最近打开时间和新对话默认项目，最多 24 个）；Key 用 Electron `safeStorage` 按 providerId 加密后存 `secrets.json`，已保存 Key 不回传渲染进程；任务记录为每任务一目录（`task.json` + 事件 JSONL，含实际模型与项目快照，保留最新 500 条）；对话直接用 pi 的 `SessionManager` 文件格式落盘（按模式分目录），「继续对话」即重新打开该文件并恢复原项目 cwd；浏览数据走持久分区 `persist:pibrowser-main`，临时窗口用内存分区。回放、导出、多 profile 等需要查询能力时再迁 SQLite。

### 2.6 仓库结构（monorepo）

仓库采用 pnpm workspace 的 monorepo（见 [ADR 0001](../adr/0001-monorepo.md)）：

目录清单、进程接线和可执行的边界检查见 [源码地图](../../ARCHITECTURE.md)。

- 包边界由 TypeScript project references 和 lint 规则强制：`agent-core` 不得 import Electron 模块，访问浏览器一律经 `browser-adapter`。
- 工具层、模型路由、存储等其余模块默认先落在 `packages/agent-core` 内，是否拆包在脚手架 ExecPlan 中按实际依赖决定。
- Agent 运行在 utility process；Playwright 只在 Agent 一侧的 `packages/browser-adapter`，`apps/desktop` 不依赖 Playwright；两侧只通过一条 `MessagePort` 通信（见 [ADR 0003](../adr/0003-playwright-cdp-utility-process.md)）。

## 3. Agent 状态机与双范式执行流程

### 3.1 任务状态机

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Planning: 用户提交目标
    Planning --> AwaitConfirm: 计划含高风险步骤
    Planning --> Executing: 计划通过
    AwaitConfirm --> Executing: 用户确认
    AwaitConfirm --> Idle: 用户取消
    Executing --> AwaitHandoff: 登录/验证码/支付/权限不足
    AwaitHandoff --> Executing: 用户接管完成
    Executing --> Paused: 用户暂停
    Paused --> Executing: 继续
    Executing --> Failed: 重试耗尽/模型异常
    Failed --> Planning: 重新规划
    Executing --> Completed: 任务完成
    Completed --> [*]
```

这是生命周期设计草案，不代表当前有 SQLite、逐次确认或重启续跑。现行任务记录落盘，但无终态的旧回执按 `uncertain` 处理，不自动重放。

### 3.2 范式选择策略

规划器根据任务特征选择：

| 任务特征 | 范式 | 示例 |
|---|---|---|
| 页面路径不可预知、需要判断 | 观察-动作循环 | 开放调研、找信息、比较商品 |
| 重复结构、批量录入、明确规则 | 代码生成执行循环 | 200 条后台配置、批量填表 |
| 混合 | 先代码骨架，失败处切换观察-动作 | 复杂后台 + 异常弹窗 |

### 3.3 代码生成执行循环

```text
1. 模型生成 JavaScript，在本地任务的持久 REPL 中直调真实 Playwright 对象。
2. 提交前持久化 request_id 与代码指纹；执行经历 queued → running → ok/error/uncertain：
   - deadline_ms 限制执行，wait_ms 只限制本次回执等待。
   - 等待结束仍未完成时返回 queued/running，模型用 query_receipt 继续查原执行。
   - 同 ID 在途合并或返回原回执，改代码必须换 ID。
3. 运行时独立收集 issues/outcome/recovery：
   - 导航与 XHR/fetch 异常、限流、认证/访问阻断、页面脚本、对话框、renderer 崩溃。
   - 脚本 catch 后 ok 不代表页面或业务成功，必须核对 issues、最终 URL 与目标内容。
   - Stop/超时/通道中断保留取消来源、阶段、页面响应性与保留标签；旧 journal 无终态一律 uncertain。
4. 恢复时先查回执和实际页面/业务记录；变更操作结果不明绝不换新 ID 自动重放。
5. 普通 finish 释放控制权并保留标签；面板按真实事件呈现警告、接管和待核对结局。
```

### 3.4 观察-动作循环

- 页面表示优先级：Playwright locator → 精简可交互 DOM → 截图 + 坐标。
- 每步记录动作前后的页面摘要，控制上下文长度。
- 连续失败 N 次或步数超预算时，请求用户接管或切换代码范式。

## 4. 扩展兼容层接口设计

当前实现、代表扩展实测与未覆盖 API 见 [Chrome 扩展兼容现状](../reference/chrome-extensions.md)。

### 4.1 目标范围

MVP 验收 **Top 20 主流扩展**，优先覆盖：
- 广告拦截：uBlock Origin / AdGuard
- 密码管理：Bitwarden / 1Password（以实际 API 可行性为准）
- 翻译与阅读：沉浸式翻译等
- 开发者工具：React DevTools 等
- 用户脚本：Tampermonkey（如兼容成本过高则列入 P1）

### 4.2 分层设计

```mermaid
flowchart LR
    Ext["扩展包<br/>.crx / unpacked"] --> Loader["扩展加载器"]
    Loader --> Manifest["Manifest V2/V3 解析"]
    Manifest --> Host["扩展宿主<br/>Background / Service Worker"]
    Host --> API["chrome.* API 适配层"]
    API --> Electron["Electron 主进程能力"]
    API --> Tabs["标签/窗口管理"]
    API --> Cookies["Cookie/存储"]
    API --> WebRequest["请求拦截<br/>declarativeNetRequest 子集"]
```

### 4.3 核心接口

下方为设计草案，不是当前导出的接口；Chrome 数据导入（登录态、书签、最近 500 条历史与扩展列表）已实现（ADR 0026，见 [Chrome 扩展兼容现状](../reference/chrome-extensions.md) 与源码地图）。

```ts
interface ExtensionHost {
  load(pathOrId: string): Promise<ExtensionInfo>;
  unload(id: string): Promise<void>;
  list(): ExtensionInfo[];
  setEnabled(id: string, enabled: boolean): Promise<void>;
  importFromChrome(profilePath?: string): Promise<ImportReport>;
}

interface ChromeApiAdapter {
  tabs: TabsApi;
  windows: WindowsApi;
  cookies: CookiesApi;
  storage: StorageApi;
  scripting?: ScriptingApi;
  declarativeNetRequest?: DnrApi;
}
```

### 4.4 安全隔离

Chrome 扩展与产品插件采用不同运行时，不向 Agent 暴露扩展后台能力。现行 Chrome 扩展仅在主持久分区加载；安装按实际待安装清单显示权限。完整隔离与兼容范围见 [Chrome 扩展兼容现状](../reference/chrome-extensions.md)。

## 5. 数据流与本地存储方案

### 5.1 典型 Agent 任务数据流

下图是远期草案；预确认与完整回放不是现行通用能力。

```mermaid
sequenceDiagram
    participant U as 用户
    participant UI as 渲染进程
    participant A as Agent 核心
    participant M as 模型厂商
    participant B as 浏览器页面
    participant F as 本地文件

    U->>UI: 输入目标 + @引用文件/标签
    UI->>A: 创建任务
    A->>F: 读取授权文件
    A->>M: 规划请求（携带用户 Key）
    M-->>A: 任务计划
    A->>UI: 请求确认（如含高风险步骤）
    U-->>A: 确认
    loop 双范式执行
        A->>B: Playwright/CDP 操作
        B-->>A: 页面状态/执行结果
        A->>M: 决策或代码修复
    end
    A->>F: 写入交付物与回放日志
    A-->>UI: 完成通知
    UI-->>U: 展示结果与导出入口
```

### 5.2 目录结构

现行落盘文件与清理入口见 [源码地图](../../ARCHITECTURE.md#user-data-and-settings)。未来若引入数据库，需要明确迁移、保留策略和旧回执兼容。

### 5.3 隐私边界

- 默认不上传：会话、截图、历史、收藏、文件内容、交付物。
- 用户主动请求模型时，任务上下文可能随请求直连用户配置的模型端点，不经项目服务器；网页浏览和扩展流量不属于模型链路。
- 密钥存储与日志过滤细则见 [源码地图](../../ARCHITECTURE.md)。过滤不保证所有记录都没有敏感信息；回放导出脱敏仍是后续设计。

## 6. 安全权限模型

### 6.1 权限分级

当前采用「对话 / 本地」双模式。下表是未实施的长期设计草案，不作为现行确认或拦截能力的依据。现行边界见 [源码地图](../../ARCHITECTURE.md#permission-modes)。

| 等级 | 操作 | 默认策略 |
|---|---|---|
| L0 | 读取公开页面、滚动、截图 | 自动允许 |
| L1 | 点击、填表、导航 | 任务授权后允许 |
| L2 | 读取本地授权目录、写交付物 | 目录白名单 |
| L3 | 发送、发布、删除、修改后台数据 | 每次确认或按站点临时授权 |
| L4 | 支付、下单、转账、授权登录 | 强制人工完成，Agent 不自动执行 |

### 6.2 站点授权

现行设置提供「AI 不可访问的网站」名单；对话在工具层检查，本地浏览器通道由宿主按任务目标逐跳检查。细粒度站点授权和首次提示只是后续设计。

### 6.3 代码执行沙箱

本地浏览器执行是任务专属 REPL，不是 QuickJS 沙箱。宿主限制浏览器目标和通道，这不构成本地文件、bash 或系统网络的沙箱。pi codemode 保留用于非浏览器编排。本地模式的 bash 命令不做执行层拦截；登录、密码、验证码和支付等浏览器终点由模型按行为契约交接，不保证硬拦截。见 [ADR 0018](../adr/0018-local-mode-repl.md)、[ADR 0030](../adr/0030-remove-bash-destructive-gate.md) 与 [现行权限边界](../../ARCHITECTURE.md#permission-modes)。

## 7. 外部接口设计（CLI 与 MCP 均已落地）

### 7.1 CLI（已落地，ADR 0028）

`pibrowser-cli` 经桌面端 token 门控的 unix socket 以 NDJSON 帧通信，JS 脚本进 stdin、JSON 回执出 stdout，退出码 0/1/2：

```bash
pibrowser-cli diagnose [--task NAME]
pibrowser-cli nodejs --task NAME --effect read|mutate [--request-id ID] [--claim tab:ID] [--timeout-ms MS]   # 脚本经 stdin，effect 必填（2026-12-20 起）
pibrowser-cli claim --task NAME --claim tab:ID
pibrowser-cli resume --task NAME
pibrowser-cli receipt --task NAME --request-id ID [--wait-ms MS]
pibrowser-cli finish --task NAME
```

每个 `request_id` 动作返回回执，支持超时后的状态对账；外部 Agent 经 Skill 包接入（`packages/cli/skill/`）。

### 7.2 MCP Server（已落地，ADR 0044）

`pibrowser-cli mcp` 以 stdio 暴露六个工具，复用 CLI 的 token 门控连接与任务运行时：

- `browser_diagnose`：列出外部任务与标签页
- `browser_run`：在任务 REPL 中执行 Playwright JavaScript，声明 `read` / `mutate`
- `browser_claim`：先认领标签页再执行任务
- `browser_resume`：恢复已有任务，不运行脚本
- `browser_receipt`：按 requestId 查询回执，不重新执行
- `browser_finish`：释放任务；MCP 客户端断开不隐式结束任务

工具参数、回执与错误码见 [外部 Agent CLI 契约](../reference/external-agent-cli.md)。外部 Agent（Claude Code / Codex）通过 MCP 接管，复用本地登录态。

## 8. 技术选型清单

下表保留初版选型，包含未采用候选；当前依赖、存储和测试入口以源码及 [源码地图](../../ARCHITECTURE.md) 为准。

| 领域 | 选型 | 备注 |
|---|---|---|
| 桌面壳 | Electron + TypeScript | 已确认 |
| UI | React + TypeScript + Vite | 已确认；Arc 式垂直标签 + 右侧 AI 侧边栏 + 底部任务面板 |
| 包管理 | pnpm | 已确认 |
| 首发平台 | macOS | Windows 通过平台抽象层预留接口（SecureStore / 打包 / 路径） |
| 浏览器自动化 | Playwright + CDP | 驱动 API / 兜底 |
| Agent 核心 | pi：`@earendil-works/pi-coding-agent` SDK、扩展、codemode | 见 ADR 0002 |
| 扩展兼容 | electron-chrome-extensions + 自研适配 | Top 20 白名单 |
| 数据库 | SQLite（better-sqlite3） | 本地事务与查询 |
| 文档生成 | markdown-it、docx、exceljs、自包含 HTML 模板 | pptx P1 |
| 文件解析 | pdf-parse、mammoth、xlsx 等 | 按格式可插拔 |
| 模型 SDK | pi-ai（内置 DeepSeek 与 OpenAI 兼容） | 不自行实现适配层 |
| 密钥 | keytar 或系统安全存储 API | 本地加密 |
| 测试 | Vitest + Playwright 测试 + 任务基准集 | 成功率回归 |

## 9. 关键设计决策记录

保留设计演进背景与旧编号。第 4、7、10 条的早期执行范式已由 [ADR 0018](../adr/0018-local-mode-repl.md) 修订；现行实现不从本节历史清单推导。

1. **Electron 而非 CDP 驱动真实 Chrome**：保证独立浏览器形态与 UI 主导权。
2. **Agent 核心独立包**：不依赖 Electron，便于未来迁移 Chromium fork。
3. **双范式而非纯 GUI 工具链**：避免 Tabbit 早期 60% 成功率的陷阱。
4. **Playwright 优先**：Playwright 是 `browser-adapter` 的驱动 API，模型通过镜像它的工具间接调用，模型熟悉度高、代码范式自然；CDP 用于底层能力与扩展场景。
5. **纯 BYOK 与本地交付**：无项目服务端，降低运营成本与隐私风险。
6. **Top 20 扩展白名单**：控制兼容层范围，避免承诺完整 Chrome 运行时。
7. **生成代码沙箱化**：Coding-first 必须配套权限与资源限制。
8. **回放与 receipt 原生内置**：可观测、可审计、可被外部 Agent 集成。
9. **Monorepo**：`apps/desktop` + `packages/*` 同仓，包边界代替仓库边界（见 ADR 0001）。
10. **复用 pi**：Agent 核心基于 pi SDK，Agent 侧插件是 pi 扩展，代码生成范式走 codemode（见 ADR 0002）。
11. **utility process + 远程调试端口**：Agent 与 Playwright 在 utility process，主进程只提供标签页身份映射与窗口管理（见 ADR 0003）。

12. **产品插件优先**：宿主保留浏览器基础能力与安全边界，通过原子 API 和通用扩展点支持其余 UI、交互和功能由插件实现；见 §12.2 和 [ADR 0010](../adr/0010-plugin-first-product-ui.md)。
13. **项目按会话绑定**：主进程持有项目 id 与规范路径，prompt 才解析为 worker 的会话 cwd；对话/本地工具与交付根保持一致，同一会话不得切换项目。见 [ADR 0016](../adr/0016-project-selection.md)。

## 10. Demo 边界与基准任务

本节为 M0 Demo 历史快照，含当时的目标与阶段性落地，不是 MVP 当前配置。验收和不做清单以 [PRD §10](../product/开源Agent浏览器-需求文档-v0.1.md#10-已确认决策) 第 12–14 项为准；现行范围见 PRD §3–§5。

### 基准任务（验收标准）
1. **调研报告**：给定主题，自动检索、筛选、整合，生成带来源引用的 docx。
2. **网页整理**：打开指定网页抓取内容，整理为结构化 xlsx。
3. **批量填表**：对模拟后台（本地测试页面）重复录入 20 条数据，必须走代码生成执行范式。

### Demo 范围内
- Electron 多标签 + 垂直标签栏（简版）
- DeepSeek + OpenAI 兼容 BYOK 配置入口（无引导）
- 双范式 Agent + 状态机 + 高风险确认 + hand-off
- `@` 引用当前标签页与本地文件（简版）
- 交付物：md / docx / xlsx / 自包含 HTML
- 扩展验证：uBlock Origin、沉浸式翻译等 1–3 个
- Agent 核心：pi SDK + pi 扩展（见 ADR 0002）
- 沙箱：pi codemode（QuickJS），脚本只能调用注册的工具
- 存储：SQLite + JSONL 任务日志
- 壳与 Agent 之间一条 `MessagePort`：`init` / `tabs` / `prompt` / `cancel` 下行，`ready` / `tabs.request` / `event` 上行（协议定义在 `packages/agent-core/src/protocol.ts`）
- 地址栏输入非 URL 时转为必应搜索；新标签页默认打开必应
- 会话分区参数化；**已实现**（ADR 0007）：主窗口用持久分区 `persist:pibrowser-main`，「新临时窗口」（⧉ 按钮 / ⌘⇧N）用内存分区，设置页可清除浏览数据（保留任务历史）；不做首次启动提示（PRD §10 第 21 项）
- 设置页（渲染进程内视图）：提供商 / 模型 / Key / 默认模式 / 交付目录 / AI 不可访问的网站名单（导航与所有工具调用按域名拒绝，两种模式都生效）
- 任务历史：侧栏「历史」抽屉，列表 → 详情 → 「继续对话」；「新对话」丢弃当前会话文件引用
- 应用取得 Electron 单实例锁：同一 profile 双开时第二个实例直接退出
- 试用阶段权限全开（见 ADR 0004，阶段性偏差）
- 权限按模式切换：侧边面板底部「对话 / 本地」，对话只读（允许导航）、本地无约束但不做逐次确认（见 ADR 0005；§6.1 的分级保留为长期目标）
- 本地模式不做执行层拦截：bash 命令原样执行（ADR 0030 取消了 ADR 0006 的类别门）；登录、密码、支付/下单、验证码等浏览器终点按模型行为契约交还用户并保留现场（ADR 0018 修订）
- 本地项目选择：输入区打开目录或选择最近项目，空草稿原地切换，已有对话换项目时开启新对话；项目随任务历史恢复，未选项目保持原交付目录（见 ADR 0016）

### Demo 不做（留到 MVP/V1）
Chrome 数据导入、多任务并行、任务回放 UI、权限面板美化、语义收藏、CLI/MCP、新手引导、pptx、Spaces/分屏、完整 Top 20 扩展适配。

## 11. MVP 开发任务拆解（已下沉）

原 M0 / M1.1–M1.5 子阶段拆解已删除：它是 M0 时期的建议排期，与现行实现存在冲突（例如 M1.1 写的「垂直标签」已被默认水平标签栏取代），不再作为排期依据。里程碑的现行口径见 [PRD §7](../product/开源Agent浏览器-需求文档-v0.1.md#7-里程碑建议)；具体任务的推进、验收与遗留见 `docs/exec-plan/`。

## 12. 待详细设计项（Demo 后）

- 页面上下文压缩算法与 token 预算策略（Demo 用 Playwright locator + 精简 DOM）。
- Top 20 扩展具体名单及逐个 API 差距分析（Demo 只验证 1–3 个）。
- 本地语义收藏：embedding 模型选择与向量索引方案（P1）。
- 回放格式规范与脱敏规则。
- pi 集成待验证项（见 ADR 0002「待验证」）：Electron 内置 Node 版本、需关闭的编码代理默认行为、codemode 限制对基准任务 3 的影响。仅当基准任务证明 codemode 限制导致任务无法完成，再立项自研代码沙箱。**已验证**：Node 版本、关闭清单、codemode 在 20 行批量与 10 行跨滚动点击上未触发限制。

### 12.1 待验证清单（已下沉）

M0 / 能力深化时期的 8 项验证记录已下沉到 [日常可用 ExecPlan 的附录](../exec-plan/completed/2026-11-30-daily-usable.md#附录架构设计-121-待验证清单历史快照)，其中 #1 #4 #5 #7 已销账，#2 #3 #6 定了去向。仍未销账、需后续安排的是：

- **#2 真实远程终端**（ttyd / wetty / 云厂商控制台）的键盘细节
- **#3 虚拟列表**没有稳定 `data-index` 时的定位成功率
- **#6 调研类交付物的内容质量**（只验证过结构）
- **#8 `<cwd>` 路径随系统提示词发给厂商**（属于未告知用户的数据外发，待在设置页说明或上游支持后关闭）

新增的验证项不再写回本节，随任务写进对应 ExecPlan。

### 12.2 产品插件架构

现行实现与合同见 [源码地图 · 插件优先与宿主边界](../../ARCHITECTURE.md#插件优先与宿主边界)（内置插件包与 SDK、通用有界菜单契约、独立打包分发、已安装的第三方命令插件及其隔离执行）；取舍见 [ADR 0010](../adr/0010-plugin-first-product-ui.md)、[ADR 0011](../adr/0011-product-plugin-packages.md) 与仍有效的 [ADR 0009](../adr/0009-external-plugins.md)。本节不再复述实现细节。

尚未开放、需另作架构决策的仍是第三方自写 UI（沙箱选型与授权粒度）；2026-11-30 的原始提案与待讨论清单已被上述 ADR 取代，不再保留。

## 13. 更新记录

| 日期 | 版本 | 变更内容 |
|---|---|---|
| 2026-11-28 | v0.2 | 文档一致性修订（不改结论）：§11 里程碑编号改为 M0 / M1.1–M1.5，与 PRD §7 的 M0–M3 对齐；§2.1 渲染进程技术列改为「React + TypeScript」，与 §8 一致 |
| 2026-11-28 | v0.3 | 新增 §2.6 仓库结构（monorepo）与 §9 第 9 条；§2.2 标题注明包路径；见 ADR 0001 |
| 2026-11-28 | v0.4 | Agent 核心复用 pi：§2.2、§2.3、§2.4、§3.3、§6.3、§8、§9 第 10 条、§10、§12 随之修订；「Playwright 一级 API」澄清为驱动 API；见 ADR 0002 |
| 2026-11-29 | v0.5 | §2.1 页面容器接入方式定为远程调试端口 + `connectOverCDP`；§2.6 写明 Agent 运行在 utility process；§9 第 11 条；`tool_call` 事件名修正（§3.3、§6.3）；见 ADR 0003 |
| 2026-11-29 | v0.6 | §2.3 浏览器工具名改为实际实现（`list_tabs`、`page_*` 镜像 Playwright），增加 `tab` 参数约定；不改结论 |
| 2026-11-29 | v0.7 | §10 Demo 范围内补充已落地的壳与 Agent 协议、地址栏行为、会话分区参数化、试用阶段权限全开（ADR 0004） |
| 2026-11-29 | v0.8 | §10 Demo 范围内增加权限双模式（ADR 0005）；不改 §6.1 的长期分级 |
| 2026-11-29 | v0.9 | §10 Demo 范围内增加终点动作类别门（ADR 0006）；对话模式允许导航 |
| 2026-11-29 | v0.10 | §10 会话持久化的决定（ADR 0007，实现待排期） |
| 2026-11-30 | v0.11 | §12.1 新增待验证清单（8 项，来自 M0 与能力深化的未验证项）；§12 的 pi 待验证项标记已验证 |
| 2026-11-30 | v0.12 | §2.5 补充当前实现（无 SQLite，文件 + pi 会话文件）；§10 会话持久化、设置页、任务历史、单实例锁标为已落地；§12.1 销账 #1 #4 #5 #7，#2 #3 #6 定去向 |
| 2026-11-29 | v0.13 | §2.1 渲染进程职责改写为已落地的壳 UI（垂直标签栏/顶栏/可拖宽侧栏/书签栏/覆盖层）并新增「壳 UI 几何约束」段（LAYOUT 双端一致、覆盖层机制、拖拽柄位置）；配套见 UI 对齐矩阵与 ExecPlan 2026-11-29-ui-parity |
| 2026-11-30 | v0.14 | 标签栏默认改为水平（Chrome/Tabbit 形态），垂直图标栏保留为「显示」菜单与设置项；新增 `tabLayout` 状态与水平标签栏高度，omnibox 行补后退/前进按钮与 `» Chat` 面板开关，书签栏默认显示并跨满整行；§2.1 几何约束随之修订 |
| 2026-11-30 | v0.15 | §12.2 新增待充分讨论项：插件化架构（动机/不可插件化边界/分层分阶段策略/连带的范围决策/待讨论问题清单；参考 deepseek-harness 与 pi 机制，未定案，定案需走 ADR + PRD §10） |
| 2026-11-30 | v0.16 | §12.2 定案：版本化外部插件、隔离执行、宿主 UI 扩展点与标签分组验证（ADR 0009） |
| 2026-12-01 | v0.16 | §12.2 补充 pi 与 DeepSeek Harness 扩展机制调研链接；不改实现合同。 |
| 2026-12-01 | v0.17 | §9、§12.2 确认产品插件优先和宿主原子能力边界；记录内置标签栏与分组替换，并更新第三方命令预览合同（ADR 0010）。 |
| 2026-12-01 | v0.18 | §12.2 记录内置插件独立包、SDK 单向依赖、主题和仓外 tarball 验收，明确构建期集成与运行时安装的区别（ADR 0011）。 |
| 2026-12-01 | v0.19 | §12.2 记录产品 UI 插件的通用有界原生菜单契约及主进程校验边界；补充分组原位组头、折叠、命名、颜色和拖拽均由插件拥有，不改变宿主真实标签状态与既有插件优先决策。 |
| 2026-12-01 | v0.20 | §12.2 明确 `openContextMenu` 的通用有界菜单贡献和选择回传边界；记录参考实现式标签右键分组、组头实时编辑与连续成员排序，宿主仍不持有分组业务状态。 |
| 2026-12-04 | v0.21 | §2.4 落地 pi 离线供应商/聊天模型目录、按供应商独立 Key、OpenAI/Anthropic 自定义端点与模型切换快照；§2.5 更新多供应商设置和任务模型元数据（ADR 0015）。 |
| 2026-12-06 | v0.22 | §2.5、§9 与 §10 落地项目注册表和按会话 cwd：项目目录同时作为文件工具与交付根，历史保存项目快照，切换项目不中止旧任务（ADR 0016）。 |
| 2026-12-08 | v0.23 | §2.2、§2.3、§3.3 落地本机 REPL 的结构化异常证据、执行/等待双预算、query_receipt、恢复字段、标签角色与面板结局（ADR 0018）。 |
| 2026-12-08 | v0.23 | 区分目标态、M0 历史与现行实现；修正 REPL、站点授权和扩展分区说明。 |
| 2026-12-08 | v0.24 | 瘦身：§11 的 M0/M1.x 子阶段拆解已与现行实现冲突，删除并指向 PRD §7；§12.1 的 8 项验证记录下沉到日常可用 ExecPlan 附录，本节只留 4 项未销账项；§12.2 改为指向源码地图「插件优先与宿主边界」，第三方命令插件合同已回写 ARCHITECTURE.md，原待讨论提案与待讨论清单（已被 ADR 0009/0010/0011 取代）删除。 |
| 2026-12-12 | v0.25 | 项目名改为 PI 浏览器，代码与仓库标识统一为 `pibrowser`（ADR 0023）；不改变架构结论。 |
| 2026-12-17 | v0.26 | §6.3 同步 ADR 0030：本机模式 bash 命令不做执行层拦截；登录、密码、验证码和支付仍按行为契约交接。 |
| 2026-12-18 | v0.27 | §7.1 由占位协议（agent-browser task create/status/replay）更新为已落地的 `pibrowser-cli` 接口（ADR 0028）；§10「本机模式保留终点动作类别门」同步 ADR 0030/0018 修订：bash 不做执行层拦截，浏览器终点按模型行为契约交还用户。 |
| 2026-12-20 | v0.28 | §1 安全默认值改为未保存配置默认本机（ADR 0034）；§2.3 对话浏览器工具按 ADR 0024 改为单一 `browser` 工具加 pi `read`，交付物工具改为 `create_docx`/`create_xlsx` 与 pi `write`；§4.3 更正 Chrome 数据导入已实现；§10 会话分区引用由 PRD §10 第 22 项改为第 21 项。 |
| 2026-12-20 | v0.29 | §7.1 命令面同步 ADR 0028 的 2026-12-20 修订：`nodejs` 帧必须显式声明 `--effect`（省略即拒），`finish --discard` 已删除。 |
| 2026-12-22 | v0.30 | §2.1 渲染进程职责与壳 UI 几何约束改写：历史记录与 Chrome 扩展管理改为内部页标签（与设置 / 下载同机制），删除 `shell.setPageHidden` 覆盖层表述；见 PRD §10 第 73 项。 |
| 2027-01-02 | v0.31 | §2.3、§7 把 MCP Server 从「P1 预留」更正为已落地（ADR 0044）；§7.2 工具清单由占位名（`browser.tabs.list` 等）替换为现行六工具 `browser_diagnose` / `browser_run` / `browser_claim` / `browser_resume` / `browser_receipt` / `browser_finish`。 |
