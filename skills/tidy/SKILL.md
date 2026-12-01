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
5. 出现 `name-not-kebab`（文件名不是连字符格式，如 `feedback_xxx.md`）时，明确告诉用户：这条 tidy 修不了，要跑 `normalize`。tidy 只把 frontmatter 的 `name` 对齐到文件名，从不改文件名；而这类文件名本身不合规，只有 `normalize` 会把文件改名并同步链接。

## 正文类问题怎么解释

以下几项 tidy 会报但**不自动修**，因为它们涉及内容判断：

- `body-duplicate-paragraph`：同一篇里两段高度相似。告诉用户在对话里让 Claude 读那段，给出精简版、经用户确认后再改。不要自行改写正文。
- `body-empty`：正文为空，需要补内容。
- `table-malformed`：表格列数与表头不一致或缺分隔行，让用户自己修或征得同意后改。
- `description-placeholder`：描述还是占位文本，需要补一句真实摘要。
- `type-prefix-mismatch`：文件名前缀和 `type` 打架，问用户改哪边，不要替他选。

自动修的只有两项：`description-too-long`（截到 150）和 `index-duplicate`（删掉后出现的重复索引行），改前都会备份。

## 边界

- tidy 会写盘：修改索引行和 frontmatter 的 `name`。它**不会**删除记忆文件、不会合并条目、不会判断内容过时。
- tidy 与 normalize 不是平级的两套修复：**tidy 的立场是「文件名是对的」**，所以 name 不一致时改 name 去迁就文件名；**normalize 的立场是「文件名可能是旧的」**，先改名再让 frontmatter 跟上。已经是规范格式的记忆，daily 维护只用 tidy。
- 用户想处理文件名迁移时，引导到 `normalize`；想找出过时记忆，引导到 `stale`。

不要额外复述规则，用户要的是结果。
