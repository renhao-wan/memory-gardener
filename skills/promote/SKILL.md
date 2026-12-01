---
name: promote
description: 找出跨项目重复的 feedback 记忆，提议提升为用户级规则（~/.claude/rules/）。当用户说「哪些记忆该放全局」「同一条记了好几遍」「提炼跨项目偏好」「该提升哪些记忆」，或调用 /memory-gardener:promote 时使用。
argument-hint: "[--threshold 0.8]"
---

# 跨项目提炼

运行 `${CLAUDE_PLUGIN_ROOT}/scripts/promote.mjs`，找出在 **≥2 个项目**里重复出现的 `feedback` 类记忆。判定用 `name` 或 `description` 的 bigram Dice 相似度取较大值，默认阈值 0.8。

## 参数

| 用户说 | 脚本参数 |
|---|---|
| （无） | 无（默认扫全部项目） |
| 「阈值严一点/松一点」 | `--threshold 0.9` / `--threshold 0.7`（取值 0–1） |
| 「只要 JSON」 | `--json` |

## 步骤

1. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/promote.mjs"`。
2. 把候选组贴给用户（每组列出各项目里的文件名、路径、描述）。
3. **逐组询问**是否合并，一次只问一组。

## 合并策略

| 情况 | 动作 |
|---|---|
| 一条是另一条的超集 | 保留超集，删除子集所在项目的条目（删除需单独确认） |
| 两条互补 | 读全文后写合并稿，写回用户级规则目录 |
| 两条有冲突 | 不自动处理，列出来让用户裁决 |

## 写入与删除

- 合并稿写入 `~/.claude/rules/<name>.md`，格式遵循 `${CLAUDE_PLUGIN_ROOT}/references/canonical-form.md`；目录不存在时创建。
- **规则文件只写正文，不要带 memory 的 frontmatter。** Claude Code 加载 `~/.claude/rules/*.md` 时会剥掉 frontmatter，写了也不会被读取，反而让规则文件和 memory 文件混淆。
- **不要写 `~/.claude/memory/personal/`。** 那个路径是插件早期版本自造的，Claude Code 的 auto memory 只加载 `~/.claude/projects/<项目>/memory/`，写进 personal 目录的偏好实际不会被任何会话读取。`migrate` 命令负责把留在那里的旧记忆搬到 `~/.claude/rules/`。
- **只提议，不自动执行**。跨项目提炼涉及语义判断，必须逐条确认。
- **删除任何原文件都必须单独、明确地确认**，promote 绝不自动删。

阈值只影响「发现」的宽严，不影响合并判断——合并哪一版永远由用户决定。
