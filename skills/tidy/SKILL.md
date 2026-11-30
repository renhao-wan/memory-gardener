---
name: tidy
description: 整理 memory 的格式问题。当用户说「整理记忆」「记忆有没有问题」「修一下 MEMORY.md」「memory 乱了」，或调用 /memory-gardener:tidy 时使用。直接修复机械问题并报告改动，没有预览步骤。
argument-hint: "[--scope all]"
---

# 整理 memory

执行 `${CLAUDE_PLUGIN_ROOT}/scripts/tidy.mjs`，把输出如实呈现给用户。

## 参数

| 用户说 | 脚本参数 |
|---|---|
| （无） | 无（默认整理当前工作区的 memory） |
| 「所有项目」「全部」 | `--scope all` |
| 「只要 JSON」 | `--json` |

脚本支持 `--memory-dir <目录>` 指定任意目录，仅在用户明确给出路径时使用。

## 步骤

1. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/tidy.mjs"`（按需加 `--scope all`）。
2. 把输出原样贴给用户。
3. 有「已修复 N 处」时，用一句话说明改了什么。
4. 若退出码为 1（仍有 error），列出需要人工处理的部分——这些是 tidy 刻意不自动修的（如 `name` 非 kebab、缺 `as_of`）。

## 边界

- tidy 会写盘：修改索引行和 frontmatter 的 `name`。它**不会**删除记忆文件、不会合并条目、不会判断内容过时。
- 用户想处理文件名迁移时，引导到 `normalize`；想找出过时记忆，引导到 `stale`。

不要额外复述规则，用户要的是结果。
