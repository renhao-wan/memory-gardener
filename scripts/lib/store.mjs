import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

// Claude Code 的 projects 目录以「路径转义」命名：D:\projects\x -> D--projects-x
export function encodeProjectPath(absPath) {
  return resolve(absPath).replace(/[^A-Za-z0-9]/g, '-');
}

export function defaultProjectsRoot() {
  return process.env.CLAUDE_PROJECTS_DIR ?? join(homedir(), '.claude', 'projects');
}

export function projectMemoryDir(cwd, projectsRoot = defaultProjectsRoot()) {
  return join(projectsRoot, encodeProjectPath(cwd), 'memory');
}

export function personalMemoryDir(homeDir = homedir()) {
  return join(homeDir, '.claude', 'memory', 'personal');
}

function hasContent(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
  return readdirSync(dir).some((f) => f.endsWith('.md'));
}

export function listProjectMemoryDirs(projectsRoot = defaultProjectsRoot()) {
  if (!existsSync(projectsRoot)) return [];
  return readdirSync(projectsRoot)
    .map((name) => join(projectsRoot, name, 'memory'))
    .filter(hasContent);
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
    if (hasContent(personal)) dirs.push(personal);
    return { dirs, kind: 'all' };
  }
  if (scope === 'user') {
    const personal = personalMemoryDir(homeDir);
    return { dirs: hasContent(personal) ? [personal] : [], kind: 'user' };
  }
  return { dirs: [projectMemoryDir(cwd, root)], kind: 'project' };
}
