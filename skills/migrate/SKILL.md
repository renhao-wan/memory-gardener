---
name: migrate
description: 把早期版本写进 ~/.claude/memory/personal/ 的记忆迁移到用户级规则目录 ~/.claude/rules/，让它们真正被 Claude Code 在每个项目加载。当用户说「迁移全局记忆」「promote 写的记忆读不到」「personal 目录里的记忆怎么办」，或调用 /memory-gardener:migrate 时使用。
argument-hint: "[--apply]"
---

# 迁移全局记忆

插件早期版本把 promote 提炼的偏好写进 `~/.claude/memory/personal/`，但 Claude Code 的 auto memory **只加载** `~/.claude/projects/<项目>/memory/`，这个目录它从不读取。结果就是：提炼出来的记忆写进去了，却没有任何会话能看到。

`migrate` 把这些记忆搬到真正生效的位置：`~/.claude/rules/`——Claude Code 每次会话都会加载的用户级规则目录。

## 参数

| 用户说 | 脚本参数 |
|---|---|
| （无） | 无（预览，只看不改） |
| 「迁移吧」「确认执行」 | `--apply` |
| 「只看 JSON」 | `--json` |

## 步骤

1. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/migrate.mjs"`，把预览结果贴给用户。
2. 说明哪些会迁移、哪些会被跳过、原因是什么。
3. 用户确认后，运行 `--apply`。

## 会迁移什么

| 情况 | 处理 |
|---|---|
| `type: user` / `type: feedback` | 迁移。这两类在所有项目都成立 |
| `type: project` / `type: reference` | 跳过。项目进展和外部指针跟着某个仓库走，搬成全局规则会把项目私有信息灌进每个会话 |
| 缺 `metadata.type` | 跳过，让用户判断 |
| 目标位置已有相同内容 | 只移除源文件 |
| 目标位置已有不同内容 | 跳过，需人工合并 |

## 写入规则

- 迁移后的文件在 `~/.claude/rules/` 下，**只保留正文**，不带 memory 的 frontmatter——Claude Code 加载规则时会剥掉 frontmatter。
- 每个源文件在删除前都备份为 `.bak-<时间戳>`，和源文件放在同一目录。
- 源目录里所有记忆都迁走后，`MEMORY.md` 索引一并备份并移除；仍有跳过的文件时保留。
- **迁移不会自动删除备份**，确认无误后由用户自行清理。

## 与其他命令的关系

- **promote**：发现跨项目重复的 feedback 并写入 `~/.claude/rules/`。迁移完成之后，promote 的结果不会再落进 personal 目录。
- **recall**：默认范围已包含 `~/.claude/rules/`，迁移后的规则能够被搜到；personal 目录的旧数据也仍然能搜到，直到迁移或手工清理。
- **tidy / normalize**：不处理规则目录。规则文件不是 memory 文件，没有索引和 frontmatter。
