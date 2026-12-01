# Canonical memory form

memory-gardener 认定的唯一合规格式。guard、tidy、normalize、stale、recall 都以它为准。

这里说的是 **auto memory** 文件（`~/.claude/projects/<项目>/memory/`）。跨项目共享的偏好不放在 memory 里，而是写成用户级规则 `~/.claude/rules/*.md`——那份文件只有正文，没有下面的 frontmatter（Claude Code 加载规则时会剥掉 frontmatter），由 `promote` 和 `migrate` 负责写入。

## 文件命名

kebab-case，与 frontmatter 的 `name` 完全一致。合法形态是小写字母数字、单词间单个连字符、首尾无连字符（正则 `^[a-z0-9]+(-[a-z0-9]+)*$`）。

```
feedback-git-prefer-merge.md   name: feedback-git-prefer-merge
project-build-jdk21.md         name: project-build-jdk21
```

## frontmatter

```yaml
---
name: kebab-case-slug
description: 一行摘要，≤150 字符
metadata:
  type: project
  as_of: 2026-11-29
---
```

四个顶层键：`name`、`description`、`metadata`，以及 `metadata` 下的 `type` / `as_of`。这四项是插件改写的目标；其它字段（`originSessionId`、`modified`、`node_type` 等）原样保留。

`description` 上限 150 字符，与索引行同口径。`（待补充描述）` 是补索引时的兜底占位，不应留在文件里。

## 四种类型

| type | 用途 | as_of |
|---|---|---|
| user | 用户角色、偏好、知识背景 | 不需要 |
| feedback | 对工作方式的指导 | 不需要 |
| project | 进行中的工作、目标、决策 | **必需** |
| reference | 外部系统指针 | 可选 |

`as_of` 表示「这条记忆描述的事实，在该日期成立」，格式 `YYYY-MM-DD`。它不是文件修改时间，而是事实的观察时间。project 类描述的工作状态会变，所以必需；user / feedback 类的偏好和指导不因时间失效，所以不需要。写未来日期没有意义——「这条事实在明年成立」现在无从知道，多半是年份写错。

## 正文

正文没有硬性格式，但有三条会损伤可读性的问题会被指出：

- **正文为空**：只有 frontmatter 和描述，recall 命中它却搜不出任何内容。
- **段落重复**：同一篇里两段高度相似（≥30 字符、bigram Dice ≥0.85），是真实的 token 浪费——每次被 recall 都付一遍。
- **表格结构损坏**：连续 `|` 行的列数与表头不一致，或缺分隔行（`|---|---|`）。只报结构坏，不管空格对齐——模型读表不依赖视觉对齐。

代码块里的内容不参与这三项检查。

## 索引行

```
- [标题](文件名.md) — 描述
```

整行（含前缀和链接）≤150 字符，超出的部分必须移到记忆文件正文，不在索引里展开。

## 写入时该注意什么

- 文件名与 `name` 必须一致，改一个就改另一个。
- 文件名带类型前缀时，前缀要和 `metadata.type` 一致（`feedback-xxx.md` 配 `type: feedback`）。
- project 类型落盘时就带上 `as_of`，否则 `stale` 无从判断、`tidy` 会报 `as-of-missing`。
- 索引行必须在同一轮写入里补上，否则会产生 `index-orphan`；一个文件只收录一次。
- 引用的 `[[wikilink]]` 目标文件名必须真实存在，否则 `wikilink-broken`。
