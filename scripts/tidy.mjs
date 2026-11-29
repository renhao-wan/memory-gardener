#!/usr/bin/env node
import { statSync } from 'node:fs';
import { collectFindings, summarize } from './lib/rules.mjs';
import { applyFixes } from './lib/fixer.mjs';
import { resolveScope } from './lib/store.mjs';
import { renderText, renderJson } from './lib/report.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

// `/memory-gardener:tidy all` 由 skill 翻译成裸 `all` 或 `--scope all`，两种都认。
const scope = opt('--scope') ?? (flag('all') ? 'all' : 'project');
const asJson = flag('--json');
const memoryDir = opt('--memory-dir');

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
  let changes = [];
  let failure = null;

  try {
    ({ changes } = applyFixes(dir, findings));
  } catch (err) {
    // design.md 第 10 节：备份失败即中止该目录，不写主文件。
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
