import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { useSyncExternalStore } from 'react';
import { useApp } from '../app/store';
import { docFormat } from '../core/formats';
import { setKey, setLibrary } from '../core/sets/library';
import type { AppState } from '../core/types';
import { getT } from '../i18n';

// The desktop side of sets (core/sets/library.ts): reading set and GeoJSON files, keeping the documents that
// include a set up to date when it is saved in Tessel, when the window gets the focus again (the file may
// have been changed outside) and when a document's tab is shown.

let installed = false;

/** GeoJSON files chosen in the dialog; every other path the set reader gets may stand in a file. */
const picked = new Set<string>();

/** Plugs file reading into the set library and keeps included sets fresh. Call once at startup. */
export function installSets(): void {
  if (installed) return;
  installed = true;
  // Sets are included by the path stored in a document, which must not reach a network location.
  if (isTauri()) setLibrary.reader = (path) => invoke<string>(picked.has(path) ? 'read_text_file' : 'read_linked_text_file', { path });
  // A set arrived or changed: everything that shows sets draws again.
  setLibrary.subscribe(() => useApp.setState((app) => ({ ...app })));
  useApp.subscribe((app, previous) => {
    publishSavedSets(app, previous);
    if (app.activeDocId !== previous.activeDocId) void refreshIncluded(app);
  });
  if (typeof window !== 'undefined') window.addEventListener('focus', () => void setLibrary.reloadAll());
}

/** A set document that was just saved replaces the library's copy, so every inclusion shows it at once. */
function publishSavedSets(app: AppState, previous: AppState): void {
  for (const doc of Object.values(app.docs)) {
    if (docFormat(doc.state) !== 'set' || !doc.filePath || doc.dirty) continue;
    const before = previous.docs[doc.id];
    const justSaved = !before || before.dirty || before.filePath !== doc.filePath;
    if (!justSaved) continue;
    const known = setLibrary.get(doc.filePath);
    // Only sets something includes (or that are loaded) need publishing; opening a set file also counts.
    if (known || before?.dirty) setLibrary.put(doc.filePath, doc.name, doc.state);
  }
}

/** Reloads the sets the shown document includes (their files may have changed while it was in the background). */
async function refreshIncluded(app: AppState): Promise<void> {
  const doc = app.docs[app.activeDocId];
  if (!doc || !setLibrary.reader) return;
  const paths = new Set<string>();
  for (const id of doc.state.order) {
    const ref = doc.state.objects[id]?.setRef;
    if (ref && !ref.path.startsWith('builtin:')) paths.add(ref.path);
  }
  for (const shot of doc.state.setShots ?? []) if (!shot.path.startsWith('builtin:')) paths.add(shot.path);
  for (const path of paths) {
    // A set open in a tab with unsaved changes keeps what was saved last.
    const open = Object.values(app.docs).find((d) => d.filePath && setKey(d.filePath) === setKey(path));
    if (open?.dirty) continue;
    await setLibrary.load(path, true).catch(() => undefined);
  }
}

/** Re-renders when the set library changes. */
export function useSetLibrary(): number {
  return useSyncExternalStore(
    (listener) => setLibrary.subscribe(listener),
    () => setLibrary.version,
  );
}

function requireDesktop(): void {
  if (!isTauri()) throw new Error(getT().files.desktopOnly);
}

/** Asks for a set file (.tessel); null if cancelled. */
export async function pickSetFile(): Promise<string | null> {
  requireDesktop();
  const path = await open({ multiple: false, directory: false, filters: [{ name: getT().sets.setFilter, extensions: ['tessel'] }] });
  return typeof path === 'string' ? path : null;
}

/** Asks for a GeoJSON file; null if cancelled. */
export async function pickGeoJsonFile(): Promise<string | null> {
  requireDesktop();
  const path = await open({ multiple: false, directory: false, filters: [{ name: getT().sets.geojsonFilter, extensions: ['geojson', 'json'] }] });
  if (typeof path !== 'string') return null;
  picked.add(path);
  return path;
}
