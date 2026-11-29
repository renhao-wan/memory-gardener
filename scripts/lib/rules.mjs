import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseFrontmatter,
  parseIndexLine,
  charLength,
  INDEX_LINE_MAX,
  TYPES,
  TYPE_REQUIRES_AS_OF,
  isValidDate,
} from './canonical.mjs';

export const LEVELS = { ERROR: 'error', WARN: 'warn', INFO: 'info' };

const MEMORY_MD = 'MEMORY.md';
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;
const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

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

// 去掉围栏代码块与行内代码，剩下的才是可能含 wikilink 的正文。
function stripCode(text) {
  return text
    .replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[ \t]*$/gm, '')
    .replace(/`[^`\n]*`/g, '');
}

export function collectFindings(memoryDir, { readFile = readFileSync } = {}) {
  const findings = [];
  // design.md 第 10 节：memory 目录不存在时静默跳过（新项目常见），不报 MEMORY.md 缺失。
  if (!isDirectory(memoryDir)) return findings;

  const memoryMdPath = join(memoryDir, MEMORY_MD);
  const hasMemoryMd = isFile(memoryMdPath);

  if (!hasMemoryMd) {
    findings.push({
      rule: 'memory-md-missing',
      level: LEVELS.ERROR,
      file: MEMORY_MD,
      message: '记忆目录缺少 MEMORY.md 索引',
      fixable: false,
    });
  }

  let files = [];
  try {
    files = readdirSync(memoryDir)
      .filter((f) => f.endsWith('.md') && f !== MEMORY_MD)
      .filter((f) => isFile(join(memoryDir, f)));
  } catch {
    files = [];
  }
  const knownNames = new Set(files.map((f) => f.replace(/\.md$/, '')));

  // MEMORY.md 读取失败时无从判断谁是孤儿，跳过整轮孤儿检查，避免「每个文件都报 orphan」的级联误报。
  // 注意与「MEMORY.md 缺失」区分：缺失时索引为空是事实，仍需把文件报成孤儿，交给 fixer 补索引。
  let indexReadFailed = false;
  const indexed = new Set();
  if (hasMemoryMd) {
    let text = null;
    try {
      text = readFile(memoryMdPath, 'utf8');
    } catch {
      findings.push({
        rule: 'file-unreadable',
        level: LEVELS.WARN,
        file: MEMORY_MD,
        message: 'MEMORY.md 读取失败，已跳过索引检查',
        fixable: false,
      });
    }
    indexReadFailed = text === null;
    const lines = text === null ? [] : text.split(/\r?\n/);
    lines.forEach((line, i) => {
      const parsed = parseIndexLine(line);
      if (!parsed) return;
      const target = parsed.file.trim();
      if (!target) return;
      indexed.add(target);
      const length = charLength(line.trim());
      if (length > INDEX_LINE_MAX) {
        findings.push({
          rule: 'index-line-too-long',
          level: LEVELS.ERROR,
          file: MEMORY_MD,
          line: i + 1,
          message: `索引行 ${length} 字符，超过 ${INDEX_LINE_MAX}`,
          fixable: true,
        });
      }
      if (!isFile(join(memoryDir, parsed.file))) {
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
    if (!indexReadFailed && !indexed.has(file)) {
      // M-1：索引行语法是 `(文件名.md)`，文件名含 `)` 时永远解析不了；
      // 自动补索引只会在每轮追加一条重复脏行，因此标为不可修。
      const unindexable = file.includes(')');
      findings.push({
        rule: 'index-orphan',
        level: LEVELS.WARN,
        file,
        message: unindexable
          ? '文件未被 MEMORY.md 收录，且文件名含 `)`，无法写入索引行'
          : '文件未被 MEMORY.md 收录',
        fixable: !unindexable,
      });
    }
    checkMemoryFile(memoryDir, file, knownNames, findings, readFile);
  }

  return findings;
}

function checkMemoryFile(memoryDir, file, knownNames, findings, readFile) {
  let text;
  try {
    text = readFile(join(memoryDir, file), 'utf8');
  } catch {
    findings.push({
      rule: 'file-unreadable',
      level: LEVELS.WARN,
      file,
      message: '文件读取失败，已跳过',
      fixable: false,
    });
    return;
  }

  const { frontmatter, errors } = parseFrontmatter(text);

  for (const err of errors) {
    findings.push({
      rule: 'frontmatter-malformed',
      level: LEVELS.ERROR,
      file,
      message: err,
      fixable: false,
    });
  }

  const base = file.replace(/\.md$/, '');
  const name = frontmatter.name;
  if (typeof name !== 'string' || !name.trim()) {
    findings.push({
      rule: 'frontmatter-missing',
      level: LEVELS.ERROR,
      file,
      message: '缺少 name',
      fixable: false,
    });
  } else {
    if (name !== base) {
      findings.push({
        rule: 'name-mismatch',
        level: LEVELS.ERROR,
        file,
        message: `name 是 ${name}，文件名是 ${base}`,
        fixable: true,
      });
    }
    if (!KEBAB_RE.test(name)) {
      findings.push({
        rule: 'name-not-kebab',
        level: LEVELS.ERROR,
        file,
        message: `name 不是 kebab-case：${name}`,
        // 不自动修：fixer 只改 frontmatter 的 name、不改文件名，
        // 把 name 改成 kebab 后会与文件名不一致，触发 name-mismatch 再改回去，形成死循环。
        fixable: false,
      });
    }
  }

  const description = frontmatter.description;
  if (typeof description !== 'string' || !description.trim()) {
    findings.push({
      rule: 'frontmatter-missing',
      level: LEVELS.ERROR,
      file,
      message: '缺少 description',
      fixable: false,
    });
  }

  const meta = frontmatter.metadata;
  checkTypeAndAsOf(meta, file, findings);

  // 代码块与行内代码里的 [[...]] 是文档示例，不是 wikilink，需要先剥离。
  const prose = stripCode(text);
  const seen = new Set();
  WIKILINK_RE.lastIndex = 0;
  let m;
  while ((m = WIKILINK_RE.exec(prose)) !== null) {
    const target = m[1].trim();
    if (!target || seen.has(target)) continue;
    seen.add(target);
    if (!knownNames.has(target) && !knownNames.has(target.replace(/\.md$/, ''))) {
      findings.push({
        rule: 'wikilink-broken',
        level: LEVELS.WARN,
        file,
        message: `[[${target}]] 目标不存在`,
        fixable: false,
      });
    }
  }
}

// type 非法时直接 return：as_of 的必需性与格式都依赖 type，
// 同一文件再报一条 as-of-* 只是无谓噪音（M-4）。
function checkTypeAndAsOf(meta, file, findings) {
  const type = typeof meta === 'object' && meta !== null ? meta.type : undefined;
  if (!type) {
    findings.push({
      rule: 'frontmatter-missing',
      level: LEVELS.ERROR,
      file,
      message: '缺少 metadata.type',
      fixable: false,
    });
  } else if (!TYPES.includes(type)) {
    findings.push({
      rule: 'type-invalid',
      level: LEVELS.ERROR,
      file,
      message: `type 不在四类内：${type}`,
      fixable: false,
    });
    return;
  } else if (TYPE_REQUIRES_AS_OF.has(type) && !meta.as_of) {
    findings.push({
      rule: 'as-of-missing',
      level: LEVELS.ERROR,
      file,
      message: `${type} 类型缺少 as_of`,
      fixable: false,
    });
  }

  // as_of 对 project 是必需，对 reference 等类型可选；但只要写了就必须是合法日期。
  const asOf = typeof meta === 'object' && meta !== null ? meta.as_of : undefined;
  if (asOf && !isValidDate(asOf)) {
    findings.push({
      rule: 'as-of-invalid',
      level: LEVELS.ERROR,
      file,
      message: `as_of 应是合法的 YYYY-MM-DD 日期：${asOf}`,
      fixable: false,
    });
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
