import { execute, useApp } from '../app/store';
import { documentName } from '../i18n';
import type { SkipCode } from '../core/textureLibrary';
import type { en } from '../i18n/en';
import { saveActiveDoc } from './actions';
import { describeError } from './ErrorBoundary';

export type SaveAllResult =
  | {
      status: 'saved';
      /** Documents whose file changed on disk: saved as a copy under another name, the original file is not theirs. */
      copies?: string[];
    }
  | {
      /** 'cancelled': the user declined a save dialog, the documents after it were not tried. */
      status: 'cancelled' | 'incomplete';
      /** Documents whose save was refused or failed. */
      failed: { name: string; message: string }[];
      /** The other documents that are still unsaved. */
      unsaved: string[];
      /** Linked textures whose library file could not be written (their documents count as saved all the same). */
      textures: string[];
      /** Documents that stay unsaved because painting of a linked texture was skipped (also listed in `unsaved`); saving again does not help. Only present if there are any. */
      keptUnsaved?: { name: string; textures: { name: string; code: SkipCode }[] }[];
      copies?: string[];
    };

const isDirty = (id: string): boolean => useApp.getState().docs[id]?.dirty === true;

/** The name for a message; the crash screen saves too, where even the language setting may be broken. */
function nameOf(id: string): string {
  const doc = useApp.getState().docs[id];
  try {
    return documentName(doc);
  } catch {
    return doc.name;
  }
}

/**
 * Saves every document with unsaved changes (asking for a path where there is none). One that fails does not
 * stop the others. 'saved' only when no document is unsaved afterwards and every linked texture reached its
 * library file. `stop` is asked before each save; once true, no further one starts (no more save dialogs).
 */
export async function saveAllDocuments(stop: () => boolean = () => false): Promise<SaveAllResult> {
  const app = useApp.getState();
  const previous = app.activeDocId;
  const failed = new Map<string, { name: string; message: string }>();
  const notWritten = new Map<string, string[]>();
  /** Linked textures whose skipped painting keeps a document unsaved, by document id. */
  const kept = new Map<string, { name: string; textures: { name: string; code: SkipCode }[] }>();
  /** By document id (names may repeat): "name (file name)" of each copy a changed file was saved as. */
  const copies = new Map<string, string>();
  let cancelled = false;
  try {
    for (const id of app.docOrder) {
      if (!isDirty(id)) continue;
      // Taken now: the document may be closed while it is saved.
      const name = nameOf(id);
      try {
        // Once more if it is still unsaved: it changed while the file was written. Not for skipped library painting:
        // a second save would mark that saved, and the painting would be replaced by the library file when the file is opened.
        for (let attempt = 0; attempt < 2 && !cancelled && isDirty(id) && !kept.has(id); attempt++) {
          cancelled = stop();
          if (cancelled) break;
          await execute('document.switch', { id });
          notWritten.delete(id);
          kept.delete(id);
          cancelled = !(await saveActiveDoc(
            false,
            (textures) => notWritten.set(id, textures),
            (path) => copies.set(id, `${name} (${path.split(/[\\/]/).pop() ?? path})`),
            (textures) => kept.set(id, { name, textures: textures.map(({ name, code }) => ({ name, code })) }),
          ));
        }
      } catch (error) {
        failed.set(id, { name, message: describeError(error) });
      }
      if (cancelled) break;
    }
  } finally {
    // Back to the document the user was in, also after a cancel or a failed write.
    const state = useApp.getState();
    if (state.activeDocId !== previous && state.docs[previous]) await execute('document.switch', { id: previous });
  }
  const unsaved = useApp
    .getState()
    .docOrder.filter((id) => isDirty(id) && !failed.has(id))
    .map(nameOf);
  const textures = [...notWritten.values()].flat();
  const keptUnsaved = [...kept].filter(([id]) => isDirty(id)).map(([id, item]) => ({ name: nameOf(id), textures: item.textures }));
  const copied = [...copies.values()];
  const withCopies = copied.length > 0 ? { copies: copied } : {};
  if (!cancelled && failed.size === 0 && unsaved.length === 0 && textures.length === 0) return { status: 'saved', ...withCopies };
  return { status: cancelled ? 'cancelled' : 'incomplete', failed: [...failed.values()], unsaved, textures, ...(keptUnsaved.length > 0 ? { keptUnsaved } : {}), ...withCopies };
}

/** What happened, for the places that show it themselves (crash screen, Quit and update dialog). */
export function describeSaveResult(result: SaveAllResult, t: typeof en.crash): string {
  const copies = result.copies?.length ? t.savedAsCopies(result.copies) : '';
  if (result.status === 'saved') return [t.saved, copies].filter(Boolean).join(' ');
  return [
    result.status === 'cancelled' ? t.saveCancelled : '',
    result.failed.length > 0 ? t.saveError(result.failed.map(({ name, message }) => `${name} (${message})`).join(', ')) : '',
    result.unsaved.length > 0 ? t.stillUnsaved(result.unsaved) : '',
    result.textures.length > 0 ? t.texturesNotWritten(result.textures) : '',
    result.keptUnsaved?.length ? t.texturesKeptUnsaved(result.keptUnsaved) : '',
    copies,
  ]
    .filter(Boolean)
    .join(' ');
}
