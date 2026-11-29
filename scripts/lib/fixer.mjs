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
  parseIndexLine,
  formatIndexLine,
  charLength,
  INDEX_LINE_MAX,
  detectEol,
} from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';
const BOM = '﻿';

// 把索引行压到 150 码点以内：保留 `- [标题](文件) — ` 结构，只截描述。
// 标题长到前缀本身超限时退化为截标题，仍不切断代理对。
export function truncateIndexLine(line) {
  const trimmed = line.trim();
  if (charLength(trimmed) <= INDEX_LINE_MAX) return trimmed;
  const parsed = parseIndexLine(trimmed);
  if (!parsed) return trimmed;

  const prefix = `- [${parsed.title}](${parsed.file}) — `;
  if (charLength(prefix) <= INDEX_LINE_MAX) {
    const room = INDEX_LINE_MAX - charLength(prefix);
    return prefix + [...parsed.description].slice(0, room).join('');
  }

  const lead = '- [';
  const tail = `](${parsed.file}) — `;
  const room = INDEX_LINE_MAX - charLength(lead) - charLength(tail);
  if (room > 0) {
    return lead + [...parsed.title].slice(0, room).join('') + tail;
  }
  return [...prefix].slice(0, INDEX_LINE_MAX).join('');
}

// frontmatter 值可能带引号；索引标题/描述里保留引号会与 canonical form 不符。
function unquote(value) {
  const m = /^(["'])(.*)\1$/.exec(value);
  return m ? m[2] : value;
}

// 读失败（EACCES、目标是目录、竞态删除等）时返回 null，由调用方跳过。
// 孤儿文件不可读时 rules 仍会产出可修的 index-orphan，这里必须吞掉异常，否则 tidy 崩在写盘前。
function readFileDescription(memoryDir, file) {
  try {
    const path = join(memoryDir, file);
    if (!statSync(path).isFile()) return null;
    const text = readFileSync(path, 'utf8');
    const { frontmatter } = parseFrontmatter(text);
    const rawDescription =
      typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
    return {
      description: rawDescription ? unquote(rawDescription) : '（待补充描述）',
      // 标题固定用文件名：同轮还会把 frontmatter 的 name 改成文件名，
      // 若这里用旧 name，索引会写下一个永久解析不到正确名字的标题（I-1）。
      title: file.replace(/\.md$/, ''),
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
  // design.md 第 10 节：MEMORY.md 缺失时 tidy 负责创建，即使目录里还没有可收录的文件。
  const createMemoryMd =
    !existsSync(join(memoryDir, MEMORY_MD)) &&
    all.some((f) => f.rule === 'memory-md-missing');
  if (fixes.length === 0 && !createMemoryMd) return { changes: [] };
  if (!existsSync(memoryDir)) return { changes: [] };

  // 在 try 外声明：中途失败时把已落盘的改动挂到异常上，由 tidy 报告（I-3）。
  const changes = [];

  try {
    const lineFixes = fixes.filter(
      (f) => f.file === MEMORY_MD && typeof f.line === 'number',
    );
    const orphans = fixes.filter((f) => f.rule === 'index-orphan');
    const memory = planMemoryWrite(memoryDir, { createMemoryMd, lineFixes, orphans });

    // 先改所有 .md 文件；任何一步写失败都会在 MEMORY.md 之前中止。
    for (const f of fixes.filter((x) => x.rule === 'name-mismatch')) {
      const path = join(memoryDir, f.file);
      let original;
      try {
        if (!statSync(path).isFile()) continue;
        original = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      const correct = f.file.replace(/\.md$/, '');
      const fixed = replaceFrontmatterName(original, correct);
      if (fixed !== null && fixed !== original) {
        writeFileSync(path, fixed, 'utf8');
        changes.push({
          rule: 'name-mismatch',
          file: f.file,
          before: f.message,
          after: `name: ${correct}`,
        });
      }
    }

    // 全部 .md 成功后才写 MEMORY.md；备份失败同样中止且不上报其改动。
    if (memory.willWrite) {
      if (memory.hasMem) backup(memoryDir);
      writeFileSync(memory.memPath, memory.bom + memory.next, 'utf8');
      changes.push(...memory.changes);
    }
  } catch (err) {
    err.changes = changes;
    throw err;
  }

  return { changes };
}
