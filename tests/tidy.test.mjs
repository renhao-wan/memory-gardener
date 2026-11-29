import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INDEX_LINE_MAX } from '../scripts/lib/canonical.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function runTidy(t, args) {
  try {
    return {
      code: 0,
      out: execFileSync(process.execPath, [join(root, 'scripts', 'tidy.mjs'), ...args], {
        encoding: 'utf8',
      }),
    };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

function makeDir(t, files) {
  const base = mkdtempSync(join(tmpdir(), 'mg-tidy-'));
  const dir = join(base, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return dir;
}

const FM = (name, description = '描述') =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: feedback\n---\n\n正文`;

test('tidy 修复后退出码为 0 并留下备份', (t) => {
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'MEMORY.md': `- [A](a.md) — ${'长'.repeat(200)}\n- [Ghost](ghost.md) — 不存在\n`,
  });
  const r = runTidy(t, ['--memory-dir', dir]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes('已修复 2 处'));

  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(!md.includes('ghost.md'));
  assert.ok([...md.split(/\r?\n/)[0]].length <= INDEX_LINE_MAX);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('MEMORY.md.bak-')).length, 1);
});

test('tidy 第二次运行不再改动也不再备份', (t) => {
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'MEMORY.md': `- [A](a.md) — ${'长'.repeat(200)}\n`,
  });
  runTidy(t, ['--memory-dir', dir]);
  const snapshot = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  const r = runTidy(t, ['--memory-dir', dir]);
  assert.equal(r.code, 0);
  assert.equal(readFileSync(join(dir, 'MEMORY.md'), 'utf8'), snapshot);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('MEMORY.md.bak-')).length, 1);
});

test('tidy 补孤儿索引后仍无 error', (t) => {
  const dir = makeDir(t, {
    'orphan.md': FM('orphan', '孤儿条目'),
    'MEMORY.md': '',
  });
  const r = runTidy(t, ['--memory-dir', dir]);
  assert.equal(r.code, 0, r.out);
  assert.ok(readFileSync(join(dir, 'MEMORY.md'), 'utf8').includes('(orphan.md)'));
});

test('tidy 无 MEMORY.md 时创建', (t) => {
  const dir = makeDir(t, { 'a.md': FM('a') });
  const r = runTidy(t, ['--memory-dir', dir]);
  assert.equal(r.code, 0, r.out);
  assert.ok(readFileSync(join(dir, 'MEMORY.md'), 'utf8').includes('(a.md)'));
});

test('只含 NOTE.MD 的目录，tidy 能识别并补索引', (t) => {
  const dir = makeDir(t, { 'NOTE.MD': FM('note', '大写扩展名条目') });
  const r = runTidy(t, ['--memory-dir', dir]);
  assert.ok(readFileSync(join(dir, 'MEMORY.md'), 'utf8').includes('(NOTE.MD)'), r.out);
});

test('tidy 遇到无法修的 error 时退出码为 1', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });
  const r = runTidy(t, ['--memory-dir', dir]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('缺少 description'));
});

test('tidy --json 输出合法 JSON 且包含 changes', (t) => {
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'MEMORY.md': `- [A](a.md) — ${'长'.repeat(200)}\n`,
  });
  const r = runTidy(t, ['--memory-dir', dir, '--json']);
  const parsed = JSON.parse(r.out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.results.length, 1);
  assert.ok(parsed.results[0].changes.some((c) => c.rule === 'index-line-too-long'));
});

test('tidy 对不存在的目录静默退出 0', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'mg-tidy-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const missing = join(base, 'nope');
  const r = runTidy(t, ['--memory-dir', missing]);
  assert.equal(r.code, 0);
  const j = JSON.parse(runTidy(t, ['--memory-dir', missing, '--json']).out);
  assert.equal(j.results.length, 0);
});

test('M-5 --memory-dir 缺值时退出码 2 并打印用法', (t) => {
  const r = runTidy(t, ['--memory-dir']);
  assert.equal(r.code, 2);
  assert.ok(r.out.includes('用法'), r.out);
});

test('M-5 --memory-dir 后紧跟选项时退出码 2，不把选项当目录', (t) => {
  const r = runTidy(t, ['--memory-dir', '--json']);
  assert.equal(r.code, 2);
  assert.ok(r.out.includes('用法'), r.out);
  assert.ok(!r.out.includes('没有找到'), '不应静默成功');
});

test('连续跑 3 次 tidy，无法补索引的文件不再让 MEMORY.md 行数增长', (t) => {
  const longName = 'a'.repeat(141);
  const dir = makeDir(t, {
    'a.md': FM('a'),
    [`${longName}.md`]: FM(longName),
    'c](d.md': FM('c](d'),
    'e)f.md': FM('e)f'),
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });

  const lineCount = () => readFileSync(join(dir, 'MEMORY.md'), 'utf8').split(/\r?\n/).length;
  runTidy(t, ['--memory-dir', dir]);
  const afterFirst = lineCount();
  runTidy(t, ['--memory-dir', dir]);
  runTidy(t, ['--memory-dir', dir]);
  assert.equal(lineCount(), afterFirst, '三次运行后行数不应增长');
  assert.equal(readFileSync(join(dir, 'MEMORY.md'), 'utf8').match(/— 描述/g).length, 1);
});

test('前导空格的文件名连续跑 3 次 tidy，MEMORY.md 行数不增长', (t) => {
  const dir = makeDir(t, {
    ' a.md': FM(' a'),
    'MEMORY.md': '- [ a]( a.md) — 描述\n',
  });

  const lineCount = () => readFileSync(join(dir, 'MEMORY.md'), 'utf8').split(/\r?\n/).length;
  const before = lineCount();
  runTidy(t, ['--memory-dir', dir]);
  runTidy(t, ['--memory-dir', dir]);
  runTidy(t, ['--memory-dir', dir]);
  assert.equal(lineCount(), before, '三次运行后行数不应增长');
});

test('I-3 tidy 单文件写失败时报告已成功的改动', (t) => {
  const dir = makeDir(t, {
    'a.md': FM('wrong-a'),
    'b.md': '---\nname: wrong-b\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [A](a.md) — 描述\n- [B](b.md) — 描述\n',
  });
  chmodSync(join(dir, 'b.md'), 0o444);
  t.after(() => {
    try {
      chmodSync(join(dir, 'b.md'), 0o666);
    } catch {
      /* 临时目录会被删除 */
    }
  });

  const r = runTidy(t, ['--memory-dir', dir]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('写入失败'), r.out);
  assert.ok(r.out.includes('已修复'), '应报告失败前已落盘的改动');
  assert.ok(r.out.includes('a.md'));
});

test('--scope 取值非法时报错退出 2', (t) => {
  const dir = makeDir(t, { 'MEMORY.md': '' });
  const r = runTidy(t, ['--memory-dir', dir, '--scope', 'bogus']);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /--scope/);
});

test('--scope 后跟选项时不被误吞，报错退出 2', (t) => {
  // 回归：`--scope --json` 曾把 --json 当成 scope 值，静默落 project。
  const dir = makeDir(t, { 'MEMORY.md': '' });
  const r = runTidy(t, ['--memory-dir', dir, '--scope', '--json']);
  assert.equal(r.code, 2, r.out);
});
