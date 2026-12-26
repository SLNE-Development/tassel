import { execute, services, useApp } from '../app/store';
import type { SyncReport } from '../core/commands/library';
import { linkLocation } from '../core/textureLibrary';
import type { AppState } from '../core/types';
import { getT } from '../i18n';
import { notifyDiffers } from '../ui/library/libraryNotices';
import { notifyError, notifyInfo } from '../ui/toast';
import { resolveCached, statFiles } from './service';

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
  // Textures that keep their image although the file differs: a lasting notice, once per document, texture and file content.
  notifyDiffers(report.differs);
  if (report.updated.length > 0) notifyInfo(getT().library.updated(report.updated.length));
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

/** Starts watching (desktop app only; call once). */
export function startLibraryWatch(): void {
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
    if (app.docs === previous.docs) return;
    syncNewDocs(app);
    // Documents that are gone: what they knew of the files goes with them (after a running save for them has finished).
    for (const id of Object.keys(previous.docs)) if (!Object.hasOwn(app.docs, id)) services.textureLibrary?.memory.forget(id);
  });
  window.addEventListener('focus', () => {
    if (linkedLocations(useApp.getState()).size > 0) void sync({});
  });
  window.setInterval(() => void poll(), POLL_MS);
}
