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
  KEBAB_RE,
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

// 文件名 → kebab：下划线转连字符、折连续连字符、全小写、去首尾连字符。
// 仍不合法（如含中文、空格）时返回 null，交给人工确认，不猜。
function kebabName(base) {
  const next = base
    .replace(/_/g, '-')
    .replace(/-+/g, '-')
    .toLowerCase()
    .replace(/^-+|-+$/g, '');
  return KEBAB_RE.test(next) ? next : null;
}

// ---- 链接目标规范化：去 <> 包裹、去 #锚点、URL 解码，取 basename 查 map，
// ---- 命中后按原形式（目录前缀、./、锚点、<>）拼回。返回 null 表示不改。

function mapLinkTarget(raw, renameMap) {
  let value = raw;
  let angled = false;
  if (value.startsWith('<') && value.endsWith('>')) {
    angled = true;
    value = value.slice(1, -1);
  }
  // 外部链接不是记忆文件引用，跳过。
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) return null;
  const hash = value.indexOf('#');
  const path = hash === -1 ? value : value.slice(0, hash);
  const anchor = hash === -1 ? '' : value.slice(hash);
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    decoded = path; // 非法百分号编码，按原文处理
  }
  const slash = decoded.lastIndexOf('/');
  const dir = slash === -1 ? '' : decoded.slice(0, slash + 1);
  const base = slash === -1 ? decoded : decoded.slice(slash + 1);
  // renameMap 只描述本目录的改名。带真实目录前缀的链接（../other/a.md、sub/a.md）
  // 指向的是别处的同名文件，本目录改名不该波及它，否则会把没改过的外链打断。
  // 只放行无前缀与 `./` 前缀；`./` 前缀在改写后原样保留。
  if (dir !== '' && dir !== './') return null;
  const to = renameMap.get(base);
  if (!to) return null;
  const next = `${dir}${to}${anchor}`;
  return angled ? `<${next}>` : next;
}

function mapWikiTarget(raw, renameMap) {
  const value = raw.trim();
  const hash = value.indexOf('#');
  const body = hash === -1 ? value : value.slice(0, hash);
  const anchor = hash === -1 ? '' : value.slice(hash);
  const slash = body.lastIndexOf('/');
  const dir = slash === -1 ? '' : body.slice(0, slash + 1);
  const base = slash === -1 ? body : body.slice(slash + 1);
  // 与 mapLinkTarget 同一规则：带真实目录前缀的 wikilink 指向别处的同名文件，
  // 本目录改名不该波及；只放行无前缀与 `./` 前缀。
  if (dir !== '' && dir !== './') return null;
  const hasExt = base.endsWith('.md');
  const to = renameMap.get(hasExt ? base : `${base}.md`);
  if (!to) return null;
  const newBase = hasExt ? to : to.replace(/\.md$/, '');
  return `${dir}${newBase}${anchor}`;
}

// 改名后同步索引链接与 [[wikilink]]。单遍扫描，避免 a→b、c→a 这类链式替换互相级联。
export function rewriteLinks(text, renameMap) {
  if (!renameMap || renameMap.size === 0) return text;
  const indexed = text.replace(/\]\(([^)\r\n]+)\)/g, (whole, target) => {
    const to = mapLinkTarget(target, renameMap);
    return to ? `](${to})` : whole;
  });
  return indexed.replace(/\[\[([^\]\r\n]+)\]\]/g, (whole, target) => {
    const to = mapWikiTarget(target, renameMap);
    return to ? `[[${to}]]` : whole;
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
      // 与 rules/store 一致：扩展名大小写不敏感，NOTE.MD 也视为 markdown 记忆文件。
      .filter((f) => f.toLowerCase().endsWith('.md') && f.toLowerCase() !== MEMORY_MD.toLowerCase())
      .filter((f) => isFile(join(memoryDir, f)));
  } catch {
    return { renames, frontmatterFixes, unresolved };
  }
  const nameSet = new Set(files);
  // 统计改名目标出现次数：两个源规范到同一目标会互相覆盖，全部不执行，交人工处理。
  const targetCount = new Map();
  for (const file of files) {
    const base = file.replace(/\.md$/i, '');
    const kebabBase = kebabName(base);
    if (kebabBase && `${kebabBase}.md` !== file) {
      const target = `${kebabBase}.md`;
      targetCount.set(target, (targetCount.get(target) ?? 0) + 1);
    }
  }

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

    const base = file.replace(/\.md$/i, '');
    const kebabBase = kebabName(base);
    if (!kebabBase) {
      unresolved.push({ file, reason: '文件名无法规范为 kebab-case，需人工改名' });
      continue;
    }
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
      // 纯大小写改名在大小写不敏感文件系统（Windows NTFS / macOS 默认）上无法自动执行：
      // apply 阶段 existsSync(to) 恒为 true，会被静默跳过并报告“已执行 0 处改动”，
      // 下次 plan 又报同一改名，形成假进度。直接交人工处理，不假装能改。
      if (targetFile.toLowerCase() === file.toLowerCase()) {
        unresolved.push({
          file,
          reason: '仅大小写不同的改名在大小写不敏感文件系统上无法自动执行，请手动处理',
        });
        continue;
      }
      if (targetCount.get(targetFile) > 1) {
        unresolved.push({
          file,
          reason: `多个文件规范到同一目标名：${targetFile}`,
        });
        continue;
      }
      if (nameSet.has(targetFile)) {
        unresolved.push({ file, reason: `目标文件名已存在：${targetFile}` });
        continue;
      }
      renames.push({ from: file, to: targetFile });
    }

    // as_of 只对 project/reference 有意义（design 第 3 节：user/feedback 不需要）。
    // 已有合法 as_of 优先保留，其次正文日期，再次 modified。
    // parseFrontmatter 已剥过一次引号（见 canonical.mjs parseSimpleYaml）；
    // 这里再调 unquoteValue 会把 `'"x"'` 的内层引号也吃掉，写回时丢内容。
    const rawAsOf = typeof meta.as_of === 'string' ? meta.as_of.trim() : '';
    const usesAsOf = type === 'project' || type === 'reference';
    const hasValidAsOf = rawAsOf !== '' && isValidDate(rawAsOf);
    const asOf = usesAsOf ? (hasValidAsOf ? rawAsOf : inferAsOf(body, meta)) : rawAsOf || null;
    if (type === 'project' && !asOf) {
      unresolved.push({ file, reason: 'project 类型无法推断 as_of' });
    }

    const rawDescription =
      typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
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

export function applyNormalizePlan(
  memoryDir,
  plan,
  { renameFile = renameSync, copyFile = copyFileSync, writeFile = writeFileSync } = {},
) {
  const changes = [];
  const renames = Array.isArray(plan?.renames) ? plan.renames : [];
  const fixes = Array.isArray(plan?.frontmatterFixes) ? plan.frontmatterFixes : [];
  if (!isDirectory(memoryDir)) return { changes };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // 同一路径只备份一次，保留最早的原始内容；改名与后续改写会落在不同路径上。
  const backedUp = new Set();
  const backup = (path) => {
    if (backedUp.has(path)) return;
    backedUp.add(path);
    copyFile(path, `${path}.bak-${stamp}`);
  };

  // 先确定哪些改名真的能执行：源存在、目标不存在、目标未被本轮其他改名占用。
  // 同一目标出现多次时全部跳过，避免 renameSync 静默覆盖另一个源文件。
  const claimed = new Set();
  const executed = [];
  for (const r of renames) {
    const fromPath = join(memoryDir, r.from);
    const toPath = join(memoryDir, r.to);
    if (!existsSync(fromPath) || existsSync(toPath) || claimed.has(r.to)) continue;
    claimed.add(r.to);
    executed.push(r);
  }
  const executedMap = new Map(executed.map((r) => [r.from, r.to]));

  try {
    // 1) 先改名：改名会改变文件名，必须早于任何写盘，失败时文件内容仍是原样。
    //    源文件在改名丢失原路径前备份；frontmatter 与链接改写都对新路径进行。
    for (const r of executed) {
      const fromPath = join(memoryDir, r.from);
      backup(fromPath);
      renameFile(fromPath, join(memoryDir, r.to));
      changes.push({ rule: 'normalize-rename', file: r.from, after: r.to });
    }

    // 2) frontmatter：只处理改名确实发生的文件（目标已由第 1 步确认存在）。
    for (const fix of fixes) {
      const sourceName = fix.source ?? fix.file;
      if (sourceName !== fix.file && executedMap.get(sourceName) !== fix.file) continue;
      const sourcePath = join(memoryDir, fix.file);
      if (!isFile(sourcePath)) continue;

      const original = readText(sourcePath);
      if (original === null) continue;

      const fmNext = computeFrontmatterRewrite(original, fix);
      if (fmNext === original) continue;

      backup(sourcePath);
      writeFile(sourcePath, fmNext, 'utf8');
      changes.push({ rule: 'normalize-frontmatter', file: fix.file });
    }

    // 3) 链接同步：扫描 memoryDir 下全部 .md（含无 frontmatter、进 unresolved 的文件），
    //    用独立的 renameMap 替换，不绑定 frontmatterFixes。
    if (executedMap.size > 0) {
      let allFiles = [];
      try {
        allFiles = readdirSync(memoryDir).filter((f) => f.toLowerCase().endsWith('.md'));
      } catch {
        allFiles = [];
      }
      for (const name of allFiles) {
        const path = join(memoryDir, name);
        if (!isFile(path)) continue;
        const original = readText(path);
        if (original === null) continue;
        const next = rewriteLinks(original, executedMap);
        if (next === original) continue;
        backup(path);
        writeFile(path, next, 'utf8');
        changes.push({
          rule: name === MEMORY_MD ? 'normalize-index-link' : 'normalize-wikilink',
          file: name,
        });
      }
    }
  } catch (err) {
    err.changes = changes;
    throw err;
  }

  return { changes };
}
