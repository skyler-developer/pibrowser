# 0037. 发布前不做旧数据兼容

- 状态：已采纳；第 4 条的生效条件已于 2026-12-17 v0.1.0 发布时满足，此后的持久化格式变更必须带迁移
- 日期：2026-12-20

## 背景

仓库里积累了一批只为「兼容更早版本写出的数据或协议」而存在的代码：oab→pibrowser 改名时的分区目录迁移（ADR 0023）、settings.json / secrets.json 的单供应商布局迁移、渲染端已不再发送的 legacy provider 保存翻译链、自 ADR 0030 起无生产者的 `handoff` 事件回放链、CLI 帧的 effect 缺省推断等。产品尚未面向任何真实用户，磁盘上只存在开发者本机的数据（背景为 2026-12-20 发布前的状态；发布后的适用规则见状态行与决策第 4 条）；这些分支在每次评审和维护中都要付出理解成本，且多数注释自带删除意图（"the model rework will drop this path"）。

2026-12-20 用户确认：发布前不保留旧数据兼容，迁移代码可删。

## 决策

1. **不为改名、改格式、改协议保留迁移路径**。旧格式文件按当前 schema 严格读取：能读则读，读不了按缺省处理（settings 的 selectedModel 回退默认值，坏文件旁置为 `.corrupt`）。开发者本机如遇旧数据，自行删除 userData 即可。
2. **无生产者的协议成员直接删除**，不保留「为回放历史记录」的分支。历史任务记录若含已删除的事件 kind，其会话不再可回放（仅开发者数据受影响）。
3. **区分两类看似兼容的代码**：崩溃残留容错（`.corrupt` 旁置、坏行丢弃、temp+rename 原子写）不是版本兼容，保留；外部输入边界（Chrome 导入、网页/CDP/模型输出）的宽容校验是信任边界，保留。
4. 首个面向用户的版本发布后，本决策不再适用于新改动：发布后的格式变更必须带迁移。

## 备选方案

- **保留全部迁移分支到 1.0**：没有受益者，只有维护成本。放弃。
- **把迁移逻辑挪到一次性脚本**：仍要维护两套 schema 理解，且没有用户会运行它。放弃。

## 后果

- 删除：`partition-migration.ts` 及其测试；`migrateModelSelection` / `migrateSecrets` / `LegacySettingsFile` / `LEGACY_DEFAULT_WORKSPACE_DIR`；legacy provider 保存链（`parseLegacyProvider` / `translateLegacyProvider` / `SettingsUpdate.legacyProvider`）及派生的 `AppSettings.provider`、`AppSettingsView.provider`、`hasApiKey` 字段；`AgentEvent` 的 `handoff` 成员与 `TerminalCategory`；`CUSTOM_PROVIDER_ID` 的裸 `custom` id 分支。
- `needs-handoff` 完成态不受影响：它由 `browser-receipt` 的 `AUTHENTICATION_REQUIRED` / `SITE_ACCESS_BLOCKED` 置位，是活路径。
- 本仓库历史评测证据（wire 抓取、录制会话）中如含旧事件或旧目录名，识别逻辑照常（ADR 0023 第 2 条不变）；含已删事件 kind 的旧 task 记录不再渲染。
- 修订 ADR 0023 的决策 1（旧用户数据迁移）为已废止。

## 更新记录

| 日期 | 变更内容 |
|---|---|
| 2026-12-26 | 用户决策：v0.1.0 的 task.json 没有 `conversationId`，v0.2.0 起（6791aa7）该字段为 strictObject 必填，v0.1.0 用户升级后历史任务不可见。追认这次字段变更为第 4 条的已知例外：不补读取兼容，也不做一次性迁移，按决策 1 处理（严格读取失败、旁置为 `.corrupt`、不列出）；其目录（task.jsonl 与附件）作为孤儿数据留在磁盘，不清理。 |
