// Editor-wide UI bookkeeping that is not part of any document: recently closed tabs (Ctrl+Shift+T),
// the object clipboard (Ctrl+C / Ctrl+V), and stopping the work that runs in a document when its tab closes.
import { activeJobsOf, cancelJob } from '../app/jobs';
import { execute, selectDocState, useApp } from '../app/store';
import { fileHolds } from '../bridge/files';
import { serializeProject } from '../core/project';
import { sameFileContent } from '../core/savedState';
import { own, withDoc } from '../core/state';
import type { Doc } from '../core/types';
import { getT } from '../i18n';
import { notifyInfo } from './toast';

/** Tabs that can be reopened, the most recently closed last. */
const MAX_CLOSED = 10;
const closed: Doc[] = [];

/** Objects copied with Ctrl+C: where they came from. */
let clipboard: { documentId: string; ids: string[] } | null = null;

let installed = false;

/**
 * Watches the open documents: a document that disappears is remembered for "reopen closed tab", and every
 * job still working in it (a batch, a render) is stopped with a clear message instead of failing halfway.
 */
export function installShellWatch(): void {
  if (installed) return;
  installed = true;
  useApp.subscribe((app, previous) => {
    if (app.docs === previous.docs) return;
    for (const id of previous.docOrder) {
      if (app.docs[id]) continue;
      const doc = previous.docs[id];
      // An empty untitled tab is not worth reopening.
      if (doc.state.order.length > 0 || doc.filePath !== null) {
        closed.push(doc);
        if (closed.length > MAX_CLOSED) closed.shift();
      }
      for (const job of activeJobsOf(id)) cancelJob(job.id, getT().activity.documentClosed(doc.name, job.done, job.total));
      if (clipboard?.documentId === id) clipboard = null;
    }
  });
}

export function canReopenClosed(): boolean {
  return closed.length > 0;
}

/** Ctrl+Shift+T: opens the most recently closed tab again (from its last state, without its undo history). */
export async function reopenClosed(): Promise<void> {
  const doc = closed.pop();
  if (!doc) return notifyInfo(getT().shell.nothingClosed);
  // Unsaved until its file is known to hold it. Nothing is awaited before this: quick presses keep their order.
  const { id } = (await execute('document.load', { json: serializeProject(doc), name: doc.name, ...(doc.filePath ? { filePath: doc.filePath } : {}), unsaved: true })) as { id: string };
  const loaded = useApp.getState().docs[id];
  if (!loaded || doc.dirty || !(await fileHolds(doc))) return;
  useApp.setState((app) => {
    const now = own(app.docs, id);
    // Only the tab as it was loaded: what happened to it since may not be in the file.
    const untouched =
      now && !now.savedState && now.name === loaded.name && now.filePath === loaded.filePath && now.past.length === 0 && now.future.length === 0 && sameFileContent(now.state, loaded.state);
    return untouched ? withDoc(app, { ...now, dirty: false, savedState: now.state }) : app;
  }, true);
}

/** Ctrl+C: remembers the selected objects of the active document. */
export function copySelection(): void {
  const app = useApp.getState();
  const state = selectDocState(app);
  if (state.selection.length === 0) return notifyInfo(getT().toasts.nothingSelected);
  clipboard = { documentId: app.activeDocId, ids: [...state.selection] };
  notifyInfo(getT().shell.copied(state.selection.length));
}

/** Ctrl+V: copies what Ctrl+C remembered into the active document (also another one). */
export async function pasteClipboard(): Promise<unknown> {
  if (!clipboard) return notifyInfo(getT().shell.clipboardEmpty);
  if (!useApp.getState().docs[clipboard.documentId]) {
    clipboard = null;
    return notifyInfo(getT().shell.clipboardEmpty);
  }
  return execute('scene.paste_from', { fromDocumentId: clipboard.documentId, ids: clipboard.ids });
}

/** Ctrl+Tab / Ctrl+Shift+Tab: the next or previous tab, wrapping around. */
export function cycleTab(delta: number): Promise<unknown> | undefined {
  const app = useApp.getState();
  const index = app.docOrder.indexOf(app.activeDocId);
  const next = app.docOrder[(index + delta + app.docOrder.length) % app.docOrder.length];
  return next && next !== app.activeDocId ? execute('document.switch', { id: next }) : undefined;
}

/** Ctrl+1 … Ctrl+9: tab n (Ctrl+9 is always the last tab, as in browsers). */
export function gotoTab(n: number): Promise<unknown> | undefined {
  const app = useApp.getState();
  const id = n === 9 ? app.docOrder[app.docOrder.length - 1] : app.docOrder[n - 1];
  return id && id !== app.activeDocId ? execute('document.switch', { id }) : undefined;
}
