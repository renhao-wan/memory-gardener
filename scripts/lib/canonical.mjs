export const TYPES = ['user', 'feedback', 'project', 'reference'];
// 文件名/name 的合法形态：小写字母数字，单词间单个连字符，首尾无连字符。
export const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const INDEX_LINE_MAX = 150;
// description 是索引行的主要来源，规范上限同样是 150 字符；单独成常量，
// 因为索引行还要容纳 `- [标题](文件) — ` 前缀，两者将来可能分化。
export const DESCRIPTION_MAX = 150;
export const PLACEHOLDER_DESCRIPTION = '（待补充描述）';
export const AS_OF_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const TYPE_REQUIRES_AS_OF = new Set(['project']);

const INDEX_LINE_RE = /^-\s+\[(.+?)\]\(([^)]+\.md)\)\s+—[ \t]*(.*)$/i;
const FRONTMATTER_OPEN_RE = /^---[ \t]*\r?\n/;
const FRONTMATTER_CLOSE_RE = /^---[ \t]*\r?$/m;
// 键名允许带引号（"name"/'name'）与非 ASCII（中文键）；未加引号的键不含空白与冒号。
// 冒号后需跟空白或行尾，避免把 `https://...` 这类正文行误判成键值对。
const YAML_KEY_LINE_RE = /^\s*(?:"[^"]*"|'[^']*'|[^\s#:]+)\s*:(?:[ \t]|$)/;
const YAML_COMMENT_RE = /^\s*#/;

export function parseFrontmatter(text) {
  const errors = [];
  text = text.replace(/^﻿/, '');
  const open = FRONTMATTER_OPEN_RE.exec(text);
  if (!open) {
    return { frontmatter: {}, body: text, errors };
  }
  const rest = text.slice(open[0].length);
  const close = FRONTMATTER_CLOSE_RE.exec(rest);
  if (!close) {
    errors.push('frontmatter 未闭合');
    return { frontmatter: {}, body: text, errors };
  }
  const rawFm = rest.slice(0, close.index);
  const frontmatter = parseStructuredYaml(rawFm);
  if (frontmatter === null) {
    // 围栏内不是结构化 YAML（如正文里的水平分隔线），整段按正文处理，避免丢内容。
    return { frontmatter: {}, body: text, errors };
  }
  const body = rest
    .slice(close.index + close[0].length)
    .replace(/\r\n/g, '\n')
    .replace(/^(?:[ \t]*\n)+/, '');
  return { frontmatter, body, errors };
}

function parseStructuredYaml(raw) {
  if (!raw.trim()) return {};
  let hasKeyValue = false;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    // YAML 注释行与 Markdown 标题在文本上不可区分，这里统一按注释接受。
    if (YAML_COMMENT_RE.test(line)) continue;
    if (YAML_KEY_LINE_RE.test(line)) {
      hasKeyValue = true;
      continue;
    }
    if (/^\s/.test(line)) continue; // 缩进行：续行 / 块标量 / 嵌套映射
    if (/^\s*-\s+\S/.test(line)) continue; // 顶层数组项
    return null; // 明显正文特征
  }
  // 只有围栏内出现 key: value 才认为它是 frontmatter；
  // 否则是正文开头的水平分隔线（M-2），整段按正文处理。
  return hasKeyValue ? parseSimpleYaml(raw) : null;
}

function unquoteKey(key) {
  const m = /^(["'])(.*)\1$/.exec(key);
  return m ? m[2] : key;
}

function parseSimpleYaml(raw) {
  const result = {};
  let currentKey = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    if (!rawLine.trim() || YAML_COMMENT_RE.test(rawLine)) continue;
    const indented = /^\s+/.test(rawLine);
    const line = rawLine.trim();
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = unquoteKey(line.slice(0, idx).trim());
    const value = line.slice(idx + 1).trim();
    if (indented && currentKey) {
      if (typeof result[currentKey] !== 'object' || result[currentKey] === null) {
        result[currentKey] = {};
      }
      result[currentKey][key] = unquoteValue(value);
    } else {
      currentKey = key;
      result[key] = value === '' ? '' : unquoteValue(value);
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
  return `- [${title}](${file}) — ${description ?? ''}`;
}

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
export function unquoteValue(value) {
  const m = /^(["'])(.*)\1$/.exec(value);
  return m ? m[2] : value;
}

export function isValidDate(str) {
  if (typeof str !== 'string' || !AS_OF_PATTERN.test(str)) return false;
  const timestamp = Date.parse(str);
  if (Number.isNaN(timestamp)) return false;
  return new Date(timestamp).toISOString().slice(0, 10) === str;
}

export function charLength(text) {
  return [...text].length;
}

// 把 description 截到 DESCRIPTION_MAX 码点以内，不切断代理对。
// 超长的索引行已有截断逻辑，但 description 本身超长会让「索引短、frontmatter 长」
// 语义分裂；tidy 直接把它也截齐。
export function truncateDescription(text) {
  if (charLength(text) <= DESCRIPTION_MAX) return text;
  return [...text].slice(0, DESCRIPTION_MAX).join('');
}

export function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}
