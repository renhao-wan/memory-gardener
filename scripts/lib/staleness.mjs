import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter, isValidDate } from './canonical.mjs';

const MEMORY_MD = 'MEMORY.md';
const DAY_MS = 24 * 60 * 60 * 1000;

// design.md 5.7：project 工作状态阈值 90 天，reference 外部指针阈值 180 天。
// user / feedback 不在阈值表内——偏好和指导不因时间失效，不检查。
export const DEFAULT_THRESHOLDS = { project: 90, reference: 180 };

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    // design.md 第 10 节：单个文件读取失败时跳过该文件，其余结果不受影响。
    return null;
  }
}

/**
 * 找出 as_of 距 now 超过阈值的天数、类型为 project / reference 的记忆。
 * 只读取文件，不修改任何内容。
 *
 * @param {string[]} dirs memory 目录列表，不存在或不可读的目录会被跳过
 * @param {{ now?: Date, thresholds?: { project?: number, reference?: number } }} options
 * @returns {{ dir: string, file: string, name: string, type: string, as_of: string, days: number }[]}
 */
export function findStale(dirs, { now = new Date(), thresholds = DEFAULT_THRESHOLDS } = {}) {
  const entries = [];
  const nowMs = now.getTime();

  for (const dir of dirs) {
    if (!isDirectory(dir)) continue;

    let files;
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }

    for (const file of files) {
      // Windows 是大小写不敏感文件系统，MEMORY.MD 与 MEMORY.md 是同一个索引文件。
      if (!file.toLowerCase().endsWith('.md')) continue;
      if (file.toLowerCase() === MEMORY_MD.toLowerCase()) continue;

      const text = readText(join(dir, file));
      if (text === null) continue;

      const { frontmatter } = parseFrontmatter(text);
      const meta =
        frontmatter.metadata && typeof frontmatter.metadata === 'object' ? frontmatter.metadata : {};
      const type = meta.type;
      // 只检查 project / reference；未知类型与 user / feedback 一并跳过。
      // 用 hasOwnProperty 而非 `in`：type 来自 frontmatter，`in` 会命中原型链上的
      // constructor / toString，把一条类型非法的记忆误判成「过时」。
      if (typeof type !== 'string' || !Object.hasOwn(thresholds, type)) continue;

      const asOf = meta.as_of;
      // as_of 缺失或非法是 tidy 的职责（as-of-missing / as-of-invalid），stale 不重复报告。
      // 用 isValidDate 而非仅 AS_OF_PATTERN：2026-02-30、2026-13-01 这类形状合法但日期不存在的值也跳过。
      if (!isValidDate(asOf)) continue;

      const thenMs = Date.parse(`${asOf}T00:00:00Z`);
      if (Number.isNaN(thenMs)) continue;

      // 统一在 UTC 零点比较：as_of 只精确到日期，now 的具体时刻不应影响天数。
      const days = Math.floor((nowMs - thenMs) / DAY_MS);
      if (days > thresholds[type]) {
        entries.push({
          dir,
          file,
          name: frontmatter.name ?? file.replace(/\.md$/i, ''),
          type,
          as_of: asOf,
          days,
        });
      }
    }
  }

  // 最过时的排前面，同天数按路径排序，保证输出稳定。
  entries.sort(
    (a, b) =>
      b.days - a.days ||
      a.dir.localeCompare(b.dir) ||
      a.file.localeCompare(b.file),
  );
  return entries;
}
