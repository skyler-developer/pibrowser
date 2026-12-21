# 外部 Agent CLI 契约（`pibrowser-cli`）

面向 Codex、Claude Code、CatPaw 等外部 Agent 的接入契约速查。决策依据见 [ADR 0028](../adr/0028-external-agent-cli.md)，对标形态见 Tabbit 调研（`docs/research/tabbit/07-生态与扩展.md`）。本文描述一期目标契约；阶段 A–F 已实现并过真机验收（见 [ExecPlan §11–§12](../exec-plan/active/2026-12-15-external-agent-cli.md)）。

## 通道与凭据

- PI 浏览器主进程启动时创建随机 unix socket（macOS；Windows 期为 named pipe）与每次启动新生成的 token。
- 端点元数据写用户数据目录 `LocalAgent/endpoint.json`（`0600`，每次启动轮换）：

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

- CLI 按固定路径读取该文件，Bearer token 鉴权；无文件 = 浏览器未运行，CLI 报错并指引启动 PI 浏览器。
- 帧协议：newline-delimited JSON（NDJSON）双向流，一请求一回帧。单帧（一行）上限 1,048,576 个 UTF-16 码元（ASCII 下为 1 MiB）；超限时服务端返回 `CLI_INVALID_ARGUMENT`（`Frame exceeds the maximum size.`）并关闭连接。

## 命令集

| 命令 | 形态 | 语义 |
|---|---|---|
| `diagnose` | `pibrowser-cli diagnose [--task NAME]` | 直接读取宿主标签清单（id/url/title/是否可认领及原因）与已开任务名；不创建临时任务、REPL worker 或空白页；模型可读 JSON |
| `nodejs` | `pibrowser-cli nodejs --task NAME --effect read\|mutate [--request-id ID] [--claim tab:ID]... [--timeout-ms MS] < script.js` | stdin 整段 Playwright JS，注入 REPL 运行时；`--effect` 必须显式声明只读或变更（见行为契约），变更必须带 `--request-id`（幂等） |
| `claim` | `pibrowser-cli claim --task NAME --claim tab:ID` | 打开任务；实际认领在脚本内 `claimTab(tabId)`（与面板同路径） |
| `resume` | `pibrowser-cli resume --task NAME` | 检查任务存活；不存在报错 |
| `receipt` | `pibrowser-cli receipt --task NAME --request-id ID [--wait-ms MS]` | 轮询回执 |
| `finish` | `pibrowser-cli finish --task NAME` | 结束任务；保留标签页与回执 |
| `skill` | `pibrowser-cli skill install / uninstall` | 安装/卸载 Skill 包到 `~/.agents/skills/pibrowser`（复制 + 整体替换 + `.pibrowser-managed` 托管标记；同名目录若没有该标记则安装与卸载都拒绝，不动用户自建的技能） |

## 回执 schema（stdout JSON）

复用 ADR 0018 的 REPL 回执，直接对外：

```json
{
  "request_id": "open-1",
  "status": "ok | error | uncertain | queued | running",
  "value": …,              // ok：脚本 return 值，保留 JSON 结构（对象/数组/数字/布尔/null 不转字符串）；序列化后超过 100000 字符时为截断文本
  "message": "…",          // error/uncertain：原因与下一步提示
  "issues": [...],          // BrowserIssue（code/pageUrl/operation…）
  "outcome": "…",
  "recovery": { "cancellation": {...}, "pageStillResponsive": true, "retainedTabIds": [...] }
}
```

## 错误码与退出码

| CLI 错误码 | 含义 |
|---|---|
| `CLI_ENDPOINT_MISSING` | endpoint.json 不存在——浏览器未运行 |
| `CLI_ENDPOINT_STALE` | endpoint.json 存在但不可用：读不出或 JSON 解析失败，或缺少 `address`/`token`、`version` 与当前协议版本不一致（例如升级后的旧格式）；提示重启 PI 浏览器。不校验 browserPid 存活——进程已死时表现为后续连接失败，报 `CLI_TRANSPORT_ERROR` |
| `CLI_UNAUTHORIZED` | 控制面拒绝鉴权：hello 携带的 token 与当前运行实例不匹配（含浏览器重启后旧 token 失效，CLI 提示重新启动浏览器换取新 token），或未 hello 就发送请求 |
| `CLI_INVALID_ARGUMENT` | 参数缺失/非法、任务名不存在、request_id 未知、帧超限 |
| `CLI_TRANSPORT_ERROR` | socket 连接中断、响应不可解析或客户端等待超时（执行结果未知，禁自动重放；先查 receipt / `diagnose`，`diagnose` 也超时再重启浏览器） |

退出码：`0` 成功（含业务 error 回执）；`1` 业务拒绝（INVALID_ARGUMENT 等）；`2` 传输/凭据失败。回执不单设 `nextAction` 字段，下一步提示写在 `message` 里。`value` 直接携带脚本 return 值的 JSON 结构（`return {a: 1}` 得到对象 `value.a`），只有超过 100000 字符的结果回退为截断文本。

## 行为契约

- 外部任务权限 = 面板本机任务：站点名单、终点动作行为契约、认领页规则全部适用（ADR 0028 决策 3）。
- `nodejs` 的 effect：`--effect read|mutate` 必须显式声明本次运行是否变更（省略即拒绝，退出码 1，控制面 `CLI_INVALID_ARGUMENT`）。`effect` 为 `mutate` 的帧必须带 `--request-id`，否则 CLI 侧按参数错误拒绝（退出码 1），控制面以 `CLI_INVALID_ARGUMENT` 拒绝（与任务 REPL 对变更脚本的规则一致）；读运行（`--effect read`）不幂等，失败回执也不带「可能已产生变更」提示。
- 任务名限非空且不超过 200 字符，单独的 `.` 与 `..` 被拒绝；回执目录名取任务名的路径安全形式（非字母、数字、下划线、点、连字符的字符换成 `-`，去掉首尾的点与连字符，空时用 `task`）。
- `diagnose` 读取宿主 tab registry，不启动任务或 worker；正在被任务使用的页面以不可认领及原因返回。
- `nodejs` / `claim` 首次开新任务时预开一个隐式任务首页（对齐 Tabbit 的 implicitPage），首个脚本可以直接使用 `page`；`diagnose` 不开页（见 ExecPlan 12 节真机验收）。
- 任务 REPL 注入 `writeArtifact(name, data, encoding?)`，在任务 artifact 目录创建并写入文本或二进制交付物；`name` 可带相对子目录（如 `data/books.csv`，不接受绝对路径与 `..`），`artifactPath(name)` 仅返回该路径。另注入 `fetchPage(url, {as, savePath, maxBytes, page?})`：在所选页面的上下文发 GET（继承 cookie、CORS/CSP、按页面解析相对地址），返回 `{ok, status, url, contentType, bytes, headers, text|json|path}`；HTTP 错误返回 `ok:false`，网络、解析与大小失败抛错；`as:"file"` 需 `savePath: artifactPath(name)` 且不覆盖已有文件。该连接不产生 Playwright download 事件，下载链接应读 `href` 或网络日志后用 `fetchPage` 取值。
- 一个标签页同一时间只归一个任务（与面板任务共认领池）；认领页不可关闭、用户导航即归还。
- 任务 90 秒空闲过期（与 REPL 死线参数同预算）。
- 浏览器重启 = 旧任务全部失效；CLI 必须报错而非挂起：连接被提前关闭、响应不可解析或在客户端等待预算内无响应时退出 2 并报 `CLI_TRANSPORT_ERROR`（结果未知，禁自动重放）；续跑走「diagnose → 新任务认领」。客户端等待预算：`nodejs`/`receipt` 为服务端等待预算 + 15s 宽限，`finish` 120s，其余控制命令 30s。
- 同一任务的并发帧按 host 分配的 `callId` 关联回执，互不覆盖：被中断或仍在运行的旧帧晚到结果不会结算新帧的等待；客户端断开后其它连接继续正常服务。

## 已知限制（一期）

- `diagnose` 的 `tasks` 字段为已开 CLI 任务名数组，尚未提供 owned/claimed/idle 细分；`--task` 参数当前忽略。
- `finish` 只有释放语义：丢弃场景（是否关任务页、清回执）从未定案，`--discard` 标志已于 2026-12-20 删除（协议从未实现过它，无用户依赖）。`nodejs --claim` 在开新任务时忽略（认领统一走脚本内 `claimTab`）。
- `~/.local/bin` 安装器未随 App 分发实现；开发期用 `node packages/cli/bin/pibrowser-cli.mjs`。

## Skill 包（`~/.agents/skills/pibrowser`）

- 设置页「AI 与 Agent → Agent → 外部 Agent 命令行」开关默认关；开关即时启停控制面（`pibrowser-cli skill install` 独立安装 Skill 包）。
- SKILL.md 短主文档 + `references/{cli,recovery}.md` 分层按需读 + `agents/openai.yaml` 宿主元数据。
- 文件由应用托管，更新整体替换，带应用管理标记（勿手改）。
- 安装显式：设置页开关（默认关）只管控制面启停；Skill 包经 `pibrowser-cli skill install`；不自动铺宿主目录，卸载拒绝删非托管同名目录。

## 验证

- 单测：`pnpm test`（cli-service / cli-protocol / pibrowser-cli / cli-task / cli-skill / browser-error-hints 六组）。
- 端到端：`pnpm verify:external-cli`（真实 Electron 壳 + socket + 六命令全链路，覆盖隐藏任务页点击、popup、artifact 写入、动态 import、orphan rejection、同任务并发帧、Playwright 错误 Hint 与轻量 diagnose，无需模型与 Key）。
- CLI 任务回执目录：用户数据目录 `cli-tasks/<任务名>/browser-receipts.jsonl`（CLI 任务无任务记录，journal 按名存档）；任务名先清洗为单个路径段，需要改写时再附原名 8 位摘要，使 `a b` 与 `a/b` 这类清洗后同形的名字各有独立目录；journal 不写入截图 base64（回执字段保留）。
