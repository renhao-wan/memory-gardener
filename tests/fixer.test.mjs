import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  chmodSync,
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

test('applyFixes MEMORY.md 缺失且目录为空时也创建，并如实报告这次写入', (t) => {
  const dir = makeDir(t, {});
  const { changes } = applyFixes(dir, collectFindings(dir));
  assert.ok(existsSync(join(dir, 'MEMORY.md')));
  // 新建空索引没有行级改动，但确实写了盘；changes 必须体现，否则报告说「没改任何东西」。
  assert.deepEqual(changes, [
    { rule: 'memory-md-created', file: 'MEMORY.md', before: null, after: null },
  ]);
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

test('applyFixes 改记忆文件的 name 前也生成备份', (t) => {
  // tidy 会改写用户数据文件本身（frontmatter 的 name），必须和 MEMORY.md 一样可回退。
  const dir = makeDir(t, {
    'a.md': '---\nname: wrong\ndescription: 描述\nmetadata:\n  type: feedback\n---\n正文\n',
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });
  const before = readFileSync(join(dir, 'a.md'), 'utf8');
  const { changes } = applyFixes(dir, collectFindings(dir));
  assert.ok(changes.some((c) => c.rule === 'name-mismatch'));

  const backups = readdirSync(dir).filter((f) => f.startsWith('a.md.bak-'));
  assert.equal(backups.length, 1, readdirSync(dir).join(', '));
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

test('I-1 name-mismatch 与 index-orphan 同轮命中时，索引标题用文件名', (t) => {
  // b.md 的 name 是 wrong 且未被收录。修复会把 name 改成 b 并补索引行；
  // 若补索引时读旧 name，会写下 `- [wrong](b.md)`，而 name 已被改掉，永久脏数据。
  const dir = makeDir(t, {
    'b.md': FM('wrong', '描述'),
    'MEMORY.md': '',
  });
  applyFixes(dir, collectFindings(dir));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('- [b](b.md) — '), md);
  assert.ok(!md.includes('[wrong]'));

  // 下一轮不应再报 index-orphan 或 name-mismatch。
  const second = collectFindings(dir);
  assert.equal(second.filter((f) => f.rule === 'index-orphan' || f.rule === 'name-mismatch').length, 0);
});

test('I-2 混合换行逐行保留，只改目标行', (t) => {
  // 第 1 行 CRLF，第 2、3 行 LF；只有第 1 行超长需要修。
  const long = `- [A](a.md) — ${'长'.repeat(200)}`;
  const original = `${long}\r\n- [B](b.md) — 描述\n- [C](c.md) — 描述\n`;
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'b.md': FM('b'),
    'c.md': FM('c'),
    'MEMORY.md': original,
  });
  applyFixes(dir, collectFindings(dir));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  const lines = md.split('\n');
  assert.ok(lines[0].endsWith('\r'), '第 1 行应保持 CRLF');
  assert.ok(!lines[1].endsWith('\r'), '第 2 行应仍是 LF');
  assert.ok(!lines[2].endsWith('\r'), '第 3 行应仍是 LF');
  assert.equal(lines.length, 4, '行数不变，末尾换行保留');
});

test('I-2 追加孤儿行用主 EOL，不改变原有行的 EOL', (t) => {
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'orphan.md': FM('orphan', '孤儿'),
    'MEMORY.md': '- [A](a.md) — 描述\r\n',
  });
  applyFixes(dir, collectFindings(dir));
  assert.equal(
    readFileSync(join(dir, 'MEMORY.md'), 'utf8'),
    '- [A](a.md) — 描述\r\n- [orphan](orphan.md) — 孤儿\r\n',
  );
});

test('I-3 单文件写失败时已成功的改动仍被报告', (t) => {
  // b.md 只读，name 修复写盘失败；a.md 先写成功。MEMORY.md 也应保持原样（最后才写）。
  const dir = makeDir(t, {
    'a.md': FM('wrong-a'),
    'b.md': FM('wrong-b'),
    'MEMORY.md': '- [A](a.md) — 长'.concat('长'.repeat(200)) + '\n- [B](b.md) — 描述\n',
  });
  chmodSync(join(dir, 'b.md'), 0o444);
  t.after(() => {
    try {
      chmodSync(join(dir, 'b.md'), 0o666);
    } catch {
      /* 临时目录会被删除 */
    }
  });

  let err;
  try {
    applyFixes(dir, collectFindings(dir));
  } catch (e) {
    err = e;
  }
  assert.ok(err, '写失败应抛错');
  assert.ok(Array.isArray(err.changes), '异常上应挂已落盘的 changes');
  assert.ok(err.changes.some((c) => c.rule === 'name-mismatch' && c.file === 'a.md'));
  assert.equal(readFileSync(join(dir, 'a.md'), 'utf8').includes('name: a\n'), true);

  // MEMORY.md 在所有 .md 成功后才写，故失败时不应被改动。
  assert.equal(readFileSync(join(dir, 'MEMORY.md'), 'utf8').startsWith('- [A](a.md) — 长'), true);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('MEMORY.md.bak-')).length, 0);
});

test('M-3 MEMORY.md 的 BOM 写回后保留', (t) => {
  const BOM = '﻿';
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'orphan.md': FM('orphan', '孤儿'),
    'MEMORY.md': `${BOM}- [A](a.md) — 描述\n`,
  });
  applyFixes(dir, collectFindings(dir));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.startsWith(BOM), 'BOM 应保留');
  assert.equal(md, `${BOM}- [A](a.md) — 描述\n- [orphan](orphan.md) — 孤儿\n`);
});

test('applyFixes 把超长 description 截到 150 码点并备份', (t) => {
  const long = '长'.repeat(200);
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: ${long}\nmetadata:\n  type: feedback\n---\n\n正文\n`,
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });
  applyFixes(dir, collectFindings(dir));
  const text = readFileSync(join(dir, 'a.md'), 'utf8');
  const desc = text.match(/^description: (.*)$/m)[1];
  assert.equal([...desc].length, 150);
  assert.ok(readdirSync(dir).some((f) => f.startsWith('a.md.bak-')), '应生成备份');
});

test('applyFixes 同轮改 name 与 description 只写一次盘、只备份一次', (t) => {
  const dir = makeDir(t, {
    'a.md': `---\nname: wrong\ndescription: ${'长'.repeat(200)}\nmetadata:\n  type: feedback\n---\n\n正文\n`,
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });
  const { changes } = applyFixes(dir, collectFindings(dir));
  assert.ok(changes.some((c) => c.rule === 'name-mismatch'));
  assert.ok(changes.some((c) => c.rule === 'description-too-long'));
  const text = readFileSync(join(dir, 'a.md'), 'utf8');
  assert.ok(text.includes('name: a\n'), text);
  assert.equal([...text.match(/^description: (.*)$/m)[1]].length, 150);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('a.md.bak-')).length, 1, '只备份一次');
});

test('applyFixes 删除重复索引行，保留第一次出现的那行', (t) => {
  const dir = makeDir(t, {
    'a.md': FM('a'),
    'MEMORY.md': '- [A](a.md) — 第一条\n- [A](a.md) — 第二条\n',
  });
  const { changes } = applyFixes(dir, collectFindings(dir));
  assert.ok(changes.some((c) => c.rule === 'index-duplicate' && c.line === 2));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.equal(md.trim().split('\n').length, 1);
  assert.ok(md.includes('第一条'));
  assert.ok(!md.includes('第二条'));
});

test('applyFixes 不改正文里的 description 行', (t) => {
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: ${'长'.repeat(200)}\nmetadata:\n  type: feedback\n---\n\ndescription: 正文里的示意\n`,
    'MEMORY.md': '- [A](a.md) — 描述\n',
  });
  applyFixes(dir, collectFindings(dir));
  const text = readFileSync(join(dir, 'a.md'), 'utf8');
  assert.ok(text.includes('description: 正文里的示意'));
});
