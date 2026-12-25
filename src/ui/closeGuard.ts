import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { create } from 'zustand';
import { useApp } from '../app/store';
import { documentName } from '../i18n';
import { flushLayout } from './layout/layoutStore';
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

/**
 * What a close request does: close when nothing is unsaved; otherwise ask, through the Quit dialog, or,
 * once the app crashed (no dialog can show), through the crash screen. Unsaved work is never dropped silently.
 */
export function closeDecision(dirtyCount: number, crashed: boolean): 'close' | 'quit-dialog' | 'crash-screen' {
  if (dirtyCount === 0) return 'close';
  return crashed ? 'crash-screen' : 'quit-dialog';
}

/**
 * `closeDecision` for a dirty check that may throw (broken store state). Unknown counts as unsaved: the Quit
 * dialog (its error boundary always offers Quit) or the crash screen (Quit/Save All) answers, so the user can
 * always leave, and nothing is closed silently.
 */
export function safeCloseDecision(readDirtyCount: () => number, crashed: boolean): 'close' | 'quit-dialog' | 'crash-screen' {
  let count: number;
  try {
    count = readDirtyCount();
  } catch {
    count = 1;
  }
  return closeDecision(count, crashed);
}

/** Asks before the window closes while any document has unsaved changes. */
export function installCloseGuard(): void {
  if (isTauri()) {
    getCurrentWindow()
      .onCloseRequested((event) => {
        const { crashed } = useCrashState.getState();
        const decision = safeCloseDecision(() => dirtyDocNames().length, crashed);
        if (decision === 'close') return flushLayout();
        event.preventDefault();
        if (decision === 'quit-dialog') useUi.setState({ quitOpen: true });
        else useCrashState.setState((s) => ({ closeRequests: s.closeRequests + 1 }));
      })
      .catch(notifyError);
  } else {
    window.addEventListener('beforeunload', (event) => {
      if (safeCloseDecision(() => dirtyDocNames().length, false) !== 'close') {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }
}

/** Closes the window without asking again. */
export function quitNow(): void {
  flushLayout();
  getCurrentWindow().destroy().catch(notifyError);
}
