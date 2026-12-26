import { isMinecraft } from '../../core/formats';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { execute, selectDocState, useApp } from '../../app/store';
import { differsFromFile, linkLocation, type LibraryEntry, type LibraryMemory, type TextureLink } from '../../core/textureLibrary';
import type { CuboidFaceName, Doc, Texture, TextureSlot } from '../../core/types';
import { libraryProject, librarySnapshot, onLibraryChange, readLibraryImage, resolveCached, textureLibrary } from '../../texlib';
import { getT } from '../../i18n';
import { notifyError, notifyInfo } from '../toast';

// UI state of the Textures library panel, thumbnails, link status and drag and drop of library textures.

/** The drag data type of a library texture: `location\nsource`. */
export const TEXTURE_DRAG_TYPE = 'application/x-tessel-texture';

export interface DraggedTexture {
  location: string;
  source: string;
}

export function startTextureDrag(event: React.DragEvent, entry: LibraryEntry): void {
  event.dataTransfer.setData(TEXTURE_DRAG_TYPE, `${entry.location}\n${entry.source}`);
  event.dataTransfer.setData('text/plain', entry.location);
  event.dataTransfer.effectAllowed = 'copyLink';
}

/** True while a library texture is dragged over (the data itself is only readable on drop). */
export function isTextureDrag(event: { dataTransfer: DataTransfer | null }): boolean {
  return !!event.dataTransfer?.types.includes(TEXTURE_DRAG_TYPE);
}

export function droppedTexture(event: { dataTransfer: DataTransfer | null }): DraggedTexture | null {
  const raw = event.dataTransfer?.getData(TEXTURE_DRAG_TYPE);
  if (!raw) return null;
  const [location, source] = raw.split('\n');
  return location ? { location, source: source ?? '' } : null;
}

const PANEL_KEY = 'tessel.library.open';

function stored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export interface LibraryUiState {
  panelOpen: boolean;
  /** 'all' or a source id. */
  source: string;
  namespace: string | null;
  folder: string | null;
  search: string;
  /** Picking a library texture for an existing document texture ("locate" / "relink"). */
  relink: { docId: string; textureId: string; name: string } | null;
  /** The texture whose location is being changed in the move dialog. */
  moving: LibraryEntry | null;
  /** Files dropped onto the panel or chosen to import, waiting for a namespace and folder. */
  importing: File[] | null;
  /** Library folder waiting for a "forget" confirmation. */
  busy: boolean;
}

export const useLibraryUi = create<LibraryUiState>(() => ({
  panelOpen: stored(PANEL_KEY) === '1',
  source: 'all',
  namespace: null,
  folder: null,
  search: '',
  relink: null,
  moving: null,
  importing: null,
  busy: false,
}));

export function setLibraryPanelOpen(open: boolean): void {
  useLibraryUi.setState({ panelOpen: open });
  try {
    globalThis.localStorage?.setItem(PANEL_KEY, open ? '1' : '0');
  } catch {
    // Remembering the panel state is a convenience only.
  }
  if (open) void refreshLibrary(false);
}

export function toggleLibraryPanel(): void {
  setLibraryPanelOpen(!useLibraryUi.getState().panelOpen);
}

/** Opens the panel to pick a new file for a document texture. */
export function startRelink(texture: Texture): void {
  const docId = useApp.getState().activeDocId;
  const search = texture.link ? texture.link.path.split('/').pop()! : texture.name;
  useLibraryUi.setState({ relink: { docId, textureId: texture.id, name: texture.name }, search, namespace: null, folder: null });
  setLibraryPanelOpen(true);
}

export async function refreshLibrary(rescan = true): Promise<void> {
  if (!isTauri()) return;
  useLibraryUi.setState({ busy: true });
  try {
    await textureLibrary.entries({ refresh: rescan });
  } catch (error) {
    notifyError(error);
  } finally {
    useLibraryUi.setState({ busy: false });
  }
}

/** The library as last scanned; re-renders when it changes. */
export function useLibraryScans() {
  return useSyncExternalStore(onLibraryChange, librarySnapshot);
}

/** Bumps whenever the library changes (for values derived from the cache). */
function useLibraryVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => onLibraryChange(() => setVersion((v) => v + 1)), []);
  return version;
}

export type LinkStatus = 'embedded' | 'linked' | 'differs' | 'missing' | 'vanilla';

/**
 * The status of a texture whose link resolves to `entry`; `scanned`: the library has been read at all.
 * "differs" is computed: the image differs from the file as last read and saving would not write it over
 * the file (it has pixels the document did not load or write itself).
 */
export function linkStatus(
  memory: LibraryMemory,
  doc: Pick<Doc, 'id' | 'state' | 'past' | 'future'>,
  texture: Pick<Texture, 'id' | 'data' | 'link'>,
  entry: LibraryEntry | null,
  scanned: boolean,
): LinkStatus {
  if (!texture.link) return 'embedded';
  if (!entry) return scanned ? 'missing' : 'linked';
  // Before read-only: the message about a kept image points to the action the status offers.
  if (!entry.readOnly && differsFromFile(memory, doc, texture)) return 'differs';
  return entry.readOnly ? 'vanilla' : 'linked';
}

/** Whether the texture bar offers to write the texture to its file. */
export function canSaveToLibrary(status: LinkStatus, entry: LibraryEntry | null): boolean {
  return (status === 'linked' || status === 'differs') && !entry?.readOnly;
}

/** How a texture of the active document stands with the library. */
export function useLinkStatus(texture: Pick<Texture, 'id' | 'data' | 'link'>): { status: LinkStatus; entry: LibraryEntry | null; documentId: string } {
  // What the documents know of the files is a library change too.
  useLibraryVersion();
  const documentId = useApp((s) => s.activeDocId);
  const doc = useApp((s) => s.docs[s.activeDocId]);
  const entry = texture.link ? resolveCached(texture.link) : null;
  return { status: linkStatus(textureLibrary.memory, doc, texture, entry, librarySnapshot().length > 0), entry, documentId };
}

/** Replaces a texture that differs from its file by the file, dropping the paint layers in one undo step. */
export async function takeLibraryVersion(documentId: string, texture: Pick<Texture, 'id' | 'link'>): Promise<void> {
  await execute('texture.link', { id: texture.id, location: linkLocation(texture.link!) }, { documentId });
}

/** Links a document's textures to the library and names the files that could not be taken. */
export async function linkAllTextures(documentId?: string): Promise<void> {
  const { refused } = (await execute('library.link_all', {}, { documentId })) as { refused: { location: string; reason: 'tooLarge' | 'notPng' | 'damaged' }[] };
  const t = getT().library;
  if (refused.length > 0) notifyInfo(t.title, t.linkRefused(refused), 0);
}

// ---- thumbnails ---------------------------------------------------------------------------------

const thumbnails = new Map<string, Promise<string | null>>();
let running = 0;
const waiting: (() => void)[] = [];

/** At most a few reads at once, so a full grid does not flood the backend. */
async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (running >= 6) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function thumbnailKey(entry: LibraryEntry): string {
  return `${entry.source}|${entry.file}|${entry.modified}`;
}

/** An object URL of the entry's PNG once `visible` (null until loaded or if unreadable). */
export function useLibraryThumbnail(entry: LibraryEntry, visible: boolean): string | null {
  const key = thumbnailKey(entry);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    let promise = thumbnails.get(key);
    if (!promise) {
      promise = limited(async () => {
        const data = await readLibraryImage(entry).catch(() => null);
        if (!data) return null;
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      });
      thumbnails.set(key, promise);
    }
    void promise.then((value) => live && setUrl(value));
    return () => {
      live = false;
    };
  }, [key, visible]);
  return url;
}

// ---- actions ------------------------------------------------------------------------------------

/**
 * Adds a library texture (linked) to the document that is active when this is called (or to `documentId`)
 * and assigns it where given. The command may have to wait for others, and the tab may change meanwhile.
 */
export async function addLibraryTexture(
  dragged: DraggedTexture,
  target: { objects?: string[]; faces?: CuboidFaceName[]; materialId?: string; slot?: TextureSlot } = {},
  documentId = useApp.getState().activeDocId,
): Promise<string | null> {
  try {
    const result = (await execute('texture.add_from_library', { location: dragged.location, ...(dragged.source ? { source: dragged.source } : {}), ...target }, { documentId })) as { id: string };
    return result.id;
  } catch (error) {
    notifyError(error);
    return null;
  }
}

/** Double-click on a library tile: relink the texture being located, else add it (to the selected elements in Minecraft documents). */
export async function applyLibraryEntry(entry: LibraryEntry): Promise<void> {
  const { relink } = useLibraryUi.getState();
  if (relink) {
    useLibraryUi.setState({ relink: null });
    try {
      await execute('texture.link', { id: relink.textureId, location: entry.location, source: entry.source }, { documentId: relink.docId });
    } catch (error) {
      notifyError(error);
    }
    return;
  }
  const state = selectDocState(useApp.getState());
  const elements = isMinecraft(state) ? state.selection.filter((id) => state.objects[id]?.cuboid) : [];
  await addLibraryTexture({ location: entry.location, source: entry.source }, elements.length > 0 ? { objects: elements } : {});
}

/**
 * Writes the files into the library one after the other and returns how many made it; a failure becomes a
 * toast. `data` reads a file as base64 PNG.
 * The library's project follows the active document. If the tab changes between two files, the later ones
 * name the project the import started in, so they fail there rather than land in another one.
 */
export async function importIntoLibrary(files: readonly { name: string; data(): Promise<string> }[], namespace: string, folder: string): Promise<number> {
  const { activeDocId } = useApp.getState();
  const project = await libraryProject();
  let imported = 0;
  for (const file of files) {
    try {
      const data = await file.data();
      // Only then: naming the source also changes which existing files count as a clash.
      const pinned = project && useApp.getState().activeDocId !== activeDocId ? { source: `project:${project.id}` } : {};
      await execute('library.import', { name: file.name, data, namespace, folder, ...pinned });
      imported++;
    } catch (error) {
      notifyError(error);
    }
  }
  return imported;
}

export function locationOf(link: TextureLink): string {
  return linkLocation(link);
}
