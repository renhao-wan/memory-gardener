---
name: help
description: 显示 memory-gardener 能做什么、有哪些命令、该怎么选。当用户问「这个插件怎么用」「memory-gardener 有哪些命令」「它都能干什么」「我该先跑哪个」，或调用 /memory-gardener:help 时使用。只读，不检查也不修改记忆。
argument-hint: "[命令名]"
allowed-tools: Read
---

# memory-gardener 帮助

单文件执行手册。**只读**：不运行 tidy / normalize 等任何执行脚本，不读用户的记忆文件，不改任何东西。

## 参数

`$ARGUMENTS` 决定输出：

| 参数 | 输出 |
|---|---|
| 空 | 入口页：自动检查 + 七命令表 + 场景路由 |
| `tidy` / `normalize` / `recall` / `capture` / `promote` / `stale` / `migrate` | 该命令的详情页 |
| 其他 | 回退入口页，末尾列出可用命令名 |

## 入口页

```text
memory-gardener

装好就自动生效
  Claude 每次写记忆都会当场检查格式，有问题直接告诉它去补正。
  同一个问题提示两次后不再重复提示。
  覆盖：字段完整性、type 取值、文件名前缀与 type 一致、project 的 as_of、
       description 长度与占位、name 与文件名一致、索引行长、重复索引、
       索引链接、正文 [[链接]]。
  正文重复、空正文、表格损坏只在 tidy 里报，不打断写入。

七个命令
  日常
    /memory-gardener:tidy        检查并直接修掉能机械修复的问题
    /memory-gardener:recall      按关键词搜记忆
    /memory-gardener:capture     按规范记下一条新记忆
  存量整理（一次性）
    /memory-gardener:normalize   把旧记忆迁移成统一格式（默认只看不改）
    /memory-gardener:promote     找出跨项目重复的偏好，建议合成全局一条
    /memory-gardener:stale       列出可能已过时的记忆，供复核
    /memory-gardener:migrate     把旧版 promote 写进 personal 目录的记忆搬到真正生效的位置
  帮助
    /memory-gardener:help [tidy|normalize|recall|capture|promote|stale|migrate]

全局记忆放在哪
  Claude Code 的 auto memory 只加载当前项目的 ~/.claude/projects/<项目>/memory/，
  没有任何「全局 memory」目录。要让一条偏好在所有项目都生效，唯一的办法是写成
  ~/.claude/rules/*.md（用户级规则，每次会话自动加载）。promote 写的就是这里。
  ~/.claude/memory/personal/ 是插件早期版本自造的落点，Claude Code 不读它；
  如果那里有旧数据，用 /memory-gardener:migrate 搬过来。

tidy 和 normalize 怎么分
  分界线是「改不改文件名」。
    tidy       认为文件名是对的，只把 frontmatter 的 name 对齐到文件名。
    normalize  认为文件名可能是旧的，先改名，再让 name/description/type/as_of 跟上。
  所以 feedback_xxx.md 这种下划线文件名，tidy 永远修不掉（会报 name 不是连字符格式），
  只有 normalize 能处理。已经是规范格式之后，日常只用 tidy。

不知道该用哪个
  记忆乱了、有报错        → tidy
  找不到以前记的东西      → recall
  想记点新东西            → capture
  文件名或字段不统一      → normalize
  同一条偏好记了好几个项目 → promote
  不确定某些记忆还准不准  → stale
  personal 目录里的记忆没生效 → migrate

第一次使用
  存量记忆先跑 /memory-gardener:normalize 看一遍计划，确认改名列表后加 --apply；
  再跑 /memory-gardener:tidy 收拾索引。之后日常维护只需要 tidy，
  新写入由自动检查兜住。格式本来就规范的目录，normalize 会直接说「无需迁移」。
```

## 场景路由

用户描述的情况与上表对不上时，按这个顺序判断：

1. **想改记忆内容** → 不是本插件的职责，直接做；改完自动检查会生效。
2. **想找记忆** → `recall`。
3. **记忆格式不一致或报错** → 先看文件名：非连字符命名（`feedback_xxx.md`）或需要补字段的执行 `normalize`；文件名已规范的，用 `tidy` 修索引。
4. **跨项目重复** → `promote`。
5. **怀疑内容过时** → `stale`。
6. **想记新东西** → `capture`。
7. **personal 目录里的记忆读完没被加载** → `migrate`。
8. 仍然判断不了 → 说明各个命令的边界，让用户自己选，不要替他选。

## 命令详情页

### tidy

```text
/memory-gardener:tidy [--scope all]

做什么
  检查并直接修掉机械问题，把改了什么逐条告诉你。会写盘。

会修
  超长的索引行、指向不存在文件的索引行、漏进索引的条目、缺 MEMORY.md、name 与文件名不一致。

不会修（会列出来让你处理）
  name 不是连字符格式、缺 as_of 或 as_of 日期非法、as_of 是未来日期、
  缺 description、description 是占位文本、type 非法、文件名前缀与 type 不一致、
  断掉的 [[链接]]、同目录内描述重复、正文为空、正文段落重复、表格结构损坏。
  这些都需要人判断，tidy 只负责报告。
  其中 name 不是连字符格式（如 feedback_xxx.md）要跑 normalize，tidy 不碰文件名。

会修
  超长 description 截到 150 字符；重复的索引行只保留第一次出现的那条。

安全
  改 MEMORY.md 或记忆文件前，都留 .bak-<时间戳> 备份。不删记忆、不合并条目、不改正文内容。
```

### normalize

```text
/memory-gardener:normalize [--scope all] [--apply]

做什么
  把旧格式的记忆迁移成统一格式：改文件名、补 frontmatter。
  默认只输出计划，看到并同意改名列表后才加 --apply。
  它是 tidy 的前置步骤：把文件名理顺之后，日常维护就只需要 tidy。

会改
  feedback_xxx.md → feedback-xxx.md；无类型前缀的文件按 frontmatter 或文件名推断；
  索引链接和正文 [[链接]] 一次性同步改好。

不会猜
  推断不出 type、缺 as_of、改名冲突、仅大小写不同的改名，都会列进「需人工确认」。
  as_of 只认 frontmatter 里已有的合法值，不从正文日期或修改时间推断。

安全
  每个被改文件单独备份为 .bak-<时间戳>。
```

### recall

```text
/memory-gardener:recall <关键词> [--all]

做什么
  在所有项目的 memory 里搜关键词，匹配名称、描述和正文。

范围
  默认：当前项目 + 全局 personal store
  --all：所有项目

提示
  关键词以 - 开头时用 -- 分隔，例如 recall -- -Xmx。
```

### capture

```text
/memory-gardener:capture <要记住的内容>

做什么
  按规范写入一条新记忆，并更新 MEMORY.md 索引。

你只需要给内容
  类型、文件名、描述、as_of 由它判断，不会让你做选择题。
  写入前会先查重；已有高度相似的条目时会提议更新原条目，这一步需要你确认。
```

### promote

```text
/memory-gardener:promote [--threshold 0.8]

做什么
  找出在 ≥2 个项目里重复出现的 feedback 记忆，建议提升为一条全局规则。

写到哪里
  ~/.claude/rules/<name>.md，只写正文，不带 memory 的 frontmatter。
  这是 Claude Code 唯一会在所有项目自动加载的目录。

注意
  只发现和提议，不自动合并、不自动删除。
  合并哪一版、要不要删原文件，都由你逐条决定。
```

### migrate

```text
/memory-gardener:migrate [--apply]

做什么
  把早期版本写进 ~/.claude/memory/personal/ 的记忆迁移到 ~/.claude/rules/。
  那批记忆从来没被 Claude Code 加载过——auto memory 只读当前项目的 memory 目录。

会迁
  type 为 user 或 feedback 的条目；project 和 reference 跳过，它们跟着具体项目走。

注意
  默认只预览，加 --apply 才执行；每个源文件删除前都备份为 .bak-<时间戳>。
```

### stale

```text
/memory-gardener:stale [--scope all] [--days 90]

做什么
  列出可能过时的记忆：project 超 90 天、reference 超 180 天。
  user 和 feedback 不检查——偏好和指导不因时间失效。

注意
  只报告，不改不删。项目可能确实停滞了，而不是记忆写错了。

前置
  只认带合法 as_of 的记忆。很多旧记忆没写 as_of 时，先跑 normalize --apply 补齐。
```

## 通用约束

- 不运行任何执行脚本，包括 tidy、normalize、stale、promote、recall、migrate
- 不读用户的记忆文件，只回答插件怎么用
- 不显示绝对路径
- 用户问的是「某条记忆该怎么写」这类格式问题，指向 `${CLAUDE_PLUGIN_ROOT}/references/canonical-form.md`，不要凭印象复述
- 需要版本号时从 `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` 读 `version`，读不到就不提
