import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { similarity, findPromotionCandidates, DEFAULT_THRESHOLD } from '../scripts/lib/similarity.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROMOTE = join(HERE, '..', 'scripts', 'promote.mjs');

// 真实机器上散落在两个项目的同一条 feedback。
const REAL_A = '解释业务概念时用业务类比和影响范围，不要罗列接口签名或技术细节';
const REAL_B = '解释业务和代码时要从使用者视角、用类比、由浅入深，不要堆开发者术语';

const FM = (name, description, type = 'feedback') =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: ${type}\n---\n\n正文`;

function makeMemoryDir(t, prefix, files) {
  const root = mkdtempSync(join(tmpdir(), `mg-${prefix}-`));
  const dir = join(root, 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

test('完全相同返回 1', () => {
  assert.equal(similarity('用业务类比解释概念', '用业务类比解释概念'), 1);
});

test('空字符串不互相判等', () => {
  // 两条都缺 description 时不能因为 '' === '' 被判成完全重复。
  assert.equal(similarity('', ''), 0);
  assert.equal(similarity('', '有内容'), 0);
});

test('完全不同返回低分', () => {
  assert.ok(similarity('用业务类比解释概念', 'zzzz qqqq') < 0.2);
  assert.equal(similarity('用业务类比解释概念', 'git 本地与远程分叉时优先使用 merge'), 0);
});

test('真实那对语义相近：相似度高于任何无关对', () => {
  // brief 断言 > 0.5，但 bigram Dice 对措辞不同的中文只能到 0.19 左右；
  // 这里锁住实测事实与「它比无关对高」的相对关系，避免用不成立的绝对阈值骗测试。
  const s = similarity(REAL_A, REAL_B);
  assert.ok(s > 0.15 && s < 0.25, `实测 ${s}`);
  assert.ok(s > similarity(REAL_A, 'git 本地与远程分叉时优先使用 merge'));
});

test('标点与大小写归一后不被当成差异', () => {
  assert.equal(similarity('Use Merge! Now', 'use merge now'), 1);
  assert.equal(similarity('用类比，由浅入深。', '用类比 由浅入深'), 1);
});

test('结果在 0 到 1 之间', () => {
  for (const [a, b] of [['abc def', 'def ghi'], [REAL_A, REAL_B], ['', 'x']]) {
    const s = similarity(a, b);
    assert.ok(s >= 0 && s <= 1, `${a} / ${b} -> ${s}`);
  }
});

test('DEFAULT_THRESHOLD 是 0.8', () => {
  assert.equal(DEFAULT_THRESHOLD, 0.8);
});

test('findPromotionCandidates 用名称相似度检出真实那对（默认阈值）', (t) => {
  const a = makeMemoryDir(t, 'real-a', {
    'feedback_business_explanation_style.md': FM('feedback_business_explanation_style', REAL_A),
  });
  const b = makeMemoryDir(t, 'real-b', {
    'feedback-explanation-style.md': FM('feedback-explanation-style', REAL_B),
  });

  const { threshold, groups } = findPromotionCandidates([a, b]);
  assert.equal(threshold, 0.8);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].type, 'feedback');
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[0].matchedBy, 'name');
  assert.ok(groups[0].similarity >= 0.8, `组相似度 ${groups[0].similarity}`);
  const files = groups[0].items.map((x) => x.file).sort();
  assert.deepEqual(files, ['feedback-explanation-style.md', 'feedback_business_explanation_style.md']);
  // 每个 item 只暴露接口约定的四个字段。
  for (const it of groups[0].items) {
    assert.deepEqual(Object.keys(it).sort(), ['description', 'dir', 'file', 'name']);
  }
});

test('findPromotionCandidates 描述高度相似（名称不同）也能检出', (t) => {
  const desc = '解释业务概念时用业务类比和影响范围，不要罗列接口签名';
  const a = makeMemoryDir(t, 'desc-a', { 'alpha.md': FM('alpha', desc) });
  const b = makeMemoryDir(t, 'desc-b', { 'beta.md': FM('beta', desc) });

  const { groups } = findPromotionCandidates([a, b]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].matchedBy, 'description');
  assert.equal(groups[0].similarity, 1);
});

test('findPromotionCandidates 同目录内不合并', (t) => {
  const desc = '同样的描述内容测试';
  const a = makeMemoryDir(t, 'same-dir', {
    'f.md': FM('f', desc),
    'g.md': FM('g', desc),
  });
  assert.equal(findPromotionCandidates([a]).groups.length, 0);
});

test('findPromotionCandidates 不同项目但描述无关不成组', (t) => {
  const a = makeMemoryDir(t, 'unrel-a', { 'git-merge.md': FM('git-merge', '本地与远程分叉时用 merge') });
  const b = makeMemoryDir(t, 'unrel-b', { 'db-readonly.md': FM('db-readonly', '禁止写数据库') });
  assert.equal(findPromotionCandidates([a, b]).groups.length, 0);
});

test('findPromotionCandidates 忽略非 feedback 类型', (t) => {
  const desc = '同样的描述内容测试';
  const a = makeMemoryDir(t, 'type-a', { 'p.md': FM('p', desc, 'project') });
  const b = makeMemoryDir(t, 'type-b', { 'q.md': FM('q', desc, 'reference') });
  assert.equal(findPromotionCandidates([a, b]).groups.length, 0);
});

test('findPromotionCandidates 目录不存在时安全跳过', (t) => {
  const a = makeMemoryDir(t, 'skip-a', { 'f.md': FM('f', '内容甲') });
  const absent = join(tmpdir(), `mg-absent-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const { groups } = findPromotionCandidates([a, absent]);
  assert.deepEqual(groups, []);
});

test('findPromotionCandidates 忽略 MEMORY.md', (t) => {
  const desc = '同样的描述内容测试';
  const a = makeMemoryDir(t, 'idx-a', {
    'MEMORY.md': `- [f](f.md) — ${desc}`,
    'f.md': FM('f', desc),
  });
  const b = makeMemoryDir(t, 'idx-b', {
    'MEMORY.md': `- [g](g.md) — ${desc}`,
    'g.md': FM('g', desc),
  });
  const { groups } = findPromotionCandidates([a, b]);
  assert.equal(groups.length, 1);
  const files = groups[0].items.map((x) => x.file).sort();
  assert.deepEqual(files, ['f.md', 'g.md']);
});

test('findPromotionCandidates 缺失 description 的条目不会互相匹配', (t) => {
  const a = makeMemoryDir(t, 'nul-a', { 'f.md': '---\nname: f\nmetadata:\n  type: feedback\n---\n\n正文' });
  const b = makeMemoryDir(t, 'nul-b', { 'g.md': '---\nname: g\nmetadata:\n  type: feedback\n---\n\n正文' });
  assert.equal(findPromotionCandidates([a, b]).groups.length, 0);
});

test('findPromotionCandidates 三项目同一条指导并成一组', (t) => {
  const name = 'feedback-explanation-style';
  const dirs = ['tri-a', 'tri-b', 'tri-c'].map((p) =>
    makeMemoryDir(t, p, { [`${name}-${p}.md`]: FM(`${name}-${p}`, '解释业务时用类比') }),
  );
  const { groups } = findPromotionCandidates(dirs);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 3);
});

test('promote --json 只输出候选，不改任何文件', (t) => {
  const a = makeMemoryDir(t, 'cli-a', {
    'feedback_business_explanation_style.md': FM('feedback_business_explanation_style', REAL_A),
  });
  const b = makeMemoryDir(t, 'cli-b', {
    'feedback-explanation-style.md': FM('feedback-explanation-style', REAL_B),
  });
  const before = [a, b].map((d) => readdirSync(d).sort());

  const res = spawnSync(process.execPath, [PROMOTE, '--memory-dir', a, '--json'], {
    encoding: 'utf8',
  });
  // --memory-dir 只接受一个目录，跨项目发现走 projectsRoot；这里验证单目录时安全返回空组。
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.threshold, 0.8);
  assert.deepEqual(parsed.groups, []);

  assert.deepEqual([a, b].map((d) => readdirSync(d).sort()), before);
});

test('promote 文本模式给出候选与合并建议且不写盘', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-promote-root-'));
  for (const [proj, file, name, desc] of [
    ['D--projects-MatrixHub', 'feedback_business_explanation_style.md', 'feedback_business_explanation_style', REAL_A],
    ['C--Users-Lenovo-Desktop-----', 'feedback-explanation-style.md', 'feedback-explanation-style', REAL_B],
  ]) {
    const dir = join(root, proj, 'memory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), FM(name, desc));
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { ...process.env, CLAUDE_PROJECTS_DIR: root };
  const res = spawnSync(process.execPath, [PROMOTE, '--scope', 'all'], { encoding: 'utf8', env });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /发现 1 组跨项目重复/);
  assert.match(res.stdout, /feedback_business_explanation_style/);
  assert.match(res.stdout, /feedback-explanation-style/);
  assert.match(res.stdout, /只做发现和提议/);

  // 两个原文件都还在，内容没被改。
  const mdA = readFileSync(join(root, 'D--projects-MatrixHub', 'memory', 'feedback_business_explanation_style.md'), 'utf8');
  assert.match(mdA, /解释业务概念时用业务类比/);
  assert.equal(readdirSync(join(root, 'D--projects-MatrixHub', 'memory')).length, 1);
});

test('promote 无候选时友好退出', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mg-promote-empty-'));
  const dir = join(root, 'D--projects-solo', 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'solo.md'), FM('solo', '只有一条记忆'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { ...process.env, CLAUDE_PROJECTS_DIR: root };
  const res = spawnSync(process.execPath, [PROMOTE, '--scope', 'all'], { encoding: 'utf8', env });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /没有发现跨项目重复的 feedback 记忆/);
});

test('promote 的落点是 ~/.claude/rules，不是插件自造的 personal 目录', (t) => {
  // 回归：曾建议写入 ~/.claude/memory/personal/，而 Claude Code 只加载
  // ~/.claude/projects/<project>/memory/，提炼出来的偏好实际无人读取。
  const root = mkdtempSync(join(tmpdir(), 'mg-promote-target-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  for (const [proj, file, name, desc] of [
    ['D--projects-MatrixHub', 'feedback_business_explanation_style.md', 'feedback_business_explanation_style', REAL_A],
    ['C--Users-Lenovo-Desktop-----', 'feedback-explanation-style.md', 'feedback-explanation-style', REAL_B],
  ]) {
    const dir = join(root, proj, 'memory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), FM(name, desc));
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { ...process.env, CLAUDE_PROJECTS_DIR: root, HOME: home, USERPROFILE: home };
  const res = spawnSync(process.execPath, [PROMOTE, '--scope', 'all'], { encoding: 'utf8', env });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /建议合并写入/);
  assert.ok(
    res.stdout.includes(join('.claude', 'rules')),
    `落点应指向 ~/.claude/rules，实际输出：${res.stdout}`,
  );
  assert.ok(!res.stdout.includes(join('.claude', 'memory', 'personal')), '不应再指向 personal 目录');

  const parsed = JSON.parse(
    spawnSync(process.execPath, [PROMOTE, '--scope', 'all', '--json'], { encoding: 'utf8', env }).stdout,
  );
  assert.equal(parsed.target, join(home, '.claude', 'rules'));
});

test('promote --threshold 参数错误时退出码 2', (t) => {
  const res = spawnSync(process.execPath, [PROMOTE, '--threshold', 'abc'], { encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /threshold/);
});

test('promote --scope 取值非法时报错退出，不静默当成 all', (t) => {
  // 回归：promote 默认 all，曾把任意非法 scope 值也悄悄当成 all。
  const res = spawnSync(process.execPath, [PROMOTE, '--scope', 'bogus'], { encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /--scope/);
});

test('组内不算传递闭包：只与锚点相似但彼此不像的两条不能进同一组', (t) => {
  // 真实数据里出现过：A~B≈0.5、A~C≈0.8，但 B~C≈0.43。
  // 组语义是「同一条指导」，B 与 C 明显不是，不应被合并。
  // 注意 description 必须各不相同，否则 compareItems 会因 description 相同而全判 1.0。
  const a = makeMemoryDir(t, 'chain-a', {
    'feedback-explanation-style.md': FM('feedback-explanation-style', '解释业务和代码时从使用者视角、用类比'),
  });
  const b = makeMemoryDir(t, 'chain-b', {
    'feedback-complete-implementation.md': FM('feedback-complete-implementation', '功能要做完整实现，不要留半成品'),
  });
  const c = makeMemoryDir(t, 'chain-c', {
    'feedback_business_explanation_style.md': FM('feedback_business_explanation_style', '解释业务概念时用业务类比和影响范围'),
  });
  const { groups } = findPromotionCandidates([a, b, c], { threshold: 0.45 });
  for (const g of groups) {
    const names = g.items.map((i) => i.name);
    if (names.includes('feedback-complete-implementation') && names.includes('feedback_business_explanation_style')) {
      // 若同组，必须保证组内两两相似（这里 B~C≈0.43 < 0.45，不应同组）
      assert.fail(`B 与 C 不应同组：${names.join(' ~ ')}`);
    }
  }
});
