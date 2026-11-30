import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findStale, DEFAULT_THRESHOLDS } from '../scripts/lib/staleness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const STALE = join(HERE, '..', 'scripts', 'stale.mjs');
const DAY_MS = 24 * 60 * 60 * 1000;

const FM = (name, type, asOf) =>
  `---\nname: ${name}\ndescription: d\nmetadata:\n  type: ${type}${asOf === undefined ? '' : `\n  as_of: ${asOf}`}\n---\n\n正文`;

function setup(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'mg-stale-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, type, asOf] of files) {
    writeFileSync(join(dir, name), FM(name.replace(/\.md$/i, ''), type, asOf));
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

function setupRaw(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'mg-stale-raw-'));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of files) writeFileSync(join(dir, name), content);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

function utcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function daysAgo(now, n) {
  return utcDate(now.getTime() - n * DAY_MS);
}

function runStale(args, env = {}, cwd) {
  return spawnSync(process.execPath, [STALE, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    cwd,
  });
}

test('DEFAULT_THRESHOLDS 是 project 90 / reference 180', () => {
  assert.equal(DEFAULT_THRESHOLDS.project, 90);
  assert.equal(DEFAULT_THRESHOLDS.reference, 180);
});

test('project 超过 90 天报过时，字段完整', (t) => {
  const dir = setup(t, [['p.md', 'project', '2026-01-01']]);
  const now = new Date('2026-06-01T00:00:00Z');
  const entries = findStale([dir], { now });
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    dir,
    file: 'p.md',
    name: 'p',
    type: 'project',
    as_of: '2026-01-01',
    days: 151,
  });
});

test('project 未超期不报', (t) => {
  const dir = setup(t, [['p.md', 'project', '2026-11-01']]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
});

test('恰好等于阈值不算超过', (t) => {
  const now = new Date('2026-11-30T00:00:00Z');
  const dir = setup(t, [['p.md', 'project', daysAgo(now, 90)]]);
  assert.equal(findStale([dir], { now }).length, 0);
});

test('user / feedback 类不检查', (t) => {
  const dir = setup(t, [
    ['u.md', 'user', '2020-01-01'],
    ['f.md', 'feedback', '2020-01-01'],
  ]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
});

test('reference 用 180 天阈值', (t) => {
  const now = new Date('2026-11-29T00:00:00Z');
  const stale = setup(t, [['r.md', 'reference', daysAgo(now, 181)]]);
  const fresh = setup(t, [['r.md', 'reference', daysAgo(now, 179)]]);
  assert.equal(findStale([stale], { now }).length, 1);
  assert.equal(findStale([fresh], { now }).length, 0);
});

test('缺 as_of 时跳过', (t) => {
  const dir = setup(t, [['p.md', 'project', undefined]]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
});

test('as_of 格式或日期非法时跳过', (t) => {
  const dir = setupRaw(t, [
    ['bad-shape.md', FM('bad-shape', 'project', '2026/01/01')],
    ['bad-day.md', FM('bad-day', 'project', '2026-02-30')],
    ['bad-month.md', FM('bad-month', 'project', '2026-13-01')],
    ['bad-time.md', FM('bad-time', 'reference', 'not-a-date')],
  ]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
});

test('未知 type 或类型缺失时跳过', (t) => {
  const dir = setupRaw(t, [
    ['x.md', FM('x', 'unknown', '2020-01-01')],
    ['n.md', '---\nname: n\ndescription: d\n---\n\n正文'],
  ]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
});

test('目录不存在时安全跳过，且不跳过其他目录', (t) => {
  const dir = setup(t, [['p.md', 'project', '2020-01-01']]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([join(dir, '__missing__'), dir], { now }).length, 1);
});

test('跳过索引文件 MEMORY.md（大小写不敏感）', (t) => {
  const dir = setupRaw(t, [
    ['MEMORY.md', FM('memory', 'project', '2020-01-01')],
    ['MEMORY.MD', FM('memory', 'project', '2020-01-01')],
    ['p.md', FM('p', 'project', '2020-01-01')],
  ]);
  const now = new Date('2026-11-29T00:00:00Z');
  const entries = findStale([dir], { now });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].file, 'p.md');
});

test('自定义 thresholds 生效', (t) => {
  const now = new Date('2026-11-30T00:00:00Z');
  const dir = setup(t, [
    ['p.md', 'project', daysAgo(now, 31)],
    ['p-ok.md', 'project', daysAgo(now, 29)],
    ['r.md', 'reference', daysAgo(now, 61)],
    ['r-ok.md', 'reference', daysAgo(now, 59)],
  ]);
  const entries = findStale([dir], {
    now,
    thresholds: { project: 30, reference: 60 },
  });
  assert.deepEqual(entries.map((e) => e.file).sort(), ['p.md', 'r.md']);
});

test('CLI：--days 同时按比例调整 reference 阈值', (t) => {
  const now = new Date();
  const dir = setup(t, [
    ['p-old.md', 'project', daysAgo(now, 31)],
    ['p-new.md', 'project', daysAgo(now, 29)],
    ['r-old.md', 'reference', daysAgo(now, 61)],
    ['r-mid.md', 'reference', daysAgo(now, 59)],
  ]);
  const r = runStale(['--memory-dir', dir, '--days', '30']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /p-old/);
  assert.match(r.stdout, /r-old/);
  assert.doesNotMatch(r.stdout, /p-new/);
  // reference 阈值按 2 倍调整为 60 天，59 天不应报出。
  assert.doesNotMatch(r.stdout, /r-mid/);
});

test('CLI：默认阈值行为与库一致', (t) => {
  const dir = setup(t, [['p.md', 'project', '2026-01-01']]);
  const r = runStale(['--memory-dir', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /p\.md/);
  assert.match(r.stdout, /2026-01-01/);
  assert.match(r.stdout, /已 \d+ 天/);
  assert.match(r.stdout, /过时判断需要人确认/);
});

test('CLI：无过时记忆时正常退出', (t) => {
  const now = new Date();
  const dir = setup(t, [['p.md', 'project', utcDate(now.getTime())]]);
  const r = runStale(['--memory-dir', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /没有发现过时记忆/);
});

test('CLI：--json 输出结构化结果', (t) => {
  const dir = setup(t, [['p.md', 'project', '2026-01-01']]);
  const r = runStale(['--memory-dir', dir, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const payload = JSON.parse(r.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.entries.length, 1);
  assert.equal(payload.entries[0].file, 'p.md');
  assert.equal(payload.entries[0].type, 'project');
});

test('CLI：只报告不修改任何文件', (t) => {
  const dir = setup(t, [
    ['p.md', 'project', '2020-01-01'],
    ['MEMORY.md', '- [P](p.md) — d'],
  ]);
  const before = new Map(
    readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
  );
  const r = runStale(['--memory-dir', dir]);
  assert.equal(r.status, 0, r.stderr);
  const after = new Map(
    readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
  );
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  for (const [f, text] of after) assert.equal(text, before.get(f), f);
});

test('CLI：--days 缺值或非法时报用法错误', (t) => {
  const dir = setup(t, [['p.md', 'project', '2020-01-01']]);
  for (const args of [
    ['--memory-dir', dir, '--days'],
    ['--memory-dir', dir, '--days', 'abc'],
    ['--memory-dir', dir, '--days', '0'],
    ['--memory-dir', dir, '--days', '-5'],
  ]) {
    const r = runStale(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /--days/);
  }
});

test('CLI：--memory-dir 缺值时报用法错误', () => {
  const r = runStale(['--memory-dir']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--memory-dir/);
});

test('CLI：--scope 取值非法时报错退出，不静默降级成 project', () => {
  const r = runStale(['--scope', 'bogus']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--scope/);
});

test('type 是原型链键（constructor/toString/__proto__）时不误判为过时', (t) => {
  // type 来自 frontmatter，可能是任意字符串；用 `in` 会命中原型链上的键。
  const dir = setup(t, [
    ['c.md', 'constructor', '2000-01-01'],
    ['s.md', 'toString', '2000-01-01'],
    ['p.md', '__proto__', '2000-01-01'],
    ['ok.md', 'project', '2000-01-01'],
  ]);
  const entries = findStale([dir], { now: new Date('2026-11-30T00:00:00Z') });
  assert.deepEqual(entries.map((e) => e.file), ['ok.md']);
});
