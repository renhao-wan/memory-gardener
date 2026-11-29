#!/usr/bin/env node
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { collectFindings } from './lib/rules.mjs';
import { projectMemoryDir } from './lib/store.mjs';
import { INDEX_LINE_MAX } from './lib/canonical.mjs';

const MAX_EMITS = 2;
const MEMORY_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'memory_write']);

// 非目标文件不读内容。collectFindings 会遍历目录并对每个 .md 做检查，
// guard 只需要被写入的文件和 MEMORY.md（design 第 5.1 节「性能」），
// 其余文件给一段最小合规文档，既省读盘也不会产生错误级 findings。
const STUB_DOC = '---\nname: stub\ndescription: stub\nmetadata:\n  type: feedback\n---\n';

// 统一成 `/` 分隔再比较，兼容 Windows 下 `\` 与 `/` 混用；Windows 路径大小写不敏感。
function pathKey(p) {
  const s = String(p)
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

export function isMemoryPath(filePath, memoryDir) {
  if (typeof filePath !== 'string' || typeof memoryDir !== 'string') return false;
  if (!filePath || !memoryDir.trim()) return false;
  const file = pathKey(filePath);
  const dir = pathKey(memoryDir);
  // 前缀判断会把子目录里的文件也算作「memory 路径」。是否真的检查由 isDirectChild 决定：
  // memory 目录约定为扁平结构，子目录里的文件不参与检查。
  return file === dir || file.startsWith(`${dir}/`);
}

// 目标是否是 memoryDir 的直接子文件（不是更深层的子目录文件）。
// 子目录里的同名文件不能拿 basename 去匹配顶层文件的 finding。
export function isDirectChild(filePath, memoryDir) {
  const file = pathKey(filePath);
  const dir = pathKey(memoryDir);
  if (!file.startsWith(`${dir}/`)) return false;
  return !file.slice(dir.length + 1).includes('/');
}

export function buildContext(findings) {
  const errors = findings.filter((f) => f.level === 'error');
  if (errors.length === 0) return null;
  const lines = errors.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ''} — ${f.message}`);
  return [
    '记忆格式检查发现问题，请修正后再继续：',
    ...lines,
    `规则见 memory-gardener 的 canonical form：name 等于文件名、metadata.type 四选一、project 类型必须有 as_of（YYYY-MM-DD）、索引行不超 ${INDEX_LINE_MAX} 字符。`,
  ].join('\n');
}

export function shouldEmit(state, key) {
  return (state.get(key) ?? 0) < MAX_EMITS;
}

export function recordEmit(state, key) {
  state.set(key, (state.get(key) ?? 0) + 1);
}

// 每个 hook 调用是独立进程，内存 Map 不跨调用保留，因此去重计数落盘到 os.tmpdir()。
// 只提供 get/set/flush 三个操作，guardMain 对 Map 与文件状态一视同仁。
const STATE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// 每个 session 一个状态文件，永不清理会累积数千个。flush 时顺带删掉状态目录下
// 超过 24 小时未修改的 .json；任何异常都吞掉，清理失败不影响主流程。
function cleanupStaleStateFiles(dir) {
  try {
    const now = Date.now();
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const full = join(dir, name);
      try {
        if (now - statSync(full).mtimeMs > STATE_MAX_AGE_MS) unlinkSync(full);
      } catch {
        // 单个文件删不掉（被占用等）就跳过，下次 flush 再试。
      }
    }
  } catch {
    // 目录不存在或不可读，忽略。
  }
}

export function createFileState(file) {
  let raw = {};
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    raw = {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) raw = {};

  const map = new Map(Object.entries(raw));
  return {
    get(key) {
      return map.get(key);
    },
    set(key, value) {
      map.set(key, value);
    },
    flush() {
      try {
        const dir = dirname(file);
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify(Object.fromEntries(map)));
        cleanupStaleStateFiles(dir);
      } catch {
        // 去重状态写不进去只影响提示次数，不应影响会话。
      }
    },
  };
}

export function extractPath(toolName, toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return null;
  if (toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') {
    const p = toolInput.file_path;
    return typeof p === 'string' && p ? p : null;
  }
  if (toolName === 'memory_write') {
    // 已知限制：memory_write 的 path 是 store 内相对路径，hook stdin 不含 store 根目录，
    // 无法可靠转成绝对路径来与 memoryDir 比对。宁可不提示，也不猜一个可能错的路径。
    // 详见 README「已知限制」。
    return null;
  }
  return null;
}

// 大小写归一后比较：Windows 下 `A.md` 与磁盘上的 `a.md` 是同一个文件。
function sameName(a, b) {
  return String(a).toLowerCase() === String(b).toLowerCase();
}

function targetedReadFile(targetBase) {
  return (path, encoding) => {
    const base = String(path).split(/[\\/]/).pop();
    if (base === 'MEMORY.md' || sameName(base, targetBase)) return readFileSync(path, encoding);
    return STUB_DOC;
  };
}

export function guardMain(hookInput, state = new Map(), { projectsRoot } = {}) {
  const input = hookInput ?? {};
  if (!MEMORY_TOOLS.has(input.tool_name)) return { context: null };

  const targetPath = extractPath(input.tool_name, input.tool_input);
  if (!targetPath) return { context: null };

  let memoryDir;
  try {
    memoryDir = projectMemoryDir(input.cwd ?? process.cwd(), projectsRoot);
  } catch {
    return { context: null };
  }
  if (!isMemoryPath(targetPath, memoryDir)) return { context: null };
  // 只检查 memory 目录第一层的直接文件。子目录里的同名文件（memory/scratch/a.md）
  // basename 与顶层 a.md 相同，若继续按 basename 匹配，会把顶层 a.md 的 finding
  // 误报到一次毫不相干的子目录写入上。memory 目录约定为扁平结构，子目录直接跳过。
  if (!isDirectChild(targetPath, memoryDir)) return { context: null };

  const targetBase = String(targetPath).split(/[\\/]/).pop();
  const sessionId = input.session_id ?? 'unknown';

  let findings;
  try {
    findings = collectFindings(memoryDir, { readFile: targetedReadFile(targetBase) });
  } catch {
    // 读取/解析异常时静默退出，不影响会话（design 第 10 节）。
    return { context: null };
  }

  // 只收与本次写入相关的 finding：目标文件自己的，以及（仅当写入的就是 MEMORY.md 时）MEMORY.md 的。
  // 这样写一个合规的 b.md 不会连带报出 MEMORY.md 里与本此写入无关的存量问题。
  // 文件名比较大小写不敏感（Windows 下 A.md 与 a.md 是同一文件）。
  const relevant = findings.filter((f) => {
    // design 第 10 节：MEMORY.md 缺失由 tidy 创建，guard 不处理。
    if (f.rule === 'memory-md-missing') return false;
    return sameName(f.file, targetBase);
  });

  const keyFor = (f) => `${sessionId}|${f.file}|${f.rule}`;
  const emit = relevant.filter((f) => f.level === 'error' && shouldEmit(state, keyFor(f)));

  const context = buildContext(emit);
  if (!context) return { context: null };

  for (const f of emit) recordEmit(state, keyFor(f));
  if (typeof state.flush === 'function') state.flush();

  return { context };
}

function stateFileFor(sessionId) {
  const safe = String(sessionId)
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 64) || 'unknown';
  // 文件名包含 sessionId，同一会话的多次 hook 调用共享计数。
  return join(tmpdir(), 'memory-gardener-guard', `${safe}.json`);
}

function main() {
  let raw;
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    return;
  }

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }

  let result;
  try {
    const state = createFileState(stateFileFor(input.session_id));
    result = guardMain(input, state);
  } catch {
    return;
  }

  if (!result.context) return;
  // 同步执行时 stdout 会作为 PostToolUse 的 additionalContext 送达模型。
  console.log(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: result.context },
    }),
  );
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith('guard.mjs');
if (invokedDirectly) main();
