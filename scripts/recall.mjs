#!/usr/bin/env node
import { join } from 'node:path';
import { searchMemoryDirs } from './lib/search.mjs';
import { resolveScope, personalMemoryDir, userRulesDir, hasMemoryContent } from './lib/store.mjs';

const USAGE =
  '用法：recall <关键词> [--all | --scope project|user|all] [--memory-dir <目录>] [--]';

// 默认范围是「当前项目 + 全局」。全局有两个位置：
// - ~/.claude/rules/：Claude Code 每次会话都会加载的共享规则，promote 的目标；
// - ~/.claude/memory/personal/：插件早期版本 promote 的落点，Claude Code 并不会读取，
//   但旧数据还在，保留纳入搜索，等用户迁移或自行清理。
// resolveScope 的 project 只返回项目目录，这里把全局目录显式并进来；
// 无内容时不加入，避免多查空目录。显式 --memory-dir 仍只查指定目录。
function resolveRecallDirs({ scope, memoryDir }) {
  const { dirs } = resolveScope({ scope, memoryDir });
  if (memoryDir) return dirs;
  const extras = [];
  if (scope === 'project') {
    const personal = personalMemoryDir();
    if (hasMemoryContent(personal)) extras.push(personal);
  }
  const rules = userRulesDir();
  if (hasMemoryContent(rules)) extras.push(rules);
  return [...dirs, ...extras.filter((dir) => !dirs.includes(dir))];
}

// 需要取值的选项；其余 `--xxx` 一律视为无值开关。
const VALUE_OPTS = new Set(['--scope', '--memory-dir']);

// 不能直接用 `args.find((a) => !a.startsWith('--'))`：
// 1) 关键词可能以 `-` 开头（如 `-Xmx`），不能被当成开关丢掉；
// 2) 必须先跳过选项后面的值，否则 `--memory-dir /x` 里的 `/x` 会被当成关键词。
// 这里顺序扫描：需要值的选项吃掉下一个 token；`--` 之后的 token 一律当位置参数。
function parseArgs(args) {
  const positionals = [];
  const values = new Map();
  const flags = new Set();
  let onlyPositional = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (onlyPositional) {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      onlyPositional = true;
      continue;
    }
    if (VALUE_OPTS.has(arg)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith('--')) {
        return { error: `${arg} 需要一个参数` };
      }
      values.set(arg, value);
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) {
      // 未知的长选项按无值开关处理，不吞掉后面的关键词。
      flags.add(arg);
      continue;
    }
    positionals.push(arg);
  }

  return { keyword: positionals[0], values, flags };
}

const parsed = parseArgs(process.argv.slice(2));

if (parsed.error) {
  process.stderr.write(`recall: ${parsed.error}\n${USAGE}\n`);
  process.exit(2);
}

const keyword = parsed.keyword;
if (typeof keyword !== 'string' || keyword === '') {
  process.stderr.write(`recall: 缺少关键词\n${USAGE}\n`);
  process.exit(1);
}

// `--all` 是 `--scope all` 的简写；两者同时给出且取值不同时不能静默取一个，
// 否则用户以为选了 A、实际查的是 B。
if (parsed.flags.has('--all') && parsed.values.has('--scope') && parsed.values.get('--scope') !== 'all') {
  process.stderr.write(
    `recall: --all 与 --scope ${parsed.values.get('--scope')} 冲突，请只保留一个\n${USAGE}\n`,
  );
  process.exit(2);
}
const scope = parsed.flags.has('--all') ? 'all' : (parsed.values.get('--scope') ?? 'project');
// 与 tidy / normalize / stale 一致：非法 scope 静默降级成 project 会让「所有项目」
// 之类的请求看起来生效、实际只查了当前项目，必须报错。
const SCOPES = new Set(['project', 'user', 'all']);
if (!SCOPES.has(scope)) {
  process.stderr.write(`recall: --scope 需要 project、user 或 all，收到「${scope}」\n${USAGE}\n`);
  process.exit(2);
}
const memoryDir = parsed.values.get('--memory-dir');
const dirs = resolveRecallDirs({ scope, memoryDir });

const hits = searchMemoryDirs(dirs, keyword);

if (hits.length === 0) {
  console.log(`没有找到包含「${keyword}」的记忆`);
  process.exit(0);
}

console.log(`找到 ${hits.length} 条包含「${keyword}」的记忆\n`);
for (const h of hits) {
  const tag = [h.type, h.as_of].filter(Boolean).join(' · ');
  console.log(`  ${h.name}${tag ? `  [${tag}]` : ''}`);
  console.log(`    ${h.description || '（无描述）'}`);
  console.log(`    ${join(h.dir, h.file)}`);
  for (const s of h.snippets) console.log(`    … ${s} …`);
  console.log('');
}
