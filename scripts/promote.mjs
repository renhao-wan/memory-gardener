#!/usr/bin/env node
import { resolveScope, userRulesDir } from './lib/store.mjs';
import { findPromotionCandidates, DEFAULT_THRESHOLD } from './lib/similarity.mjs';

const USAGE =
  '用法：promote [--scope project|user|all | all] [--memory-dir <目录>] [--threshold N] [--json]';

// 与 tidy / normalize / recall / stale 一致：需要值的选项缺少值或误吞下一个选项时报错退出。
function readValue(name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    process.stderr.write(`promote: ${name} 需要一个参数\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
}

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);

// 与 stale 一致：`/memory-gardener:promote all` 由 skill 翻译成裸 `all` 或 `--scope all`，两种都认。
// promote 的意义就是跨项目发现，默认 all；但显式传了非法值不能悄悄当成 all。
const scopeArg = readValue('--scope');
const scope = scopeArg ?? 'all';
const SCOPES = new Set(['project', 'user', 'all']);
if (!SCOPES.has(scope)) {
  process.stderr.write(`promote: --scope 需要 project、user 或 all，收到「${scope}」\n${USAGE}\n`);
  process.exit(2);
}
const asJson = flag('--json');
const memoryDir = readValue('--memory-dir');
const thresholdArg = readValue('--threshold');

const THRESHOLD_RE = /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/;
let threshold = DEFAULT_THRESHOLD;
if (thresholdArg !== undefined) {
  if (!THRESHOLD_RE.test(thresholdArg)) {
    process.stderr.write(`promote: --threshold 需要 0 到 1 之间的小数，收到「${thresholdArg}」\n${USAGE}\n`);
    process.exit(2);
  }
  threshold = Number.parseFloat(thresholdArg);
}

const { dirs, kind } = resolveScope({ scope, memoryDir });
// --memory-dir 只给一个目录，跨项目无从谈起；这里仍照常运行，只是通常得到空结果。
const { groups } = findPromotionCandidates(dirs, { threshold });
// 落点是用户级规则目录，不是 memory 目录：只有 ~/.claude/rules/*.md 会被
// Claude Code 在所有项目里加载。写进任何 memory 目录都只在单个项目生效。
const target = userRulesDir();

function suggestionName(items) {
  const names = items.map((it) => it.name).sort();
  return names[0];
}

if (asJson) {
  console.log(
    JSON.stringify(
      { ok: true, scope: kind, threshold, target, groups: groups.map((g) => ({ ...g })) },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (groups.length === 0) {
  console.log('没有发现跨项目重复的 feedback 记忆');
  process.exit(0);
}

console.log(`发现 ${groups.length} 组跨项目重复的 feedback 记忆\n`);
for (const g of groups) {
  const how = g.matchedBy === 'name' ? '名称' : '描述';
  console.log(`  [${g.type}] ${how}相似度 ${g.similarity.toFixed(2)}（阈值 ${threshold}）`);
  for (const it of g.items) {
    console.log(`    ${it.name}`);
    console.log(`      ${it.dir}${process.platform === 'win32' ? '\\' : '/'}${it.file}`);
    if (it.description) console.log(`      ${it.description}`);
  }
  console.log(`  建议合并写入：${target}${process.platform === 'win32' ? '\\' : '/'}${suggestionName(g.items)}.md`);
  console.log('');
}

console.log('promote 只做发现和提议。合并正文需要逐条确认，删除原文件另需单独确认。');
