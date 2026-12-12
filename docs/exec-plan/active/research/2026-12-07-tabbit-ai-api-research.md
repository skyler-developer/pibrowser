# Tabbit AI 功能接口调研（抓包环境已就绪）

- 状态：主要链路已调研并回写，剩余专项待验证
- 日期：2026-12-07
- 上游文档：[Tabbit 调研索引](../../../research/tabbit/README.md)（02/03/06）；主要产出：[10 · AI 功能 UI 到接口映射](../../../research/tabbit/10-AI功能UI到接口映射.md)

## 目标

用本机实测 + 接口抓取，穷举 Tabbit（页问 2.0.45）所有 AI 相关功能的**对外协议与实现细节**，
结构化结论回写为模块 10，和架构、执行范式相关的结论回写至 02/03，原始证据保留在附录。

## 环境（已就绪，`tools/tabbit-lab/`，gitignored）

- `./launch.sh`：Tabbit 带 `--remote-debugging-port=9333` 重启，登录态/会话保留
- `node ask.mjs "<prompt>"`：一键「发送 + 抓取 + 汇总」（找 web.tabbit.com/session 页 composer 注入）
- `node capture.mjs`：持续抓全目标网络；`node summarize.mjs <file>` 离线分析
- `node targets.mjs` / `node eval.mjs`：目标发现 / DOM 探查
- 首轮已抓到的协议骨架：`POST /api/v3/chat/rooms/<room>/runs`（发送）、
  `POST .../join → text/event-stream`（SSE 回流）、`POST .../runs/<run>/commands`
  （agent_tool_result / agent_e2b_mount_ack）、quota / skill slash-list / schedule-task 等周边
- 侧边面板 = `web.tabbit.com/panel` 页面目标，与 session 页同应用双 surface
- **本地任务模式也能抓了**（`./local-capture.sh`：mitmdump + Tabbit `--proxy-server`）：codex-app-server 不直接出网，
  模型请求由浏览器主进程网关经 NetworkService 发出，所以走整浏览器代理。已抓到
  `/api/v1/local-agent-runtime/{responses,queries,audit/*,billing/*}`、`/proxy/v1/model_config/models` 等
- 本地会话 rollout（含完整系统提示词）在 `LocalAgent/data/sessions/<date>/rollout-*.jsonl`

## 进度（2026-12-07）

- 已完成：1 对话全参数、2 云端 join 事件全集与 `commands` 两种载荷、3 本地任务审批/模型档位与 `responses` 结构、妙招 chip 载荷、定时任务页表单、选中 chip（面板引用块 + `selected_text`/`current_webpage`/`entity`）、「页问」菜单与地址栏路由。结论全部写入 `docs/research/tabbit/10-AI功能UI到接口映射.md`。
- 未完成：前端代执行的浏览器工具完整清单、定时任务创建链路、AI 资产/分享/HTML 发布、图片/文件引用与 `mounts` 载荷、Alt+Space/智能截图在 2.0 的落点。

## 原始调研清单（进度及剩余范围以上节为准）

1. 对话模式全参数：selected_model 枚举、references（@ 引用结构）、metadatas、moa、audit_reply_policy
2. 云端任务模式：task_name 枚举、工具调用协议（SSE 事件类型全集、tool 定义下发方式）
3. 本地任务模式：`local-capture.sh` 抓 `/local-agent-runtime/responses` 全量请求体（tools 定义、tabbit_audit 字段）
   + rollout jsonl 对照；重点看工具调用回传（commands 类接口）、审批三档对请求的影响
4. 妙招/连接器：slash-list 协议、按域名绑定数据结构、playbook 下发
5. 深度研究/PPT 等任务型妙招的 run 差异
6. 交付物链路：HTML 发布接口（注意：仅记录协议，产品上明确不采纳云端交付）
7. 模型目录与配额：模型 key（mdl_*）、quota 接口语义、用量上报频率
8. e2b 沙箱挂载协议（agent_e2b_mount_ack 的 mounts 结构）

## 工作方式

- 每个实验一个 capture 文件，结论按「一个事实只写一处」回写 docs/research/tabbit/
- 抓取文件不入库（.gitignore 已加 /tools/tabbit-lab/）；文档中不出现 token/个人 uid
- 需要 UI 侧观察（截图、划词 chip、面板动画）时配合 computer-use

## 文档整理（2026-12-07）

- 09 并入 06（06 重写为 2.0.45 当前态，1.23 差异压成 §11），09 删除；04 瘦身为上下文组装结论；02/03 回写抓包修正；07 §4、08 §5 改为指针并补接口层启示；两份原始分析转入 `_appendix/` 并在 README 登记；README v1.3 加「基于版本」列与阅读路径，未验证项按文档归位。
- 校验：`docs/research/tabbit/` 内链接全部可达；仓库内另有 4 处既有失效链接（exec-plan 相对路径、外部 URL）与本次无关，未改。
