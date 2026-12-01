import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectFindings } from '../scripts/lib/rules.mjs';

function makeDir(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'mg-struct-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

const FEEDBACK = (name) =>
  `---\nname: ${name}\ndescription: ${name} 的描述\nmetadata:\n  type: feedback\n---\n`;

const withType = (name, type, extra = '') =>
  `---\nname: ${name}\ndescription: ${name} 的描述\nmetadata:\n  type: ${type}${extra}\n---\n\n正文\n`;

const rulesOf = (findings, rule) => findings.filter((f) => f.rule === rule);

// ---- description 长度与占位 ----

test('description 超过 150 字符报 description-too-long 且可自动修', (t) => {
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: ${'长'.repeat(151)}\nmetadata:\n  type: feedback\n---\n\n正文`,
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'description-too-long');
  assert.ok(f);
  assert.equal(f.level, 'error');
  assert.equal(f.fixable, true);
});

test('description 恰好 150 字符不报', (t) => {
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: ${'长'.repeat(150)}\nmetadata:\n  type: feedback\n---\n\n正文`,
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'description-too-long').length, 0);
});

test('description 是占位符时报 description-placeholder，且不可自动修', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: （待补充描述）\nmetadata:\n  type: feedback\n---\n\n正文',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'description-placeholder');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.equal(f.fixable, false);
});

test('description 超长时不重复报占位符', (t) => {
  // 两条互斥：超长说明内容很足，不可能恰好是占位文本；用 else-if 保证只报一条。
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: ${'长'.repeat(151)}\nmetadata:\n  type: feedback\n---\n\n正文`,
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const findings = collectFindings(dir);
  assert.equal(rulesOf(findings, 'description-placeholder').length, 0);
});

// ---- 文件名前缀与 type ----

test('文件名前缀与 type 不一致报 type-prefix-mismatch', (t) => {
  const dir = makeDir(t, {
    'feedback-thing.md': withType('feedback-thing', 'project', '\n  as_of: 2026-01-01'),
    'MEMORY.md': '- [T](feedback-thing.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'type-prefix-mismatch');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.equal(f.fixable, false);
  assert.match(f.message, /feedback-/);
  assert.match(f.message, /project/);
});

test('文件名前缀与 type 一致时不报 type-prefix-mismatch', (t) => {
  const dir = makeDir(t, {
    'feedback-thing.md': FEEDBACK('feedback-thing') + '\n正文',
    'MEMORY.md': '- [T](feedback-thing.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'type-prefix-mismatch').length, 0);
});

test('无类型前缀的文件不参与 type-prefix 检查', (t) => {
  const dir = makeDir(t, {
    'thing.md': FEEDBACK('thing') + '\n正文',
    'MEMORY.md': '- [T](thing.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'type-prefix-mismatch').length, 0);
});

test('type 非法时不叠加报 type-prefix-mismatch', (t) => {
  const dir = makeDir(t, {
    'feedback-thing.md': withType('feedback-thing', 'bogus'),
    'MEMORY.md': '- [T](feedback-thing.md) — 描述',
  });
  const findings = collectFindings(dir);
  assert.ok(rulesOf(findings, 'type-invalid').length > 0);
  assert.equal(rulesOf(findings, 'type-prefix-mismatch').length, 0);
});

// ---- 正文为空 ----

test('正文为空的记忆报 body-empty warn', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n   \n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'body-empty');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.equal(f.fixable, false);
});

test('正文只有代码块不算空', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n```js\nconst a = 1;\n```\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'body-empty').length, 0);
});

// ---- as_of 未来日期 ----

test('as_of 是未来日期报 as-of-future warn', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: project\n  as_of: 2999-01-01\n---\n\n正文',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'as-of-future');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.equal(f.fixable, false);
});

test('as_of 是今天不报未来日期', (t) => {
  const now = new Date(2026, 10, 30);
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: project\n  as_of: 2026-11-30\n---\n\n正文',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir, { now }), 'as-of-future').length, 0);
});

test('本地日期判断：UTC 已跨天但本地仍是当天时不算未来', (t) => {
  // 用户在 UTC+8 的 00:30 写下当天日期，UTC 还是前一天 16:30。
  // 若用 UTC 日期算「今天」，这里会误报。
  const now = new Date(2026, 10, 30, 0, 30);
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: project\n  as_of: 2026-11-30\n---\n\n正文',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir, { now }), 'as-of-future').length, 0);
});

test('as_of 非法时不叠加报 as-of-future', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: project\n  as_of: 2999-13-45\n---\n\n正文',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const findings = collectFindings(dir);
  assert.ok(rulesOf(findings, 'as-of-invalid').length > 0);
  assert.equal(rulesOf(findings, 'as-of-future').length, 0);
});

// ---- 索引重复行 ----

test('同一文件在索引里出现两次报 index-duplicate 且可自动修', (t) => {
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '\n正文',
    'MEMORY.md': '- [A](a.md) — 描述\n- [A](a.md) — 描述\n',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'index-duplicate');
  assert.ok(f);
  assert.equal(f.level, 'error');
  assert.equal(f.fixable, true);
  assert.equal(f.line, 2);
});

test('索引重复行不再重复报超长', (t) => {
  // 重复行注定被删，再报它超长只会增加噪音。
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '\n正文',
    'MEMORY.md': `- [A](a.md) — ${'长'.repeat(200)}\n- [A](a.md) — 描述\n`,
  });
  const findings = collectFindings(dir);
  assert.equal(rulesOf(findings, 'index-duplicate').length, 1);
  assert.equal(findings.filter((x) => x.rule === 'index-line-too-long' && x.line === 2).length, 0);
});

test('./a.md 与 a.md 指向同一文件也算重复索引', (t) => {
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '\n正文',
    'MEMORY.md': '- [A](a.md) — 描述\n- [A](./a.md) — 描述\n',
  });
  assert.equal(rulesOf(collectFindings(dir), 'index-duplicate').length, 1);
});

test('不同文件各出现一次不报重复', (t) => {
  const dir = makeDir(t, {
    'a.md': FEEDBACK('a') + '\n正文',
    'b.md': FEEDBACK('b') + '\n正文',
    'MEMORY.md': '- [A](a.md) — 描述\n- [B](b.md) — 描述\n',
  });
  assert.equal(rulesOf(collectFindings(dir), 'index-duplicate').length, 0);
});

// ---- 正文重复段落 ----

const LONG_A = '这是一段足够长的正文，用来测试重复段落检测是否会在两段高度相似时正确报告问题。';
const LONG_B = '这是另一段足够长的正文，内容和上面那段差不多，只是措辞略有不同，依然高度相似。';

test('同一文件里两段完全相同报 body-duplicate-paragraph', (t) => {
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n${LONG_A}\n\n${LONG_A}\n`,
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'body-duplicate-paragraph');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.equal(f.fixable, false);
});

test('段落不相似时不报 body-duplicate-paragraph', (t) => {
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n${LONG_A}\n\n${LONG_B}\n`,
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'body-duplicate-paragraph').length, 0);
});

test('短段落不参与重复检测，避免列表项误报', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n- 同一句\n\n- 同一句\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'body-duplicate-paragraph').length, 0);
});

test('代码块里的重复内容不报 body-duplicate-paragraph', (t) => {
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n\`\`\`js\n${LONG_A}\n\`\`\`\n\n\`\`\`js\n${LONG_A}\n\`\`\`\n`,
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'body-duplicate-paragraph').length, 0);
});

test('一段对多段重复时每段只报一次', (t) => {
  // 三个相同段落：第 2、3 段各报一次，且每次只与最近的前一段配对。
  const dir = makeDir(t, {
    'a.md': `---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n${LONG_A}\n\n${LONG_A}\n\n${LONG_A}\n`,
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'body-duplicate-paragraph').length, 2);
});

// ---- 表格结构 ----

test('表格缺分隔行报 table-malformed', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n| 列1 | 列2 |\n| a | b |\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'table-malformed');
  assert.ok(f);
  assert.equal(f.level, 'warn');
  assert.match(f.message, /分隔行/);
});

test('表格行列数与表头不一致报 table-malformed', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n| 列1 | 列2 |\n|---|---|\n| a | b | c |\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  const f = collectFindings(dir).find((x) => x.rule === 'table-malformed');
  assert.ok(f);
  assert.match(f.message, /3 列/);
});

test('结构完整的表格不报 table-malformed', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n| 列1 | 列2 |\n|---|---|\n| a | b |\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'table-malformed').length, 0);
});

test('代码块里的表格样式不报 table-malformed', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n```\n| 列1 | 列2 |\n| a | b | c |\n```\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'table-malformed').length, 0);
});

test('转义的 \\| 不当作列分隔', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n| 列1 | 列2 |\n|---|---|\n| a\\|b | c |\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'table-malformed').length, 0);
});

test('单行以 | 开头的普通文字不误判成表格', (t) => {
  const dir = makeDir(t, {
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n| 这只是一行普通文字\n',
    'MEMORY.md': '- [A](a.md) — 描述',
  });
  assert.equal(rulesOf(collectFindings(dir), 'table-malformed').length, 0);
});
