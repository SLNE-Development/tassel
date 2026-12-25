// Opening .json / .bbmodel files from the open dialog, drag & drop and the project panel, and the
// follow-up question what to do with a Java model's parent.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { create } from 'zustand';
import { execute, services, useApp } from '../../app/store';
import { openOrActivate } from '../../bridge/openFile';
import type { ParentMode } from '../../core/minecraft/openModel';
import { factorySidecarByName, modelFileKind } from '../../core/modelFiles';
import { getT } from '../../i18n';
import { linkAllTextures } from '../library/libraryUi';
import { notifyError, notifyInfo, notifySuccess } from '../toast';

const PARENT_MODE_KEY = 'tessel.parentMode';

/** The remembered answer to the parent question, or null to ask. */
export function rememberedParentMode(): ParentMode | null {
  try {
    const value = localStorage.getItem(PARENT_MODE_KEY);
    return value === 'show' || value === 'merge' || value === 'reference' ? value : null;
  } catch {
    return null;
  }
}

export function rememberParentMode(mode: ParentMode | null): void {
  try {
    if (mode) localStorage.setItem(PARENT_MODE_KEY, mode);
    else localStorage.removeItem(PARENT_MODE_KEY);
  } catch {
    // Not remembered; the question comes again.
  }
}

export interface ParentQuestion {
  /** The document the question is about; it need not be the active one when it is answered. */
  docId: string;
  parent: string;
}

interface ImportUi {
  /** The parent question that is open. */
  parentPrompt: ParentQuestion | null;
  /** Questions about further documents, asked one after the other. */
  parentQueue: ParentQuestion[];
  folderOpen: boolean;
}

export const useModelImport = create<ImportUi>(() => ({ parentPrompt: null, parentQueue: [], folderOpen: false }));

/** Asks what to do with a document's parent; an open question stays and this one follows it. */
export function askParent(docId: string, parent: string): void {
  // It may have been closed while the model was still being opened.
  if (!isOpen(docId)) return;
  useModelImport.setState((ui) => (ui.parentPrompt ? { parentQueue: [...ui.parentQueue, { docId, parent }] } : { parentPrompt: { docId, parent } }));
}

const isOpen = (docId: string) => Object.hasOwn(useApp.getState().docs, docId);

// Questions about closed documents are dropped.
useApp.subscribe((app, previous) => {
  if (app.docs === previous.docs) return;
  const { parentPrompt, parentQueue } = useModelImport.getState();
  const all = parentPrompt ? [parentPrompt, ...parentQueue] : parentQueue;
  const left = all.filter((q) => Object.hasOwn(app.docs, q.docId));
  if (left.length < all.length) useModelImport.setState({ parentPrompt: left[0] ?? null, parentQueue: left.slice(1) });
});

interface OpenedResult {
  id: string;
  name: string;
  warnings?: string[];
  dropped?: unknown[];
  parent?: { chain: string[]; elements: number; elementsOverridden: boolean } | null;
}

/** Textures that live in the texture library are linked to their files instead of staying copies. */
async function linkLibrary(documentId: string): Promise<void> {
  if (services.textureLibrary) await linkAllTextures(documentId).catch(() => undefined);
}

/** Notes, and for Java models with inherited elements the parent question. */
function afterOpen(result: OpenedResult, asked: boolean): void {
  const t = getT();
  const notes = result.warnings ?? [];
  const dropped = (result.dropped ?? []) as { kind: string; name: string; reason: string }[];
  if (dropped.length > 0) notifyInfo(t.modelImport.dropped(dropped.length), dropped.map((d) => `${d.kind} "${d.name}": ${d.reason}`).join(' · '));
  if (notes.length > 0) notifyInfo(t.files.importNotes(notes.length), notes.join(' '));
  const parent = result.parent;
  if (asked && parent && parent.elements > 0 && !parent.elementsOverridden) {
    askParent(result.id, parent.chain[0] ?? '');
  }
}

/** Opens model files (.json, .bbmodel) or Tessel projects by path, each in a new tab. */
export async function openModelPaths(paths: readonly string[]): Promise<void> {
  const mode = rememberedParentMode();
  for (const path of paths) {
    try {
      if (path.toLowerCase().endsWith('.tessel')) {
        const name = path.split(/[\\/]/).pop()!.replace(/\.tessel$/i, '');
        await openOrActivate(path, () => invoke<string>('read_text_file', { path }), { name });
        continue;
      }
      if (!modelFileKind(path)) {
        notifyInfo(getT().modelImport.dropUnsupported(path.split(/[\\/]/).pop() ?? path));
        continue;
      }
      const result = (await execute('document.open_model_file', { path, parent: mode ?? 'show' })) as OpenedResult;
      await linkLibrary(result.id);
      afterOpen(result, mode === null && paths.length === 1);
    } catch (error) {
      notifyError(error);
    }
  }
}

/** File > Open Model: one or more .json / .bbmodel files. */
export async function openModelDialog(): Promise<void> {
  if (!isTauri()) throw new Error(getT().files.desktopOnly);
  const chosen = await open({ multiple: true, directory: false, filters: [{ name: getT().modelImport.modelFiles, extensions: ['json', 'bbmodel'] }] });
  if (!chosen) return;
  await openModelPaths(Array.isArray(chosen) ? chosen : [chosen]);
}

/** Files dropped onto the window (HTML drag & drop gives their content, not their path). */
export async function openDroppedFiles(files: readonly File[]): Promise<void> {
  const mode = rememberedParentMode();
  for (const file of files) {
    const dot = file.name.lastIndexOf('.');
    const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
    const kind = file.name.toLowerCase().endsWith('.tessel') ? 'tessel' : modelFileKind(file.name);
    try {
      if (!kind) {
        notifyInfo(getT().modelImport.dropUnsupported(file.name));
        continue;
      }
      // The command only gets the content, so the file name is checked here.
      const refused = factorySidecarByName(file.name);
      if (refused) throw new Error(refused);
      const text = await file.text();
      if (kind === 'tessel') {
        await execute('document.load', { json: text, name: stem });
        continue;
      }
      const result = (
        kind === 'bbmodel'
          ? await execute('document.import_bbmodel', { text, name: stem })
          : await execute('document.import_java', { json: text, name: stem, fileName: stem, parent: mode ?? 'show' })
      ) as OpenedResult;
      await linkLibrary(result.id);
      afterOpen(result, mode === null && files.length === 1);
    } catch (error) {
      notifyError(error);
    }
  }
}

/**
 * The answer to a parent question. It acts on the document the question was asked about, whichever
 * tab is visible. `asked` is the question the user saw: one that is no longer open is not answered again.
 */
export async function answerParentPrompt(mode: ParentMode, remember: boolean, asked = useModelImport.getState().parentPrompt): Promise<void> {
  const { parentPrompt, parentQueue } = useModelImport.getState();
  if (!asked || asked !== parentPrompt) return;
  // "Do not ask again" answers the waiting questions as well.
  const answered = remember ? [parentPrompt, ...parentQueue] : [parentPrompt];
  const waiting = remember ? [] : parentQueue;
  useModelImport.setState({ parentPrompt: waiting[0] ?? null, parentQueue: waiting.slice(1) });
  if (remember) rememberParentMode(mode);
  if (mode === 'show') return;
  for (const { docId } of answered) await applyParentMode(mode, docId);
}

async function applyParentMode(mode: 'merge' | 'reference', documentId: string): Promise<void> {
  if (!isOpen(documentId)) return;
  // The tab may be in the background: the messages say which model they mean.
  const { name } = useApp.getState().docs[documentId];
  try {
    if (mode === 'reference') await execute('minecraft.hide_parent', {}, { documentId });
    else {
      const merged = (await execute('minecraft.merge_parent', {}, { documentId })) as { elements: number; textures: number };
      notifySuccess(getT().modelImport.parent.merged(merged.elements, merged.textures), name);
    }
  } catch (error) {
    // Closed while the command waited or ran: there is nothing left to tell.
    if (isOpen(documentId)) notifyError(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Opens the window-wide drop target: model files and projects dropped anywhere that no panel handles. */
export function installModelDrop(target: Window = window): () => void {
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const over = (e: DragEvent) => {
    if (!hasFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const drop = (e: DragEvent) => {
    // A panel (materials, textures) took it already.
    if (!hasFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) void openDroppedFiles(files);
  };
  target.addEventListener('dragover', over);
  target.addEventListener('drop', drop);
  return () => {
    target.removeEventListener('dragover', over);
    target.removeEventListener('drop', drop);
  };
}
