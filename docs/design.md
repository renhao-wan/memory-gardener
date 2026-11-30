# memory-gardener 设计

日期：2026-11-29
状态：待审阅

## 1. 问题

Claude Code 的 auto memory 是一套跨会话持久化机制：每个项目一个 memory 目录，用 `MEMORY.md` 做索引，若干记忆文件按四种类型分类。实际使用中暴露三个问题：

1. **格式不统一**。本机 16 个有内容的 memory 目录存在三套写法并存：下划线前缀（`feedback_xxx.md`）、连字符前缀（`feedback-xxx.md`）、无前缀（`xxx-status.md`）。frontmatter 字段也不一致，有的用 `metadata.node_type`，有的只有 `metadata.type`。
2. **索引超标**。`MEMORY.md` 每行应为 `- [标题](文件) — 描述` 且 ≤150 字符。cc-wrapped 项目 14 行索引中 9 行超限，最长 416 字符。
3. **存量腐坏**。project 类记忆描述工作状态，会随项目推进过时，但没有任何机制提示复核。日期信息埋在正文里（如「v0.9，11-17 重排」），机器读不出来。

## 2. 目标与非目标

### 目标

- 新写入的记忆自动符合统一格式，用户零操作。
- 提供手动入口处理存量问题。
- 跨项目检索、跨项目提炼、过时检测。

### 非目标

- 不替换 Claude Code 原生 memory 存储，只在其之上做格式治理。
- 不自动删除或合并记忆文件，这类判断需要人确认。
- 不做统计报表。
- 不审计 `CLAUDE.md`（已有官方插件覆盖）。

## 3. 核心概念：canonical form

canonical form 是本插件的中心契约，所有写入路径和检查路径都依赖它。

### frontmatter

```yaml
---
name: kebab-case-slug            # 必须等于文件名去掉 .md
description: 一行摘要             # 索引行的正文来源，≤150 字符
metadata:
  type: project                  # user | feedback | project | reference
  as_of: 2026-11-29              # 事实成立日期，project 类必需
---
```

### 索引行

```
- [标题](文件名.md) — 描述
```

整行（含前缀和链接）≤150 字符。超出的部分必须移到记忆文件正文，不在索引里展开。

### as_of 的语义

`as_of` 表示「这条记忆描述的事实，在该日期成立」。它不是文件修改时间，而是事实的观察时间。

- `project` 类：必需。工作状态会变，需要知道基线。
- `reference` 类：可选。外部系统指针相对稳定。
- `user` / `feedback` 类：不需要。偏好和指导不会因时间失效。

## 4. 原生能力的边界

实施前在 Claude Code 2.1.319 二进制中确认了以下事实，它们决定插件该做什么、不该做什么。

### 原生已有，插件不重复实现

| 能力 | 原生实现 |
|---|---|
| 单文件大小上限 | 102400 bytes，超限返回 `content_too_large` |
| 索引总大小上限 | 独立的 prompt-index cap，超限返回 `index_too_large` |
| 凭据检测 | 返回 `content_screened` |
| 写入工具 | `memory_list` / `memory_read` / `memory_write` |
| 写入接口 | `memory_write(store, path, content)`，path 形如 `/MEMORY.md` |

### 原生覆盖不到的，由插件补充

- frontmatter 字段完整性（`type`、`as_of`、`name`）
- 索引单行长度（原生只查总字节数）
- 索引与文件的对应关系（断链、孤儿）
- `[[wikilink]]` 目标存在性
- 内容时效性

### memory store 路径

| scope | 路径 |
|---|---|
| personal | `~/.claude/memory/personal/` |
| project | `~/.claude/projects/<encoded-path>/memory/` |
| team | 挂载的团队 store |

`promote` 的目标落点是 personal store。

### 写入事件的覆盖面

会话中写 memory 有两条路径：`Write`/`Edit`/`MultiEdit` 工具直接写文件，或 `memory_write` 工具写入 store。

**当前版本只覆盖前者**。`memory_write` 的 `tool_input.path` 是 store 内的相对路径（如 `/MEMORY.md`），hook stdin 里不含该 store 的根目录，无法可靠地把相对路径还原成绝对路径、再与当前项目的 memory 目录比对。宁可不提示，也不猜一个可能错的路径去误报。

因此 guard 对 `Write`/`Edit`/`MultiEdit` 生效；`memory_write` 路径暂无校验。若后续能拿到 store 根目录（原生 hook 输入扩展），再补上这条路径。此项与 README「已知限制」一致。

hook 反馈使用 `PostToolUse` 的 `additionalContext` 字段——非错误反馈，送达模型，对话不中断。不使用 exit 2。

## 5. 七个功能

### 5.1 guard（自动）

**触发**：`PostToolUse` hook，matcher 覆盖 `Write`、`Edit`、`MultiEdit`、`memory_write`。

**行为**：校验 canonical form，发现问题通过 `additionalContext` 回传给 Claude，由它当场补正。用户不介入。

**只处理 error 级问题**。风格偏好、内容重复不在这里管。

**防死循环**：按 `session_id` + 文件路径 + 规则 id 记录已提示次数，同一组合提示 2 次（`MAX_EMITS`）后静默。

**性能**：超时 5 秒；目录只 `readdir`/`stat` 取文件名列表，内容只读被写入的文件和 `MEMORY.md`，其余文件用最小的合规 stub 代替，不读盘。

### 5.2 tidy（手动）

**命令**：`/memory-gardener:tidy`、`/memory-gardener:tidy all`

**行为**：跑完整检查，直接修复机械问题，输出改动摘要。无预览阶段，无二次确认。

**改前备份**：`MEMORY.md.bak-<时间戳>`。

**可自动修**：

| 问题 | 修法 |
|---|---|
| 索引行超长 | 截断描述，保留 `- [标题](文件) — ` 结构 |
| 索引指向不存在的文件 | 移除该行 |
| 文件未收录进索引 | 追加一行 |
| `name` 与文件名不一致 | 改为文件名 |

`name` 非 kebab-case 不在 tidy 修：fixer 只改 frontmatter、不改文件名，把 `name` 转成 kebab 会立刻与文件名不一致，被 `name-mismatch` 改回去，形成死循环。文件名迁移（含索引链接同步）归 normalize。

**不自动修**：删除文件、合并条目、判断内容过时。

与 guard 的区别：tidy 能修存量，guard 只管新写入；tidy 做跨文件判断（孤儿、断链），guard 只做单文件确定性检查。

### 5.3 normalize（手动）

**命令**：`/memory-gardener:normalize`、`/memory-gardener:normalize all`

**行为**：把存量记忆迁移到 canonical form。

**处理三套旧写法**：

| 现状 | 迁移动作 |
|---|---|
| `feedback_xxx.md` 等下划线前缀 | 文件名改为连字符：`feedback_xxx.md` → `feedback-xxx.md`，同步更新索引链接，同时统一 frontmatter |
| `feedback-xxx.md` 等连字符前缀 | 保留文件名，统一 frontmatter 到 canonical form |
| `xxx-status.md` 等无前缀 | 保留文件名，从 frontmatter 的 `type` / `node_type` 或文件名前缀推断 `type` 写入 frontmatter；推断不出的列入「需人工确认」 |

文件名迁移时，索引链接必须同步改写，否则会产生断链。迁移前先扫描全目录建立旧名到新名的映射，一次性替换。

**`as_of` 推断**：优先从正文提取日期（`YYYY-MM-DD`），其次用 frontmatter 的 `modified`，都没有则留空并在报告中列出。

**`type` 推断**：从文件名前缀（`feedback_` / `feedback-` → feedback）、frontmatter 现有 `type` 或 `node_type` 取。

推断不出的项不猜，列在报告的「需人工确认」段落。

### 5.4 recall（手动）

**命令**：`/memory-gardener:recall <关键词>`

**行为**：跨 memory 目录检索，匹配 `name`、`description`、正文。

**默认范围**：当前项目 + personal store。`all` 参数扩展到全部项目目录。

**输出**：文件路径、类型、`as_of`、描述摘要、匹配片段。

canonical form 保证格式统一后，检索才可靠——这是 recall 依赖 normalize 的原因。

### 5.5 capture（手动）

**命令**：`/memory-gardener:capture <内容>`，或用户说「记住这个」时由 skill 路由。

**行为**：按 canonical form 完整写入一条记忆。

**关键设计：用户不做选择**。类型、文件名、`description` 全部由 Claude 判断，用户只提供内容。

**与 Claude 自动记录的区别**（这是 capture 不冗余的原因）：

| 环节 | Claude 自动记 | capture |
|---|---|---|
| 类型判断 | 自己判断 | 自己判断（相同） |
| 格式 | 可能不完整 | 强制 canonical form |
| 查重 | 通常不做 | 必做，走 recall 的索引扫描 |
| 更新索引 | 可能遗漏 | 必然更新 |
| 触发 | Claude 认为值得记 | 用户明确要求 |

capture 保证的是**完整性和一致性**，不是更严格的格式——格式一致性由 guard 对两条路径统一保证。

**查重流程**：扫描现有 `name` / `description`，有相似条目则提议更新现有文件而非新建，由用户确认一次——这是唯一需要用户参与的环节。

### 5.6 promote（手动）

**命令**：`/memory-gardener:promote`、`/memory-gardener:promote all`

**行为**：找出在多个项目中重复出现的 feedback 类记忆，提议提升到 personal store。

**判定**：`name` 或 `description` 的 bigram Dice 相似度取较大值超过阈值（默认 0.8），且出现在 ≥2 个项目。只用 `description` 不行——同一指导在不同项目里常被写成完全不同的措辞（实测样例仅 0.17），`name` 反而保留了共同主题词（0.81）。

**写入位置**：`~/.claude/memory/personal/`。该目录不存在时创建。

**只提议，不自动执行**。跨项目提炼涉及语义判断，需要用户逐条确认。

**合并策略**：不自动合并正文。promote 输出候选组，由用户选择保留哪一版，或让 Claude 读全部正文后生成合并稿。规则：

| 情况 | 建议动作 |
|---|---|
| 一条是另一条的超集 | 保留超集，删除子集所在项目的条目 |
| 两条互补 | Claude 读全文后写合并稿，写回 personal store |
| 两条有冲突 | 不自动处理，列出来让用户裁决 |

promote 只负责发现和提议，正文合并在用户确认后由 Claude 执行。删除原文件永远需要单独确认。

### 5.7 stale（手动）

**命令**：`/memory-gardener:stale`、`/memory-gardener:stale all`

**行为**：找出可能过时的记忆。

**规则**：

| 类型 | 检查 | 默认阈值 |
|---|---|---|
| project | `as_of` 距今超过 N 天 | 90 天 |
| reference | `as_of` 距今超过 N 天 | 180 天 |
| user / feedback | 不检查 | — |

阈值可在命令行覆盖：`--days N` 表示 project 阈值 N 天、reference 自动取 2N 天（默认 90 / 180）。

**只报告，不修改**。过时判断需要人确认：项目可能确实停滞了，而不是记忆写错了。

## 6. 功能之间的依赖

```
capture ──写入 canonical form──┐
Claude 自动写入 ────────────────┤
                                ▼
                            guard 守护
                                │
              ┌─────────────────┼─────────────────┐
              ▼                 ▼                 ▼
        normalize 修存量    recall 可检索    stale 可判断
        （依赖统一格式）    （依赖统一命名）  （依赖 as_of）
                                │
                                ▼
                             promote
                     （依赖统一命名与描述的可比性）
```

**写入时为下游负责**是贯穿设计的原则：`as_of` 让 stale 能机械判断，统一命名让 recall 能可靠检索，统一 frontmatter 让 normalize 只处理存量。

## 7. 文件结构

```
memory-gardener/
├── .claude-plugin/
│   ├── plugin.json
│   └── marketplace.json        # 本地安装入口
├── hooks/hooks.json
├── README.md                   # 安装、命令、已知限制
├── package.json                # npm test / engines
├── docs/
│   ├── design.md               # 本文档
│   └── plans/                  # 实施计划
├── scripts/
│   ├── guard.mjs              # hook 入口，只读
│   ├── tidy.mjs               # 整理入口，可写
│   ├── normalize.mjs          # 存量迁移
│   ├── recall.mjs             # 检索
│   ├── stale.mjs              # 过时检测
│   ├── promote.mjs            # 跨项目提炼
│   └── lib/
│       ├── canonical.mjs      # canonical form 定义与校验
│       ├── rules.mjs          # 规则表
│       ├── store.mjs          # store 路径解析
│       ├── fixer.mjs          # tidy 的修复函数
│       ├── normalize-plan.mjs # normalize 的改名/改写/链接同步计划
│       ├── search.mjs         # recall 的检索与片段
│       ├── similarity.mjs     # bigram Dice 与 promote 分组
│       ├── staleness.mjs      # stale 的过时判定
│       └── report.mjs         # 输出渲染
├── skills/
│   ├── tidy/SKILL.md
│   ├── normalize/SKILL.md
│   ├── recall/SKILL.md
│   ├── capture/SKILL.md
│   ├── promote/SKILL.md
│   └── stale/SKILL.md
├── references/
│   └── canonical-form.md
└── tests/
    ├── *.test.mjs
    └── fixtures/
```

### 共用层

`rules.mjs` 被 guard、tidy、normalize、stale 共用，保证同一问题在不同路径下结论一致。

`canonical.mjs` 定义 canonical form 的解析和校验，是规则的实现基础。

`store.mjs` 封装三种 store 的路径解析，所有功能通过它定位目录，不各自拼路径。

## 8. 规则表

| id | 级别 | 自动修 | 说明 |
|---|---|---|---|
| `memory-md-missing` | error | 是（创建空索引） | 记忆目录缺少 MEMORY.md 索引（目录不存在时静默跳过，不报此条） |
| `frontmatter-malformed` | error | 否 | frontmatter 用 `---` 开围栏但没有闭合行，由 `parseFrontmatter` 的 errors 产生 |
| `frontmatter-missing` | error | 否 | 缺 name/description/metadata |
| `type-invalid` | error | 否 | type 不在四类内 |
| `as-of-missing` | error | 否 | project 类缺 as_of |
| `as-of-invalid` | error | 否 | as_of 不是 YYYY-MM-DD |
| `name-mismatch` | error | 是 | name 与文件名不一致 |
| `name-not-kebab` | error | 否 | name 非 kebab-case（改名归 normalize） |
| `index-line-too-long` | error | 视情况 | 索引行 >150 字符；截断后仍能 `parseIndexLine` 回原文件名才可自动修（文件名 ≥141 字符时不可修） |
| `index-target-missing` | error | 是 | 索引指向的文件不存在 |
| `index-orphan` | warn | 视情况 | 文件未被索引收录；补出的索引行必须能被 `parseIndexLine` 解析回原文件名且不超 150 字符，否则不可自动修（文件名含 `)` 或 `](` 组合、或过长（≥141 字符）时不可自动修，需人工处理索引） |
| `wikilink-broken` | warn | 否 | `[[target]]` 不存在 |
| `duplicate-description` | info | 否 | 同目录内两条记忆的 `description` bigram Dice 相似度 ≥0.8 |
| `file-unreadable` | warn | 否 | 文件或 MEMORY.md 读取失败，已跳过该项检查（错误处理路径产生，不针对内容做判断） |

guard 只处理 error 级。tidy 处理 error + 可自动修的 warn。

## 9. 脚本接口

```
guard.mjs      # 从 stdin 读 hook JSON，无参数
tidy.mjs       [--scope project|user|all] [--json]
normalize.mjs  [--scope project|user|all] [--apply] [--json]
recall.mjs     <keyword> [--scope project|user|all]
stale.mjs      [--scope project|user|all] [--days N] [--json]
promote.mjs    [--scope project|user|all] [--threshold N] [--json]
```

`--scope` 默认 `project`（`promote` 默认 `all`）。传入非法取值时脚本报用法错误并退出 2，不静默降级。`--memory-dir <path>` 对所有脚本可用，用于测试和指定任意目录。

**tidy 与 normalize 的写入策略不同**：tidy 默认直接写（只动索引行和 frontmatter，改动可逆且局部）；normalize 默认只输出计划，必须显式传 `--apply` 才执行（涉及文件改名，失败会造成断链，值得多一道确认）。这是两者唯一的策略差异。

退出码：有 error 为 1，否则 0。

## 10. 错误处理

| 场景 | 处理 |
|---|---|
| memory 目录不存在 | 静默跳过，不报错（新项目常见） |
| `MEMORY.md` 缺失 | tidy 时创建；guard 时不处理 |
| 文件读取失败 | 跳过该文件，记入报告 |
| 备份写入失败 | 中止 tidy，不写主文件 |
| hook 超时 | 静默退出，不影响会话 |
| 编码问题 | 统一按 UTF-8 读写，保留原有换行符 |

## 11. 测试

**单元测试**：`node:test`，fixture 在临时目录中生成，不依赖真实 memory 数据。覆盖 canonical 解析、每条规则的判定、每个修复函数的输出。

**验收测试**：对 cc-wrapped 项目只读跑 `tidy --json`，人工核对报告是否覆盖已知问题（9 行超长索引、`node_type` 字段错位）。

真实数据只读，不在其上执行写操作。

## 12. 待确认

1. 插件路径 `D:\projects\plugins\claude-code\memory-gardener\`
2. 版本 `0.1.0`
3. 命令名 `tidy`（其余为 `normalize` / `recall` / `capture` / `promote` / `stale`）
4. `memory_write` 在当前会话是否启用——影响 guard 的实际覆盖面，不影响设计
