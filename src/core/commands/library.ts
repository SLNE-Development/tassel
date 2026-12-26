import { isMinecraft, MINECRAFT_ONLY } from '../formats';
import { z } from 'zod';
import { base64ImageSize } from '../imageInfo';
import { MAX_TEXTURE_SIZE, defaultMaterial, textureDataProblem } from '../materials';
import { withFaceTexture, withJavaRefs } from '../minecraft/cuboid';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { textureLocation } from '../minecraft/javaExport';
import { resolveMaterialId, resolveObjectIds } from '../refs';
import { activeDoc, newId, own, uniqueName, withDoc } from '../state';
import {
  baseImage,
  filterEntries,
  fingerprint,
  linkLocation,
  linkName,
  lookBack,
  mayOverwrite,
  parseTextureLocation,
  relinkedFields,
  resolveLink,
  sameLink,
  textureLink,
  validFolder,
  validNamespace,
  type LibraryEntry,
  type SkipCode,
  type TextureLibraryService,
  type TextureLink,
} from '../textureLibrary';
import { cuboidFaces, textureSlots } from '../types';
import type { AppState, CuboidFaceName, Doc, DocState, Texture } from '../types';
import { resolveTextureId } from './cuboid';
import { replaceMaterial } from './material';
import { shownMaterials } from '../assets/model';
import { defineCommand, docState, runCommand, updateDocState, type CommandContext } from './registry';

// The texture library (core/textureLibrary.ts): browsing, importing and moving library files, and
// documents' textures linked to them. All file access goes through `services.textureLibrary`.

function library(ctx: CommandContext): TextureLibraryService {
  const service = ctx.services.textureLibrary;
  if (!service) throw new Error('The texture library is only available in the desktop app');
  return service;
}

const locationParam = z
  .string()
  .min(1)
  .describe('Resource location "namespace:folder/name" (e.g. "surf_textures:block/rock"); without a namespace the project\'s default namespace, else minecraft, is used.');

/** Parses a location with the project's default namespace. */
async function parseLocation(ctx: CommandContext, text: string): Promise<TextureLink> {
  const hasNamespace = text.includes(':') || /(^|\/)assets\//.test(text);
  const namespace = hasNamespace ? undefined : ((await library(ctx).config().catch(() => null))?.config.textures.defaultNamespace ?? undefined);
  return parseTextureLocation(text, namespace ?? 'minecraft');
}

function entrySummary(entry: LibraryEntry) {
  return {
    location: entry.location,
    source: entry.source,
    sourceKind: entry.sourceKind,
    file: entry.file,
    width: entry.width,
    height: entry.height,
    bytes: entry.size,
    modified: entry.modified,
    readOnly: entry.readOnly,
    ...(entry.animation ? { animation: entry.animation } : {}),
  };
}

/** Why a library file cannot become the image of a texture. */
export type RefusedReason = 'tooLarge' | 'notPng' | 'damaged';

/** A refused image; the message of the error a command gives for it. */
class RefusedImage extends Error {
  constructor(
    readonly reason: RefusedReason,
    message: string,
  ) {
    super(message);
  }
}

/** Size of a PNG from its header, checked against the data; a `RefusedImage` if no texture can hold it. */
function checkPng(data: string): { width: number; height: number } | RefusedImage {
  const problem = textureDataProblem('image/png', data);
  if (problem === 'signature') return new RefusedImage('notPng', 'The image is not a PNG file');
  if (problem === 'tooLarge') return new RefusedImage('tooLarge', 'The image data is too large');
  if (problem) return new RefusedImage('damaged', `The image data is ${problem === 'empty' ? 'empty' : 'not valid base64'}`);
  const size = base64ImageSize(data);
  if (!size || size.width < 1 || size.height < 1) return new RefusedImage('damaged', 'The PNG has no readable size (damaged file?)');
  if (size.width > MAX_TEXTURE_SIZE || size.height > MAX_TEXTURE_SIZE) {
    return new RefusedImage('tooLarge', `The image is ${size.width} x ${size.height} pixels; the limit of a texture is ${MAX_TEXTURE_SIZE} x ${MAX_TEXTURE_SIZE}`);
  }
  return size;
}

function pngSize(data: string): { width: number; height: number } {
  const size = checkPng(data);
  if (size instanceof RefusedImage) throw size;
  return size;
}

/** pngSize of a library file that was just read, for a command that refuses a file it cannot use. */
function fileSize(link: TextureLink, data: string): { width: number; height: number } {
  const size = checkPng(data);
  if (!(size instanceof RefusedImage)) return size;
  throw new RefusedImage(size.reason, `${linkLocation(link)}: ${size.message}`);
}

/** Reads a library file and notes that the session has read it. Reading does not make the file known to any document. */
async function readFile(lib: TextureLibraryService, link: TextureLink, source?: string): Promise<{ entry: LibraryEntry; data: string } | null> {
  const file = await lib.read(link, source ? { source } : undefined);
  if (file) lib.memory.markRead(linkLocation(link), file.data);
  return file;
}

interface Image {
  data: string;
  width: number;
  height: number;
}

/**
 * The `animation` of a texture that takes a library file's image: the file's, else `kept`. Only a
 * vertical strip of square frames can hold one (a project with any other does not load).
 */
function animationField(file: LibraryEntry['animation'], kept: Texture['animation'], size: { width: number; height: number }): Pick<Texture, 'animation'> {
  const animation = file ? { frametime: Math.min(file.frametime, 100_000), interpolate: file.interpolate } : kept;
  return animation && size.height % size.width === 0 ? { animation } : {};
}

/**
 * Replaces a texture's image in a document's current state AND in its undo history wherever the
 * texture was linked to `link` and still had `oldData`, so undo does not bring back pixels the file no
 * longer has (states from before the link keep their own image). Not an undo
 * step of its own and does not make the document dirty. A state with paint layers is left as it is
 * when the image differs, as nothing could bring the layers back; `kept` is told about it.
 */
function replaceImage(
  app: AppState,
  docId: string,
  textureId: string,
  link: TextureLink,
  oldData: string,
  image: Image,
  fileAnimation: LibraryEntry['animation'],
  kept: () => void,
  swapped: Swapped = new Map(),
): AppState {
  const doc = app.docs[docId];
  const swap = (state: DocState, onKept = kept): DocState => swapState(state, textureId, link, oldData, image, fileAnimation, swapped, onKept);
  const savedState = doc.savedState ? { savedState: swap(doc.savedState, () => {}) } : {};
  return withDoc(app, { ...doc, ...savedState, state: swap(doc.state), past: doc.past.map((state) => swap(state)), future: doc.future.map((state) => swap(state)) });
}

/** Snapshots that shared their textures still do afterwards (`sameFileContent` compares by reference): old textures object to its replacement. One map per texture. */
type Swapped = Map<DocState['textures'], DocState['textures']>;

/** One state with the texture's image replaced (see `replaceImage`); the same state if it does not show `oldData` for `link`. */
function swapState(state: DocState, textureId: string, link: TextureLink, oldData: string, image: Image, fileAnimation: LibraryEntry['animation'], swapped: Swapped, onKept: () => void): DocState {
  const texture = own(state.textures, textureId);
  if (!texture || !sameLink(texture.link, link) || texture.data !== oldData) return state;
  if (texture.layers?.length && image.data !== oldData) {
    onKept();
    return state;
  }
  let textures = swapped.get(state.textures);
  if (!textures) {
    const { animation, ...rest } = texture;
    const next: Texture = { ...rest, ...image, ...animationField(fileAnimation, animation, image) };
    textures = { ...state.textures, [textureId]: next };
    swapped.set(state.textures, textures);
  }
  return { ...state, textures };
}

/** Whether any state (current, undo or redo) of the document is not the same one as in `before`. */
function statesChanged(before: Doc, after: Doc): boolean {
  const same = (a: readonly DocState[], b: readonly DocState[]) => a.length === b.length && a.every((state, i) => state === b[i]);
  return before.state !== after.state || !same(before.past, after.past) || !same(before.future, after.future);
}

/**
 * Gives a library file's new image to every open texture linked to it that still showed the old one
 * (`before`), so that undo and redo do not bring the old image back as if it were the file. A texture that is
 * linked like that only in the undo or redo history counts too. Every document that took the image knows
 * it from now on. Textures with paint layers keep the old image: they differ from the file until the
 * document takes it. `writer` is the texture whose painting was written: its own history keeps the older
 * pixels, so that undoing the painting and saving writes them; its `snapshot` (the state that was saved) is
 * updated like the document, and returned.
 */
function updateLinkedCopies(
  ctx: CommandContext,
  link: TextureLink,
  before: string,
  image: Image,
  animation: LibraryEntry['animation'],
  writer?: { docId: string; textureId: string; snapshot?: DocState },
): DocState | undefined {
  let snapshot = writer?.snapshot;
  const took = new Set<string>();
  ctx.set((app) => {
    let next = app;
    for (const doc of Object.values(app.docs)) {
      const ids = new Set<string>();
      for (const state of [doc.state, ...doc.past, ...doc.future]) {
        for (const t of Object.values(state.textures)) if (sameLink(t.link, link) && t.data === before) ids.add(t.id);
      }
      if (doc.id === writer?.docId) ids.delete(writer.textureId);
      for (const id of ids) {
        const swapped: Swapped = new Map();
        next = replaceImage(next, doc.id, id, link, before, image, animation, () => {}, swapped);
        // The saved snapshot of the writer keeps sharing its textures with the document.
        if (snapshot && doc.id === writer?.docId) snapshot = swapState(snapshot, id, link, before, image, animation, swapped, () => {});
      }
      if (ids.size > 0 && statesChanged(doc, next.docs[doc.id])) took.add(doc.id);
    }
    return next;
  });
  for (const docId of took) library(ctx).memory.learn(docId, linkLocation(link), image.data);
  return snapshot;
}

export interface SyncReport {
  updated: { documentId: string; textureId: string; location: string }[];
  missing: { documentId: string; textureId: string; location: string }[];
  /** Linked textures with pixel changes of their own that the next save writes to their file. */
  unsaved: { documentId: string; textureId: string; location: string }[];
  /**
   * Linked textures that keep their image although their file has a different one, and that saving does not
   * write over the file: it has pixels the document did not load or write itself, or paint layers keep the
   * image, or (`reason`) the file is refused (not a PNG, damaged, too large). `file` identifies the file's content.
   */
  differs: { documentId: string; textureId: string; location: string; reason?: RefusedReason; file: string }[];
}

/** The textures with this link in every state of a document (current, undo and redo). */
function linkedHistory(doc: Doc, textureId: string, link: TextureLink): Texture[] {
  return [doc.state, ...doc.past, ...doc.future].flatMap((state) => {
    const texture = own(state.textures, textureId);
    return texture && sameLink(texture.link, link) ? [texture] : [];
  });
}

interface FileNow extends Image {
  animation: LibraryEntry['animation'];
  readOnly: boolean;
  /** The location had not been read in this session before. */
  first: boolean;
  fingerprint: string;
  /** Set when no document can hold the image: it is left alone, the file with it would not open again. */
  refused?: RefusedImage;
}

/**
 * Brings linked textures of open documents up to date with their library files. A texture follows its file
 * when nothing of its own is in the way: no state of its history has paint layers, all show the same image,
 * and the document knows that image (it loaded, took or wrote it) or it is the first read of the file in
 * this session. Anything else keeps its image: `unsaved` if saving would write it, `differs` if saving
 * would not (the file has pixels the document does not know). Reading never makes a file known to a
 * document that keeps its image.
 */
export async function syncLinkedTextures(ctx: CommandContext, opts: { documentIds?: readonly string[]; locations?: readonly string[]; rescan?: boolean } = {}): Promise<SyncReport> {
  const lib = library(ctx);
  if (opts.rescan !== false) await lib.entries({ refresh: true });
  const report: SyncReport = { updated: [], missing: [], unsaved: [], differs: [] };
  const wanted = opts.locations ? new Set(opts.locations) : null;
  const files = new Map<string, Promise<FileNow | null>>();
  const docs = Object.values(ctx.get().docs).filter((d) => !opts.documentIds || opts.documentIds.includes(d.id));
  // One unreadable file must not leave the other textures unchecked: thrown after all of them.
  let failure: { error: unknown } | null = null;
  for (const doc of docs) {
    for (const texture of Object.values(doc.state.textures)) {
      if (!texture.link) continue;
      const link = texture.link;
      const location = linkLocation(link);
      if (wanted && !wanted.has(location)) continue;
      if (!files.has(location)) {
        const first = !lib.memory.wasRead(location);
        files.set(
          location,
          readFile(lib, link).then((file) => {
            if (!file) return null;
            const size = checkPng(file.data);
            const base = { data: file.data, animation: file.entry.animation, readOnly: file.entry.readOnly, first, fingerprint: fingerprint(file.data) };
            return size instanceof RefusedImage ? { ...base, width: 0, height: 0, refused: size } : { ...base, ...size };
          }),
        );
      }
      let file;
      try {
        file = await files.get(location)!;
      } catch (error) {
        failure ??= { error };
        continue;
      }
      const item = { documentId: doc.id, textureId: texture.id, location };
      if (!file) {
        report.missing.push(item);
        continue;
      }
      if (file.refused) {
        report.differs.push({ ...item, reason: file.refused.reason, file: file.fingerprint });
        continue;
      }
      // Re-read: an earlier await may have let another change in.
      const now = ctx.get().docs[doc.id];
      const current = now && own(now.state.textures, texture.id);
      if (!now || !current || !sameLink(current.link, link)) continue;
      if (file.data === current.data) {
        lib.memory.learn(doc.id, location, file.data);
        continue;
      }
      const history = linkedHistory(now, current.id, link);
      const follows =
        current.data === MISSING_TEXTURE_PNG ||
        (!history.some((t) => t.layers?.length) && history.every((t) => t.data === current.data) && (lib.memory.knows(doc.id, location, current.data) || (file.first && !file.readOnly)));
      if (follows) {
        const image = { data: file.data, width: file.width, height: file.height };
        let kept = false;
        ctx.set((app) => replaceImage(app, doc.id, texture.id, link, current.data, image, file.animation, () => (kept = true)));
        if (kept) report.differs.push({ ...item, file: file.fingerprint });
        else {
          lib.memory.learn(doc.id, location, file.data);
          report.updated.push(item);
        }
        continue;
      }
      // Kept: pixels painted onto a read-only (vanilla) texture are never replaced, and they cannot be saved there either.
      const base = baseImage(lib.memory, doc.id, current, lookBack(now));
      if (file.readOnly || mayOverwrite(lib.memory, doc.id, location, base, file.data)) report.unsaved.push(item);
      else report.differs.push({ ...item, file: file.fingerprint });
    }
  }
  if (failure) throw failure.error;
  return report;
}

/** Why a texture was not written, for the editor's own texts: the file has pixels the document does not know, the file is refused, a second texture on one file, or a library source is unavailable. */
export type { SkipCode };

/** A skipped texture whose painting keeps the document unsaved, and why it was skipped. */
export interface KeptWrite {
  textureId: string;
  code: SkipCode;
}

/** What writing the library files of a document's linked textures did. */
export interface LibraryWrites {
  written: { textureId: string; location: string; file: string }[];
  failed: { textureId: string; location: string; error: string }[];
  /** Not written: the file is not what the document knows (`reason`), or cannot be used. `file` identifies the file's content. */
  skipped?: { textureId: string; location: string; reason: string; code: SkipCode; file: string }[];
}

/**
 * Writes the linked textures of a document whose pixels changed back into their library files, but never
 * over a file the document does not know. The file is read now. It is written when it is missing (and the
 * document knew it), when it still is what the texture's image goes back to (`baseImage`: walking the saved
 * state, then the undo history), or when it is what the document wrote itself last (so undoing its own saved
 * painting writes the older pixels). A file that is refused (not a PNG, damaged, too large) or cannot be read
 * is never written. `only` is the explicit write of one texture, which always writes.
 * `snapshot` is the state a project file was written from (default: the document's state); `state` of the
 * result is that snapshot, with the other textures of the document that showed the replaced file now showing the new one.
 * Only textures with something to write count: their image is not what the file was last seen to hold. Read-only
 * entries are not read (the write fails as it always did). A missing file is not re-created while a library source
 * is unavailable. `unsaved` names the skipped textures that hold painting of the document (an image it neither knows
 * nor had when it was last saved or loaded); the others do not keep the document unsaved.
 * The document may be closed while this runs; its memory is kept until this has finished.
 */
export async function writeLinkedTextures(ctx: CommandContext, doc: Doc, opts: { only?: string; snapshot?: DocState } = {}): Promise<LibraryWrites & { state: DocState; unsaved: KeptWrite[] }> {
  const release = library(ctx).memory.hold(doc.id);
  try {
    return await writeTextures(ctx, doc, opts);
  } finally {
    release();
  }
}

async function writeTextures(ctx: CommandContext, doc: Doc, opts: { only?: string; snapshot?: DocState }): Promise<LibraryWrites & { state: DocState; unsaved: KeptWrite[] }> {
  const lib = library(ctx);
  const { memory } = lib;
  const { only } = opts;
  const snapshot = opts.snapshot ?? doc.state;
  const history = lookBack(doc, snapshot);
  let state = snapshot;
  const written: LibraryWrites['written'] = [];
  const failed: LibraryWrites['failed'] = [];
  const skipped: NonNullable<LibraryWrites['skipped']> = [];
  const unsaved: KeptWrite[] = [];
  /** Nothing to write: the image is what the file was last seen to hold, or, before any read, what the document loaded, saved or knows. */
  const unchanged = (t: Texture): boolean => {
    const location = linkLocation(t.link!);
    const latest = memory.latest(location);
    return latest !== undefined ? latest === t.data : doc.savedState?.textures[t.id]?.data === t.data || memory.knows(doc.id, location, t.data);
  };
  const candidates = only
    ? [own(snapshot.textures, only)].filter((t): t is Texture => t !== undefined)
    : Object.values(snapshot.textures).filter((t) => t.link && t.mimeType === 'image/png' && t.data !== MISSING_TEXTURE_PNG && (memory.isKept(doc.id, t.id, t.data) || !unchanged(t)));
  /** Not written: it stays unsaved if the image is the document's own painting, also on every later save (until it is written or changes). */
  const skip = (texture: Texture, location: string, code: SkipCode, reason: string, file: string) => {
    skipped.push({ textureId: texture.id, location, reason, code, file });
    if (memory.isKept(doc.id, texture.id, texture.data) || (!memory.knows(doc.id, location, texture.data) && doc.savedState?.textures[texture.id]?.data !== texture.data)) {
      unsaved.push({ textureId: texture.id, code });
      if (!only) memory.keep(doc.id, texture.id, location, texture.data, code);
    }
  };
  // Each file is read once, all of them at the same time, before anything is written. Read-only entries are not read.
  const entries = candidates.length > 0 ? await lib.entries().catch(() => []) : [];
  const readOnly = new Set(candidates.flatMap((t) => (t.link && resolveLink(entries, t.link)?.readOnly ? [linkLocation(t.link)] : [])));
  const files = new Map<string, { file: { entry: LibraryEntry; data: string } | null } | { error: unknown }>();
  await Promise.all(
    [...new Set(candidates.flatMap((t) => (t.link ? [t.link] : [])).map((l) => linkLocation(l)))]
      .filter((location) => !readOnly.has(location))
      .map(async (location) => {
        const link = candidates.find((t) => t.link && linkLocation(t.link) === location)!.link!;
        files.set(location, await readFile(lib, link).then((file) => ({ file }), (error: unknown) => ({ error })));
      }),
  );
  let sourcesUp: Promise<boolean> | undefined;
  const allSourcesUp = () => (sourcesUp ??= lib.sources().then((all) => all.every((s) => s.available || s.kind === 'vanilla')).catch(() => false));
  const wrote = new Map<string, string>();
  for (const texture of candidates) {
    if (!texture.link) continue;
    const link = texture.link;
    const location = linkLocation(link);
    try {
      if (only) {
        if (texture.mimeType !== 'image/png') throw new Error('Only PNG textures can be written to the library');
        if (texture.data === MISSING_TEXTURE_PNG) throw new Error(`Texture "${texture.name}" only holds the missing-texture placeholder: it is not written over the library file`);
      }
      const read = files.get(location);
      // An explicit write goes ahead whatever cannot be read: it is the user's word.
      if (read && 'error' in read && !only) throw read.error;
      const file = read && 'file' in read ? read.file : null;
      const fileFingerprint = file ? fingerprint(file.data) : '';
      if (!only && !readOnly.has(location)) {
        if (file?.data === texture.data) {
          // The file holds the image: nothing is left to keep.
          memory.learn(doc.id, location, file.data);
          memory.unkeep(doc.id, texture.id);
          continue;
        }
        if (wrote.has(location)) {
          // Two textures of one document on one file: the first one written wins.
          if (texture.data === wrote.get(location)) memory.unkeep(doc.id, texture.id);
          else skip(texture, location, 'sameFile', 'Another texture of this document was already written to the same library file', fingerprint(wrote.get(location)!));
          continue;
        }
        if (file) {
          const size = checkPng(file.data);
          if (size instanceof RefusedImage) {
            skip(texture, location, 'refused', `The library file cannot be used as an image and is not overwritten: ${size.message}`, fileFingerprint);
            continue;
          }
          if (!mayOverwrite(memory, doc.id, location, baseImage(memory, doc.id, texture, history), file.data)) {
            skip(texture, location, 'differs', 'The library file has pixels this document did not load or write itself, so it was not overwritten', fileFingerprint);
            continue;
          }
          // A file that is gone is only written again if the document knew it, and not while a source is unavailable (the write would go to the project).
        } else if (!mayOverwrite(memory, doc.id, location, undefined, null)) continue;
        else if (!(await allSourcesUp())) {
          skip(texture, location, 'sourceUnavailable', 'A library source is unavailable, so the file was not written', '');
          continue;
        }
      }
      const entry = await lib.write(link, texture.data);
      memory.wrote(doc.id, location, texture.data);
      wrote.set(location, texture.data);
      written.push({ textureId: texture.id, location, file: entry.file });
      if (file && file.data !== texture.data) {
        const image = { data: texture.data, width: texture.width, height: texture.height };
        state = updateLinkedCopies(ctx, link, file.data, image, entry.animation, { docId: doc.id, textureId: texture.id, snapshot: state }) ?? state;
      }
    } catch (error) {
      failed.push({ textureId: texture.id, location, error: error instanceof Error ? error.message : String(error) });
      // Painting that a save skipped before is still not in the file: it stays kept.
      const code = memory.keptReason(doc.id, texture.id);
      if (!only && code && memory.isKept(doc.id, texture.id, texture.data)) unsaved.push({ textureId: texture.id, code });
    }
  }
  return { written, failed, ...(skipped.length > 0 ? { skipped } : {}), state, unsaved };
}

/** A new texture linked to a library file (with a Java location in Minecraft documents). */
function addLinkedTexture(state: DocState, link: TextureLink, image: Image, animation: LibraryEntry['animation']): { state: DocState; id: string } {
  const id = newId();
  const minecraft = isMinecraft(state);
  const names = Object.values(state.textures).map((t) => t.name);
  const texture: Texture = {
    id,
    name: minecraft ? linkName(link) : uniqueName(names, linkName(link)),
    mimeType: 'image/png',
    ...image,
    ...animationField(animation, undefined, image),
    link,
  };
  let textures: DocState['textures'] = { ...state.textures, [id]: texture };
  if (minecraft) {
    textures = withJavaRefs({ ...state, textures });
    textures = { ...textures, [id]: relinkedFields(textures[id], link) };
  }
  return { state: { ...state, textures }, id };
}

const facesParam = z.array(z.enum(cuboidFaces)).optional().describe('Cuboid faces to assign (default: every enabled face).');

const linkTextureCommand = defineCommand({
  id: 'texture.link',
  title: 'Textur verknüpfen',
  description:
    'Link a texture of the active document to a texture library file by resource location (also "relink" / "locate" for a missing one): its image (and animation from the .png.mcmeta) is loaded from the file, it updates when the file changes (not with paint layers, see library_refresh; linking it to the same location again takes the file), saving writes painted changes back unless the file has pixels the document did not load or write itself (then library_save_texture writes it), and a Minecraft model exports it by that location (name, namespace and folder follow). Paint layers are kept when the file has the same image, else dropped.',
  params: z.object({ id: z.string().describe('Texture id or name'), location: locationParam, source: z.string().optional() }),
  async run(ctx, p) {
    const id = resolveTextureId(docState(ctx), p.id);
    const link = await parseLocation(ctx, p.location);
    await linkTexture(ctx, id, link, p.source, true);
    const texture = docState(ctx).textures[id];
    return { id, name: texture.name, location: linkLocation(link), width: texture.width, height: texture.height };
  },
});

export const libraryCommands = [
  defineCommand({
    id: 'library.sources',
    title: 'Texturbibliotheken',
    description:
      'The texture library sources in search order: the open project\'s resource pack (assets/<namespace>/textures/**), extra library folders, and the read-only vanilla textures; plus the project\'s texture config (defaultNamespace, defaultFolder from tessel.project.json). A linked texture resolves to the first source that has its file.',
    params: z.object({}),
    history: false,
    async run(ctx) {
      const lib = library(ctx);
      const [sources, config] = await Promise.all([lib.sources(), lib.config()]);
      return { sources, project: config.project, config: config.config };
    },
  }),

  defineCommand({
    id: 'library.list',
    title: 'Bibliothekstexturen auflisten',
    description:
      'List texture library files: location ("namespace:folder/name"), source, file, width, height, bytes, animation (frames, frametime from the .png.mcmeta) and readOnly. Filter by source id, namespace, folder (and below) and search (words that must all appear in the location). refresh: rescan the folders first. Paged with offset/limit; total is the number of matches.',
    params: z.object({
      source: z.string().optional(),
      namespace: z.string().optional(),
      folder: z.string().optional(),
      search: z.string().optional(),
      refresh: z.boolean().default(false),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(1000).default(200),
    }),
    history: false,
    async run(ctx, p) {
      const all = await library(ctx).entries({ refresh: p.refresh });
      const matches = filterEntries(all, p);
      return { total: matches.length, entries: matches.slice(p.offset, p.offset + p.limit).map(entrySummary) };
    },
  }),

  defineCommand({
    id: 'library.get_config',
    title: 'Projekt-Texturkonfiguration',
    description: `The open project's texture config (tessel.project.json at the project root, shared through git): defaultNamespace (e.g. "surf_textures") and defaultFolder (e.g. "block") for new library textures. project is null without an open project.`,
    params: z.object({}),
    history: false,
    async run(ctx) {
      return library(ctx).config();
    },
  }),

  defineCommand({
    id: 'library.set_config',
    title: 'Standard-Namespace setzen',
    description:
      'Change the open project\'s texture config in tessel.project.json (other keys of the file are kept): defaultNamespace ([a-z0-9_.-], null = none) and defaultFolder (e.g. "block", "" = directly under textures/). Locations given without a namespace then use defaultNamespace.',
    params: z.object({ defaultNamespace: z.string().nullable().optional(), defaultFolder: z.string().optional() }),
    history: false,
    async run(ctx, p) {
      const lib = library(ctx);
      const { project, config } = await lib.config();
      if (!project) throw new Error('No project is open: open or add a project in the Projects panel first');
      if (p.defaultNamespace && !validNamespace(p.defaultNamespace)) throw new Error(`"${p.defaultNamespace}" is not a valid namespace (only a-z, 0-9, _ . -)`);
      const folder = p.defaultFolder?.replace(/^\/+|\/+$/g, '');
      if (folder !== undefined && !validFolder(folder)) throw new Error(`"${p.defaultFolder}" is not a valid folder (only a-z, 0-9, _ . - /)`);
      const next = {
        textures: {
          defaultNamespace: p.defaultNamespace === undefined ? config.textures.defaultNamespace : p.defaultNamespace || null,
          defaultFolder: folder ?? config.textures.defaultFolder,
        },
      };
      await lib.setConfig(next);
      return { project, config: next };
    },
  }),

  defineCommand({
    id: 'library.add_folder',
    title: 'Bibliotheksordner hinzufügen',
    description: 'Add an extra texture library folder (an absolute path to a resource pack folder that has assets/<namespace>/textures, or to an assets folder). It is searched after the project and before vanilla.',
    params: z.object({ path: z.string().min(1), name: z.string().optional() }),
    history: false,
    async run(ctx, p) {
      const source = await library(ctx).addFolder(p.path, p.name);
      return { source };
    },
  }),

  defineCommand({
    id: 'library.remove_folder',
    title: 'Bibliotheksordner entfernen',
    description: 'Forget an extra texture library folder (by source id "folder:<id>"); its files stay on disk.',
    params: z.object({ id: z.string().min(1) }),
    history: false,
    async run(ctx, p) {
      await library(ctx).removeFolder(p.id);
      return { removed: p.id };
    },
  }),

  defineCommand({
    id: 'library.import',
    title: 'In Bibliothek importieren',
    description:
      'Write a PNG into the texture library as assets/<namespace>/textures/<folder>/<name>.png (default: the open project, its default namespace and folder). data: the PNG as base64 without a data: prefix; mcmeta: optional .png.mcmeta text for an animation. Refuses to overwrite an existing file unless overwrite is true; open textures linked to an overwritten file that showed it unchanged take the new image (not an undo step); ones with paint layers keep their image and layers and show as differing (see library_refresh). With link: a texture id of the active document, that texture is linked to the new file as one undo step (texture.link; paint layers are kept when the file has the same image). Returns the entry.',
    params: z.object({
      name: z.string().min(1).describe('File name without .png, e.g. "rock" (lower-cased).'),
      data: z.string().min(1),
      namespace: z.string().optional(),
      folder: z.string().optional(),
      mcmeta: z.string().optional(),
      source: z.string().optional().describe('Writable source id (default: the project).'),
      overwrite: z.boolean().default(false),
      link: z.string().optional(),
    }),
    history: false,
    async run(ctx, p) {
      const lib = library(ctx);
      const size = pngSize(p.data);
      const { config } = await lib.config();
      const namespace = p.namespace ?? config.textures.defaultNamespace ?? 'minecraft';
      const folder = p.folder ?? config.textures.defaultFolder;
      const name = p.name.replace(/\.png$/i, '').trim().toLowerCase().replace(/\s+/g, '_');
      const link = parseTextureLocation(`${namespace}:${folder ? `${folder.replace(/^\/+|\/+$/g, '')}/` : ''}${name}`);
      if (!p.overwrite) {
        const existing = (await lib.entries()).find((e) => e.location === linkLocation(link) && (!p.source || e.source === p.source) && !e.readOnly);
        if (existing) throw new Error(`The library already has ${linkLocation(link)} (${existing.file}); pass overwrite: true to replace it`);
      }
      // Before writing: a wrong id must not leave a file behind.
      const docId = ctx.get().activeDocId;
      const id = p.link ? resolveTextureId(docState(ctx), p.link) : null;
      // The file about to be replaced: the linked textures that show it take the new image. Not readable: they follow with the next refresh.
      let before: string | undefined;
      if (p.overwrite) {
        const old = await readFile(lib, link, p.source).catch(() => null);
        if (old && !old.entry.readOnly && (!p.source || old.entry.source === p.source)) before = old.data;
      }
      const entry = await lib.write(link, p.data, { source: p.source, mcmeta: p.mcmeta });
      lib.memory.markRead(linkLocation(link), p.data);
      // Importing what the linked texture itself holds is that texture saving (see updateLinkedCopies); any other import is somebody else's write.
      const linked = id ? own(ctx.get().docs[docId]?.state.textures ?? {}, id) : undefined;
      const writer = linked && sameLink(linked.link, link) && linked.data === p.data ? { docId, textureId: linked.id } : undefined;
      if (writer) lib.memory.wrote(writer.docId, linkLocation(link), p.data);
      if (before !== undefined && before !== p.data) updateLinkedCopies(ctx, link, before, { data: p.data, ...size }, entry.animation, writer);
      // Importing is not undoable, linking is: run it as a command of its own.
      if (id) await runCommand(linkTextureCommand, ctx, { id, location: linkLocation(link), source: entry.source });
      return { entry: entrySummary(entry) };
    },
  }),

  defineCommand({
    id: 'library.move',
    title: 'Bibliothekstextur verschieben',
    description:
      'Rename or move a texture file inside its library source (its .png.mcmeta moves along). Open documents that link to it are relinked (an undo step in each), and with rewrite (default true) the project\'s model JSON files (assets/*/models/**) and .tessel files that refer to it are updated on disk too. Returns the new entry and the rewritten files.',
    params: z.object({ from: locationParam, to: locationParam, rewrite: z.boolean().default(true) }),
    async run(ctx, p) {
      const lib = library(ctx);
      const from = await parseLocation(ctx, p.from);
      const to = await parseLocation(ctx, p.to);
      if (sameLink(from, to)) throw new Error('The new location is the same as the old one');
      const result = await lib.move(from, to, { rewrite: p.rewrite });
      let relinked = 0;
      ctx.set((app) => {
        let next = app;
        for (const doc of Object.values(app.docs)) {
          const moved = Object.values(doc.state.textures).filter((t) => sameLink(t.link, from));
          if (moved.length === 0) continue;
          const textures = { ...doc.state.textures };
          for (const t of moved) textures[t.id] = relinkedFields(t, to);
          relinked += moved.length;
          next = withDoc(next, { ...doc, state: { ...doc.state, textures } });
        }
        return next;
      });
      return { entry: entrySummary(result.entry), relinkedTextures: relinked, rewrittenFiles: result.rewritten };
    },
  }),

  defineCommand({
    id: 'library.reveal',
    title: 'Im Explorer zeigen',
    description: 'Show a library texture file in the system file manager.',
    params: z.object({ location: locationParam, source: z.string().optional() }),
    history: false,
    async run(ctx, p) {
      await library(ctx).reveal(await parseLocation(ctx, p.location), { source: p.source });
      return { ok: true };
    },
  }),

  defineCommand({
    id: 'library.refresh',
    title: 'Bibliothek aktualisieren',
    description:
      'Rescan the texture library and bring linked textures of all open documents up to date with their files (not an undo step). Each document remembers which contents of a file it loaded, took or wrote itself. A texture takes a changed file (updated) only if nothing of its own is in the way: none of its undo or redo states has paint layers, they all show the same image, and the document knows that image (or it is the first time the file is read in this session). Otherwise it keeps its image: reported as unsaved if the next save writes it (the file is what the texture goes back to, or what the document wrote last), and as differs if the file has pixels the document does not know: saving the document then never overwrites the file. No texture takes a file that is not a PNG, is damaged or is too large for a document: it is reported as differs with reason notPng, damaged or tooLarge, and saving does not write it either. texture_link with its own location takes the library version (an undo step that drops the layers); library_save_texture writes the image of the texture to the file whatever it holds. Returns { updated, missing, unsaved, differs }.',
    params: z.object({ locations: z.array(z.string()).optional(), documentIds: z.array(z.string()).optional() }),
    history: false,
    async run(ctx, p) {
      return syncLinkedTextures(ctx, { locations: p.locations, documentIds: p.documentIds });
    },
  }),

  defineCommand({
    id: 'library.save_texture',
    title: 'Textur in Bibliothek speichern',
    description:
      'Write a linked texture of the active document (as it is now, e.g. after painting) back into its library PNG, whatever the file holds now. Saving the document does this automatically for every linked texture with changed pixels, but not over a file with pixels the document did not load or write itself (see library_refresh), which this command overwrites. Vanilla textures are read-only: import a copy into the project instead (library_import with link).',
    params: z.object({ id: z.string().describe('Texture id or name') }),
    history: false,
    async run(ctx, p) {
      const doc = ctx.get().docs[ctx.get().activeDocId];
      const id = resolveTextureId(doc.state, p.id);
      if (!doc.state.textures[id].link) throw new Error(`Texture "${doc.state.textures[id].name}" is not linked to the library`);
      const result = await writeLinkedTextures(ctx, doc, { only: id });
      if (result.failed.length > 0) throw new Error(result.failed[0].error);
      return result.written[0];
    },
  }),

  defineCommand({
    id: 'library.save_textures',
    title: 'Geänderte Bibliothekstexturen speichern',
    description:
      'Write every linked texture of the active document whose pixels changed back into its library PNG, as saving the document does: a file with pixels the document did not load or write itself (see library_refresh), or one that is refused or cannot be read, is never overwritten (library_save_texture does). Returns { written, failed, skipped } (skipped only when not empty: { textureId, location, reason, code, file }, code being "differs", "refused", "sameFile" or "sourceUnavailable", as described for document_mark_saved).',
    params: z.object({}),
    history: false,
    async run(ctx) {
      const { state: _state, unsaved: _unsaved, ...result } = await writeLinkedTextures(ctx, ctx.get().docs[ctx.get().activeDocId]);
      return result;
    },
  }),

  defineCommand({
    id: 'library.link_all',
    title: 'Texturen mit Bibliothek verknüpfen',
    description:
      'Link every texture of the active Minecraft document that has a resource location but no link to the library file at that location, loading its image from there. Textures whose file is not in the library are linked too when they only hold the missing-texture placeholder (they then show as missing with a locate action). A file that is not a PNG, is damaged or is too large is not linked; the others still are. Returns { linked, missing, refused: [{ id, name, location, reason }] }.',
    params: z.object({}),
    formats: MINECRAFT_ONLY,
    async run(ctx) {
      const lib = library(ctx);
      const entries = await lib.entries();
      const linked: string[] = [];
      const missing: string[] = [];
      const refused: { id: string; name: string; location: string; reason: RefusedReason }[] = [];
      for (const texture of Object.values(docState(ctx).textures)) {
        if (texture.link) continue;
        const link = textureLink(texture);
        if (!link) continue;
        const found = entries.some((e) => e.location === linkLocation(link));
        if (found) {
          try {
            await linkTexture(ctx, texture.id, link, undefined, false);
            linked.push(texture.id);
          } catch (error) {
            if (!(error instanceof RefusedImage)) throw error;
            refused.push({ id: texture.id, name: texture.name, location: linkLocation(link), reason: error.reason });
          }
        } else if (texture.data === MISSING_TEXTURE_PNG) {
          updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [texture.id]: { ...s.textures[texture.id], link } } }));
          missing.push(texture.id);
        }
      }
      return { linked, missing, refused };
    },
  }),

  linkTextureCommand,

  defineCommand({
    id: 'texture.unlink',
    title: 'Verknüpfung lösen',
    description: 'Unlink a texture from its library file: the image as it is now stays embedded in the document and no longer follows the file. In Minecraft documents its resource location stays as it is.',
    params: z.object({ id: z.string().describe('Texture id or name') }),
    run(ctx, p) {
      const id = resolveTextureId(docState(ctx), p.id);
      const texture = docState(ctx).textures[id];
      if (!texture.link) throw new Error(`Texture "${texture.name}" is not linked`);
      updateDocState(ctx, (s) => {
        const { link: _link, ...rest } = s.textures[id];
        return { ...s, textures: { ...s.textures, [id]: rest } };
      });
      return { id, embedded: true, location: textureLocation(docState(ctx).textures[id]) };
    },
  }),

  defineCommand({
    id: 'texture.add_from_library',
    title: 'Bibliothekstextur hinzufügen',
    description:
      'Add a texture library file to the active document as a LINKED texture, animated if the file has a .png.mcmeta (an existing texture linked to the same location is reused) and optionally assign it. Minecraft documents: objects = cuboid elements whose faces get it (faces, default every enabled face). Free documents: objects get it in their material\'s slot (default baseColor; objects without a material get a new one; on a placed asset every part\'s material does, parts without one get the new one as an override), or give materialId. Returns { id, name, location, reused }.',
    params: z.object({
      location: locationParam,
      source: z.string().optional(),
      objects: z.array(z.string()).optional().describe('Object ids or names to assign the texture to.'),
      faces: facesParam,
      materialId: z.string().optional().describe('Free documents: material id or name whose slot gets the texture.'),
      slot: z.enum(textureSlots).default('baseColor'),
    }),
    async run(ctx, p) {
      const lib = library(ctx);
      const link = await parseLocation(ctx, p.location);
      let id = Object.values(docState(ctx).textures).find((t) => sameLink(t.link, link))?.id;
      const reused = !!id;
      if (!id) {
        const file = await readFile(lib, link, p.source);
        if (!file) throw new Error(`The texture library has no ${linkLocation(link)} (see library_list)`);
        const size = fileSize(link, file.data);
        let added = '';
        updateDocState(ctx, (s) => {
          const result = addLinkedTexture(s, link, { data: file.data, ...size }, file.entry.animation);
          added = result.id;
          return result.state;
        });
        id = added;
        // The document loaded this content of the file.
        lib.memory.learn(activeDoc(ctx.get()).id, linkLocation(link), file.data);
      }
      const textureId = id;
      if (p.objects || p.materialId) assignTexture(ctx, textureId, p.objects, p.faces, p.materialId, p.slot);
      const texture = docState(ctx).textures[textureId];
      return { id: textureId, name: texture.name, location: linkLocation(link), reused };
    },
  }),
];

/** Links a texture to a library file and loads its image. */
async function linkTexture(ctx: CommandContext, id: string, link: TextureLink, source: string | undefined, required: boolean): Promise<void> {
  const lib = library(ctx);
  const file = await readFile(lib, link, source);
  if (!file) {
    if (required) throw new Error(`The texture library has no ${linkLocation(link)} (see library_list)`);
    return;
  }
  const size = fileSize(link, file.data);
  // The document takes this content of the file, so that a later save may write over it.
  lib.memory.learn(activeDoc(ctx.get()).id, linkLocation(link), file.data);
  updateDocState(ctx, (s) => {
    const texture = own(s.textures, id);
    if (!texture) return s;
    const { layers, animation, ...rest } = texture;
    // Layers and the texture's own animation only fit the image they were made for.
    const same = texture.data === file.data;
    const next: Texture = {
      ...rest,
      mimeType: 'image/png',
      data: file.data,
      ...size,
      ...(layers && same && texture.mimeType === 'image/png' ? { layers } : {}),
      ...animationField(file.entry.animation, same ? animation : undefined, size),
    };
    return { ...s, textures: { ...s.textures, [id]: relinkedFields(next, link) } };
  });
}

function assignTexture(ctx: CommandContext, textureId: string, objects: readonly string[] | undefined, faces: readonly CuboidFaceName[] | undefined, materialId: string | undefined, slot: (typeof textureSlots)[number]): void {
  const state = docState(ctx);
  if (isMinecraft(state)) {
    if (!objects) return;
    const ids = resolveObjectIds(state, objects);
    updateDocState(ctx, (s) => {
      const nextObjects = { ...s.objects };
      for (const objectId of ids) {
        const cuboid = s.objects[objectId]?.cuboid;
        if (!cuboid) continue;
        const nextFaces = { ...cuboid.faces };
        for (const face of faces ?? cuboidFaces.filter((f) => cuboid.faces[f].enabled)) nextFaces[face] = withFaceTexture(nextFaces[face], textureId);
        nextObjects[objectId] = { ...s.objects[objectId], cuboid: { ...cuboid, faces: nextFaces } };
      }
      if (!s.java || s.java.particle !== null || s.java.textureRefs?.particle !== undefined) return { ...s, objects: nextObjects };
      // The first texture of a model is also its particle, as Minecraft needs one.
      return { ...s, objects: nextObjects, java: { ...s.java, particle: textureId } };
    });
    return;
  }
  if (materialId !== undefined) {
    const mid = resolveMaterialId(state, materialId);
    updateDocState(ctx, (s) => ({ ...s, materials: { ...s.materials, [mid]: { ...s.materials[mid], maps: { ...s.materials[mid].maps, [slot]: textureId } } } }));
  }
  if (!objects) return;
  const ids = resolveObjectIds(state, objects);
  updateDocState(ctx, (s) => {
    const materials = { ...s.materials };
    const nextObjects = { ...s.objects };
    const created = new Map<string, string>();
    for (const objectId of ids) {
      const obj = s.objects[objectId];
      // A placed asset shows one material per part; each gets the texture.
      const shown = shownMaterials(s, obj);
      for (const mid of shown) {
        const existing = mid && own(materials, mid);
        if (existing) materials[existing.id] = { ...existing, maps: { ...existing.maps, [slot]: textureId } };
      }
      if (!shown.includes(null)) continue;
      // Objects (and parts) without a material share one new material per texture.
      let mid = created.get(textureId);
      if (!mid) {
        mid = newId();
        const name = uniqueName(Object.values(materials).map((m) => m.name), s.textures[textureId].name);
        materials[mid] = { ...defaultMaterial, id: mid, name, maps: { [slot]: textureId } };
        created.set(textureId, mid);
      }
      nextObjects[objectId] = replaceMaterial(s, obj, null, mid);
    }
    return { ...s, materials, objects: nextObjects };
  });
}
