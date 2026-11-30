#!/usr/bin/env node
import { statSync } from 'node:fs';
import { planNormalize, applyNormalizePlan } from './lib/normalize-plan.mjs';
import { resolveScope } from './lib/store.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);

const USAGE =
  '用法：normalize [--scope project|user|all | all] [--memory-dir <目录>] [--apply] [--json]';

// 与 tidy 一致：--memory-dir 缺值或误吞下一个选项时报错退出，不静默成功。
function readMemoryDir() {
  const i = args.indexOf('--memory-dir');
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    process.stderr.write(`normalize: --memory-dir 需要一个目录参数\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
}

// 与 tidy 一致：--scope 缺值、误吞下一个选项或取值非法时报错退出。
const SCOPES = new Set(['project', 'user', 'all']);
function readScope() {
  const i = args.indexOf('--scope');
  if (i === -1) return flag('all') ? 'all' : 'project';
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--') || !SCOPES.has(value)) {
    process.stderr.write(`normalize: --scope 需要 project、user 或 all\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
}

const scope = readScope();
const apply = flag('--apply');
const asJson = flag('--json');
const memoryDir = readMemoryDir();

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// memory 目录不存在时静默跳过。
const { dirs } = resolveScope({ scope, memoryDir });
const targets = dirs.filter(isDirectory);

const output = [];

for (const dir of targets) {
  const plan = planNormalize(dir);
  // 默认只出计划；只有 --apply 才落盘。改名会造成断链，值得多一道确认。
  let changes = [];
  let error = null;
  let afterPlan = null;
  if (apply) {
    try {
      ({ changes } = applyNormalizePlan(dir, plan));
    } catch (err) {
      changes = err?.changes ?? [];
      error = err?.message ?? String(err);
    }
    // 与 tidy 的 after 语义一致：ok 应反映执行后的状态，而不是执行前的待办。
    // 否则 `--apply` 成功清空所有待办后，ok 仍是 false，调用方会误判失败。
    if (!error) afterPlan = planNormalize(dir);
  }
  output.push({ dir, plan, afterPlan, changes, ...(error ? { error } : {}) });
}

const pending = (plan) =>
  plan.renames.length + plan.frontmatterFixes.filter((f) => f.needsRewrite).length;

if (asJson) {
  console.log(
    JSON.stringify(
      {
        applied: apply,
        // 未 --apply 时看计划（有待办即 false），--apply 后改看执行结果。
        ok: output.every((o) => {
          const p = o.afterPlan ?? o.plan;
          return !o.error && pending(p) === 0 && p.unresolved.length === 0;
        }),
        output,
      },
      null,
      2,
    ),
  );
} else if (targets.length === 0) {
  console.log('没有找到需要迁移的 memory 目录');
} else {
  const lines = [];
  for (const { dir, plan, afterPlan, changes, error } of output) {
    lines.push(`memory-gardener normalize  ${dir}`);
    if (error) lines.push(`  写入失败，已中止：${error}`);

    const rewrites = plan.frontmatterFixes.filter((f) => f.needsRewrite);
    if (plan.renames.length === 0 && rewrites.length === 0) {
      lines.push('  无需迁移');
    } else {
      for (const r of plan.renames) lines.push(`  改名  ${r.from} → ${r.to}`);
      if (rewrites.length > 0) {
        lines.push(`  统一 frontmatter  ${rewrites.length} 个文件`);
        // as_of 会被写入文件并影响 stale 判断，用户加 --apply 前必须看到具体值。
        // 只列出会带 as_of 的条目；没有 as_of 的在下方「需人工确认」里单独说明。
        for (const f of rewrites) {
          if (f.as_of) lines.push(`    ${f.file}  as_of ${f.as_of}`);
        }
        const missing = rewrites.filter((f) => !f.as_of && (f.type === 'project' || f.type === 'reference'));
        for (const f of missing) lines.push(`    ${f.file}  as_of 无（${f.type} 类型）`);
      }
    }
    if (plan.unresolved.length > 0) {
      lines.push('  需人工确认：');
      for (const u of plan.unresolved) lines.push(`    ${u.file} — ${u.reason}`);
    }
    if (apply) {
      lines.push(`  已执行 ${changes.length} 处改动`);
      for (const c of changes) {
        lines.push(`    ${c.rule}  ${c.file}${c.after ? ` → ${c.after}` : ''}`);
      }
      // 执行后仍有待办（改名失败、目标被占用等），如实说明，不能只说「已执行」。
      const left = afterPlan ? pending(afterPlan) : 0;
      const leftUnresolved = afterPlan ? afterPlan.unresolved.length : 0;
      if (left > 0 || leftUnresolved > 0) {
        lines.push(`  执行后仍有 ${left} 项待办、${leftUnresolved} 项需人工确认`);
      }
    } else if (pending(plan) > 0) {
      lines.push('  这是计划，加 --apply 执行');
    }
    lines.push('');
  }
  console.log(lines.join('\n').replace(/\n+$/, ''));
}

const failed = output.some((o) => o.error);
process.exit(failed ? 1 : 0);
