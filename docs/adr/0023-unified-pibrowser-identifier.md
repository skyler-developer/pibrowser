# 0023. 产品名与代码标识统一为 pibrowser

- 状态：已采纳（决策 1「旧用户数据迁移」已被 ADR 0037 废止，2026-12-20）
- 日期：2026-12-12

## 背景

产品对外名称是「PI 浏览器」（安装包、Dock、应用菜单、窗口标题、应用 ID `com.pibrowser.desktop`），但仓库与代码仍沿用立项时的代号：根包名 `openagentbrowser`，包作用域 `@oab/*`，渲染层桥接 `window.oab`，内部协议 `oab://`，持久分区 `persist:oab-main`，环境变量 `OAB_VERIFY_*`，默认交付目录 `~/Downloads/OpenAgentBrowser`。同一个产品有两套名字，新代码每次都要在两者之间选择，文档和评审也反复解释两者的分工。

2026-12-12 用户确认：对外名称、仓库与代码标识统一按产品名派生，旧代号退役。

## 决策

统一词干为 `pibrowser`（全小写、无分隔符），各命名风格由它派生：

| 场景 | 写法 |
|---|---|
| 对外产品名 | PI 浏览器 |
| 包作用域与根包名 | `@pibrowser/*`、`pibrowser` |
| JS 标识符 | `piBrowser`（`window.piBrowser`、`piBrowserSessionMetrics`） |
| 环境变量与常量前缀 | `PI_BROWSER_` |
| 内部协议 | `pibrowser://` |
| 应用 ID | `com.pibrowser.*`（原有，不变） |
| 默认交付目录 | `~/Downloads/PI 浏览器` |
| 文件名 | `run-pibrowser.mjs`、`pibrowser.d.ts` |

旧代号 `OpenAgentBrowser` 与 `oab` 不再用于新代码，只保留在三类位置：

1. **旧用户数据迁移**（已废止，见 [ADR 0037](0037-no-legacy-data-compatibility.md)）：主进程启动时（取得单实例锁之后、任何会话打开之前）把 `Partitions/oab-main` 改名为 `Partitions/pibrowser-main`，登录态、站点存储与已安装扩展随之保留；设置中的交付目录若仍等于旧默认值，则改用新默认值，用户自己选择的目录不动。已写入旧交付目录的文件不移动。ADR 0037 起迁移代码删除，改名前的开发配置不再被捡起。
2. **评测证据识别**：污染标记同时列出改名前后的仓库路径与驱动名，历史会话与证据文件照常被判定；已有证据文件名不改。
3. **历史文档**：已归档的 ADR 与执行计划是当时的记录，不回写。

内部协议、渲染层桥接、插件 SDK 的 `data-pibrowser-tab-view` / `--pibrowser-tab-*` / `application/x-pibrowser-tab` 与主进程开关 `PI_BROWSER_*`（原 `OAB.*`）都是内部契约，直接改名，不保留别名。改名前检查过本机用户数据，历史、书签与任务记录中没有旧协议地址，因此不需要旧地址的兼容分支。

## 备选方案

- **保留 OpenAgentBrowser 作为内部代号**（2026-12-01 的做法）：两套名字长期并存，每个新标识都要做一次选择。用户已决定统一，放弃。
- **`pi-browser` / `piBrowser` 带连字符的词干**：包名、Bundle ID、URL scheme、CSS 变量里写法不同，需要来回转换；现有应用 ID 已使用 `pibrowser`，放弃。
- **只用 `pi`**：与上游 pi 项目（`@earendil-works/pi-*`、`~/.pi`）混淆，放弃。
- **缩写 `pb`**：看不出是 PI 浏览器，也容易与 protobuf 混淆，放弃。
- **分区与设置不迁移，直接改名**：用户会丢失全部登录态与已安装扩展，交付目录也会指回旧路径。改为启动时一次性迁移。

## 后果

- 仓库、包、代码与文档只有一套名字；新标识按上表派生即可。
- 依赖通过 `@pibrowser/*` 解析，改名后需要重新安装依赖并重建锁文件。
- ~~迁移只在启动时执行一次，且只在旧目录存在、新目录不存在时执行；两个目录都在时以新目录为准，旧目录不合并也不删除。若某个中间构建已经用新名称建过空配置目录，需要先把它移走，旧配置才会被迁移。~~（已随 ADR 0037 删除，2026-12-20）
- ~~分区目录改名失败时主进程报错退出，不会退回到新建空配置。~~（已随 ADR 0037 删除，2026-12-20）
- 第三方插件若依赖旧 SDK 标识（`data-oab-tab-view` 等）需要同步更新；当前没有仓外消费者。
- GitHub 仓库已改名为 `skyler-developer/pibrowser`，本地仓库目录已改名为 `~/Documents/personal/pibrowser`；评测驱动中的路径按相对仓库根目录或新目录名解析。
