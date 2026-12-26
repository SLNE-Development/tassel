import type { SyncReport } from '../../core/commands/library';
import { getT } from '../../i18n';
import { notifyInfo, notifySuccess } from '../toast';

// Lasting notices about library files that were not overwritten. A notice stays until it is closed and is
// shown once per document, texture and file content: the same file found again (a refresh, the next save)
// does not bring it back, a different content of the file does.

const shown = new Set<string>();

/** Forgets what was shown (for tests). */
export function resetLibraryNotices(): void {
  shown.clear();
}

/** The entries not shown before; remembers them. */
function fresh<T>(items: readonly T[], key: (item: T) => string): T[] {
  return items.filter((item) => {
    const id = key(item);
    if (shown.has(id)) return false;
    shown.add(id);
    return true;
  });
}

/** Textures of a refresh that keep their image although their file differs. */
export function notifyDiffers(differs: SyncReport['differs']): void {
  const items = fresh(differs, (d) => `differs\n${d.documentId}\n${d.textureId}\n${d.file}`);
  if (items.length === 0) return;
  const t = getT().library;
  notifyInfo(t.differsTitle, t.differsKept([...new Set(items.map((d) => d.location))].sort().join(', ')), 0);
}

/**
 * The toast after a save: "saved", or what the save left open (library textures that failed to write, changes the
 * document does not hold). `doc` is the document after the save; `label` is the toast's description.
 */
export function notifySavedResult(doc: { dirty: boolean; state: { textures: Record<string, { name: string } | undefined> } } | undefined, failed: readonly { textureId: string; location: string }[], label: string | undefined): void {
  const t = getT().toasts;
  const names = failed.map(({ textureId, location }) => doc?.state.textures[textureId]?.name ?? location);
  if (names.length > 0) notifyInfo(`${t.savedTexturesNotWritten(names)}${doc?.dirty ? `. ${t.savedStillUnsaved}` : ''}`, label);
  else if (doc?.dirty) notifyInfo(t.savedStillUnsaved, label);
  else notifySuccess(t.saved, label);
}

/** Files a save did not overwrite. (Writes that failed are named by the toast of the save itself.) */
export function notifyNotWritten(documentId: string, library: { skipped?: readonly { textureId: string; location: string; code: string; file: string }[] }): void {
  const items = fresh(library.skipped ?? [], (s) => `skipped\n${documentId}\n${s.textureId}\n${s.code}\n${s.file}`)
    .map((s) => ({ location: s.location, code: s.code }))
    .sort((a, b) => a.location.localeCompare(b.location));
  const t = getT().library;
  // A source that is down has its own advice: an explicit write would go into the project instead.
  const down = items.filter((i) => i.code === 'sourceUnavailable');
  const others = items.filter((i) => i.code !== 'sourceUnavailable');
  if (down.length > 0) notifyInfo(t.sourceDownTitle, t.sourceDown(down), 0);
  if (others.length > 0) notifyInfo(t.notWrittenTitle, t.notWritten(others), 0);
}
