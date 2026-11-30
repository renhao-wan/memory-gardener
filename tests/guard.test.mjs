import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  utimesSync,
  existsSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  isMemoryPath,
  buildContext,
  shouldEmit,
  recordEmit,
  guardMain,
  extractPath,
  createFileState,
} from '../scripts/guard.mjs';
import { encodeProjectPath } from '../scripts/lib/store.mjs';
import { INDEX_LINE_MAX } from '../scripts/lib/canonical.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/guard.mjs', import.meta.url));

// ---------------------------------------------------------------- isMemoryPath

test('isMemoryPath 识别 memory 目录下的文件', () => {
  assert.equal(isMemoryPath('D:\\x\\memory\\MEMORY.md', 'D:\\x\\memory'), true);
  assert.equal(isMemoryPath('D:\\x\\memory\\a.md', 'D:\\x\\memory'), true);
  assert.equal(isMemoryPath('D:\\x\\src\\a.md', 'D:\\x\\memory'), false);
});

test('isMemoryPath 处理正反斜杠混用', () => {
  assert.equal(isMemoryPath('D:/x/memory/a.md', 'D:\\x\\memory'), true);
  assert.equal(isMemoryPath('D:\\x\\memory\\a.md', 'D:/x/memory'), true);
});

test('isMemoryPath 不把前缀相同的兄弟目录误判为 memory 目录', () => {
  assert.equal(isMemoryPath('/x/memory-old/a.md', '/x/memory'), false);
});

test('isMemoryPath 非法输入返回 false', () => {
  assert.equal(isMemoryPath(null, '/x/memory'), false);
  assert.equal(isMemoryPath('/x/memory/a.md', ''), false);
});

// ---------------------------------------------------------------- buildContext

test('buildContext 有 error 时生成提示', () => {
  const findings = [
    { rule: 'as-of-missing', level: 'error', file: 'a.md', message: 'project 类型缺少 as_of', fixable: false },
  ];
  const ctx = buildContext(findings);
  assert.ok(ctx.includes('a.md'));
  assert.ok(ctx.includes('as_of'));
});

test('buildContext 无 error 时返回 null', () => {
  assert.equal(
    buildContext([{ rule: 'x', level: 'warn', file: 'a.md', message: 'm', fixable: false }]),
    null,
  );
});

test('buildContext 忽略 warn 与 info，只保留 error', () => {
  const ctx = buildContext([
    { rule: 'w', level: 'warn', file: 'a.md', message: 'WARN_MARK', fixable: false },
    { rule: 'i', level: 'info', file: 'a.md', message: 'INFO_MARK', fixable: false },
    { rule: 'e', level: 'error', file: 'a.md', message: 'ERR_MARK', fixable: false },
  ]);
  assert.ok(ctx.includes('ERR_MARK'));
  assert.equal(ctx.includes('WARN_MARK'), false);
  assert.equal(ctx.includes('INFO_MARK'), false);
});

test('buildContext 可通过 extraRules 放行指定 warn 规则', () => {
  const ctx = buildContext(
    [
      { rule: 'index-orphan', level: 'warn', file: 'a.md', message: 'ORPHAN_MARK', fixable: true },
      { rule: 'wikilink-broken', level: 'warn', file: 'a.md', message: 'WIKI_MARK', fixable: false },
    ],
    { extraRules: new Set(['index-orphan']) },
  );
  assert.ok(ctx.includes('ORPHAN_MARK'));
  assert.equal(ctx.includes('WIKI_MARK'), false);
});

test('buildContext 条目过多时截断并告知总数', () => {
  const findings = Array.from({ length: 20 }, (_, i) => ({
    rule: 'index-orphan',
    level: 'warn',
    file: `f${i}.md`,
    message: '未收录',
    fixable: true,
  }));
  const ctx = buildContext(findings, { extraRules: new Set(['index-orphan']) });
  assert.ok(ctx.includes('另有 12 条'), ctx);
});

test('buildContext 带行号时输出 file:line', () => {
  const ctx = buildContext([
    { rule: 'e', level: 'error', file: 'MEMORY.md', line: 7, message: '超长', fixable: true },
  ]);
  assert.ok(ctx.includes('MEMORY.md:7'));
});

test('buildContext 文案使用 INDEX_LINE_MAX 而非硬编码', () => {
  const ctx = buildContext([
    { rule: 'e', level: 'error', file: 'a.md', message: 'm', fixable: false },
  ]);
  assert.ok(ctx.includes(`不超 ${INDEX_LINE_MAX} 字符`));
});

// ---------------------------------------------------------------- 去重状态

test('同一问题提示两次后不再提示', () => {
  const state = new Map();
  const key = 'sess|a.md|as-of-missing';
  assert.equal(shouldEmit(state, key), true);
  recordEmit(state, key);
  assert.equal(shouldEmit(state, key), true);
  recordEmit(state, key);
  assert.equal(shouldEmit(state, key), false);
});

test('不同 key 互不影响', () => {
  const state = new Map();
  const k1 = 's|a.md|r1';
  const k2 = 's|a.md|r2';
  recordEmit(state, k1);
  recordEmit(state, k1);
  assert.equal(shouldEmit(state, k1), false);
  assert.equal(shouldEmit(state, k2), true);
});

// ---------------------------------------------------------------- extractPath

test('extractPath 对 Write/Edit/MultiEdit 返回 file_path', () => {
  assert.equal(extractPath('Write', { file_path: '/x/a.md' }), '/x/a.md');
  assert.equal(extractPath('Edit', { file_path: '/x/a.md' }), '/x/a.md');
  assert.equal(extractPath('MultiEdit', { file_path: '/x/a.md', edits: [] }), '/x/a.md');
});

test('extractPath 对 memory_write 返回 null（已知限制）', () => {
  assert.equal(extractPath('memory_write', { path: '/MEMORY.md', content: 'x' }), null);
});

test('extractPath 对未知工具或缺失输入返回 null', () => {
  assert.equal(extractPath('Bash', { command: 'ls' }), null);
  assert.equal(extractPath('Write', null), null);
  assert.equal(extractPath('Write', {}), null);
});

// ---------------------------------------------------------------- 文件持久化状态

test('createFileState 跨实例保留计数', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-guard-state-'));
  try {
    const file = join(dir, 'state.json');
    const s1 = createFileState(file);
    recordEmit(s1, 's|a.md|r');
    s1.flush();

    const s2 = createFileState(file);
    assert.equal(s2.get('s|a.md|r'), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createFileState 在文件损坏时从空状态起步', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-guard-corrupt-'));
  try {
    const file = join(dir, 'state.json');
    writeFileSync(file, 'not json');
    const s = createFileState(file);
    assert.equal(s.get('any'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createFileState flush 清理超过 24 小时的状态文件，保留新文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-guard-stale-'));
  try {
    const file = join(dir, 'current.json');
    const stale = join(dir, 'stale.json');
    const fresh = join(dir, 'fresh.json');
    writeFileSync(stale, '{}');
    writeFileSync(fresh, '{}');
    writeFileSync(join(dir, 'keep.txt'), '');
    // 把 stale 的 mtime 拨到 48 小时前。
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    utimesSync(stale, old, old);

    const s = createFileState(file);
    recordEmit(s, 's|a.md|r');
    s.flush();

    assert.equal(existsSync(stale), false);
    assert.equal(existsSync(fresh), true);
    assert.equal(existsSync(join(dir, 'keep.txt')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- guardMain 集成

// 造一个临时 projectsRoot，并在其下建立 cwd 对应的 memory 目录。
function setupProject(files) {
  const root = mkdtempSync(join(tmpdir(), 'mg-guard-proj-'));
  const cwd = 'D:\\work\\demo';
  const memoryDir = join(root, encodeProjectPath(cwd), 'memory');
  mkdirSync(memoryDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(memoryDir, name), content);
  }
  return { root, cwd, memoryDir };
}

const BAD_FILE = `---
name: b
description: 缺 as_of
metadata:
  type: project
---
`;

test('guardMain 对含 error 的 memory 写入返回提示', () => {
  const { root, cwd } = setupProject({
    'MEMORY.md': '- [B](b.md) — x\n',
    'b.md': BAD_FILE,
  });
  try {
    const state = new Map();
    const input = {
      session_id: 's1',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'b.md') },
    };
    const { context } = guardMain(input, state, { projectsRoot: root });
    assert.ok(context);
    assert.ok(context.includes('b.md'));
    assert.ok(context.includes('as_of'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 对非 memory 路径不提示', () => {
  const { root, cwd } = setupProject({ 'MEMORY.md': 'x\n' });
  try {
    const input = {
      session_id: 's1',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(cwd, 'src', 'a.md') },
    };
    assert.equal(guardMain(input, new Map(), { projectsRoot: root }).context, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 对非 memory 工具不提示', () => {
  const { root, cwd } = setupProject({ 'MEMORY.md': 'x\n', 'b.md': BAD_FILE });
  try {
    const input = {
      session_id: 's1',
      cwd,
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
    };
    assert.equal(guardMain(input, new Map(), { projectsRoot: root }).context, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 连续三次只提示前两次（防死循环）', () => {
  const { root, cwd } = setupProject({ 'MEMORY.md': '- [B](b.md) — x\n', 'b.md': BAD_FILE });
  try {
    const state = new Map();
    const input = {
      session_id: 'loop',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'b.md') },
    };
    assert.ok(guardMain(input, state, { projectsRoot: root }).context);
    assert.ok(guardMain(input, state, { projectsRoot: root }).context);
    assert.equal(guardMain(input, state, { projectsRoot: root }).context, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 写新记忆但没更新 MEMORY.md 时提示', () => {
  // 回归：index-orphan 是 warn 级，guard 曾只收 error，导致「写了文件忘了补索引」
  // 这个最常见的失误恰好提示不到，而 capture skill 声称 guard 会自动检查。
  const { root, cwd } = setupProject({
    'MEMORY.md': '',
    'feedback-new.md':
      '---\nname: feedback-new\ndescription: 新记忆\nmetadata:\n  type: feedback\n---\n正文\n',
  });
  try {
    const input = {
      session_id: 'orphan',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'feedback-new.md') },
    };
    const { context } = guardMain(input, new Map(), { projectsRoot: root });
    assert.ok(context, '应提示新记忆未进索引');
    assert.ok(context.includes('feedback-new.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 写 MEMORY.md 删掉索引导致他人变孤儿时提示', () => {
  const { root, cwd } = setupProject({
    'MEMORY.md': '- [A](a.md) — 描述\n',
    'a.md': '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n正文\n',
  });
  try {
    // 写入后索引为空，a.md 成了孤儿。
    writeFileSync(join(root, encodeProjectPath(cwd), 'memory', 'MEMORY.md'), '');
    const input = {
      session_id: 'idx',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'MEMORY.md') },
    };
    const { context } = guardMain(input, new Map(), { projectsRoot: root });
    assert.ok(context, '应提示索引删行后 a.md 未收录');
    assert.ok(context.includes('a.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 索引孤儿提示不超过 MAX_SHOWN 条', () => {
  const files = { 'MEMORY.md': '' };
  for (let i = 0; i < 20; i += 1) {
    files[`f${i}.md`] = `---\nname: f${i}\ndescription: d${i}\nmetadata:\n  type: feedback\n---\n`;
  }
  const { root, cwd } = setupProject(files);
  try {
    const idxInput = {
      session_id: 'many',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'MEMORY.md') },
    };
    const { context } = guardMain(idxInput, new Map(), { projectsRoot: root });
    assert.ok(context.includes('另有'), context);
    assert.ok(context.split('\n').filter((l) => l.startsWith('- ')).length <= 9, context);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 合规文件不提示', () => {
  const { root, cwd } = setupProject({
    'MEMORY.md': '- [Ok](ok.md) — 正常\n',
    'ok.md': '---\nname: ok\ndescription: 正常\nmetadata:\n  type: feedback\n---\n正文\n',
  });
  try {
    const input = {
      session_id: 'ok',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'ok.md') },
    };
    assert.equal(guardMain(input, new Map(), { projectsRoot: root }).context, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 写合规单文件时不报 MEMORY.md 的存量 error', () => {
  // MEMORY.md 里有一行超长索引（error），但本次写入的是合规的 b.md，不应提示。
  const longLine = `- [B](b.md) — ${'x'.repeat(200)}\n`;
  const { root, cwd } = setupProject({
    'MEMORY.md': longLine,
    'b.md': '---\nname: b\ndescription: 合规\nmetadata:\n  type: feedback\n---\n正文\n',
  });
  try {
    const input = {
      session_id: 'stale',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'b.md') },
    };
    assert.equal(guardMain(input, new Map(), { projectsRoot: root }).context, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 写 MEMORY.md 时仍会报 MEMORY.md 的 error', () => {
  const longLine = `- [B](b.md) — ${'x'.repeat(200)}\n`;
  const { root, cwd } = setupProject({
    'MEMORY.md': longLine,
    'b.md': '---\nname: b\ndescription: 合规\nmetadata:\n  type: feedback\n---\n正文\n',
  });
  try {
    const input = {
      session_id: 'mem',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'MEMORY.md') },
    };
    const { context } = guardMain(input, new Map(), { projectsRoot: root });
    assert.ok(context);
    assert.ok(context.includes('MEMORY.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 目标文件名大小写不一致仍能匹配并提示', () => {
  const { root, cwd } = setupProject({ 'MEMORY.md': '- [B](b.md) — x\n', 'b.md': BAD_FILE });
  try {
    // 磁盘上是 b.md，写入路径写成 B.md。
    const input = {
      session_id: 'case',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'B.md') },
    };
    const { context } = guardMain(input, new Map(), { projectsRoot: root });
    assert.ok(context);
    assert.ok(context.includes('as_of'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardMain 识别 MultiEdit 工具', () => {
  const { root, cwd } = setupProject({ 'MEMORY.md': '- [B](b.md) — x\n', 'b.md': BAD_FILE });
  try {
    const input = {
      session_id: 'multi',
      cwd,
      tool_name: 'MultiEdit',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'b.md'), edits: [] },
    };
    const { context } = guardMain(input, new Map(), { projectsRoot: root });
    assert.ok(context);
    assert.ok(context.includes('as_of'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 端到端：stdin/stdout

// e2e 测试会真正写 os.tmpdir() 下的去重状态文件，用随机 session_id 并清理，
// 避免上一次运行留下的计数污染下一次（否则第 3 次起会被去重逻辑静默）。
function sidStatePath(sessionId) {
  return join(tmpdir(), 'memory-gardener-guard', `${sessionId}.json`);
}

test('guard.mjs 对合规写入输出空（退出码 0）', () => {
  const { root, cwd } = setupProject({
    'MEMORY.md': '- [Ok](ok.md) — 正常\n',
    'ok.md': '---\nname: ok\ndescription: 正常\nmetadata:\n  type: feedback\n---\n正文\n',
  });
  const sessionId = `e2e-ok-${randomUUID()}`;
  try {
    const input = {
      session_id: sessionId,
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'ok.md') },
    };
    const res = spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify(input),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECTS_DIR: root },
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(sidStatePath(sessionId), { force: true });
  }
});

test('guard.mjs 对不合规写入输出 hookSpecificOutput.additionalContext', () => {
  const { root, cwd } = setupProject({ 'MEMORY.md': '- [B](b.md) — x\n', 'b.md': BAD_FILE });
  const sessionId = `e2e-bad-${randomUUID()}`;
  try {
    const input = {
      session_id: sessionId,
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(root, encodeProjectPath(cwd), 'memory', 'b.md') },
    };
    const res = spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify(input),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECTS_DIR: root },
    });
    assert.equal(res.status, 0);
    const out = JSON.parse(res.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.ok(out.hookSpecificOutput.additionalContext.includes('as_of'));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(sidStatePath(sessionId), { force: true });
  }
});

test('guard.mjs 对非法 stdin 静默退出 0', () => {
  const res = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');
});

// ---------------------------------------------------------------- 子目录不误报

test('写 memory 子目录里的同名文件时，不误报顶层同名文件的 finding', () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-guard-sub-'));
  const cwd = 'D:\work\sub-demo';
  const memoryDir = join(root, encodeProjectPath(cwd), 'memory');
  mkdirSync(join(memoryDir, 'scratch'), { recursive: true });
  writeFileSync(join(memoryDir, 'MEMORY.md'), '');
  // 顶层 a.md 有 error
  writeFileSync(
    join(memoryDir, 'a.md'),
    '---\nname: wrong\ndescription: d\nmetadata:\n  type: project\n---\n',
  );
  // 子目录里的同名文件本身合规
  writeFileSync(
    join(memoryDir, 'scratch', 'a.md'),
    '---\nname: a\ndescription: d\nmetadata:\n  type: feedback\n---\n',
  );
  try {
    const input = {
      session_id: 's-sub',
      cwd,
      tool_name: 'Write',
      tool_input: { file_path: join(memoryDir, 'scratch', 'a.md') },
    };
    assert.equal(guardMain(input, new Map(), { projectsRoot: root }).context, null);

    // 写顶层同名文件时仍应提示
    const topInput = { ...input, tool_input: { file_path: join(memoryDir, 'a.md') } };
    assert.ok(guardMain(topInput, new Map(), { projectsRoot: root }).context);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
