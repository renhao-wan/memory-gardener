---
name: stale
description: 找出可能过时的 project 和 reference 记忆。当用户说「哪些记忆过时了」「该复核哪些记忆」「记忆该更新了吗」「有没有失效的记忆」，或调用 /memory-gardener:stale 时使用。
argument-hint: "[--scope all] [--days 90]"
---

# 过时检测

运行 `${CLAUDE_PLUGIN_ROOT}/scripts/stale.mjs`。判定依据是 `as_of` 距今天数超过阈值：`project` 默认 90 天，`reference` 默认 180 天。`user` / `feedback` 不检查——偏好和指导不因时间失效。

## 参数

| 用户说 | 脚本参数 |
|---|---|
| （无） | 无（当前项目） |
| 「所有项目」 | `--scope all` |
| 「用 N 天做阈值」 | `--days N`（reference 自动取 2N） |
| 「只要 JSON」 | `--json` |

## 步骤

1. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/stale.mjs"`（按需加 `--scope all` 或 `--days N`）。
2. 把结果贴给用户，按「已过时天数」从多到少。
3. 用户要求复核某条时，读那个文件，对比当前项目实际状态，再给建议。

## 重要

**只报告，不修改**。过时判断需要人确认：项目可能确实停滞了，而不是记忆写错了。不要自作主张改 `as_of` 或删除文件。

## 前置条件

`stale` 只能检查**带合法 `as_of`** 的记忆。如果项目里大量 `project` 类记忆缺 `as_of`，先引导用户跑 `normalize` 补齐（`--apply`），否则它们不会出现在结果里。
