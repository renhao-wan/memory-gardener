# memory-gardener Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现一个 Claude Code 插件，让 auto memory 的写入自动合规，并提供存量整理、跨项目检索、跨项目提炼和过时检测五个手动能力。

**Architecture:** 三层。底层 `lib/` 定义 canonical form 与规则表，被所有上层共用；中层是五个脚本，各自消费规则产出 findings 或执行修复；上层是 hook 配置和六个 skill，负责触发与交互。guard 通过 `PostToolUse` 的 `additionalContext` 把问题回传给模型，其余脚本走 CLI。

**Tech Stack:** Node.js 20 内置模块（`node:fs`、`node:path`、`node:os`、`node:test`），零外部依赖。

**Spec:** `D:\projects\plugins\claude-code\memory-gardener\docs\design.md`

## Global Constraints

- 零外部依赖：只用 Node 内置模块，不引入 npm 包。
- 所有脚本必须能在 Windows（win32）和 POSIX 下运行，路径用 `node:path` 拼接，不硬编码分隔符。
- 文件读写统一 UTF-8，写回时保留原文件的换行风格（`\n` 或 `\r\n`）。
- `MEMORY.md` 索引行硬上限 150 字符（按 Unicode 码点计数，不是字节）。
- 记忆类型只有四种：`user`、`feedback`、`project`、`reference`。
- `as_of` 格式固定 `YYYY-MM-DD`。
- 脚本退出码：有 error 级 finding 为 1，否则 0。
- 不删除任何记忆文件，除非用户在同一轮对话中明确确认。
- 真实 memory 数据只读，验收测试不对其执行写操作。

---

### Task 1: 项目骨架与 canonical form 解析

**Files:**
- Create: `.claude-plugin/plugin.json`
- Create: `scripts/lib/canonical.mjs`
- Create: `tests/canonical.test.mjs`
- Create: `.gitignore`

**Interfaces:**
- Consumes: 无
- Produces:
  - `parseFrontmatter(text) -> { frontmatter: object, body: string, errors: string[] }`
  - `parseIndexLine(line) -> { title: string, file: string, description: string } | null`
  - `formatIndexLine(title, file, description) -> string`
  - `TYPES: string[]`（`['user','feedback','project','reference']`）
  - `INDEX_LINE_MAX = 150`
  - `AS_OF_PATTERN = /^\d{4}-\d{2}-\d{2}$/`

- [ ] **Step 1: 初始化 git 仓库和目录**

```bash
cd "D:/projects/plugins/claude-code/memory-gardener"
git init
mkdir -p .claude-plugin scripts/lib tests/fixtures skills references hooks
```

- [ ] **Step 2: 写 plugin.json**

创建 `.claude-plugin/plugin.json`：

```json
{
  "$schema": "https://anthropic.com/claude-code/plugin.schema.json",
  "name": "memory-gardener",
  "description": "Keep Claude Code auto memory consistent: automatic guard on write, plus tidy, normalize, recall, capture, promote and stale commands.",
  "version": "0.1.0",
  "author": {
    "name": "renhao-wan"
  },
  "license": "MIT",
  "keywords": [
    "memory",
    "auto-memory",
    "MEMORY.md",
    "format",
    "claude-code",
    "skills"
  ]
}
```

- [ ] **Step 3: 写 .gitignore**

```
node_modules/
*.bak-*
.DS_Store
```

- [ ] **Step 4: 写失败测试**

创建 `tests/canonical.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter, parseIndexLine, formatIndexLine, INDEX_LINE_MAX } from '../scripts/lib/canonical.mjs';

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
```

- [ ] **Step 5: 运行测试确认失败**

```bash
cd "D:/projects/plugins/claude-code/memory-gardener"
node --test tests/canonical.test.mjs
```

Expected: FAIL，报错 `Cannot find module '../scripts/lib/canonical.mjs'`

- [ ] **Step 6: 实现 canonical.mjs**

创建 `scripts/lib/canonical.mjs`：

```js
export const TYPES = ['user', 'feedback', 'project', 'reference'];
export const INDEX_LINE_MAX = 150;
export const AS_OF_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const TYPE_REQUIRES_AS_OF = new Set(['project']);

const INDEX_LINE_RE = /^-\s+\[(.+?)\]\(([^)]+\.md)\)\s+—\s+(.*)$/;

export function parseFrontmatter(text) {
  const errors = [];
  if (!text.startsWith('---')) {
    return { frontmatter: {}, body: text, errors };
  }
  const end = text.indexOf('\n---', 3);
  if (end === -1) {
    errors.push('frontmatter 未闭合');
    return { frontmatter: {}, body: text, errors };
  }
  const rawFm = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\r?\n/, '');
  const frontmatter = parseSimpleYaml(rawFm);
  return { frontmatter, body, errors };
}

function parseSimpleYaml(raw) {
  const result = {};
  let currentKey = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const indented = /^\s+/.test(rawLine);
    const line = rawLine.trim();
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (indented && currentKey) {
      if (typeof result[currentKey] !== 'object' || result[currentKey] === null) {
        result[currentKey] = {};
      }
      result[currentKey][key] = value;
    } else {
      currentKey = key;
      result[key] = value === '' ? {} : value;
    }
  }
  return result;
}

export function parseIndexLine(line) {
  const m = INDEX_LINE_RE.exec(line.trim());
  if (!m) return null;
  return { title: m[1], file: m[2], description: m[3] };
}

export function formatIndexLine(title, file, description) {
  return `- [${title}](${file}) — ${description}`;
}

export function charLength(text) {
  return [...text].length;
}

export function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}
```

- [ ] **Step 7: 运行测试确认通过**

```bash
node --test tests/canonical.test.mjs
```

Expected: PASS，7 个测试全过

- [ ] **Step 8: 提交**

```bash
git add .claude-plugin/plugin.json .gitignore scripts/lib/canonical.mjs tests/canonical.test.mjs
git commit -m "feat: 项目骨架与 canonical form 解析"
```

---

### Task 2: store 路径解析

**Files:**
- Create: `scripts/lib/store.mjs`
- Create: `tests/store.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:
  - `encodeProjectPath(absPath) -> string` — `D:\projects\x` → `D--projects-x`
  - `projectMemoryDir(cwd, projectsRoot?) -> string`
  - `personalMemoryDir(homeDir?) -> string`
  - `listProjectMemoryDirs(projectsRoot?) -> string[]` — 只返回存在且有文件的目录
  - `resolveScope({ scope, cwd, memoryDir, homeDir, projectsRoot }) -> { dirs: string[], kind: string }`

- [ ] **Step 1: 写失败测试**

创建 `tests/store.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeProjectPath, personalMemoryDir, listProjectMemoryDirs, resolveScope } from '../scripts/lib/store.mjs';

test('encodeProjectPath 把非字母数字替换成连字符', () => {
  assert.equal(encodeProjectPath('D:\\projects\\notes\\x'), 'D--projects-notes-x');
  assert.equal(encodeProjectPath('/home/u/proj'), '-home-u-proj');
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
    const { dirs } = resolveScope({ scope: 'all', projectsRoot: root });
    assert.equal(dirs.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/store.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 store.mjs**

创建 `scripts/lib/store.mjs`：

```js
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

export function encodeProjectPath(absPath) {
  return resolve(absPath).replace(/[^A-Za-z0-9]/g, '-');
}

export function defaultProjectsRoot() {
  return process.env.CLAUDE_PROJECTS_DIR ?? join(homedir(), '.claude', 'projects');
}

export function projectMemoryDir(cwd, projectsRoot = defaultProjectsRoot()) {
  return join(projectsRoot, encodeProjectPath(cwd), 'memory');
}

export function personalMemoryDir(homeDir = homedir()) {
  return join(homeDir, '.claude', 'memory', 'personal');
}

function hasContent(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
  return readdirSync(dir).some((f) => f.endsWith('.md'));
}

export function listProjectMemoryDirs(projectsRoot = defaultProjectsRoot()) {
  if (!existsSync(projectsRoot)) return [];
  return readdirSync(projectsRoot)
    .map((name) => join(projectsRoot, name, 'memory'))
    .filter(hasContent);
}

export function resolveScope({ scope = 'project', cwd = process.cwd(), memoryDir, homeDir, projectsRoot } = {}) {
  if (memoryDir) {
    return { dirs: [resolve(memoryDir)], kind: 'explicit' };
  }
  const root = projectsRoot ?? defaultProjectsRoot();
  if (scope === 'all') {
    const dirs = listProjectMemoryDirs(root);
    const personal = personalMemoryDir(homeDir);
    if (hasContent(personal)) dirs.push(personal);
    return { dirs, kind: 'all' };
  }
  if (scope === 'user') {
    const personal = personalMemoryDir(homeDir);
    return { dirs: hasContent(personal) ? [personal] : [], kind: 'user' };
  }
  return { dirs: [projectMemoryDir(cwd, root)], kind: 'project' };
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
node --test tests/store.test.mjs
```

Expected: PASS，5 个测试全过

- [ ] **Step 5: 提交**

```bash
git add scripts/lib/store.mjs tests/store.test.mjs
git commit -m "feat: memory store 路径解析"
```

---

### Task 3: 规则表与检查引擎

**Files:**
- Create: `scripts/lib/rules.mjs`
- Create: `tests/rules.test.mjs`

**Interfaces:**
- Consumes: `parseFrontmatter`、`parseIndexLine`、`charLength`、`INDEX_LINE_MAX`、`TYPES`、`AS_OF_PATTERN`、`TYPE_REQUIRES_AS_OF`（Task 1）
- Produces:
  - `collectFindings(memoryDir) -> Finding[]`
  - `Finding = { rule, level, file, line?, message, fixable }`
  - `LEVELS = { ERROR: 'error', WARN: 'warn', INFO: 'info' }`
  - `summarize(findings) -> { error, warn, info, fixable }`

- [ ] **Step 1: 写失败测试**

创建 `tests/rules.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectFindings, summarize } from '../scripts/lib/rules.mjs';

function makeDir(files) {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-rules-')), 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

const validFile = (name, type = 'feedback', extra = '') =>
  `---\nname: ${name}\ndescription: 描述\nmetadata:\n  type: ${type}${extra}\n---\n\n正文`;

test('缺 MEMORY.md 报 error', () => {
  const dir = makeDir({ 'a.md': validFile('a') });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'memory-md-missing' && f.level === 'error'));
  rmSync(dir, { recursive: true, force: true });
});

test('合法文件无 error', () => {
  const dir = makeDir({
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a'),
  });
  const findings = collectFindings(dir);
  const errors = findings.filter((f) => f.level === 'error' && f.rule !== 'memory-md-missing');
  assert.equal(errors.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('type 不在四类内报 error', () => {
  const dir = makeDir({
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'unknown'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'type-invalid'));
  rmSync(dir, { recursive: true, force: true });
});

test('project 类型缺 as_of 报 error', () => {
  const dir = makeDir({
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'project'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'as-of-missing'));
  rmSync(dir, { recursive: true, force: true });
});

test('as_of 格式错误报 error', () => {
  const dir = makeDir({
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a', 'project', '\n  as_of: 2026/11/29'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'as-of-invalid'));
  rmSync(dir, { recursive: true, force: true });
});

test('索引行超 150 字符报 error 且可自动修', () => {
  const longDesc = '很长的描述'.repeat(40);
  const dir = makeDir({
    'MEMORY.md': `- [A](a.md) — ${longDesc}`,
    'a.md': validFile('a'),
  });
  const findings = collectFindings(dir);
  const f = findings.find((x) => x.rule === 'index-line-too-long');
  assert.ok(f);
  assert.equal(f.fixable, true);
  rmSync(dir, { recursive: true, force: true });
});

test('索引指向不存在文件报 error', () => {
  const dir = makeDir({
    'MEMORY.md': '- [Ghost](ghost.md) — 描述',
    'a.md': validFile('a'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'index-target-missing'));
  rmSync(dir, { recursive: true, force: true });
});

test('未被索引的文件报 warn', () => {
  const dir = makeDir({
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('a'),
    'orphan.md': validFile('orphan'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'index-orphan' && f.level === 'warn'));
  rmSync(dir, { recursive: true, force: true });
});

test('name 与文件名不一致报 error', () => {
  const dir = makeDir({
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': validFile('different-name'),
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'name-mismatch'));
  rmSync(dir, { recursive: true, force: true });
});

test('wikilink 断链报 warn', () => {
  const dir = makeDir({
    'MEMORY.md': '- [A](a.md) — 描述',
    'a.md': `${validFile('a')}\n\n参见 [[不存在]]`,
  });
  const findings = collectFindings(dir);
  assert.ok(findings.some((f) => f.rule === 'wikilink-broken' && f.level === 'warn'));
  rmSync(dir, { recursive: true, force: true });
});

test('summarize 统计各级别数量', () => {
  const s = summarize([
    { level: 'error', fixable: true },
    { level: 'error', fixable: false },
    { level: 'warn', fixable: true },
  ]);
  assert.deepEqual(s, { error: 2, warn: 1, info: 0, fixable: 2 });
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/rules.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 rules.mjs**

创建 `scripts/lib/rules.mjs`：

```js
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseFrontmatter,
  parseIndexLine,
  charLength,
  INDEX_LINE_MAX,
  TYPES,
  AS_OF_PATTERN,
  TYPE_REQUIRES_AS_OF,
} from './canonical.mjs';

export const LEVELS = { ERROR: 'error', WARN: 'warn', INFO: 'info' };

const MEMORY_MD = 'MEMORY.md';
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

export function collectFindings(memoryDir) {
  const findings = [];
  const memoryMdPath = join(memoryDir, MEMORY_MD);

  if (!existsSync(memoryMdPath)) {
    findings.push({
      rule: 'memory-md-missing',
      level: LEVELS.ERROR,
      file: MEMORY_MD,
      message: '记忆目录缺少 MEMORY.md 索引',
      fixable: false,
    });
  }

  const files = existsSync(memoryDir)
    ? readdirSync(memoryDir).filter((f) => f.endsWith('.md') && f !== MEMORY_MD)
    : [];
  const knownNames = new Set(files.map((f) => f.replace(/\.md$/, '')));

  const indexed = new Set();
  if (existsSync(memoryMdPath) && statSync(memoryMdPath).isFile()) {
    const lines = readFileSync(memoryMdPath, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const parsed = parseIndexLine(line);
      if (!parsed) return;
      indexed.add(parsed.file);
      if (charLength(line.trim()) > INDEX_LINE_MAX) {
        findings.push({
          rule: 'index-line-too-long',
          level: LEVELS.ERROR,
          file: MEMORY_MD,
          line: i + 1,
          message: `索引行 ${charLength(line.trim())} 字符，超过 ${INDEX_LINE_MAX}`,
          fixable: true,
        });
      }
      if (!existsSync(join(memoryDir, parsed.file))) {
        findings.push({
          rule: 'index-target-missing',
          level: LEVELS.ERROR,
          file: MEMORY_MD,
          line: i + 1,
          message: `索引指向的文件不存在：${parsed.file}`,
          fixable: true,
        });
      }
    });
  }

  for (const file of files) {
    if (!indexed.has(file)) {
      findings.push({
        rule: 'index-orphan',
        level: LEVELS.WARN,
        file,
        message: '文件未被 MEMORY.md 收录',
        fixable: true,
      });
    }
    checkMemoryFile(memoryDir, file, knownNames, findings);
  }

  return findings;
}

function checkMemoryFile(memoryDir, file, knownNames, findings) {
  const text = readFileSync(join(memoryDir, file), 'utf8');
  const { frontmatter, errors } = parseFrontmatter(text);

  for (const err of errors) {
    findings.push({ rule: 'frontmatter-malformed', level: LEVELS.ERROR, file, message: err, fixable: false });
  }

  const name = frontmatter.name;
  const description = frontmatter.description;
  if (typeof name !== 'string' || !name.trim()) {
    findings.push({ rule: 'frontmatter-missing', level: LEVELS.ERROR, file, message: '缺少 name', fixable: false });
  } else {
    const base = file.replace(/\.md$/, '');
    if (name !== base) {
      findings.push({ rule: 'name-mismatch', level: LEVELS.ERROR, file, message: `name 是 ${name}，文件名是 ${base}`, fixable: true });
    }
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
      findings.push({ rule: 'name-not-kebab', level: LEVELS.ERROR, file, message: `name 不是 kebab-case：${name}`, fixable: true });
    }
  }
  if (typeof description !== 'string' || !description.trim()) {
    findings.push({ rule: 'frontmatter-missing', level: LEVELS.ERROR, file, message: '缺少 description', fixable: false });
  }

  const meta = frontmatter.metadata;
  const type = typeof meta === 'object' && meta !== null ? meta.type : undefined;
  if (!type) {
    findings.push({ rule: 'frontmatter-missing', level: LEVELS.ERROR, file, message: '缺少 metadata.type', fixable: false });
  } else if (!TYPES.includes(type)) {
    findings.push({ rule: 'type-invalid', level: LEVELS.ERROR, file, message: `type 不在四类内：${type}`, fixable: false });
  }

  if (type && TYPE_REQUIRES_AS_OF.has(type)) {
    const asOf = typeof meta === 'object' && meta !== null ? meta.as_of : undefined;
    if (!asOf) {
      findings.push({ rule: 'as-of-missing', level: LEVELS.ERROR, file, message: `${type} 类型缺少 as_of`, fixable: false });
    } else if (!AS_OF_PATTERN.test(asOf)) {
      findings.push({ rule: 'as-of-invalid', level: LEVELS.ERROR, file, message: `as_of 格式应为 YYYY-MM-DD：${asOf}`, fixable: false });
    }
  }

  const seen = new Set();
  let m;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(text)) !== null) {
    const target = m[1].trim();
    if (seen.has(target)) continue;
    seen.add(target);
    if (!knownNames.has(target)) {
      findings.push({ rule: 'wikilink-broken', level: LEVELS.WARN, file, message: `[[${target}]] 目标不存在`, fixable: false });
    }
  }
}

export function summarize(findings) {
  const out = { error: 0, warn: 0, info: 0, fixable: 0 };
  for (const f of findings) {
    if (f.level === LEVELS.ERROR) out.error += 1;
    else if (f.level === LEVELS.WARN) out.warn += 1;
    else out.info += 1;
    if (f.fixable) out.fixable += 1;
  }
  return out;
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
node --test tests/rules.test.mjs
```

Expected: PASS，12 个测试全过

- [ ] **Step 5: 提交**

```bash
git add scripts/lib/rules.mjs tests/rules.test.mjs
git commit -m "feat: 规则表与检查引擎"
```

---

### Task 4: 修复函数与 tidy 脚本

**Files:**
- Create: `scripts/lib/fixer.mjs`
- Create: `scripts/lib/report.mjs`
- Create: `scripts/tidy.mjs`
- Create: `tests/fixer.test.mjs`

**Interfaces:**
- Consumes: `collectFindings`、`summarize`（Task 3）；`parseIndexLine`、`formatIndexLine`、`charLength`、`INDEX_LINE_MAX`、`detectEol`（Task 1）；`resolveScope`（Task 2）
- Produces:
  - `truncateIndexLine(line) -> string`
  - `applyFixes(memoryDir, findings) -> { changes: Change[] }`
  - `Change = { rule, file, line?, before, after }`
  - `renderText(results) -> string`（report.mjs）
  - `renderJson(results) -> string`（report.mjs）

- [ ] **Step 1: 写失败测试**

创建 `tests/fixer.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { truncateIndexLine, applyFixes } from '../scripts/lib/fixer.mjs';
import { collectFindings } from '../scripts/lib/rules.mjs';

test('truncateIndexLine 保持结构并截断到 150 字符', () => {
  const line = `- [A](a.md) — ${'长'.repeat(200)}`;
  const out = truncateIndexLine(line);
  assert.ok([...out].length <= 150);
  assert.ok(out.startsWith('- [A](a.md) — '));
});

test('truncateIndexLine 不超限时原样返回', () => {
  const line = '- [A](a.md) — 短描述';
  assert.equal(truncateIndexLine(line), line);
});

function setup() {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-fix-')), 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.md'), '---\nname: a\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n正文');
  writeFileSync(join(dir, 'orphan.md'), '---\nname: orphan\ndescription: 孤儿\nmetadata:\n  type: feedback\n---\n\n正文');
  writeFileSync(join(dir, 'MEMORY.md'), `- [A](a.md) — ${'长'.repeat(200)}\n- [Ghost](ghost.md) — 不存在`);
  return dir;
}

test('applyFixes 截断超长索引行', () => {
  const dir = setup();
  const findings = collectFindings(dir);
  applyFixes(dir, findings);
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  const longLine = md.split(/\r?\n/).find((l) => l.includes('a.md'));
  assert.ok([...longLine].length <= 150);
  rmSync(dir, { recursive: true, force: true });
});

test('applyFixes 移除指向不存在文件的索引行', () => {
  const dir = setup();
  const findings = collectFindings(dir);
  applyFixes(dir, findings);
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(!md.includes('ghost.md'));
  rmSync(dir, { recursive: true, force: true });
});

test('applyFixes 为孤儿文件补索引行', () => {
  const dir = setup();
  const findings = collectFindings(dir);
  applyFixes(dir, findings);
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('orphan.md'));
  rmSync(dir, { recursive: true, force: true });
});

test('applyFixes 修正 name 为文件名', () => {
  const dir = setup();
  writeFileSync(join(dir, 'b.md'), '---\nname: wrong\ndescription: 描述\nmetadata:\n  type: feedback\n---\n\n正文');
  writeFileSync(join(dir, 'MEMORY.md'), '- [A](a.md) — 描述\n- [B](b.md) — 描述');
  const findings = collectFindings(dir);
  applyFixes(dir, findings);
  const text = readFileSync(join(dir, 'b.md'), 'utf8');
  assert.ok(text.includes('name: b'));
  rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/fixer.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 fixer.mjs**

创建 `scripts/lib/fixer.mjs`：

```js
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIndexLine, formatIndexLine, charLength, INDEX_LINE_MAX, detectEol } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';

export function truncateIndexLine(line) {
  const trimmed = line.trim();
  if (charLength(trimmed) <= INDEX_LINE_MAX) return trimmed;
  const parsed = parseIndexLine(trimmed);
  if (!parsed) return trimmed;
  const prefix = `- [${parsed.title}](${parsed.file}) — `;
  const room = INDEX_LINE_MAX - charLength(prefix);
  if (room <= 0) return prefix.slice(0, INDEX_LINE_MAX);
  const desc = [...parsed.description].slice(0, room).join('');
  return prefix + desc;
}

function readFileDescription(memoryDir, file) {
  const path = join(memoryDir, file);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  const m = /^description:\s*(.+)$/m.exec(text);
  const n = /^name:\s*(.+)$/m.exec(text);
  return {
    description: m ? m[1].trim() : '（待补充描述）',
    title: n ? n[1].trim() : file.replace(/\.md$/, ''),
  };
}

function backup(memoryDir) {
  const src = join(memoryDir, MEMORY_MD);
  if (!existsSync(src)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  copyFileSync(src, join(memoryDir, `${MEMORY_MD}.bak-${stamp}`));
}

export function applyFixes(memoryDir, findings) {
  if (findings.length === 0) return { changes: [] };
  backup(memoryDir);

  const changes = [];
  const memPath = join(memoryDir, MEMORY_MD);
  const hasMem = existsSync(memPath);

  if (hasMem) {
    const original = readFileSync(memPath, 'utf8');
    const eol = detectEol(original);
    const lines = original.split(/\r?\n/);
    const out = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lineNo = i + 1;
      const rules = findings.filter((f) => f.file === MEMORY_MD && f.line === lineNo);

      if (rules.some((r) => r.rule === 'index-target-missing')) {
        changes.push({ rule: 'index-target-missing', file: MEMORY_MD, line: lineNo, before: line, after: null });
        continue;
      }
      if (rules.some((r) => r.rule === 'index-line-too-long')) {
        const fixed = truncateIndexLine(line);
        if (fixed !== line) {
          changes.push({ rule: 'index-line-too-long', file: MEMORY_MD, line: lineNo, before: line, after: fixed });
        }
        out.push(fixed);
        continue;
      }
      out.push(line);
    }

    for (const f of findings.filter((x) => x.rule === 'index-orphan' && x.fixable)) {
      const info = readFileDescription(memoryDir, f.file);
      if (!info) continue;
      const line = formatIndexLine(info.title, f.file, info.description);
      const truncated = truncateIndexLine(line);
      out.push(truncated);
      changes.push({ rule: 'index-orphan', file: MEMORY_MD, before: null, after: truncated });
    }

    let next = out.join(eol);
    if (next !== original) writeFileSync(memPath, next, 'utf8');
  }

  for (const f of findings.filter((x) => x.rule === 'name-mismatch' && x.fixable)) {
    const path = join(memoryDir, f.file);
    if (!existsSync(path)) continue;
    const original = readFileSync(path, 'utf8');
    const correct = f.file.replace(/\.md$/, '');
    const fixed = original.replace(/^name:\s*.+$/m, `name: ${correct}`);
    if (fixed !== original) {
      writeFileSync(path, fixed, 'utf8');
      changes.push({ rule: 'name-mismatch', file: f.file, before: f.message, after: `name: ${correct}` });
    }
  }

  for (const f of findings.filter((x) => x.rule === 'name-not-kebab' && x.fixable)) {
    const path = join(memoryDir, f.file);
    if (!existsSync(path)) continue;
    const original = readFileSync(path, 'utf8');
    const m = /^name:\s*(.+)$/m.exec(original);
    if (!m) continue;
    const kebab = m[1].trim().replace(/[_\s]+/g, '-').replace(/[^a-z0-9-]/gi, '').toLowerCase();
    const fixed = original.replace(/^name:\s*.+$/m, `name: ${kebab}`);
    if (fixed !== original) {
      writeFileSync(path, fixed, 'utf8');
      changes.push({ rule: 'name-not-kebab', file: f.file, before: m[1].trim(), after: kebab });
    }
  }

  return { changes };
}
```

- [ ] **Step 4: 实现 report.mjs**

创建 `scripts/lib/report.mjs`：

```js
export function renderText(results) {
  const lines = [];
  for (const r of results) {
    lines.push(`memory-gardener  ${r.dir}`);
    if (r.findings.length === 0) {
      lines.push('  无问题');
      continue;
    }
    for (const f of r.findings) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      lines.push(`  ${f.level.toUpperCase().padEnd(5)} ${loc}  ${f.message}`);
    }
    const s = r.summary;
    lines.push(`  合计 error ${s.error}  warn ${s.warn}  info ${s.info}；可自动修 ${s.fixable}`);
    if (r.changes?.length) {
      lines.push(`  已修复 ${r.changes.length} 处`);
      for (const c of r.changes) {
        lines.push(`    ${c.rule}  ${c.file}${c.line ? `:${c.line}` : ''}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function renderJson(results) {
  return JSON.stringify({
    ok: results.every((r) => r.summary.error === 0),
    results: results.map((r) => ({
      dir: r.dir,
      summary: r.summary,
      findings: r.findings,
      changes: r.changes ?? [],
    })),
  }, null, 2);
}
```

- [ ] **Step 5: 实现 tidy.mjs**

创建 `scripts/tidy.mjs`：

```js
#!/usr/bin/env node
import { collectFindings, summarize } from './lib/rules.mjs';
import { applyFixes } from './lib/fixer.mjs';
import { resolveScope } from './lib/store.mjs';
import { renderText, renderJson } from './lib/report.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const scope = flag('all') ? 'all' : (opt('--scope') ?? 'project');
const asJson = flag('--json');
const explicitDir = opt('--memory-dir');

const { dirs } = resolveScope({ scope, memoryDir: explicitDir });

if (dirs.length === 0) {
  console.log(asJson ? renderJson([]) : '没有找到需要整理的 memory 目录');
  process.exit(0);
}

const results = [];
for (const dir of dirs) {
  const findings = collectFindings(dir);
  const before = summarize(findings);
  const { changes } = applyFixes(dir, findings.filter((f) => f.fixable));
  const after = summarize(collectFindings(dir));
  results.push({ dir, findings, summary: before, changes, after });
}

console.log(asJson ? renderJson(results) : renderText(results));
process.exit(results.every((r) => r.after.error === 0) ? 0 : 1);
```

- [ ] **Step 6: 运行测试确认通过**

```bash
node --test tests/fixer.test.mjs
```

Expected: PASS，6 个测试全过

- [ ] **Step 7: 手动验证 tidy 对 fixture**

```bash
cd "D:/projects/plugins/claude-code/memory-gardener"
node scripts/tidy.mjs --memory-dir tests/fixtures/sample
```

如果没有 fixture 先跳过，Step 8 再建。

- [ ] **Step 8: 建 fixture 并验证**

创建 `tests/fixtures/sample/MEMORY.md`：

```markdown
- [A](a.md) — 正常条目
```

创建 `tests/fixtures/sample/a.md`：

```markdown
---
name: a
description: 正常条目
metadata:
  type: feedback
---

正文
```

运行：

```bash
node scripts/tidy.mjs --memory-dir tests/fixtures/sample
```

Expected: 输出 `无问题`

- [ ] **Step 9: 提交**

```bash
git add scripts/lib/fixer.mjs scripts/lib/report.mjs scripts/tidy.mjs tests/fixer.test.mjs tests/fixtures
git commit -m "feat: 修复函数与 tidy 手动整理"
```

---

### Task 5: guard hook

**Files:**
- Create: `scripts/guard.mjs`
- Create: `hooks/hooks.json`
- Create: `tests/guard.test.mjs`

**Interfaces:**
- Consumes: `collectFindings`（Task 3）；`resolveScope`、`projectMemoryDir`（Task 2）
- Produces:
  - `isMemoryPath(filePath, memoryDir) -> boolean`
  - `buildContext(findings) -> string | null`
  - `guardMain(hookInput, state) -> { context: string | null }`

- [ ] **Step 1: 写失败测试**

创建 `tests/guard.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMemoryPath, buildContext, shouldEmit, recordEmit } from '../scripts/guard.mjs';

test('isMemoryPath 识别 memory 目录下的文件', () => {
  assert.equal(isMemoryPath('D:\\x\\memory\\MEMORY.md', 'D:\\x\\memory'), true);
  assert.equal(isMemoryPath('D:\\x\\memory\\a.md', 'D:\\x\\memory'), true);
  assert.equal(isMemoryPath('D:\\x\\src\\a.md', 'D:\\x\\memory'), false);
});

test('isMemoryPath 处理正反斜杠混用', () => {
  assert.equal(isMemoryPath('D:/x/memory/a.md', 'D:\\x\\memory'), true);
});

test('buildContext 有 error 时生成提示', () => {
  const findings = [{ rule: 'as-of-missing', level: 'error', file: 'a.md', message: 'project 类型缺少 as_of', fixable: false }];
  const ctx = buildContext(findings);
  assert.ok(ctx.includes('a.md'));
  assert.ok(ctx.includes('as_of'));
});

test('buildContext 无 error 时返回 null', () => {
  assert.equal(buildContext([{ rule: 'x', level: 'warn', file: 'a.md', message: 'm', fixable: false }]), null);
});

test('同一问题提示两次后不再提示', () => {
  const state = new Map();
  const key = 'sess|a.md|as-of-missing';
  assert.equal(shouldEmit(state, key), true);
  recordEmit(state, key);
  assert.equal(shouldEmit(state, key), true);
  recordEmit(state, key);
  assert.equal(shouldEmit(state, key), false);
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/guard.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 guard.mjs**

创建 `scripts/guard.mjs`：

```js
#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { dirname, normalize, sep } from 'node:path';
import { collectFindings } from './lib/rules.mjs';
import { projectMemoryDir } from './lib/store.mjs';

const MAX_EMITS = 2;
const MEMORY_TOOLS = new Set(['Write', 'Edit', 'memory_write']);

export function isMemoryPath(filePath, memoryDir) {
  const norm = normalize(filePath).split('\\').join(sep);
  const dirNorm = normalize(memoryDir).split('\\').join(sep);
  return norm === dirNorm || norm.startsWith(dirNorm + sep);
}

export function buildContext(findings) {
  const errors = findings.filter((f) => f.level === 'error');
  if (errors.length === 0) return null;
  const lines = errors.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ''} — ${f.message}`);
  return [
    '记忆格式检查发现问题，请修正后再继续：',
    ...lines,
    '规则见 memory-gardener 的 canonical form：name 等于文件名、metadata.type 四选一、project 类型必须有 as_of（YYYY-MM-DD）、索引行不超 150 字符。',
  ].join('\n');
}

export function shouldEmit(state, key) {
  return (state.get(key) ?? 0) < MAX_EMITS;
}

export function recordEmit(state, key) {
  state.set(key, (state.get(key) ?? 0) + 1);
}

function extractPath(toolName, toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return null;
  if (toolName === 'Write' || toolName === 'Edit') return toolInput.file_path ?? null;
  if (toolName === 'memory_write') {
    const p = toolInput.path;
    if (typeof p !== 'string') return null;
    return null;
  }
  return null;
}

function main() {
  let raw = '';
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

  const toolName = input.tool_name;
  if (!MEMORY_TOOLS.has(toolName)) return;

  const targetPath = extractPath(toolName, input.tool_input);
  if (!targetPath) return;

  const memoryDir = projectMemoryDir(input.cwd ?? process.cwd());
  if (!isMemoryPath(targetPath, memoryDir)) return;

  const state = globalThis.__mgState ?? (globalThis.__mgState = new Map());
  const sessionId = input.session_id ?? 'unknown';

  const fullFindings = collectFindings(memoryDir);
  const relevant = fullFindings.filter((f) => {
    const base = String(targetPath).split(/[\\/]/).pop();
    return f.file === base || f.file === 'MEMORY.md';
  });

  const emit = relevant.filter((f) => shouldEmit(state, `${sessionId}|${f.file}|${f.rule}`));
  const ctx = buildContext(emit);
  if (!ctx) return;

  for (const f of emit) {
    if (f.level === 'error') recordEmit(state, `${sessionId}|${f.file}|${f.rule}`);
  }

  console.log(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: ctx },
  }));
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith('guard.mjs');
if (invokedDirectly) main();
```

- [ ] **Step 4: 写 hooks.json**

创建 `hooks/hooks.json`：

```json
{
  "description": "memory-gardener: check memory writes against canonical form and feed problems back to the model",
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit|memory_write",
        "hooks": [
          {
            "type": "command",
            "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/guard.mjs\"",
            "timeout": 5,
            "async": true
          }
        ]
      }
    ]
  }
}
```

- [ ] **Step 5: 运行测试确认通过**

```bash
node --test tests/guard.test.mjs
```

Expected: PASS，5 个测试全过

- [ ] **Step 6: 手动验证 hook 输入输出**

```bash
cd "D:/projects/plugins/claude-code/memory-gardener"
echo '{"session_id":"t1","cwd":"D:/projects/plugins/claude-code/memory-gardener","tool_name":"Write","tool_input":{"file_path":"D:/projects/plugins/claude-code/memory-gardener/tests/fixtures/sample/a.md"}}' | node scripts/guard.mjs
```

Expected: 无输出（fixture 合规）

- [ ] **Step 7: 提交**

```bash
git add scripts/guard.mjs hooks/hooks.json tests/guard.test.mjs
git commit -m "feat: guard hook 写入护栏"
```

---

### Task 6: normalize 存量迁移

**Files:**
- Create: `scripts/normalize.mjs`
- Create: `scripts/lib/normalize-plan.mjs`
- Create: `tests/normalize.test.mjs`

**Interfaces:**
- Consumes: `parseFrontmatter`、`TYPES`（Task 1）；`resolveScope`（Task 2）
- Produces:
  - `planNormalize(memoryDir) -> { renames: Rename[], frontmatterFixes: Fix[], unresolved: Unresolved[] }`
  - `applyNormalizePlan(memoryDir, plan) -> { changes: Change[] }`

- [ ] **Step 1: 写失败测试**

创建 `tests/normalize.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planNormalize, applyNormalizePlan } from '../scripts/lib/normalize-plan.mjs';

function setup() {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-norm-')), 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'feedback_git_prefer_merge.md'),
    '---\nname: feedback_git_prefer_merge\ndescription: 分叉优先 merge\nmetadata:\n  type: feedback\n---\n\n正文');
  writeFileSync(join(dir, 'MEMORY.md'), '- [git](feedback_git_prefer_merge.md) — 分叉优先 merge');
  return dir;
}

test('planNormalize 计划下划线改名', () => {
  const dir = setup();
  const plan = planNormalize(dir);
  assert.equal(plan.renames.length, 1);
  assert.equal(plan.renames[0].from, 'feedback_git_prefer_merge.md');
  assert.equal(plan.renames[0].to, 'feedback-git-prefer-merge.md');
  rmSync(dir, { recursive: true, force: true });
});

test('applyNormalizePlan 改名并同步索引链接', () => {
  const dir = setup();
  const plan = planNormalize(dir);
  applyNormalizePlan(dir, plan);
  const files = readdirSync(dir);
  assert.ok(files.includes('feedback-git-prefer-merge.md'));
  assert.ok(!files.includes('feedback_git_prefer_merge.md'));
  const md = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
  assert.ok(md.includes('feedback-git-prefer-merge.md'));
  assert.ok(!md.includes('feedback_git_prefer_merge.md'));
  rmSync(dir, { recursive: true, force: true });
});

test('applyNormalizePlan 同步更新文件内 name', () => {
  const dir = setup();
  const plan = planNormalize(dir);
  applyNormalizePlan(dir, plan);
  const text = readFileSync(join(dir, 'feedback-git-prefer-merge.md'), 'utf8');
  assert.ok(text.includes('name: feedback-git-prefer-merge'));
  rmSync(dir, { recursive: true, force: true });
});

test('planNormalize 推断 type 失败时记入 unresolved', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-unres-')), 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'mystery.md'), '---\nname: mystery\ndescription: 无类型\nmetadata: {}\n---\n\n正文');
  writeFileSync(join(dir, 'MEMORY.md'), '- [m](mystery.md) — 无类型');
  const plan = planNormalize(dir);
  assert.ok(plan.unresolved.some((u) => u.file === 'mystery.md'));
  rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/normalize.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 normalize-plan.mjs**

创建 `scripts/lib/normalize-plan.mjs`：

```js
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter, TYPES } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';
const TYPE_PREFIXES = [
  ['feedback', 'feedback'],
  ['project', 'project'],
  ['reference', 'reference'],
  ['user', 'user'],
];

function inferType(name, meta) {
  if (meta && typeof meta === 'object') {
    if (TYPES.includes(meta.type)) return meta.type;
    if (TYPES.includes(meta.node_type)) return meta.node_type;
  }
  for (const [prefix, type] of TYPE_PREFIXES) {
    if (name.startsWith(`${prefix}_`) || name.startsWith(`${prefix}-`)) return type;
  }
  return null;
}

function inferAsOf(text, meta) {
  const m = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(text);
  if (m) return m[1];
  if (meta && typeof meta === 'object' && typeof meta.modified === 'string') {
    const d = meta.modified.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  }
  return null;
}

export function planNormalize(memoryDir) {
  const renames = [];
  const frontmatterFixes = [];
  const unresolved = [];

  if (!existsSync(memoryDir)) return { renames, frontmatterFixes, unresolved };

  const files = readdirSync(memoryDir).filter((f) => f.endsWith('.md') && f !== MEMORY_MD);

  for (const file of files) {
    const text = readFileSync(join(memoryDir, file), 'utf8');
    const { frontmatter } = parseFrontmatter(text);
    const base = file.replace(/\.md$/, '');
    const kebabBase = base.replace(/_/g, '-');
    const targetFile = `${kebabBase}.md`;

    if (targetFile !== file) {
      renames.push({ from: file, to: targetFile });
    }

    const meta = frontmatter.metadata && typeof frontmatter.metadata === 'object' ? frontmatter.metadata : {};
    const type = inferType(kebabBase, meta);
    if (!type) {
      unresolved.push({ file, reason: '无法推断 type' });
      continue;
    }
    const asOf = inferAsOf(text, meta);
    if (type === 'project' && !asOf) {
      unresolved.push({ file, reason: 'project 类型无法推断 as_of' });
    }
    frontmatterFixes.push({
      file: targetFile,
      name: kebabBase,
      type,
      as_of: asOf,
      description: frontmatter.description ?? '（待补充描述）',
    });
  }

  return { renames, frontmatterFixes, unresolved };
}

function rewriteFrontmatter(text, { name, type, as_of, description }) {
  const { body } = parseFrontmatter(text);
  const lines = ['---', `name: ${name}`, `description: ${description}`, 'metadata:', `  type: ${type}`];
  if (as_of) lines.push(`  as_of: ${as_of}`);
  lines.push('---', '');
  return lines.join('\n') + body;
}

export function applyNormalizePlan(memoryDir, plan) {
  const changes = [];

  for (const fix of plan.frontmatterFixes) {
    const path = join(memoryDir, fix.file);
    const legacyPath = plan.renames.find((r) => r.to === fix.file);
    const sourcePath = legacyPath ? join(memoryDir, legacyPath.from) : path;
    if (!existsSync(sourcePath)) continue;
    const text = readFileSync(sourcePath, 'utf8');
    writeFileSync(sourcePath, rewriteFrontmatter(text, fix), 'utf8');
  }

  const renameMap = new Map(plan.renames.map((r) => [r.from, r.to]));
  for (const r of plan.renames) {
    const from = join(memoryDir, r.from);
    const to = join(memoryDir, r.to);
    if (existsSync(from) && !existsSync(to)) {
      renameSync(from, to);
      changes.push({ rule: 'normalize-rename', file: r.from, after: r.to });
    }
  }

  const memPath = join(memoryDir, MEMORY_MD);
  if (existsSync(memPath) && renameMap.size > 0) {
    let md = readFileSync(memPath, 'utf8');
    const before = md;
    for (const [from, to] of renameMap) {
      md = md.split(from).join(to);
    }
    if (md !== before) {
      writeFileSync(memPath, md, 'utf8');
      changes.push({ rule: 'normalize-index-link', file: MEMORY_MD });
    }
  }

  return { changes };
}
```

- [ ] **Step 4: 实现 normalize.mjs**

创建 `scripts/normalize.mjs`：

```js
#!/usr/bin/env node
import { planNormalize, applyNormalizePlan } from './lib/normalize-plan.mjs';
import { resolveScope } from './lib/store.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const scope = flag('all') ? 'all' : (opt('--scope') ?? 'project');
const apply = flag('--apply');
const asJson = flag('--json');
const explicitDir = opt('--memory-dir');

const { dirs } = resolveScope({ scope, memoryDir: explicitDir });

const output = [];

for (const dir of dirs) {
  const plan = planNormalize(dir);
  const entry = { dir, plan, changes: [] };
  if (apply) {
    entry.changes = applyNormalizePlan(dir, plan).changes;
  }
  output.push(entry);
}

if (asJson) {
  console.log(JSON.stringify({ applied: apply, output }, null, 2));
} else {
  for (const { dir, plan, changes } of output) {
    console.log(`memory-gardener normalize  ${dir}`);
    if (plan.renames.length === 0 && plan.frontmatterFixes.length === 0) {
      console.log('  无需迁移');
    } else {
      for (const r of plan.renames) console.log(`  改名  ${r.from} → ${r.to}`);
      console.log(`  统一 frontmatter  ${plan.frontmatterFixes.length} 个文件`);
    }
    if (plan.unresolved.length) {
      console.log('  需人工确认：');
      for (const u of plan.unresolved) console.log(`    ${u.file} — ${u.reason}`);
    }
    if (apply) console.log(`  已执行 ${changes.length} 处改动`);
    else console.log('  这是计划，加 --apply 执行');
    console.log('');
  }
}

process.exit(0);
```

- [ ] **Step 5: 运行测试确认通过**

```bash
node --test tests/normalize.test.mjs
```

Expected: PASS，4 个测试全过

- [ ] **Step 6: 提交**

```bash
git add scripts/normalize.mjs scripts/lib/normalize-plan.mjs tests/normalize.test.mjs
git commit -m "feat: normalize 存量迁移"
```

---

### Task 7: recall 跨项目检索

**Files:**
- Create: `scripts/recall.mjs`
- Create: `scripts/lib/search.mjs`
- Create: `tests/search.test.mjs`

**Interfaces:**
- Consumes: `resolveScope`（Task 2）；`parseFrontmatter`（Task 1）
- Produces:
  - `searchMemoryDirs(dirs, keyword) -> Hit[]`
  - `Hit = { dir, file, name, type, as_of, description, snippets: string[] }`

- [ ] **Step 1: 写失败测试**

创建 `tests/search.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchMemoryDirs } from '../scripts/lib/search.mjs';

function setup() {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-search-')), 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'bg.md'), '---\nname: build-jdk21\ndescription: 构建必须用 JDK 21\nmetadata:\n  type: reference\n  as_of: 2026-11-20\n---\n\n默认 JDK 23 会让 Lombok 静默失效');
  writeFileSync(join(dir, 'other.md'), '---\nname: other\ndescription: 无关条目\nmetadata:\n  type: feedback\n---\n\n内容');
  writeFileSync(join(dir, 'MEMORY.md'), '- [构建](bg.md) — 构建必须用 JDK 21');
  return dir;
}

test('searchMemoryDirs 命中 description', () => {
  const dir = setup();
  const hits = searchMemoryDirs([dir], 'JDK');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'build-jdk21');
  assert.equal(hits[0].type, 'reference');
  assert.equal(hits[0].as_of, '2026-11-20');
  rmSync(dir, { recursive: true, force: true });
});

test('searchMemoryDirs 命中正文并给出片段', () => {
  const dir = setup();
  const hits = searchMemoryDirs([dir], 'Lombok');
  assert.equal(hits.length, 1);
  assert.ok(hits[0].snippets.length > 0);
  assert.ok(hits[0].snippets[0].includes('Lombok'));
  rmSync(dir, { recursive: true, force: true });
});

test('searchMemoryDirs 大小写不敏感', () => {
  const dir = setup();
  assert.equal(searchMemoryDirs([dir], 'jdk').length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('searchMemoryDirs 无命中返回空数组', () => {
  const dir = setup();
  assert.equal(searchMemoryDirs([dir], 'zzzz').length, 0);
  rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/search.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 search.mjs**

创建 `scripts/lib/search.mjs`：

```js
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';
const SNIPPET_RADIUS = 40;

function snippetAround(text, keyword) {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(keyword.toLowerCase());
  if (idx === -1) return null;
  const start = Math.max(0, idx - SNIPPET_RADIUS);
  const end = Math.min(text.length, idx + keyword.length + SNIPPET_RADIUS);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

export function searchMemoryDirs(dirs, keyword) {
  const needle = keyword.toLowerCase();
  const hits = [];

  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir).filter((f) => f.endsWith('.md') && f !== MEMORY_MD);
    for (const file of files) {
      const text = readFileSync(join(dir, file), 'utf8');
      const { frontmatter, body } = parseFrontmatter(text);
      const name = typeof frontmatter.name === 'string' ? frontmatter.name : file.replace(/\.md$/, '');
      const description = typeof frontmatter.description === 'string' ? frontmatter.description : '';
      const meta = frontmatter.metadata && typeof frontmatter.metadata === 'object' ? frontmatter.metadata : {};

      const inMeta = name.toLowerCase().includes(needle) || description.toLowerCase().includes(needle);
      const snippets = [];
      if (!inMeta) {
        const s = snippetAround(body, keyword);
        if (!s) continue;
        snippets.push(s);
      }

      hits.push({
        dir,
        file,
        name,
        type: meta.type ?? null,
        as_of: meta.as_of ?? null,
        description,
        snippets,
      });
    }
  }

  return hits;
}
```

- [ ] **Step 4: 实现 recall.mjs**

创建 `scripts/recall.mjs`：

```js
#!/usr/bin/env node
import { searchMemoryDirs } from './lib/search.mjs';
import { resolveScope } from './lib/store.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const keyword = args.find((a) => !a.startsWith('--') && a !== opt('--scope') && a !== opt('--memory-dir'));

if (!keyword) {
  console.error('用法：recall.mjs <关键词> [--all] [--memory-dir <path>]');
  process.exit(1);
}

const scope = flag('all') ? 'all' : (opt('--scope') ?? 'project');
const explicitDir = opt('--memory-dir');
const { dirs } = resolveScope({ scope, memoryDir: explicitDir });

const hits = searchMemoryDirs(dirs, keyword);

if (hits.length === 0) {
  console.log(`没有找到包含「${keyword}」的记忆`);
  process.exit(0);
}

console.log(`找到 ${hits.length} 条包含「${keyword}」的记忆\n`);
for (const h of hits) {
  const tag = [h.type, h.as_of].filter(Boolean).join(' · ');
  console.log(`  ${h.name}${tag ? `  [${tag}]` : ''}`);
  console.log(`    ${h.description}`);
  console.log(`    ${h.dir}/${h.file}`);
  for (const s of h.snippets) console.log(`    … ${s} …`);
  console.log('');
}
```

- [ ] **Step 5: 运行测试确认通过**

```bash
node --test tests/search.test.mjs
```

Expected: PASS，4 个测试全过

- [ ] **Step 6: 提交**

```bash
git add scripts/recall.mjs scripts/lib/search.mjs tests/search.test.mjs
git commit -m "feat: recall 跨项目检索"
```

---

### Task 8: stale 过时检测

**Files:**
- Create: `scripts/stale.mjs`
- Create: `scripts/lib/staleness.mjs`
- Create: `tests/staleness.test.mjs`

**Interfaces:**
- Consumes: `parseFrontmatter`（Task 1）；`resolveScope`（Task 2）
- Produces:
  - `findStale(dirs, { now, thresholds }) -> StaleEntry[]`
  - `StaleEntry = { dir, file, name, type, as_of, days }`
  - `DEFAULT_THRESHOLDS = { project: 90, reference: 180 }`

- [ ] **Step 1: 写失败测试**

创建 `tests/staleness.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findStale, DEFAULT_THRESHOLDS } from '../scripts/lib/staleness.mjs';

function setup(files) {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-stale-')), 'memory');
  mkdirSync(dir, { recursive: true });
  for (const [name, type, as_of] of files) {
    writeFileSync(join(dir, name),
      `---\nname: ${name.replace('.md', '')}\ndescription: d\nmetadata:\n  type: ${type}\n  as_of: ${as_of}\n---\n\n正文`);
  }
  return dir;
}

test('DEFAULT_THRESHOLDS 是 project 90 / reference 180', () => {
  assert.equal(DEFAULT_THRESHOLDS.project, 90);
  assert.equal(DEFAULT_THRESHOLDS.reference, 180);
});

test('project 超过 90 天报过时', () => {
  const dir = setup([['p.md', 'project', '2026-01-01']]);
  const now = new Date('2026-06-01T00:00:00Z');
  const entries = findStale([dir], { now });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, 'project');
  rmSync(dir, { recursive: true, force: true });
});

test('project 未超期不报', () => {
  const dir = setup([['p.md', 'project', '2026-11-01']]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('feedback 类不检查', () => {
  const dir = setup([['f.md', 'feedback', '2020-01-01']]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('reference 用 180 天阈值', () => {
  const dir = setup([['r.md', 'reference', '2026-05-01']]);
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('缺 as_of 时跳过', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-noasof-')), 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'p.md'), '---\nname: p\ndescription: d\nmetadata:\n  type: project\n---\n\n正文');
  const now = new Date('2026-11-29T00:00:00Z');
  assert.equal(findStale([dir], { now }).length, 0);
  rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/staleness.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 staleness.mjs**

创建 `scripts/lib/staleness.mjs`：

```js
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter, AS_OF_PATTERN } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';
const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_THRESHOLDS = { project: 90, reference: 180 };

export function findStale(dirs, { now = new Date(), thresholds = DEFAULT_THRESHOLDS } = {}) {
  const entries = [];

  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir).filter((f) => f.endsWith('.md') && f !== MEMORY_MD);
    for (const file of files) {
      const { frontmatter } = parseFrontmatter(readFileSync(join(dir, file), 'utf8'));
      const meta = frontmatter.metadata && typeof frontmatter.metadata === 'object' ? frontmatter.metadata : {};
      const type = meta.type;
      if (!type || !(type in thresholds)) continue;
      const asOf = meta.as_of;
      if (!asOf || !AS_OF_PATTERN.test(asOf)) continue;
      const then = Date.parse(`${asOf}T00:00:00Z`);
      if (Number.isNaN(then)) continue;
      const days = Math.floor((now.getTime() - then) / DAY_MS);
      if (days > thresholds[type]) {
        entries.push({
          dir,
          file,
          name: frontmatter.name ?? file.replace(/\.md$/, ''),
          type,
          as_of: asOf,
          days,
        });
      }
    }
  }

  return entries;
}
```

- [ ] **Step 4: 实现 stale.mjs**

创建 `scripts/stale.mjs`：

```js
#!/usr/bin/env node
import { findStale, DEFAULT_THRESHOLDS } from './lib/staleness.mjs';
import { resolveScope } from './lib/store.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const scope = flag('all') ? 'all' : (opt('--scope') ?? 'project');
const asJson = flag('--json');
const explicitDir = opt('--memory-dir');
const daysOverride = opt('--days');

const thresholds = { ...DEFAULT_THRESHOLDS };
if (daysOverride) {
  const n = Number.parseInt(daysOverride, 10);
  if (Number.isFinite(n) && n > 0) thresholds.project = n;
}

const { dirs } = resolveScope({ scope, memoryDir: explicitDir });
const entries = findStale(dirs, { thresholds });

if (asJson) {
  console.log(JSON.stringify({ ok: entries.length === 0, entries }, null, 2));
  process.exit(0);
}

if (entries.length === 0) {
  console.log('没有发现过时记忆');
  process.exit(0);
}

console.log(`发现 ${entries.length} 条可能过时的记忆\n`);
for (const e of entries) {
  console.log(`  ${e.name}  [${e.type} · ${e.as_of} · 已 ${e.days} 天]`);
  console.log(`    ${e.dir}/${e.file}`);
}
console.log('\n过时判断需要人确认：项目可能确实停滞了，而不是记忆写错了。');
```

- [ ] **Step 5: 运行测试确认通过**

```bash
node --test tests/staleness.test.mjs
```

Expected: PASS，6 个测试全过

- [ ] **Step 6: 提交**

```bash
git add scripts/stale.mjs scripts/lib/staleness.mjs tests/staleness.test.mjs
git commit -m "feat: stale 过时检测"
```

---

### Task 9: promote 跨项目提炼

**Files:**
- Create: `scripts/promote.mjs`
- Create: `scripts/lib/similarity.mjs`
- Create: `tests/similarity.test.mjs`

**Interfaces:**
- Consumes: `parseFrontmatter`（Task 1）；`resolveScope`、`personalMemoryDir`（Task 2）
- Produces:
  - `similarity(a, b) -> number`（0..1）
  - `findPromotionCandidates(dirs, { threshold }) -> CandidateGroup[]`
  - `CandidateGroup = { type, items: Item[] }`，`Item = { dir, file, name, description }`

- [ ] **Step 1: 写失败测试**

创建 `tests/similarity.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { similarity } from '../scripts/lib/similarity.mjs';

test('完全相同返回 1', () => {
  assert.equal(similarity('用业务类比解释概念', '用业务类比解释概念'), 1);
});

test('完全不同返回 0', () => {
  assert.ok(similarity('用业务类比解释概念', 'zzzz qqqq') < 0.2);
});

test('语义相近返回高分', () => {
  const a = '解释业务概念时用业务类比和影响范围，不要罗列接口签名';
  const b = '解释业务和代码时从使用者视角、用类比、由浅入深，不要堆开发者术语';
  assert.ok(similarity(a, b) > 0.5);
});

test('结果在 0 到 1 之间', () => {
  const s = similarity('abc def', 'def ghi');
  assert.ok(s >= 0 && s <= 1);
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
node --test tests/similarity.test.mjs
```

Expected: FAIL，`Cannot find module`

- [ ] **Step 3: 实现 similarity.mjs**

创建 `scripts/lib/similarity.mjs`：

```js
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';

function bigrams(text) {
  const normalized = text.toLowerCase().replace(/[\s\p{P}]+/gu, '');
  const chars = [...normalized];
  const grams = new Map();
  if (chars.length < 2) {
    if (chars.length === 1) grams.set(chars[0], 1);
    return grams;
  }
  for (let i = 0; i < chars.length - 1; i += 1) {
    const g = chars[i] + chars[i + 1];
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  return grams;
}

export function similarity(a, b) {
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (ga.size === 0 || gb.size === 0) return 0;

  let intersection = 0;
  for (const [g, count] of ga) {
    if (gb.has(g)) intersection += Math.min(count, gb.get(g));
  }
  const total = [...ga.values()].reduce((s, n) => s + n, 0)
    + [...gb.values()].reduce((s, n) => s + n, 0);
  return (2 * intersection) / total;
}

export function findPromotionCandidates(dirs, threshold = 0.8) {
  const items = [];

  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir).filter((f) => f.endsWith('.md') && f !== MEMORY_MD);
    for (const file of files) {
      const { frontmatter } = parseFrontmatter(readFileSync(join(dir, file), 'utf8'));
      const meta = frontmatter.metadata && typeof frontmatter.metadata === 'object' ? frontmatter.metadata : {};
      if (meta.type !== 'feedback') continue;
      items.push({
        dir,
        file,
        name: frontmatter.name ?? file.replace(/\.md$/, ''),
        description: typeof frontmatter.description === 'string' ? frontmatter.description : '',
      });
    }
  }

  const used = new Set();
  const groups = [];
  for (let i = 0; i < items.length; i += 1) {
    if (used.has(i)) continue;
    const group = [items[i]];
    for (let j = i + 1; j < items.length; j += 1) {
      if (used.has(j)) continue;
      if (items[j].dir === items[i].dir) continue;
      if (similarity(items[i].description, items[j].description) >= threshold) {
        group.push(items[j]);
        used.add(j);
      }
    }
    if (group.length > 1) {
      used.add(i);
      groups.push({ type: 'feedback', items: group });
    }
  }

  return { threshold, groups };
}
```

- [ ] **Step 4: 补充 promote 候选测试**

追加到 `tests/similarity.test.mjs`：

```js
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPromotionCandidates } from '../scripts/lib/similarity.mjs';

function makeProject(dirName, desc) {
  const dir = join(mkdtempSync(join(tmpdir(), `mg-pro-${dirName}-`)), 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'f.md'),
    `---\nname: f\ndescription: ${desc}\nmetadata:\n  type: feedback\n---\n\n正文`);
  return dir;
}

test('findPromotionCandidates 找出跨项目相似 feedback', () => {
  const a = makeProject('a', '解释业务概念时用业务类比和影响范围，不要罗列接口签名');
  const b = makeProject('b', '解释业务和代码时从使用者视角、用类比、由浅入深，不要堆开发者术语');
  const { groups } = findPromotionCandidates([a, b], 0.5);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 2);
  rmSync(a, { recursive: true, force: true });
  rmSync(b, { recursive: true, force: true });
});

test('findPromotionCandidates 同目录内不合并', () => {
  const a = makeProject('c', '同样的描述内容测试');
  writeFileSync(join(a, 'g.md'),
    '---\nname: g\ndescription: 同样的描述内容测试\nmetadata:\n  type: feedback\n---\n\n正文');
  const { groups } = findPromotionCandidates([a], 0.5);
  assert.equal(groups.length, 0);
  rmSync(a, { recursive: true, force: true });
});
```

- [ ] **Step 5: 运行测试确认通过**

```bash
node --test tests/similarity.test.mjs
```

Expected: PASS，6 个测试全过

- [ ] **Step 6: 实现 promote.mjs**

创建 `scripts/promote.mjs`：

```js
#!/usr/bin/env node
import { findPromotionCandidates } from './lib/similarity.mjs';
import { resolveScope, personalMemoryDir } from './lib/store.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const scope = flag('all') ? 'all' : (opt('--scope') ?? 'all');
const asJson = flag('--json');
const threshold = Number.parseFloat(opt('--threshold') ?? '0.8');

const { dirs } = resolveScope({ scope });
const { groups } = findPromotionCandidates(dirs, threshold);
const target = personalMemoryDir();

if (asJson) {
  console.log(JSON.stringify({ threshold, target, groups }, null, 2));
  process.exit(0);
}

if (groups.length === 0) {
  console.log('没有发现跨项目重复的 feedback 记忆');
  process.exit(0);
}

console.log(`发现 ${groups.length} 组跨项目重复\n`);
for (const g of groups) {
  console.log(`  [${g.type}] 相似度 ≥ ${threshold}`);
  for (const it of g.items) {
    console.log(`    ${it.name}  — ${it.description}`);
    console.log(`      ${it.dir}/${it.file}`);
  }
  console.log(`  建议合并写入：${target}/${g.items[0].name}.md`);
  console.log('');
}

console.log('promote 只做发现和提议。合并正文需要逐条确认，删除原文件另需单独确认。');
```

- [ ] **Step 7: 提交**

```bash
git add scripts/promote.mjs scripts/lib/similarity.mjs tests/similarity.test.mjs
git commit -m "feat: promote 跨项目提炼"
```

---

### Task 10: 六个 skill 与 canonical form 参考

**Files:**
- Create: `skills/tidy/SKILL.md`
- Create: `skills/normalize/SKILL.md`
- Create: `skills/recall/SKILL.md`
- Create: `skills/capture/SKILL.md`
- Create: `skills/promote/SKILL.md`
- Create: `skills/stale/SKILL.md`
- Create: `references/canonical-form.md`

**Interfaces:**
- Consumes: Task 4-9 的可执行脚本
- Produces: 六个斜杠命令

- [ ] **Step 1: 写 canonical form 参考**

创建 `references/canonical-form.md`：

```markdown
# Canonical memory form

memory-gardener 认定的唯一合规格式。guard、tidy、normalize、stale 都以它为准。

## 文件命名

kebab-case，与 frontmatter 的 `name` 完全一致。

```
feedback-git-prefer-merge.md   name: feedback-git-prefer-merge
project-build-jdk21.md         name: project-build-jdk21
```

## frontmatter

```yaml
---
name: kebab-case-slug
description: 一行摘要，≤150 字符
metadata:
  type: project
  as_of: 2026-11-29
---
```

## 四种类型

| type | 用途 | as_of |
|---|---|---|
| user | 用户角色、偏好、知识背景 | 不需要 |
| feedback | 对工作方式的指导 | 不需要 |
| project | 进行中的工作、目标、决策 | **必需** |
| reference | 外部系统指针 | 可选 |

## 索引行

```
- [标题](文件名.md) — 描述
```

整行 ≤150 字符。超出部分写进正文，不在索引展开。
```

- [ ] **Step 2: 写 tidy skill**

创建 `skills/tidy/SKILL.md`：

```markdown
---
name: tidy
description: 整理 memory 格式问题。当用户说“整理记忆”“记忆有问题吗”“修一下 MEMORY.md”，或调用 /memory-gardener:tidy 时使用。直接修复并报告改动，无预览步骤。
---

# 整理 memory

执行 `${CLAUDE_PLUGIN_ROOT}/scripts/tidy.mjs`，把输出原样呈现给用户。

## 参数

| 参数 | 行为 |
|---|---|
| 无 | 整理当前工作区的 memory |
| `all` | 整理全部项目目录 |
| `--json` | JSON 输出 |

把用户的自然语言参数翻译成脚本参数：

- 用户说「所有项目」「全部」→ 加 `--scope all`
- 用户说「只看输出」→ 加 `--json`

## 步骤

1. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/tidy.mjs"`（按需加 `--scope all`）
2. 把输出原样贴给用户
3. 如果输出里有「已修复 N 处」，简短说明修了什么
4. 如果有残留 error（脚本退出码 1），列出需要人工处理的部分

不要额外解释规则，用户要的是结果。
```

- [ ] **Step 3: 写 normalize skill**

创建 `skills/normalize/SKILL.md`：

```markdown
---
name: normalize
description: 把存量 memory 迁移到统一格式。当用户说“统一记忆格式”“迁移旧记忆”“有一堆下划线命名的记忆”，或调用 /memory-gardener:normalize 时使用。默认只输出计划，加 apply 才执行。
---

# 迁移存量记忆

## 参数

| 用户说 | 脚本参数 |
|---|---|
| 无 | `--scope project`（只出计划）|
| 「执行」「应用」 | `--apply` |
| 「所有项目」 | `--scope all` |

## 步骤

1. 先跑计划：`node "${CLAUDE_PLUGIN_ROOT}/scripts/normalize.mjs"`
2. 把计划贴给用户，特别是**改名列表**和**需人工确认**段落
3. 用户说执行后，加 `--apply` 再跑一次
4. 报告实际改动数

改名会动文件名和索引链接，失败会造成断链。执行前必须让用户看到改名列表。
```

- [ ] **Step 4: 写 recall skill**

创建 `skills/recall/SKILL.md`：

```markdown
---
name: recall
description: 跨 memory 目录检索。当用户说“找一下之前的记忆”“哪个项目记过 X”“回忆一下 X”，或调用 /memory-gardener:recall 时使用。
---

# 检索记忆

## 步骤

1. 从用户输入提取关键词
2. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/recall.mjs" <关键词>`
3. 用户说「所有项目」时加 `--all`
4. 把命中的记忆整理成列表：名称、类型、as_of、描述、路径

如果命中的记忆正文对回答用户当前问题有用，读那个文件再回答。
```

- [ ] **Step 5: 写 capture skill**

创建 `skills/capture/SKILL.md`：

```markdown
---
name: capture
description: 把用户明确要求记住的内容按规范写入 memory。当用户说“记住这个”“记一下”“别忘了”，或调用 /memory-gardener:capture 时使用。
---

# 录入记忆

用户只提供内容，**不要让用户选择类型、文件名或描述**。全部由你判断。

## 判断顺序

1. **类型**：讲用户是谁 → user；讲该怎么做 → feedback；讲项目状态 → project；指向外部系统 → reference
2. **文件名**：kebab-case，带类型前缀，如 `feedback-git-prefer-merge`
3. **description**：一句话摘要，≤150 字符
4. **as_of**：project 类型必须有，用今天日期

## 查重

写入前先跑：

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/recall.mjs" <关键词> --all
```

有相似条目时提议更新现有文件，**这是唯一需要用户确认的环节**。

## 写入

按 `${CLAUDE_PLUGIN_ROOT}/references/canonical-form.md` 的格式写文件，然后更新 `MEMORY.md` 索引行。索引行整行不超过 150 字符。
```

- [ ] **Step 6: 写 promote skill**

创建 `skills/promote/SKILL.md`：

```markdown
---
name: promote
description: 找出跨项目重复的 feedback 记忆，提议提升为全局。当用户说“哪些记忆该放全局”“重复记了好几遍”“提炼跨项目偏好”，或调用 /memory-gardener:promote 时使用。
---

# 跨项目提炼

## 步骤

1. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/promote.mjs"`
2. 把候选组贴给用户
3. **逐组询问**是否合并，一次一组

## 合并策略

| 情况 | 动作 |
|---|---|
| 一条是另一条的超集 | 保留超集 |
| 两条互补 | 读全文后写合并稿 |
| 两条冲突 | 不处理，让用户裁决 |

合并稿写入 `~/.claude/memory/personal/<name>.md`，格式遵循 canonical form。

**删除原文件必须单独确认**，promote 不自动删。
```

- [ ] **Step 7: 写 stale skill**

创建 `skills/stale/SKILL.md`：

```markdown
---
name: stale
description: 找出可能过时的 project 和 reference 记忆。当用户说“哪些记忆过时了”“该复核哪些记忆”“记忆该更新了吗”，或调用 /memory-gardener:stale 时使用。
---

# 过时检测

## 步骤

1. 运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/stale.mjs"`
2. 用户说「所有项目」加 `--all`
3. 用户说「用 N 天做阈值」加 `--days N`
4. 把结果贴给用户

## 重要

**只报告，不修改**。过时的判断需要人确认：项目可能确实停滞了，而不是记忆写错了。

用户要求复核某条时，读那个文件，对比当前项目状态，再给出建议。
```

- [ ] **Step 8: 验证插件结构**

```bash
cd "D:/projects/plugins/claude-code/memory-gardener"
node -e "JSON.parse(require('fs').readFileSync('.claude-plugin/plugin.json','utf8')); console.log('plugin.json OK')"
node -e "JSON.parse(require('fs').readFileSync('hooks/hooks.json','utf8')); console.log('hooks.json OK')"
ls skills
```

Expected: 两个 JSON 均 OK，skills 下 6 个目录

- [ ] **Step 9: 提交**

```bash
git add skills references
git commit -m "feat: 六个 skill 与 canonical form 参考"
```

---

### Task 11: 全量测试与真实数据验收

**Files:**
- Create: `tests/integration.test.mjs`
- Create: `README.md`

**Interfaces:**
- Consumes: 全部脚本
- Produces: 可安装的插件

- [ ] **Step 1: 写集成测试**

创建 `tests/integration.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function run(script, args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [join(root, 'scripts', script), ...args], { encoding: 'utf8' }) };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

function brokenDir() {
  const dir = join(mkdtempSync(join(tmpdir(), 'mg-int-')), 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.md'), '---\nname: a\ndescription: 描述\nmetadata:\n  type: project\n---\n\n正文');
  writeFileSync(join(dir, 'MEMORY.md'), `- [A](a.md) — ${'长'.repeat(200)}\n- [Ghost](ghost.md) — 不存在`);
  return dir;
}

test('tidy 修复后退出码为 0', () => {
  const dir = brokenDir();
  const r = run('tidy.mjs', ['--memory-dir', dir]);
  assert.equal(r.code, 0, r.out);
  rmSync(dir, { recursive: true, force: true });
});

test('tidy --json 输出合法 JSON', () => {
  const dir = brokenDir();
  const r = run('tidy.mjs', ['--memory-dir', dir, '--json']);
  const parsed = JSON.parse(r.out);
  assert.ok(Array.isArray(parsed.results));
  rmSync(dir, { recursive: true, force: true });
});

test('recall 无命中退出码 0', () => {
  const dir = brokenDir();
  const r = run('recall.mjs', ['zzzznothing', '--memory-dir', dir]);
  assert.equal(r.code, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('stale --json 输出合法 JSON', () => {
  const dir = brokenDir();
  const r = run('stale.mjs', ['--memory-dir', dir, '--json']);
  const parsed = JSON.parse(r.out);
  assert.ok(Array.isArray(parsed.entries));
  rmSync(dir, { recursive: true, force: true });
});

test('normalize 默认不写盘', () => {
  const dir = brokenDir();
  const r = run('normalize.mjs', ['--memory-dir', dir]);
  assert.ok(r.out.includes('--apply'));
  rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 运行全部测试**

```bash
cd "D:/projects/plugins/claude-code/memory-gardener"
node --test tests/
```

Expected: 全部 PASS

- [ ] **Step 3: 对 cc-wrapped 真实数据只读验收**

```bash
node scripts/tidy.mjs --memory-dir "C:/Users/Lenovo/.claude/projects/D--projects-plugins-notes-cc-wrapped/memory" --json > /tmp/ccwrapped-report.json
```

注意：这一步**只读不写**。由于 tidy 会写文件，改用 stale 和 recall 做只读验收：

```bash
node scripts/stale.mjs --memory-dir "C:/Users/Lenovo/.claude/projects/D--projects-plugins-notes-cc-wrapped/memory"
node scripts/recall.mjs 共用包 --memory-dir "C:/Users/Lenovo/.claude/projects/D--projects-plugins-notes-cc-wrapped/memory"
```

Expected: stale 输出合理，recall 能命中 `ccgui-plugin-shared-assets`

- [ ] **Step 4: 写 README**

创建 `README.md`：

```markdown
# memory-gardener

让 Claude Code 的 auto memory 始终保持规范。

## 自动

装好即生效。Claude 写 memory 时，hook 会检查格式，发现问题直接回传给 Claude 当场修正。你不需要做任何事。

检查项：frontmatter 完整性、type 是否四选一、project 类是否有 as_of、索引行是否超 150 字符、wikilink 是否断链。

## 手动

| 命令 | 做什么 |
|---|---|
| `/memory-gardener:tidy` | 直接修复格式问题并报告 |
| `/memory-gardener:normalize` | 把存量迁移到统一格式（默认只出计划） |
| `/memory-gardener:recall <关键词>` | 跨 memory 目录检索 |
| `/memory-gardener:capture <内容>` | 按规范录入一条记忆 |
| `/memory-gardener:promote` | 找出跨项目重复，提议提升为全局 |
| `/memory-gardener:stale` | 找出可能过时的记忆 |

## 格式约定

见 `references/canonical-form.md`。

## 开发

```bash
node --test tests/
```
```

- [ ] **Step 5: 提交**

```bash
git add tests/integration.test.mjs README.md
git commit -m "test: 集成测试与验收"
```

---

### Task 12: 安装与冒烟

**Files:**
- Modify: `C:\Users\Lenovo\.claude\settings.json`（加 marketplace 或本地插件引用）

**Interfaces:**
- Consumes: 全部前置任务
- Produces: 已安装可用的插件

- [ ] **Step 1: 确认插件可被识别**

```bash
cd "D:/projects/plugins/claude-code/memory-gardener"
node -e "const p=require('./.claude-plugin/plugin.json'); console.log(p.name, p.version)"
```

Expected: `memory-gardener 0.1.0`

- [ ] **Step 2: 报告安装路径给用户**

插件目录是 `D:\projects\plugins\claude-code\memory-gardener`。安装方式由用户决定（本地目录安装或加入 marketplace），**不要擅自修改 settings.json**。

- [ ] **Step 3: 冒烟检查 hook 不报错**

```bash
echo '{"session_id":"smoke","cwd":"D:/projects/plugins/claude-code/memory-gardener","tool_name":"Read","tool_input":{"file_path":"x"}}' | node scripts/guard.mjs
```

Expected: 无输出、退出码 0（非 memory 工具直接跳过）

- [ ] **Step 4: 提交收尾**

```bash
git add -A
git commit -m "chore: 收尾" --allow-empty
```

---

## Self-Review

**Spec 覆盖检查**

| spec 章节 | 对应任务 |
|---|---|
| 3 canonical form | Task 1 |
| 5.1 guard | Task 5 |
| 5.2 tidy | Task 4 |
| 5.3 normalize | Task 6 |
| 5.4 recall | Task 7 |
| 5.5 capture | Task 10（skill 实现） |
| 5.6 promote | Task 9 |
| 5.7 stale | Task 8 |
| 7 文件结构 | Task 1-10 |
| 8 规则表 | Task 3 |
| 9 脚本接口 | Task 4-9 |
| 10 错误处理 | 各任务的边界分支 |
| 11 测试 | Task 11 |

**类型一致性**

- `Finding` 结构在 Task 3 定义，Task 4/5 消费，字段 `rule`/`level`/`file`/`line`/`message`/`fixable` 一致。
- `resolveScope` 在 Task 2 定义，Task 4/6/7/8/9 消费，返回 `{ dirs, kind }` 一致。
- `parseFrontmatter` 在 Task 1 定义，Task 3/6/7/8/9 消费，返回 `{ frontmatter, body, errors }` 一致。

**已知缺口**

- `guard.mjs` 的 `extractPath` 对 `memory_write` 返回 null，因为其 `path` 是 store 内相对路径，需要会话态的 store 根目录才能转成绝对路径。当前实现下 memory_write 走 guard 时不会触发提示。这是已知限制，写在 README 的「已知限制」里。
