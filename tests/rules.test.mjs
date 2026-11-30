import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectFindings, summarize, LEVELS } from '../scripts/lib/rules.mjs';
import { applyFixes } from '../scripts/lib/fixer.mjs';
import { parseIndexLine } from '../scripts/lib/canonical.mjs';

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

test('缺 MEMORY.md 报 error，且标为可自动修（tidy 会创建）', (t) => {
  const dir = makeDir(t, { 'a.md': validFile('a') });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'memory-md-missing');
  assert.equal(f?.level, 'error');
  assert.equal(f?.fixable, true, 'tidy 会创建空索引，fixable 应为 true');
});

test('缺 MEMORY.md 时仍把文件报成孤儿（交给 fixer 补索引）', (t) => {
  // 与「MEMORY.md 读取失败」区分：缺失时索引为空是事实，不算级联误报。
  const dir = makeDir(t, { 'a.md': validFile('a'), 'b.md': validFile('b') });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'memory-md-missing' && f.level === 'error'));
  assert.equal(findings.filter((f) => f.rule === 'index-orphan').length, 2);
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

test('type 不合法时不再额外校验 as_of', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'unknown', '\n  as_of: 2026/11/29'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'type-invalid'));
  // M-4：type 非法时 as_of 的必需性与格式都无从谈起，不应再报第二条 error。
  assert.equal(findings.filter((f) => f.rule === 'as-of-missing' || f.rule === 'as-of-invalid').length, 0);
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

test('M-1 文件名含 ) 的孤儿不可自动修，避免每轮追加脏行', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n',
    'a.md': validFile('a'),
    'a)b.md': validFile('a)b'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'index-orphan' && x.file === 'a)b.md');
  assert.ok(f);
  assert.equal(f.fixable, false);
  assert.match(f.message, /\)/);

  // 普通文件名仍可修。
  const normal = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n',
    'a.md': validFile('a'),
    'orphan.md': validFile('orphan'),
  });
  const ok = collectFindings(normal).find((x) => x.rule === 'index-orphan');
  assert.equal(ok.fixable, true);
});

test('索引文件名与磁盘一致（含前导空格）时不报孤儿', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [ a]( a.md) — 描述\n',
    ' a.md': validFile(' a'),
  });
  const findings = collectFindings(dir);
  assert.equal(findings.filter((f) => f.rule === 'index-orphan').length, 0);
});

test('超长文件名的孤儿不可自动修，避免每轮追加残行', (t) => {
  const longName = 'a'.repeat(141);
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n',
    'a.md': validFile('a'),
    [`${longName}.md`]: validFile(longName),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'index-orphan' && x.file === `${longName}.md`);
  assert.ok(f);
  assert.equal(f.fixable, false);
  assert.match(f.message, /过长|特殊字符/);
});

test('文件名含 ] 的孤儿不可自动修', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n',
    'a.md': validFile('a'),
    'a](b.md': validFile('a](b'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'index-orphan' && x.file === 'a](b.md');
  assert.ok(f);
  assert.equal(f.fixable, false);
  assert.match(f.message, /\]/);
});

test('普通文件名的孤儿可修，补进索引后能被解析回原文件名', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n',
    'a.md': validFile('a'),
    'orphan.md': validFile('orphan', '孤儿条目'),
  });
  const f = collectFindings(dir).find((x) => x.rule === 'index-orphan');
  assert.equal(f.fixable, true);

  applyFixes(dir, [f]);
  const line = readFileSync(join(dir, 'MEMORY.md'), 'utf8')
    .split(/\r?\n/)
    .find((l) => l.includes('orphan.md'));
  const parsed = parseIndexLine(line);
  assert.ok(parsed);
  assert.equal(parsed.file, 'orphan.md');
  assert.equal(parsed.title, 'orphan');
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

test('name 非 kebab-case 报 error 且不可自动修', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [Bad](bad-name.md) — 描述',
    'bad-name.md': validFile('Bad_Name'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'name-not-kebab');
  assert.ok(f);
  // I-1：fixer 只改 frontmatter 的 name、不改文件名，自动修会与 name-mismatch 互相覆盖。
  assert.equal(f.fixable, false);
});

test('name 与文件名一致但非 kebab 时只报 name-not-kebab，且不可自动修', (t) => {
  // 死循环场景：feedback_old.md / name: feedback_old。
  // 若 name-not-kebab 可自动修，fixer 会把 name 改成 feedback-old，
  // 下一轮就报 name-mismatch，再改回 feedback_old，反复无穷。
  const dir = makeDir(t, {
    'MEMORY.md': '- [Old](feedback_old.md) — 描述',
    'feedback_old.md': validFile('feedback_old'),
  });
  const findings = collectFindings(dir);
  assert.equal(findings.find((x) => x.rule === 'name-mismatch'), undefined);
  const f = findings.find((x) => x.rule === 'name-not-kebab');
  assert.ok(f);
  assert.equal(f.fixable, false);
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

test('frontmatter 未闭合报 frontmatter-malformed', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n\n正文里没有闭合分隔线',
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'frontmatter-malformed');
  assert.ok(f);
  assert.equal(f.level, 'error');
  assert.equal(f.file, 'a.md');
  assert.equal(f.fixable, false);
});

test('文件读取失败报 file-unreadable warn 且不中断其他文件', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n- [Bad](bad.md) — 描述',
    'a.md': validFile('a'),
    'bad.md': validFile('bad'),
  });
  // 真实文件权限在 CI/Windows 上不可靠，直接注入一个对 bad.md 抛 EACCES 的 readFile。
  const readFile = (path, encoding) => {
    if (path === join(dir, 'bad.md')) {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    }
    return readFileSync(path, encoding);
  };
  const findings = collectFindings(dir, { readFile });
  const f = findings.find((x) => x.rule === 'file-unreadable');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.equal(f.file, 'bad.md');
  assert.equal(f.fixable, false);
  // 读取失败的文件不参与其余检查，也不会让同目录的合法文件漏检。
  assert.equal(findings.filter((x) => x.file === 'bad.md' && x.rule !== 'file-unreadable').length, 0);
  assert.equal(findings.filter((x) => x.file === 'a.md' && x.level === 'error').length, 0);
});

test('MEMORY.md 读取失败时跳过孤儿检查', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a'),
    'b.md': validFile('b'),
  });
  const readFile = (path, encoding) => {
    if (path === join(dir, 'MEMORY.md')) {
      throw new Error('EACCES: permission denied');
    }
    return readFileSync(path, encoding);
  };
  const findings = collectFindings(dir, { readFile });
  assert.ok(findings.some((x) => x.rule === 'file-unreadable' && x.file === 'MEMORY.md'));
  // M-3：索引读失败时 indexed 为空，不能据此把每个文件都判成孤儿。
  assert.equal(findings.filter((x) => x.rule === 'index-orphan').length, 0);
  // 单个文件的检查不受影响。
  assert.equal(findings.filter((x) => x.file === 'a.md' && x.level === 'error').length, 0);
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
  // 两条描述刻意不同：本测试只关心 CRLF 索引解析，避免被 duplicate-description 干扰。
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\r\n- [B](b.md) — 描述\r\n',
    'a.md': validFile('a'),
    'b.md': descFile('b', '另一条完全不同的描述'),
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

// Task 9：同目录内两条记忆描述高度相似时提示重复（info 级，不自动修）。
const descFile = (name, description) =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: feedback\n---\n\n正文`;

test('duplicate-description：同目录描述完全相同的两条报 info', (t) => {
  const desc = '解释业务概念时用业务类比和影响范围，不要罗列接口签名';
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n- [B](b.md) — 描述',
    'a.md': descFile('a', desc),
    'b.md': descFile('b', desc),
  });
  const findings = collectFindings(dir).filter((f) => f.rule === 'duplicate-description');
  assert.equal(findings.length, 1);
  assert.equal(findings[0].level, 'info');
  assert.equal(findings[0].fixable, false);
  // 指向后者，并在消息里点名与之重复的前者，方便人工合并。
  assert.equal(findings[0].file, 'b.md');
  assert.match(findings[0].message, /a\.md/);
});

test('duplicate-description：描述不相似不报', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n- [B](b.md) — 描述',
    'a.md': descFile('a', '本地与远程分叉时用 merge'),
    'b.md': descFile('b', '禁止写数据库'),
  });
  assert.equal(collectFindings(dir).filter((f) => f.rule === 'duplicate-description').length, 0);
});

test('duplicate-description：描述完全相同按阈值 0.8 命中，跨目录不归本规则', (t) => {
  // 本规则只看同目录；跨项目由 promote 负责（similarity.test.mjs 覆盖）。
  const desc = '同样的描述内容测试';
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': descFile('a', desc),
  });
  assert.equal(collectFindings(dir).filter((f) => f.rule === 'duplicate-description').length, 0);
});

test('duplicate-description：三条互不相似时不互相连坐', (t) => {
  const dir = makeDir(t, {
    'MEMORY.md': '- [A](a.md) — 描述\n- [B](b.md) — 描述\n- [C](c.md) — 描述',
    'a.md': descFile('a', '本地与远程分叉时用 merge'),
    'b.md': descFile('b', '禁止写数据库'),
    'c.md': descFile('c', '解释时用类比'),
  });
  assert.equal(collectFindings(dir).filter((f) => f.rule === 'duplicate-description').length, 0);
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

const FEEDBACK = (name) =>
  `---\nname: ${name}\ndescription: ${name} 的描述\nmetadata:\n  type: feedback\n---\n`;

test('filename >=141 chars 的索引行标为不可自动修，不被截断销毁', (t) => {
  // 超长文件名截断后会切掉 `) — ` 结构，parseIndexLine 解析不回，若标 fixable
  // 会让 tidy 把它变成永不清不掉的残行，等于静默销毁索引记录。
  const longFile = `${'a'.repeat(141)}.md`;
  const dir = makeDir(t, {
    [longFile]: FEEDBACK('a'),
    'MEMORY.md': `- [X](${longFile}) — 描述\n`,
  });
  const findings = collectFindings(dir);
  const tooLong = findings.find((f) => f.rule === 'index-line-too-long');
  assert.equal(tooLong.fixable, false);
});

test('带引号的值不产生 type-invalid / as-of-invalid / name-mismatch', (t) => {
  const dir = makeDir(t, {
    'project-x.md':
      '---\nname: "project-x"\ndescription: "d"\nmetadata:\n  type: "project"\n  as_of: "2026-01-01"\n---\n',
    'MEMORY.md': '- [X](project-x.md) — d\n',
  });
  const rules = collectFindings(dir).map((f) => f.rule);
  assert.ok(!rules.includes('type-invalid'), rules.join(','));
  assert.ok(!rules.includes('as-of-invalid'), rules.join(','));
  assert.ok(!rules.includes('name-mismatch'), rules.join(','));
});

test('索引写 ./a.md 时不再重复追加孤儿索引', (t) => {
  const dir = makeDir(t, { 'a.md': FEEDBACK('a'), 'MEMORY.md': '- [A](./a.md) — d\n' });
  applyFixes(dir, collectFindings(dir));
  const mem = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.equal(mem.trim().split(/\r?\n/).length, 1, mem);
});

test('索引指向 ../ 越界目标时本目录同名文件仍报孤儿', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-rules-trav-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'outside'), { recursive: true });
  writeFileSync(join(root, 'outside', 'a.md'), 'x');
  writeFileSync(join(dir, 'a.md'), FEEDBACK('a'));
  writeFileSync(join(dir, 'MEMORY.md'), '- [A](../outside/a.md) — 越界\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const rules = collectFindings(dir).map((f) => f.rule);
  assert.ok(rules.includes('index-orphan'), rules.join(','));
});

test('wikilink 带 #锚点时不误报断链，真断链仍报', (t) => {
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '见 [[other#sec]] 与 [[missing#x]]\n',
    'other.md': FEEDBACK('other'),
    'MEMORY.md': '- [A](a.md) — a 的描述\n- [O](other.md) — other 的描述\n',
  });
  const broken = collectFindings(dir).filter((f) => f.rule === 'wikilink-broken');
  assert.equal(broken.length, 1);
  assert.match(broken[0].message, /missing#x/);
});

test('wikilink 带真实目录前缀时本层同名文件不顶替，子目录不存在则报断链', (t) => {
  // 回归：`[[sub/a]]` 指子目录里的 a，本层 a.md 不能顶替它，否则断链被漏报。
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '见 [[sub/a]]\n',
    'MEMORY.md': '- [A](a.md) — a 的描述\n',
  });
  const broken = collectFindings(dir).filter((f) => f.rule === 'wikilink-broken');
  assert.equal(broken.length, 1);
  assert.match(broken[0].message, /sub\/a/);
});

test('wikilink 指向真实存在的子目录文件时不报断链', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-rules-sub-'));
  const dir = join(root, 'memory');
  mkdirSync(join(dir, 'sub'), { recursive: true });
  writeFileSync(join(dir, 'a.md'), `${FEEDBACK('a')}见 [[sub/b]]\n`);
  writeFileSync(join(dir, 'sub', 'b.md'), FEEDBACK('b'));
  writeFileSync(join(dir, 'MEMORY.md'), '- [A](a.md) — a 的描述\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(
    collectFindings(dir).filter((f) => f.rule === 'wikilink-broken').length,
    0,
  );
});

test('wikilink 的 ../ 越界目标按断链报告', (t) => {
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '见 [[../elsewhere/a]]\n',
    'MEMORY.md': '- [A](a.md) — a 的描述\n',
  });
  const broken = collectFindings(dir).filter((f) => f.rule === 'wikilink-broken');
  assert.equal(broken.length, 1);
});

test('wikilink ./ 前缀仍按本层文件名匹配', (t) => {
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '见 [[./b]]\n',
    'b.md': FEEDBACK('b'),
    'MEMORY.md': '- [A](a.md) — a 的描述\n- [B](b.md) — b 的描述\n',
  });
  assert.equal(
    collectFindings(dir).filter((f) => f.rule === 'wikilink-broken').length,
    0,
  );
});

test('嵌套引号的描述不被二次剥引号（索引补行保留内层引号）', (t) => {
  // parseFrontmatter 已剥一层；rules/fixer/search 若再剥一层，`'"x"'` 会变成 `x`。
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: \'"x"\' \nmetadata:\n  type: feedback\n---\n',
  });
  const orphan = collectFindings(dir).find((f) => f.rule === 'index-orphan');
  assert.ok(orphan?.fixable);
  applyFixes(dir, collectFindings(dir));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('"x"'), `索引行应保留内层引号：${md}`);
});
