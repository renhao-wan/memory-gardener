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
    const rawName = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
    return {
      description: rawDescription ? unquote(rawDescription) : '（待补充描述）',
      title: rawName ? unquote(rawName) : file.replace(/\.md$/, ''),
    };
  } catch {
    return null;
  }
}

function splitLines(text) {
  // 末尾换行会产生一个空元素，追加孤儿行时能据此恢复原结尾。
  return text.split(/\r?\n/);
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

export function applyFixes(memoryDir, findings) {
  const all = findings ?? [];
  const fixes = all.filter((f) => f.fixable);
  // design.md 第 10 节：MEMORY.md 缺失时 tidy 负责创建，即使目录里还没有可收录的文件。
  const createMemoryMd =
    !existsSync(join(memoryDir, MEMORY_MD)) &&
    all.some((f) => f.rule === 'memory-md-missing');
  if (fixes.length === 0 && !createMemoryMd) return { changes: [] };
  if (!existsSync(memoryDir)) return { changes: [] };

  const changes = [];
  const memPath = join(memoryDir, MEMORY_MD);
  const hasMem = existsSync(memPath);

  const lineFixes = fixes.filter(
    (f) => f.file === MEMORY_MD && typeof f.line === 'number',
  );
  const orphans = fixes.filter((f) => f.rule === 'index-orphan');
  const needsMemoryWrite =
    createMemoryMd || orphans.length > 0 || (hasMem && lineFixes.length > 0);

  if (needsMemoryWrite) {
    const original = hasMem ? readFileSync(memPath, 'utf8') : '';
    const eol = hasMem ? detectEol(original) : '\n';
    const lines = hasMem ? splitLines(original) : [];

    // 去掉尾部空元素，追加孤儿行后再原样补回，避免多出空行或丢掉末尾换行。
    const trailingBlanks = [];
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
      trailingBlanks.push(lines.pop());
    }

    const out = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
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
        out.push(fixed);
        continue;
      }
      out.push(line);
    }

    for (const f of orphans) {
      const info = readFileDescription(memoryDir, f.file);
      if (!info) continue;
      const line = truncateIndexLine(
        formatIndexLine(info.title, f.file, info.description),
      );
      out.push(line);
      changes.push({
        rule: 'index-orphan',
        file: MEMORY_MD,
        before: null,
        after: line,
      });
    }

    out.push(...trailingBlanks);
    const next = out.join(eol);
    if (!hasMem || next !== original) {
      // design.md 第 10 节：备份失败则中止，不写主文件 —— copyFileSync 抛错向上传播。
      if (hasMem) backup(memoryDir);
      writeFileSync(memPath, next, 'utf8');
    }
  }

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

  return { changes };
}
