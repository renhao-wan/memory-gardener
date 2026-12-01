# memory-gardener

让 Claude Code 的 auto memory 保持整洁，而你不用记得去整理它。

## 它解决什么问题

Claude Code 会把记住的东西写进 `~/.claude/projects/<项目路径>/memory/`：一个 `MEMORY.md` 索引，加若干条记忆文件。用得久了会这样：

- 每条记忆的写法都不一样，字段有的有有的没有；
- `MEMORY.md` 里的索引行越来越长，一眼看不完；
- 文件改过名，索引里的链接就断了；
- 三个月前记的「项目进展」早就过时了，没人提醒你。

这个插件不替换 Claude Code 原来的记忆机制，只在它上面做整理。

## 安装

要求：Node.js 20 或更高版本，无其他依赖。

### 从 GitHub 安装（推荐）

在 Claude Code 里依次执行：

```
/plugin marketplace add renhao-wan/memory-gardener
/plugin install memory-gardener@memory-gardener-marketplace
```

安装后重启会话，或运行 `/reload-plugins`，hook 与命令才会生效。

### 本地目录试用

如果已经 clone 了仓库，或者正在修改插件本身：

```bash
claude --plugin-dir "/path/to/memory-gardener"
```

这种方式不需要 marketplace，但每次启动都要带 `--plugin-dir`。

### 确认装好了

新开会话，输入：

```
/memory-gardener:help
```

能看到七条命令的说明，就说明安装成功。

## 自动：装好就管用

Claude 每次写记忆，插件都会当场检查一遍格式。有问题直接告诉 Claude，让它自己补正——你什么都不用做。

检查的内容：

- 记忆文件必须有 `name`、`description`、`metadata.type` 三个字段；
- `type` 只能是 `user` / `feedback` / `project` / `reference` 之一；
- 文件名带类型前缀时（如 `feedback-xxx.md`），前缀要和 `type` 一致；
- `project` 类的记忆必须写 `as_of`（即这条事实是哪天成立的），且不能是未来日期；
- `description` 不超过 150 字，也不能是 `（待补充描述）` 这种占位；
- `name` 要和文件名一致，且用连字符命名（如 `feedback-git-prefer-merge`）；
- `MEMORY.md` 的索引行不超过 150 字；同一个文件只收录一次；
- 索引里的链接要指向真实存在的文件，反过来每个文件也要出现在索引里；
- 正文里 `[[链接]]` 指向的文件要存在；
- 正文不能是空的；同一篇里不能出现两段高度重复的话；
- 表格的列数要和表头一致，且不能缺分隔行。

写了新记忆却忘了更新 `MEMORY.md` 这种最常见的疏漏也会被当场指出——这是索引检查里最容易漏掉的一环。

同一个问题提示两次后就不再重复打扰你。

正文重复、空正文、表格损坏、占位描述这几项只在 `tidy` 里报告，不会在写入时打断你——它们不影响格式正确性，属于「读起来冗余」，更适合攒着一起整理。

## 手动：七个命令

直接在对话框里说人话也行，比如「整理一下记忆」「哪些记忆过时了」。

| 命令 | 做什么 |
|---|---|
| `/memory-gardener:tidy` | 检查并直接修掉能机械修复的问题，把改了什么告诉你 |
| `/memory-gardener:normalize` | 把旧的记忆文件迁移成统一格式；默认只给方案，你同意后才动手 |
| `/memory-gardener:recall <关键词>` | 在当前项目和全局记忆里搜 |
| `/memory-gardener:capture <内容>` | 按规范记下一条新记忆，类型和文件名由 Claude 判断 |
| `/memory-gardener:promote` | 找出在好几个项目里重复出现的偏好，写成一条全局规则 |
| `/memory-gardener:migrate` | 把旧版 promote 写错位置的记忆搬到 `~/.claude/rules/` |
| `/memory-gardener:stale` | 列出可能已经过时的记忆，供你复核 |
| `/memory-gardener:help [命令名]` | 列出命令和适用场景；带上命令名看详情 |

命令后面可以接自然语言，例如「所有项目」会被翻译成跨项目范围。

### 全局记忆放在哪

Claude Code 的 auto memory **只有项目级**：它只加载 `~/.claude/projects/<项目>/memory/`，没有任何「全局 memory」目录。要让一条偏好在所有项目都生效，唯一的位置是 `~/.claude/rules/*.md`——用户级规则，每次会话自动加载。

`promote` 写的就是那里，文件里只放正文，不放 memory 的 frontmatter（规则文件在加载时 frontmatter 会被剥掉）。早期版本误把提炼结果写进 `~/.claude/memory/personal/`，那个目录 Claude Code 从不读取；`/memory-gardener:migrate` 负责把旧数据搬过来。

`tidy` 和 `normalize` 的分界线是**改不改文件名**：`tidy` 认为文件名是对的，只把 frontmatter 的 `name` 对齐到文件名；`normalize` 认为文件名可能是旧的，先改名再让字段跟上。所以像 `feedback_xxx.md` 这种下划线命名的文件，`tidy` 永远修不掉，只有 `normalize` 能处理。文件名已经是规范格式之后，日常维护只用 `tidy` 就够了。

不知道用哪个，先跑 `/memory-gardener:help`，它会列出场景和对应命令。

## 数据安全

你的记忆数据很贵重，所以这个插件在所有环节都偏保守：

- 改 `MEMORY.md` 之前先留一份 `.bak-<时间戳>` 备份；
- `tidy` 改写记忆文件本身（比如修正 `name`）之前，同样单独备份；
- `normalize` 默认只看不改，加 `--apply` 才真正动手，而且每个被改的文件都单独备份；
- 改名时，索引链接和正文里的 `[[链接]]` 会一次性同步改好，不会留下断链；
- 任何时候都不会删你的记忆，也不会自动合并两条记忆——这些判断只交给你；`migrate` 搬走源文件前必定先备份；
- `stale` 只列出来，不改不删。

`normalize` 只使用记忆里已经写好的 `as_of`，不会从正文或修改时间里猜——事实是哪天成立，只有你知道。

## 已知限制

- Claude 用内部的 `memory_write` 工具写记忆时，自动检查不会生效（这个工具给的路径信息不足以定位到文件）。用普通写文件的方式写入时检查正常。
- 记忆目录按单层结构处理，子目录里的文件不检查。正文里指向子目录的 `[[链接]]` 不会因为本层有同名文件就被放过，会按断链提示。
- `stale` 只能判断写了 `as_of` 的记忆。旧记忆缺 `as_of` 时，`normalize` 会把它们列进「需人工确认」，需要你手动补——这类日期不该由工具猜。

## 格式说明

完整的格式约定见 [`references/canonical-form.md`](references/canonical-form.md)。
