import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchMemoryDirs } from '../scripts/lib/search.mjs';
import { encodeProjectPath } from '../scripts/lib/store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECALL = join(HERE, '..', 'scripts', 'recall.mjs');

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'mg-search-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'bg.md'),
    '---\nname: build-jdk21\ndescription: 构建必须用 JDK 21\nmetadata:\n  type: reference\n  as_of: 2026-11-20\n---\n\n默认 JDK 23 会让 Lombok 静默失效',
  );
  writeFileSync(
    join(dir, 'other.md'),
    '---\nname: other\ndescription: 无关条目\nmetadata:\n  type: feedback\n---\n\n内容',
  );
  writeFileSync(join(dir, 'MEMORY.md'), '- [构建](bg.md) — 构建必须用 JDK 21');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

function runRecall(args, env = {}, cwd) {
  return spawnSync(process.execPath, [RECALL, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    cwd,
  });
}

test('searchMemoryDirs 命中 description', (t) => {
  const dir = setup(t);
  const hits = searchMemoryDirs([dir], 'JDK');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'build-jdk21');
  assert.equal(hits[0].type, 'reference');
  assert.equal(hits[0].as_of, '2026-11-20');
  assert.equal(hits[0].file, 'bg.md');
  assert.equal(hits[0].dir, dir);
  // 命中 description 时不需要正文片段。
  assert.deepEqual(hits[0].snippets, []);
});

test('searchMemoryDirs 命中正文并给出片段', (t) => {
  const dir = setup(t);
  const hits = searchMemoryDirs([dir], 'Lombok');
  assert.equal(hits.length, 1);
  assert.ok(hits[0].snippets.length > 0);
  assert.ok(hits[0].snippets[0].includes('Lombok'));
});

test('searchMemoryDirs 大小写不敏感', (t) => {
  const dir = setup(t);
  assert.equal(searchMemoryDirs([dir], 'jdk').length, 1);
  assert.equal(searchMemoryDirs([dir], 'lOMBOK').length, 1);
});

test('searchMemoryDirs 匹配 name 且不产生片段', (t) => {
  const dir = setup(t);
  const hits = searchMemoryDirs([dir], 'build-jdk');
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].snippets, []);
});

test('searchMemoryDirs 无命中返回空数组', (t) => {
  const dir = setup(t);
  assert.equal(searchMemoryDirs([dir], 'zzzz').length, 0);
});

test('searchMemoryDirs 跳过 MEMORY.md', (t) => {
  const dir = setup(t);
  assert.equal(searchMemoryDirs([dir], '构建').length, 1);
  writeFileSync(join(dir, 'MEMORY.md'), '只出现在索引里的词');
  assert.equal(searchMemoryDirs([dir], '只出现在索引里的词').length, 0);
});

test('searchMemoryDirs 安全跳过不存在的目录和读不了的文件', (t) => {
  const dir = setup(t);
  // 目录被当成 .md 文件读取时会抛 EISDIR；应跳过而不是让整次检索失败。
  mkdirSync(join(dir, 'broken.md'));
  const hits = searchMemoryDirs([join(dir, '__missing__'), dir], 'Lombok');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'build-jdk21');
});

test('searchMemoryDirs 无 frontmatter 时用文件名兜底', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-search-plain-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plain-note.md'), '关键词 needle 在正文里');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const hits = searchMemoryDirs([dir], 'needle');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'plain-note');
  assert.equal(hits[0].description, '');
  assert.equal(hits[0].type, null);
  assert.equal(hits[0].as_of, null);
});

test('searchMemoryDirs 汇总多个目录', (t) => {
  const a = setup(t);
  const root = mkdtempSync(join(tmpdir(), 'mg-search-b-'));
  const b = join(root, 'memory');
  mkdirSync(b, { recursive: true });
  writeFileSync(join(b, 'dup.md'), '---\nname: another-jdk\ndescription: 另一条 JDK 记录\n---\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const hits = searchMemoryDirs([a, b], 'jdk');
  assert.equal(hits.length, 2);
});

test('searchMemoryDirs 片段偏移不受小写变长字符影响', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-search-unicode-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  // İ (U+0130) 小写后是 2 个 UTF-16 单元，会令小写串下标大于原文下标；
  // 偏移量需超过片段半径（40），否则错误下标仍可能碰巧覆盖关键词。
  writeFileSync(join(dir, 'unicode.md'), `${'İ'.repeat(80)} 关键词 NEEDLE 出现在这里`);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const hits = searchMemoryDirs([dir], 'needle');
  assert.equal(hits.length, 1);
  assert.ok(hits[0].snippets.length > 0);
  assert.ok(hits[0].snippets[0].includes('NEEDLE'), hits[0].snippets[0]);
});

test('searchMemoryDirs 检索大写扩展名 .MD 文件', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-search-upper-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'NOTE.MD'), '---\nname: upper-note\ndescription: 大写扩展名条目\n---\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const hits = searchMemoryDirs([dir], '大写扩展名');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].file, 'NOTE.MD');
});

test('searchMemoryDirs 匹配希腊文词尾 sigma 的三种写法', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-search-sigma-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'sigma.md'), '---\nname: sigma\n---\n\nODYSSEUS ΑΣ 词尾 sigma 测试');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // 整串小写按上下文把词尾 ΑΣ 折叠为 ς；三种写法都应命中同一条。
  for (const keyword of ['ας', 'ΑΣ', 'ασ']) {
    const hits = searchMemoryDirs([dir], keyword);
    assert.equal(hits.length, 1, keyword);
    assert.ok(hits[0].snippets[0].includes('ΑΣ'), hits[0].snippets[0]);
  }
});

test('searchMemoryDirs 空关键词返回空数组', (t) => {
  const dir = setup(t);
  assert.deepEqual(searchMemoryDirs([dir], ''), []);
});

test('recall CLI：flag 在前时仍能提取关键词', (t) => {
  const dir = setup(t);
  const r = runRecall(['--memory-dir', dir, 'JDK']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /build-jdk21/);
  assert.match(r.stdout, /找到 1 条/);
});

test('recall CLI：--all 在前时仍能提取关键词', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-recall-all-'));
  const home = join(root, 'home');
  const mem = join(root, 'projects', 'D--projects-x', 'memory');
  mkdirSync(mem, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(mem, 'a.md'), '---\nname: build-jdk21\ndescription: 构建必须用 JDK 21\n---\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { CLAUDE_PROJECTS_DIR: join(root, 'projects'), HOME: home, USERPROFILE: home };
  for (const args of [['--all', 'JDK'], ['JDK', '--all']]) {
    const r = runRecall(args, env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /build-jdk21/);
  }
});

test('recall CLI：默认范围包含 personal store', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-recall-default-'));
  const home = join(root, 'home');
  const cwd = join(root, 'proj');
  const personal = join(home, '.claude', 'memory', 'personal');
  mkdirSync(personal, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(
    join(personal, 'pref.md'),
    '---\nname: personal-pref\ndescription: 跨项目共性偏好 personal-only-kw\n---\n',
  );
  // 当前项目 memory 只有内容，不含该关键词，确保命中来自 personal。
  const projectMem = join(root, 'projects', encodeProjectPath(cwd), 'memory');
  mkdirSync(projectMem, { recursive: true });
  writeFileSync(join(projectMem, 'p.md'), '---\nname: project-note\ndescription: 项目内条目\n---\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { CLAUDE_PROJECTS_DIR: join(root, 'projects'), HOME: home, USERPROFILE: home };
  const r = runRecall(['personal-only-kw'], env, cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /personal-pref/);
});

test('recall CLI：默认范围包含 ~/.claude/rules（promote 的新落点）', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-recall-rules-'));
  const home = join(root, 'home');
  const cwd = join(root, 'proj');
  const rules = join(home, '.claude', 'rules');
  mkdirSync(rules, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  // 规则文件不带 frontmatter，只有正文。
  writeFileSync(join(rules, 'explanation-style.md'), '解释先从使用者视角讲，rules-only-kw。\n');
  const projectMem = join(root, 'projects', encodeProjectPath(cwd), 'memory');
  mkdirSync(projectMem, { recursive: true });
  writeFileSync(join(projectMem, 'p.md'), '---\nname: project-note\ndescription: 项目内条目\n---\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { CLAUDE_PROJECTS_DIR: join(root, 'projects'), HOME: home, USERPROFILE: home };
  const r = runRecall(['rules-only-kw'], env, cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rules/);
});

test('recall CLI：personal 为空时默认范围不因缺失报错', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-recall-nopersonal-'));
  const home = join(root, 'home');
  const cwd = join(root, 'proj');
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const projectMem = join(root, 'projects', encodeProjectPath(cwd), 'memory');
  mkdirSync(projectMem, { recursive: true });
  writeFileSync(join(projectMem, 'p.md'), '---\nname: project-note\ndescription: 项目内关键词\n---\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { CLAUDE_PROJECTS_DIR: join(root, 'projects'), HOME: home, USERPROFILE: home };
  const r = runRecall(['项目内关键词'], env, cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /project-note/);
});

test('recall CLI：以单个连字符开头的关键词不被当成 flag', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-recall-dash-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'jvm.md'), '---\nname: jvm-args\ndescription: JVM 参数\n---\n\n启动加 -Xmx2g');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const args of [
    ['--memory-dir', dir, '-Xmx'],
    ['--memory-dir', dir, '--', '-Xmx'],
  ]) {
    const r = runRecall(args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /jvm-args/);
    assert.match(r.stdout, /-Xmx2g/);
  }
});

test('recall CLI：缺少关键词报用法错误', () => {
  const r = runRecall(['--memory-dir', tmpdir()]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /用法/);
});

test('recall CLI：--memory-dir 缺值时报错退出', () => {
  const r = runRecall(['JDK', '--memory-dir']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--memory-dir/);
});

test('recall CLI：--scope 取值非法时报错退出，不静默降级成 project', (t) => {
  // 回归：`--scope bogus` 曾静默落 project，「所有项目」的请求看起来生效实际没查。
  const dir = setup(t);
  const r = runRecall(['JDK', '--scope', 'bogus', '--memory-dir', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--scope/);
});

test('recall CLI：--all 与 --scope 冲突时报错退出，不静默取其一', (t) => {
  // 回归：曾静默以 --all 优先，用户以为查的是 user 范围，实际查了全部项目。
  const dir = setup(t);
  for (const args of [
    ['JDK', '--all', '--scope', 'user'],
    ['JDK', '--scope', 'user', '--all'],
  ]) {
    const r = runRecall([...args, '--memory-dir', dir]);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /冲突/);
  }
});

test('recall CLI：--all 与 --scope all 同时给出不报错', (t) => {
  const dir = setup(t);
  const r = runRecall(['JDK', '--all', '--scope', 'all', '--memory-dir', dir]);
  assert.equal(r.status, 0, r.stderr);
});
