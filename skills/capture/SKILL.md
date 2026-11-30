---
name: capture
description: 把用户明确要求记住的内容按规范写入 memory。当用户说「记住这个」「记一下」「别忘了」「存到记忆里」，或调用 /memory-gardener:capture 时使用。
argument-hint: "<要记住的内容>"
---

# 录入记忆

用户只提供**内容**。类型、文件名、描述、`as_of` 全部由你判断——**不要让用户做选择题**。如果让用户自己挑类型和文件名，capture 就和 Claude 平时顺手记一笔没有区别了，它存在的意义正是「同一套判断 + 强制完整格式 + 必查重 + 必更新索引」。

## 判断顺序

1. **type**：
   - 讲用户是谁、偏好、知识背景 → `user`
   - 讲该怎么做、工作方式上的指导 → `feedback`
   - 讲正在做的事、目标、决策、当前状态 → `project`
   - 指向外部系统、文档、地址 → `reference`
2. **文件名**：kebab-case，带类型前缀，如 `feedback-git-prefer-merge`、`project-build-jdk21`。`name` 必须等于文件名去掉 `.md`。
3. **description**：一句话摘要，≤150 字符。
4. **as_of**：`project` 类型必需，用今天日期（`YYYY-MM-DD`）；`reference` 可选；`user` / `feedback` 不需要。

## 查重（必做）

写入前先检索：

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/recall.mjs" <关键词> --all
```

- 有高度相似的条目 → 提议**更新现有文件**而不是新建，把新信息并进去。
- 只有这一步需要用户点头确认。用户同意后更新原文件与它的索引行。

## 写入

1. 按 `${CLAUDE_PLUGIN_ROOT}/references/canonical-form.md` 的格式写记忆文件。
2. 在同一轮里更新 `MEMORY.md`：索引行格式 `- [标题](文件名.md) — 描述`，整行 ≤150 字符。
3. 若是 `project` 类型，务必带上合法的 `as_of`，否则 `stale` 无法判断时效、`tidy` 会报错。

写完不需要再跑 tidy 验证——guard hook 会在写入后自动检查。若发现漏了索引或字段，当场补上。
