import { readdirSync, statSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';

// 与 Claude Code 上游一致：路径转义后超过 200 字符会截断并追加 36 进制哈希。
const ENCODE_MAX = 200;

function hash36(value) {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) {
    h = ((h << 5) - h + value.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

// Claude Code 的 projects 目录以「路径转义」命名：D:\projects\x -> D--projects-x
// 用 normalize 而非 resolve：编码结果不应依赖 process.cwd()，也不应把相对路径扩展成绝对路径。
export function encodeProjectPath(absPath) {
  const normalized = normalize(absPath);
  const encoded = normalized.replace(/[^A-Za-z0-9]/g, '-');
  if (encoded.length <= ENCODE_MAX) return encoded;
  return `${encoded.slice(0, ENCODE_MAX)}-${hash36(absPath)}`;
}

export function defaultProjectsRoot() {
  return process.env.CLAUDE_PROJECTS_DIR ?? join(homedir(), '.claude', 'projects');
}

export function projectMemoryDir(cwd, projectsRoot = defaultProjectsRoot()) {
  if (cwd == null) {
    throw new TypeError('projectMemoryDir: cwd 不能为空，请传入项目路径');
  }
  const root = projectsRoot ?? defaultProjectsRoot();
  return join(root, encodeProjectPath(cwd), 'memory');
}

// 历史位置。Claude Code 不读这里（它只加载 ~/.claude/projects/<项目>/memory/ 和
// ~/.claude/rules/），promote 已改写到 userRulesDir。保留这个函数是为了：
// 1) recall 仍能搜到迁移前留下的旧记忆；2) migrate 有明确的源目录。
// 注意 ~/.claude/memory/personal 在 Claude Code 内部另有用途（账号级 memory store，
// 需要登录与额外配置才启用），不能把自定义内容放在那里指望被加载。
export function personalMemoryDir(homeDir = homedir()) {
  const home = homeDir ?? homedir();
  return join(home, '.claude', 'memory', 'personal');
}

// 用户级规则目录：Claude Code 每次会话都会把 ~/.claude/rules/*.md 加载进上下文，
// 是所有项目共享偏好的唯一官方落点。规则文件没有 memory frontmatter，
// 即使写了也会在加载时被剥掉，所以迁移与 promote 都应写成纯正文。
export function userRulesDir(homeDir = homedir()) {
  const home = homeDir ?? homedir();
  return join(home, '.claude', 'rules');
}

// 目录存在且至少有一个 .md 文件才算「有内容」；recall 也用它判断 personal 是否要纳入默认范围。
// 扩展名比较统一 lower-case，与 search.mjs 一致（Windows 上 NOTE.MD 也应算 markdown）。
export function hasMemoryContent(dir) {
  try {
    if (!statSync(dir).isDirectory()) return false;
    return readdirSync(dir).some((f) => f.toLowerCase().endsWith('.md'));
  } catch {
    return false;
  }
}

export function listProjectMemoryDirs(projectsRoot = defaultProjectsRoot()) {
  const root = projectsRoot ?? defaultProjectsRoot();
  try {
    if (!statSync(root).isDirectory()) return [];
    return readdirSync(root)
      .map((name) => join(root, name, 'memory'))
      .filter((dir) => hasMemoryContent(dir));
  } catch {
    return [];
  }
}

export function resolveScope({
  scope = 'project',
  cwd = process.cwd(),
  memoryDir,
  homeDir,
  projectsRoot,
} = {}) {
  if (memoryDir) {
    return { dirs: [resolve(memoryDir)], kind: 'explicit' };
  }
  const root = projectsRoot ?? defaultProjectsRoot();
  if (scope === 'all') {
    const dirs = listProjectMemoryDirs(root);
    const personal = personalMemoryDir(homeDir);
    if (hasMemoryContent(personal)) dirs.push(personal);
    return { dirs, kind: 'all' };
  }
  if (scope === 'user') {
    const personal = personalMemoryDir(homeDir);
    return { dirs: hasMemoryContent(personal) ? [personal] : [], kind: 'user' };
  }
  const dir = projectMemoryDir(cwd, root);
  // memory 目录不存在时静默跳过（新项目常见）。
  return { dirs: hasMemoryContent(dir) ? [dir] : [], kind: 'project' };
}
