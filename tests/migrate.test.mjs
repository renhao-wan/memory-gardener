import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { userRulesDir, personalMemoryDir } from '../scripts/lib/store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATE = join(HERE, '..', 'scripts', 'migrate.mjs');

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'mg-migrate-'));
  const from = join(root, 'personal');
  const to = join(root, 'rules');
  mkdirSync(from, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, from, to };
}

const FM = (name, description, type) =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: ${type}\n---\n\n正文内容`;

function runMigrate(args) {
  return spawnSync(process.execPath, [MIGRATE, ...args], { encoding: 'utf8' });
}

test('userRulesDir 指向 ~/.claude/rules', () => {
  assert.equal(userRulesDir('/home/u'), join('/home/u', '.claude', 'rules'));
});

test('personalMemoryDir 仍指向历史位置', () => {
  assert.ok(personalMemoryDir('/home/u').endsWith(join('.claude', 'memory', 'personal')));
});

test('migrate 预览不写盘、不删源文件', (t) => {
  const { from, to } = setup(t);
  writeFileSync(join(from, 'feedback-style.md'), FM('feedback-style', '解释风格', 'feedback'));

  const r = runMigrate(['--from', from, '--to', to]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /待迁移/);
  assert.match(r.stdout, /加 --apply/);
  assert.equal(existsSync(to), false, '预览不应创建目标目录');
  assert.ok(existsSync(join(from, 'feedback-style.md')), '预览不应删源文件');
});

test('migrate --apply 把 feedback 写成纯正文规则，并备份源文件', (t) => {
  const { from, to } = setup(t);
  writeFileSync(join(from, 'feedback-style.md'), FM('feedback-style', '解释风格', 'feedback'));

  const r = runMigrate(['--from', from, '--to', to, '--apply']);
  assert.equal(r.status, 0, r.stderr);

  const target = join(to, 'feedback-style.md');
  assert.ok(existsSync(target), '应写入规则目录');
  const text = readFileSync(target, 'utf8');
  assert.equal(text, '正文内容\n', '规则文件只保留正文，不带 memory frontmatter');
  assert.ok(!text.includes('---'), '不应保留 frontmatter');

  assert.equal(existsSync(join(from, 'feedback-style.md')), false, '源文件应被移走');
  const backups = readdirSync(from).filter((f) => f.startsWith('feedback-style.md.bak-'));
  assert.equal(backups.length, 1, '源文件应留一份备份');
});

test('migrate 跳过 project 与 reference，只迁 user/feedback', (t) => {
  const { from, to } = setup(t);
  writeFileSync(join(from, 'project-x.md'), FM('project-x', '项目进展', 'project'));
  writeFileSync(join(from, 'ref-dash.md'), FM('ref-dash', '看板地址', 'reference'));
  writeFileSync(join(from, 'user-role.md'), FM('user-role', '角色', 'user'));

  const r = runMigrate(['--from', from, '--to', to, '--apply']);
  assert.equal(r.status, 0, r.stderr);

  assert.ok(existsSync(join(to, 'user-role.md')), 'user 应迁移');
  assert.equal(existsSync(join(to, 'project-x.md')), false, 'project 不应迁移');
  assert.equal(existsSync(join(to, 'ref-dash.md')), false, 'reference 不应迁移');
  // 跳过的文件原样留在源目录。
  assert.ok(existsSync(join(from, 'project-x.md')));
  assert.ok(existsSync(join(from, 'ref-dash.md')));
});

test('migrate 在目标已有不同内容时跳过，不覆盖', (t) => {
  const { from, to } = setup(t);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'feedback-style.md'), '用户手写的内容\n');
  writeFileSync(join(from, 'feedback-style.md'), FM('feedback-style', '解释风格', 'feedback'));

  const r = runMigrate(['--from', from, '--to', to, '--apply']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /需人工合并/);
  assert.equal(readFileSync(join(to, 'feedback-style.md'), 'utf8'), '用户手写的内容\n');
  assert.ok(existsSync(join(from, 'feedback-style.md')), '冲突时源文件保留');
});

test('migrate 在目标已有相同内容时只删源文件', (t) => {
  const { from, to } = setup(t);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'feedback-style.md'), '正文内容\n');
  writeFileSync(join(from, 'feedback-style.md'), FM('feedback-style', '解释风格', 'feedback'));

  const r = runMigrate(['--from', from, '--to', to, '--apply']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /仅移除源文件/);
  assert.equal(readFileSync(join(to, 'feedback-style.md'), 'utf8'), '正文内容\n');
  assert.equal(existsSync(join(from, 'feedback-style.md')), false);
});

test('migrate 在源目录清空后备份并移除 MEMORY.md', (t) => {
  const { from, to } = setup(t);
  writeFileSync(join(from, 'feedback-style.md'), FM('feedback-style', '解释风格', 'feedback'));
  writeFileSync(join(from, 'MEMORY.md'), '- [风格](feedback-style.md) — 解释风格\n');

  const r = runMigrate(['--from', from, '--to', to, '--apply']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(from, 'MEMORY.md')), false, '源目录清空后索引应被移除');
  assert.equal(readdirSync(from).filter((f) => f.startsWith('MEMORY.md.bak-')).length, 1);
});

test('migrate 源目录仍有跳过的文件时保留 MEMORY.md', (t) => {
  const { from, to } = setup(t);
  writeFileSync(join(from, 'feedback-style.md'), FM('feedback-style', '解释风格', 'feedback'));
  writeFileSync(join(from, 'project-x.md'), FM('project-x', '项目进展', 'project'));
  writeFileSync(join(from, 'MEMORY.md'), '- [风格](feedback-style.md) — 解释风格\n');

  const r = runMigrate(['--from', from, '--to', to, '--apply']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(from, 'MEMORY.md')), '还有跳过的文件时索引保留');
});

test('migrate --json 输出结构化结果', (t) => {
  const { from, to } = setup(t);
  writeFileSync(join(from, 'feedback-style.md'), FM('feedback-style', '解释风格', 'feedback'));

  const r = runMigrate(['--from', from, '--to', to, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.applied, false);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].status, 'migrate');
});

test('migrate 源目录不存在时友好退出', () => {
  const r = runMigrate(['--from', join(tmpdir(), 'mg-definitely-missing-dir'), '--json']);
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.deepEqual(parsed.items, []);
});

test('migrate 缺值时报错退出 2', () => {
  const r = runMigrate(['--from']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--from/);
});
