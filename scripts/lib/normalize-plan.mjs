import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  parseFrontmatter,
  unquoteValue,
  detectEol,
  isValidDate,
  TYPES,
  PLACEHOLDER_DESCRIPTION,
} from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';
const BOM = '﻿';
const FM_OPEN_RE = /^---[ \t]*\r?\n/;
const FM_CLOSE_RE = /^---[ \t]*\r?$/m;
const TOP_NAME_RE = /^(?:"name"|'name'|name)[ \t]*:/;
const TOP_DESC_RE = /^(?:"description"|'description'|description)[ \t]*:/;
const TOP_META_RE = /^(?:"metadata"|'metadata'|metadata)[ \t]*:/;
const TYPE_PREFIXES = ['feedback', 'project', 'reference', 'user'];

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// type 推断顺序：frontmatter 的 type → node_type → 文件名前缀。推断不出返回 null，不猜。
function inferType(base, meta) {
  if (meta && typeof meta === 'object') {
    if (TYPES.includes(meta.type)) return meta.type;
    if (TYPES.includes(meta.node_type)) return meta.node_type;
  }
  for (const prefix of TYPE_PREFIXES) {
    if (base === prefix || base.startsWith(`${prefix}-`) || base.startsWith(`${prefix}_`)) {
      return prefix;
    }
  }
  return null;
}

// as_of 推断顺序：正文日期 → frontmatter 的 modified → null。只接受合法日期。
function inferAsOf(body, meta) {
  const re = /\b(20\d{2}-\d{2}-\d{2})\b/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    if (isValidDate(m[1])) return m[1];
  }
  if (meta && typeof meta === 'object' && typeof meta.modified === 'string') {
    const d = meta.modified.slice(0, 10);
    if (isValidDate(d)) return d;
  }
  return null;
}

// ---- frontmatter 外科手术式改写：只动 name/description/metadata.type/as_of，
// ---- 其余字段（originSessionId、modified、node_type 等）原样保留，避免丢数据。

function splitKeepEol(text) {
  const parts = text.split(/(\r?\n)/);
  const entries = [];
  for (let i = 0; i < parts.length; i += 2) {
    entries.push({ line: parts[i], eol: parts[i + 1] ?? '' });
  }
  return entries;
}

function joinKeepEol(entries) {
  return entries.map((e) => e.line + e.eol).join('');
}

function lineValue(line) {
  const i = line.indexOf(':');
  if (i === -1) return '';
  return unquoteValue(line.slice(i + 1).trim());
}

function childKeyRe(key) {
  return new RegExp(`^[ \\t]+(?:"${key}"|'${key}'|${key})[ \\t]*:`);
}

const TYPE_CHILD_RE = childKeyRe('type');
const AS_OF_CHILD_RE = childKeyRe('as_of');

function lastRealIndex(entries) {
  let i = entries.length - 1;
  while (i >= 0 && entries[i].line === '' && entries[i].eol === '') i -= 1;
  return i;
}

function insertAfter(entries, idx, line, fallbackEol) {
  const eol = entries[idx]?.eol || fallbackEol;
  entries.splice(idx + 1, 0, { line, eol });
  return idx + 1;
}

function appendLine(entries, line, fallbackEol) {
  const last = lastRealIndex(entries);
  if (last < 0) {
    entries.splice(0, 0, { line, eol: fallbackEol });
    return 0;
  }
  if (entries[last].eol === '') entries[last] = { ...entries[last], eol: fallbackEol };
  entries.splice(last + 1, 0, { line, eol: entries[last].eol || fallbackEol });
  return last + 1;
}

// metadata 块的结束位置（exclusive）：连续的缩进行与空行都算块内。
function blockEnd(entries, metaIdx) {
  let i = metaIdx + 1;
  while (i < entries.length) {
    const line = entries[i].line;
    if (line === '' || /^[ \t]/.test(line)) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

export function computeFrontmatterRewrite(text, fix) {
  const bom = text.startsWith(BOM) ? BOM : '';
  const source = bom ? text.slice(BOM.length) : text;
  const eol = detectEol(text);
  const open = FM_OPEN_RE.exec(source);

  if (!open) {
    const lines = [
      '---',
      `name: ${fix.name}`,
      `description: ${fix.description}`,
      'metadata:',
      `  type: ${fix.type}`,
    ];
    if (fix.as_of) lines.push(`  as_of: ${fix.as_of}`);
    lines.push('---', '');
    return bom + lines.join(eol) + eol + source;
  }

  const rest = source.slice(open[0].length);
  const close = FM_CLOSE_RE.exec(rest);
  if (!close) return text; // 未闭合不猜，保持原样

  const rawFm = rest.slice(0, close.index);
  const entries = splitKeepEol(rawFm);
  let changed = false;

  // name
  let nameIdx = entries.findIndex((e) => TOP_NAME_RE.test(e.line));
  if (nameIdx === -1) {
    entries.unshift({ line: `name: ${fix.name}`, eol });
    nameIdx = 0;
    changed = true;
  } else if (lineValue(entries[nameIdx].line) !== fix.name) {
    entries[nameIdx] = { ...entries[nameIdx], line: `name: ${fix.name}` };
    changed = true;
  }

  // description
  const descIdx = entries.findIndex((e) => TOP_DESC_RE.test(e.line));
  if (descIdx === -1) {
    insertAfter(entries, nameIdx, `description: ${fix.description}`, eol);
    changed = true;
  } else if (lineValue(entries[descIdx].line) !== fix.description) {
    entries[descIdx] = { ...entries[descIdx], line: `description: ${fix.description}` };
    changed = true;
  }

  // metadata
  const metaIdx = entries.findIndex((e) => TOP_META_RE.test(e.line));
  if (metaIdx === -1) {
    insertAfter(entries, appendLine(entries, 'metadata:', eol), `  type: ${fix.type}`, eol);
    if (fix.as_of) appendLine(entries, `  as_of: ${fix.as_of}`, eol);
    changed = true;
  } else {
    // `metadata: {}` 之类空内联值规范化为块。
    if (lineValue(entries[metaIdx].line) === '{}') {
      entries[metaIdx] = { ...entries[metaIdx], line: 'metadata:' };
      changed = true;
    }

    let typeIdx = -1;
    for (let i = metaIdx + 1; i < blockEnd(entries, metaIdx); i += 1) {
      if (TYPE_CHILD_RE.test(entries[i].line)) typeIdx = i;
    }
    if (typeIdx === -1) {
      insertAfter(entries, metaIdx, `  type: ${fix.type}`, eol);
      changed = true;
    } else if (lineValue(entries[typeIdx].line) !== fix.type) {
      const indent = (/^[ \t]+/.exec(entries[typeIdx].line) ?? ['  '])[0];
      entries[typeIdx] = { ...entries[typeIdx], line: `${indent}type: ${fix.type}` };
      changed = true;
    }

    if (fix.as_of) {
      // type 处理可能插入过行，重新定位 as_of。
      let asOfIdx = -1;
      for (let i = metaIdx + 1; i < blockEnd(entries, metaIdx); i += 1) {
        if (AS_OF_CHILD_RE.test(entries[i].line)) asOfIdx = i;
      }
      if (asOfIdx === -1) {
        let typePos = -1;
        for (let i = metaIdx + 1; i < blockEnd(entries, metaIdx); i += 1) {
          if (TYPE_CHILD_RE.test(entries[i].line)) typePos = i;
        }
        insertAfter(entries, typePos === -1 ? metaIdx : typePos, `  as_of: ${fix.as_of}`, eol);
        changed = true;
      } else if (lineValue(entries[asOfIdx].line) !== fix.as_of) {
        const indent = (/^[ \t]+/.exec(entries[asOfIdx].line) ?? ['  '])[0];
        entries[asOfIdx] = { ...entries[asOfIdx], line: `${indent}as_of: ${fix.as_of}` };
        changed = true;
      }
    }
  }

  if (!changed) return text;
  return bom + source.slice(0, open[0].length) + joinKeepEol(entries) + rest.slice(close.index);
}

// 改名后同步索引链接与 [[wikilink]]。单遍扫描，避免 a→b、c→a 这类链式替换互相级联。
export function rewriteLinks(text, renameMap) {
  if (!renameMap || renameMap.size === 0) return text;
  const indexed = text.replace(/\]\(([^)\r\n]+\.md)\)/g, (whole, file) => {
    const to = renameMap.get(file);
    return to ? `](${to})` : whole;
  });
  return indexed.replace(/\[\[([^\]\r\n]+)\]\]/g, (whole, target) => {
    const trimmed = target.trim();
    const bare = trimmed.replace(/\.md$/, '');
    const to = renameMap.get(`${bare}.md`);
    if (!to) return whole;
    return `[[${trimmed.endsWith('.md') ? to : to.replace(/\.md$/, '')}]]`;
  });
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

export function planNormalize(memoryDir) {
  const renames = [];
  const frontmatterFixes = [];
  const unresolved = [];
  if (!isDirectory(memoryDir)) return { renames, frontmatterFixes, unresolved };

  let files = [];
  try {
    files = readdirSync(memoryDir)
      .filter((f) => f.endsWith('.md') && f !== MEMORY_MD)
      .filter((f) => isFile(join(memoryDir, f)));
  } catch {
    return { renames, frontmatterFixes, unresolved };
  }
  const nameSet = new Set(files);

  for (const file of files) {
    const text = readText(join(memoryDir, file));
    if (text === null) {
      unresolved.push({ file, reason: '文件读取失败' });
      continue;
    }

    const { frontmatter, body, errors } = parseFrontmatter(text);
    if (errors.length > 0) {
      unresolved.push({ file, reason: `frontmatter 解析失败：${errors.join('；')}` });
      continue;
    }
    const bomStripped = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    if (Object.keys(frontmatter).length === 0 && FM_OPEN_RE.test(bomStripped)) {
      unresolved.push({ file, reason: 'frontmatter 无法解析，需人工确认' });
      continue;
    }

    const base = file.replace(/\.md$/, '');
    const kebabBase = base.replace(/_/g, '-');
    const meta =
      frontmatter.metadata && typeof frontmatter.metadata === 'object'
        ? frontmatter.metadata
        : {};

    // type 推断不出就不改名、不写 frontmatter，只报告。
    const type = inferType(kebabBase, meta);
    if (!type) {
      unresolved.push({ file, reason: '无法推断 type' });
      continue;
    }

    const targetFile = `${kebabBase}.md`;
    if (targetFile !== file) {
      if (nameSet.has(targetFile)) {
        unresolved.push({ file, reason: `目标文件名已存在：${targetFile}` });
        continue;
      }
      renames.push({ from: file, to: targetFile });
    }

    // as_of 只对 project/reference 有意义（design 第 3 节：user/feedback 不需要）。
    // 已有合法 as_of 优先保留，其次正文日期，再次 modified。
    const rawAsOf = typeof meta.as_of === 'string' ? unquoteValue(meta.as_of.trim()) : '';
    const usesAsOf = type === 'project' || type === 'reference';
    const hasValidAsOf = rawAsOf !== '' && isValidDate(rawAsOf);
    const asOf = usesAsOf ? (hasValidAsOf ? rawAsOf : inferAsOf(body, meta)) : rawAsOf || null;
    if (type === 'project' && !asOf) {
      unresolved.push({ file, reason: 'project 类型无法推断 as_of' });
    }

    const rawDescription =
      typeof frontmatter.description === 'string' ? unquoteValue(frontmatter.description.trim()) : '';
    const fix = {
      file: targetFile,
      source: file,
      name: kebabBase,
      type,
      as_of: asOf,
      description: rawDescription || PLACEHOLDER_DESCRIPTION,
    };
    fix.needsRewrite = computeFrontmatterRewrite(text, fix) !== text;
    frontmatterFixes.push(fix);
  }

  return { renames, frontmatterFixes, unresolved };
}

export function applyNormalizePlan(memoryDir, plan) {
  const changes = [];
  const renames = Array.isArray(plan?.renames) ? plan.renames : [];
  const fixes = Array.isArray(plan?.frontmatterFixes) ? plan.frontmatterFixes : [];
  if (!isDirectory(memoryDir)) return { changes };

  // 先确定哪些改名真的能执行（目标不存在），链接替换只认这些。
  const executed = renames.filter(
    (r) => existsSync(join(memoryDir, r.from)) && !existsSync(join(memoryDir, r.to)),
  );
  const executedMap = new Map(executed.map((r) => [r.from, r.to]));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = (path) => copyFileSync(path, `${path}.bak-${stamp}`);

  try {
    for (const fix of fixes) {
      const sourceName = fix.source ?? fix.file;
      // 计划过期：该文件应改名但改名不会发生，跳过，避免写出 name-mismatch。
      if (sourceName !== fix.file && executedMap.get(sourceName) !== fix.file) continue;
      const sourcePath = join(memoryDir, sourceName);
      if (!isFile(sourcePath)) continue;

      const original = readText(sourcePath);
      if (original === null) continue;

      const fmNext = computeFrontmatterRewrite(original, fix);
      const fmChanged = fmNext !== original;
      const linkNext = rewriteLinks(fmNext, executedMap);
      const linkChanged = linkNext !== fmNext;
      if (!fmChanged && !linkChanged) continue;

      backup(sourcePath);
      writeFileSync(sourcePath, linkNext, 'utf8');
      if (fmChanged) changes.push({ rule: 'normalize-frontmatter', file: fix.file });
      if (linkChanged) changes.push({ rule: 'normalize-wikilink', file: fix.file });
    }

    for (const r of executed) {
      renameSync(join(memoryDir, r.from), join(memoryDir, r.to));
      changes.push({ rule: 'normalize-rename', file: r.from, after: r.to });
    }

    const memPath = join(memoryDir, MEMORY_MD);
    if (executedMap.size > 0 && isFile(memPath)) {
      const original = readText(memPath);
      if (original !== null) {
        const next = rewriteLinks(original, executedMap);
        if (next !== original) {
          backup(memPath);
          writeFileSync(memPath, next, 'utf8');
          changes.push({ rule: 'normalize-index-link', file: MEMORY_MD });
        }
      }
    }
  } catch (err) {
    err.changes = changes;
    throw err;
  }

  return { changes };
}
