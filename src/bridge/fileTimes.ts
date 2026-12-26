// When the file of an open document was last changed on disk, as far as this session knows: taken when the
// document is loaded and after every save. Before a save to the document's own file the time is looked up
// again; a different one means somebody else wrote the file since (a pull, another program, another tab).
//
// Kept apart from the document: it is not content, so it must not mark the document unsaved or make undo steps.
import { invoke } from '@tauri-apps/api/core';
import { useApp } from '../app/store';
import { samePath } from '../ui/projects/projectModel';

export interface Remembered {
  path: string;
  /** Milliseconds since 1970; null: not known (missing file, network path the user did not choose, no desktop app). */
  time: number | null;
}

const remembered = new Map<string, Remembered>();

/** The modification time of a .tessel file, or null if it cannot be told. Never throws. */
export async function diskTime(path: string): Promise<number | null> {
  if (!path.toLowerCase().endsWith('.tessel')) return null;
  try {
    const times = await invoke<(number | null)[]>('project_file_times', { paths: [path] });
    const time = Array.isArray(times) ? times[0] : null;
    return typeof time === 'number' ? time : null;
  } catch {
    return null;
  }
}

/** Remembers `time` as the state of the file of `docId`, and forgets documents that are gone. */
export function rememberFileTime(docId: string, path: string, time: number | null): void {
  const { docs } = useApp.getState();
  for (const id of remembered.keys()) if (!(id in docs)) remembered.delete(id);
  remembered.set(docId, { path, time });
}

/** Looks the time up now and remembers it: after a file was written or read. */
export async function rememberDiskTime(docId: string, path: string): Promise<void> {
  rememberFileTime(docId, path, await diskTime(path));
}

/**
 * Whether the file `path` of a document was changed on disk since the document last read or wrote it. An unknown
 * time, remembered or current, means unknown and not changed: the user is never asked on a guess.
 */
export async function changedOnDisk(docId: string, path: string): Promise<boolean> {
  const before = remembered.get(docId);
  if (!before || before.time === null || !samePath(before.path, path)) return false;
  const now = await diskTime(path);
  return now !== null && now !== before.time;
}

/** Whether the file still has the time `entry` remembers: it was not written since. Unknown (either time) is false. */
export async function unchangedSince(entry: Remembered): Promise<boolean> {
  return entry.time !== null && (await diskTime(entry.path)) === entry.time;
}

/** What is remembered for a document, to carry it over to the document that replaces it (reopening a closed tab). */
export function peekFileTime(docId: string): Remembered | undefined {
  return remembered.get(docId);
}

/** Remembers what `peekFileTime` returned, for another document. */
export function restoreFileTime(docId: string, entry: Remembered): void {
  rememberFileTime(docId, entry.path, entry.time);
}
