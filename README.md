# memory-gardener

让 Claude Code 的 auto memory 始终保持规范，并且**不需要你记得去整理它**。

Claude Code 的 auto memory 是 `~/.claude/projects/<编码路径>/memory/` 下的一个 `MEMORY.md` 索引加若干记忆文件。用久了容易出现：frontmatter 写法不统一、索引行超长、文件名迁移后索引断链、项目状态类记忆过时却没人复核。这个插件不替换原生存储，只在它之上做格式治理。

## 自动：装好即生效

Claude 写 memory 时，`PostToolUse` hook 会检查格式，发现问题通过 `additionalContext` 直接回传给 Claude，由它当场补正，你不需要做任何事。

检查项：frontmatter 完整性（`name` / `description` / `metadata.type`）、`type` 是否四选一、project 类是否有合法的 `as_of`、`name` 是否等于文件名且为 kebab-case、索引行是否超 150 字符、索引断链与孤儿、`[[wikilink]]` 目标是否存在。

同一会话内同一文件的同一问题提示超过 2 次后自动静默，避免反复刷屏。

## 手动

| 命令 | 做什么 |
|---|---|
| `/memory-gardener:tidy` | 直接修复机械问题并报告改动，无预览 |
| `/memory-gardener:normalize` | 把存量迁移到统一格式（默认只出计划，加 apply 执行） |
| `/memory-gardener:recall <关键词>` | 跨 memory 目录检索（默认当前项目 + personal store） |
| `/memory-gardener:capture <内容>` | 按规范录入一条记忆（类型/文件名由 Claude 判断，你不做选择题） |
| `/memory-gardener:promote` | 找出跨项目重复的 feedback，提议提升为全局 |
| `/memory-gardener:stale` | 找出可能过时的 project / reference 记忆 |

命令后面可以接自然语言参数，skill 会翻译成脚本参数，例如「所有项目」→ `--scope all`。

## 格式约定

见 [`references/canonical-form.md`](references/canonical-form.md)。四种类型 `user` / `feedback` / `project` / `reference`，project 类必须有 `as_of`，索引行整行 ≤150 字符。

## 数据安全

- `tidy` 改前给 `MEMORY.md` 留 `.bak-<时间戳>` 备份，只修可机械修复的问题，不删文件、不合并、不判断过时。
- `normalize` 默认 dry-run，`--apply` 才动磁盘；每个被改文件都留 `.bak-<时间戳>`；改名与索引/链接同步在一次操作里完成。
- `promote` 只提议。**删除任何原文件都需要单独确认。**
- `stale` 只报告，不修改。

## 已知限制

- `memory_write` 工具路径下 guard 不生效。该工具的 `path` 是 store 内相对路径，hook stdin 不含 store 根目录，无法可靠转成绝对路径与 memory 目录比对。宁可不提示，也不猜一个可能错的路径。用 `Write` / `Edit` 写文件时 guard 正常工作。
- memory 目录约定为**扁平结构**，子目录里的文件不参与检查。
- `stale` 只能看到带合法 `as_of` 的记忆；存量记忆缺 `as_of` 时先跑 `normalize --apply` 补齐。

## 开发

```bash
npm test          # 等价于 node --test tests/
```

零外部依赖，Node.js ≥ 20。真实 memory 数据只读：测试全部在临时目录里生成 fixture，不对真实数据执行写操作。

## 安装

插件目录即插件本体。本地安装或在 marketplace 里引用这个目录即可；`hooks/hooks.json` 会在安装后自动注册 guard。
