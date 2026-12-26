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

/** Whether a read failed because the file (or its folder) is not there, as opposed to being unreadable or broken. */
export function isMissingFile(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /os error (2|3)\b|no such file|cannot find the (file|path)|not found/i.test(text);
}

export interface StartDeps {
  /** Opens a project file, or shows its tab when it is open; rejects when it cannot be read. */
  open(path: string): Promise<unknown>;
  openNewModelDialog(): void;
  /** Puts the list of recent files back in its order, without the files that are gone. */
  setList(list: string[]): void;
  /** A file that failed for another reason (unreadable, broken): told to the user, kept in the list. */
  onError(path: string, error: unknown): void;
}

/**
 * What to show at start when no file was handed to Tessel: nothing (an empty document, as always), the new-model
 * dialog, or the last documents: the newest entries that can be opened, older ones taking the place of those that
 * are gone, until `RECENT_AT_START` are open. The newest ends up as the shown tab. Resolves with the number opened.
 */
export async function applyStartBehaviour(startup: 'empty' | 'newModel' | 'recent', recentFiles: readonly string[], deps: StartDeps): Promise<number> {
  if (startup === 'newModel') {
    deps.openNewModelDialog();
    return 0;
  }
  if (startup !== 'recent') return 0;
  const opened: string[] = [];
  const gone: string[] = [];
  for (const path of recentFiles) {
    if (opened.length >= RECENT_AT_START) break;
    try {
      await deps.open(path);
      opened.push(path);
    } catch (error) {
      if (isMissingFile(error)) gone.push(path);
      else deps.onError(path, error);
    }
  }
  // Each file opened in its own tab and became the shown one: show the newest again.
  if (opened.length > 1) await deps.open(opened[0]).catch((error) => deps.onError(opened[0], error));
  // Opening noted every file as the newest: the list is what it was, without the files that are gone.
  if (opened.length > 0 || gone.length > 0) deps.setList(recentFiles.filter((path) => !gone.includes(path)));
  return opened.length;
}
