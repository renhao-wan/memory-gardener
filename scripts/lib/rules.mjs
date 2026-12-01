import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseFrontmatter,
  parseIndexLine,
  formatIndexLine,
  truncateIndexLine,
  charLength,
  INDEX_LINE_MAX,
  DESCRIPTION_MAX,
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

export function collectFindings(memoryDir, { readFile = readFileSync, now = new Date() } = {}) {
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
    // 同一文件被索引多次：第一个出现的行保留，后续都报重复。
    // 用归一后的 diskKey 判定，`./a.md` 与 `a.md` 指向同一文件也算重复。
    const firstLineOf = new Map();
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
      const key = diskKey(target);
      if (firstLineOf.has(key)) {
        findings.push({
          rule: 'index-duplicate',
          level: LEVELS.ERROR,
          file: MEMORY_MD,
          line: i + 1,
          message: `重复索引：${target} 已在第 ${firstLineOf.get(key)} 行收录`,
          fixable: true,
        });
        // 这一行注定被删，再报它超长或指向缺失只会增加噪音。
        return;
      }
      firstLineOf.set(key, i + 1);
      indexed.add(key);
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
    checkMemoryFile(memoryDir, file, knownNames, findings, readFile, now);
  }

  checkDuplicateDescriptions(memoryDir, files, findings, readFile);

  return findings;
}

// 正文段落重复：同一篇记忆里两段高度相似，是真实的 token 浪费（每次 recall 都付）。
// 只检测不自动修——哪段该留、怎么合并是语义判断，工具不替用户做。
// 段落门槛 30 字符：太短的段落（标题、列表项、单句结论）天然容易相似，报出来全是噪音。
const DUPLICATE_PARAGRAPH_THRESHOLD = 0.85;
const MIN_PARAGRAPH_CHARS = 30;

// 按空行切段，剔除代码块内容（代码里的重复是正常的），保留行号便于用户定位。
function splitParagraphs(body) {
  const paragraphs = [];
  let current = [];
  let startLine = 0;
  let inFence = false;
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^[ \t]*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) {
      if (current.length) {
        paragraphs.push({ text: current.join('\n'), line: startLine });
        current = [];
      }
      continue;
    }
    if (!line.trim()) {
      if (current.length) {
        paragraphs.push({ text: current.join('\n'), line: startLine });
        current = [];
      }
      continue;
    }
    if (current.length === 0) startLine = i + 1;
    current.push(line);
  }
  if (current.length) paragraphs.push({ text: current.join('\n'), line: startLine });
  return paragraphs;
}

function checkDuplicateParagraphs(body, file, findings) {
  const paragraphs = splitParagraphs(body).filter((p) => charLength(p.text) >= MIN_PARAGRAPH_CHARS);
  for (let i = 0; i < paragraphs.length; i += 1) {
    for (let j = i + 1; j < paragraphs.length; j += 1) {
      const score = similarity(paragraphs[i].text, paragraphs[j].text);
      if (score < DUPLICATE_PARAGRAPH_THRESHOLD) continue;
      findings.push({
        rule: 'body-duplicate-paragraph',
        level: LEVELS.WARN,
        file,
        line: paragraphs[j].line,
        message: `第 ${paragraphs[j].line} 行起的段落与第 ${paragraphs[i].line} 行起的高度相似（${score.toFixed(2)}）`,
        fixable: false,
      });
      // 一段对多段重复时，指后出现的每一段都会被报，但只与最近的前一段配对即可，
      // 否则 A~B、A~C 会报两条指向同一段落的噪音。
      break;
    }
  }
}

// 表格列数：按 `|` 切，去掉首尾因行首/行尾管道产生的空段后计数。
// 转义的 `\|` 不参与分隔，先换成占位再切。
function tableColumns(line) {
  return line
    .replace(/\\\|/g, '\u0000')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|').length;
}

const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

// 表格结构损坏：连续 `|` 行里，列数与表头不一致，或缺少分隔行。
// 只有结构坏了才报；单纯的空格对齐不报，因为模型读表不依赖对齐。
// 代码块里的管道符是示例代码，跳过。
function checkTables(body, file, findings) {
  const lines = body.split('\n');
  let inFence = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^[ \t]*(```|~~~)/.test(line)) {
      inFence = !inFence;
      i += 1;
      continue;
    }
    if (inFence || !/^\s*\|/.test(line)) {
      i += 1;
      continue;
    }
    // 收集连续的表格行。
    const start = i;
    const block = [];
    while (i < lines.length && /^\s*\|/.test(lines[i])) {
      block.push({ text: lines[i], line: start + block.length + 1 });
      i += 1;
    }
    // 至少要有表头 + 分隔行才算表格；只有一行是正文里恰好以 | 开头的普通文字。
    if (block.length < 2) continue;
    const headerCols = tableColumns(block[0].text);
    if (!TABLE_SEPARATOR_RE.test(block[1].text)) {
      findings.push({
        rule: 'table-malformed',
        level: LEVELS.WARN,
        file,
        line: block[0].line,
        message: `表格缺少分隔行（表头下面应是 |---|---|）`,
        fixable: false,
      });
      continue;
    }
    // 分隔行本身列数不符也是结构损坏：渲染器会当成普通行，整张表失效。
    const sepCols = tableColumns(block[1].text);
    if (sepCols !== headerCols) {
      findings.push({
        rule: 'table-malformed',
        level: LEVELS.WARN,
        file,
        line: block[1].line,
        message: `表格分隔行有 ${sepCols} 列，与表头的 ${headerCols} 列不一致`,
        fixable: false,
      });
    }
    for (const row of block.slice(2)) {
      const cols = tableColumns(row.text);
      if (cols !== headerCols) {
        findings.push({
          rule: 'table-malformed',
          level: LEVELS.WARN,
          file,
          line: row.line,
          message: `表格第 ${row.line} 行有 ${cols} 列，与表头的 ${headerCols} 列不一致`,
          fixable: false,
        });
      }
    }
  }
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

function checkMemoryFile(memoryDir, file, knownNames, findings, readFile, now) {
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

  const { frontmatter, body, errors } = parseFrontmatter(text);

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
  } else {
    const desc = description.trim();
    if (charLength(desc) > DESCRIPTION_MAX) {
      // 可自动修：截断不改变语义归属，且与索引行的 150 码点上限一致。
      // 不截的话，索引行被 truncateIndexLine 压短了、frontmatter 还留着全长，
      // 同一份描述出现两种长度，后续无论按哪个比较都对不上。
      findings.push({
        rule: 'description-too-long',
        level: LEVELS.ERROR,
        file,
        message: `description ${charLength(desc)} 字符，超过 ${DESCRIPTION_MAX}`,
        fixable: true,
      });
    } else if (desc === PLACEHOLDER_DESCRIPTION) {
      // 占位描述是 fixer 补索引时的兜底，残留在文件里说明这条从未被真正描述过。
      findings.push({
        rule: 'description-placeholder',
        level: LEVELS.WARN,
        file,
        message: 'description 仍是占位文本，请补充真实摘要',
        fixable: false,
      });
    }
  }

  // 正文为空：只有 frontmatter 和描述，recall 命中它却搜不出任何内容。
  // 不用 stripCode：正文只有代码块也是内容，不该算空。
  if (!body.trim()) {
    findings.push({
      rule: 'body-empty',
      level: LEVELS.WARN,
      file,
      message: '正文为空，这条记忆只有描述没有内容',
      fixable: false,
    });
  }

  const meta = frontmatter.metadata;
  checkTypeAndAsOf(meta, file, findings, now);
  checkTypePrefix(file, meta, findings);
  checkDuplicateParagraphs(body, file, findings);
  checkTables(body, file, findings);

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

// 文件名前缀与 frontmatter 的 type 不一致：capture 规范要求 feedback-xxx 这类前缀
// 与 type 一致。不一致时 Claude 只看法名就会错判这条记忆的性质。不自动修——
// 改文件名要连带改链接与索引，改 type 可能改变语义，哪个是对的只有人清楚。
const TYPE_PREFIX_RE = /^(user|feedback|project|reference)-/;

function checkTypePrefix(file, meta, findings) {
  const base = file.replace(/\.md$/i, '');
  const m = TYPE_PREFIX_RE.exec(base);
  if (!m) return; // 无类型前缀的文件不参与本规则
  const type = typeof meta === 'object' && meta !== null ? meta.type : undefined;
  if (!TYPES.includes(type)) return; // type 非法/缺失已由其他规则负责
  if (m[1] === type) return;
  findings.push({
    rule: 'type-prefix-mismatch',
    level: LEVELS.WARN,
    file,
    message: `文件名前缀 ${m[1]}- 与 metadata.type 的 ${type} 不一致`,
    fixable: false,
  });
}

// type 非法时直接 return：as_of 的必需性与格式都依赖 type，
// 同一文件再报一条 as-of-* 只是无谓噪音（M-4）。
function checkTypeAndAsOf(meta, file, findings, now = new Date()) {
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
  } else if (isValidDate(asOf) && asOf > todayIso(now)) {
    // 未来日期按定义不成立（「这条事实在 2027 年成立」现在无从知道），
    // 多半是年份写错。stale 会因此永远认为它不过期，值得提示。
    // 用字符串比较：YYYY-MM-DD 定长，字典序即时间序。
    findings.push({
      rule: 'as-of-future',
      level: LEVELS.WARN,
      file,
      message: `as_of 是未来日期：${asOf}`,
      fixable: false,
    });
  }
}

// 取本地日期而非 UTC：用户在 UTC+8 凌晨写「今天」，UTC 日期还停在前一天，
// 会被误判成未来。用本地时间构造 YYYY-MM-DD。
function todayIso(now) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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
