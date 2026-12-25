import type { SyncReport } from '../../core/commands/library';
import { getT } from '../../i18n';
import { notifyInfo } from '../toast';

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

/** What a save did not write of a document's linked textures: files it must not overwrite, and writes that failed. */
export function notifyNotWritten(documentId: string, library: { failed?: readonly { textureId: string; location: string; error: string }[]; skipped?: readonly { textureId: string; location: string; file: string }[] }): void {
  const skipped = fresh(library.skipped ?? [], (s) => `skipped\n${documentId}\n${s.textureId}\n${s.file}`).map((s) => ({ location: s.location }));
  const failed = fresh(library.failed ?? [], (f) => `failed\n${documentId}\n${f.textureId}\n${f.error}`).map((f) => ({ location: f.location, error: f.error }));
  const items = [...skipped, ...failed].sort((a, b) => a.location.localeCompare(b.location));
  if (items.length === 0) return;
  const t = getT().library;
  notifyInfo(t.notWrittenTitle, t.notWritten(items), 0);
}
