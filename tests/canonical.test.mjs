import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter, parseIndexLine, formatIndexLine, INDEX_LINE_MAX, isValidDate } from '../scripts/lib/canonical.mjs';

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

test('空描述索引行能往返（I-1）', () => {
  const line = formatIndexLine('A', 'a.md', '');
  assert.equal(line, '- [A](a.md) — ');
  assert.deepEqual(parseIndexLine(line), { title: 'A', file: 'a.md', description: '' });
  assert.deepEqual(parseIndexLine(formatIndexLine('A', 'a.md', undefined)), {
    title: 'A',
    file: 'a.md',
    description: '',
  });
});

test('BOM 开头不影响 frontmatter 解析（I-2）', () => {
  const text = '﻿---\nname: foo\ndescription: bar\n---\n\n正文';
  const { frontmatter, body, errors } = parseFrontmatter(text);
  assert.equal(frontmatter.name, 'foo');
  assert.equal(frontmatter.description, 'bar');
  assert.equal(body, '正文');
  assert.deepEqual(errors, []);
});

test('CRLF 输入的 body 不残留 \\r（I-3）', () => {
  const text = '---\r\nname: foo\r\n---\r\n\r\n正文\r\n第二行';
  const { frontmatter, body } = parseFrontmatter(text);
  assert.equal(frontmatter.name, 'foo');
  assert.equal(body.includes('\r'), false);
  assert.equal(body, '正文\n第二行');
});

test('body 统一去掉围栏后的前导空行（I-3）', () => {
  const { body } = parseFrontmatter('---\nname: foo\n---\n\n\n\n正文');
  assert.equal(body, '正文');
});

test('空值解析为空字符串（M-1）', () => {
  const { frontmatter } = parseFrontmatter('---\nname: foo\ndescription:\nmetadata:\n  type: project\n---\n\n正文');
  assert.equal(frontmatter.description, '');
  assert.deepEqual(frontmatter.metadata, { type: 'project' });
});

test('闭合围栏按行锚定，正文首行是 # 标题 时不丢失（M-2）', () => {
  const text = '---\n\n# 标题\n\n---\n\n正文';
  const { frontmatter, body } = parseFrontmatter(text);
  assert.deepEqual(frontmatter, {});
  assert.equal(body, text);
});

test('正文中的水平分隔线不被当作 frontmatter 闭合（M-2）', () => {
  const text = '---\nname: foo\n---\n\n上半段\n\n---\n\n下半段';
  const { frontmatter, body } = parseFrontmatter(text);
  assert.equal(frontmatter.name, 'foo');
  assert.equal(body, '上半段\n\n---\n\n下半段');
});

test('无 key: value 的围栏整体按正文返回，不吞掉中段 ---（NEW-1）', () => {
  const text = '---\n这是一段正文\n---\n\n正文';
  const { frontmatter, body, errors } = parseFrontmatter(text);
  assert.deepEqual(frontmatter, {});
  assert.equal(body, text);
  assert.deepEqual(errors, []);
});

test('不以 --- 开头时，正文中段的 --- 不触发 frontmatter 解析（NEW-1）', () => {
  const text = '# 标题\n\n正文\n\n---\n\n下半段';
  const { frontmatter, body } = parseFrontmatter(text);
  assert.deepEqual(frontmatter, {});
  assert.equal(body, text);
});

test('含 YAML 注释行的 frontmatter 能正常解析（NEW-1）', () => {
  const text = '---\nname: a\ndescription: b\n# 维护说明\nmetadata:\n  type: user\n---\n\n正文';
  const { frontmatter, body, errors } = parseFrontmatter(text);
  assert.deepEqual(frontmatter, {
    name: 'a',
    description: 'b',
    metadata: { type: 'user' },
  });
  assert.equal(body, '正文');
  assert.deepEqual(errors, []);
});

test('围栏内只有注释、没有键值对时整段按正文返回（NEW-1）', () => {
  const text = '---\n# 维护说明\n---\n\n正文';
  const { frontmatter, body, errors } = parseFrontmatter(text);
  assert.deepEqual(frontmatter, {});
  assert.equal(body, text);
  assert.deepEqual(errors, []);
});

test('带引号的键能解析（NEW-1）', () => {
  const { frontmatter } = parseFrontmatter('---\n"name": a\n\'description\': b\n---\n\n正文');
  assert.equal(frontmatter.name, 'a');
  assert.equal(frontmatter.description, 'b');
});

test('非 ASCII 键能解析（NEW-1）', () => {
  const { frontmatter } = parseFrontmatter('---\n中文键: 值\nname: a\n---\n\n正文');
  assert.equal(frontmatter['中文键'], '值');
  assert.equal(frontmatter.name, 'a');
});

test('isValidDate 拒绝不存在的日期，接受合法日期（M-3）', () => {
  assert.equal(isValidDate('2026-11-29'), true);
  assert.equal(isValidDate('2026-02-28'), true);
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2025-02-29'), false);
  assert.equal(isValidDate('2026-02-31'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('2026-1-1'), false);
  assert.equal(isValidDate(''), false);
});

test('带引号的值会被剥离，不影响后续规则判定', () => {
  // 引号是合法的 YAML 写法；若保留引号，rules 会把 name/type 判成非法。
  const { frontmatter } = parseFrontmatter(
    '---\nname: "project-x"\ndescription: \'带引号描述\'\nmetadata:\n  type: "project"\n  as_of: "2026-01-01"\n---\n\n正文',
  );
  assert.equal(frontmatter.name, 'project-x');
  assert.equal(frontmatter.description, '带引号描述');
  assert.equal(frontmatter.metadata.type, 'project');
  assert.equal(frontmatter.metadata.as_of, '2026-01-01');
});
