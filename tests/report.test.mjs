import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderText, renderJson } from '../scripts/lib/report.mjs';

const clean = {
  dir: '/mem/a',
  findings: [],
  summary: { error: 0, warn: 0, info: 0, fixable: 0 },
  changes: [],
};

const dirty = {
  dir: '/mem/b',
  findings: [
    { rule: 'index-line-too-long', level: 'error', file: 'MEMORY.md', line: 3, message: '索引行 200 字符，超过 150', fixable: true },
    { rule: 'wikilink-broken', level: 'warn', file: 'a.md', message: '[[x]] 目标不存在', fixable: false },
  ],
  summary: { error: 1, warn: 1, info: 0, fixable: 1 },
  changes: [{ rule: 'index-line-too-long', file: 'MEMORY.md', line: 3, before: 'old', after: 'new' }],
};

test('renderText 无问题时输出目录与「无问题」', () => {
  const out = renderText([clean]);
  assert.ok(out.includes('/mem/a'));
  assert.ok(out.includes('无问题'));
});

test('renderText 输出级别、位置、消息与汇总', () => {
  const out = renderText([dirty]);
  assert.ok(out.includes('ERROR MEMORY.md:3'));
  assert.ok(out.includes('WARN  a.md'));
  assert.ok(out.includes('合计 error 1  warn 1  info 0；可自动修 1'));
  assert.ok(out.includes('已修复 1 处'));
  assert.ok(out.includes('index-line-too-long  MEMORY.md:3'));
});

test('renderText 空结果返回空字符串', () => {
  assert.equal(renderText([]), '');
});

test('renderJson 输出合法 JSON 且 ok 依据 error 判定', () => {
  const ok = JSON.parse(renderJson([clean]));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.results[0].changes, []);

  const bad = JSON.parse(renderJson([dirty]));
  assert.equal(bad.ok, false);
  assert.equal(bad.results[0].findings.length, 2);
  assert.equal(bad.results[0].changes.length, 1);
});

test('renderJson 空结果', () => {
  assert.deepEqual(JSON.parse(renderJson([])), { ok: true, results: [] });
});
