#!/usr/bin/env node
import { findStale, DEFAULT_THRESHOLDS } from './lib/staleness.mjs';
import { resolveScope } from './lib/store.mjs';

const USAGE = '用法：stale [--scope project|user|all | all] [--memory-dir <目录>] [--days N] [--json]';

// 与 tidy / normalize / recall 一致：需要值的选项缺少值或误吞下一个选项时报错退出。
function readValue(name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    process.stderr.write(`stale: ${name} 需要一个参数\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
}

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);

// `/memory-gardener:stale all` 由 skill 翻译成裸 `all` 或 `--scope all`，两种都认。
const scope = readValue('--scope') ?? (flag('all') ? 'all' : 'project');
const SCOPES = new Set(['project', 'user', 'all']);
if (!SCOPES.has(scope)) {
  process.stderr.write(`stale: --scope 需要 project、user 或 all，收到「${scope}」\n${USAGE}\n`);
  process.exit(2);
}
const asJson = flag('--json');
const memoryDir = readValue('--memory-dir');
const daysOverride = readValue('--days');

const DAYS_RE = /^\d+$/;

// `--days N` 同时按比例调整两档阈值：reference 保持 project 的 2 倍（默认 90 / 180）。
// 这样语义统一——用户说「30 天」指的是「30 天以上的 project 和 60 天以上的 reference」。
const thresholds = { ...DEFAULT_THRESHOLDS };
if (daysOverride !== undefined) {
  if (!DAYS_RE.test(daysOverride) || Number.parseInt(daysOverride, 10) <= 0) {
    process.stderr.write(`stale: --days 需要一个正整数，收到「${daysOverride}」\n${USAGE}\n`);
    process.exit(2);
  }
  const project = Number.parseInt(daysOverride, 10);
  thresholds.project = project;
  thresholds.reference = project * 2;
}

const { dirs } = resolveScope({ scope, memoryDir });
const entries = findStale(dirs, { thresholds });

if (asJson) {
  console.log(JSON.stringify({ ok: entries.length === 0, entries }, null, 2));
  process.exit(0);
}

if (entries.length === 0) {
  console.log('没有发现过时记忆');
  process.exit(0);
}

console.log(`发现 ${entries.length} 条可能过时的记忆\n`);
for (const e of entries) {
  console.log(`  ${e.name}  [${e.type} · ${e.as_of} · 已 ${e.days} 天]`);
  console.log(`    ${e.dir}/${e.file}`);
}
console.log('\n过时判断需要人确认：项目可能确实停滞了，而不是记忆写错了。');
