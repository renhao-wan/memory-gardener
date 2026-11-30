import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseFrontmatter,
  parseIndexLine,
  formatIndexLine,
  truncateIndexLine,
  charLength,
  INDEX_LINE_MAX,
  PLACEHOLDER_DESCRIPTION,
  TYPES,
  TYPE_REQUIRES_AS_OF,
  isValidDate,
  KEBAB_RE,
} from './canonical.mjs';
import { similarity } from './similarity.mjs';

export const LEVELS = { ERROR: 'error', WARN: 'warn', INFO: 'info' };

const MEMORY_MD = 'MEMORY.md';
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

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

// 把索引行里的 target 归一成与磁盘文件列表同基准的键：去 `./`、Windows 下折叠大小写。
// 但**不**剥掉真实目录段（`../x/a.md`、`sub/a.md`）：那些指向别处，若归一成 basename
// 会冒领本目录同名文件、掩盖真孤儿。这类 target 原样保留，自然不会命中本目录文件列表。
function diskKey(target) {
  let base = String(target).replace(/\\/g, '/');
  // 只折叠开头的 `./`；中间或开头的 `../`、`sub/` 都是真实目录段，保留。
  base = base.replace(/^\.\//, '');
  if (base.includes('/')) return base;
  return process.platform === 'win32' ? base.toLowerCase() : base;
}

// 在规则侧预演 fixer 的补索引动作：候选行能否被 parseIndexLine 原样解回。
// 返回 null 表示可修，否则返回不可修原因。fixer 的标题固定取文件名、描述取
// frontmatter.description（缺失时为占位），且整行会被截到 INDEX_LINE_MAX。
function orphanUnfixableReason(file, memoryDir, readFile) {
  const title = file.replace(/\.md$/i, '');
  let text;
  try {
    text = readFile(join(memoryDir, file), 'utf8');
  } catch {
    // 读不到内容时 fixer 会跳过该文件，不会每轮追加脏行，仍标可修。
    return null;
  }
  const { frontmatter } = parseFrontmatter(text);
  // parseFrontmatter 已剥过一次引号，这里直接用，不能再剥：`description: '"x"'` 二次剥离会吃掉内层引号。
  const rawDescription =
    typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
  const description = rawDescription || PLACEHOLDER_DESCRIPTION;
  const line = truncateIndexLine(formatIndexLine(title, file, description));

  const parsed = parseIndexLine(line);
  if (!parsed || parsed.file !== file || charLength(line) > INDEX_LINE_MAX) {
    const special = [...new Set(file.match(/[[\]()]/g) ?? [])];
    return special.length > 0
      ? `文件名含特殊字符 ${special.map((c) => `\`${c}\``).join('、')}，无法生成合法索引行`
      : '文件名过长或含特殊字符，无法生成合法索引行';
  }
  return null;
}

export function collectFindings(memoryDir, { readFile = readFileSync } = {}) {
  const findings = [];
  // memory 目录不存在时静默跳过（新项目常见），不报 MEMORY.md 缺失。
  if (!isDirectory(memoryDir)) return findings;

  const memoryMdPath = join(memoryDir, MEMORY_MD);
  const hasMemoryMd = isFile(memoryMdPath);

  if (!hasMemoryMd) {
    findings.push({
      rule: 'memory-md-missing',
      level: LEVELS.ERROR,
      file: MEMORY_MD,
      message: '记忆目录缺少 MEMORY.md 索引',
      // tidy 会创建一个空索引；guard 不处理，但它看的是 level 不是 fixable。
      fixable: true,
    });
  }

  let files = [];
  try {
    files = readdirSync(memoryDir)
      // 扩展名大小写不敏感：NOTE.MD 与 note.md 同等对待（与 store.hasMemoryContent 对齐）。
      .filter((f) => f.toLowerCase().endsWith('.md') && f.toLowerCase() !== MEMORY_MD.toLowerCase())
      .filter((f) => isFile(join(memoryDir, f)));
  } catch {
    files = [];
  }
  const knownNames = new Set(files.map((f) => f.replace(/\.md$/i, '')));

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
      // 与文件列表同基准：都用 MEMORY.md 里的字面文件名，不 trim。
      // trim 会让 `[a]( a.md)` 与磁盘上的 ` a.md` 对不上，每轮重复补索引。
      const target = parsed.file;
      if (!target) return;
      // 但 `./a.md`、`sub/../a.md`、Windows 下 `A.md` 与磁盘的 `a.md` 指向同一文件，
      // 若按字面比较会被当成孤儿，每轮追加一条重复索引。归一成 basename（按平台折叠大小写）
      // 再入集合，orphan 判定与它同基准，就不会重复追加。index-target-missing 仍用原始
      // path 判断存在性，`../` 这类越界目标照旧命中。
      indexed.add(diskKey(target));
      const length = charLength(line.trim());
      if (length > INDEX_LINE_MAX) {
        // 截断前先预演：截完若解析不回原文件名（文件名 ≥141 字符时会切掉结构），
        // 自动修会把这条索引变成无法识别也永远清不掉的残行，等于静默销毁索引记录。
        // 与 index-orphan 的判定同基准：不可解析就不标可修，交人工处理。
        const fixed = truncateIndexLine(line);
        const stillValid = parseIndexLine(fixed)?.file === target;
        findings.push({
          rule: 'index-line-too-long',
          level: LEVELS.ERROR,
          file: MEMORY_MD,
          line: i + 1,
          message: `索引行 ${length} 字符，超过 ${INDEX_LINE_MAX}`,
          fixable: stillValid,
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
    if (!indexReadFailed && !indexed.has(diskKey(file))) {
      // 补索引前先预演 fixer 的候选行并回解析：解析不回原文件名（文件名含 `)`/`]`
      // 或超长到丢结构）时，补进去的行每轮都会被当成新孤儿，索引无限增长。
      const reason = orphanUnfixableReason(file, memoryDir, readFile);
      findings.push({
        rule: 'index-orphan',
        level: LEVELS.WARN,
        file,
        message: reason ? `文件未被 MEMORY.md 收录，${reason}` : '文件未被 MEMORY.md 收录',
        fixable: reason === null,
      });
    }
    checkMemoryFile(memoryDir, file, knownNames, findings, readFile);
  }

  checkDuplicateDescriptions(memoryDir, files, findings, readFile);

  return findings;
}

// Task 9：同目录内两条记忆的描述高度相似（bigram Dice ≥ 0.8）时提示重复。
// info 级、不自动修——合并哪条、保留哪条需要人确认。跨项目的同类重复归 promote。
// 只指向后出现的那条，并在消息里点名先出现的那条，避免一对重复报两次。
const DUPLICATE_DESCRIPTION_THRESHOLD = 0.8;

function checkDuplicateDescriptions(memoryDir, files, findings, readFile) {
  const entries = [];
  for (const file of files) {
    let text;
    try {
      text = readFile(join(memoryDir, file), 'utf8');
    } catch {
      continue;
    }
    const { frontmatter } = parseFrontmatter(text);
    const description = typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
    if (!description) continue;
    entries.push({ file, description });
  }

  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const score = similarity(entries[i].description, entries[j].description);
      if (score < DUPLICATE_DESCRIPTION_THRESHOLD) continue;
      findings.push({
        rule: 'duplicate-description',
        level: LEVELS.INFO,
        file: entries[j].file,
        message: `描述与 ${entries[i].file} 高度相似（${score.toFixed(2)}），可能是重复记忆`,
        fixable: false,
      });
    }
  }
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

  const base = file.replace(/\.md$/i, '');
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
    // [[other#section]] 的 #section 是锚点，不是文件名的一部分；查目标前先截掉，
    // 否则合法的锚点链接会被误报断链。
    const bare = target.split('#')[0].replace(/\.md$/i, '');
    // 与 normalize-plan 的 mapWikiTarget 同一规则：带真实目录前缀的链接（sub/a、../x/a）
    // 指向别处，本目录同名的 a.md 不能顶替它——否则 `[[sub/a]]` 会因本层有 a.md 而漏报断链。
    // 这类目标不能和本层文件名比，只能按相对 memoryDir 的真实路径验证；`../` 越界目标
    // 一律视为无法验证，按断链报告。只放行无前缀与 `./` 前缀走 knownNames 快路径。
    const slash = bare.lastIndexOf('/');
    const dir = slash === -1 ? '' : bare.slice(0, slash + 1);
    const hasRealDir = dir !== '' && dir !== './';
    let ok;
    if (hasRealDir) {
      ok = !bare.split('/').includes('..') && isFile(join(memoryDir, `${bare}.md`));
    } else {
      const name = bare.slice(slash + 1);
      ok =
        knownNames.has(target) ||
        knownNames.has(target.replace(/\.md$/i, '')) ||
        knownNames.has(name);
    }
    if (!ok) {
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
