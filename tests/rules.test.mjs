import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectFindings, summarize, LEVELS } from '../scripts/lib/rules.mjs';

function makeDir(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'mg-rules-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

const validFile = (name, type = 'feedback', extra = '') =>
  `---\nname: ${name}\ndescription: 描述\nmetadata:\n  type: ${type}${extra}\n---\n\n正文`;

test('LEVELS 常量', () => {
  assert.deepEqual(LEVELS, { ERROR: 'error', WARN: 'warn', INFO: 'info' });
});

test('缺 MEMORY.md 报 error', (t) => {
  const dir = makeDir(t, { 'a.md': validFile('a') });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'memory-md-missing' && f.level === 'error'));
});

test('memory 目录不存在时静默返回空', () => {
  const dir = join(tmpdir(), `mg-rules-absent-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  assert.deepEqual(collectFindings(dir), []);
});

test('合法文件无 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a'),
  });
  const findings = collectFindings(dir);
  const errors = findings.filter((f) => f.level === 'error');
  assert.deepEqual(errors, []);
});

test('合法 project 文件带 as_of 无 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'project', '\n  as_of: 2026-11-29'),
  });
  const findings = collectFindings(dir);
  assert.deepEqual(findings.filter((f) => f.level === 'error'), []);
});

test('type 不在四类内报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'unknown'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'type-invalid'));
});

test('project 类型缺 as_of 报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'project'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'as-of-missing'));
});

test('as_of 格式错误报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'project', '\n  as_of: 2026/11/29'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'as-of-invalid'));
});

test('as_of 日历上不存在的日期报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'project', '\n  as_of: 2026-02-31'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'as-of-invalid'));
});

test('reference 类型可选 as_of，写了非法日期仍报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'reference', '\n  as_of: 2026-13-01'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'as-of-invalid'));
});

test('reference 类型不写 as_of 不报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'reference'),
  });
  const findings = collectFindings(dir);
  assert.deepEqual(findings.filter((f) => f.level === 'error'), []);
});

test('索引行超 150 字符报 error 且可自动修', (t) => {
  const longDesc = '很长的描述'.repeat(40);
  const dir = makeDir(t, {
    'MEMORY.md': `- [A](a.md) — ${longDesc}`,
    'a.md': validFile('a'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'index-line-too-long');
  assert.ok(f);
  assert.equal(f.fixable, true);
  assert.equal(f.file, 'MEMORY.md');
  assert.equal(f.line, 1);
});

test('索引指向不存在文件报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [Ghost](ghost.md) — 描述',
    'a.md': validFile('a'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'index-target-missing');
  assert.ok(f);
  assert.equal(f.line, 1);
});

test('未被索引的文件报 warn 且可自动修', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a'),
    'orphan.md': validFile('orphan'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'index-orphan');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.equal(f.file, 'orphan.md');
  assert.equal(f.fixable, true);
});

test('name 与文件名不一致报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('different-name'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'name-mismatch');
  assert.ok(f);
  assert.equal(f.fixable, true);
});

test('name 非 kebab-case 报 error', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [Bad](bad-name.md) — 描述',
    'bad-name.md': validFile('Bad_Name'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'name-not-kebab'));
});

test('缺 description 报 frontmatter-missing', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': '---\nname: a\ndescription:\nmetadata:\n  type: feedback\n---\n\n正文',
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'frontmatter-missing' && /description/.test(f.message)));
});

test('缺 metadata 报 frontmatter-missing', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': '---\nname: a\ndescription: 描述\n---\n\n正文',
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'frontmatter-missing' && /metadata/.test(f.message)));
});

test('wikilink 断链报 warn', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': `${validFile('a')}\n\n参见 [[不存在]]`,
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'wikilink-broken' && f.level === 'warn'));
});

test('wikilink 目标存在时不报', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n- [B](b.md) — 描述',
    'a.md': `${validFile('a')}\n\n参见 [[b]]`,
    'b.md': validFile('b'),
  });
  const findings = collectFindings(dir);
  assert.equal(findings.filter((f) => f.rule === 'wikilink-broken').length, 0);
});

test('CRLF 的 MEMORY.md 不误报', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\r\n- [B](b.md) — 描述\r\n',
    'a.md': validFile('a'),
    'b.md': validFile('b'),
  });
  const findings = collectFindings(dir);
  assert.deepEqual(findings, []);
});

test('索引行长度按 Unicode 码点计数', (t) => {
  const prefix = '- [A](a.md) — ';
  const exact = makeDir(t, {
    'MEMORY.md': prefix + '😀'.repeat(150 - [...prefix].length),
    'a.md': validFile('a'),
  });
  assert.equal(collectFindings(exact).filter((f) => f.rule === 'index-line-too-long').length, 0);

  const over = makeDir(t, {
    'MEMORY.md': prefix + '😀'.repeat(151 - [...prefix].length),
    'a.md': validFile('a'),
  });
  assert.equal(collectFindings(over).filter((f) => f.rule === 'index-line-too-long').length, 1);
});

test('代码块与行内代码里的 [[...]] 不当作 wikilink', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': [
      validFile('a'),
      '',
      '示例：`banned: [[/regex/, "说明"]]`',
      '',
      '```js',
      'const x = "[[not-a-link]]";',
      '```',
    ].join('\n'),
  });
  const findings = collectFindings(dir);
  assert.equal(findings.filter((f) => f.rule === 'wikilink-broken').length, 0);
});

test('summarize 统计各级别数量', () => {
  const s = summarize([
    { level: 'error', fixable: true },
    { level: 'error', fixable: false },
    { level: 'warn', fixable: true },
    { level: 'info', fixable: true },
  ]);
  assert.deepEqual(s, { error: 2, warn: 1, info: 1, fixable: 3 });
});
