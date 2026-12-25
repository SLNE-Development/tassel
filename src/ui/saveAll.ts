import { execute, useApp } from '../app/store';
import { saveActiveDoc } from './actions';

/**
 * Saves every document with unsaved changes (asking for a path where there is none). 'cancelled' if the
 * user declined one of them; a failure to write throws.
 */
export async function saveAllDocuments(): Promise<'saved' | 'cancelled'> {
  const app = useApp.getState();
  const previous = app.activeDocId;
  try {
    for (const id of app.docOrder) {
      if (!useApp.getState().docs[id]?.dirty) continue;
      await execute('document.switch', { id });
      if (!(await saveActiveDoc())) return 'cancelled';
    }
    return 'saved';
  } finally {
    // Back to the document the user was in, also after a cancel or a failed write.
    const state = useApp.getState();
    if (state.activeDocId !== previous && state.docs[previous]) await execute('document.switch', { id: previous });
  }
}
