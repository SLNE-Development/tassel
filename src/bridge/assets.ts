// Asset files on disk (core/assets): reading them for asset.define / asset.reload, and reloading linked assets
// when their file changes. There is no file system watcher in the backend: like the texture library
// (src/texlib/watch.ts), the files' modification times are polled while the window has focus.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { execute, useApp } from '../app/store';
import type { AppState, AssetFileService } from '../core/types';
import { getT } from '../i18n';
import { notifyError, notifyInfo } from '../ui/toast';

const POLL_MS = 2500;

/** Reads .tessel files through the backend (which also unpacks compressed ones and refuses network paths, as
 * asset paths are stored in documents). Null outside the desktop app. */
export function createAssetFileService(): AssetFileService | null {
  if (!isTauri()) return null;
  return { read: (path) => invoke<string>('read_linked_text_file', { path }) };
}

/** Every asset with a file in the open documents: path -> [document id, asset id] pairs. */
function linkedAssets(app: AppState): Map<string, { docId: string; assetId: string }[]> {
  const byPath = new Map<string, { docId: string; assetId: string }[]>();
  for (const doc of Object.values(app.docs)) {
    for (const asset of Object.values(doc.state.assets ?? {})) {
      if (!asset.path) continue;
      byPath.set(asset.path, [...(byPath.get(asset.path) ?? []), { docId: doc.id, assetId: asset.id }]);
    }
  }
  return byPath;
}

/** `${docId}\n${path}` of the links the backend was already asked about. Once is enough: the chosen shares only
 * grow, so a path that was not refused never is later. */
const asked = new Set<string>();

/** Says why linked assets on a network location do not reload, in one message per document for the links found
 * together (on opening, all of them), each link only once: the backend leaves such a path alone unless the user chose a file from its share in this session (src-tauri/src/shares.rs). */
async function reportRefused(paths: readonly string[], byPath: Map<string, { docId: string; assetId: string }[]>): Promise<void> {
  const unasked = paths.flatMap((path) => {
    const keys = byPath.get(path)!.map((use) => `${use.docId}\n${path}`).filter((key) => !asked.has(key));
    return keys.length > 0 ? [{ path, keys: new Set(keys) }] : [];
  });
  if (unasked.length === 0) return;
  const refused = await invoke<boolean[]>('refused_paths', { paths: unasked.map((u) => u.path) });
  const byDoc = new Map<string, string[]>();
  unasked.forEach(({ path, keys }, i) => {
    for (const key of keys) asked.add(key);
    if (!refused[i]) return;
    for (const docId of new Set(byPath.get(path)!.map((use) => use.docId))) {
      if (keys.has(`${docId}\n${path}`)) byDoc.set(docId, [...(byDoc.get(docId) ?? []), path]);
    }
  });
  for (const [first, ...more] of byDoc.values()) notifyError(getT().prefabs.linkRefused(first, more.length));
}

/** Modification time per asset file the last time it was polled. */
const seen = new Map<string, number | null>();
let busy = false;

/** Reloads the assets of the changed files in every open document that uses them. */
async function reload(paths: readonly string[], byPath: Map<string, { docId: string; assetId: string }[]>): Promise<void> {
  let count = 0;
  for (const path of paths) {
    for (const { docId, assetId } of byPath.get(path) ?? []) {
      try {
        await execute('asset.reload', { asset: assetId }, { documentId: docId });
        count++;
      } catch (error) {
        notifyError(error);
      }
    }
  }
  if (count > 0) notifyInfo(getT().prefabs.reloaded(count));
}

async function poll(): Promise<void> {
  if (busy || document.hidden || !document.hasFocus()) return;
  const byPath = linkedAssets(useApp.getState());
  if (byPath.size === 0) return;
  busy = true;
  try {
    const paths = [...byPath.keys()];
    const times = await invoke<(number | null)[]>('project_file_times', { paths });
    const changed: string[] = [];
    paths.forEach((path, i) => {
      const before = seen.get(path);
      seen.set(path, times[i]);
      if (before !== undefined && before !== times[i] && times[i] !== null) changed.push(path);
    });
    // No time: the file is missing, or the path is refused.
    await reportRefused(paths.filter((_, i) => times[i] === null), byPath);
    if (changed.length > 0) await reload(changed, byPath);
  } catch {
    // The backend is not there (plain browser) or a path is not allowed: nothing to watch.
  } finally {
    busy = false;
  }
}

/** Starts watching asset files (desktop app only; call once). */
export function startAssetWatch(): void {
  if (!isTauri()) return;
  window.setInterval(() => void poll(), POLL_MS);
  window.addEventListener('focus', () => void poll());
}
