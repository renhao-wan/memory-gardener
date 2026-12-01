---
name: normalize
description: 把存量 memory 迁移到统一格式。当用户说「统一记忆格式」「迁移旧记忆」「一堆下划线命名的记忆」「文件名不规范」，或调用 /memory-gardener:normalize 时使用。默认只输出计划，加 apply 才真正执行。
argument-hint: "[--scope all] [--apply]"
---

# 迁移存量记忆

normalize 会改文件名并同步索引链接，失败会留下断链，因此**默认只出计划，必须显式 `--apply` 才落盘**。

## 参数

| 用户说 | 脚本参数 |
|---|---|
| （无） | 无（只出计划） |
| 「执行」「应用」「改吧」 | `--apply` |
| 「所有项目」 | `--scope all` |

## 步骤

1. 先跑计划：`node "${CLAUDE_PLUGIN_ROOT}/scripts/normalize.mjs"`（按需加 `--scope all`）。
2. 把计划贴给用户，重点标出**改名列表**（`旧名 → 新名`）和**需人工确认**段落。
3. 用户确认执行后，加 `--apply` 再跑一次。
4. 报告实际改动数与仍然 unresolved 的条目。

## 必须向用户讲清楚的

- normalize 是**一次性迁移**，不是日常维护命令。它的立场是「文件名可能是旧的」，所以会改文件名；文件名都规范之后，日常维护用 `tidy`。用户若只是问「记忆有没有问题」，先跑 `tidy`，它会报出需要 normalize 的项。
- 改名会同时改写 `MEMORY.md` 的索引链接和正文里的 `[[wikilink]]`，一次完成。
- 三类文件名会被迁移：`feedback_xxx.md` → `feedback-xxx.md`；`feedback-xxx.md` 保留文件名只统一 frontmatter；`xxx-status.md` 等无前缀文件从 frontmatter 的 `type` / `node_type` 或文件名前缀推断 type 后写入 frontmatter，推断不出的进「需人工确认」。
- 计划里会逐条列出每个文件将被写入的 `as_of`。用户加 `--apply` 前把这一段贴出来，因为它直接影响 `stale` 的判断。
- 推断不出的项（`type` 无法判定、缺 `as_of`、改名目标冲突、纯大小写改名）不会猜，列进「需人工确认」。`as_of` 只认 frontmatter 里已有的合法值，不从正文日期或 `modified` 推断——正文里的日期常常是截止日期，`modified` 是修改时间，都不是「事实哪天成立」。
- 执行前每个被改文件都会留一份 `.bak-<时间戳>` 备份。

不要在用户没看到改名列表前就加 `--apply`。
