import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { create } from 'zustand';
import { useApp } from '../app/store';
import { cancelDiskQuestion } from '../bridge/saveGuard';
import { busyWork } from '../app/updater';
import { documentName } from '../i18n';
import type { SaveAllResult } from './saveAll';
import { notifyError } from './toast';
import { useUi } from './uiStore';

export function dirtyDocNames(): string[] {
  const app = useApp.getState();
  return app.docOrder.map((id) => app.docs[id]).filter((d) => d.dirty).map((d) => documentName(d));
}

/**
 * Whether the app-level error boundary is showing its crash screen, and how often the window was asked
 * to close meanwhile. The Quit dialog lives in the crashed tree, so the crash screen answers instead.
 */
export const useCrashState = create<{ crashed: boolean; closeRequests: number }>(() => ({ crashed: false, closeRequests: 0 }));

export const setAppCrashed = (crashed: boolean): void => {
  if (useCrashState.getState().crashed !== crashed) useCrashState.setState({ crashed, closeRequests: 0 });
};

type CloseDecision = 'close' | 'quit-dialog' | 'crash-screen';

/**
 * What a close request does: close when nothing is unsaved and nothing runs (jobs, documents an agent locked);
 * otherwise ask, through the Quit dialog, or, once the app crashed (no dialog can show), through the crash
 * screen. Unsaved or running work is never dropped silently.
 */
export function closeDecision(dirtyCount: number, crashed: boolean, busyCount = 0): CloseDecision {
  if (dirtyCount === 0 && busyCount === 0) return 'close';
  return crashed ? 'crash-screen' : 'quit-dialog';
}

/**
 * `closeDecision` for checks that may throw (broken store state). Unknown counts as unsaved or running: the Quit
 * dialog (its error boundary always offers Quit) or the crash screen (Quit/Save All) answers, so the user can
 * always leave, and nothing is closed silently.
 */
export function safeCloseDecision(readDirtyCount: () => number, crashed: boolean, readBusyCount: () => number = () => 0): CloseDecision {
  const count = (read: () => number) => {
    try {
      return read();
    } catch {
      return 1;
    }
  };
  return closeDecision(count(readDirtyCount), crashed, count(readBusyCount));
}

/** The decision for the app as it is now. */
export function currentCloseDecision(crashed: boolean): CloseDecision {
  return safeCloseDecision(
    () => dirtyDocNames().length,
    crashed,
    () => {
      const { jobs, locked } = busyWork();
      return jobs.length + locked.length;
    },
  );
}

/** After "Save All and Quit": only if everything is saved and nothing runs that the dialog did not name. */
export function mayQuitAfterSave(result: SaveAllResult, named: readonly string[], busy: readonly string[]): boolean {
  return result.status === 'saved' && busy.every((id) => named.includes(id));
}

/**
 * Opens the Quit dialog. A "file changed on disk" question that is still open is cancelled first: a dialog opened
 * later is drawn on top, and "Save All and Quit" would otherwise meet that question and be cancelled silently.
 */
export function openQuitDialog(): void {
  // Open already: a question now open comes from its own "Save All and Quit" and must stay.
  // Open already: a question now open comes from its own "Save All and Quit" and must stay.
  if (useUi.getState().quitOpen) return;
  cancelDiskQuestion();
  useUi.setState({ quitOpen: true });
}

/** Set by `reloadNow` and `quitNow`: the user already answered, so `beforeunload` lets the page go. */
let leaving = false;

/** Asks before the window closes, or the page is left, while work is unsaved or running. */
export function installCloseGuard(): void {
  // In the desktop app the second line of defence: a reload that gets through still asks.
  window.addEventListener('beforeunload', (event) => {
    if (leaving || currentCloseDecision(false) === 'close') return;
    event.preventDefault();
    event.returnValue = '';
  });
  if (!isTauri()) return;
  getCurrentWindow()
    .onCloseRequested((event) => {
      const decision = currentCloseDecision(useCrashState.getState().crashed);
      if (decision === 'close') return;
      event.preventDefault();
      if (decision === 'quit-dialog') openQuitDialog();
      else useCrashState.setState((s) => ({ closeRequests: s.closeRequests + 1 }));
    })
    .catch(notifyError);
}

/** Reloads without asking again. */
export function reloadNow(): void {
  leaving = true;
  window.location.reload();
}

/** Closes the window without asking again. */
export function quitNow(): void {
  leaving = true;
  getCurrentWindow()
    .destroy()
    .catch((error) => {
      leaving = false;
      notifyError(error);
    });
}
