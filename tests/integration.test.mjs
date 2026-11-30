import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function run(script, args) {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [join(root, 'scripts', script), ...args], { encoding: 'utf8' }),
    };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

// 每个测试独占一个临时目录，绝不触碰真实 memory。
function makeDir() {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-int-')), 'memory');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function brokenDir() {
  const dir = makeDir();
  writeFileSync(join(dir, 'a.md'), '---\nname: a\ndescription: 描述\nmetadata:\n  type: project\n  as_of: 2026-01-01\n---\n\n正文');
  writeFileSync(join(dir, 'MEMORY.md'), `- [A](a.md) — ${'长'.repeat(200)}\n- [Ghost](ghost.md) — 不存在`);
  return dir;
}

test('tidy 修复可修问题后退出码为 0', () => {
  const dir = brokenDir();
  const r = run('tidy.mjs', ['--memory-dir', dir]);
  assert.equal(r.code, 0, r.out);
  const after = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(!after.includes('ghost.md'), '断链行应被移除');
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('tidy --json 输出合法 JSON 且含 summary', () => {
  const dir = brokenDir();
  const r = run('tidy.mjs', ['--memory-dir', dir, '--json']);
  const parsed = JSON.parse(r.out);
  assert.ok(Array.isArray(parsed.results));
  assert.equal(typeof parsed.results[0].summary.error, 'number');
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('tidy 连续两次是幂等的', () => {
  const dir = brokenDir();
  run('tidy.mjs', ['--memory-dir', dir, '--json']);
  const first = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  run('tidy.mjs', ['--memory-dir', dir, '--json']);
  const second = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.equal(second, first, '第二轮不应再改 MEMORY.md');
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('recall 无命中退出码 0', () => {
  const dir = brokenDir();
  const r = run('recall.mjs', ['zzzznothing', '--memory-dir', dir]);
  assert.equal(r.code, 0);
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('recall 命中正文关键词', () => {
  const dir = makeDir();
  writeFileSync(join(dir, 'a.md'), '---\nname: a\ndescription: d\nmetadata:\n  type: feedback\n---\n独特关键词搪瓷钢\n');
  const r = run('recall.mjs', ['搪瓷钢', '--memory-dir', dir]);
  assert.equal(r.code, 0);
  assert.ok(r.out.includes('a.md'), r.out);
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('stale --json 输出合法 JSON', () => {
  const dir = brokenDir();
  const r = run('stale.mjs', ['--memory-dir', dir, '--json']);
  const parsed = JSON.parse(r.out);
  assert.ok(Array.isArray(parsed.entries));
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('normalize 默认不写盘', () => {
  const dir = makeDir();
  writeFileSync(join(dir, 'feedback_old_style.md'), '---\nname: feedback_old_style\ndescription: d\nmetadata:\n  type: feedback\n---\n');
  const before = readFileSync(join(dir, 'feedback_old_style.md'), 'utf8');
  const r = run('normalize.mjs', ['--memory-dir', dir]);
  assert.ok(r.out.includes('--apply'), r.out);
  assert.ok(existsSync(join(dir, 'feedback_old_style.md')), '默认不应改名');
  assert.equal(readFileSync(join(dir, 'feedback_old_style.md'), 'utf8'), before);
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('normalize --apply 执行改名并同步，留下备份', () => {
  const dir = makeDir();
  writeFileSync(join(dir, 'feedback_old_style.md'), '---\nname: feedback_old_style\ndescription: 描述\nmetadata:\n  type: feedback\n---\n正文');
  writeFileSync(join(dir, 'MEMORY.md'), '- [Old](feedback_old_style.md) — 描述\n');
  const r = run('normalize.mjs', ['--memory-dir', dir, '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.ok(existsSync(join(dir, 'feedback-old-style.md')), '应改名为 kebab');
  const mem = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(mem.includes('feedback-old-style.md'), '索引链接应同步');
  assert.ok(!mem.includes('feedback_old_style.md'), '旧链接应消失');
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('promote --json 在单目录下返回合法结构且无跨项目候选', () => {
  const dir = makeDir();
  writeFileSync(join(dir, 'f.md'), '---\nname: f\ndescription: 同一条指导\nmetadata:\n  type: feedback\n---\n');
  const r = run('promote.mjs', ['--memory-dir', dir, '--json']);
  const parsed = JSON.parse(r.out);
  assert.ok(Array.isArray(parsed.groups));
  assert.equal(parsed.groups.length, 0, '单目录没有跨项目重复');
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('guard 对非 memory 工具无输出', () => {
  const input = JSON.stringify({
    session_id: 'int-nonmemory',
    cwd: 'D:/nonexistent/project',
    tool_name: 'Read',
    tool_input: { file_path: 'x' },
  });
  const out = execFileSync(process.execPath, [join(root, 'scripts', 'guard.mjs')], {
    input,
    encoding: 'utf8',
  });
  assert.equal(out.trim(), '');
});

test('所有 CLI 的 --memory-dir 缺值退出码为 2', () => {
  for (const script of ['tidy.mjs', 'normalize.mjs', 'stale.mjs', 'promote.mjs']) {
    const r = run(script, ['--memory-dir']);
    assert.equal(r.code, 2, `${script} 的 --memory-dir 缺值应退出 2`);
  }
  const rr = run('recall.mjs', ['--memory-dir']);
  assert.equal(rr.code, 2, 'recall 的 --memory-dir 缺值应退出 2');
});

test('所有 CLI 的 --scope 非法取值退出码为 2，不静默降级', () => {
  for (const script of ['tidy.mjs', 'normalize.mjs', 'stale.mjs', 'promote.mjs']) {
    const r = run(script, ['--scope', 'bogus']);
    assert.equal(r.code, 2, `${script} 的非法 --scope 应退出 2，实际输出：${r.out}`);
  }
  const rr = run('recall.mjs', ['kw', '--scope', 'bogus']);
  assert.equal(rr.code, 2, 'recall 的非法 --scope 应退出 2');
});

test('memory 目录不存在时各命令静默成功', () => {
  const missing = join(tmpdir(), 'mg-absent-definitely-not-here');
  assert.equal(run('tidy.mjs', ['--memory-dir', missing]).code, 0);
  assert.equal(run('stale.mjs', ['--memory-dir', missing]).code, 0);
});

test('静态 fixture tests/fixtures/sample 本身符合规范（只读断言）', () => {
  // 该目录是长期保留的规范样例，供人工对照；这里锁住它不腐坏。
  const dir = join(root, 'tests', 'fixtures', 'sample');
  const r = run('tidy.mjs', ['--memory-dir', dir, '--json']);
  const parsed = JSON.parse(r.out);
  assert.equal(parsed.ok, true, '样例 fixture 不应有 error');
  assert.deepEqual(parsed.results[0].changes, [], '只读检查不应产生改动');
});
