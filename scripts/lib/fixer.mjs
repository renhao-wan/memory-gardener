import {
  copyFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  parseFrontmatter,
  formatIndexLine,
  truncateIndexLine,
  truncateDescription,
  detectEol,
  PLACEHOLDER_DESCRIPTION,
} from './canonical.mjs';

// 仍从 fixer 导出：既有测试与外部调用按这个入口取。
export { truncateIndexLine };

const MEMORY_MD = 'MEMORY.md';
const BOM = '﻿';

// 读失败（EACCES、目标是目录、竞态删除等）时返回 null，由调用方跳过。
// 孤儿文件不可读时 rules 仍会产出可修的 index-orphan，这里必须吞掉异常，否则 tidy 崩在写盘前。
function readFileDescription(memoryDir, file) {
  try {
    const path = join(memoryDir, file);
    if (!statSync(path).isFile()) return null;
    const text = readFileSync(path, 'utf8');
    const { frontmatter } = parseFrontmatter(text);
    // parseFrontmatter 已剥过一次引号，不能再剥，否则 `'"x"'` 会丢内层引号。
    const rawDescription =
      typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
    return {
      description: rawDescription || PLACEHOLDER_DESCRIPTION,
      // 标题固定用文件名：同轮还会把 frontmatter 的 name 改成文件名，
      // 若这里用旧 name，索引会写下一个永久解析不到正确名字的标题（I-1）。
      title: file.replace(/\.md$/i, ''),
    };
  } catch {
    return null;
  }
}

// 逐行保留原始换行符：split(/(\r?\n)/) 的捕获组让每行记住自己的 EOL（I-2）。
// 最后一个元素可能是空串（无结尾换行）。
function splitLines(text) {
  const parts = text.split(/(\r?\n)/);
  const entries = [];
  for (let i = 0; i < parts.length; i += 2) {
    entries.push({ line: parts[i], eol: parts[i + 1] ?? '' });
  }
  return entries;
}

function joinLines(entries) {
  return entries.map((e) => e.line + e.eol).join('');
}

// 给 entries 追加一行：新增行统一用主 EOL。若原文件最后一行没有换行符，
// 先给它补上（与本行之间必须有分隔），本行则保持「无结尾换行」以对齐原文件形态。
function pushAppended(entries, text, mainEol, hadTrailingNewline) {
  if (entries.length > 0 && entries[entries.length - 1].eol === '') {
    entries[entries.length - 1].eol = mainEol;
  }
  entries.push({ line: text, eol: hadTrailingNewline ? mainEol : '' });
}

function backup(memoryDir) {
  const src = join(memoryDir, MEMORY_MD);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  copyFileSync(src, join(memoryDir, `${MEMORY_MD}.bak-${stamp}`));
}

// 记忆文件同样要备份：tidy 会改写它们的 frontmatter（name），这是用户数据，
// 与 MEMORY.md 一样必须有回退路径。同一轮用同一个时间戳，便于整体回滚。
function backupFile(memoryDir, file, stamp) {
  const src = join(memoryDir, file);
  copyFileSync(src, join(memoryDir, `${file}.bak-${stamp}`));
}

// 只替换围栏内顶层的 name 行，正文里的 `name:` 与嵌套键不动；引号键与 BOM 一并兼容。
function replaceFrontmatterName(text, correct) {
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = bom ? text.slice(BOM.length) : text;
  const open = /^---[ \t]*\r?\n/.exec(body);
  if (!open) return null;
  const rest = body.slice(open[0].length);
  const close = /^---[ \t]*\r?$/m.exec(rest);
  if (!close) return null;

  const rawFm = rest.slice(0, close.index);
  // 顶层键不缩进；带 `^[ \t]*` 会误改 metadata 下的嵌套 name。
  const nextFm = rawFm.replace(
    /^(?:"name"|'name'|name)[ \t]*:[^\r\n]*/m,
    `name: ${correct}`,
  );
  if (nextFm === rawFm) return null;
  return (
    bom +
    body.slice(0, open[0].length) +
    nextFm +
    rest.slice(close.index)
  );
}

// 只替换围栏内顶层的 description 行，正文里的 `description:` 不动；引号键与 BOM 一并兼容。
// 用于把超长描述截到规范上限，避免「索引短、frontmatter 长」的语义分裂。
function replaceFrontmatterDescription(text, correct) {
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = bom ? text.slice(BOM.length) : text;
  const open = /^---[ \t]*\r?\n/.exec(body);
  if (!open) return null;
  const rest = body.slice(open[0].length);
  const close = /^---[ \t]*\r?$/m.exec(rest);
  if (!close) return null;

  const rawFm = rest.slice(0, close.index);
  const nextFm = rawFm.replace(
    /^(?:"description"|'description'|description)[ \t]*:[^\r\n]*/m,
    `description: ${correct}`,
  );
  if (nextFm === rawFm) return null;
  return bom + body.slice(0, open[0].length) + nextFm + rest.slice(close.index);
}

// 计算 MEMORY.md 的目标内容，不写盘。返回需要上报的 changes 与是否真的要写。
// 写盘放在 .md 修复全部成功之后（I-3），失败时用户看到的 changes 一定是已落盘的。
function planMemoryWrite(memoryDir, { createMemoryMd, lineFixes, orphans }) {
  const memPath = join(memoryDir, MEMORY_MD);
  const hasMem = existsSync(memPath);
  if (!createMemoryMd && !hasMem && orphans.length === 0) return { willWrite: false };

  const raw = hasMem ? readFileSync(memPath, 'utf8') : '';
  // M-3：BOM 单独保管，split/join 不会碰到它。
  const bom = raw.startsWith(BOM) ? BOM : '';
  const original = bom ? raw.slice(BOM.length) : raw;
  const mainEol = hasMem ? detectEol(original) : '\n';
  const entries = hasMem ? splitLines(original) : [];
  const changes = [];

  // 去掉尾部空行元素，追加孤儿行后再原样补回。
  const trailing = [];
  while (entries.length > 0 && entries[entries.length - 1].line.trim() === '') {
    trailing.unshift(entries.pop());
  }

  const out = [];
  for (let i = 0; i < entries.length; i += 1) {
    const { line, eol } = entries[i];
    const lineNo = i + 1;
    const here = lineFixes.filter((f) => f.line === lineNo);

    // 重复索引行整行删除：保留第一次出现的那行，后续的都去掉。
    if (here.some((f) => f.rule === 'index-duplicate')) {
      changes.push({
        rule: 'index-duplicate',
        file: MEMORY_MD,
        line: lineNo,
        before: line,
        after: null,
      });
      continue;
    }
    if (here.some((f) => f.rule === 'index-target-missing')) {
      changes.push({
        rule: 'index-target-missing',
        file: MEMORY_MD,
        line: lineNo,
        before: line,
        after: null,
      });
      continue;
    }
    if (here.some((f) => f.rule === 'index-line-too-long')) {
      const fixed = truncateIndexLine(line);
      if (fixed !== line) {
        changes.push({
          rule: 'index-line-too-long',
          file: MEMORY_MD,
          line: lineNo,
          before: line,
          after: fixed,
        });
      }
      out.push({ line: fixed, eol });
      continue;
    }
    out.push({ line, eol });
  }

  const endsWithNewline = hasMem ? /\r?\n$/.test(original) : true;
  for (const f of orphans) {
    const info = readFileDescription(memoryDir, f.file);
    if (!info) continue;
    const line = truncateIndexLine(formatIndexLine(info.title, f.file, info.description));
    pushAppended(out, line, mainEol, endsWithNewline);
    changes.push({ rule: 'index-orphan', file: MEMORY_MD, before: null, after: line });
  }

  // 尾部空行原样接回，不论是否追加了孤儿行。
  out.push(...trailing);

  const next = joinLines(out);
  const willWrite = !hasMem || next !== original;
  return { willWrite, bom, next, hasMem, changes, memPath };
}

export function applyFixes(memoryDir, findings) {
  const all = findings ?? [];
  const fixes = all.filter((f) => f.fixable);
  // MEMORY.md 缺失时 tidy 负责创建，即使目录里还没有可收录的文件。
  const createMemoryMd =
    !existsSync(join(memoryDir, MEMORY_MD)) &&
    all.some((f) => f.rule === 'memory-md-missing');
  if (fixes.length === 0 && !createMemoryMd) return { changes: [] };
  if (!existsSync(memoryDir)) return { changes: [] };

  // 在 try 外声明：中途失败时把已落盘的改动挂到异常上，由 tidy 报告（I-3）。
  const changes = [];
  // 与 MEMORY.md 同一时间戳，回退时一批文件对得上。
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  try {
    const lineFixes = fixes.filter(
      (f) => f.file === MEMORY_MD && typeof f.line === 'number',
    );
    const orphans = fixes.filter((f) => f.rule === 'index-orphan');
    const memory = planMemoryWrite(memoryDir, { createMemoryMd, lineFixes, orphans });

    // 先改所有 .md 文件；任何一步写失败都会在 MEMORY.md 之前中止。
    // 同一文件可能同时命中 name-mismatch 与 description-too-long，按文件分组一次写完，
    // 避免两次备份、两次写盘后前一次的改动被覆盖。
    const byFile = new Map();
    for (const f of fixes) {
      if (f.rule !== 'name-mismatch' && f.rule !== 'description-too-long') continue;
      if (!byFile.has(f.file)) byFile.set(f.file, []);
      byFile.get(f.file).push(f);
    }

    for (const [file, fileFixes] of byFile) {
      const path = join(memoryDir, file);
      let original;
      try {
        if (!statSync(path).isFile()) continue;
        original = readFileSync(path, 'utf8');
      } catch {
        continue;
      }

      let next = original;
      const applied = [];
      // 先把 name 改好，再在结果上截 description——两者改的是不同行，顺序无关，
      // 但统一在同一个字符串上叠加，最后只写一次盘。
      if (fileFixes.some((f) => f.rule === 'name-mismatch')) {
        const correct = file.replace(/\.md$/i, '');
        const fixed = replaceFrontmatterName(next, correct);
        if (fixed !== null && fixed !== next) {
          next = fixed;
          applied.push({ rule: 'name-mismatch', file, before: null, after: `name: ${correct}` });
        }
      }
      if (fileFixes.some((f) => f.rule === 'description-too-long')) {
        const { frontmatter } = parseFrontmatter(next);
        const rawDesc = typeof frontmatter.description === 'string' ? frontmatter.description : '';
        const shortened = truncateDescription(rawDesc.trim());
        if (shortened && shortened !== rawDesc.trim()) {
          const fixed = replaceFrontmatterDescription(next, shortened);
          if (fixed !== null && fixed !== next) {
            next = fixed;
            applied.push({ rule: 'description-too-long', file, before: null, after: `description: ${shortened}` });
          }
        }
      }

      if (next !== original) {
        // 先备份再写：这一步改的是用户数据文件，不是索引。
        backupFile(memoryDir, file, stamp);
        writeFileSync(path, next, 'utf8');
        changes.push(...applied);
      }
    }

    // 全部 .md 成功后才写 MEMORY.md；备份失败同样中止且不上报其改动。
    if (memory.willWrite) {
      if (memory.hasMem) backup(memoryDir);
      writeFileSync(memory.memPath, memory.bom + memory.next, 'utf8');
      // 新建空索引时 memory.changes 里没有任何条目（没有行修复、没有孤儿），
      // 但确实写了盘，必须如实报告，否则用户以为 tidy 什么都没做。
      if (!memory.hasMem && memory.changes.length === 0) {
        changes.push({ rule: 'memory-md-created', file: MEMORY_MD, before: null, after: null });
      }
      changes.push(...memory.changes);
    }
  } catch (err) {
    err.changes = changes;
    throw err;
  }

  return { changes };
}
