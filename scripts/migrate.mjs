#!/usr/bin/env node
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter, KEBAB_RE } from './lib/canonical.mjs';
import { personalMemoryDir, userRulesDir } from './lib/store.mjs';

const USAGE = '用法：migrate [--apply] [--json] [--from <目录>] [--to <目录>]';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);

// 与其它命令一致：需要值的选项缺值或误吞下一个选项时报错退出。
function readValue(name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    process.stderr.write(`migrate: ${name} 需要一个目录参数\n${USAGE}\n`);
    process.exit(2);
  }
  return value;
}

const apply = flag('--apply');
const asJson = flag('--json');
const from = readValue('--from') ?? personalMemoryDir();
const to = readValue('--to') ?? userRulesDir();

const MEMORY_MD = 'MEMORY.md';
// 只有「对工作方式的指导」和「用户画像」在所有项目都成立。
// project 的时效性跟着某个仓库走，reference 多半指向某个项目的外部系统，
// 搬成全局规则会把项目私有信息灌进每个会话。
const GLOBAL_TYPES = new Set(['user', 'feedback']);

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function normalize(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').trim();
}

// 目标文件名来自 frontmatter.name；不合规时退化为小写连字符，仍为空则用源文件名。
// 规则目录没有命名规范要求，但统一 kebab 便于以后查找和去重。
function ruleFileName(name, sourceFile) {
  if (typeof name === 'string' && KEBAB_RE.test(name)) return `${name}.md`;
  const base = sourceFile.replace(/\.md$/i, '');
  const candidate = String(name || base)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${candidate || base}.md`;
}

// 规则文件在加载时 frontmatter 会被剥掉，memory 的字段写进去也没人读，
// 所以内容只取正文；正文为空时退回 description，至少不丢信息。
function ruleContent(body, description) {
  return normalize(body) || normalize(description);
}

function planItem(file) {
  const sourcePath = join(from, file);
  const text = readText(sourcePath);
  if (text === null) {
    return { file, status: 'skip', reason: '文件读取失败' };
  }

  const { frontmatter, body } = parseFrontmatter(text);
  const meta =
    frontmatter.metadata && typeof frontmatter.metadata === 'object' && !Array.isArray(frontmatter.metadata)
      ? frontmatter.metadata
      : {};
  const type = typeof meta.type === 'string' ? meta.type.trim() : '';
  const name = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
  const description =
    typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';

  if (!GLOBAL_TYPES.has(type)) {
    return {
      file,
      type: type || null,
      status: 'skip',
      reason: type ? `type 是 ${type}，不适合全局规则` : '缺少 metadata.type，无法判断是否该全局化',
    };
  }

  const content = ruleContent(body, description);
  if (!content) {
    return { file, type, status: 'skip', reason: '正文和描述都为空' };
  }

  const target = join(to, ruleFileName(name, file));
  if (existsSync(target)) {
    const existing = readText(target);
    if (existing !== null && normalize(existing) === content) {
      return { file, type, target, content, status: 'migrate', reason: '目标已有相同内容，仅移除源文件' };
    }
    return {
      file,
      type,
      target,
      status: 'skip',
      reason: '目标位置已存在不同内容的规则，需人工合并',
    };
  }

  return { file, type, target, content, status: 'migrate', reason: '迁移为全局规则' };
}

function listSourceFiles() {
  try {
    if (!statSync(from).isDirectory()) return [];
    return readdirSync(from)
      .filter((f) => f.toLowerCase().endsWith('.md') && f.toLowerCase() !== MEMORY_MD.toLowerCase())
      .filter((f) => isFile(join(from, f)))
      .sort();
  } catch {
    return [];
  }
}

if (!existsSync(from)) {
  console.log(
    asJson ? JSON.stringify({ ok: true, from, to, items: [] }, null, 2) : `${from} 不存在，无需迁移`,
  );
  process.exit(0);
}

const items = listSourceFiles().map(planItem);
const migratable = items.filter((it) => it.status === 'migrate');

if (apply && migratable.length > 0) {
  // 每轮统一时间戳，便于整体回滚。
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  mkdirSync(to, { recursive: true });

  for (const it of migratable) {
    const sourcePath = join(from, it.file);
    try {
      // 目标已存在相同内容时不再覆盖，避免改动可能被用户手改过的规则文件。
      if (!existsSync(it.target)) {
        writeFileSync(it.target, `${it.content}\n`, 'utf8');
      }
      // 先备份再删源：迁移是写新位置 + 去旧位置，源文件仍有一份 .bak 可回退。
      copyFileSync(sourcePath, join(from, `${it.file}.bak-${stamp}`));
      unlinkSync(sourcePath);
      it.applied = true;
    } catch (err) {
      it.status = 'failed';
      it.reason = err?.message ?? String(err);
    }
  }

  // 源目录里已经没有可迁移的记忆时，MEMORY.md 只是指向空目录的索引，
  // 留着会让 tidy --scope user 一直报断链。仍有跳过的文件时保留索引。
  const remaining = listSourceFiles();
  if (remaining.length === 0 && existsSync(join(from, MEMORY_MD))) {
    const memPath = join(from, MEMORY_MD);
    copyFileSync(memPath, `${memPath}.bak-${stamp}`);
    unlinkSync(memPath);
  }
}

const payload = {
  ok: true,
  applied: Boolean(apply && migratable.length > 0),
  from,
  to,
  items: items.map(({ content, ...rest }) => rest),
};

if (asJson) {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

if (items.length === 0) {
  console.log(`${from} 里没有可迁移的记忆文件`);
  process.exit(0);
}

console.log(`${from}\n  → ${to}\n`);
for (const it of items) {
  const mark = it.status === 'migrate' ? (apply ? '已迁移' : '待迁移') : '跳过';
  console.log(`  [${mark}] ${it.file}`);
  console.log(`           ${it.reason}`);
  if (it.target && it.status === 'migrate') console.log(`           → ${it.target}`);
}
console.log('');

if (!apply) {
  if (migratable.length === 0) {
    console.log('没有可以自动迁移的文件。');
  } else {
    console.log('以上是预览。确认后加 --apply 执行迁移；源文件会先备份为 .bak-<时间戳>。');
  }
} else if (migratable.length === 0) {
  console.log('没有可以自动迁移的文件。');
} else {
  console.log(`已迁移 ${migratable.filter((it) => it.applied).length} 个文件。`);
  console.log('\n提示：规则文件会在每次会话自动加载；确认无误后可自行删除 .bak 备份。');
}
