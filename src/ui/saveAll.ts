import { execute, useApp } from '../app/store';
import { documentName } from '../i18n';
import type { en } from '../i18n/en';
import { saveActiveDoc } from './actions';
import { describeError } from './ErrorBoundary';

export type SaveAllResult =
  | { status: 'saved' }
  | {
      /** 'cancelled': the user declined a save dialog, the documents after it were not tried. */
      status: 'cancelled' | 'incomplete';
      /** Documents whose save was refused or failed. */
      failed: { name: string; message: string }[];
      /** The other documents that are still unsaved. */
      unsaved: string[];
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
 * stop the others. 'saved' only when no document is unsaved afterwards.
 */
export async function saveAllDocuments(): Promise<SaveAllResult> {
  const app = useApp.getState();
  const previous = app.activeDocId;
  const failed = new Map<string, { name: string; message: string }>();
  let cancelled = false;
  try {
    for (const id of app.docOrder) {
      try {
        // Once more if it is still unsaved: it changed while the file was written.
        for (let attempt = 0; attempt < 2 && !cancelled && isDirty(id); attempt++) {
          await execute('document.switch', { id });
          cancelled = !(await saveActiveDoc());
        }
      } catch (error) {
        failed.set(id, { name: nameOf(id), message: describeError(error) });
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
  if (!cancelled && failed.size === 0 && unsaved.length === 0) return { status: 'saved' };
  return { status: cancelled ? 'cancelled' : 'incomplete', failed: [...failed.values()], unsaved };
}

/** What happened, for the places that show it themselves (crash screen, Quit and update dialog). */
export function describeSaveResult(result: SaveAllResult, t: typeof en.crash): string {
  if (result.status === 'saved') return t.saved;
  return [
    result.status === 'cancelled' ? t.saveCancelled : '',
    result.failed.length > 0 ? t.saveError(result.failed.map(({ name, message }) => `${name} (${message})`).join(', ')) : '',
    result.unsaved.length > 0 ? t.stillUnsaved(result.unsaved) : '',
  ]
    .filter(Boolean)
    .join(' ');
}
