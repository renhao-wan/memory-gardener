import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planNormalize, applyNormalizePlan } from '../scripts/lib/normalize-plan.mjs';
import { collectFindings } from '../scripts/lib/rules.mjs';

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

test('as_of 不从正文日期推断，避免把截止日期当成事实成立日', (t) => {
  // 回归：「迁移窗口定在 2024-03-15 之前完成」里的日期是截止日期，不是 as_of 的语义。
  // 猜错会让 stale 基于错误日期判断，而用户从「统一 frontmatter N 个文件」里看不出来。
  const dir = makeDir(t, {
    'project-state.md':
      '---\nname: project-state\ndescription: x\nmetadata:\n  type: project\n---\n\n2026-03-04 更新了状态',
    'MEMORY.md': '- [x](project-state.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, null);
  assert.ok(plan.unresolved.some((u) => u.file === 'project-state.md'));
  applyNormalizePlan(dir, plan);
  assert.ok(!readFileSync(join(dir, 'project-state.md'), 'utf8').includes('as_of:'));
});

test('as_of 不从 frontmatter modified 推断（modified 是修改时间，不是事实成立日）', (t) => {
  const dir = makeDir(t, {
    'project-state.md':
      '---\nname: project-state\ndescription: x\nmetadata:\n  type: project\n  modified: 2026-05-06T01:02:03.000Z\n---\n\n正文',
    'MEMORY.md': '- [x](project-state.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, null);
  assert.ok(plan.unresolved.some((u) => u.file === 'project-state.md'));
});

test('已有合法 as_of 原样保留（不覆盖、不改写）', (t) => {
  const dir = makeDir(t, {
    'project-state.md':
      '---\nname: project-state\ndescription: x\nmetadata:\n  type: project\n  as_of: 2026-01-02\n---\n\n2026-03-04 更新',
    'MEMORY.md': '- [x](project-state.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, '2026-01-02');
  assert.equal(plan.unresolved.length, 0);
});

test('project 缺 as_of 时列入需人工确认但仍可修 type', (t) => {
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

test('user/feedback 不推断 as_of', (t) => {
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

test('reference 类型没有 as_of 时列入需人工确认，不猜', (t) => {
  const dir = makeDir(t, {
    'reference-api.md':
      '---\nname: reference-api\ndescription: x\nmetadata:\n  type: reference\n---\n\n2026-04-05 核对过',
    'MEMORY.md': '- [x](reference-api.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, null);
  assert.ok(plan.unresolved.some((u) => u.file === 'reference-api.md'));
});

test('reference 类型已有合法 as_of 时保留', (t) => {
  const dir = makeDir(t, {
    'reference-api.md':
      '---\nname: reference-api\ndescription: x\nmetadata:\n  type: reference\n  as_of: 2026-04-05\n---\n\n正文',
    'MEMORY.md': '- [x](reference-api.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].as_of, '2026-04-05');
  assert.equal(plan.unresolved.length, 0);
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

test('normalize 计划里逐条列出将要写入的 as_of', (t) => {
  // as_of 决定 stale 的判断，用户加 --apply 前必须看到具体值，不能只报「N 个文件」。
  // 用下划线文件名确保这两个文件都需要改写，才会出现在该列表里。
  const dir = makeDir(t, {
    'project_state.md':
      '---\nname: project_state\ndescription: x\nmetadata:\n  type: project\n  as_of: 2026-01-02\n---\n\n正文',
    'project_no_date.md':
      '---\nname: project_no_date\ndescription: y\nmetadata:\n  type: project\n---\n\n无日期',
    'MEMORY.md': '- [S](project_state.md) — x\n- [N](project_no_date.md) — y\n',
  });
  const r = runNormalize(['--memory-dir', dir]);
  assert.ok(r.out.includes('project-state.md  as_of 2026-01-02'), r.out);
  assert.ok(r.out.includes('project-no-date.md  as_of 无（project 类型）'), r.out);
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

// ---- C1：两源规范到同一目标，全部进 unresolved，不覆盖、不丢数据 ----

test('C1 两个文件规范到同一目标时都进 unresolved 且不丢数据', (t) => {
  const dir = makeDir(t, {
    'feedback_a-b.md':
      '---\nname: feedback_a-b\ndescription: BBB\nmetadata:\n  type: feedback\n---\n\nBBB 正文',
    'feedback_a_b.md':
      '---\nname: feedback_a_b\ndescription: AAA\nmetadata:\n  type: feedback\n---\n\nAAA 正文',
    'MEMORY.md':
      '- [b](feedback_a-b.md) — BBB\n- [a](feedback_a_b.md) — AAA\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.renames.length, 0);
  const files = plan.unresolved.map((u) => u.file).sort();
  assert.deepEqual(files, ['feedback_a-b.md', 'feedback_a_b.md']);
  for (const u of plan.unresolved) assert.ok(u.reason.includes('同一目标名'));

  applyNormalizePlan(dir, plan);
  const after = readdirSync(dir);
  assert.ok(after.includes('feedback_a-b.md'));
  assert.ok(after.includes('feedback_a_b.md'));
  assert.ok(readFileSync(join(dir, 'feedback_a-b.md'), 'utf8').includes('BBB'));
  assert.ok(readFileSync(join(dir, 'feedback_a_b.md'), 'utf8').includes('AAA'));
});

test('C1 apply 阶段目标重复时跳过第二条改名，不静默覆盖', (t) => {
  // 目标 x-y.md 初始不存在，两个源都规范到它；旧实现会先改成 x-y.md 再被第二个覆盖。
  const dir = makeDir(t, {
    'x_y.md': '---\nname: x_y\ndescription: AAA\nmetadata:\n  type: feedback\n---\n\nAAA',
    'x__y.md': '---\nname: x__y\ndescription: BBB\nmetadata:\n  type: feedback\n---\n\nBBB',
    'MEMORY.md': '',
  });
  const plan = {
    renames: [
      { from: 'x_y.md', to: 'x-y.md' },
      { from: 'x__y.md', to: 'x-y.md' },
    ],
    frontmatterFixes: [],
    unresolved: [],
  };
  applyNormalizePlan(dir, plan);
  const after = readdirSync(dir).filter((f) => f !== 'MEMORY.md' && !f.includes('.bak-'));
  assert.equal(after.length, 2, `应保留两个源文件，实际：${after.join(', ')}`);
  const text = after.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  assert.ok(text.includes('AAA'));
  assert.ok(text.includes('BBB'));
});

test('C1 仅改名、无 frontmatter 改动的源文件也备份', (t) => {
  const dir = makeDir(t, {
    'feedback_old_name.md':
      '---\nname: feedback-old-name\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [a](feedback_old_name.md) — x\n',
  });
  const before = readFileSync(join(dir, 'feedback_old_name.md'), 'utf8');
  const plan = planNormalize(dir);
  assert.equal(plan.frontmatterFixes[0].needsRewrite, false);
  applyNormalizePlan(dir, plan);
  const baks = readdirSync(dir).filter((f) =>
    f.startsWith('feedback_old_name.md.bak-'),
  );
  assert.equal(baks.length, 1);
  assert.equal(readFileSync(join(dir, baks[0]), 'utf8'), before);
});

// ---- I1：引用方进 unresolved 时链接也要更新 ----

test('I1 引用方进 unresolved 时其链接仍被更新', (t) => {
  const dir = makeDir(t, {
    'feedback_old_name.md':
      '---\nname: feedback_old_name\ndescription: 旧\nmetadata:\n  type: feedback\n---\n\n正文',
    // notes-misc 无 frontmatter，推断不出 type → unresolved。
    'notes-misc.md': '见 [[feedback_old_name]] 与 [链接](feedback_old_name.md)。\n',
    'MEMORY.md': '- [old](feedback_old_name.md) — 旧\n',
  });
  const plan = planNormalize(dir);
  assert.ok(plan.unresolved.some((u) => u.file === 'notes-misc.md'));
  applyNormalizePlan(dir, plan);
  const text = readFileSync(join(dir, 'notes-misc.md'), 'utf8');
  assert.ok(text.includes('[[feedback-old-name]]'));
  assert.ok(text.includes('](feedback-old-name.md)'));
  assert.ok(!text.includes('feedback_old_name'));
});

// ---- I2：链接变体 ----

test('I2 链接变体全部按 basename 替换并保留原形式', (t) => {
  const dir = makeDir(t, {
    'feedback_a_b.md':
      '---\nname: feedback_a_b\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文',
    'notes.md':
      '---\nname: notes\ndescription: x\nmetadata:\n  type: feedback\n---\n\n' +
      '- [dot](./feedback_a_b.md)\n' +
      '- [anchor](feedback_a_b.md#sec)\n' +
      '- [angle](<feedback_a_b.md>)\n' +
      '- [encoded](feedback%5Fa%5Fb.md)\n' +
      '- [sub](sub/feedback_a_b.md)\n' +
      '- [ext](https://example.com/feedback_a_b.md)\n' +
      '- [[feedback_a_b#sec]]\n',
    'MEMORY.md': '- [a](feedback_a_b.md) — x\n',
  });
  applyNormalizePlan(dir, planNormalize(dir));
  const text = readFileSync(join(dir, 'notes.md'), 'utf8');
  assert.ok(text.includes('[dot](./feedback-a-b.md)'));
  assert.ok(text.includes('[anchor](feedback-a-b.md#sec)'));
  assert.ok(text.includes('[angle](<feedback-a-b.md>)'));
  assert.ok(text.includes('[encoded](feedback-a-b.md)'));
  // 带真实目录前缀的链接指向别处的同名文件，本插件不改名它（memory 目录是扁平结构）。
  // renameMap 只描述本目录，误改外链会把它打断，所以 sub/ 前缀原样保留。
  assert.ok(text.includes('[sub](sub/feedback_a_b.md)'));
  assert.ok(text.includes('[ext](https://example.com/feedback_a_b.md)'));
  assert.ok(text.includes('[[feedback-a-b#sec]]'));
  assert.ok(!text.includes('./feedback_a_b'));
  assert.ok(!text.includes('(feedback_a_b.md'));
  assert.ok(!text.includes('<feedback_a_b.md>'));
  assert.ok(!text.includes('feedback%5Fa%5Fb'));
});

// ---- I3：改名失败时 frontmatter 不得先改 ----

test('I3 改名失败时 frontmatter 与文件名都保持原样', (t) => {
  const dir = makeDir(t, {
    'feedback_a_b.md':
      '---\nname: feedback_a_b\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [a](feedback_a_b.md) — x\n',
  });
  const before = readFileSync(join(dir, 'feedback_a_b.md'), 'utf8');
  const plan = planNormalize(dir);
  const failingRename = () => {
    const err = new Error('EPERM: operation not permitted');
    err.code = 'EPERM';
    throw err;
  };
  assert.throws(() => applyNormalizePlan(dir, plan, { renameFile: failingRename }));
  assert.ok(readdirSync(dir).includes('feedback_a_b.md'));
  assert.equal(readFileSync(join(dir, 'feedback_a_b.md'), 'utf8'), before);
  assert.ok(!readFileSync(join(dir, 'feedback_a_b.md'), 'utf8').includes('name: feedback-a-b'));
});

// ---- I4：双下划线 / 大写也能规范，且规范后 tidy 无 error ----

test('I4 双下划线与大写文件名规范为 kebab 且 tidy 无 error', (t) => {
  const dir = makeDir(t, {
    'feedback_a__b.md':
      '---\nname: feedback_a__b\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文',
    'Feedback_Mixed_Case.md':
      '---\nname: Feedback_Mixed_Case\ndescription: y\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md':
      '- [a](feedback_a__b.md) — x\n- [m](Feedback_Mixed_Case.md) — y\n',
  });
  const plan = planNormalize(dir);
  assert.deepEqual(
    plan.renames.map((r) => r.to).sort(),
    ['feedback-a-b.md', 'feedback-mixed-case.md'],
  );
  applyNormalizePlan(dir, plan);
  const files = readdirSync(dir);
  assert.ok(files.includes('feedback-a-b.md'));
  assert.ok(files.includes('feedback-mixed-case.md'));
  const errors = collectFindings(dir).filter((f) => f.level === 'error');
  assert.deepEqual(errors, []);
});

test('I4 规范后仍不合法的文件名进 unresolved', (t) => {
  const dir = makeDir(t, {
    'feedback_中文.md': '---\nname: feedback_中文\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '',
  });
  const plan = planNormalize(dir);
  assert.ok(plan.unresolved.some((u) => u.file === 'feedback_中文.md'));
  assert.equal(plan.renames.length, 0);
});

// 纯大小写改名在大小写不敏感文件系统上无法执行，必须进 unresolved 而不是假报改名。
test('纯大小写改名列入 unresolved 且 reason 含大小写', (t) => {
  const dir = makeDir(t, {
    'Feedback-Mixed-Case.md':
      '---\nname: Feedback-Mixed-Case\ndescription: x\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [m](Feedback-Mixed-Case.md) — x\n',
  });
  const plan = planNormalize(dir);
  assert.equal(plan.renames.length, 0);
  const entry = plan.unresolved.find((u) => u.file === 'Feedback-Mixed-Case.md');
  assert.ok(entry, '纯大小写改名应进 unresolved');
  assert.ok(entry.reason.includes('大小写'));
  applyNormalizePlan(dir, plan);
  assert.ok(readdirSync(dir).includes('Feedback-Mixed-Case.md'));
});

test('跨目录同名链接（../other/a_b.md、sub/a_b.md）不被本目录改名波及', (t) => {
  const dir = makeDir(t, {
    'a_b.md': '---\nname: a_b\ndescription: x\nmetadata:\n  type: feedback\n---\n',
    'notes.md':
      '---\nname: notes\ndescription: x\nmetadata:\n  type: feedback\n---\n' +
      '- [local](a_b.md)\n- [other](../other/a_b.md)\n- [sub](sub/a_b.md)\n',
    'MEMORY.md': '- [a](a_b.md) — x\n',
  });
  applyNormalizePlan(dir, planNormalize(dir));
  const text = readFileSync(join(dir, 'notes.md'), 'utf8');
  assert.ok(text.includes('[local](a-b.md)'));
  assert.ok(text.includes('[other](../other/a_b.md)'), '指向别处的外链不应被改');
  assert.ok(text.includes('[sub](sub/a_b.md)'), '子目录外链不应被改');
});

test('跨目录同名 [[wikilink]] 也不被本目录改名波及', (t) => {
  // 与上面的 Markdown 链接同规则：带真实目录前缀的 wikilink 指向别处同名文件。
  const dir = makeDir(t, {
    'a_b.md': '---\nname: a_b\ndescription: x\nmetadata:\n  type: feedback\n---\n',
    'notes.md':
      '---\nname: notes\ndescription: x\nmetadata:\n  type: feedback\n---\n' +
      '[[a_b]] 与 [[a_b#sec]] 与 [[sub/a_b]] 与 [[../other/a_b]]\n',
    'MEMORY.md': '- [a](a_b.md) — x\n',
  });
  applyNormalizePlan(dir, planNormalize(dir));
  const text = readFileSync(join(dir, 'notes.md'), 'utf8');
  assert.ok(text.includes('[[a-b]]'));
  assert.ok(text.includes('[[a-b#sec]]'));
  assert.ok(text.includes('[[sub/a_b]]'), '子目录 wikilink 不应被改');
  assert.ok(text.includes('[[../other/a_b]]'), '指向别处的 wikilink 不应被改');
});

test('--scope 取值非法时报错退出 2', () => {
  const r = runNormalize(['--scope', 'bogus']);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /--scope/);
});

test('--scope 后跟选项时不被误吞，报错退出 2', () => {
  // 回归：`--scope --json` 曾把 --json 当成 scope 值，静默落 project。
  const r = runNormalize(['--scope', '--json']);
  assert.equal(r.code, 2, r.out);
});

test('--apply 成功后 --json 的 ok 为 true（看执行结果，不看执行前的计划）', (t) => {
  // 回归：曾用 apply 前的 plan 判断 ok，清空所有待办后仍报 false，调用方误判失败。
  const dir = makeDir(t, {
    'feedback_old.md':
      '---\nname: feedback_old\ndescription: d\nmetadata:\n  type: feedback\n---\n',
    'MEMORY.md': '- [o](feedback_old.md) — d\n',
  });
  const before = runNormalize(['--memory-dir', dir, '--json']);
  const plan = JSON.parse(before.out);
  assert.equal(plan.ok, false, '有待办时 ok 应为 false');

  const after = runNormalize(['--memory-dir', dir, '--json', '--apply']);
  const applied = JSON.parse(after.out);
  assert.equal(applied.ok, true, applied.out);
  assert.ok(applied.output[0].changes.length > 0);
});

test('--apply 执行后仍有需人工确认项时，ok 为 false 且文本如实说明', (t) => {
  const dir = makeDir(t, {
    'feedback_中文.md':
      '---\nname: feedback_中文\ndescription: d\nmetadata:\n  type: feedback\n---\n',
    'MEMORY.md': '',
  });
  const r = runNormalize(['--memory-dir', dir, '--json', '--apply']);
  const parsed = JSON.parse(r.out);
  assert.equal(parsed.ok, false, 'unresolved 仍在时 ok 应为 false');

  const text = runNormalize(['--memory-dir', dir, '--apply']);
  assert.match(text.out, /需人工确认/);
});
