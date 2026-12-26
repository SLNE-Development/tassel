// Editor-wide UI bookkeeping that is not part of any document: recently closed tabs (Ctrl+Shift+T),
// the object clipboard (Ctrl+C / Ctrl+V), and stopping the work that runs in a document when its tab closes.
import { activeJobsOf, cancelJob } from '../app/jobs';
import { execute, selectDocState, useApp } from '../app/store';
import { withoutHistory } from '../core/historyMemory';
import { fileHolds } from '../bridge/fileHolds';
import { peekFileTime, restoreFileTime, unchangedSince, type Remembered } from '../bridge/fileTimes';
import { findOpenDoc } from '../bridge/openFile';
import { projectToScene } from '../core/commands/importScene';
import { objectClipboard, setObjectClipboard } from '../core/objectClipboard';
import { serializeProject } from '../core/project';
import { withDoc } from '../core/state';
import { sameFileContent } from '../core/savedState';
import type { Doc, DocState, Texture } from '../core/types';
import { getT } from '../i18n';
import { notifyInfo } from './toast';

/** Tabs that can be reopened, the most recently closed last. */
const MAX_CLOSED = 10;
const closed: Doc[] = [];
/** What a closed tab knew about the time of its file (see bridge/fileTimes.ts), to give back when it is reopened. */
const closedTimes = new WeakMap<Doc, Remembered>();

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
        const kept = withoutHistory(doc);
        closed.push(kept);
        const time = peekFileTime(id);
        if (time) closedTimes.set(kept, time);
        if (closed.length > MAX_CLOSED) closed.shift();
      }
      for (const job of activeJobsOf(id)) cancelJob(job.id, getT().activity.documentClosed(doc.name, job.done, job.total));
    }
  });
}

export function canReopenClosed(): boolean {
  return closed.length > 0;
}

/** What a library refresh changes of a linked texture without making the document unsaved (library.ts replaceImage). */
const LIBRARY_IMAGE_FIELDS: ReadonlySet<string> = new Set(['data', 'width', 'height', 'animation']);

/** Texture `a` is `b`, or a linked texture that differs only in the image the library file gave it. */
function sameUpToImage(a: Texture, b: Texture): boolean {
  if (a === b) return true;
  if (!a.link || !b.link) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Texture>;
  return [...keys].every((key) => LIBRARY_IMAGE_FIELDS.has(key) || a[key] === b[key]);
}

/**
 * Whether `now` is still what was loaded: `sameFileContent`, except that a linked texture may have got a newer
 * image from its library file meanwhile (a refresh queued when the tab opened), which is no edit of the user's.
 */
function sameUpToLibraryImages(now: DocState, loaded: DocState): boolean {
  if (sameFileContent(now, loaded)) return true;
  if (!sameFileContent({ ...now, textures: loaded.textures }, loaded)) return false;
  const ids = Object.keys(now.textures);
  return ids.length === Object.keys(loaded.textures).length && ids.every((id) => loaded.textures[id] && sameUpToImage(now.textures[id], loaded.textures[id]));
}

/** Ctrl+Shift+T: opens the most recently closed tab again (from its last state, without its undo history). */
export async function reopenClosed(): Promise<void> {
  const doc = closed.pop();
  if (!doc) return notifyInfo(getT().shell.nothingClosed);
  // Its file was opened again in the meantime: that tab is the one to show, if it lacks nothing the closed one held.
  const open = doc.filePath ? findOpenDoc(doc.filePath) : undefined;
  if (open && (!doc.dirty || sameFileContent(doc.state, open.state))) return void (await execute('document.switch', { id: open.id }));
  // Otherwise as a tab of its own that is not tied to the file, so that it cannot overwrite the open tab's file.
  const path = doc.filePath && !open ? { filePath: doc.filePath } : {};
  // Unsaved until its file is known to hold it (also without a file). Nothing is awaited before this: quick presses keep their order.
  const opened = (await execute('document.load', { json: serializeProject(doc), name: doc.name, unsaved: true, ...path })) as { id: string };
  // The file is as the closed tab last knew it, not as it is now: no fresh time.
  const time = closedTimes.get(doc);
  if (time && !open) restoreFileTime(opened.id, time);
  const loaded = useApp.getState().docs[opened.id];
  if (!loaded || open || !doc.filePath || doc.dirty) return;
  // It was saved: still so if its file was not written since, or holds its content.
  if (!((time && (await unchangedSince(time))) || (await fileHolds(doc)))) return;
  useApp.setState((app) => {
    const now = app.docs[opened.id];
    // Only the tab as it was loaded: what happened to it since may not be in the file.
    const untouched =
      now && !now.savedState && now.name === loaded.name && now.filePath === loaded.filePath && now.past.length === 0 && now.future.length === 0 && sameUpToLibraryImages(now.state, loaded.state);
    return untouched ? withDoc(app, { ...now, dirty: false, savedState: now.state }) : app;
  }, true);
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
  if (!objectClipboard()) {
    // Loaded here, not at the top: the action list pulls in the whole UI, which this module must not need.
    const { shortcutLabel } = await import('./actions');
    return notifyInfo(getT().shell.clipboardEmpty(shortcutLabel('edit.copy')));
  }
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
