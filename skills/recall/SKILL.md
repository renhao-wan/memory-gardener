---
name: recall
description: 跨 memory 目录检索旧记忆。当用户说「找一下之前的记忆」「哪个项目记过 X」「回忆一下 X」「以前是不是记过」，或调用 /memory-gardener:recall 时使用。
argument-hint: "<关键词> [--all]"
---

# 检索记忆

运行 `${CLAUDE_PLUGIN_ROOT}/scripts/recall.mjs`，匹配 `name`、`description` 和正文。

## 参数

| 用户说 | 脚本参数 |
|---|---|
| （给关键词） | `<关键词>`（默认范围：当前项目 + 全局规则 + 旧 personal 目录） |
| 「所有项目」「全部项目」 | 加 `--all` |
| 「个人信息」「全局记忆」 | 加 `--scope user` |

默认范围里的「全局」指 `~/.claude/rules/`（promote 的落点，Claude Code 每次会话都会加载）和 `~/.claude/memory/personal/`（插件早期版本的旧落点，Claude Code 不读，但旧数据仍在这里，所以保留搜索）。

关键词可能以 `-` 开头（如 `-Xmx`），此时用 `--` 分隔：`recall.mjs -- -Xmx`。

## 步骤

1. 从用户输入提取关键词（去掉「帮我找」「之前」这类无信息量的词）。
2. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/recall.mjs" <关键词>`（按需加 `--all`）。
3. 把命中整理成列表：名称、类型、`as_of`、描述、路径。
4. 如果命中的记忆正文对回答用户当前问题有用，读那个文件再回答，不要只报文件名。

无命中时直接说「没有找到」，不要编造。脚本退出码 0 表示查询正常完成（含无命中）。
