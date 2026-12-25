import { execute, services, useApp } from '../app/store';
import type { SyncReport } from '../core/commands/library';
import { isOutdated, linkLocation } from '../core/textureLibrary';
import type { AppState } from '../core/types';
import { getT } from '../i18n';
import { notifyError, notifyInfo } from '../ui/toast';
import { onOutdatedMark, resolveCached, statFiles } from './service';

// Keeps linked textures in step with their files: a document that opens is synced right away, the
// window getting focus rescans, and while it is focused the linked files are polled for changes.

const POLL_MS = 2500;

function linkedLocations(app: AppState): Map<string, { namespace: string; path: string }> {
  const links = new Map<string, { namespace: string; path: string }>();
  for (const doc of Object.values(app.docs)) {
    for (const texture of Object.values(doc.state.textures)) if (texture.link) links.set(linkLocation(texture.link), texture.link);
  }
  return links;
}

let syncing = 0;
let queue: Promise<void> = Promise.resolve();

/** What a refresh changed, or could not change. */
export function notifySync(report: SyncReport): void {
  const t = getT().library;
  // Sorted and kept open: the same conflicts, found again, are the same notice.
  if (report.conflicts.length > 0) notifyInfo(t.conflictTitle, t.conflict(report.conflicts.map((c) => c.location).sort().join(', ')), 0);
  else if (report.updated.length > 0) notifyInfo(t.updated(report.updated.length));
}

/** Textures that were left as they are although their file differs. */
export function notifyKept(locations: string[]): void {
  const t = getT().library;
  notifyInfo(t.outdatedTitle, t.outdatedKept([...locations].sort().join(', ')), 0);
}

/** Runs `library.refresh` and tells the user what changed. */
async function refresh(params: { documentIds?: string[]; locations?: string[] }): Promise<void> {
  syncing++;
  try {
    notifySync((await execute('library.refresh', params)) as SyncReport);
  } catch (error) {
    notifyError(error);
  } finally {
    syncing--;
  }
}

/** Refreshes after any such refresh already waiting, so that focus and polling do not pile them up. */
function sync(params: { locations?: string[] }): Promise<void> {
  queue = queue.then(() => refresh(params));
  return queue;
}

/** The modification time of each linked file the last time it was polled. */
const seen = new Map<string, number | null>();

async function poll(): Promise<void> {
  if (document.hidden || !document.hasFocus() || syncing > 0) return;
  const links = linkedLocations(useApp.getState());
  if (links.size === 0) return;
  const bySource = new Map<string, { location: string; file: string }[]>();
  for (const [location, link] of links) {
    const entry = resolveCached(link);
    if (!entry || entry.sourceKind === 'vanilla') continue;
    bySource.set(entry.source, [...(bySource.get(entry.source) ?? []), { location, file: entry.file }]);
  }
  const changed: string[] = [];
  for (const [source, items] of bySource) {
    const times = await statFiles(
      source,
      items.map((i) => i.file),
    ).catch(() => null);
    if (!times) continue;
    items.forEach((item, i) => {
      const before = seen.get(item.location);
      seen.set(item.location, times[i]);
      if (before !== undefined && before !== times[i]) changed.push(item.location);
    });
  }
  if (changed.length > 0) await sync({ locations: changed });
}

/**
 * Turns marks of outdated textures into one `notify` per batch, for every path that leaves one behind
 * (refresh, import over a file, saving another document). It waits for the running command first: an
 * import that links marks the texture and then gives it the new image.
 */
export function outdatedNotifier(notify: (locations: string[]) => void): (documentId: string, textureId: string, data: string) => void {
  let marks: { documentId: string; textureId: string; data: string }[] = [];
  const flush = () => {
    const locations = new Set<string>();
    for (const { documentId, textureId, data } of marks) {
      const texture = useApp.getState().docs[documentId]?.state.textures[textureId];
      if (texture?.link && texture.data === data && isOutdated(services.textureLibrary!, documentId, texture)) locations.add(linkLocation(texture.link));
    }
    marks = [];
    if (locations.size > 0) notify([...locations]);
  };
  return (documentId, textureId, data) => {
    // A read-only command queued behind the running one; asked for after it was queued, hence the microtask.
    if (marks.push({ documentId, textureId, data }) === 1) queueMicrotask(() => void execute('document.list').then(flush).catch(notifyError));
  };
}

/** Starts watching (desktop app only; call once). */
export function startLibraryWatch(): void {
  onOutdatedMark(outdatedNotifier(notifyKept));
  const synced = new Set<string>();
  const syncNewDocs = (app: AppState) => {
    const fresh = Object.values(app.docs).filter((doc) => !synced.has(doc.id));
    for (const doc of fresh) synced.add(doc.id);
    const withLinks = fresh.filter((doc) => Object.values(doc.state.textures).some((t) => t.link)).map((doc) => doc.id);
    // Into the command queue at once, so that no edit or save gets in before it. The microtask lets the
    // command that opened the document reach the queue first.
    if (withLinks.length > 0) queueMicrotask(() => void refresh({ documentIds: withLinks }));
  };
  syncNewDocs(useApp.getState());
  useApp.subscribe((app, previous) => {
    if (app.docs !== previous.docs) syncNewDocs(app);
  });
  window.addEventListener('focus', () => {
    if (linkedLocations(useApp.getState()).size > 0) void sync({});
  });
  window.setInterval(() => void poll(), POLL_MS);
}
