import { invoke, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { execute, selectActiveDoc, useApp } from '../app/store';
import { factoryModelName } from '../core/modelFiles';
import { isProjectPath } from '../core/project';
import type { SkipCode } from '../core/textureLibrary';
import { importFormats, type ExportFormat, type ExportResult, type ImportFormat } from '../core/types';
import { documentName, getT } from '../i18n';
import { samePath } from '../ui/projects/projectModel';
import { assertNotRewriting, detachReplaced } from '../ui/projects/projectsStore';
import { openPath, savePath } from './dialogPaths';
import { suggestedFileName } from './fileNames';
import { rememberDiskTime } from './fileTimes';
import { openOrActivate } from './openFile';
import { noteRecentFile } from './recentFiles';
import { confirmSaveOver } from './saveGuard';

const projectFilter = () => ({ name: getT().files.project, extensions: ['tessel'] });

function requireDesktop(): void {
  if (!isTauri()) throw new Error(getT().files.desktopOnly);
}

/** File name without folder. */
function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** File name without folder and extension. */
function fileStem(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Appends the extension if the user typed a name without it. */
function withExtension(path: string, extension: string): string {
  return path.toLowerCase().endsWith(`.${extension}`) ? path : `${path}.${extension}`;
}

/** Shows an open dialog and loads the chosen .tessel project into a new tab, or shows its tab if it is open already. */
export async function openProject(): Promise<void> {
  requireDesktop();
  const path = await open({ multiple: false, directory: false, filters: [projectFilter()], defaultPath: openPath('projectsFolder') });
  if (!path) return;
  await openOrActivate(path, () => invoke<string>('read_text_file', { path }), { name: fileStem(path) });
}

/** The suggestion for a copy of the project file `path`, next to it: "<stem> (copy).tessel". */
function copyPath(path: string): string {
  const folder = path.slice(0, path.length - fileName(path).length);
  return folder + suggestedFileName(`${fileStem(path)} (${getT().files.copySuffix})`, 'tessel');
}

/** The `library` of the result of `document.mark_saved`: the linked textures that were written, failed or were not written over a file the document does not know. */
export interface LibrarySaveReport {
  written: { textureId: string; location: string }[];
  failed: { textureId: string; location: string; error: string }[];
  skipped?: { textureId: string; location: string; reason: string; code: SkipCode; file: string }[];
}

/**
 * Saves the active document; asks for a path if it has none or `saveAs` is set. Resolves false if cancelled.
 * `changedOnDisk` (set when the file changed and the user chose another file) offers a copy next to it and refuses the
 * changed file itself (throws); `onSavedAsCopy` gets the path of such a copy.
 */
export async function saveProject(opts?: {
  saveAs?: boolean;
  changedOnDisk?: boolean;
  onSavedAsCopy?: (path: string) => void;
  onLibraryFailed?: (failed: { textureId: string; location: string }[]) => void;
  /** What the save did not write of the linked library textures (not called when it wrote all or none was to be written). */
  onLibraryNotWritten?: (documentId: string, library: LibrarySaveReport) => void;
  /** Linked textures whose skipped painting keeps the document unsaved: saving again does not help, only writing them to the library does. */
  onLibraryUnsaved?: (textures: { textureId: string; location: string; code: SkipCode }[]) => void;
}): Promise<boolean> {
  requireDesktop();
  const current = selectActiveDoc(useApp.getState());
  // A path set over MCP may name another file (a model .json, a .gltf): never write over that with project text.
  const own = current.filePath && isProjectPath(current.filePath) ? current.filePath : null;
  let path = opts?.saveAs ? null : own;
  if (path) {
    // The file of the document: changed on disk since it was read or written?
    const choice = await confirmSaveOver(current.id, path);
    if (choice === 'cancel') return false;
    if (choice === 'saveAs') return saveProject({ ...opts, saveAs: true, changedOnDisk: true });
  } else {
    const changed = opts?.changedOnDisk === true && own !== null;
    const chosen = await save({
      defaultPath: changed ? copyPath(own) : (own ?? savePath('projectsFolder', suggestedFileName(documentName(current), 'tessel'))),
      filters: [projectFilter()],
      ...(changed ? { title: getT().dialogs.changedOnDiskTitle } : {}),
    });
    if (!chosen) return false;
    path = withExtension(chosen, 'tessel');
    // The file that changed is only replaced when the user said Overwrite, not by picking it here.
    if (changed && samePath(path, own)) throw new Error(getT().files.changedFileKept);
  }
  // Serialize after the dialog, by id: the document the user was asked about is the one that gets written.
  // Compact encoding (core/fileFormat.ts); the backend also gzips large project files.
  const doc = (await execute('document.serialize', { id: current.id, compact: true })) as { id: string; json: string; revision: string };
  assertNotRewriting([path]);
  await invoke('write_text_file', { path, contents: doc.json });
  // Other tabs of this file hold its old content: saving one of them must not undo this write.
  detachReplaced([path], doc.id);
  await rememberDiskTime(doc.id, path);
  // With the revision, what changed while the file was written stays unsaved.
  const marked = (await execute('document.mark_saved', { id: doc.id, filePath: path, name: fileStem(path), revision: doc.revision })) as {
    library?: LibrarySaveReport;
    unsavedTextures?: { textureId: string; location: string; code: SkipCode }[];
  };
  // Every save counts, not only a new path.
  noteRecentFile(path);
  if (marked.library?.failed.length) opts?.onLibraryFailed?.(marked.library.failed);
  if (marked.library?.skipped?.length) opts?.onLibraryNotWritten?.(doc.id, marked.library);
  if (marked.unsavedTextures?.length) opts?.onLibraryUnsaved?.(marked.unsavedTextures);
  if (opts?.changedOnDisk) opts.onSavedAsCopy?.(path);
  return true;
}

/**
 * Asks for a path and exports the active document in the given format. Resolves false if cancelled.
 * OBJ also writes its .mtl and texture images into the chosen folder.
 */
export async function exportFile(format: ExportFormat, opts?: { selectionOnly?: boolean }): Promise<boolean> {
  requireDesktop();
  const params = { format, selectionOnly: opts?.selectionOnly ?? false };
  // Export first, so problems (e.g. nothing selected) show up before the user picks a file.
  let exported = (await execute('export.file', params)) as ExportResult;

  // A Minecraft model is named after its model file name, not the document.
  const javaName = (exported as { fileName?: string }).fileName?.replace(/\.json$/, '');
  const chosen = await save({
    defaultPath: savePath('exportFolder', suggestedFileName(javaName ?? documentName(selectActiveDoc(useApp.getState())), format)),
    filters: [{ name: getT().files.formats[format], extensions: [format] }],
  });
  if (!chosen) return false;
  const path = withExtension(chosen, format);
  // Like the MCP export (src-tauri/src/tools.rs): the machine data of a factory model is not overwritten.
  const model = factoryModelName(path);
  if (model !== null) throw new Error(getT().files.factoryExport(fileName(path), model));
  // A Minecraft model may be an open document's file.
  if (format === 'json') assertNotRewriting([path]);

  if (format === 'obj') {
    // The .obj names its side files after itself, so it is written again for the chosen name.
    exported = (await execute('export.file', { ...params, name: fileStem(path) })) as ExportResult;
    await invoke('write_obj_export', {
      path,
      text: exported.text ?? '',
      mtlName: exported.mtlName ?? '',
      mtl: exported.mtl ?? '',
      files: exported.files ?? [],
    });
  } else if (exported.text !== undefined) {
    await invoke('write_text_file', { path, contents: exported.text });
  } else {
    await invoke('write_binary_file', { path, base64: exported.base64 ?? '' });
  }
  return true;
}

export interface ImportOutcome {
  objects: { id: string; name: string }[];
  warnings: string[];
  /** How many of the warnings, at the start, are content Tessel dropped (already shown as a notice). */
  droppedContent?: number;
}

/** Shows an open dialog and imports the chosen 3D file into the active document. Resolves null if cancelled. */
export async function importFile(): Promise<ImportOutcome | null> {
  requireDesktop();
  const path = await open({
    multiple: false,
    directory: false,
    filters: [{ name: getT().files.models, extensions: [...importFormats] }],
  });
  if (!path) return null;
  const format = path.split('.').pop()?.toLowerCase() as ImportFormat;
  if (!importFormats.includes(format)) throw new Error(getT().files.unsupported(fileName(path)));
  const base64 = await invoke<string>('read_binary_file', { path });
  return (await execute('import.file', { format, name: fileName(path), base64 })) as ImportOutcome;
}

const imageExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const;

/**
 * Saves a rendered image: in the desktop app through a save dialog, in a plain browser as a download.
 * `name` is the suggested file name without extension. Resolves false if the dialog was cancelled.
 */
export async function saveImage(image: { mimeType: keyof typeof imageExtensions; base64: string }, name: string): Promise<boolean> {
  const extension = imageExtensions[image.mimeType];
  if (!isTauri()) {
    const link = document.createElement('a');
    link.href = `data:${image.mimeType};base64,${image.base64}`;
    link.download = suggestedFileName(name, extension);
    link.click();
    return true;
  }
  const chosen = await save({
    defaultPath: savePath('imageFolder', suggestedFileName(name, extension)),
    filters: [{ name: getT().render.imageFile(extension === 'jpg' ? 'JPEG' : extension.toUpperCase()), extensions: extension === 'jpg' ? ['jpg', 'jpeg'] : [extension] }],
  });
  if (!chosen) return false;
  const path = extension === 'jpg' && chosen.toLowerCase().endsWith('.jpeg') ? chosen : withExtension(chosen, extension);
  await invoke('write_binary_file', { path, base64: image.base64 });
  return true;
}
