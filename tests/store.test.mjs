import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  encodeProjectPath,
  personalMemoryDir,
  listProjectMemoryDirs,
  resolveScope,
} from '../scripts/lib/store.mjs';

test('encodeProjectPath 把非字母数字替换成连字符', () => {
  // resolve() 是平台相关的：POSIX 路径在 Windows 上会被解析到当前盘符下，
  // 因此按平台选择原生绝对路径来验证替换逻辑。
  const sample = process.platform === 'win32' ? 'D:\\projects\\notes\\x' : '/home/u/proj';
  const expected = process.platform === 'win32' ? 'D--projects-notes-x' : '-home-u-proj';
  assert.equal(encodeProjectPath(sample), expected);
  assert.match(encodeProjectPath(sample), /^[A-Za-z0-9-]+$/);
});

test('personalMemoryDir 指向 ~/.claude/memory/personal', () => {
  const dir = personalMemoryDir('/home/u');
  assert.ok(dir.endsWith(join('.claude', 'memory', 'personal')));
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
