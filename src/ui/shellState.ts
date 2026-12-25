// Editor-wide UI bookkeeping that is not part of any document: recently closed tabs (Ctrl+Shift+T),
// the object clipboard (Ctrl+C / Ctrl+V), and stopping the work that runs in a document when its tab closes.
import { activeJobsOf, cancelJob } from '../app/jobs';
import { execute, selectDocState, useApp } from '../app/store';
import { withoutHistory } from '../core/historyMemory';
import { projectToScene } from '../core/commands/importScene';
import { objectClipboard, setObjectClipboard } from '../core/objectClipboard';
import { serializeProject } from '../core/project';
import type { Doc } from '../core/types';
import { getT } from '../i18n';
import { notifyInfo } from './toast';

/** Tabs that can be reopened, the most recently closed last. */
const MAX_CLOSED = 10;
const closed: Doc[] = [];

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
        closed.push(withoutHistory(doc));
        if (closed.length > MAX_CLOSED) closed.shift();
      }
      for (const job of activeJobsOf(id)) cancelJob(job.id, getT().activity.documentClosed(doc.name, job.done, job.total));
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
  await execute('document.load', { json: serializeProject(doc), name: doc.name, ...(doc.filePath ? { filePath: doc.filePath } : {}) });
}

/** Ctrl+C: keeps the selected objects of the active document as they are now. */
export function copySelection(): void {
  const app = useApp.getState();
  const state = selectDocState(app);
  if (state.selection.length === 0) return notifyInfo(getT().toasts.nothingSelected);
  setObjectClipboard(projectToScene(state, new Set(state.selection)));
  notifyInfo(getT().shell.copied(state.selection.length));
}

/** Ctrl+V: adds what Ctrl+C took to the active document (also another one). */
export async function pasteClipboard(): Promise<unknown> {
  if (!objectClipboard()) return notifyInfo(getT().shell.clipboardEmpty);
  const result = (await execute('scene.paste_from', {})) as { warnings?: string[] } | undefined;
  // What could not be carried over; the texts come from the command, like error messages.
  if (result?.warnings?.length) notifyInfo(getT().shell.pasteNotes(result.warnings.length), result.warnings.join(' '));
  return result;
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
