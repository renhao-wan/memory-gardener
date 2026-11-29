import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';

// 跨项目提炼的默认阈值。用真实机器上的那对样例校准过：
// 「feedback_business_explanation_style / 解释业务概念时用业务类比…」
// 「feedback-explanation-style / 解释业务和代码时要从使用者视角、用类比…」
// 描述 bigram Dice 只有 0.1724（措辞完全不同），名称却有 0.8148。
// 名称与描述取较大值、阈值 0.8 时：目标对 0.8148 入选，次高的无关对 0.6667 落选。
export const DEFAULT_THRESHOLD = 0.8;

// 去空白与标点后取字符 bigram，保留重复计数（Dice 用多重集交集）。
// 中文没有空格分词，字符二元组是最省事又不需要词典的做法。
export function bigrams(text) {
  if (typeof text !== 'string' || !text) return new Map();
  const normalized = text.toLowerCase().replace(/[\s\p{P}]+/gu, '');
  const chars = [...normalized];
  const grams = new Map();
  if (chars.length < 2) {
    if (chars.length === 1) grams.set(chars[0], 1);
    return grams;
  }
  for (let i = 0; i < chars.length - 1; i += 1) {
    const g = chars[i] + chars[i + 1];
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  return grams;
}

// bigram Dice 系数：2|A∩B| / (|A|+|B|)，取值 0..1。
// 先比原串再判空，避免两条都缺 description（''）被 `a === b` 判成完全重复。
export function similarity(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return 0;
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (ga.size === 0 || gb.size === 0) return 0;

  let intersection = 0;
  for (const [g, count] of ga) {
    if (gb.has(g)) intersection += Math.min(count, gb.get(g));
  }
  const total = sumCounts(ga) + sumCounts(gb);
  return (2 * intersection) / total;
}

function sumCounts(grams) {
  let total = 0;
  for (const n of grams.values()) total += n;
  return total;
}

// 名称相似或描述相似，任一过阈值即视为同一条指导。
// 真实数据里同一指导常被写成不同措辞的描述，但文件/name 会保留相同的主题词；
// 只比描述会漏掉那对活样例，只比名称又会放进某些模板化的同前缀文件，所以取两者较大值。
// 返回 { score, matchedBy }，matchedBy 说明是哪一项命中。
function compareItems(a, b) {
  const byName = similarity(a.name, b.name);
  const byDesc = similarity(a.description, b.description);
  if (byName >= byDesc) return { score: byName, matchedBy: 'name' };
  return { score: byDesc, matchedBy: 'description' };
}

function readFeedbackItems(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  let files;
  try {
    files = readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.md') && f.toLowerCase() !== MEMORY_MD.toLowerCase())
      .filter((f) => {
        try {
          return statSync(join(dir, f)).isFile();
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }

  const items = [];
  for (const file of files) {
    let text;
    try {
      text = readFileSync(join(dir, file), 'utf8');
    } catch {
      continue;
    }
    const { frontmatter } = parseFrontmatter(text);
    const meta = frontmatter.metadata && typeof frontmatter.metadata === 'object' ? frontmatter.metadata : {};
    if (meta.type !== 'feedback') continue;
    items.push({
      dir,
      file,
      name: typeof frontmatter.name === 'string' ? frontmatter.name : file.replace(/\.md$/i, ''),
      description: typeof frontmatter.description === 'string' ? frontmatter.description : '',
    });
  }
  return items;
}

// 只找跨项目的重复：同一目录内的相似 feedback 是 tidy/normalize 的职责，不算 promote 的目标。
// 返回 { threshold, groups }；group = { type, matchedBy, similarity, items }。
export function findPromotionCandidates(dirs, { threshold = DEFAULT_THRESHOLD } = {}) {
  const cutoff = Number.isFinite(threshold) ? threshold : DEFAULT_THRESHOLD;

  const items = [];
  const seenDirs = new Set();
  for (const dir of dirs) {
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    items.push(...readFeedbackItems(dir));
  }

  const used = new Set();
  const groups = [];
  for (let i = 0; i < items.length; i += 1) {
    if (used.has(i)) continue;
    const group = [items[i]];
    let best = { score: 0, matchedBy: 'description' };
    for (let j = i + 1; j < items.length; j += 1) {
      if (used.has(j)) continue;
      // 同项目内的重复不是 promote 的目标。
      if (items[j].dir === items[i].dir) continue;
      const { score, matchedBy } = compareItems(items[i], items[j]);
      if (score >= cutoff) {
        group.push(items[j]);
        used.add(j);
        if (score > best.score) best = { score, matchedBy };
      }
    }
    if (group.length > 1) {
      used.add(i);
      groups.push({ type: 'feedback', matchedBy: best.matchedBy, similarity: best.score, items: group });
    }
  }

  return { threshold: cutoff, groups };
}
