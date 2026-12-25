import { invoke, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { execute, selectActiveDoc, useApp } from '../app/store';
import { factoryModelName } from '../core/modelFiles';
import { isProjectPath, parseProject, serializeProject } from '../core/project';
import { importFormats, type Doc, type ExportFormat, type ExportResult, type ImportFormat } from '../core/types';
import { documentName, getT } from '../i18n';
import { assertNotRewriting } from '../ui/projects/projectsStore';
import { suggestedFileName } from './fileNames';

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

/** The start of a project file up to its name (serializeProject writes these keys first). */
const NAMED = /^(\{"format":"tessel","version":1,"name":)"(?:[^"\\]|\\.)*"/;

/**
 * Whether the document's file is known to have its content now: false also if there is no file or it cannot be
 * read. The name in the file does not count, as saving under a new name writes the old one.
 */
export async function fileHolds(doc: Doc): Promise<boolean> {
  if (!doc.filePath || !isTauri()) return false;
  try {
    // The path was not picked in a dialog: the guarded command refuses network paths the user did not choose.
    const written = (await invoke<string>('read_linked_text_file', { path: doc.filePath })).replace(NAMED, (_, start: string) => start + JSON.stringify(doc.name));
    // Comparing the text is cheap; a large file takes seconds to parse.
    if (written === serializeProject(doc, { compact: true }) || written === serializeProject(doc)) return true;
    // Written differently (another version, an older encoding): both sides go through the same one.
    const content = (json: string) => serializeProject({ ...doc, state: parseProject(json).state }, { compact: true });
    return content(written) === content(serializeProject(doc, { compact: true }));
  } catch {
    return false;
  }
}

/** Shows an open dialog and loads the chosen .tessel project into a new tab. */
export async function openProject(): Promise<void> {
  requireDesktop();
  const path = await open({ multiple: false, directory: false, filters: [projectFilter()] });
  if (!path) return;
  const json = await invoke<string>('read_text_file', { path });
  await execute('document.load', { json, filePath: path, name: fileStem(path) });
}

/** Saves the active document; asks for a path if it has none or `saveAs` is set. Resolves false if cancelled. */
export async function saveProject(opts?: { saveAs?: boolean }): Promise<boolean> {
  requireDesktop();
  const current = selectActiveDoc(useApp.getState());
  // A path set over MCP may name another file (a model .json, a .gltf): never write over that with project text.
  const own = current.filePath && isProjectPath(current.filePath) ? current.filePath : null;
  let path = opts?.saveAs ? null : own;
  if (!path) {
    const chosen = await save({
      defaultPath: own ?? suggestedFileName(documentName(current), 'tessel'),
      filters: [projectFilter()],
    });
    if (!chosen) return false;
    path = withExtension(chosen, 'tessel');
  }
  // Serialize after the dialog, by id: the document the user was asked about is the one that gets written.
  // Compact encoding (core/fileFormat.ts); the backend also gzips large project files.
  const doc = (await execute('document.serialize', { id: current.id, compact: true })) as { id: string; json: string; revision: string };
  assertNotRewriting([path]);
  await invoke('write_text_file', { path, contents: doc.json });
  // With the revision, what changed while the file was written stays unsaved.
  await execute('document.mark_saved', { id: doc.id, filePath: path, name: fileStem(path), revision: doc.revision });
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
    defaultPath: suggestedFileName(javaName ?? documentName(selectActiveDoc(useApp.getState())), format),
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
    defaultPath: suggestedFileName(name, extension),
    filters: [{ name: getT().render.imageFile(extension === 'jpg' ? 'JPEG' : extension.toUpperCase()), extensions: extension === 'jpg' ? ['jpg', 'jpeg'] : [extension] }],
  });
  if (!chosen) return false;
  const path = extension === 'jpg' && chosen.toLowerCase().endsWith('.jpeg') ? chosen : withExtension(chosen, extension);
  await invoke('write_binary_file', { path, base64: image.base64 });
  return true;
}
