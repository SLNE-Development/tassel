// The project files saved or opened last (local setting `recentFiles`), and what "at start: last documents" does with
// them. A file counts when a document gets its path: opened from the dialog, the Projects panel, the system or
// MCP, or saved under a new name.
import { getLocal, MAX_RECENT_FILES, RECENT_AT_START, setLocal } from '../app/localSettings';
import { useApp } from '../app/store';
import { isProjectPath } from '../core/project';
import { samePath } from '../ui/projects/projectModel';

/** `path` first, an earlier entry of the same file removed, at most `max` kept. */
export function pushRecent(list: readonly string[], path: string, max: number = MAX_RECENT_FILES): string[] {
  return [path, ...list.filter((entry) => !samePath(entry, path))].slice(0, max);
}

export const removeRecent = (list: readonly string[], path: string): string[] => list.filter((entry) => !samePath(entry, path));

/** Remembers a file as the most recent one. */
export function noteRecentFile(path: string): void {
  if (!isProjectPath(path)) return;
  const { recentFiles } = getLocal();
  // Already first: nothing to write.
  if (recentFiles[0] !== undefined && samePath(recentFiles[0], path)) return;
  setLocal({ recentFiles: pushRecent(recentFiles, path) });
}

export function forgetRecentFile(path: string): void {
  const { recentFiles } = getLocal();
  if (recentFiles.some((entry) => samePath(entry, path))) setLocal({ recentFiles: removeRecent(recentFiles, path) });
}

const pathsOf = (docs: Record<string, { filePath: string | null }>): string[] => Object.values(docs).flatMap((doc) => (doc.filePath ? [doc.filePath] : []));

/** Notes every path a document newly gets. Returns the unsubscribe function. */
export function startRecentTracking(): () => void {
  let known = pathsOf(useApp.getState().docs);
  return useApp.subscribe((state) => {
    const now = pathsOf(state.docs);
    for (const path of now) if (!known.some((old) => old === path)) noteRecentFile(path);
    known = now;
  });
}

/** The files "last documents" opens at start: the newest few, oldest first, so that the newest ends up in front. */
export const recentForStart = (list: readonly string[]): string[] => list.slice(0, RECENT_AT_START).reverse();

export interface StartDeps {
  /** Opens a project file; rejects when it cannot be read (gone, moved). */
  open(path: string): Promise<unknown>;
  openNewModelDialog(): void;
  /** Called for a file that could not be opened. */
  onMissing(path: string): void;
}

/**
 * What to show at start when no file was handed to Tessel: nothing (an empty document, as always), the new-model
 * dialog, or the last documents that still exist. Resolves with the number of files opened.
 */
export async function applyStartBehaviour(startup: 'empty' | 'newModel' | 'recent', recentFiles: readonly string[], deps: StartDeps): Promise<number> {
  if (startup === 'newModel') {
    deps.openNewModelDialog();
    return 0;
  }
  if (startup !== 'recent') return 0;
  let opened = 0;
  for (const path of recentForStart(recentFiles)) {
    try {
      await deps.open(path);
      opened++;
    } catch {
      deps.onMissing(path);
    }
  }
  return opened;
}
