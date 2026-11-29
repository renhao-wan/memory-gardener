export const TYPES = ['user', 'feedback', 'project', 'reference'];
export const INDEX_LINE_MAX = 150;
export const AS_OF_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const TYPE_REQUIRES_AS_OF = new Set(['project']);

const INDEX_LINE_RE = /^-\s+\[(.+?)\]\(([^)]+\.md)\)\s+—[ \t]*(.*)$/;
const FRONTMATTER_OPEN_RE = /^---[ \t]*\r?\n/;
const FRONTMATTER_CLOSE_RE = /^---[ \t]*\r?$/m;
const YAML_KEY_RE = /^\s*[A-Za-z0-9_.-]+\s*:/;
const YAML_ITEM_RE = /^\s*-\s+\S/;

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
  const structured = raw
    .split(/\r?\n/)
    .every(
      (line) => !line.trim() || YAML_KEY_RE.test(line) || YAML_ITEM_RE.test(line) || /^\s/.test(line),
    );
  if (!structured) return null;
  return parseSimpleYaml(raw);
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
      result[key] = value === '' ? '' : value;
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

export function isValidDate(str) {
  if (typeof str !== 'string' || !AS_OF_PATTERN.test(str)) return false;
  const timestamp = Date.parse(str);
  if (Number.isNaN(timestamp)) return false;
  return new Date(timestamp).toISOString().slice(0, 10) === str;
}

export function charLength(text) {
  return [...text].length;
}

export function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}
