import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter, unquoteValue } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';
const SNIPPET_RADIUS = 40;
const MAX_SNIPPETS = 3;

function isIndexFile(file) {
  // Windows 文件系统大小写不敏感，MEMORY.MD / memory.md 同一文件；统一跳过。
  return file.toLowerCase() === MEMORY_MD.toLowerCase();
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// 从命中位置向前后各取 SNIPPET_RADIUS 个 UTF-16 单元，并避免切开代理对。
function sliceAround(text, index, length) {
  let start = Math.max(0, index - SNIPPET_RADIUS);
  let end = Math.min(text.length, index + length + SNIPPET_RADIUS);
  if (start > 0 && isLowSurrogate(text.charCodeAt(start))) start -= 1;
  if (end < text.length && isLowSurrogate(text.charCodeAt(end))) end += 1;
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

// 正文里可能多处命中；最多取 MAX_SNIPPETS 条不重复片段，方便用户判断上下文。
function snippetsAround(text, needle) {
  const out = [];
  const haystack = text.toLowerCase();
  let from = 0;
  while (out.length < MAX_SNIPPETS) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    const snippet = sliceAround(text, idx, needle.length);
    if (!out.includes(snippet)) out.push(snippet);
    from = idx + needle.length;
  }
  return out;
}

function readMeta(frontmatter) {
  const meta =
    frontmatter.metadata && typeof frontmatter.metadata === 'object' && !Array.isArray(frontmatter.metadata)
      ? frontmatter.metadata
      : {};
  return meta;
}

export function searchMemoryDirs(dirs, keyword) {
  // 空关键词会匹配所有文件，视为无效查询。
  if (typeof keyword !== 'string' || keyword.trim() === '') return [];
  const needle = keyword.toLowerCase();
  const hits = [];

  for (const dir of dirs ?? []) {
    let files;
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.md') && !isIndexFile(f)).sort();
    } catch {
      // design.md 第 10 节：目录不存在或不可读时静默跳过。
      continue;
    }

    for (const file of files) {
      let text;
      try {
        text = readFileSync(join(dir, file), 'utf8');
      } catch {
        // 单个文件读失败（权限、被占用、同名目录等）不影响其余结果。
        continue;
      }

      const { frontmatter, body } = parseFrontmatter(text);
      const name = nonEmpty(frontmatter.name)
        ? unquoteValue(frontmatter.name.trim())
        : file.replace(/\.md$/, '');
      const description = nonEmpty(frontmatter.description)
        ? unquoteValue(frontmatter.description.trim())
        : '';
      const meta = readMeta(frontmatter);

      const inName = name.toLowerCase().includes(needle);
      const inDescription = description.toLowerCase().includes(needle);
      // 元数据命中已足够定位；只在正文命中时给上下文片段。
      const snippets = inName || inDescription ? [] : snippetsAround(body, needle);
      if (!inName && !inDescription && snippets.length === 0) continue;

      hits.push({
        dir,
        file,
        name,
        type: nonEmpty(meta.type) ? unquoteValue(meta.type.trim()) : null,
        as_of: nonEmpty(meta.as_of) ? unquoteValue(meta.as_of.trim()) : null,
        description,
        snippets,
      });
    }
  }

  return hits;
}
