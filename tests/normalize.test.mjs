import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planNormalize, applyNormalizePlan } from '../scripts/lib/normalize-plan.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function makeDir(t, files) {
  const base = mkdtempSync(join(tmpdir(), 'mg-norm-'));
  const dir = join(base, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return dir;
}

function runNormalize(args) {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [join(root, 'scripts', 'normalize.mjs'), ...args], {
        encoding: 'utf8',
      }),
    };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

const setup = (t) =>
  makeDir(t, {
    'feedback_git_prefer_merge.md':
      '---\nname: feedback_git_prefer_merge\ndescription: 分叉优先 merge\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [git](feedback_git_prefer_merge.md) — 分叉优先 merge',
  });

test('planNormalize 计划下划线改名', (t) => {
  const dir = setup(t);
  const plan = planNormalize(dir);
  assert.equal(plan.renames.length, 1);
  assert.equal(plan.renames[0].from, 'feedback_git_prefer_merge.md');
  assert.equal(plan.renames[0].to, 'feedback-git-prefer-merge.md');
});

test('applyNormalizePlan 改名并同步索引链接', (t) => {
  const dir = setup(t);
  const plan = planNormalize(dir);
  applyNormalizePlan(dir, plan);
  const files = readdirSync(dir);
  assert.ok(files.includes('feedback-git-prefer-merge.md'));
  assert.ok(!files.includes('feedback_git_prefer_merge.md'));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('](feedback-git-prefer-merge.md)'));
  assert.ok(!md.includes('](feedback_git_prefer_merge.md)'));
});

test('applyNormalizePlan 同步更新文件内 name', (t) => {
  const dir = setup(t);
  applyNormalizePlan(dir, planNormalize(dir));
  const text = readFileSync(join(dir, 'feedback-git-prefer-merge.md'), 'utf8');
  assert.ok(text.includes('name: feedback-git-prefer-merge'));
});

test('planNormalize 推断 type 失败时记入 unresolved 且不改名不写入', (t) => {
  const dir = makeDir(t, {
    'mystery_name.md': '---\nname: mystery_name\ndescription: 无类型\nmetadata: {}\n---\n\n正文',
    'MEMORY.md': '- [m](mystery_name.md) — 无类型',
  });
  const plan = planNormalize(dir);
  assert.ok(plan.unresolved.some((u) => u.file === 'mystery_name.md'));
  assert.equal(plan.renames.length, 0);
  assert.equal(plan.frontmatterFixes.length, 0);
  applyNormalizePlan(dir, plan);
  assert.ok(readdirSync(dir).includes('mystery_name.md'));
  assert.ok(readFileSync(join(dir, 'mystery_name.md'), 'utf8').includes('name: mystery_name'));
});

test('applyNormalizePlan 改动前备份每个记忆文件', (t) => {
  const dir = setup(t);
  const before = readFileSync(join(dir, 'feedback_git_prefer_merge.md'), 'utf8');
  applyNormalizePlan(dir, planNormalize(dir));
  const baks = readdirSync(dir).filter((f) => f.startsWith('feedback_git_prefer_merge.md.bak-'));
  assert.equal(baks.length, 1);
  assert.equal(readFileSync(join(dir, baks[0]), 'utf8'), before);
});

test('写回保留 CRLF 换行', (t) => {
  const dir = makeDir(t, {
    'feedback_a_b.md':
      '---\r\nname: feedback_a_b\r\ndescription: x\r\nmetadata:\r\n  type: feedback\r\n---\r\n\r\n正文\r\n',
    'MEMORY.md': '- [x](feedback_a_b.md) — x\r\n',
  });
  applyNormalizePlan(dir, planNormalize(dir));
  const text = readFileSync(join(dir, 'feedback-a-b.md'), 'utf8');
  assert.ok(text.includes('\r\n'));
  assert.ok(!text.replace(/\r\n/g, '').includes('\n'), '不应混入裸 LF');
});

test('写回保留 BOM', (t) => {
  const dir = makeDir(t, {
    'a_b.md': '﻿---\nname: a_b\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文\n',
    'MEMORY.md': '- [x](a_b.md) — x\n',
  });
  applyNormalizePlan(dir, planNormalize(dir));
  const text = readFileSync(join(dir, 'a-b.md'), 'utf8');
  assert.equal(text[0], '﻿');
});

test('目标文件名已存在时列入 unresolved 且不改名', (t) => {
  const dir = makeDir(t, {
    'a_b.md': '---\nname: a_b\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文',
    'a-b.md': '---\nname: a-b\ndescription: y\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [x](a_b.md) — x\n- [y](a-b.md) — y\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.renames.length, 0);
  assert.ok(plan.unresolved.some((u) => u.file === 'a_b.md'));
  applyNormalizePlan(dir, plan);
  assert.ok(readdirSync(dir).includes('a_b.md'));
  assert.ok(readdirSync(dir).includes('a-b.md'));
});

test('as_of 从正文日期推断', (t) => {
  const dir = makeDir(t, {
    'project-state.md':
      '---\nname: project-state\ndescription: x\nmetadata:\n  type: project\n---\n\n2026-03-04 更新了状态',
    'MEMORY.md': '- [x](project-state.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, '2026-03-04');
  applyNormalizePlan(dir, plan);
  assert.ok(readFileSync(join(dir, 'project-state.md'), 'utf8').includes('as_of: 2026-03-04'));
});

test('as_of 从 frontmatter modified 推断', (t) => {
  const dir = makeDir(t, {
    'project-state.md':
      '---\nname: project-state\ndescription: x\nmetadata:\n  type: project\n  modified: 2026-05-06T01:02:03.000Z\n---\n\n正文',
    'MEMORY.md': '- [x](project-state.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, '2026-05-06');
});

test('已有合法 as_of 不被推断值覆盖', (t) => {
  const dir = makeDir(t, {
    'project-state.md':
      '---\nname: project-state\ndescription: x\nmetadata:\n  type: project\n  as_of: 2026-01-02\n---\n\n2026-03-04 更新',
    'MEMORY.md': '- [x](project-state.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, '2026-01-02');
});

test('project 缺 as_of 且推断不出时列入需人工确认但仍可修 type', (t) => {
  const dir = makeDir(t, {
    'project-state.md':
      '---\nname: project-state\ndescription: x\nmetadata:\n  node_type: memory\n  type: project\n---\n\n无日期',
    'MEMORY.md': '- [x](project-state.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.ok(plan.unresolved.some((u) => u.file === 'project-state.md'));
  assert.equal(plan.frontmatterFixes.length, 1);
  assert.equal(plan.frontmatterFixes[0].as_of, null);
});

test('description 缺失时用占位描述', (t) => {
  const dir = makeDir(t, {
    'feedback-x.md': '---\nname: feedback-x\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [x](feedback-x.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].description, '（待补充描述）');
});

test('user/feedback 不推断 as_of（design 第 3 节）', (t) => {
  const dir = makeDir(t, {
    'feedback-style.md':
      '---\nname: feedback-style\ndescription: x\nmetadata:\n  type: feedback\n  modified: 2026-05-06T01:02:03.000Z\n---\n\n2026-03-04 写的正文',
    'MEMORY.md': '- [x](feedback-style.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, null);
  applyNormalizePlan(dir, plan);
  assert.ok(!readFileSync(join(dir, 'feedback-style.md'), 'utf8').includes('as_of:'));
});

test('reference 类型从正文推断 as_of', (t) => {
  const dir = makeDir(t, {
    'reference-api.md':
      '---\nname: reference-api\ndescription: x\nmetadata:\n  type: reference\n---\n\n2026-04-05 核对过',
    'MEMORY.md': '- [x](reference-api.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, '2026-04-05');
});

test('改名时同步更新正文 wikilink', (t) => {
  const dir = makeDir(t, {
    'feedback_a_b.md':
      '---\nname: feedback_a_b\ndescription: x\nmetadata:\n  type: feedback\n---\n\n见 [[feedback_c_d]] 与 [[feedback_a_b]]',
    'feedback_c_d.md':
      '---\nname: feedback_c_d\ndescription: y\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [x](feedback_a_b.md) — x\n- [y](feedback_c_d.md) — y\n',
  });
  applyNormalizePlan(dir, planNormalize(dir));
  const text = readFileSync(join(dir, 'feedback-a-b.md'), 'utf8');
  assert.ok(text.includes('[[feedback-c-d]]'));
  assert.ok(text.includes('[[feedback-a-b]]'));
  assert.ok(!text.includes('[[feedback_c_d]]'));
});

test('第二次 plan 幂等，无改名且无需重写', (t) => {
  const dir = setup(t);
  applyNormalizePlan(dir, planNormalize(dir));
  const plan = planNormalize(dir);
  assert.equal(plan.renames.length, 0);
  assert.equal(plan.unresolved.length, 0);
  assert.equal(plan.frontmatterFixes.filter((f) => f.needsRewrite).length, 0);
});

test('目录不存在时返回空计划', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'mg-norm-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const plan = planNormalize(join(base, 'nope'));
  assert.deepEqual(plan, { renames: [], frontmatterFixes: [], unresolved: [] });
});

test('normalize 默认只出计划不写盘并提示 --apply', (t) => {
  const dir = setup(t);
  const r = runNormalize(['--memory-dir', dir]);
  assert.ok(r.out.includes('--apply'));
  assert.ok(readdirSync(dir).includes('feedback_git_prefer_merge.md'));
  assert.ok(!readdirSync(dir).includes('feedback-git-prefer-merge.md'));
});

test('normalize --apply 执行改名', (t) => {
  const dir = setup(t);
  const r = runNormalize(['--memory-dir', dir, '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.ok(readdirSync(dir).includes('feedback-git-prefer-merge.md'));
  assert.ok(!readdirSync(dir).includes('feedback_git_prefer_merge.md'));
});

test('--memory-dir 缺值时退出码 2', (t) => {
  const r = runNormalize(['--memory-dir']);
  assert.equal(r.code, 2);
  assert.ok(r.out.includes('用法'));
});

test('normalize 对不存在的目录静默退出 0', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'mg-norm-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const r = runNormalize(['--memory-dir', join(base, 'nope'), '--json']);
  assert.equal(r.code, 0);
  const parsed = JSON.parse(r.out);
  assert.deepEqual(parsed.output, []);
});
