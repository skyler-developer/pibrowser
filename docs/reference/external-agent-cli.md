# 外部 Agent CLI 契约（`pibrowser-cli`）

面向 Codex、Claude Code、CatPaw 等外部 Agent 的接入契约速查。决策依据见 [ADR 0028](../adr/0028-external-agent-cli.md)，对标形态见 [Tabbit 生态与扩展调研](../research/tabbit/07-生态与扩展.md)。本文描述一期目标契约；阶段 A–F 已实现并过真机验收（见 [ExecPlan §11–§12](../exec-plan/active/2026-12-15-external-agent-cli.md)）。

## 最小示例：读一个页面

```bash
pibrowser_cli="$HOME/.local/bin/pibrowser-cli"
"$pibrowser_cli" nodejs --task "Read example" --effect read <<'JS'
await page.goto("https://example.com/", { waitUntil: "domcontentloaded" });
await page.getByRole("heading", { name: "Example Domain" }).waitFor();
return { title: await page.title(), heading: await page.getByRole("heading").first().innerText() };
JS
```

- 首个脚本自带一个隐式任务页（`page` 就是它），不需要先 `diagnose`；标题、正文与链接都用 Playwright 原生 API 读，回执 `value` 直接携带脚本 return 值的 JSON 结构。
- 观察与普通导航（含 `page.goto`）声明 `--effect read`；填写、提交等可能改变外部状态的动作须 `--effect mutate --request-id ID`（幂等，见行为契约）。
- 浏览器未运行先跑 `ensure-running`；Windows 启动器为 `%USERPROFILE%\.local\bin\pibrowser-cli.cmd`。

## 通道与凭据

- PI 浏览器主进程启动时创建随机本地控制通道（macOS / Linux 为 `0700` 临时目录下的 unix socket；Windows 为每次启动随机命名的 named pipe `\\.\pipe\pibrowser-<hex32>`）与每次启动新生成的 token。Windows named pipe 没有文件系统条目，因此不创建/清理临时目录；随机管道名区分实例，token 用于应用层鉴权，端点文件位于当前用户的 Electron 用户数据目录（`%APPDATA%\PI 浏览器\LocalAgent\endpoint.json`）。
- Windows 的每个管道实例在创建时启用 `PIPE_REJECT_REMOTE_CLIENTS`。仅本地连接可进入 token 校验。辅助进程不可用时不发布端点，启动后异常退出则撤下端点。见 [ADR 0039](../adr/0039-windows-local-cli-pipe.md)。
- 端点元数据写用户数据目录 `LocalAgent/endpoint.json`（macOS/Linux `0600`，每次启动轮换）：

```json
{
  "address": "/tmp/pib-runtime-XXXXXX/runtime.sock",
  "browserPid": 12345,
  "generation": "<hex32>",
  "token": "<random43>",
  "transport": "unix_socket",
  "version": 1
}
```

Windows 上 `address` 为 `\\.\pipe\pibrowser-<hex32>`、`transport` 为 `"named_pipe"`；其余字段相同。CLI 与主进程按 `endpoint.json` 的固定路径读取并直接传给 Node 本地连接，接入方不需要区分两种传输。

- CLI 按固定路径读取该文件，Bearer token 鉴权；无文件时按 `control-plane.json` 与 pid 存活区分未运行/开关关闭/未发布端点，`ensure-running` 可启动浏览器并等待端点就绪。
- 帧协议：newline-delimited JSON（NDJSON）双向流，一请求一回帧。单帧（一行）上限 1,048,576 个 UTF-16 码元（ASCII 下为 1 MiB）；超限时服务端返回 `CLI_INVALID_ARGUMENT`（`Frame exceeds the maximum size.`）并关闭连接。

## 命令集

| 命令 | 形态 | 语义 |
|---|---|---|
| `help` | `pibrowser-cli help`（或 `--help` / `-h`，无参数时至默认执行） | 打印用法、命令集、注入名、最小示例与隐式任务页说明；不连接浏览器，也不读端点文件 |
| `ensure-running` | `pibrowser-cli ensure-running [--timeout-ms MS]` | 未运行时通过启动器记录的应用目标启动 PI 浏览器并等待端点（默认 20 s；取值 1–200000 的整数），返回 `{ready, started, browserPid}`；已运行直接返回 `started: false`；开关关闭报 `CLI_CONTROL_PLANE_OFF`，找不到应用根 `CLI_APP_NOT_INSTALLED` |
| `diagnose` | `pibrowser-cli diagnose [--task NAME]` | 直接读取宿主标签清单（id/url/title/是否可认领及原因）与已开任务名；不创建临时任务、REPL worker 或空白页；模型可读 JSON |
| `nodejs` | `pibrowser-cli nodejs --task NAME --effect read\|mutate [--request-id ID] [--claim tab:ID]... [--timeout-ms MS] < script.js` | stdin 整段 Playwright JS，作为命名任务中的 async 函数体执行；`page`、注入值与 `globalThis` 属性跨调用保留，普通 `var`/`let`/`const` 仅限本次调用；`--effect` 必须显式声明只读或变更（见行为契约），变更必须带 `--request-id`（幂等；按任务名持久保存，跨 `finish` 与同名重建生效）；`--timeout-ms` 取值 1–200000 的整数，默认 20 s 等待回执，大于 120 s 时同时抬高该次调用的执行死线 |
| `claim` | `pibrowser-cli claim --task NAME --claim tab:ID` | 打开任务（未开时）并认领这些标签页，不跑脚本；返回 `{status, value:"task-opened", claimed:[{tabId,url}], note}`；认领规则与脚本内 `claimTab(tabId)` 同路径 |
| `resume` | `pibrowser-cli resume --task NAME` | 检查任务存活；不存在报错 |
| `receipt` | `pibrowser-cli receipt --task NAME --request-id ID [--wait-ms MS]` | 轮询回执；`--wait-ms` 为 0–200000 的整数，默认 20 s |
| `finish` | `pibrowser-cli finish --task NAME` | 结束任务；保留标签页与回执 |
| `skill` | `pibrowser-cli skill install / uninstall` | 安装/卸载 Skill 包到 `~/.agents/skills/pibrowser`（复制 + 整体替换 + `.pibrowser-managed` 托管标记；同名目录若没有该标记则安装与卸载都拒绝，不动用户自建的技能） |

## 通用 MCP Server（stdio）

`pibrowser-cli mcp` 是面向标准 MCP 客户端的独立入口（[ADR 0044](../adr/0044-external-mcp-server.md)）。它使用官方 MCP SDK 的 stdio transport，stdout 只承载 MCP 帧；客户端经同一 `endpoint.json`、本地 socket / named pipe 与轮换 token 连接浏览器，**不新增 HTTP、CDP 或局域网监听**。

典型客户端配置（可执行文件换成自己的安装路径；Windows 为 `%USERPROFILE%\.local\bin\pibrowser-cli.cmd`）：

```json
{
  "mcpServers": {
    "pibrowser": {
      "command": "/Users/you/.local/bin/pibrowser-cli",
      "args": ["mcp"]
    }
  }
}
```

浏览器未运行时可先执行 `pibrowser-cli ensure-running`。非默认用户数据目录的客户端在 `env` 中设置 `PI_BROWSER_USER_DATA`，与运行实例保持一致。

| 工具 | 参数 | 对应 CLI 与语义 |
|---|---|---|
| `browser_diagnose` | 可选 `task` | `diagnose`：任务与标签清单，不建任务或页面 |
| `browser_run` | `task`、`code`、`effect`，可选 `requestId`、`claims`、`timeoutMs` | `nodejs`：整段 Playwright JavaScript；`mutate` 必须有 `requestId`，`claims` 是 `tab:<id>` 数组 |
| `browser_claim` | `task`、`claims` | `claim`：先认领标签页再执行任务 |
| `browser_resume` | `task` | `resume`：恢复已有任务，不运行脚本 |
| `browser_receipt` | `task`、`requestId`，可选 `waitMs` | `receipt`：查询回执，不重新执行 |
| `browser_finish` | `task` | `finish`：释放任务；客户端退出不隐式结束任务 |

每次调用返回 `content` 文本和 `structuredContent` JSON。参数错误与 CLI 业务失败使用 `isError: true`；`status: "error"` / `status: "uncertain"` 与 `attention: "error"` 的回执也按失败呈现（即使 CLI 退出码为 0），但保留完整回执供客户端核对。工具层错误在 `structuredContent.error` 报 `MCP_TOOL_ARGUMENT_ERROR`（参数或未知工具，未调用 CLI）或 `MCP_TOOL_EXECUTION_ERROR`（执行器抛出，结果不确定，附查回执与诊断的指引）；其余沿用 CLI 错误码。传输超时、连接中断、客户端取消或退出不代表浏览器没有执行：取消会立即停止等待并关闭 CLI 连接，已发出的脚本仍可能继续运行，必须先用 `browser_receipt` 核对，不自动重放变更。失败提示按 MCP 工具名给出下一步（不写 `pibrowser-cli` 命令）。MCP 进程退出不结束任务，仍由 `browser_finish` 或既有 90 秒空闲策略释放。

## 回执 schema（stdout JSON）

复用 ADR 0018 的 REPL 回执，直接对外：

```json
{
  "request_id": "open-1",
  "replayed": true,        // 可选；重放已结算回执（同名 id 重试或 receipt 查询）时出现，表示本次没有执行脚本
  "status": "ok | error | uncertain | queued | running",
  "effect": "read | mutate", // 本次运行声明的读写性质；只读运行的失败只是观察失败，不代表任务改过任何东西（早期 journal 重放的回执可能没有该字段）
  "attention": "error",    // 可选；仅 nodejs/receipt 且 status=ok、issues 含 severity=error 时由 CLI 派生
  "value": …,              // ok：脚本 return 值，保留 JSON 结构（对象/数组/数字/布尔/null 不转字符串）；值内任意位置的二进制数据（Buffer/TypedArray/DataView/ArrayBuffer）、值本身是 TypedArray/ArrayBuffer、或形如 {type:"Buffer", data:[...]} 的对象换成 {type:"Buffer", bytes, note}；单独 return 的 Buffer 必须是 ≤ 2 MB 的 PNG/JPEG 截图（按图片交付），否则该次运行失败，其他二进制数据用 writeArtifact 落盘；序列化后超过 100000 字符时为保留首尾的截断文本
  "message": "…",          // error/uncertain：原因与下一步提示；error 可带 `Element:` 行（失败动作所指控件的状态与 aria-describedby / title 指向的文本）与 `Hint:` 行；变更脚本失败时末行说明本次是否向页面派发过输入
  "issues": [...],          // BrowserIssue（code/pageUrl/operation…）；error 级 issue 可与 status=ok 共存
  "outcome": "…",
  "recovery": { "cancellation": {...}, "pageStillResponsive": true, "retainedTabIds": [...] }
}
```

`status: "ok"` 只表示脚本执行完成，不代表任务成功：脚本可以返回 `{ok:false}`，浏览器也可以在同一回执里记录 error 级 `issues`。CLI 对 `nodejs`/`receipt` 的输出在 `status: "ok"` 且 `issues` 含 `severity: "error"` 时派生 `attention: "error"`，否则省略该字段；退出码不变。调用方应结合 `attention`、`issues` 与脚本 `value` 判断任务结果。

`issues` 的严重级别：页面自身后台请求的 GET 4xx（不含 401/403）记为 `warning`，页面自己取消的后台 GET 请求（`net::ERR_ABORTED`）记为 `info`，同一请求已因 HTTP 错误入账后不再因随后的取消重复记录；API 请求的 401/403、5xx、非 GET 请求的失败或取消、导航请求的取消与其它错误保持 `error` 或 `warning`。

`status: "error"` 的 `message`：脚本抛错时写明原因，并按需附带两类事实。其一，定位器动作因控件被禁用或隐藏而失败时，首行之后插入 `Element:` 行，写明该控件的标签与文本、禁用或隐藏状态，以及 `aria-describedby` / `title` 指向的文本（很多站点把禁用原因写在这里）；该读取在失败路径上尽力执行一次，读不到则不出现。其二，`--effect mutate` 的脚本失败时，末行说明本次脚本在失败前是否向页面派发过指针、键盘、触摸或文本输入：未派发表示到失败为止没有点击或输入到达页面，但导航、`page.evaluate`、`fetchPage`、请求 API、`selectOption`、`setInputFiles` 以及脚本未等待的 Promise（例如未 await 的点击）造成的变化不在覆盖范围内；已派发或无法判定时保留「检查页面后再重试」的提示。输入计数只在 worker 与宿主之间传递，不进入回执字段与回执 journal。

## 错误码与退出码

| CLI 错误码 | 含义 |
|---|---|
| `CLI_ENDPOINT_MISSING` | endpoint.json 不存在且无法判定为开关关闭：浏览器未运行（含 `control-plane.json` 记录的 browserPid 已退出），或浏览器已开启开关但尚未发布 endpoint；`ensure-running` 启动应用后在超时内未等到端点发布也报此码。提示用 `ensure-running` 启动或等待/重启浏览器；若设置了 `PI_BROWSER_USER_DATA`，提示确认与运行中浏览器的数据目录一致 |
| `CLI_APP_NOT_INSTALLED` | `ensure-running` 找不到或无法启动 PI 浏览器应用（启动器未记录应用目标、可执行文件不存在、启动失败）；提示重装应用或刷新启动器 |
| `CLI_CONTROL_PLANE_OFF` | endpoint.json 不存在且 `control-plane.json` 记录的 browserPid 存活、`enabled: false`：浏览器正在运行但「外部 Agent 命令行」开关关闭；提示在设置页开启后重试 |
| `CLI_ENDPOINT_STALE` | endpoint.json 存在但不可用：读不出或 JSON 解析失败，或缺少 `address`/`token`、`version` 与当前协议版本不一致（例如升级后的旧格式）；提示重启 PI 浏览器。不校验 browserPid 存活——进程已死时表现为后续连接失败，报 `CLI_TRANSPORT_ERROR` |
| `CLI_UNAUTHORIZED` | 控制面拒绝鉴权：hello 携带的 token 与当前运行实例不匹配（含浏览器重启后旧 token 失效，CLI 提示重新启动浏览器换取新 token），或未 hello 就发送请求 |
| `CLI_INVALID_ARGUMENT` | 参数缺失/非法、任务名不存在、request_id 未知、帧超限 |
| `CLI_INTERNAL_ERROR` | 控制面或任务运行时内部失败（委托给浏览器的命令被拒绝、没有打开的窗口、密钥解密暂时失败等）；消息保留原因 |
| `CLI_TRANSPORT_ERROR` | socket 连接中断、响应不可解析或客户端等待超时（执行结果未知，禁自动重放；先查 receipt / `diagnose`，`diagnose` 也超时再重启浏览器） |

退出码：`0` 成功（含业务 error 回执）；`1` 业务拒绝或内部失败（`CLI_INVALID_ARGUMENT`、`CLI_INTERNAL_ERROR`）；`2` 传输与连接前置失败（`CLI_ENDPOINT_MISSING`、`CLI_ENDPOINT_STALE`、`CLI_CONTROL_PLANE_OFF`、`CLI_APP_NOT_INSTALLED`、`CLI_UNAUTHORIZED`、`CLI_TRANSPORT_ERROR`，映射见 `packages/agent-core/src/cli-protocol.ts` 的 `exitCodeForError`）。退出码 0 只表示 CLI 拿到了回执；`attention`/`issues` 与脚本 `value` 共同表示任务是否成功。回执不单设 `nextAction` 字段，下一步提示写在 `message` 里。`value` 直接携带脚本 return 值的 JSON 结构（`return {a: 1}` 得到对象 `value.a`），二进制数据只回报大小（单独 return 的 Buffer 必须是 PNG/JPEG 截图，否则该次运行失败）；只有超过 100000 字符的结果回退为保留首尾的截断文本。

## 行为契约

- 外部任务权限 = 面板本地任务：站点名单、终点动作行为契约、认领页规则全部适用（ADR 0028 决策 3）。`help` 输出自带最小示例、注入名与隐式任务页说明，并指明自动化只经此 CLI、调试端口不是自动化入口（`debug-port` 文件供评测与验证脚本使用，见 ADR 0003 已知风险）。
- `nodejs` 的 effect：`--effect read|mutate` 必须显式声明本次运行是否变更（省略即拒绝，退出码 1，控制面 `CLI_INVALID_ARGUMENT`）。`effect` 为 `mutate` 的帧必须带 `--request-id`，否则 CLI 侧按参数错误拒绝（退出码 1），控制面以 `CLI_INVALID_ARGUMENT` 拒绝（与任务 REPL 对变更脚本的规则一致）；读运行（`--effect read`）不幂等，失败回执也不带「可能已产生变更」提示。`--request-id` 的幂等 journal 按任务名持久化，`finish` 与同名重建任务后仍保留：同一脚本、effect 与 scope 复用同一 id 返回旧回执而不执行，脚本不同则拒绝；清理等每轮新动作必须使用唯一 id；重放已结算回执带 `replayed: true`。每个任务目录的 journal 在打开时压缩至最新 500 条：更早的 request-id 落出窗口后按全新请求处理（读脚本会重新执行），因此长任务也不要复用很久以前的 id。
- 脚本在任务的 Node REPL 中执行，不在页面内：`document`、`window`、`location` 在脚本层未定义，裸引用报 `… is not defined`（错误回执按已知模式附 `Hint:`，指向 `page.evaluate(() => ...)` 或 Playwright API）；Node 自身提供的 Web API（如 `navigator`）取到的是 Node 的值而非页面的。页面状态须经 `page.evaluate(() => ...)` 读取，或改用 `page.title()`、`page.url()` 等 Playwright API。
- 任务名限非空且不超过 200 字符，单独的 `.` 与 `..` 被拒绝；回执目录名取任务名的路径安全形式（非字母、数字、下划线、点、连字符的字符换成 `-`，去掉首尾的点与连字符，空时用 `task`）。
- `diagnose` 读取宿主 tab registry，不启动任务或 worker；正在被任务使用的页面以不可认领及原因返回。
- `nodejs` / `claim` 首次开新任务时预开一个隐式任务首页（对齐 Tabbit 的 implicitPage），首个脚本可以直接使用 `page`；`diagnose` 不开页（见 ExecPlan 12 节真机验收）。
- `--claim tab:<id>`（`<id>` 是 `diagnose` 里 `tab-17` 的数字，可重复）先认领再建页：任务未开时先校验并预约这些标签页，认领成功就不再开隐式首页，首个被认领的标签页即 `page`；worker 连接时若全部认领失败（例如用户已关掉该标签），再补开隐式首页。任一标签页不可认领（被别的任务占用、浏览器内部页、站点名单、未知 id）则整条命令以退出码 1 拒绝，任务与页面都不创建，脚本不会跑在调用方没要的空白页上。任务已开时同样的 `--claim` 立即认领；此时若部分认领在执行期失败（竞态或超出 16 页上限），先前成功的认领保留而整条命令仍报错——已开任务的认领不是全有全无。
- 任务结束时，任务自己打开且从未离开空白文档的页面（隐式首页、首次导航未提交的页面、脚本 `context.newPage()` 后未导航的页面）由宿主关闭，不再作为空标签留在标签栏——空标签既不可被后续任务认领，脚本也关不掉。提交过非空白文档的页面、认领页、用户页的弹窗与回执赋予角色的页面一律留给用户。
- 任务 REPL 注入 `writeArtifact(name, data, encoding?)`，在任务 artifact 目录创建并写入文本或二进制交付物；`name` 可带相对子目录（如 `data/books.csv`，不接受绝对路径与 `..`），`artifactPath(name)` 仅返回该路径。另注入 `fetchPage(url, {as, savePath, maxBytes, page?})`：在所选页面的上下文发 GET（继承 cookie、CORS/CSP、按页面解析相对地址），返回 `{ok, status, url, contentType, bytes, headers, text|json|path}`；HTTP 错误返回 `ok:false`，网络、解析与大小失败抛错；`as:"file"` 需 `savePath: artifactPath(name)` 且不覆盖已有文件。该连接不产生 Playwright download 事件或页面响应，点击下载链接只会由浏览器保存一份到用户下载目录；下载链接应直接读 `href` 或网络日志后用 `fetchPage` 取值。另注入 `agentLabel(text)`：为本脚本里紧接着的一个指针或键盘动作（含 locator 动作）写一句 3–6 词的说明，浏览器会在网页内的 Agent 光标旁显示它（ADR 0038）；`page.mouse` 的 `click / move / down / up` 也接受 `{ label }` 选项（`wheel` 为第三个参数）。不写标签时浏览器按动作类型显示动词。另注入 `setPageRole("scratch" | "result", optionalPage)` 为任务页声明角色（`scratch` 可由脚本在结束时关闭，`result` 留给用户；认领页、用户页与 `source` 作用域不适用），`settleToOriginal(optionalPage)` 关闭只展示原标签地址的任务副本并重载原标签（唯一的结果页关闭方式）。
- 任务 REPL 另注入 `tabList()`：返回 `{ tabs: [{ url, title, role, original, tabId?, claimable?, reason? }] }`——任务自己的页面没有 `tabId`；任务外的标签页带 `tabId` 与能否被 `claimTab(tabId)` 认领，不可认领时给 `reason`。脚本先 `await tabList()` 再认领；认领到的页面用 `page.close()` 关闭的是标签页本身（见下一条）。
- 一个标签页同一时间只归一个任务（与面板任务共认领池）；认领即转移所有权：认领期间任务可以关闭认领页（`page.close()` 与 `Target.closeTarget` 都真正关闭标签页，不触发 beforeunload；经 `page.close()` 关掉的认领页记入回执 `outcome.closedPages`，裸 CDP 直接关闭（`Page.close` / `Target.closeTarget`）的不进回执，由脚本自行核对），关闭时机由提示词约束——仅在用户明确要求关闭该标签页时；用户导航即归还。任务结束（含 90 秒空闲自动结束）时认领页照旧留给用户，不自动关闭。
- 从任务打开或脚本队列清空开始计时，连续 90 秒没有排队或运行的脚本时，任务自动结束并释放标签页占用，保留标签页与回执。查询回执和任务状态不延长空闲时间。
- 浏览器重启 = 旧任务全部失效；CLI 必须报错而非挂起：连接被提前关闭、响应不可解析或在客户端等待预算内无响应时退出 2 并报 `CLI_TRANSPORT_ERROR`（结果未知，禁自动重放）；续跑走「diagnose → 新任务认领」。客户端等待预算：`nodejs`/`receipt` 为服务端等待预算 + 15s 宽限，`finish` 120s，其余控制命令 30s。
- 同一任务的并发帧按 host 分配的 `callId` 关联回执，互不覆盖：被中断或仍在运行的旧帧晚到结果不会结算新帧的等待；客户端断开后其它连接继续正常服务。

## 安装与启动器

- `apps/desktop` 构建时由 `scripts/build-cli.mjs` 把 CLI 入口与 `skill/` 打成 `out/cli/pibrowser-cli.js` 与 `out/skill/`（打包后在 `Resources/cli/` 与 `Resources/skill/`）。
- 开关打开时（启动及每次保存设置）主进程把启动器写入 `~/.local/bin`：macOS / Linux 为可执行 POSIX shell 脚本 `pibrowser-cli`，Windows 为批处理脚本 `pibrowser-cli.cmd`（`%USERPROFILE%\.local\bin\pibrowser-cli.cmd`）。两者都用 Electron 的 Node 模式（`ELECTRON_RUN_AS_NODE=1`）运行应用自带的 CLI 产物，因此不需要系统 Node，也不依赖 `~/.local/bin` 在 PATH 中；启动器同时导出 `PI_BROWSER_APP_EXECUTABLE`（开发态另导出 `PI_BROWSER_APP_PATH`），供 `ensure-running` 在浏览器未运行时拉起应用。Windows `.cmd` 以 UTF-8 写入并在脚本内切换、恢复调用方控制台代码页，以支持含中文（如 `PI 浏览器`）的安装路径；禁用延迟展开以免路径中的 `!` 被解释，`%` 在批处理中转义，`%*` 原样转发参数。内容未变时不重写，带托管标记的文件不会被同名用户文件覆盖。
- 设置页「外部 Agent 命令行」开关下方显示启动器路径、是否已安装及验证命令（`"<路径>" --help`）。`PI_BROWSER_CLI_BIN_DIR` 可覆盖安装目录（测试用）。
- 开关状态写入 `<userData>/LocalAgent/control-plane.json`（`enabled` / `browserPid`），浏览器退出时删除，供 CLI 区分「浏览器未运行」「开关关闭」与「已开启但未发布端点」。
- CLI 的 `defaultUserData()` 按平台解析 Electron 用户数据根：macOS 为 `~/Library/Application Support/PI 浏览器`，Windows 为 `%APPDATA%\PI 浏览器`，Linux 为 `$XDG_CONFIG_HOME` 或 `~/.config` 下的 `PI 浏览器`；`PI_BROWSER_USER_DATA` 仍可显式覆盖。

## 已知限制（一期）

- `diagnose` 的 `tasks` 字段为已开 CLI 任务名数组，尚未提供 owned/claimed/idle 细分；`--task` 参数当前忽略。
- `finish` 只有释放语义：丢弃场景（是否关任务页、清回执）从未定案，`--discard` 标志已于 2026-12-20 删除（协议从未实现过它，无用户依赖）；唯一例外是上面「从未离开空白文档的任务页在任务结束时关闭」。`--claim` 已按上面的契约真正生效（先认领再建页），脚本内 `claimTab` 不变。

## Skill 包（`~/.agents/skills/pibrowser`）

- 设置页「AI 与 Agent → Agent → 外部 Agent 命令行」开关在安装版默认开（未打包的开发与验收运行默认关；已保存的开关值优先，不做存量迁移）；开启后启动控制面并安装/刷新启动器（macOS/Linux `~/.local/bin/pibrowser-cli`，Windows `~/.local/bin/pibrowser-cli.cmd`），关闭只停控制面（启动器保留）；`pibrowser-cli skill install` 独立安装 Skill 包。
- SKILL.md 短主文档 + `references/{cli,recovery}.md` 分层按需读 + `agents/openai.yaml` 宿主元数据；示例用完整路径，不假设 `~/.local/bin` 在 PATH 中；Windows 使用 `%USERPROFILE%\.local\bin\pibrowser-cli.cmd`。
- SKILL.md 末节说明标签网络日志与控制台日志的落盘位置（`<userData>/network|console/w-<窗口>/<tabId>/`）与文件格式，供外部 Agent 用自己的 shell 或文件工具只读读取；CLI 不提供日志命令，`diagnose` 也不返回日志路径与窗口目录。
- 文件由应用托管，更新整体替换，带应用管理标记（勿手改）。
- 安装显式：设置页开关只管控制面启停；Skill 包经 `pibrowser-cli skill install`；不自动铺宿主目录，卸载拒绝删非托管同名目录。

## 验证

Windows x64 构建、开发和单测使用系统自带的 .NET Framework 4.x 编译器构建 `local-cli-pipe.exe`。安装包已包含该文件。

在允许本地 SMB 回环的 Windows 测试机上，PowerShell 中执行以下命令。测试先确认同一条 SMB 路径能打开普通临时管道，再要求 CLI 管道在连接时返回拒绝访问。实际启动器执行 `diagnose` 后还会复测新实例。若对照管道无法打开，测试失败，不视为通过。

```powershell
$env:PI_BROWSER_VERIFY_SMB = "1"
pnpm verify:external-cli
```

- 单测：`pnpm test`（cli-service / cli-protocol / pibrowser-cli / cli-task / cli-skill / cli-install / browser-error-hints / browser-element-facts / browser-receipts 等组）。
- 端到端：`pnpm verify:external-cli`（真实 Electron 壳 + 本地控制通道（unix socket / Windows named pipe）+ 命令全链路，覆盖启动器安装与运行、ensure-running、隐藏任务页点击、popup、artifact 写入、动态 import、orphan rejection、同任务并发帧与跨调用变量生命周期、Playwright 错误 Hint、禁用控件点击的 `Element:` 行与「未派发输入」提示、点击后失败保留检查提示、页面 404 后台请求不抬高 `attention`，以及轻量 diagnose，无需模型与 Key）。
- MCP 单测：`node --test tools/mcp-server.test.mjs`（六工具、参数映射、错误分类与 stdio 协议隔离；已包含在 `pnpm test` 的 tools 测试内，也可单独指定该文件运行）。
- MCP 端到端：`pnpm verify:external-mcp`（真实 Electron + 官方 MCP Client，覆盖 diagnose、read、request-id 重放、claim、resume、receipt、finish、参数错误与关闭控制面后的回执）。
- CLI 任务回执目录：用户数据目录 `cli-tasks/<任务名>/browser-receipts.jsonl`（CLI 任务无任务记录，journal 按名存档）；任务名先清洗为单个路径段，需要改写时再附原名 8 位摘要，使 `a b` 与 `a/b` 这类清洗后同形的名字各有独立目录；Windows 与 macOS 默认（大小写不敏感）文件系统对含大写字母的任务名也附摘要，避免 `Task` 与 `task` 混写同一回执目录，Windows 另将保留设备名（`CON` 等）替换为安全前缀，普通小写任务保持原路径。journal 不写入截图 base64（回执字段保留）。
