import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { truncateIndexLine, applyFixes } from '../scripts/lib/fixer.mjs';
import { collectFindings } from '../scripts/lib/rules.mjs';
import { INDEX_LINE_MAX } from '../scripts/lib/canonical.mjs';

const FM = (name, description = '描述', type = 'feedback') =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: ${type}\n---\n\n正文`;

function makeDir(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'mg-fix-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

function setup(t) {
  return makeDir(t, {
    'a.md': FM('a'),
    'orphan.md': FM('orphan', '孤儿'),
    'MEMORY.md': `- [A](a.md) — ${'长'.repeat(200)}\n- [Ghost](ghost.md) — 不存在`,
  });
}

test('truncateIndexLine 保持结构并截断到 150 字符', () => {
  const line = `- [A](a.md) — ${'长'.repeat(200)}`;
  const out = truncateIndexLine(line);
  assert.ok([...out].length <= INDEX_LINE_MAX);
  assert.ok(out.startsWith('- [A](a.md) — '));
});

test('truncateIndexLine 不超限时原样返回', () => {
  const line = '- [A](a.md) — 短描述';
  assert.equal(truncateIndexLine(line), line);
});

test('truncateIndexLine 按码点截断，不切断代理对', () => {
  const line = `- [A](a.md) — ${'😀'.repeat(200)}`;
  const out = truncateIndexLine(line);
  assert.ok([...out].length <= INDEX_LINE_MAX);
  assert.ok(out.isWellFormed());
});

test('truncateIndexLine 标题过长时也不超限', () => {
  const line = `- [${'标'.repeat(200)}](a.md) — 描述`;
  const out = truncateIndexLine(line);
  assert.ok([...out].length <= INDEX_LINE_MAX);
  assert.ok(out.isWellFormed());
});

test('applyFixes 截断超长索引行', (t) => {
  const dir = setup(t);
  const findings = collectFindings(dir);
  applyFixes(dir, findings);
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  const longLine = md.split(/\r?\n/).find((l) => l.includes('a.md'));
  assert.ok([...longLine].length <= INDEX_LINE_MAX);
});

test('applyFixes 移除指向不存在文件的索引行', (t) => {
  const dir = setup(t);
  applyFixes(dir, collectFindings(dir));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(!md.includes('ghost.md'));
});

test('applyFixes 为孤儿文件补索引行', (t) => {
  const dir = setup(t);
  applyFixes(dir, collectFindings(dir));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('orphan.md'));
  assert.ok(!/\n\n/.test(md), '追加不应产生额外空行');
});

test('applyFixes 保留原文件末尾换行形态', (t) => {
  const withEol = makeDir(t, {
    'orphan.md': FM('orphan', '孤儿'),
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });
  writeFileSync(join(withEol, 'a.md'), FM('a'));
  applyFixes(withEol, collectFindings(withEol));
  const out = readFileSync(join(withEol, 'MEMORY.md'), 'utf8');
  assert.equal(out, '- [A](a.md) — 描述\n- [orphan](orphan.md) — 孤儿\n');

  const noEol = makeDir(t, {
    'orphan.md': FM('orphan', '孤儿'),
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  writeFileSync(join(noEol, 'a.md'), FM('a'));
  applyFixes(noEol, collectFindings(noEol));
  assert.equal(
    readFileSync(join(noEol, 'MEMORY.md'), 'utf8'),
    '- [A](a.md) — 描述\n- [orphan](orphan.md) — 孤儿',
  );
});

test('applyFixes 缺 MEMORY.md 时创建并写入孤儿索引', (t) => {
  const dir = makeDir(t, { 'a.md': FM('a') });
  const { changes } = applyFixes(dir, collectFindings(dir));
  assert.ok(existsSync(join(dir, 'MEMORY.md')));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('(a.md)'));
  assert.ok(changes.some((c) => c.rule === 'index-orphan' && c.after.includes('a.md')));
});

test('applyFixes 修正 name 为文件名', (t) => {
  const dir = makeDir(t, {
    'b.md': FM('wrong'),
    'MEMORY.md': '- [B](b.md) — 描述',
  });
  applyFixes(dir, collectFindings(dir));
  const text = readFileSync(join(dir, 'b.md'), 'utf8');
  assert.ok(text.includes('name: b'));
  assert.ok(!text.includes('name: wrong'));
});

test('applyFixes 只改 frontmatter，不误伤正文中的 name 行', (t) => {
  const dir = makeDir(t, {
    'b.md': `${FM('wrong')}\nname: 正文里的示意`,
    'MEMORY.md': '- [B](b.md) — 描述',
  });
  applyFixes(dir, collectFindings(dir));
  const text = readFileSync(join(dir, 'b.md'), 'utf8');
  assert.ok(text.includes('name: b\n'));
  assert.ok(text.includes('name: 正文里的示意'));
});

test('applyFixes 只改 frontmatter 顶层的 name，不动嵌套键', (t) => {
  const dir = makeDir(t, {
    'b.md': '---\nname: wrong\ndescription: 描述\nmetadata:\n  name: 嵌套名\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [B](b.md) — 描述',
  });
  applyFixes(dir, collectFindings(dir));
  const text = readFileSync(join(dir, 'b.md'), 'utf8');
  assert.ok(text.includes('name: b\n'));
  assert.ok(text.includes('  name: 嵌套名'));
});

test('applyFixes MEMORY.md 缺失且目录为空时也创建', (t) => {
  const dir = makeDir(t, {});
  const { changes } = applyFixes(dir, collectFindings(dir));
  assert.ok(existsSync(join(dir, 'MEMORY.md')));
  assert.deepEqual(changes, []);
});

test('applyFixes 保留 CRLF 换行', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\r\nname: a\r\ndescription: 描述\r\nmetadata:\r\n  type: feedback\r\n---\r\n\r\n正文',
    'b.md': '---\r\nname: wrong\r\ndescription: 描述\r\nmetadata:\r\n  type: feedback\r\n---\r\n\r\n正文',
    'MEMORY.md': `- [A](a.md) — ${'长'.repeat(200)}\r\n- [B](b.md) — 描述\r\n`,
  });
  applyFixes(dir, collectFindings(dir));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('\r\n'));
  assert.ok(!md.replace(/\r\n/g, '').includes('\n'), '不应混入裸 LF');
  const b = readFileSync(join(dir, 'b.md'), 'utf8');
  assert.ok(b.includes('name: b\r\n'));
  assert.ok(!b.replace(/\r\n/g, '').includes('\n'), 'frontmatter 修复不应混入裸 LF');
});

test('applyFixes 改 MEMORY.md 前生成备份', (t) => {
  const dir = setup(t);
  const before = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  applyFixes(dir, collectFindings(dir));
  const backups = readdirSync(dir).filter((f) => f.startsWith('MEMORY.md.bak-'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), before);
});

test('applyFixes 无 finding 时不写盘也不备份', (t) => {
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });
  const before = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  const { changes } = applyFixes(dir, collectFindings(dir));
  assert.deepEqual(changes, []);
  assert.equal(readFileSync(join(dir, 'MEMORY.md'), 'utf8'), before);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('MEMORY.md.bak-')).length, 0);
});

test('applyFixes 孤儿不可读时跳过，不抛异常', (t) => {
  const dir = makeDir(t, { 'MEMORY.md': '- [A](a.md) — 描述\n' });
  mkdirSync(join(dir, 'locked.md'));
  const findings = [
    { rule: 'index-orphan', level: 'warn', file: 'locked.md', message: '文件未被 MEMORY.md 收录', fixable: true },
  ];
  const { changes } = applyFixes(dir, findings);
  assert.deepEqual(changes, []);
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(!md.includes('locked.md'));
});

test('applyFixes 目录不存在时静默返回', () => {
  const dir = join(tmpdir(), `mg-fix-absent-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  assert.deepEqual(applyFixes(dir, []), { changes: [] });
});

test('applyFixes 忽略不可自动修的规则', (t) => {
  const dir = makeDir(t, {
    'a_b.md': FM('a_b'),
    'MEMORY.md': '- [A](a_b.md) — 描述\n',
  });
  const before = readFileSync(join(dir, 'a_b.md'), 'utf8');
  const findings = [
    { rule: 'name-not-kebab', level: 'error', file: 'a_b.md', message: 'name 不是 kebab-case', fixable: false },
  ];
  const { changes } = applyFixes(dir, findings);
  assert.deepEqual(changes, []);
  assert.equal(readFileSync(join(dir, 'a_b.md'), 'utf8'), before);
});
