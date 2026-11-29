import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  encodeProjectPath,
  personalMemoryDir,
  projectMemoryDir,
  listProjectMemoryDirs,
  resolveScope,
} from '../scripts/lib/store.mjs';

// 上游 hash36 的独立实现，用于校验截断后缀。
function expectedHash36(value) {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) {
    h = ((h << 5) - h + value.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

test('encodeProjectPath 把非字母数字替换成连字符', () => {
  assert.equal(encodeProjectPath('D:\\projects\\notes\\x'), 'D--projects-notes-x');
  assert.equal(encodeProjectPath('/home/u/proj'), '-home-u-proj');
});

test('encodeProjectPath 不依赖 cwd，也不把相对路径扩展成绝对路径', () => {
  assert.equal(encodeProjectPath('proj'), 'proj');
  assert.equal(encodeProjectPath('a/b'), 'a-b');
});

test('encodeProjectPath 超过 200 字符时截断并追加 hash36', () => {
  const longPath = `/${'a'.repeat(120)}/${'b'.repeat(120)}`;
  const encoded = encodeProjectPath(longPath);
  const plain = encoded.slice(0, 200);

  assert.equal(encoded.length > 200, true);
  assert.equal(encoded.slice(0, 200), plain);
  assert.equal(encoded[200], '-');
  const hash = encoded.slice(201);
  assert.match(hash, /^[0-9a-z]+$/);
  assert.equal(hash, expectedHash36(longPath));
  // 200 字符边界内的路径不应有后缀。
  const justFit = `/${'c'.repeat(99)}`; // 100 字符，编码后 100
  assert.equal(encodeProjectPath(justFit), `-${'c'.repeat(99)}`);
});

test('personalMemoryDir 指向 ~/.claude/memory/personal', () => {
  const dir = personalMemoryDir('/home/u');
  assert.ok(dir.endsWith(join('.claude', 'memory', 'personal')));
});

test('personalMemoryDir 传 null 时回落到 homedir()', () => {
  assert.equal(personalMemoryDir(null), join(homedir(), '.claude', 'memory', 'personal'));
});

test('projectMemoryDir 传 null 时抛出可读错误', () => {
  assert.throws(() => projectMemoryDir(null), /cwd/);
});

test('listProjectMemoryDirs 跳过空目录', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-store-'));
  try {
    const a = join(root, 'proj-a', 'memory');
    const b = join(root, 'proj-b', 'memory');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(join(a, 'MEMORY.md'), '- [x](x.md) — y');
    const dirs = listProjectMemoryDirs(root);
    assert.equal(dirs.length, 1);
    assert.ok(dirs[0].includes('proj-a'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('listProjectMemoryDirs 在 projectsRoot 不是目录时返回空数组', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-store-file-'));
  try {
    const file = join(root, 'not-a-dir');
    writeFileSync(file, 'x');
    assert.deepEqual(listProjectMemoryDirs(file), []);
    assert.deepEqual(listProjectMemoryDirs(join(root, 'missing')), []);
    // 子项本身是文件时也应跳过。
    mkdirSync(join(root, 'weird', 'memory'), { recursive: true });
    writeFileSync(join(root, 'plain-file'), 'x');
    writeFileSync(join(root, 'weird', 'memory', 'MEMORY.md'), 'x');
    assert.equal(listProjectMemoryDirs(root).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('listProjectMemoryDirs 跳过 memory 是文件而非目录的条目', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-store-md-'));
  try {
    mkdirSync(join(root, 'good', 'memory'), { recursive: true });
    writeFileSync(join(root, 'good', 'memory', 'MEMORY.md'), 'x');
    mkdirSync(join(root, 'bad'));
    writeFileSync(join(root, 'bad', 'memory'), 'MEMORY.md');
    const dirs = listProjectMemoryDirs(root);
    assert.equal(dirs.length, 1);
    assert.ok(dirs[0].includes('good'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveScope project 返回当前项目目录', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-scope-'));
  try {
    const cwd = '/work/proj';
    const expected = join(root, encodeProjectPath(cwd), 'memory');
    mkdirSync(expected, { recursive: true });
    writeFileSync(join(expected, 'MEMORY.md'), 'x');
    const { dirs } = resolveScope({ scope: 'project', cwd, projectsRoot: root });
    assert.deepEqual(dirs, [expected]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveScope project 在 memory 目录不存在时返回空数组', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-scope-empty-'));
  try {
    const { dirs, kind } = resolveScope({ scope: 'project', cwd: '/work/new-proj', projectsRoot: root });
    assert.deepEqual(dirs, []);
    assert.equal(kind, 'project');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveScope memoryDir 显式分支优先返回该目录', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-explicit-'));
  try {
    const { dirs, kind } = resolveScope({ scope: 'all', memoryDir: root });
    assert.deepEqual(dirs, [resolve(root)]);
    assert.equal(kind, 'explicit');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveScope user 分支返回 personal memory 目录', () => {
  const home = mkdtempSync(join(tmpdir(), 'mg-user-'));
  try {
    const personal = join(home, '.claude', 'memory', 'personal');
    mkdirSync(personal, { recursive: true });
    writeFileSync(join(personal, 'MEMORY.md'), 'x');
    const { dirs, kind } = resolveScope({ scope: 'user', homeDir: home });
    assert.deepEqual(dirs, [personal]);
    assert.equal(kind, 'user');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('resolveScope user 分支在没有内容时返回空数组', () => {
  const home = mkdtempSync(join(tmpdir(), 'mg-user-empty-'));
  try {
    const { dirs } = resolveScope({ scope: 'user', homeDir: home });
    assert.deepEqual(dirs, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('resolveScope all 返回全部有内容的目录', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-all-'));
  try {
    for (const name of ['p1', 'p2']) {
      const d = join(root, name, 'memory');
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'MEMORY.md'), 'x');
    }
    // 显式指定不存在的 homeDir，避免真实用户目录里的 personal memory 影响断言。
    const { dirs } = resolveScope({
      scope: 'all',
      projectsRoot: root,
      homeDir: join(root, 'no-home'),
    });
    assert.equal(dirs.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveScope all 在 projectsRoot 不存在时返回空数组', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-all-missing-'));
  try {
    const { dirs, kind } = resolveScope({
      scope: 'all',
      projectsRoot: join(root, 'missing'),
      homeDir: join(root, 'no-home'),
    });
    assert.deepEqual(dirs, []);
    assert.equal(kind, 'all');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
