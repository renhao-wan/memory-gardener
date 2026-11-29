#!/usr/bin/env node
import { statSync } from 'node:fs';
import { collectFindings, summarize } from './lib/rules.mjs';
import { applyFixes } from './lib/fixer.mjs';
import { resolveScope } from './lib/store.mjs';
import { renderText, renderJson } from './lib/report.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);

const USAGE = '用法：tidy [--scope project|user|all | all] [--memory-dir <目录>] [--json]';

// M-5：`--memory-dir` 缺值或误吞下一个选项时必须报错退出，不能静默当成成功。
function readMemoryDir() {
  const i = args.indexOf('--memory-dir');
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    process.stderr.write(`tidy: --memory-dir 需要一个目录参数\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
}

// 与 --memory-dir 同理：缺值、误吞下一个选项、或给了非法取值都报错退出。
// 否则 `--scope --json` 会把 `--json` 当成 scope 值，静默落到 project，用户以为生效了。
const SCOPES = new Set(['project', 'user', 'all']);
function readScope() {
  const i = args.indexOf('--scope');
  if (i === -1) return flag('all') ? 'all' : 'project';
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--') || !SCOPES.has(value)) {
    process.stderr.write(`tidy: --scope 需要 project、user 或 all\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
}

// `/memory-gardener:tidy all` 由 skill 翻译成裸 `all` 或 `--scope all`，两种都认。
const scope = readScope();
const asJson = flag('--json');
const memoryDir = readMemoryDir();

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// resolveScope 对显式 --memory-dir 不做存在性检查，这里统一兜住：
// design.md 第 10 节要求 memory 目录不存在时静默跳过。
const { dirs } = resolveScope({ scope, memoryDir });
const targets = dirs.filter(isDirectory);

if (targets.length === 0) {
  console.log(asJson ? renderJson([]) : '没有找到需要整理的 memory 目录');
  process.exit(0);
}

const results = [];

for (const dir of targets) {
  const findings = collectFindings(dir);
  const summary = summarize(findings);
  // I-3：changes 在 try 外声明，失败时 applyFixes 已把落盘改动挂在 err.changes 上。
  let changes = [];
  let failure = null;

  try {
    ({ changes } = applyFixes(dir, findings));
  } catch (err) {
    // design.md 第 10 节：备份失败即中止该目录，不写主文件。
    changes = err?.changes ?? [];
    failure = err?.message ?? String(err);
  }

  const afterFindings = failure ? findings : collectFindings(dir);
  results.push({
    dir,
    findings,
    summary,
    changes,
    after: summarize(afterFindings),
    ...(failure ? { error: failure } : {}),
  });
}

console.log(asJson ? renderJson(results) : renderText(results));

const clean = results.every((r) => !r.error && r.after.error === 0);
process.exit(clean ? 0 : 1);
