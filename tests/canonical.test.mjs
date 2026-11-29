import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter, parseIndexLine, formatIndexLine, INDEX_LINE_MAX } from '../scripts/lib/canonical.mjs';

test('parseFrontmatter 拆出 frontmatter 与正文', () => {
  const text = '---\nname: foo\ndescription: bar\nmetadata:\n  type: project\n---\n\n正文内容';
  const { frontmatter, body } = parseFrontmatter(text);
  assert.equal(frontmatter.name, 'foo');
  assert.equal(frontmatter.description, 'bar');
  assert.deepEqual(frontmatter.metadata, { type: 'project' });
  assert.equal(body.trim(), '正文内容');
});

test('parseFrontmatter 无 frontmatter 时返回空对象和原文', () => {
  const { frontmatter, body } = parseFrontmatter('只有正文');
  assert.deepEqual(frontmatter, {});
  assert.equal(body, '只有正文');
});

test('parseFrontmatter 未闭合时记错误', () => {
  const { errors } = parseFrontmatter('---\nname: foo\n没有闭合');
  assert.ok(errors.length > 0);
});

test('parseIndexLine 解析标准索引行', () => {
  const line = '- [插件共用资产](ccgui-plugin-shared-assets.md) — npm 包与构建插槽';
  const parsed = parseIndexLine(line);
  assert.equal(parsed.title, '插件共用资产');
  assert.equal(parsed.file, 'ccgui-plugin-shared-assets.md');
  assert.equal(parsed.description, 'npm 包与构建插槽');
});

test('parseIndexLine 非索引行返回 null', () => {
  assert.equal(parseIndexLine('**架构与规范**'), null);
  assert.equal(parseIndexLine(''), null);
});

test('formatIndexLine 生成标准格式', () => {
  const line = formatIndexLine('标题', 'a.md', '描述');
  assert.equal(line, '- [标题](a.md) — 描述');
});

test('INDEX_LINE_MAX 是 150', () => {
  assert.equal(INDEX_LINE_MAX, 150);
});
