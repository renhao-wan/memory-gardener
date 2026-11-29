import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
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

test('buildContext 带行号时输出 file:line', () => {
  const ctx = buildContext([
    { rule: 'e', level: 'error', file: 'MEMORY.md', line: 7, message: '超长', fixable: true },
  ]);
  assert.ok(ctx.includes('MEMORY.md:7'));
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

test('extractPath 对 Write/Edit 返回 file_path', () => {
  assert.equal(extractPath('Write', { file_path: '/x/a.md' }), '/x/a.md');
  assert.equal(extractPath('Edit', { file_path: '/x/a.md' }), '/x/a.md');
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

// ---------------------------------------------------------------- 端到端：stdin/stdout

test('guard.mjs 对合规写入输出空（退出码 0）', () => {
  const { root, cwd } = setupProject({
    'MEMORY.md': '- [Ok](ok.md) — 正常\n',
    'ok.md': '---\nname: ok\ndescription: 正常\nmetadata:\n  type: feedback\n---\n正文\n',
  });
  try {
    const input = {
      session_id: 'e2e-ok',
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
  }
});

test('guard.mjs 对不合规写入输出 hookSpecificOutput.additionalContext', () => {
  const { root, cwd } = setupProject({ 'MEMORY.md': '- [B](b.md) — x\n', 'b.md': BAD_FILE });
  try {
    const input = {
      session_id: 'e2e-bad',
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
  }
});

test('guard.mjs 对非法 stdin 静默退出 0', () => {
  const res = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');
});
