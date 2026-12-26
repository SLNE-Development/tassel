import type { GitFileStatus, ProjectEntry, RepoStatus } from '../../bridge/projects';
import { normalisePath } from '../../core/modelFiles';

// Pure helpers of the Projects panel: paths inside a project, file kinds and the visible tree rows.

/** What a file in a project is, by extension. */
export type FileKind = 'tessel' | 'model' | 'image' | 'mesh' | 'data';

const kinds: Record<string, FileKind> = {
  tessel: 'tessel',
  json: 'model',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  glb: 'mesh',
  gltf: 'mesh',
  obj: 'mesh',
  stl: 'mesh',
  ply: 'mesh',
  fbx: 'mesh',
};

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function fileKind(name: string): FileKind {
  return kinds[extensionOf(name)] ?? 'data';
}

/** File name without its extension. */
export function stemOf(name: string): string {
  const base = name.split('/').pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** Folder of a relative path ('' for the project folder itself). */
export function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/** `dir/name`, or `name` at the top. */
export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** The absolute path of a project file, with the separator the project folder uses. */
export function absolutePath(root: string, relative: string): string {
  const separator = root.includes('\\') ? '\\' : '/';
  const trimmed = root.replace(/[\\/]+$/, '');
  return relative ? `${trimmed}${separator}${relative.split('/').join(separator)}` : trimmed;
}

/** Drive and share paths ignore letter case. */
const caseless = (normalised: string) => /^([a-zA-Z]:|\/\/)/.test(normalised);

/** `relative` if the absolute `path` lies inside the project folder `root`, otherwise null; however both are spelled. */
export function relativeTo(root: string, path: string): string | null {
  const prefix = `${normalisePath(root).replace(/\/$/, '')}/`;
  const full = normalisePath(path);
  const inside = caseless(prefix) ? full.toLowerCase().startsWith(prefix.toLowerCase()) : full.startsWith(prefix);
  return inside && full.length > prefix.length ? full.slice(prefix.length) : null;
}

/** Whether two absolute paths name the same file. */
export function samePath(a: string, b: string): boolean {
  const key = (path: string) => {
    const normalised = normalisePath(path);
    return caseless(normalised) ? normalised.toLowerCase() : normalised;
  };
  return key(a) === key(b);
}

/** Adds `.extension` unless the name already ends with it. */
export function withExtension(name: string, extension: string): string {
  return name.toLowerCase().endsWith(`.${extension}`) ? name : `${name}.${extension}`;
}

/** Characters that no platform allows in a file name; checked before asking the desktop side. */
export function nameProblem(name: string): 'empty' | 'invalid' | null {
  const trimmed = name.trim();
  if (!trimmed) return 'empty';
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(trimmed) || trimmed === '.' || trimmed === '..' || trimmed.endsWith('.')) return 'invalid';
  return null;
}

/** A folder name for a cloned repository: the repository name. */
export function folderForRepo(fullName: string): string {
  return fullName.split('/').pop() ?? fullName;
}

/**
 * The loaded folders with the git status of each entry. A folder shows what changed inside it: the
 * common status of those changes, or `modified` if they differ (as `git::status_map` in the backend).
 */
export function withGitStatus(entries: Record<string, ProjectEntry[]>, files: RepoStatus['files']): Record<string, ProjectEntry[]> {
  const marks = new Map<string, GitFileStatus>();
  for (const { path, status } of files) {
    for (let folder = parentOf(path); folder; folder = parentOf(folder)) {
      marks.set(folder, (marks.get(folder) ?? status) === status ? status : 'modified');
    }
    marks.set(path, status);
  }
  return Object.fromEntries(Object.entries(entries).map(([dir, list]) => [dir, list.map((entry) => ({ ...entry, git: marks.get(entry.path) }))]));
}

/**
 * The files a commit takes: the listed ones that are ticked, or without `ticked` those to tick by
 * default. Files in conflict never count: they hold conflict markers or only one side. A repository
 * inside the project (its path ends with a slash) would become a link without its files, so it is only
 * taken when the user ticks it.
 */
export function filesForCommit(files: RepoStatus['files'], ticked?: ReadonlySet<string>): string[] {
  const taken = (path: string) => (ticked ? ticked.has(path) : !path.endsWith('/'));
  return files.filter((file) => file.status !== 'conflicted' && taken(file.path)).map((file) => file.path);
}

export interface TreeRow {
  entry: ProjectEntry;
  depth: number;
  expanded: boolean;
}

/** The rows the tree shows: the top-level entries and, below every expanded folder, its loaded entries. */
export function treeRows(entries: Record<string, ProjectEntry[]>, expanded: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (dir: string, depth: number) => {
    for (const entry of entries[dir] ?? []) {
      const open = entry.kind === 'dir' && expanded.has(entry.path);
      rows.push({ entry, depth, expanded: open });
      if (open) walk(entry.path, depth + 1);
    }
  };
  walk('', 0);
  return rows;
}

/** The paths of a renamed entry and of everything below it, mapped to their new place. */
export function movedPath(path: string, from: string, to: string): string {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path;
}
