import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { create } from 'zustand';
import { execute, selectActiveDoc, useApp } from '../../app/store';
import { own, withDoc } from '../../core/state';
import type { Doc } from '../../core/types';
import { gitApi, githubApi, isFileExists, projectsApi, type GitHubAccount, type ProjectEntry, type ProjectInfo, type PullResult, type RepoStatus } from '../../bridge/projects';
import { diskTime, rememberDiskTime, rememberFileTime } from '../../bridge/fileTimes';
import { openOrActivate } from '../../bridge/openFile';
import { noteRecentFile } from '../../bridge/recentFiles';
import { confirmSaveOver } from '../../bridge/saveGuard';
import type { LibrarySaveReport } from '../../bridge/files';
import { getT } from '../../i18n';
import { notifyNotWritten, notifySavedResult } from '../library/libraryNotices';
import { notifyError, notifyInfo, notifySuccess, toastManager } from '../toast';
import { absolutePath, extensionOf, fileKind, joinPath, movedPath, parentOf, relativeTo, samePath, stemOf, withExtension, withGitStatus } from './projectModel';

/** A dialog of the Projects panel that asks for a name. */
export type NamePrompt =
  | { kind: 'newFolder'; dir: string }
  | { kind: 'rename'; path: string; isDir: boolean }
  | { kind: 'saveInto'; dir: string };

/** The git operations that rewrite project files. */
type RewriteAction = { kind: 'pull' } | { kind: 'branch'; branch: string };

/** A project as far as git and the open documents are concerned; it need not be the one the panel shows. */
type ProjectRef = Pick<ProjectInfo, 'id' | 'path'>;

interface DocRef {
  id: string;
  name: string;
}

/** What following the files did to the open documents: reloaded ones have a new id. */
export interface OpenDocChanges {
  reloaded: (DocRef & { previousId: string })[];
  detached: DocRef[];
}

export interface ProjectsState {
  panelOpen: boolean;
  projects: ProjectInfo[];
  activeId: string | null;
  /** Loaded folders of the active project by relative path ('' is the project folder). */
  entries: Record<string, ProjectEntry[]>;
  expanded: ReadonlySet<string>;
  /** Selected tree entry (relative path). */
  selected: string | null;
  status: RepoStatus | null;
  /** The git or GitHub operation running right now, for spinners and disabled buttons. */
  busy: 'pull' | 'push' | 'commit' | 'branch' | 'clone' | 'refresh' | null;
  account: GitHubAccount | null;
  /** Why the last attempt to load the account failed. */
  accountError: string | null;
  githubOpen: boolean;
  commitOpen: boolean;
  branchOpen: boolean;
  prompt: NamePrompt | null;
  /** Entry waiting for the "move to trash" confirmation. */
  trashPath: string | null;
  /** A save into the project waiting for the confirmation to replace the file that is there. */
  replace: { projectId: string; docId: string; path: string } | null;
  /** A pull or branch switch waiting for the confirmation to go on although documents are unsaved. */
  unsaved: { projectId: string; names: string[]; action: RewriteAction } | null;
}

const PANEL_KEY = 'tessel.projects.open';
const ACTIVE_KEY = 'tessel.projects.active';

function stored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    // Remembering the panel state is a convenience only.
  }
}

export const useProjects = create<ProjectsState>(() => ({
  panelOpen: stored(PANEL_KEY) === '1',
  projects: [],
  activeId: stored(ACTIVE_KEY),
  entries: {},
  expanded: new Set<string>(),
  selected: null,
  status: null,
  busy: null,
  account: null,
  accountError: null,
  githubOpen: false,
  commitOpen: false,
  branchOpen: false,
  prompt: null,
  trashPath: null,
  replace: null,
  unsaved: null,
}));

const get = useProjects.getState;
const set = useProjects.setState;

export function activeProject(): ProjectInfo | null {
  const { projects, activeId } = get();
  return projects.find((p) => p.id === activeId) ?? null;
}

function requireProject(): ProjectInfo {
  const project = activeProject();
  if (!project) throw new Error(getT().projects.noProject);
  return project;
}

export function setPanelOpen(open: boolean): void {
  set({ panelOpen: open });
  store(PANEL_KEY, open ? '1' : '0');
  if (open) void loadProjects();
}

export function togglePanel(): void {
  setPanelOpen(!get().panelOpen);
}

/** Reloads the project list (and the active project's tree). */
export async function loadProjects(): Promise<void> {
  if (!isTauri()) return;
  try {
    const projects = await projectsApi.list();
    const activeId = projects.some((p) => p.id === get().activeId) ? get().activeId : (projects[0]?.id ?? null);
    set({ projects });
    if (activeId !== get().activeId || Object.keys(get().entries).length === 0) await selectProject(activeId);
    else await refreshTree();
  } catch (error) {
    notifyError(error);
  }
}

export async function selectProject(id: string | null): Promise<void> {
  set({ activeId: id, entries: {}, expanded: new Set(), selected: null, status: null });
  store(ACTIVE_KEY, id);
  await refreshTree();
}

/** Reloads every loaded folder and the git status of the active project. */
export async function refreshTree(): Promise<void> {
  const project = activeProject();
  if (!project || !project.exists) return;
  const dirs = ['', ...get().expanded];
  try {
    // One status scan for the whole tree, however many folders are open.
    const [loaded, status] = await Promise.all([
      Promise.all(dirs.map(async (dir) => [dir, await projectsApi.listDir(project.id, dir).catch(() => null)] as const)),
      gitApi.status(project.id).catch(() => null),
    ]);
    const entries: Record<string, ProjectEntry[]> = {};
    const expanded = new Set(get().expanded);
    for (const [dir, list] of loaded) {
      if (list) entries[dir] = list;
      else expanded.delete(dir);
    }
    if (activeProject()?.id !== project.id) return;
    // Folders opened while this was loading keep the listing they got then.
    for (const dir of expanded) if (!dirs.includes(dir)) entries[dir] = get().entries[dir] ?? [];
    set({
      entries: withGitStatus(entries, status?.files ?? []),
      expanded,
      status,
      projects: get().projects.map((p) => (p.id === project.id ? { ...p, branch: status?.branch ?? null, isRepo: status?.isRepo ?? false } : p)),
    });
  } catch (error) {
    notifyError(error);
  }
}

export async function toggleDir(path: string): Promise<void> {
  const project = activeProject();
  if (!project) return;
  if (get().expanded.has(path)) {
    const expanded = new Set(get().expanded);
    expanded.delete(path);
    set({ expanded });
    return;
  }
  try {
    const list = await projectsApi.listDir(project.id, path);
    if (activeProject()?.id !== project.id) return;
    // Built only now: other folders may have been opened or closed while this one was loading.
    const expanded = new Set(get().expanded).add(path);
    set({ expanded, entries: { ...get().entries, ...withGitStatus({ [path]: list }, get().status?.files ?? []) } });
  } catch (error) {
    notifyError(error);
  }
}

/** Asks for a folder and registers it as a project. */
export async function addProjectFolder(): Promise<void> {
  const path = await open({ directory: true, multiple: false, title: getT().projects.chooseFolder });
  if (!path) return;
  try {
    const project = await projectsApi.add(path);
    set({ projects: [...get().projects.filter((p) => p.id !== project.id), project] });
    await selectProject(project.id);
  } catch (error) {
    notifyError(error);
  }
}

/** Forgets the project; the folder stays on disk. */
export async function removeProject(id: string): Promise<void> {
  try {
    await projectsApi.remove(id);
    const projects = get().projects.filter((p) => p.id !== id);
    set({ projects });
    if (get().activeId === id) await selectProject(projects[0]?.id ?? null);
  } catch (error) {
    notifyError(error);
  }
}

/** Projects registered after a clone show up and become the active one. */
export async function adoptProject(project: ProjectInfo & { lfs?: boolean }): Promise<void> {
  // Stays until dismissed: the images and models here cannot be opened.
  if (project.lfs) toastManager.add({ type: 'info', title: getT().projects.lfsTitle, description: getT().projects.lfsText, timeout: 0 });
  set({ projects: [...get().projects.filter((p) => p.id !== project.id), project], panelOpen: true });
  store(PANEL_KEY, '1');
  await selectProject(project.id);
}

// ---- opening files -------------------------------------------------------------------------------

/**
 * Opens a project file of a kind Tessel has no built-in handling for (e.g. a Minecraft model .json).
 * Other modes register themselves here; the handler gets the project, the relative path and the text
 * or base64 reader. Returning false means "not mine", so the next handler (or the fallback) runs.
 */
export type ProjectFileOpener = (file: { project: ProjectInfo; path: string; absolutePath: string; readText(): Promise<string> }) => Promise<boolean> | boolean;

const openers = new Map<string, ProjectFileOpener[]>();

export function registerProjectFileOpener(extension: string, opener: ProjectFileOpener): () => void {
  const key = extension.toLowerCase().replace(/^\./, '');
  openers.set(key, [...(openers.get(key) ?? []), opener]);
  return () => openers.set(key, (openers.get(key) ?? []).filter((o) => o !== opener));
}

const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' } as const;

async function imageSize(base64: string, mimeType: string): Promise<{ width: number; height: number }> {
  const blob = await (await fetch(`data:${mimeType};base64,${base64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

/** Double-click on a file: documents open in a tab, images become textures, 3D files are imported. */
export async function openEntry(path: string): Promise<void> {
  const project = requireProject();
  const t = getT();
  const file = absolutePath(project.path, path);
  const name = path.split('/').pop() ?? path;
  try {
    for (const opener of openers.get(extensionOf(name)) ?? []) {
      if (await opener({ project, path, absolutePath: file, readText: () => projectsApi.readText(project.id, path) })) return;
    }
    switch (fileKind(name)) {
      case 'tessel': {
        await openOrActivate(file, () => projectsApi.readText(project.id, path), { name: stemOf(name) });
        return;
      }
      case 'image': {
        const mimeType = imageTypes[extensionOf(name) as keyof typeof imageTypes];
        const data = await projectsApi.readBinary(project.id, path);
        const { width, height } = await imageSize(data, mimeType);
        await execute('texture.add', { name: stemOf(name), mimeType, data, width, height });
        notifySuccess(t.projects.textureAdded, name);
        return;
      }
      case 'mesh': {
        const format = extensionOf(name);
        const base64 = await projectsApi.readBinary(project.id, path);
        const result = (await execute('import.file', { format, name, base64 })) as { objects: unknown[] };
        notifySuccess(t.files.imported, t.files.importedObjects(result.objects.length));
        return;
      }
      default:
        break;
    }
    notifyInfo(t.projects.noOpener(name), t.projects.noOpenerHint);
  } catch (error) {
    notifyError(error);
  }
}

// ---- file operations -----------------------------------------------------------------------------

/** The folder new things go into: the selected folder, or the folder of the selected file. */
export function targetDir(): string {
  const { selected, entries } = get();
  if (!selected) return '';
  const entry = Object.values(entries).flat().find((e) => e.path === selected);
  return entry?.kind === 'dir' ? entry.path : parentOf(selected);
}

export async function createFolder(dir: string, name: string): Promise<void> {
  const project = requireProject();
  const path = joinPath(dir, name.trim());
  try {
    await projectsApi.createDir(project.id, path);
    if (dir && !get().expanded.has(dir)) await toggleDir(dir);
    set({ selected: path });
    await refreshTree();
  } catch (error) {
    notifyError(error);
  }
}

/**
 * Points an open document at another file without saving it: only path and name change, `dirty` stays.
 * Not a command (those are MCP tools), and not `document.mark_saved`, which also writes linked textures.
 */
function relocateDoc(id: string, filePath: string, name: string): void {
  useApp.setState((app) => {
    const doc = own(app.docs, id);
    return doc ? withDoc(app, { ...doc, filePath, name }) : app;
  });
}

/** Cuts an open document loose from its file: what it holds is saved nowhere now, so it counts as unsaved. */
function detachDoc(id: string): void {
  useApp.setState((app) => {
    const doc = own(app.docs, id);
    return doc ? withDoc(app, { ...doc, filePath: null, dirty: true }) : app;
  });
}

/** Stays until dismissed: the user has to know before saving. */
function notifyDetached(description: string): void {
  toastManager.add({ type: 'info', title: getT().projects.unlinkedTitle, description, timeout: 0 });
}

export async function renameEntry(from: string, newName: string, isDir: boolean): Promise<void> {
  const project = requireProject();
  const extension = extensionOf(from);
  const name = !isDir && extension && !extensionOf(newName) ? withExtension(newName.trim(), extension) : newName.trim();
  const to = joinPath(parentOf(from), name);
  if (to === from) return;
  try {
    await projectsApi.move(project.id, from, to);
    // Open documents that lived there follow the move.
    for (const doc of Object.values(useApp.getState().docs)) {
      const relative = doc.filePath ? relativeTo(project.path, doc.filePath) : null;
      if (relative === null) continue;
      const moved = movedPath(relative, from, to);
      if (moved === relative) continue;
      relocateDoc(doc.id, absolutePath(project.path, moved), stemOf(moved));
    }
    const expanded = new Set([...get().expanded].map((p) => movedPath(p, from, to)));
    set({ expanded, selected: to });
    await refreshTree();
  } catch (error) {
    notifyError(error);
  }
}

export async function trashEntry(path: string): Promise<void> {
  const project = requireProject();
  try {
    await projectsApi.trash(project.id, path);
    set({ selected: null });
    await refreshTree();
    notifySuccess(getT().projects.trashed, path.split('/').pop());
  } catch (error) {
    notifyError(error);
  }
}

/**
 * Writes the active document as `dir/name.tessel` into the active project; it then belongs to that file.
 * If another file is there already, nothing is written yet: `replace` asks the user first.
 */
export async function saveIntoProject(dir: string, name: string): Promise<boolean> {
  const project = requireProject();
  const path = joinPath(dir, withExtension(name.trim(), 'tessel'));
  const current = selectActiveDoc(useApp.getState());
  const ownFile = current.filePath !== null && relativeTo(project.path, current.filePath) === path;
  if (ownFile) {
    // Written over its own file: changed on disk since the document read or wrote it?
    const choice = await confirmSaveOver(current.id, current.filePath!);
    if (choice === 'cancel') return false;
    if (choice === 'saveAs') {
      set({ prompt: { kind: 'saveInto', dir: parentOf(path) } });
      return false;
    }
  }
  return writeDocument(project, current.id, path, ownFile);
}

/** The user agreed to replace the file: writes the document they were asked about. */
export async function confirmReplace(): Promise<void> {
  const request = get().replace;
  set({ replace: null });
  const project = get().projects.find((p) => p.id === request?.projectId);
  if (request && project) await writeDocument(project, request.docId, request.path, true);
}

/** Other tabs of a file that was just written hold its old content: saving one of them must not undo the write. */
export function detachReplaced(filePaths: string[], writerId: string): DocRef[] {
  const others = Object.values(useApp.getState().docs).filter(
    ({ id, filePath }) => id !== writerId && filePath !== null && filePaths.some((written) => samePath(filePath, written)),
  );
  for (const other of others) detachDoc(other.id);
  if (others.length > 0) notifyDetached(getT().projects.replacedText(others.map((o) => o.name)));
  return others.map(({ id, name }) => ({ id, name }));
}

async function writeDocument(project: ProjectInfo, docId: string, path: string, overwrite: boolean): Promise<boolean> {
  try {
    const doc = (await execute('document.serialize', { id: docId })) as { id: string; json: string; revision: string };
    let filePath: string;
    try {
      assertNotRewriting([absolutePath(project.path, path)]);
      filePath = await projectsApi.writeText(project.id, path, doc.json, overwrite);
    } catch (error) {
      if (!isFileExists(error)) throw error;
      set({ replace: { projectId: project.id, docId, path } });
      return false;
    }
    detachReplaced([filePath], doc.id);
    await rememberDiskTime(doc.id, filePath);
    const marked = (await execute('document.mark_saved', { id: doc.id, filePath, name: stemOf(path), revision: doc.revision })) as { library?: LibrarySaveReport };
    noteRecentFile(filePath);
    // Like Ctrl+S: the linked textures that were skipped or failed are named, not hidden behind "saved".
    if (marked.library?.skipped?.length) notifyNotWritten(doc.id, marked.library);
    const dir = parentOf(path);
    if (dir && !get().expanded.has(dir)) await toggleDir(dir);
    set({ selected: path });
    await refreshTree();
    notifySavedResult(useApp.getState().docs[doc.id], marked.library?.failed ?? [], path);
    return true;
  } catch (error) {
    notifyError(error);
    return false;
  }
}

// ---- git -----------------------------------------------------------------------------------------

/** Marks git as busy while `run` works, shows its error and reloads the tree afterwards. */
async function holdingGit<T>(busy: NonNullable<ProjectsState['busy']>, run: () => Promise<T>): Promise<T> {
  set({ busy });
  try {
    return await run();
  } catch (error) {
    notifyError(error);
    throw error;
  } finally {
    set({ busy: null });
    await refreshTree();
  }
}

async function gitOperation<T>(busy: NonNullable<ProjectsState['busy']>, run: (project: ProjectInfo) => Promise<T>): Promise<T | null> {
  const project = requireProject();
  if (get().busy) return null;
  return holdingGit(busy, () => run(project)).catch(() => null);
}

/** Open documents of the project with unsaved changes: committing or pulling would miss or clash with them. */
export function dirtyProjectDocs(project: Pick<ProjectInfo, 'path'> | null = activeProject()): string[] {
  if (!project) return [];
  return projectDocs(project)
    .filter(({ doc }) => doc.dirty)
    .map(({ doc }) => doc.name);
}

export async function pull(): Promise<void> {
  if (!askAboutUnsaved({ kind: 'pull' })) await runPull();
}

export async function switchBranch(branch: string): Promise<void> {
  if (!askAboutUnsaved({ kind: 'branch', branch })) await runSwitchBranch(branch);
}

/** With unsaved project documents the user decides first; true if the operation waits for that. */
function askAboutUnsaved(action: RewriteAction): boolean {
  const project = requireProject();
  const names = dirtyProjectDocs(project);
  if (get().busy || names.length === 0) return false;
  set({ unsaved: { projectId: project.id, names, action } });
  return true;
}

/** The user wants the pull or branch switch although documents are unsaved. */
export async function continueGit(): Promise<void> {
  const request = get().unsaved;
  set({ unsaved: null });
  if (!request || activeProject()?.id !== request.projectId) return;
  if (request.action.kind === 'pull') await runPull();
  else await runSwitchBranch(request.action.branch);
}

/**
 * The download runs before `rewriting` is set: saving into the project stays possible while it runs (and if it
 * stalls). Saving meanwhile is safe, the checkout of the apply step refuses to overwrite a changed file.
 */
async function pullFiles(project: ProjectRef, changes?: OpenDocChanges): Promise<PullResult> {
  const branch = await gitApi.fetch(project.id);
  return rewritingFiles(project, () => gitApi.pullApply(project.id, branch), (pulled) => pulled.result !== 'up-to-date', changes);
}

function switchFiles(project: ProjectRef, branch: string, changes?: OpenDocChanges): Promise<string> {
  return rewritingFiles(project, () => gitApi.switchBranch(project.id, branch), () => true, changes);
}

const notifyPulled = (result: PullResult) => notifySuccess(getT().projects.pulled[result.result], result.branch);
const notifySwitched = (branch: string) => notifySuccess(getT().projects.switched, branch);

async function runPull(): Promise<void> {
  const result = await gitOperation('pull', (project) => pullFiles(project));
  if (result) notifyPulled(result);
}

async function runSwitchBranch(branch: string): Promise<void> {
  const switched = await gitOperation('branch', (project) => switchFiles(project, branch));
  if (switched) notifySwitched(switched);
}

// ---- AI clients ------------------------------------------------------------------------------------
// The backend's MCP tools come here (see bridge/mcp.ts), so that they treat open documents like the panel.

const listed = (docs: DocRef[]) => docs.map((doc) => `${doc.name} (${doc.id})`).join(', ');

/** git_pull and git_switch_branch. Without `continueWithUnsaved` unsaved documents stop the operation. */
export async function agentGit({
  project,
  action,
  branch = '',
  continueWithUnsaved = false,
}: {
  project: ProjectRef & { name: string };
  action: RewriteAction['kind'];
  branch?: string;
  continueWithUnsaved?: boolean;
}): Promise<{ result: PullResult | string; documents: OpenDocChanges }> {
  // Nothing is awaited between these checks and `busy`: no other operation gets in between.
  if (get().busy) throw new Error('Nothing was changed: another git operation is running in Tessel. Try again when it has finished.');
  const unsaved = projectDocs(project).flatMap(({ doc }) => (doc.dirty ? [doc] : []));
  if (unsaved.length > 0 && !continueWithUnsaved) {
    throw new Error(
      `Nothing was changed: open documents of the project "${project.name}" have unsaved changes: ${listed(unsaved)}. ` +
        'Save them first (file_save with documentId), or pass continueWithUnsaved: true. Then an unsaved document whose ' +
        'file changes is detached from it and stays open with its changes.' +
        (unsaved.some((doc) => extensionOf(doc.filePath!) !== 'tessel')
          ? ' file_save only writes .tessel files: a Minecraft model (.json) is written with file_export to its own path ' +
            'and still counts as unsaved afterwards, so it needs continueWithUnsaved: true.'
          : ''),
    );
  }
  const documents: OpenDocChanges = { reloaded: [], detached: [] };
  try {
    if (action === 'pull') {
      const result = await holdingGit('pull', () => pullFiles(project, documents));
      notifyPulled(result);
      return { result, documents };
    }
    const result = await holdingGit('branch', () => switchFiles(project, branch, documents));
    notifySwitched(result);
    return { result, documents };
  } catch (error) {
    // Files may have been written before the failure: the client has to hear about its documents.
    const notes = [error instanceof Error ? error.message : String(error)];
    if (documents.detached.length > 0) notes.push(`Detached from their files and kept open as unsaved: ${listed(documents.detached)}.`);
    if (documents.reloaded.length > 0) notes.push(`Reloaded with new ids: ${listed(documents.reloaded)}.`);
    throw new Error(notes.join(' '));
  }
}

/** A file tool is about to write these files. */
export function agentBeforeWrite({ paths }: { paths: string[] }): Record<string, never> {
  if (rewrites(paths)) {
    throw new Error('Nothing was written: a pull or branch switch is running in this project. Try again when it has finished (see git_status).');
  }
  return {};
}

/** A file tool has written these files: other open tabs of them are detached, like after a save in the panel. */
export function agentFilesReplaced({ paths, writerId }: { paths: string[]; writerId?: string }): { detached: DocRef[] } {
  return { detached: detachReplaced(paths, writerId ?? useApp.getState().activeDocId) };
}

export async function push(): Promise<void> {
  const branch = await gitOperation('push', (project) => gitApi.push(project.id));
  if (branch) notifySuccess(getT().projects.pushed, branch);
}

/** Commits exactly these files, so that nothing the user has not seen in the list gets in. */
export async function commit(message: string, files: string[], andPush: boolean): Promise<boolean> {
  const result = await gitOperation('commit', (project) => gitApi.commit(project.id, message, files));
  if (!result) return false;
  notifySuccess(getT().projects.committed(result.files), message.split('\n')[0]);
  if (andPush) await push();
  return true;
}

/** Open documents that have a file inside the project. */
function projectDocs(project: Pick<ProjectInfo, 'path'>): { doc: Doc; relative: string }[] {
  return Object.values(useApp.getState().docs).flatMap((doc) => {
    const relative = doc.filePath ? relativeTo(project.path, doc.filePath) : null;
    return relative === null ? [] : [{ doc, relative }];
  });
}

/** What is on disk for each open document, by relative path; null where the file cannot be read. */
async function readOpenFiles(project: ProjectRef): Promise<Map<string, string | null>> {
  const read = async ({ relative }: { relative: string }) => [relative, await projectsApi.readText(project.id, relative).catch(() => null)] as const;
  return new Map(await Promise.all(projectDocs(project).map(read)));
}

/** The folder of the project whose files a pull or branch switch is rewriting right now. */
let rewriting: string | null = null;

const rewrites = (paths: string[]) => paths.some((path) => rewriting !== null && relativeTo(rewriting, path) !== null);

/**
 * Throws while one of these files may be replaced by a pull or branch switch: saving an open document then,
 * before it was followed, would overwrite the new version.
 */
export function assertNotRewriting(paths: string[]): void {
  if (rewrites(paths)) throw new Error(getT().projects.rewriting);
}

/**
 * Runs a git operation that may rewrite project files and brings the open documents in line with the
 * disk afterwards, also after a failure: that can happen when files are already written.
 */
async function rewritingFiles<T>(
  project: ProjectRef,
  run: () => Promise<T>,
  rewrote: (result: T) => boolean,
  changes: OpenDocChanges = { reloaded: [], detached: [] },
): Promise<T> {
  const before = await readOpenFiles(project);
  let reloadAll = false;
  rewriting = project.path;
  try {
    const result = await run();
    reloadAll = rewrote(result);
    return result;
  } finally {
    await followFiles(project, before, reloadAll, changes).finally(() => (rewriting = null));
  }
}

/** Closes a document, unless it has unsaved changes by the time the command runs or is gone already. */
const closeSaved = (id: string) =>
  execute('document.close', { id, onlySaved: true }).then(
    () => true,
    () => false,
  );

/**
 * An unsaved document whose file changed or is gone is cut loose from it, so that the next save asks
 * for a path instead of overwriting the new version. Documents without unsaved changes are closed and
 * opened again from their file (all of them with `reloadAll`, otherwise those whose file changed);
 * one whose changed file cannot be opened that way is cut loose as well.
 */
async function followFiles(project: ProjectRef, before: Map<string, string | null>, reloadAll: boolean, changes: OpenDocChanges): Promise<void> {
  // The times come before the texts: a change in between then shows up as changed, never as unchanged.
  const times = new Map(await Promise.all(projectDocs(project).map(async ({ doc }) => [doc.filePath!, await diskTime(doc.filePath!)] as const)));
  const after = await readOpenFiles(project);
  // A file that could not be read before counts as changed.
  const changed = (relative: string) => typeof before.get(relative) !== 'string' || before.get(relative) !== after.get(relative);
  const unlink = ({ id, name }: Doc) => {
    detachDoc(id);
    changes.detached.push({ id, name });
  };
  // Unsaved documents first and without waiting in between, so none of them can be saved meanwhile.
  for (const { doc, relative } of projectDocs(project)) if (doc.dirty && changed(relative)) unlink(doc);

  for (const { doc: { id }, relative } of projectDocs(project)) {
    const doc = useApp.getState().docs[id];
    const json = after.get(relative);
    if (!doc) continue;
    if (doc.dirty) {
      if (changed(relative)) unlink(doc);
      continue;
    }
    // A file that is gone on this branch: the document stays open as it is.
    if (typeof json !== 'string' || !(reloadAll || changed(relative))) continue;
    // Only .tessel projects can be loaded again; Minecraft files and the like are not.
    if (extensionOf(relative) !== 'tessel') {
      if (changed(relative)) unlink(doc);
      continue;
    }
    try {
      const wasActive = useApp.getState().activeDocId === id;
      const fresh = (await execute('document.load', { json, filePath: doc.filePath, name: doc.name, activate: wasActive })) as { id: string };
      // The reloaded document starts from the file as it is now.
      rememberFileTime(fresh.id, doc.filePath!, times.get(doc.filePath!) ?? null);
      // Edits may have arrived while loading, or still be queued: those are never closed away.
      const { locked } = useApp.getState().docs[id] ?? {};
      if (await closeSaved(id)) {
        // An agent's lock stays with the document.
        if (locked) useApp.setState((s) => (own(s.docs, fresh.id) ? withDoc(s, { ...s.docs[fresh.id]!, locked }) : s));
        changes.reloaded.push({ previousId: id, id: fresh.id, name: doc.name });
      } else {
        const old = useApp.getState().docs[id];
        if (old && changed(relative)) unlink(old);
        else {
          await closeSaved(fresh.id);
          if (old && wasActive) await execute('document.switch', { id });
        }
      }
    } catch {
      // Not a readable document any more.
      const old = useApp.getState().docs[id];
      if (old && changed(relative)) unlink(old);
    }
  }

  if (changes.detached.length > 0) notifyDetached(getT().projects.unlinkedText(changes.detached.map((doc) => doc.name)));
}

// ---- GitHub --------------------------------------------------------------------------------------

/** Numbers the account loads: the panel and the dialog may start one while another is running. */
let accountLoad = 0;

export async function loadAccount(): Promise<GitHubAccount | null> {
  if (!isTauri()) return null;
  const mine = ++accountLoad;
  set({ accountError: null });
  try {
    const account = await githubApi.account();
    if (mine === accountLoad) set({ account, accountError: null });
    return account;
  } catch (error) {
    if (mine === accountLoad) set({ account: null, accountError: String(error) });
    return null;
  }
}

export async function logout(): Promise<void> {
  try {
    await githubApi.logout();
  } catch (error) {
    notifyError(error);
  }
  await loadAccount();
}
